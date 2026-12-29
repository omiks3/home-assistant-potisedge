const test = require('node:test');
const assert = require('node:assert');

const {checkTarget} = require('../build/src/webui.js');
const {GRID_PARAMETERS, SETTINGS} = require('../build/src/control.js');

test('a setting that can be written by name can be written', () => {
  const result = checkTarget('charge_1_power', 5000);
  assert.strictEqual(result.error, undefined);
  assert.ok(result.address !== undefined);
});

test('the charge frequency accepts once or everyday only', () => {
  assert.strictEqual(checkTarget('charge_1_frequency', 0).error, undefined);
  assert.strictEqual(checkTarget('charge_1_frequency', 1).error, undefined);
  assert.ok(checkTarget('charge_1_frequency', 2).error !== undefined);
  assert.ok(checkTarget('charge_1_frequency', -1).error !== undefined);
});

test('the work mode accepts only its three real values', () => {
  // 0 self-consumption, 1 feed-in priority, 3 back-up; 2 is not a work mode
  // on this firmware (0x1A18 = 1049)
  assert.strictEqual(checkTarget('hybrid_work_mode', 0).error, undefined);
  assert.strictEqual(checkTarget('hybrid_work_mode', 1).error, undefined);
  assert.strictEqual(checkTarget('hybrid_work_mode', 3).error, undefined);
  assert.ok(checkTarget('hybrid_work_mode', 2).error !== undefined);
  assert.ok(checkTarget('hybrid_work_mode', 4).error !== undefined);
});

test('the new switches and limits accept their ranges', () => {
  assert.strictEqual(checkTarget('time_based_control', 0).error, undefined);
  assert.strictEqual(checkTarget('time_based_control', 1).error, undefined);
  assert.ok(checkTarget('time_based_control', 2).error !== undefined);
  assert.strictEqual(checkTarget('capacity_mode', 0).error, undefined);
  assert.strictEqual(checkTarget('capacity_mode', 1).error, undefined);
  assert.ok(checkTarget('capacity_mode', 2).error !== undefined);
  assert.strictEqual(checkTarget('charge_by_grid_end_soc', 100).error, undefined);
  assert.ok(checkTarget('charge_by_grid_end_soc', 101).error !== undefined);
  // the voltage is in V, with the register in tenths
  assert.strictEqual(
    checkTarget('charge_by_grid_end_voltage', 60).error,
    undefined,
  );
  assert.strictEqual(
    checkTarget('charge_by_grid_end_voltage', 59.5).error,
    undefined,
  );
  assert.ok(checkTarget('charge_by_grid_end_voltage', 61).error !== undefined);
});

test('a time is checked against the range a time can have', () => {
  assert.strictEqual(checkTarget('charge_1_start_time', 301).error, undefined);
  assert.strictEqual(checkTarget('charge_1_start_time', 5).error, undefined);
  assert.ok(checkTarget('charge_1_start_time', 2359).error === undefined);
  // 24:00 is not a time
  assert.ok(checkTarget('charge_1_start_time', 2400).error !== undefined);
  assert.ok(checkTarget('charge_1_start_time', 9999).error !== undefined);
  // nor is a minute past 59 or a fractional time
  assert.ok(checkTarget('charge_1_start_time', 1760).error !== undefined);
  assert.ok(checkTarget('charge_1_start_time', 2360).error !== undefined);
  assert.ok(checkTarget('charge_1_start_time', 301.5).error !== undefined);
  // the same rule applies when the register is addressed directly
  assert.ok(checkTarget('0x2102', 1760).error !== undefined);
});

test('a setting that may not be written is refused, however it is named', () => {
  // the grid protection parameters are read only: the app's own page cannot
  // change them either, so neither the command channel nor the web page may
  for (const parameter of GRID_PARAMETERS) {
    const result = checkTarget(parameter.name, 100);
    assert.ok(
      result.error !== undefined,
      `${parameter.name} should not be writable`,
    );
    assert.strictEqual(result.address, undefined);
    // and by their address as well
    const byAddress = checkTarget(`0x${parameter.address.toString(16)}`, 100);
    assert.ok(byAddress.error !== undefined);
    assert.strictEqual(byAddress.address, undefined);
  }
});

test('a setting by name is refused when its register may not be written', () => {
  // a setting that was named but that sits in a read only register must still
  // be refused - being known by name is not a licence to write it
  const readOnly = GRID_PARAMETERS[0].address;
  SETTINGS['a_setting_that_may_not_be_written'] = {
    address: readOnly,
    name: 'A setting that may not be written',
  };
  try {
    const result = checkTarget('a_setting_that_may_not_be_written', 100);
    assert.ok(result.error !== undefined);
    assert.strictEqual(result.address, undefined);
  } finally {
    delete SETTINGS['a_setting_that_may_not_be_written'];
  }
});

test('a register outside the settings blocks is refused', () => {
  // the dongle's own view of the settings is read only
  const result = checkTarget('0x1A33', 700);
  assert.ok(result.error !== undefined);
  assert.strictEqual(result.address, undefined);
});

test('a setting that is not known at all is refused', () => {
  assert.ok(checkTarget('no_such_setting', 1).error !== undefined);
  assert.ok(checkTarget('0x9999', 1).error !== undefined);
});
