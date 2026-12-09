const test = require('node:test');
const assert = require('node:assert');
const {FIELDS} = require('../build/src/registers.js');

test('every field has a unique name', () => {
  const names = FIELDS.map((f) => f.name);
  assert.strictEqual(new Set(names).size, names.length);
});

test('fields with a plausible range have one', () => {
  for (const field of FIELDS) {
    if (!field.plausible) continue;
    assert.ok(field.plausible[0] < field.plausible[1], field.name);
  }
});

test('the grid and battery power registers are signed', () => {
  const grid = FIELDS.find((f) => f.name === 'grid_power');
  const battery = FIELDS.find((f) => f.name === 'battery_power');
  assert.strictEqual(grid.kind, 's16');
  assert.strictEqual(battery.kind, 's16');
});

test('the grid power terms implement the energy balance', () => {
  const {FIELDS, HOUSE_LOAD_ADDRESS} = require('../build/src/registers.js');
  const grid = FIELDS.find((f) => f.name === 'grid_power');
  const importPower = FIELDS.find((f) => f.name === 'grid_import_power');
  // house_load = ac_coupler_power + battery_power - grid_power
  assert.deepStrictEqual(grid.terms, [
    {address: 0x1504, sign: 1},
    {address: 0x200a, sign: 1},
    {address: HOUSE_LOAD_ADDRESS, sign: -1},
  ]);
  assert.deepStrictEqual(importPower.terms, [
    {address: HOUSE_LOAD_ADDRESS, sign: 1},
    {address: 0x1504, sign: -1},
    {address: 0x200a, sign: -1},
  ]);
});

test('the retired entities are the ones that are no longer published', () => {
  const {FIELDS, RETIRED_FIELDS} = require('../build/src/registers.js');
  const names = new Set(FIELDS.map((f) => f.name));
  for (const name of RETIRED_FIELDS) {
    assert.ok(!names.has(name), `${name} must not be published any more`);
  }
  // the three that were actually left on the broker by earlier versions
  for (const name of ['ac_couple_voltage', 'grid_current', 'daily_energy']) {
    assert.ok(RETIRED_FIELDS.includes(name), `${name} must be retired`);
  }
});
