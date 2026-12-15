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

test('the first reading starts the day at nothing', () => {
  const state = newDailyState();
  // the dongle's own daily counter says 0.91 kWh, but it is the thing that
  // is broken, so it is not used
  const result = dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  assert.strictEqual(result.reset, false);
  close(result.value, 0, 'the day starts at nothing');
});

test('the daily follows the total', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  // an hour later the grid has pushed another 0.5 kWh through
  const result = dailyValue(field, 5.6, 141, day('2026-12-13'), state);
  close(result.value, 0.5, 'the daily follows the total');
  assert.strictEqual(result.reset, false);
});

test('a stale total does not take the daily back', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  dailyValue(field, 5.6, 141, day('2026-12-13'), state);
  // the dongle serves a stale copy of the meter table: the total is lower
  const result = dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  close(result.value, 0.5, 'the stale total is ignored');
});

test('a meter that has been replaced starts again', () => {
  const state = newDailyState();
  dailyValue(field, 5.1, 91, day('2026-12-13'), state);
  dailyValue(field, 5.6, 141, day('2026-12-13'), state);
  // the meter has been swapped and counts from nothing again
  const result = dailyValue(field, 0.2, 2, day('2026-12-13'), state);
  close(result.value, 0.2, 'the new meter counts from its own zero');
});

test('the day rolls over at midnight', () => {
  const state = newDailyState();
  // half a minute before midnight
  dailyValue(field, 5.6, 141, day('2026-12-13', 23), state);
  // midnight: the date changes and the counter starts again
  const result = dailyValue(field, 5.65, 5, day('2026-12-14', 0), state);
  assert.strictEqual(result.reset, true);
  close(result.value, 0, 'the new day starts at nothing');
});

test('the dongle\'s own counter resetting does not roll the day over', () => {
  const state = newDailyState();
  dailyValue(field, 5.6, 141, day('2026-12-13'), state);
  // the dongle's counter resets an hour early - following it made the day
  // start at about a kilowatt-hour instead of nothing
  const result = dailyValue(field, 5.7, 0, day('2026-12-13', 23), state);
  assert.strictEqual(result.reset, false, 'the day does not roll over');
  close(result.value, 0.1, 'the day carries on');
});

test('a day that rolled over while the add-on was off starts at nothing', () => {
  const state = newDailyState();
  // yesterday evening: the last total seen, with its date
  state.totals.set('grid_total_import_energy', 4.9);
  state.totalDates.set('grid_total_import_energy', '2026-12-13');
  // the add-on starts this morning
  const result = dailyValue(field, 6.1, 5, day('2026-12-14', 7), state);
  close(result.value, 0, 'the day starts at nothing');
});

test('a fresh install starts the day at nothing', () => {
  const state = newDailyState();
  const result = dailyValue(field, 6.1, 5, day('2026-12-14', 7), state);
  close(result.value, 0, 'with nothing to go on, the day starts at nothing');
});

test('a counter in whole kWh works the same way', () => {
  // the AC couple's counters are in whole kWh, not hundredths
  const couple = FIELDS.find((f) => f.name === 'ac_coupler_daily_energy');
  const state = newDailyState();
  const first = dailyValue(couple, 550, 38, day('2026-12-13'), state);
  close(first.value, 0, 'the day starts at nothing');
  // and it follows the total
  const second = dailyValue(couple, 553, 41, day('2026-12-13'), state);
  close(second.value, 3, 'the day follows the total');
});

test('a whole day rolls over at midnight and follows the total', () => {
  const state = newDailyState();
  let total = 20.0;

  // day one: the total climbs
  for (let hour = 0; hour < 24; hour++) {
    total = 20.0 + hour * 0.1;
    dailyValue(field, total, hour * 10, day('2026-12-13', hour), state);
  }

  // midnight: the date changes
  total = 22.41;
  const midnight = dailyValue(field, total, 0, day('2026-12-14', 0), state);
  assert.strictEqual(midnight.reset, true);
  close(midnight.value, 0, 'the new day starts at nothing');

  // and the counter is followed again from then on
  const morning = dailyValue(field, total + 0.05, 5, day('2026-12-14', 1), state);
  close(morning.value, 0.05, 'the total is followed again');
});
