const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('the state is written and read back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'potisedge-state-'));
  const file = path.join(dir, 'state.json');
  process.env.POTISEDGE_STATE_FILE = file;

  const {loadState, saveState} = require('../build/src/state.js');
  // nothing there yet
  const empty = loadState();
  assert.deepStrictEqual(empty.snapshots, {});
  assert.deepStrictEqual(empty.values, {});

  saveState({
    snapshots: {grid_daily_import_energy: 4.1},
    values: {house_load: 287},
    rawDailies: {grid_daily_import_energy: 91},
    snapshotDates: {grid_daily_import_energy: '2026-12-13'},
    resetDates: {grid_daily_import_energy: '2026-12-13'},
    nowWindows: {discharge_now: {start: 4352, end: 6143}},
    batteryTracker: {
      initialized: true,
      chargeTotal: 10,
      dischargeTotal: 20,
      remaining: 12.5,
      chargedSinceFull: 1,
      dischargedSinceFull: 2,
      lastFullCharge: '2026-12-23T03:00:00.000Z',
      atFull: false,
    },
  });

  const back = loadState();
  assert.strictEqual(back.snapshots.grid_daily_import_energy, 4.1);
  assert.strictEqual(back.values.house_load, 287);
  assert.strictEqual(back.rawDailies.grid_daily_import_energy, 91);
  assert.strictEqual(
    back.snapshotDates.grid_daily_import_energy,
    '2026-12-13',
  );
  assert.strictEqual(back.resetDates.grid_daily_import_energy, '2026-12-13');
  assert.deepStrictEqual(back.nowWindows.discharge_now, {start: 4352, end: 6143});
  assert.strictEqual(back.batteryTracker.remaining, 12.5);
  assert.strictEqual(back.batteryTracker.lastFullCharge, '2026-12-23T03:00:00.000Z');

  fs.rmSync(dir, {recursive: true, force: true});
});

test('a corrupt state file does not stop the add-on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'potisedge-state-'));
  const file = path.join(dir, 'state.json');
  process.env.POTISEDGE_STATE_FILE = file;
  fs.writeFileSync(file, 'this is not json');

  const {loadState} = require('../build/src/state.js');
  const state = loadState();
  assert.deepStrictEqual(state.snapshots, {});
  assert.deepStrictEqual(state.values, {});

  fs.rmSync(dir, {recursive: true, force: true});
});

test('the sanity history survives a restart', () => {
  const {saneValue, sanityHistory, restoreSanity} = require('../build/src/sanity.js');
  const {FIELDS} = require('../build/src/registers.js');
  const field = FIELDS.find((f) => f.name === 'load_total_energy');
  const none = new Map();

  assert.strictEqual(saneValue(field, 80, 12, none), 80);
  assert.strictEqual(saneValue(field, 200, 12, none), 80, 'the jump is kept out');

  // save it and put it back, as a restart would
  const history = sanityHistory();
  restoreSanity({});
  assert.strictEqual(saneValue(field, 200, 12, none), 200, 'without the history it is taken as it is');
  restoreSanity(history);
  assert.strictEqual(saneValue(field, 200, 12, none), 80, 'with the history the jump is still kept out');
});
