const test = require('node:test');
const assert = require('node:assert');

const {
  SETTINGS,
  SLOT_TIMES,
  registerToTime,
  timeToRegister,
} = require('../build/src/control.js');

test('the times of the slots are where the app keeps them', () => {
  // the app's Work mode page showed 03:01 to 03:04 for the first slot at
  // 02:59, and the registers held 769, 770, 771 and 772
  assert.strictEqual(SLOT_TIMES.length, 6);
  const charge = SLOT_TIMES.find((s) => s.kind === 'charge' && s.index === 1);
  const discharge = SLOT_TIMES.find(
    (s) => s.kind === 'discharge' && s.index === 1,
  );
  assert.strictEqual(charge.start, 0x2102);
  assert.strictEqual(charge.end, 0x2103);
  assert.strictEqual(discharge.start, 0x2104);
  assert.strictEqual(discharge.end, 0x2105);
  // 769 is 03:01 and 770 is 03:02: the hour in the high byte
  assert.strictEqual(timeToRegister('packed', 301), 769);
  assert.strictEqual(timeToRegister('packed', 302), 770);
});

test('a time is packed the way the inverter keeps it', () => {
  assert.strictEqual(timeToRegister('packed', 1015), 2575);
  assert.strictEqual(timeToRegister('packed', 2359), 23 * 256 + 59);
  assert.strictEqual(registerToTime('packed', 2575), '10:15');
  assert.strictEqual(registerToTime('packed', 769), '03:01');
  assert.strictEqual(registerToTime('packed', 0), '00:00');
});

test('the other way of packing a time still works', () => {
  assert.strictEqual(timeToRegister('hhmm', 1015), 1015);
  assert.strictEqual(registerToTime('hhmm', 1015), '10:15');
  assert.strictEqual(registerToTime('hhmm', 2359), '23:59');
});

test('every slot has a setting for its start and its end', () => {
  for (const slot of SLOT_TIMES) {
    for (const part of ['start_time', 'end_time']) {
      const name = `${slot.kind}_${slot.index}_${part}`;
      const setting = SETTINGS[name];
      assert.ok(setting, `${name} should be a setting`);
      assert.strictEqual(setting.time, true);
      assert.strictEqual(setting.timeFormat, 'packed');
      assert.strictEqual(
        setting.address,
        part === 'start_time' ? slot.start : slot.end,
      );
    }
  }
});

test('a time cannot be set to something that is not a time', () => {
  const start = SETTINGS['charge_1_start_time'];
  assert.strictEqual(start.min, 0);
  assert.strictEqual(start.max, 2359);
});
