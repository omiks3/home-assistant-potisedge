const test = require('node:test');
const assert = require('node:assert');

const {dailyValue, newDailyState} = require('../build/src/daily.js');
const {FIELDS} = require('../build/src/registers.js');

const field = FIELDS.find((f) => f.name === 'grid_daily_import_energy');
const day = (date, hour = 12) => ({date, hour});

/** the values are worked out from decimal readings, so compare with a margin */
const close = (actual, expected, what) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${what}: expected ${expected}, got ${actual}`,
  );

test('the first reading uses the dongle\'s own counter', () => {
  const state = newDailyState();
  // the dongle says 0.91 kWh so far today, and the total is 5.10 kWh
  const result = dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  close(result.value, 0.91, 'the first reading');
  assert.strictEqual(result.reset, false);
});

test('the daily follows the total', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  // an hour later the grid has pushed another 0.5 kWh through
  const result = dailyValue(field, 5.6, 141, day('2026-12-13'), state);
  close(result.value, 1.41, 'the daily follows the total');
  assert.strictEqual(result.reset, false);
});

test('the dongle\'s counter dropping to nothing is a new day', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  dailyValue(field, 20.0, 1991, day('2026-12-13'), state);

  // midnight: the dongle's counter is back to nothing and the total has
  // carried on
  const result = dailyValue(field, 20.3, 0, day('2026-12-14', 0), state);
  assert.strictEqual(result.reset, true);
  close(result.value, 0, 'the new day starts at nothing');
});

test('a counter that never drops still rolls over with the date', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  // the dongle's counter is broken and goes on counting up
  const result = dailyValue(field, 5.6, 891, day('2026-12-14', 0), state);
  assert.strictEqual(result.reset, true);
  // the counter is not believable - it is more than the whole total - so the
  // day starts from nothing
  close(result.value, 0, 'the broken counter is not used');
});

test('a stale reading is not taken for a new day', () => {
  const state = newDailyState();
  dailyValue(field, 20.0, 1991, day('2026-12-13'), state);
  // the dongle serves a stale copy of the meter table: the total is lower
  // than it was and the counter has dropped
  const result = dailyValue(field, 19.0, 0, day('2026-12-14', 0), state);
  assert.strictEqual(result.reset, false);
  close(result.value, 18.91, 'the stale reading is used as it is');
});

test('the day only rolls over once', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  const first = dailyValue(field, 5.6, 0, day('2026-12-14', 0), state);
  assert.strictEqual(first.reset, true);
  // later the same day the counter is still low but has not dropped again
  const second = dailyValue(field, 5.8, 20, day('2026-12-14', 6), state);
  assert.strictEqual(second.reset, false);
});

test('the daily is never more than the total', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  // the total cannot go down, so the daily cannot be more than it
  const result = dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  assert.ok(result.value <= 5.1);
});

test('a whole day rolls over at midnight and follows the counter', () => {
  const state = newDailyState();
  let total = 20.0;

  // day one: the counter climbs from nothing to 2 kWh
  for (let hour = 0; hour < 24; hour++) {
    const counter = Math.round(hour * 8.3);
    total = 20.0 + counter / 100;
    dailyValue(field, total, counter, day('2026-12-13', hour), state);
  }

  // midnight: the dongle's counter is back to nothing, the total carries on
  total = 21.99;
  const midnight = dailyValue(field, total, 0, day('2026-12-14', 0), state);
  assert.strictEqual(midnight.reset, true);
  close(midnight.value, 0, 'the new day starts at nothing');

  // and the counter is followed again from then on
  const morning = dailyValue(field, total + 0.05, 5, day('2026-12-14', 1), state);
  close(morning.value, 0.05, 'the counter is followed again');
});
