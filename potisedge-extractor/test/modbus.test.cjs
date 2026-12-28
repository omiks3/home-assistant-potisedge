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

test('toSigned32 converts two complement 32 bit powers', () => {
  const {toSigned32} = require('../build/src/modbus.js');
  assert.strictEqual(toSigned32(0xffffe333), -7373); // -737.3 W
  assert.strictEqual(toSigned32(0x00000032), 50);
  assert.strictEqual(toSigned32(0x80000000), -2147483648);
  assert.strictEqual(toSigned32(0x7fffffff), 2147483647);
});

test('concurrent operations are serialized on the one-client dongle', async () => {
  const net = require('node:net');
  let inFlight = 0;
  let maxInFlight = 0;
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const functionCode = chunk[7];
      const address = chunk.readUInt16BE(8);
      const pdu =
        functionCode === 3
          ? Buffer.from([0x03, 0x02, 0x12, address & 0xff])
          : Buffer.from([0x06, 0x00, 0x00, 0x00, 0x00]);
      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(1, 0);
      mbap.writeUInt16BE(0, 2);
      mbap.writeUInt16BE(pdu.length + 1, 4);
      mbap.writeUInt8(1, 6);
      // hold the request open briefly so an interleaved second request
      // would overlap and be seen
      setTimeout(() => {
        inFlight--;
        socket.write(Buffer.concat([mbap, pdu]));
      }, 20);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const {ModbusClient} = require('../build/src/modbus.js');
  const client = new ModbusClient({host: '127.0.0.1', port, timeoutMs: 5000});
  const results = await Promise.all([
    client.read([0x0001]),
    client.read([0x0002]),
    client.write(0x2102, 0x1234),
    client.read([0x0003]),
  ]);
  server.close();

  assert.strictEqual(maxInFlight, 1);
  assert.strictEqual(results[0].get(0x0001), 0x1201);
  assert.strictEqual(results[1].get(0x0002), 0x1202);
  assert.strictEqual(results[3].get(0x0003), 0x1203);
});

test('writeMany sends a well-formed FC16 request', async () => {
  const net = require('node:net');
  let received;
  const server = net.createServer((socket) => {
    socket.on('data', (frame) => {
      received = Buffer.from(frame);
      const pdu = Buffer.from([0x10, frame[8], frame[9], 0x00, 0x02]);
      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(frame.readUInt16BE(0), 0);
      mbap.writeUInt16BE(0, 2);
      mbap.writeUInt16BE(pdu.length + 1, 4);
      mbap.writeUInt8(frame[6], 6);
      socket.write(Buffer.concat([mbap, pdu]));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const {ModbusClient} = require('../build/src/modbus.js');
  const client = new ModbusClient({host: '127.0.0.1', port, timeoutMs: 5000});
  await client.writeMany(0x2104, [0x1500, 0x17ff]);
  server.close();

  // MBAP header is 7 bytes, then FC, address(2), quantity(2), byte count(1)
  assert.strictEqual(received[7], 0x10);
  assert.strictEqual(received.readUInt16BE(8), 0x2104);
  assert.strictEqual(received.readUInt16BE(10), 2);
  assert.strictEqual(received.readUInt8(12), 4);
  assert.strictEqual(received.readUInt16BE(13), 0x1500);
  assert.strictEqual(received.readUInt16BE(15), 0x17ff);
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
