const test = require('node:test');
const assert = require('node:assert');

const {saneValue, resetSanity} = require('../build/src/sanity.js');
const {FIELDS} = require('../build/src/registers.js');

const power = FIELDS.find((f) => f.name === 'battery_power');
// 49.9 V and 106.49 A is 5.3 kW, the power of a discharge to the grid
const others = new Map([
  ['battery_voltage', 49.9],
  ['battery_current', 106.49],
]);
// 49.9 V and 66 A is 3.29 kW, just over the top of the register
const over = new Map([
  ['battery_voltage', 49.9],
  ['battery_current', 66.0],
]);
// 49.9 V and 15.75 A is 786 W, the power of an ordinary discharge
const small = new Map([
  ['battery_voltage', 49.9],
  ['battery_current', 15.75],
]);

test('a power reading that overflows is worked out from the voltage and the current', () => {
  resetSanity();
  // the battery was discharging at 786 W a moment ago
  assert.strictEqual(saneValue(power, 786, 12, small), 786);
  // 49.9 V and 106.49 A is 5.3 kW, and the register read 53070 - which as a
  // signed number is -1246.6 W: the wrong size and the wrong sign
  const value = saneValue(power, -1246.6, 12, others);
  assert.ok(
    value > 5000 && value < 5400,
    `the power comes out as about 5.3 kW, not ${value}`,
  );
});

test('a power reading that overflows while charging keeps its direction', () => {
  resetSanity();
  // the battery was charging at 600 W a moment ago
  assert.strictEqual(saneValue(power, -600, 12, small), -600);
  // the register read 25536, which as a signed number is +2553.6 W
  const value = saneValue(power, 2553.6, 12, others);
  assert.ok(
    value < -5000 && value > -5400,
    `the power comes out as about -5.3 kW, not ${value}`,
  );
});

test('a charge just over the top of the register comes out the right way round', () => {
  // on 17-12 the battery was charging at about 3.3 kW and the sensor read
  // +3153.6 W: the register had wrapped, and the value was close enough to
  // the truth for the tolerance to let it through with the wrong sign
  resetSanity();
  // the battery was charging at 1 kW a moment ago
  assert.strictEqual(saneValue(power, -1000, 12, small), -1000);
  // 3.29 kW of charge: the register wraps to +3260.2 W
  const value = saneValue(power, 3260.2, 12, over);
  assert.ok(
    value < -3250 && value > -3350,
    `the power comes out as about -3.29 kW, not ${value}`,
  );
});

test('a discharge just over the top of the register comes out the right way round', () => {
  resetSanity();
  assert.strictEqual(saneValue(power, 1000, 12, small), 1000);
  // 3.29 kW of discharge: the register wraps to -3260.2 W
  const value = saneValue(power, -3260.2, 12, over);
  assert.ok(
    value > 3250 && value < 3350,
    `the power comes out as about 3.29 kW, not ${value}`,
  );
});

test('a reading that agrees with the voltage and the current is left alone', () => {
  resetSanity();
  const small2 = new Map([
    ['battery_voltage', 49.9],
    ['battery_current', 10.03],
  ]);
  // 49.9 V and 10.03 A is 500 W, and that is what the register says
  const value = saneValue(power, 500, 12, small2);
  assert.strictEqual(value, 500);
});

test('a reading that cannot be checked is left alone', () => {
  resetSanity();
  // no current, so there is nothing to compare against
  const value = saneValue(power, 786, 12, new Map([['battery_voltage', 49.9]]));
  assert.strictEqual(value, 786);
});

test('a value below the limit that does not agree with the voltage and current is kept out', () => {
  resetSanity();
  const small2 = new Map([
    ['battery_voltage', 49.9],
    ['battery_current', 10.03],
  ]);
  assert.strictEqual(saneValue(power, 500, 12, small2), 500);
  // 500 W expected, but the register says 900 W - stale or corrupt
  assert.strictEqual(saneValue(power, 900, 12, small2), 500);
});
