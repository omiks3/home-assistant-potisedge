const test = require('node:test');
const assert = require('node:assert');

const {saneValue, resetSanity} = require('../build/src/sanity.js');
const {FIELDS} = require('../build/src/registers.js');

const power = FIELDS.find((f) => f.name === 'battery_power');
const none = new Map();

test('the battery power has to agree with the voltage and the current', () => {
  resetSanity();
  const others = new Map([
    ['battery_voltage', 50.7],
    ['battery_current', 11.67],
  ]);
  // 50.7 V and 11.67 A is 591.7 W, which is what the power register said
  assert.strictEqual(saneValue(power, -592, 12, others), -592);
});

test('a power reading the other two registers do not agree with is kept out', () => {
  resetSanity();
  const others = new Map([
    ['battery_voltage', 50.7],
    ['battery_current', 11.67],
  ]);
  // the dongle served +1919 W while the battery was doing nothing
  assert.strictEqual(saneValue(power, 1919, 12, others), undefined);
  // and then -2818 W
  assert.strictEqual(saneValue(power, -2818, 12, others), undefined);
});

test('a good reading after a bad one is taken', () => {
  resetSanity();
  const others = new Map([
    ['battery_voltage', 50.7],
    ['battery_current', 11.67],
  ]);
  saneValue(power, -592, 12, others);
  assert.strictEqual(saneValue(power, -600, 12, others), -600);
});

test('nothing is checked while the current reads zero', () => {
  resetSanity();
  const others = new Map([
    ['battery_voltage', 50.7],
    ['battery_current', 0],
  ]);
  assert.strictEqual(saneValue(power, -592, 12, others), -592);
});
