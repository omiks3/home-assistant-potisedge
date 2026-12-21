const test = require('node:test');
const assert = require('node:assert');

const {FIELDS, addSums} = require('../build/src/registers.js');

test('there is a combined daily and total house load', () => {
  const total = FIELDS.find((f) => f.name === 'load_combined_total_energy');
  const daily = FIELDS.find((f) => f.name === 'load_combined_daily_energy');
  assert.ok(total, 'the combined total field exists');
  assert.ok(daily, 'the combined daily field exists');
  assert.deepStrictEqual(total.sumOf, ['load_total_energy', 'backup_total_energy']);
  assert.deepStrictEqual(daily.sumOf, ['load_daily_energy', 'backup_daily_energy']);
  // the energy dashboard wants total_increasing for "Home"
  assert.strictEqual(total.stateClass, 'total_increasing');
  assert.strictEqual(daily.stateClass, 'total');
});

test('the combined load adds the normal load and the backup circuit', () => {
  const fields = FIELDS.filter((f) => f.sumOf);
  const decoded = new Map([
    ['load_total_energy', 119.95],
    ['backup_total_energy', 110.83],
    ['load_daily_energy', 1.77],
    ['backup_daily_energy', 16.54],
  ]);
  addSums(fields, decoded);
  assert.strictEqual(decoded.get('load_combined_total_energy'), 230.78);
  assert.strictEqual(decoded.get('load_combined_daily_energy'), 18.31);
});

test('a sum is left out when a part of it is missing', () => {
  const fields = FIELDS.filter((f) => f.sumOf);
  const decoded = new Map([['load_total_energy', 119.95]]);
  addSums(fields, decoded);
  assert.strictEqual(decoded.get('load_combined_total_energy'), undefined);
});
