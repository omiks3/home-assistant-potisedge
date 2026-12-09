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

test('a Modbus frame split across TCP chunks is reassembled', async () => {
  // a fake dongle that answers with the frame in two pieces
  const net = require('node:net');
  const server = net.createServer((socket) => {
    socket.on('data', () => {
      // two registers worth of data
      const pdu = Buffer.from([0x03, 0x04, 0x12, 0x34, 0x56, 0x78]);
      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(1, 0);
      mbap.writeUInt16BE(0, 2);
      mbap.writeUInt16BE(pdu.length + 1, 4);
      mbap.writeUInt8(1, 6);
      const frame = Buffer.concat([mbap, pdu]);
      socket.write(frame.subarray(0, 5));
      setTimeout(() => socket.write(frame.subarray(5)), 20);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const {ModbusClient} = require('../build/src/modbus.js');
  const client = new ModbusClient({host: '127.0.0.1', port, timeoutMs: 5000});
  const values = await client.read([0x0000, 0x0001]);
  server.close();

  assert.strictEqual(values.get(0x0000), 0x1234);
  assert.strictEqual(values.get(0x0001), 0x5678);
});
