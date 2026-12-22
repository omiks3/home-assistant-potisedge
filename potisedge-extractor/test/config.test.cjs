const test = require('node:test');
const assert = require('node:assert');
const {loadConfig} = require('../build/src/config.js');

function withEnv(values, fn) {
  const saved = {...process.env};
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('POTISEDGE_') || key.startsWith('MQTT_') || key === 'POLL_INTERVAL') {
      delete process.env[key];
    }
  }
  Object.assign(process.env, values);
  try {
    return fn();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
  }
}

test('the port is not mistaken for the unit id', () => {
  withEnv({POTISEDGE_PORT: '502'}, () => {
    const config = loadConfig();
    assert.strictEqual(config.port, 502);
    // regression: the unit id used to be read from the port option, which made
    // it 502 - an invalid byte for the Modbus MBAP header
    assert.strictEqual(config.unitId, 1);
  });
});

test('the unit id is read from its own option', () => {
  withEnv({POTISEDGE_PORT: '502', POTISEDGE_UNIT: '1'}, () => {
    const config = loadConfig();
    assert.strictEqual(config.port, 502);
    assert.strictEqual(config.unitId, 1);
  });
});

test('the unit id stays a valid byte', () => {
  withEnv({POTISEDGE_PORT: '502', POTISEDGE_UNIT: '247'}, () => {
    const config = loadConfig();
    assert.strictEqual(config.unitId, 247);
    assert.ok(config.unitId >= 0 && config.unitId <= 255);
  });
});

test('mqtt settings are read from the environment', () => {
  withEnv({MQTT_URL: 'mqtt://broker:1883', MQTT_USER: 'u', MQTT_PASS: 'p', POLL_INTERVAL: '45'}, () => {
    const config = loadConfig();
    // the credentials end up in the URL so there is one source of truth
    assert.strictEqual(config.mqttUrl, 'mqtt://u:p@broker:1883');
    assert.strictEqual(config.mqttUser, 'u');
    assert.strictEqual(config.mqttPass, 'p');
    assert.strictEqual(config.pollInterval, 45);
  });
});

test('credentials are redacted from a broker URL before it is logged', () => {
  const {redactUrl} = require('../build/src/config.js');
  assert.strictEqual(
    redactUrl('mqtt://user:secret@broker:1883'),
    'mqtt://***@broker:1883',
  );
  assert.strictEqual(redactUrl('mqtt://broker:1883'), 'mqtt://broker:1883');
});

test('credentials in the URL are used', () => {
  const {resolveMqtt} = require('../build/src/config.js');
  const target = resolveMqtt('mqtt://user:secret@broker:1883');
  assert.strictEqual(target.username, 'user');
  assert.strictEqual(target.password, 'secret');
  assert.strictEqual(target.url, 'mqtt://user:secret@broker:1883');
});

test('credentials in their own fields are embedded in the URL', () => {
  const {resolveMqtt} = require('../build/src/config.js');
  const target = resolveMqtt('mqtt://broker:1883', 'user', 'secret');
  assert.strictEqual(target.username, 'user');
  assert.strictEqual(target.password, 'secret');
  assert.strictEqual(target.url, 'mqtt://user:secret@broker:1883');
});

test('separate fields win over credentials in the URL', () => {
  const {resolveMqtt} = require('../build/src/config.js');
  const target = resolveMqtt('mqtt://urluser:urlpass@broker:1883', 'user', 'secret');
  assert.strictEqual(target.username, 'user');
  assert.strictEqual(target.password, 'secret');
});

test('a URL without credentials is left alone', () => {
  const {resolveMqtt} = require('../build/src/config.js');
  const target = resolveMqtt('mqtt://broker:1883');
  assert.strictEqual(target.username, undefined);
  assert.strictEqual(target.password, undefined);
  assert.strictEqual(target.url, 'mqtt://broker:1883');
});

test('an empty option falls back to the default instead of becoming empty', () => {
  withEnv({MQTT_URL: ''}, () => {
    const config = loadConfig();
    assert.strictEqual(config.mqttUrl, 'mqtt://core-mosquitto:1883');
  });
});

test('the battery capacity defaults to 28.8 kWh and can be changed', () => {
  withEnv({}, () => {
    assert.strictEqual(loadConfig().batteryCapacityKwh, 28.8);
  });
  withEnv({BATTERY_CAPACITY_KWH: '32'}, () => {
    assert.strictEqual(loadConfig().batteryCapacityKwh, 32);
  });
  withEnv({BATTERY_CAPACITY_KWH: '0'}, () => {
    assert.strictEqual(loadConfig().batteryCapacityKwh, 28.8);
  });
});
