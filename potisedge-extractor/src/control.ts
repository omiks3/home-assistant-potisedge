/**
 * The inverter's settings.
 *
 * The dongle passes Modbus writes on to the inverter, so the settings on the
 * app's Work mode page can be read and written from here:
 *
 *   * function code 6 (write one register) and function code 16 (write
 *     several) are both accepted by the dongle, and the value is read back
 *     to check it took;
 *
 *   * the registers in the 0x5000 block are the settings the app's Work mode
 *     page is made of - they are the writable ones;
 *
 *   * the 0x2100 block holds the time-based control: a charge slot and a
 *     discharge slot, three of each.
 *
 * What is known about the time-based control was worked out by matching the
 * values against the app's own page (15-12 18:48) and the register list in
 * the Senergy/APD-family Modbus protocol (V1.2):
 *
 *   app: Charge time 1      Start 00:00  End 00:00  Charge power 6000
 *                            Charge end SOC 100
 *        Discharge time 1   Start 00:00  End 00:00  Discharge power 6000
 *                            Discharge end SOC 10
 *
 *   0x2168  0      high word of the 32-bit charge power of slot 1
 *   0x2169  6000   low word of the charge power of slot 1
 *   0x216A  100    the charge end SOC of slot 1
 *   0x216B  600    charge end battery voltage of slot 1, 0.1 V (60.0 V)
 *   0x216C  0      high word of the 32-bit discharge power of slot 1
 *   0x216D  6000   low word of the discharge power of slot 1
 *   0x216E  10     the discharge end SOC of slot 1
 *   0x216F  400    discharge end battery voltage of slot 1, 0.1 V (40.0 V)
 *
 * and then the same four registers for each of the six slots (charge 1,
 * discharge 1, charge 2, discharge 2, charge 3, discharge 3): 0x2168-0x217F.
 * 0x2180 (550 seen) is one more register after the last slot whose meaning
 * is not known.  The end-voltage registers are the ones the notes called
 * "600 for every charge slot and 400 for every discharge slot": they are the
 * battery voltage at which the slot stops - 0 not used (so an end SOC alone
 * stops it), and 0x216F read 2345 (234.5 V) once on 29-12 - impossible for a
 * 48 V battery, and cleared by a restart.
 *
 * The times are in the dongle's own block, in HHMM:
 *
 *   0x5032  0      the start time of the first slot
 *   0x5034  0      the end time of the first slot
 *
 * The work mode and switches were decoded on 29-12-2026 from the CloudInverter
 * portal's own Remote Setting form (the field -> register map in its frontend
 * JavaScript) and confirmed against the live registers and the portal's
 * shadow:
 *
 *   0x2100  Work mode             0 Self-consumption, 1 Feed-in priority,
 *                                 3 Back-up (2 was Time-based control on
 *                                 firmware with 0x1A18 < 1047; this unit's
 *                                 0x1A18 is 1049, so the options are 0/1/3)
 *   0x214C  Time-based Control    switch: 1 on, 0 off
 *   0x2124  Capacity Mode         0 SOC(%), 1 Voltage(V)
 *   0x2115  Charge by Grid        switch: 1 on, 0 off
 *   0x2117  Charge by grid to     SOC %, when Capacity Mode is SOC(%)
 *   0x2148  Charge by grid end    battery voltage, 0.1 V, when Capacity Mode
 *           battery voltage      is Voltage(V) (600 = 60.0 V)
 *   0x1A18  feature/version gate  >= 1047 enables the 0x214C switch;
 *                                 >= 1049 enables Capacity Mode and the
 *                                 voltage-end fields
 *
 * The Frequency of time pair 2 is 0x2106 and of pair 3 is 0x210B (0 Once,
 * 1 Everyday).  The whole of the dongle's settings block is still published
 * and can be written by address.
 */
import type {Field} from './registers';

/** A setting that can be read and written. */
export interface Setting {
  /** the Modbus register */
  address: number;
  /** what the setting is called in the app */
  name: string;
  /** what the number means */
  unit?: string;
  /** the lowest value the inverter will take */
  min?: number;
  /** the highest value the inverter will take */
  max?: number;
  /** how much the value moves by */
  step?: number;
  /** a time of day, shown as HH:MM and written as HHMM */
  time?: boolean;
  /** a switch: 0 or 1, published as a switch entity rather than a number */
  switch?: boolean;
  /** an icon for a switch entity */
  icon?: string;
  /**
   * How the time is packed into the register.
   *
   *  - `hhmm` - the hour in the hundreds and the minute in the tens: 10:15
   *    is 1015.
   *  - `packed` - the hour in the high byte and the minute in the low one:
   *    10:15 is 2575.  This is how the inverter keeps the times of its
   *    time-based control slots.
   */
  timeFormat?: 'hhmm' | 'packed';
  /** the values it can be set to, for a drop down */
  options?: string[];
  /**
   * The register values the options stand for, when they are not simply the
   * option's index.  Work mode, for example, has options 0, 1 and 3.
   */
  optionValues?: number[];
  /**
   * Multiply the register by this to get the value shown to the user (0.1
   * for the tenths-of-a-volt registers).  Written values are divided by it.
   */
  scale?: number;
  /** what is known about it */
  note?: string;
}

/** The raw register value of an option, by its index in setting.options. */
export function optionValue(setting: Setting, index: number): number {
  return setting.optionValues?.[index] ?? index;
}

/** The option label for a raw register value. */
export function optionText(setting: Setting, value: number): string {
  const index = setting.optionValues
    ? setting.optionValues.indexOf(value)
    : value;
  const label = setting.options?.[index];
  return label ?? String(value);
}

/** A setting's value as shown to the user (register value times scale). */
export function settingDisplayValue(setting: Setting, value: number): number {
  const scale = setting.scale ?? 1;
  if (scale === 1) return value;
  return Math.round(value * scale * 1000) / 1000;
}

/** A value the user wrote as the raw register value to write. */
export function settingRegisterValue(setting: Setting, value: number): number {
  const scale = setting.scale ?? 1;
  return scale === 1 ? Math.round(value) : Math.round(value / scale);
}

/**
 * The time-based control: a charge slot and a discharge slot, three of each.
 *
 * Each slot is four consecutive registers: the 32-bit power limit (high
 * word, then low word, watts), the SOC to stop at (0-100 %), and the battery
 * voltage to stop at in 0.1 V (0 = no voltage limit set).  The high word of
 * the power is always 0 at the 6000 W maximum; it is kept so the whole slot
 * can be read and written as one block.  See registers.test / control.test.
 */
export const SLOTS: Array<{
  index: number;
  kind: 'charge' | 'discharge';
  powerHigh: number;
  power: number;
  endSoc: number;
  endVoltage: number;
}> = [
  {index: 1, kind: 'charge', powerHigh: 0x2168, power: 0x2169, endSoc: 0x216a, endVoltage: 0x216b},
  {index: 1, kind: 'discharge', powerHigh: 0x216c, power: 0x216d, endSoc: 0x216e, endVoltage: 0x216f},
  {index: 2, kind: 'charge', powerHigh: 0x2170, power: 0x2171, endSoc: 0x2172, endVoltage: 0x2173},
  {index: 2, kind: 'discharge', powerHigh: 0x2174, power: 0x2175, endSoc: 0x2176, endVoltage: 0x2177},
  {index: 3, kind: 'charge', powerHigh: 0x2178, power: 0x2179, endSoc: 0x217a, endVoltage: 0x217b},
  {index: 3, kind: 'discharge', powerHigh: 0x217c, power: 0x217d, endSoc: 0x217e, endVoltage: 0x217f},
];

/**
 * The frequency of a time-based control window, as the app shows it.
 *
 * The app shows Charge time 1's Frequency as Once or Everyday. Setting it to
 * Everyday on 23-12 changed register `0x2101` from 0 to 1 and left every other
 * setting register alone, so 0 is Once and 1 is Everyday.
 */
export const FREQUENCY_OPTIONS = ['Once', 'Everyday'];

/**
 * The times of the time-based control, in the inverter's own registers.
 *
 * They are at `0x2102`-`0x210F`, in five register groups: a register for
 * something else and then the four times - the charge slot's start and end,
 * and the discharge slot's start and end.
 *
 * The app's Work mode page showed 11:11, 12:12 and so on, and the registers
 * held 2827, 3084, 5397, 5654: the hour in the high byte and the minute in
 * the low one, so 10:15 is 2575.  A window with the Frequency set to *Once*
 * fires and then the times are gone again, which is how they were found: the
 * ones that had fired read zero, and the ones that had not still held their
 * values.
 */
export const SLOT_TIMES: Array<{
  index: number;
  kind: 'charge' | 'discharge';
  start: number;
  end: number;
}> = [
  {index: 1, kind: 'charge', start: 0x2102, end: 0x2103},
  {index: 1, kind: 'discharge', start: 0x2104, end: 0x2105},
  {index: 2, kind: 'charge', start: 0x2107, end: 0x2108},
  {index: 2, kind: 'discharge', start: 0x2109, end: 0x210a},
  {index: 3, kind: 'charge', start: 0x210c, end: 0x210d},
  {index: 3, kind: 'discharge', start: 0x210e, end: 0x210f},
];

/**
 * Pack a time into a register.
 *
 * `hhmm` is the hour in the hundreds and the minute in the tens; `packed` is
 * the hour in the high byte and the minute in the low one.
 */
export function timeToRegister(format: 'hhmm' | 'packed', hhmm: number): number {
  const hour = Math.floor(hhmm / 100);
  const minute = hhmm % 100;
  if (format === 'packed') return hour * 256 + minute;
  return hour * 100 + minute;
}

/** The time a register holds, as HH:MM. */
export function registerToTime(
  format: 'hhmm' | 'packed',
  value: number,
): string {
  const hour = format === 'packed' ? Math.floor(value / 256) : Math.floor(value / 100);
  const minute = format === 'packed' ? value % 256 : value % 100;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** A packed time as minutes since midnight. */
export function packedToMinutes(value: number): number {
  return Math.floor(value / 256) * 60 + (value % 256);
}

/**
 * Is a window open at this minute of the day?
 *
 * A window with no start or no end is not set at all - the inverter clears
 * both when a "once" window has run.
 */
export function windowOpen(
  start: number,
  end: number,
  nowMinutes: number,
): boolean {
  if (start === 0 || end === 0) return false;
  return packedToMinutes(start) <= nowMinutes && nowMinutes < packedToMinutes(end);
}

/**
 * Has a battery reached the SOC limit of the window it is running in?
 *
 * A forced charge window stops when the battery reaches its end SOC, and a
 * forced discharge window stops when it falls to its end SOC.  The inverter
 * does not clear the window when that happens: while a discharge window stays
 * open at the end SOC the battery stops supplying the house as well, so the
 * house imports from the grid.  Closing the window returns the inverter to
 * normal self-consumption.
 */
export function nowWindowReached(
  kind: 'charge' | 'discharge',
  soc: number,
  endSoc: number,
): boolean {
  return kind === 'charge' ? soc >= endSoc : soc <= endSoc;
}

/**
 * The grid protection parameters, as the app's Grid Parameters page shows them.
 *
 * These are read only - the app's page cannot change them either - so they
 * are written by nobody and refused by the command channel.
 *
 * Matched against the app's page (16-12 05:41) by the values it shows:
 *
 *   app: Frequency High Loss Level L1 52 Hz           0x5022 holds 5200
 *        Frequency Low loss Level L1 47 Hz            0x2110 holds 47
 *        Voltage Low Loss Level L1 180 V             0x5063 holds 1800
 *        Voltage Low Loss Level L2 70 V              0x1A33 holds 700
 *        First Connect Power Gradient 17 %/min    0x5019 holds 17
 *        Reconnect Power Gradient 17 %/min        0x5029 holds 17
 *        Grid First Connection Voltage High 999.9 V  0x5072 holds 9999
 *        Grid First Connection Frequency High 99.9 Hz 0x5070 holds 9990
 *        Grid Reconnection Voltage High 253 V     0x5027 holds 2530
 *        Grid Reconnection Voltage Low 195.5 V    0x5028 holds 1955
 *        Grid Reconnection Frequency High 50.15 Hz   0x5014 holds 5015
 *        Frequency High Loss Time L1 200 ms          0x501D holds 200
 *        Voltage Low Loss Time L1 11000 ms       0x504F holds 110 (100 ms)
 *
 * The ones the app shows that are not in the dongle's map at all - the voltage
 * high loss levels, the loss times and the reconnection frequency low limit -
 * the app keeps in the cloud.
 */
export const GRID_PARAMETERS: Array<{
  name: string;
  address: number;
  unit: string;
  scale: number;
  note: string;
}> = [
  {name: 'grid_freq_high_loss', address: 0x5022, unit: 'Hz', scale: 0.01,
   note: 'Frequency High Loss Level L1'},
  {name: 'grid_freq_low_loss', address: 0x2110, unit: 'Hz', scale: 1,
   note: 'Frequency Low loss Level L1'},
  {name: 'grid_voltage_low_loss_l1', address: 0x5063, unit: 'V', scale: 0.1,
   note: 'Voltage Low Loss Level L1'},
  {name: 'grid_voltage_low_loss_l2', address: 0x1a33, unit: 'V', scale: 0.1,
   note: 'Voltage Low Loss Level L2'},
  {name: 'grid_first_connect_power_gradient', address: 0x5019, unit: '%/min',
   scale: 1, note: 'First Connect Power Gradient'},
  {name: 'grid_reconnect_power_gradient', address: 0x5029, unit: '%/min',
   scale: 1, note: 'Reconnect Power Gradient'},
  {name: 'grid_first_connect_voltage_high', address: 0x5072, unit: 'V',
   scale: 0.1, note: 'Grid First Connection Voltage High Limit'},
  {name: 'grid_first_connect_frequency_high', address: 0x5070, unit: 'Hz',
   scale: 0.01, note: 'Grid First Connection Frequency High Limit'},
  {name: 'grid_reconnect_voltage_high', address: 0x5027, unit: 'V', scale: 0.1,
   note: 'Grid Reconnection Voltage High Limit'},
  {name: 'grid_reconnect_voltage_low', address: 0x5028, unit: 'V', scale: 0.1,
   note: 'Grid Reconnection Voltage Low Limit'},
  {name: 'grid_reconnect_frequency_high', address: 0x5014, unit: 'Hz',
   scale: 0.01, note: 'Grid Reconnection Frequency High Limit'},
  {name: 'grid_freq_high_loss_time', address: 0x501d, unit: 'ms', scale: 1,
   note: 'Frequency High Loss Time Level L1'},
  {name: 'grid_delay_time', address: 0x505b, unit: 's', scale: 1,
   note: 'A connect or reconnect delay time'},
];

/** The registers that may not be written, whatever else is allowed. */
export const READ_ONLY: number[] = GRID_PARAMETERS.map((p) => p.address);

/**
 * The settings that can be written by name.
 *
 * The work mode block, the switches and the time-based control slots are all
 * named below after the CloudInverter portal decode (29-12-2026); the rest of
 * the 0x5000 block can still be written by address.
 */
export const SETTINGS: Record<string, Setting> = {};

for (const slot of SLOTS) {
  const prefix = `${slot.kind}_${slot.index}`;
  const what = slot.kind === 'charge' ? 'Charge' : 'Discharge';
  SETTINGS[`${prefix}_power`] = {
    address: slot.power,
    name: `${what} power of slot ${slot.index}`,
    unit: 'W',
    min: 0,
    max: 6000,
    step: 100,
    note: 'The power the slot charges or discharges with',
  };
  SETTINGS[`${prefix}_end_soc`] = {
    address: slot.endSoc,
    name: `${what} end SOC of slot ${slot.index}`,
    unit: '%',
    min: 0,
    max: 100,
    step: 1,
    note: 'The state of charge the slot stops at',
  };
  SETTINGS[`${prefix}_end_voltage`] = {
    address: slot.endVoltage,
    name: `${what} end battery voltage of slot ${slot.index}`,
    unit: 'V',
    scale: 0.1,
    min: 0,
    max: 60,
    step: 0.1,
    note: 'The battery voltage the slot stops at, when Capacity Mode is Voltage(V)',
  };
}

/**
 * The dongle's own view of the first slot's SOC limits.
 *
 * The inverter's copy of the same settings is in the 0x2168 block above; the
 * dongle keeps its own mirror in the 0x5000 block.
 */
SETTINGS['slot1_end_soc_charge'] = {
  address: 0x5037,
  name: 'Charge end SOC',
  unit: '%',
  min: 0,
  max: 100,
  step: 1,
  note: "The dongle's view of the charge slot's SOC limit",
};
SETTINGS['slot1_end_soc_discharge'] = {
  address: 0x5033,
  name: 'Discharge end SOC',
  unit: '%',
  min: 0,
  max: 100,
  step: 1,
  note: "The dongle's view of the discharge slot's SOC limit",
};

/**
 * The times of the six slots, in the inverter's own registers.
 *
 * They are the ones the app's Work mode page shows, and they can be changed
 * from Home Assistant like any other setting.
 */
for (const slot of SLOT_TIMES) {
  const what = slot.kind === 'charge' ? 'Charge' : 'Discharge';
  SETTINGS[`${slot.kind}_${slot.index}_start_time`] = {
    address: slot.start,
    name: `${what} time ${slot.index} start time`,
    time: true,
    timeFormat: 'packed',
    min: 0,
    max: 2359,
    step: 1,
    note: `The time the ${what.toLowerCase()} slot ${slot.index} starts`,
  };
  SETTINGS[`${slot.kind}_${slot.index}_end_time`] = {
    address: slot.end,
    name: `${what} time ${slot.index} end time`,
    time: true,
    timeFormat: 'packed',
    min: 0,
    max: 2359,
    step: 1,
    note: `The time the ${what.toLowerCase()} slot ${slot.index} ends`,
  };
}

/**
 * The switches that say how the inverter may behave.
 *
 * "Charge by Grid" lets a charge window charge the battery from the grid; with
 * it off a charge window does nothing (found 18-12 by turning it on in the
 * app: 0x2115 went 0 -> 1, and the next charge window charged at 6 kW).
 */
SETTINGS['charge_by_grid'] = {
  address: 0x2115,
  name: 'Charge by Grid',
  switch: true,
  icon: 'mdi:transmission-tower-import',
  min: 0,
  max: 1,
  step: 1,
  note: 'Whether a charge window may charge the battery from the grid',
};

/**
 * The Frequency of each time pair.
 *
 * The app's Work mode page has a Frequency for each window. Changing Charge
 * time 1's to Everyday moved `0x2101` from 0 to 1; it had been 0 while the app
 * showed Once. 0 = Once (the window clears its times after it fires), 1 =
 * Everyday (the times stay and the window fires every day).  Time pair 2's
 * frequency is `0x2106` and pair 3's is `0x210B` (CloudInverter portal, 29-12).
 */
for (const [name, address, label] of [
  ['charge_1_frequency', 0x2101, 'Charge time 1'],
  ['charge_2_frequency', 0x2106, 'Charge time 2'],
  ['charge_3_frequency', 0x210b, 'Charge time 3'],
] as Array<[string, number, string]>) {
  SETTINGS[name] = {
    address,
    name: `${label} frequency`,
    min: 0,
    max: FREQUENCY_OPTIONS.length - 1,
    step: 1,
    options: FREQUENCY_OPTIONS,
    note: `How often ${label} repeats: Once or Everyday`,
  };
}

/**
 * The work mode and switches, decoded from the CloudInverter portal.
 *
 * Work mode `0x2100` on this firmware (0x1A18 = 1049): 0 self-consumption,
 * 1 feed-in priority, 3 back-up.  Time-based Control is the separate switch
 * `0x214C`; Capacity Mode `0x2124` selects SOC(%) or Voltage(V) as the
 * stopping condition of a slot.
 */
export const WORK_MODE_OPTIONS = [
  'Self-consumption mode',
  'Feed-in priority mode',
  'Back-up mode',
];
export const WORK_MODE_VALUES = [0, 1, 3];

SETTINGS['hybrid_work_mode'] = {
  address: 0x2100,
  name: 'Work mode',
  options: WORK_MODE_OPTIONS,
  optionValues: WORK_MODE_VALUES,
  min: 0,
  max: 3,
  step: 1,
  note: 'Self-consumption mode, Feed-in priority mode or Back-up mode',
};
SETTINGS['time_based_control'] = {
  address: 0x214c,
  name: 'Time-based Control',
  switch: true,
  icon: 'mdi:calendar-clock',
  min: 0,
  max: 1,
  step: 1,
  note: 'Whether the time-based control slots are active',
};
SETTINGS['capacity_mode'] = {
  address: 0x2124,
  name: 'Capacity Mode',
  options: ['SOC(%)', 'Voltage(V)'],
  min: 0,
  max: 1,
  step: 1,
  note: 'Whether a slot stops at its end SOC (%) or its end battery voltage (V)',
};
SETTINGS['charge_by_grid_end_soc'] = {
  address: 0x2117,
  name: 'Charge by grid to',
  unit: '%',
  min: 0,
  max: 100,
  step: 1,
  note: 'The SOC a grid charge stops at when Capacity Mode is SOC(%)',
};
SETTINGS['charge_by_grid_end_voltage'] = {
  address: 0x2148,
  name: 'Charge by grid end battery voltage',
  unit: 'V',
  scale: 0.1,
  min: 0,
  max: 60,
  step: 0.1,
  note: 'The battery voltage a grid charge stops at when Capacity Mode is Voltage(V)',
};

/** The whole of the dongle's settings block, which is where the mode is. */
export const SETTINGS_BLOCK = {
  base: 0x5014,
  count: 0xc8,
};

/** The registers that may be written. */
export const WRITABLE_BLOCKS: Array<{base: number; count: number}> = [
  {base: SETTINGS_BLOCK.base, count: SETTINGS_BLOCK.count},
  // the six time-based control slots, four registers each: power high word,
  // power low word, end SOC, end battery voltage (0x2168-0x217F), and the
  // unlabelled 0x2180 after them
  {base: 0x2168, count: 0x19},
  // the work mode block: work mode (0x2100), the three frequencies, the
  // twelve times, Charge by Grid (0x2115) and its end SOC (0x2117)
  {base: 0x2100, count: 0x18},
  // Capacity Mode (SOC or battery voltage)
  {base: 0x2124, count: 1},
  // charge-by-grid end battery voltage (0.1 V)
  {base: 0x2148, count: 1},
  // Time-based Control switch
  {base: 0x214c, count: 1},
];

/**
 * Find a setting by name.
 */
export function settingByName(name: string): Setting | undefined {
  return SETTINGS[name.toLowerCase().replace(/[\s-]+/g, '_')];
}

/**
 * Find a setting by its register.
 */
export function settingByAddress(address: number): Setting | undefined {
  for (const setting of Object.values(SETTINGS)) {
    if (setting.address === address) return setting;
  }
  return undefined;
}

/**
 * May this register be written?
 *
 * Only the blocks that hold settings, so that a mistyped address cannot
 * change something else on the inverter.  The grid protection parameters are
 * read only whatever else is allowed.
 */
export function isWritable(address: number): boolean {
  if (READ_ONLY.includes(address)) return false;
  return WRITABLE_BLOCKS.some(
    (block) => address >= block.base && address < block.base + block.count,
  );
}

/**
 * The settings as sensors, so that they show up in Home Assistant.
 *
 * The ones whose meaning is known are named; the rest of the dongle's settings
 * block is published as one sensor with the whole block in its attributes, so
 * that a setting changed in the app can be matched to its register.
 */
export function settingFields(): Field[] {
  const fields: Field[] = [];
  for (const [name, setting] of Object.entries(SETTINGS)) {
    const scale = setting.scale ?? 1;
    fields.push({
      name: `setting_${name}`,
      address: setting.address,
      kind: 'u16',
      scale,
      unit: setting.unit,
      stateClass: 'measurement',
      plausible: [0, 65535 * scale],
      description: `${setting.name}${setting.note ? ` - ${setting.note}` : ''}`,
    });
  }
  for (const parameter of GRID_PARAMETERS) {
    fields.push({
      name: parameter.name,
      address: parameter.address,
      kind: 'u16',
      scale: parameter.scale,
      unit: parameter.unit,
      stateClass: 'measurement',
      plausible: [0, 65535],
      description: `${parameter.note} - read only`,
    });
  }
  return fields;
}
