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
