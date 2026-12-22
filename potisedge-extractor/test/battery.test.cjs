const test = require('node:test');
const assert = require('node:assert');

const {
  BATTERY_TRACKER_FIELDS,
  DEFAULT_BATTERY_CAPACITY_KWH,
  counterDelta,
  updateBatteryTracker,
} = require('../build/src/battery.js');

const CAPACITY = 28.8;
const close = (actual, expected, what, margin = 1e-6) =>
  assert.ok(
    Math.abs(actual - expected) < margin,
    `${what}: expected ${expected}, got ${actual}`,
  );

test('the tracker starts from the SoC the inverter reports', () => {
  const result = updateBatteryTracker(
    undefined,
    {soc: 11, chargeTotal: 10, dischargeTotal: 20, power: 500},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  assert.ok(result.reading, 'a reading is published');
  assert.strictEqual(result.reading.modbusSoc, 11);
  assert.strictEqual(result.reading.socDifference, 0);
  close(result.reading.remaining, (CAPACITY * 11) / 100, 'remaining');
  close(result.reading.estimatedSoc, 11, 'estimated SoC');
  assert.strictEqual(result.reading.chargedSinceFull, 0);
  assert.strictEqual(result.reading.dischargedSinceFull, 0);
  assert.strictEqual(result.reading.lastFullCharge, undefined);
});

test('energy out lowers the estimate even while the Modbus SoC sits still', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 11, chargeTotal: 10, dischargeTotal: 20, power: 1000},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  // 2 kWh discharged, but the inverter's SoC is still reading 11 %
  const second = updateBatteryTracker(
    first.state,
    {soc: 11, chargeTotal: 10, dischargeTotal: 22, power: 1000},
    CAPACITY,
    '2026-12-23T02:00:00.000Z',
  );
  close(second.reading.dischargedSinceFull, 2, 'discharged since full');
  close(second.reading.remaining, (CAPACITY * 11) / 100 - 2, 'remaining');
  close(
    second.reading.estimatedSoc,
    ((CAPACITY * 11) / 100 - 2) / CAPACITY * 100,
    'estimated SoC',
  );
  close(
    second.reading.socDifference,
    second.reading.estimatedSoc - 11,
    'difference from the Modbus SoC',
  );
  assert.ok(second.reading.socDifference < -6, 'the gap is visible');
  assert.strictEqual(second.fullReset, false);
});

test('charging adds to the count and the estimate', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 50, chargeTotal: 10, dischargeTotal: 20, power: -2000},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  const second = updateBatteryTracker(
    first.state,
    {soc: 60, chargeTotal: 12.88, dischargeTotal: 20, power: -2000},
    CAPACITY,
    '2026-12-23T01:00:00.000Z',
  );
  close(second.reading.chargedSinceFull, 2.88, 'charged since full');
  close(second.reading.estimatedSoc, 60, 'estimated SoC');
  close(second.reading.socDifference, 0, 'no difference');
});

test('a full charge resets the counters', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 90, chargeTotal: 10, dischargeTotal: 20, power: -1000},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  // charging to 100 % adds 3.5 kWh, and the inverter reports 100 %
  const full = updateBatteryTracker(
    first.state,
    {soc: 100, chargeTotal: 13.5, dischargeTotal: 20, power: -50},
    CAPACITY,
    '2026-12-23T03:00:00.000Z',
  );
  assert.strictEqual(full.fullReset, true);
  assert.strictEqual(full.reading.chargedSinceFull, 0);
  assert.strictEqual(full.reading.dischargedSinceFull, 0);
  close(full.reading.remaining, CAPACITY, 'remaining');
  close(full.reading.estimatedSoc, 100, 'estimated SoC');
  assert.strictEqual(
    full.reading.lastFullCharge,
    '2026-12-23T03:00:00.000Z',
  );
});

test('sitting at full does not reset again until the battery leaves full', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 100, chargeTotal: 10, dischargeTotal: 20, power: 0},
    CAPACITY,
    '2026-12-23T03:00:00.000Z',
  );
  assert.ok(first.reading.lastFullCharge);
  const second = updateBatteryTracker(
    first.state,
    {soc: 100, chargeTotal: 10, dischargeTotal: 20.1, power: 200},
    CAPACITY,
    '2026-12-23T04:00:00.000Z',
  );
  assert.strictEqual(second.fullReset, false);
  assert.strictEqual(
    second.reading.lastFullCharge,
    '2026-12-23T03:00:00.000Z',
  );
  // discharging down below the hysteresis clears the full flag
  const down = updateBatteryTracker(
    second.state,
    {soc: 97, chargeTotal: 10, dischargeTotal: 22, power: 200},
    CAPACITY,
    '2026-12-23T06:00:00.000Z',
  );
  assert.strictEqual(down.state.atFull, false);
  // and reaching 100 % again is a new full charge
  const again = updateBatteryTracker(
    down.state,
    {soc: 100, chargeTotal: 13, dischargeTotal: 22, power: -50},
    CAPACITY,
    '2026-12-24T03:00:00.000Z',
  );
  assert.strictEqual(again.fullReset, true);
  assert.strictEqual(
    again.reading.lastFullCharge,
    '2026-12-24T03:00:00.000Z',
  );
});

test('a full charge is recognised from the energy when the Modbus SoC is stuck', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 11, chargeTotal: 10, dischargeTotal: 20, power: -3000},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  // 25.7 kWh goes in, which fills the 28.8 kWh pack (starting from 11 %)
  const fullButStuck = updateBatteryTracker(
    first.state,
    {soc: 11, chargeTotal: 35.7, dischargeTotal: 20, power: -3000},
    CAPACITY,
    '2026-12-23T08:00:00.000Z',
  );
  // it is still charging, so this is not a full charge yet
  assert.strictEqual(fullButStuck.fullReset, false);
  // the charge stops and the battery settles - now it is full
  const stopped = updateBatteryTracker(
    fullButStuck.state,
    {soc: 11, chargeTotal: 35.7, dischargeTotal: 20, power: -20},
    CAPACITY,
    '2026-12-23T08:30:00.000Z',
  );
  assert.strictEqual(stopped.fullReset, true);
  assert.strictEqual(stopped.reading.chargedSinceFull, 0);
  assert.strictEqual(
    stopped.reading.lastFullCharge,
    '2026-12-23T08:30:00.000Z',
  );
  close(stopped.reading.remaining, CAPACITY, 'remaining');
});

test('the battery counters wrap at 655.36 kWh', () => {
  close(counterDelta(655.0, 0.2), 0.56, 'wrapped delta');
  close(counterDelta(10, 9.9), 0, 'a small backward step is ignored');
  close(counterDelta(undefined, 10), 0, 'no previous value');
});

test('a counter reset does not take the tracker backwards', () => {
  const first = updateBatteryTracker(
    undefined,
    {soc: 50, chargeTotal: 100, dischargeTotal: 100, power: 0},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  const reset = updateBatteryTracker(
    first.state,
    {soc: 50, chargeTotal: 0.2, dischargeTotal: 0.1, power: 0},
    CAPACITY,
    '2026-12-23T01:00:00.000Z',
  );
  close(reset.reading.chargedSinceFull, 0, 'no charge added');
  close(reset.reading.dischargedSinceFull, 0, 'no discharge added');
  close(reset.reading.estimatedSoc, 50, 'estimate unchanged');
  // and the counter is followed again from its new value
  const next = updateBatteryTracker(
    reset.state,
    {soc: 50, chargeTotal: 1.2, dischargeTotal: 0.1, power: 0},
    CAPACITY,
    '2026-12-23T02:00:00.000Z',
  );
  close(next.reading.chargedSinceFull, 1, 'the new count is followed');
});

test('the tracker waits for a SoC before publishing anything', () => {
  const result = updateBatteryTracker(
    undefined,
    {chargeTotal: 10, dischargeTotal: 20},
    CAPACITY,
    '2026-12-23T00:00:00.000Z',
  );
  assert.strictEqual(result.reading, undefined);
  assert.strictEqual(result.state.initialized, false);
});

test('the tracker publishes the fields for a separate device', () => {
  const names = BATTERY_TRACKER_FIELDS.map((f) => f.name);
  for (const name of [
    'battery_tracker_charged_since_full',
    'battery_tracker_discharged_since_full',
    'battery_tracker_soc_estimate',
    'battery_tracker_soc_difference',
    'battery_tracker_last_full_charge',
  ]) {
    assert.ok(names.includes(name), `${name} exists`);
  }
  assert.strictEqual(
    BATTERY_TRACKER_FIELDS.find(
      (f) => f.name === 'battery_tracker_last_full_charge',
    ).timestamp,
    true,
  );
  assert.strictEqual(DEFAULT_BATTERY_CAPACITY_KWH, 28.8);
});
