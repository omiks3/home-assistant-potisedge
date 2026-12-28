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

test('each slot is four registers: power high/low, end SOC, end voltage', () => {
  // the Senergy/APD protocol V1.2 lists 0x2168/0x2169 as the 32-bit charge
  // power of slot 1, 0x216A its end SOC and 0x216B its end battery voltage
  // (0.1 V); discharge slot 1 is 0x216C-0x216F, and so on through 0x217F.
  const expected = [
    ['charge', 1, 0x2168, 0x2169, 0x216a, 0x216b],
    ['discharge', 1, 0x216c, 0x216d, 0x216e, 0x216f],
    ['charge', 2, 0x2170, 0x2171, 0x2172, 0x2173],
    ['discharge', 2, 0x2174, 0x2175, 0x2176, 0x2177],
    ['charge', 3, 0x2178, 0x2179, 0x217a, 0x217b],
    ['discharge', 3, 0x217c, 0x217d, 0x217e, 0x217f],
  ];
  for (const [kind, index, high, power, soc, voltage] of expected) {
    const slot = SLOTS.find((s) => s.kind === kind && s.index === index);
    assert.strictEqual(slot.powerHigh, high, `${kind} ${index} power high`);
    assert.strictEqual(slot.power, power, `${kind} ${index} power low`);
    assert.strictEqual(slot.endSoc, soc, `${kind} ${index} end SOC`);
    assert.strictEqual(slot.endVoltage, voltage, `${kind} ${index} end voltage`);
  }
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
