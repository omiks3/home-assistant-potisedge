/**
 * A fake PotisEdge dongle, for trying the add-on out without the inverter.
 *
 * It speaks just enough Modbus TCP to answer the add-on's reads, and it serves
 * the 0x1600 meter table the way the real dongle does: a request that starts
 * at the table's base address brings back the whole table, whatever count was
 * asked for.  An address it does not have is answered with "illegal data
 * address", which is what makes the add-on split its requests up.
 *
 * The register values are the ones the real dongle gave on 13-12, so the
 * add-on should publish exactly the numbers they work out to.
 *
 *   node tools/fake-dongle.cjs [port]
 *
 * then point the add-on at it:
 *
 *   POTISEDGE_HOST=127.0.0.1 POTISEDGE_PORT=5020 node build/src/index.js
 *
 * With --reset-after N, the dongle's own daily counters are reset to zero
 * after N seconds, which is what it does at midnight - the add-on should
 * notice and start a new day.
 */
const net = require('node:net');

const port = Number(process.argv[2]) || 5020;
const regs = new Map();
const set = (addr, value) => regs.set(addr, value & 0xffff);

// --- the inverter's own block -----------------------------------------------
set(0x1005, 5000); // grid frequency, 0.01 Hz
set(0x101c, 33); // inverter temperature
set(0x1050, 372); // dc bus voltage
set(0x1064, 64011); // the free running counter

// --- the smart meter -------------------------------------------------------
set(0x1307, 511); // total import, 5.11 kWh
set(0x1309, 5537); // total export, 55.37 kWh
set(0x130b, 2850); // house load, 285.0 W
set(0x1311, 9313); // total house load, 93.13 kWh
set(0x1335, 36); // daily export, 0.36 kWh
set(0x1337, 1596); // daily house load, 15.96 kWh
set(0x131a, 2300); // grid voltage, 230.0 V
set(0x1350, 2341); // backup circuit voltage, 234.1 V
set(0x1352, 393); // backup circuit current, 3.93 A
set(0x1354, 9150); // backup circuit power, 915.0 W
set(0x1355, 4997); // backup circuit frequency, 49.97 Hz
set(0x1361, 900); // backup circuit daily energy, 9.00 kWh
set(0x1363, 900); // backup circuit total energy, 9.00 kWh
set(0x1367, 6048); // combined total, 60.48 kWh
set(0x1369, 891); // daily import, 8.91 kWh (the dongle's broken one)

// --- the AC coupled inverter -----------------------------------------------
set(0x1500, 2300); // voltage, 230.0 V
set(0x1502, 250); // current, 2.50 A
set(0x1504, 3050); // power, 305.0 W
set(0x150f, 5000); // frequency, 50.00 Hz
set(0x1511, 38); // daily energy, 38 kWh
set(0x1513, 550); // total energy, 550 kWh

// --- the battery ------------------------------------------------------------
set(0x2000, 85); // state of charge, %
set(0x2002, 1); // bms status
set(0x2006, 507); // voltage, 50.7 V
set(0x2008, 1167); // current, 11.67 A
set(0x200a, 59616); // power, -592.0 W (charging)
set(0x200c, 393); // daily charge, 3.93 kWh
set(0x200e, 3930); // total charge, 39.30 kWh
set(0x2010, 644); // daily discharge, 6.44 kWh
set(0x2012, 6440); // total discharge, 64.40 kWh
set(0x2016, 98); // health, %
set(0x2017, 3300); // cell voltage 1, 3.300 V
set(0x2019, 3300); // cell voltage 2, 3.300 V
set(0x201b, 28); // temperature
set(0x2030, 580); // charge limit voltage, 58.0 V
set(0x2031, 500); // discharge limit voltage, 50.0 V
set(0x2033, 200); // charge limit current, 2.00 A
set(0x2035, 1000); // capacity, 100.0 Ah
set(0x2036, 200); // discharge limit current, 20.0 A

// --- the grid connection, in the 0x2F00 table -------------------------------
set(0x2f09, 30); // grid power, import positive: 30 W
set(0x2f14, 2379); // grid voltage, 237.9 V

// --- the meter table, which is only readable through its base address -------
const table = new Map();
table.set(0x162f, 2850); // the house load, the same number as 0x130B

// --- the inverter's settings -----------------------------------------------
// The dongle's own block, which holds the work mode and the switches, and
// the time-based control slots.
const settings = new Map([
  [0x5014, 5015], [0x5015, 4985], [0x5016, 1],
  [0x5030, 1], [0x5031, 1000], [0x5032, 0], [0x5033, 10], [0x5034, 0],
  [0x5035, 20], [0x5036, 50], [0x5037, 100],
  [0x5070, 9990], [0x5072, 9999], [0x507c, 1],
  [0x2169, 6000], [0x216a, 100], [0x216b, 600], [0x216c, 0],
  [0x216d, 6000], [0x216e, 10], [0x216f, 400], [0x2170, 0],
  [0x2171, 6000], [0x2172, 100], [0x2175, 6000], [0x2176, 10],
]);

const server = net.createServer((socket) => {
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const length = buffer.readUInt16BE(4);
      const total = 6 + length;
      if (buffer.length < total) return;
      const frame = buffer.subarray(0, total);
      buffer = buffer.subarray(total);

      const unitId = frame.readUInt8(6);
      const pdu = frame.subarray(7);
      const functionCode = pdu.readUInt8(0);
      const address = pdu.readUInt16BE(1);
      const count = pdu.readUInt16BE(3);

      let reply;
      if (functionCode === 6) {
        // write one register
        const value = pdu.readUInt16BE(3);
        settings.set(address, value);
        reply = Buffer.from([functionCode, (address >> 8) & 0xff, address & 0xff,
                             (value >> 8) & 0xff, value & 0xff]);
      } else if (functionCode === 16) {
        // write several registers
        const byteCount = pdu.readUInt8(5);
        for (let i = 0; i < byteCount / 2; i++) {
          settings.set(address + i, pdu.readUInt16BE(6 + i * 2));
        }
        reply = Buffer.from([functionCode, (address >> 8) & 0xff, address & 0xff,
                             (byteCount / 2) & 0xff]);
      } else if (functionCode !== 3) {
        reply = Buffer.from([functionCode | 0x80, 0x01]); // illegal function
      } else if (
        (address === 0x5014 && count === 100) ||
        (address === 0x5078 && count === 100) ||
        (address === 0x2169 && count === 24)
      ) {
        // the inverter's settings, read as blocks
        const values = [];
        for (let i = 0; i < count; i++) {
          values.push(settings.get(address + i) ?? 0);
        }
        reply = Buffer.concat([
          Buffer.from([functionCode, values.length * 2]),
          ...values.map((v) => {
            const b = Buffer.alloc(2);
            b.writeUInt16BE(v, 0);
            return b;
          }),
        ]);
      } else if (address === 0x1600) {
        // the whole table comes back, whatever was asked for
        const values = [];
        for (let i = 0; i < 126; i++) {
          values.push(table.get(0x1600 + i) ?? 0);
        }
        reply = Buffer.concat([
          Buffer.from([functionCode, values.length * 2]),
          ...values.map((v) => {
            const b = Buffer.alloc(2);
            b.writeUInt16BE(v, 0);
            return b;
          }),
        ]);
      } else {
        const values = [];
        let bad = false;
        for (let i = 0; i < count; i++) {
          const value = regs.get(address + i) ?? settings.get(address + i);
          if (value === undefined) {
            bad = true;
            break;
          }
          values.push(value);
        }
        if (bad) {
          reply = Buffer.from([functionCode | 0x80, 0x02]); // illegal address
        } else {
          reply = Buffer.concat([
            Buffer.from([functionCode, values.length * 2]),
            ...values.map((v) => {
              const b = Buffer.alloc(2);
              b.writeUInt16BE(v, 0);
              return b;
            }),
          ]);
        }
      }

      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(frame.readUInt16BE(0), 0);
      mbap.writeUInt16BE(0, 2);
      mbap.writeUInt16BE(reply.length + 1, 4);
      mbap.writeUInt8(unitId, 6);
      socket.write(Buffer.concat([mbap, reply]));
    }
  });
  socket.on('error', () => {});
});

// every read of the inverter's block moves the free running counter, so the
// add-on can tell that the dongle is still refreshing its values
setInterval(() => {
  regs.set(0x1064, (regs.get(0x1064) + 137) & 0xffff);
}, 200);

server.listen(port, '127.0.0.1', () => {
  console.log(`fake dongle listening on 127.0.0.1:${port}`);
});

// the dongle's own daily counters are reset at midnight
const resetAfter = (() => {
  const i = process.argv.indexOf('--reset-after');
  return i > 0 ? Number(process.argv[i + 1]) : Infinity;
})();
if (Number.isFinite(resetAfter)) {
  setTimeout(() => {
    console.log('resetting the dongle\'s daily counters');
    regs.set(0x1335, 0);
    regs.set(0x1337, 0);
    regs.set(0x1369, 0);
  }, resetAfter * 1000);
}
