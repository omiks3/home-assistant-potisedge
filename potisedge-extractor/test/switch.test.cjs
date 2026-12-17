const test = require('node:test');
const assert = require('node:assert');

const {
  timeToRegister,
  packedToMinutes,
  windowOpen,
} = require('../build/src/control.js');
const {localTime} = require('../build/src/clock.js');

test('a packed time is minutes since midnight', () => {
  assert.strictEqual(packedToMinutes(timeToRegister('packed', 205)), 2 * 60 + 5);
  assert.strictEqual(packedToMinutes(0), 0);
});

test('a window is open between its start and its end', () => {
  // a window from 02:05 to 23:59, as the "discharge now" switch writes it
  const start = timeToRegister('packed', 205);
  const end = timeToRegister('packed', 2359);
  assert.strictEqual(windowOpen(start, end, 2 * 60 + 5), true);
  // 02:04 is a minute too early
  assert.strictEqual(windowOpen(start, end, 2 * 60 + 4), false);
  // 23:58 is still inside
  assert.strictEqual(windowOpen(start, end, 23 * 60 + 58), true);
  // 23:59 is the end, and not inside
  assert.strictEqual(windowOpen(start, end, 23 * 60 + 59), false);
});

test('a window that is not set is not open', () => {
  // the times are cleared after a "once" window has run
  assert.strictEqual(windowOpen(0, 0, 12 * 60), false);
  assert.strictEqual(windowOpen(0, timeToRegister('packed', 2359), 12 * 60), false);
  assert.strictEqual(
    windowOpen(timeToRegister('packed', 1200), 0, 12 * 60),
    false,
  );
});

test('the local time has the minutes as well as the hour', () => {
  const t = localTime('Australia/Sydney', new Date(Date.UTC(2026, 11, 17, 15, 4)));
  // 15:04 UTC is 02:04 in Sydney (daylight saving)
  assert.strictEqual(t.hour, 2);
  assert.strictEqual(t.minute, 4);
  assert.strictEqual(t.date, '2026-12-18');
});
