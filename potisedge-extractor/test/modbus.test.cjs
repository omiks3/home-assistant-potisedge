const test = require('node:test');
const assert = require('node:assert');
const {coalesce, toSigned16} = require('../build/src/modbus.js');

test('coalesce merges nearby addresses into ranges', () => {
  // with the default gap of 4, 0-2 and 10 are too far apart to share a request
  assert.deepStrictEqual(coalesce([0, 1, 2, 10], 4), [
    [0, 2],
    [10, 10],
  ]);
  assert.deepStrictEqual(coalesce([0, 4], 4), [[0, 4]]);
  assert.deepStrictEqual(coalesce([]), []);
});

test('coalesce does not merge across a big gap', () => {
  assert.deepStrictEqual(coalesce([0x1004, 0x1068]), [
    [0x1004, 0x1004],
    [0x1068, 0x1068],
  ]);
});

test('toSigned16 converts two complement powers', () => {
  assert.strictEqual(toSigned16(0xff9e), -98);
  assert.strictEqual(toSigned16(0x0032), 50);
  assert.strictEqual(toSigned16(0x8000), -32768);
});
