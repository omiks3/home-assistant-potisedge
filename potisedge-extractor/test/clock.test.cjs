const test = require('node:test');
const assert = require('node:assert');

const {localTime} = require('../build/src/clock.js');

test('the local time follows the time zone given', () => {
  // 2026-12-13 21:30 UTC is 2026-12-14 08:30 in Melbourne (UTC+11)
  const when = new Date('2026-12-13T21:30:00Z');
  const melbourne = localTime('Australia/Melbourne', when);
  assert.strictEqual(melbourne.hour, 8);
  assert.strictEqual(melbourne.date, '2026-12-14');

  // and it is still the same day in UTC
  const utc = localTime('UTC', when);
  assert.strictEqual(utc.hour, 21);
  assert.strictEqual(utc.date, '2026-12-13');
});

test('midnight is hour zero, not hour twenty-four', () => {
  const when = new Date('2026-12-13T13:30:00Z');
  const melbourne = localTime('Australia/Melbourne', when);
  assert.strictEqual(melbourne.hour, 0);
  assert.strictEqual(melbourne.date, '2026-12-14');
});

test('an unknown time zone falls back on the system time', () => {
  const when = new Date('2026-12-13T21:30:00Z');
  const result = localTime('Nowhere/Special', when);
  assert.strictEqual(result.hour, when.getHours());
  const month = String(when.getMonth() + 1).padStart(2, '0');
  const day = String(when.getDate()).padStart(2, '0');
  assert.strictEqual(result.date, `${when.getFullYear()}-${month}-${day}`);
});

test('with no time zone the system time is used', () => {
  const when = new Date('2026-12-13T21:30:00Z');
  const result = localTime(undefined, when);
  assert.strictEqual(result.hour, when.getHours());
});
