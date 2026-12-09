const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');

/**
 * The 0x1600 meter table can only be read from its base address: a request for
 * 0x162F on its own comes back as "illegal data address", while a request for
 * 0x1600 returns the whole table.  These tests make sure the extractor reads
 * it that way and never asks for the individual register.
 */
test('a table is read from its base address, never per register', async () => {
  const requests = [];
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      // every request is 7 byte MBAP + 5 byte PDU
      for (let i = 0; i + 12 <= chunk.length; i += 12) {
        const address = chunk.readUInt16BE(i + 8);
        const count = chunk.readUInt16BE(i + 10);
        requests.push({address, count});
        // a table read answers with three registers; anything else is rejected
        if (address !== 0x1600) {
          const pdu = Buffer.from([0x83, 0x02]); // exception 2, illegal address
          const mbap = Buffer.alloc(7);
          mbap.writeUInt16BE(1, 0);
          mbap.writeUInt16BE(0, 2);
          mbap.writeUInt16BE(pdu.length + 1, 4);
          mbap.writeUInt8(1, 6);
          socket.write(Buffer.concat([mbap, pdu]));
          continue;
        }
        // the dongle answers a table read with the WHOLE table, whatever count
        // was asked for - 0x1600..0x167D
        const table = Buffer.alloc(126 * 2);
        table.writeUInt16BE(0x0762, (0x162f - 0x1600) * 2); // the house load
        const pdu = Buffer.concat([
          Buffer.from([0x03, 126 * 2]),
          table,
        ]);
        const mbap = Buffer.alloc(7);
        mbap.writeUInt16BE(1, 0);
        mbap.writeUInt16BE(0, 2);
        mbap.writeUInt16BE(pdu.length + 1, 4);
        mbap.writeUInt8(1, 6);
        socket.write(Buffer.concat([mbap, pdu]));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const {ModbusClient} = require('../build/src/modbus.js');
  const client = new ModbusClient({host: '127.0.0.1', port, timeoutMs: 5000});
  const values = await client.read([0x162f, 0x1504], undefined, [
    {base: 0x1600, addresses: [0x162f]},
  ]);
  server.close();

  // the table was requested once, at its base address
  assert.deepStrictEqual(
    requests.filter((r) => r.address === 0x1600),
    [{address: 0x1600, count: 1}],
  );
  // and the individual register was never requested
  assert.strictEqual(
    requests.filter((r) => r.address === 0x162f).length,
    0,
    'the meter register must not be requested on its own',
  );
  // the value came out of the table read
  assert.strictEqual(values.get(0x162f), 0x0762);
});

test('a table that is not on the bus leaves its registers missing', async () => {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      const pdu = Buffer.from([0x83, 0x02]);
      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(1, 0);
      mbap.writeUInt16BE(0, 2);
      mbap.writeUInt16BE(pdu.length + 1, 4);
      mbap.writeUInt8(1, 6);
      socket.write(Buffer.concat([mbap, pdu]));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const {ModbusClient} = require('../build/src/modbus.js');
  const client = new ModbusClient({host: '127.0.0.1', port, timeoutMs: 5000});
  const values = await client.read([0x162f], undefined, [
    {base: 0x1600, addresses: [0x162f]},
  ]);
  server.close();

  assert.strictEqual(values.get(0x162f), undefined);
});

test('the house load comes from the stable block, with the meter table as a fallback', () => {
  const {
    FIELDS,
    HOUSE_LOAD_ADDRESS,
    HOUSE_LOAD_BACKUP_ADDRESS,
    HOUSE_LOAD_BACKUP_TABLE_BASE,
  } = require('../build/src/registers.js');
  const houseLoad = FIELDS.find((f) => f.name === 'house_load');
  assert.ok(houseLoad, 'the house load field must exist');
  // 0x130B is in the stable 0x1300 block, which never disappears
  assert.strictEqual(HOUSE_LOAD_ADDRESS, 0x130b);
  assert.strictEqual(houseLoad.address, HOUSE_LOAD_ADDRESS);
  // the meter table holds the same number at 0x162F, reachable only from the
  // table's base address
  assert.strictEqual(HOUSE_LOAD_BACKUP_ADDRESS, 0x162f);
  assert.strictEqual(HOUSE_LOAD_BACKUP_TABLE_BASE, 0x1600);
});

test('the grid connection has both an import and an export energy counter', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  // confirmed against the vendor app's Grid page
  assert.strictEqual(byName.grid_daily_feeder_energy.address, 0x1335);
  assert.strictEqual(byName.grid_total_feeder_energy.address, 0x1309);
  assert.strictEqual(byName.grid_daily_import_energy.address, 0x1369);
  assert.strictEqual(byName.grid_total_import_energy.address, 0x1307);
  for (const name of [
    'grid_daily_feeder_energy',
    'grid_total_feeder_energy',
    'grid_daily_import_energy',
    'grid_total_import_energy',
  ]) {
    assert.strictEqual(byName[name].scale, 0.01, `${name} is in kWh`);
    assert.strictEqual(byName[name].unit, 'kWh');
  }
  // the daily counters reset at midnight, so they are not "total_increasing"
  assert.strictEqual(byName.grid_daily_feeder_energy.stateClass, 'total');
  assert.strictEqual(byName.grid_daily_import_energy.stateClass, 'total');
  assert.strictEqual(byName.grid_total_feeder_energy.stateClass, 'total_increasing');
  assert.strictEqual(byName.grid_total_import_energy.stateClass, 'total_increasing');
});
