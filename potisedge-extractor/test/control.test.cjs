const test = require('node:test');
const assert = require('node:assert');

const {
  SETTINGS,
  SLOTS,
  isWritable,
  settingByAddress,
  settingByName,
  settingFields,
} = require('../build/src/control.js');

test('the time-based control slots are where the app says they are', () => {
  // the app showed Charge power 6000, Charge end SOC 100, Discharge power
  // 6000 and Discharge end SOC 10, and these are the registers that hold them
  const charge = SLOTS.find((s) => s.kind === 'charge' && s.index === 1);
  const discharge = SLOTS.find((s) => s.kind === 'discharge' && s.index === 1);
  assert.strictEqual(charge.power, 0x2169);
  assert.strictEqual(charge.endSoc, 0x216a);
  assert.strictEqual(discharge.power, 0x216d);
  assert.strictEqual(discharge.endSoc, 0x216e);
});

test('the slots come in threes', () => {
  assert.strictEqual(SLOTS.length, 6);
  const charges = SLOTS.filter((s) => s.kind === 'charge');
  assert.strictEqual(charges.length, 3);
});

test('the frequency of charge time 1 is where the app writes it', () => {
  // the app showed Charge time 1 Frequency Everyday, and 0x2101 went 0 -> 1
  const frequency = SETTINGS.charge_1_frequency;
  assert.ok(frequency);
  assert.strictEqual(frequency.address, 0x2101);
  assert.strictEqual(frequency.options[0], 'Once');
  assert.strictEqual(frequency.options[1], 'Everyday');
  assert.ok(isWritable(0x2101));
});

test('a setting can be found by name and by address', () => {
  const byName = settingByName('charge_1_power');
  assert.ok(byName);
  assert.strictEqual(byName.address, 0x2169);
  assert.strictEqual(settingByName('Charge 1 Power').address, 0x2169);
  assert.strictEqual(settingByAddress(0x2169).address, 0x2169);
  assert.strictEqual(settingByName('nonsense'), undefined);
});

test('only the settings may be written', () => {
  assert.ok(isWritable(0x2169), 'a slot');
  assert.ok(isWritable(0x5037), 'the settings block');
  assert.ok(!isWritable(0x1064), 'the liveness counter');
  assert.ok(!isWritable(0x2000), 'the battery');
});

test('the settings are published as sensors', () => {
  const fields = settingFields();
  assert.ok(fields.length >= 16);
  for (const field of fields) {
    assert.ok(field.description.length > 0);
  }
  assert.ok(fields.some((f) => f.name === 'setting_charge_1_power'));
  assert.ok(fields.some((f) => f.name === 'grid_freq_high_loss'));
});

test('the grid parameters are read only', () => {
  const {GRID_PARAMETERS, READ_ONLY} = require('../build/src/control.js');
  assert.ok(GRID_PARAMETERS.length >= 10);
  for (const parameter of GRID_PARAMETERS) {
    assert.ok(READ_ONLY.includes(parameter.address));
    assert.ok(!isWritable(parameter.address), 'it may not be written');
  }
});

test('a now window is finished when its SOC limit is reached', () => {
  const {nowWindowReached} = require('../build/src/control.js');
  // discharge stops when the battery falls to the end SOC
  assert.strictEqual(nowWindowReached('discharge', 41, 40), false);
  assert.strictEqual(nowWindowReached('discharge', 40, 40), true);
  assert.strictEqual(nowWindowReached('discharge', 39, 40), true);
  // charge stops when the battery reaches the end SOC
  assert.strictEqual(nowWindowReached('charge', 99, 100), false);
  assert.strictEqual(nowWindowReached('charge', 100, 100), true);
  assert.strictEqual(nowWindowReached('charge', 101, 100), true);
});
