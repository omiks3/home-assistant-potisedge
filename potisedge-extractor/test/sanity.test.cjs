const test = require('node:test');
const assert = require('node:assert');

const {saneValue, resetSanity, sanityHistory, restoreSanity} = require('../build/src/sanity.js');
const {FIELDS} = require('../build/src/registers.js');

const soc = FIELDS.find((f) => f.name === 'battery_soc');
const total = FIELDS.find((f) => f.name === 'grid_total_import_energy');
const none = new Map();

test('a value that cannot be real is kept out', () => {
  resetSanity();
  assert.strictEqual(saneValue(soc, 95, 12, none), 95);
  // 38 % is too big a jump for two polls, so it is kept out
  assert.strictEqual(saneValue(soc, 38, 12, none), 95);
});

test('a value that is rejected again and again is eventually taken', () => {
  resetSanity();
  // the dongle served a stale copy of the battery table and the state of
  // charge was latched at 38 % - every correct reading after that was
  // rejected as too big a jump, and the sensor showed 38 % for ever
  assert.strictEqual(saneValue(soc, 38, 12, none), 38);
  let value = 38;
  for (let i = 0; i < 20; i++) {
    value = saneValue(soc, 96, 12, none);
    if (value === 96) break;
  }
  assert.strictEqual(value, 96, 'the truth gets through in the end');
  // and once it is through, it stays
  assert.strictEqual(saneValue(soc, 96, 12, none), 96);
});

test('a total that reads zero does not stay at zero for ever', () => {
  resetSanity();
  // the grid total was latched at 0 the same way
  assert.strictEqual(saneValue(total, 0, 12, none), 0);
  let value = 0;
  for (let i = 0; i < 20; i++) {
    value = saneValue(total, 568, 12, none);
    if (value === 568) break;
  }
  assert.strictEqual(value, 568, 'the real total gets through in the end');
});

test('the history can be saved and put back', () => {
  resetSanity();
  assert.strictEqual(saneValue(soc, 95, 12, none), 95);
  const history = sanityHistory();
  restoreSanity(history);
  assert.strictEqual(saneValue(soc, 40, 12, none), 95, 'the jump is still kept out');
  resetSanity();
});
