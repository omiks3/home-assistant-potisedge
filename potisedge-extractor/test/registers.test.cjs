const test = require('node:test');
const assert = require('node:assert');
const {FIELDS} = require('../build/src/registers.js');

test('every field has a unique name', () => {
  const names = FIELDS.map((f) => f.name);
  assert.strictEqual(new Set(names).size, names.length);
});

test('fields with a plausible range have one', () => {
  for (const field of FIELDS) {
    if (!field.plausible) continue;
    assert.ok(field.plausible[0] < field.plausible[1], field.name);
  }
});

test('the grid and battery power registers are signed', () => {
  const grid = FIELDS.find((f) => f.name === 'grid_power');
  const battery = FIELDS.find((f) => f.name === 'battery_power');
  assert.strictEqual(grid.kind, 's16');
  assert.strictEqual(battery.kind, 's16');
});

test('the grid power is read from the grid meter, not worked out from a balance', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const grid = FIELDS.find((f) => f.name === 'grid_power');
  const importPower = FIELDS.find((f) => f.name === 'grid_import_power');
  // 0x2F09 is the grid meter's own power reading: negative while exporting
  assert.strictEqual(importPower.address, 0x2f09);
  assert.strictEqual(importPower.kind, 's16');
  assert.strictEqual(importPower.scale, 1);
  // the export-positive entity is the same reading with the sign flipped
  assert.deepStrictEqual(grid.terms, [{address: 0x2f09, sign: -1}]);
  assert.strictEqual(grid.scale, 1);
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

test('the retired entities are the ones that are no longer published', () => {
  const {FIELDS, RETIRED_FIELDS} = require('../build/src/registers.js');
  const names = new Set(FIELDS.map((f) => f.name));
  for (const name of RETIRED_FIELDS) {
    assert.ok(!names.has(name), `${name} must not be published any more`);
  }
  // the three that were actually left on the broker by earlier versions
  for (const name of ['ac_couple_voltage', 'grid_current', 'daily_energy']) {
    assert.ok(RETIRED_FIELDS.includes(name), `${name} must be retired`);
  }
});

test("the meter's power registers are read as unsigned", () => {
  const {FIELDS} = require('../build/src/registers.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  // the meter's registers hold magnitudes in tenths of a watt, so they run out
  // of room at 6553.5 W; a signed read turns anything above 3276.7 W negative
  for (const name of ['ac_coupler_power', 'house_load']) {
    assert.strictEqual(byName[name].kind, 'u16', `${name} must be unsigned`);
    assert.strictEqual(byName[name].scale, 0.1);
    assert.deepStrictEqual(byName[name].plausible, [0, 6553]);
  }
  // the grid meter and the battery really are signed
  assert.strictEqual(byName.grid_import_power.kind, 's16');
  assert.strictEqual(byName.battery_power.kind, 's16');
});

test('the inverter\'s own AC measurement and diagnostics are published', () => {
  // The Senergy/APD Modbus protocol (V1.2): 0x1001-0x1004 are the inverter's
  // own L1 voltage / current / power (S32, 0.1 W), independent of the grid
  // meter; 0x101D is its mode; 0x101E-0x1020 and 0x2013 are the error words.
  // On 29-12 the meter-fed grid_voltage fell to 10.7 V while these still read
  // 234.8 V, 3.21 A and -737.3 W (0xFFFF/E333) - so they are what shows a
  // meter fault is a metre fault and not the grid.
  const {FIELDS} = require('../build/src/registers.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  assert.strictEqual(byName.inverter_voltage.address, 0x1001);
  assert.strictEqual(byName.inverter_voltage.kind, 'u16');
  assert.strictEqual(byName.inverter_voltage.scale, 0.1);
  assert.strictEqual(byName.inverter_current.address, 0x1002);
  assert.strictEqual(byName.inverter_current.scale, 0.01);
  assert.strictEqual(byName.inverter_power.address, 0x1003);
  assert.strictEqual(byName.inverter_power.kind, 's32be');
  assert.strictEqual(byName.inverter_power.scale, 0.1);
  assert.ok(byName.inverter_power.plausible[0] < 0, 'signed: can go negative');
  assert.strictEqual(byName.inverter_mode.address, 0x101d);
  assert.strictEqual(byName.error_code_1.address, 0x101e);
  assert.strictEqual(byName.error_code_2.address, 0x101f);
  assert.strictEqual(byName.error_code_3.address, 0x1020);
  assert.strictEqual(byName.battery_error.address, 0x2013);
  assert.match(byName.error_code_3.description, /meter lost/i);
  assert.match(byName.error_code_3.description, /meter lost \(CJ\)/);
  assert.match(byName.error_code_2.description, /grid under voltage/i);
  assert.match(byName.error_code_2.description, /grid under voltage \(A1\)/);
  assert.match(byName.error_code_2.description, /grid absent \(A2\)/);
  assert.match(byName.battery_error.description, /inverter-BMS/i);
  // the app / user-manual fault code letters the app's Log page shows
  assert.match(byName.battery_error.description, /under voltage.*\(D3\)/);
  assert.match(byName.battery_error.description, /abnormal \(D7\)/);
  assert.match(byName.battery_error.description, /inverter-BMS \(D8\)/);
});

test('the liveness counter is read on every poll', () => {
  const {EXTRA_ADDRESSES, LIVENESS_COUNTER} = require('../build/src/registers.js');
  assert.strictEqual(LIVENESS_COUNTER, 0x1064);
  assert.ok(
    EXTRA_ADDRESSES.includes(LIVENESS_COUNTER),
    'the free-running counter has to be read so a frozen dongle can be spotted',
  );
});

test('each grid energy counter is the daily one of its pair', () => {
  // The vendor app's Grid page settles this: on 13-12 at 05:10 it showed
  // "Total feeder Energy 55kWh", "Total grid consumption 4kWh" and both daily
  // figures at 0.  The registers at that moment were 0x1309 = 55.19 kWh,
  // 0x1307 = 4.30 kWh, 0x1335 = 0.19 kWh and 0x1369 = 0.91 kWh.
  //
  // Note that the meter's *totals* are not a safe guide: they get reset when
  // the meter is re-registered, so a daily counter can read higher than the
  // total it belongs to.
  const {FIELDS} = require('../build/src/registers.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  const daily = byName.grid_daily_import_energy;
  const total = byName.grid_total_import_energy;
  assert.strictEqual(daily.stateClass, 'total', 'a daily counter resets');
  assert.strictEqual(total.stateClass, 'total_increasing', 'a total never resets');
  assert.strictEqual(byName.grid_daily_feeder_energy.stateClass, 'total');
  assert.strictEqual(byName.grid_total_feeder_energy.stateClass, 'total_increasing');
});

test('readings that cannot be real are kept out', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const {saneValue} = require('../build/src/sanity.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  const none = new Map();
  const daily = byName.grid_daily_feeder_energy;
  const total = byName.grid_total_feeder_energy;
  const soc = byName.battery_soc;

  // a counter cannot jump by 12 kWh between two polls
  assert.strictEqual(saneValue(daily, 1, 12, none), 1);
  assert.strictEqual(saneValue(daily, 13, 12, none), 1, 'the 12 kWh spike is kept out');
  // a running total never goes down
  assert.strictEqual(saneValue(total, 5, 12, none), 5);
  assert.strictEqual(saneValue(total, 4, 12, none), 5, 'a total cannot go down');
  // a daily counter resets at midnight, and only then
  assert.strictEqual(saneValue(daily, 0.2, 23, none), 0.2, 'the midnight reset is allowed');
  assert.strictEqual(saneValue(daily, 0.2, 12, none), 0.2, 'the reset value is kept');
  // a battery cannot go from 90 % to 0 % between two polls
  assert.strictEqual(saneValue(soc, 90, 12, none), 90);
  assert.strictEqual(saneValue(soc, 0, 12, none), 90, 'the stale zero is kept out');
});

test('a daily counter may not be more than the total it belongs to', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const {saneValue} = require('../build/src/sanity.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  const daily = byName.grid_daily_import_energy;
  const total = byName.grid_total_import_energy;
  // the meter served a stale total, so the daily it derives from it is too big
  const others = new Map([[total.name, 5.09]]);
  assert.strictEqual(saneValue(daily, 1, 12, others), 1);
  assert.strictEqual(
    saneValue(daily, 8.51, 12, others),
    1,
    'a daily bigger than its total is kept out',
  );
});

test('a negative amount of energy is kept out', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const {saneValue} = require('../build/src/sanity.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  // a field of its own, so it does not share its history with the test above
  const daily = byName.load_daily_energy;
  const none = new Map();
  // the dongle works the daily counters out by subtracting a snapshot taken at
  // midnight, so a stale reading of the total can make the daily one negative
  assert.strictEqual(saneValue(daily, 2, 12, none), 2);
  assert.strictEqual(saneValue(daily, -1.5, 12, none), 2, 'a negative daily is kept out');
});

test('the running hours and the grid meter current are decoded', () => {
  const {FIELDS} = require('../build/src/registers.js');
  const byName = Object.fromEntries(FIELDS.map((f) => [f.name, f]));
  // 0x1024 is the CloudInverter H-Total
  assert.strictEqual(byName.running_hours.address, 0x1024);
  assert.strictEqual(byName.running_hours.kind, 'u16');
  assert.strictEqual(byName.running_hours.unit, 'h');
  // 0x131D/0x131E is the measured grid L1 current (S32, 0.01 A)
  assert.strictEqual(byName.grid_meter_current.address, 0x131d);
  assert.strictEqual(byName.grid_meter_current.kind, 's32be');
  assert.strictEqual(byName.grid_meter_current.scale, 0.01);
  assert.strictEqual(byName.grid_meter_current.unit, 'A');
});
