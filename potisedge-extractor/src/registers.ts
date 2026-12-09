/**
 * Register map for the iPotisEdge IPS-6K-L120-S communication dongle.
 *
 * Reverse engineered by comparing live Modbus values against the readings the
 * PotisEdge app displayed on the same device.  Addresses are 0-based Modbus
 * wire addresses.
 *
 * IMPORTANT: the dongle's register map is DYNAMIC.  Tables come and go as the
 * devices behind the dongle are (re)detected - the 0x1600 table, for example,
 * held duplicate copies of the battery fields and the house load and then
 * vanished entirely when that device dropped off the RS485 bus.  Every field is
 * therefore optional: if a register stops answering it is skipped, not fatal.
 */

export type FieldKind = 'u16' | 's16' | 'u32be' | 'u32le';

export interface Field {
  /** Home Assistant entity id suffix */
  name: string;
  /** Modbus wire address */
  address: number;
  kind: FieldKind;
  /** multiply the raw value by this */
  scale: number;
  unit?: string;
  /** device class for Home Assistant */
  deviceClass?: string;
  /** 'measurement' | 'total' | 'total_increasing' */
  stateClass?: string;
  /** exclude values outside this range - the dongle sometimes returns a corrupt
   *  block scaled up by ~15x, and dead registers return 0xFFFF */
  plausible?: [number, number];
  /**
   * Optional list of signed terms.  When present the value is the sum of the
   * signed registers, scaled once at the end.  This is how the derived power
   * quantities are expressed.
   */
  terms?: Array<{address: number; sign: 1 | -1}>;
  /** extra address needed to work out this field */
  extraAddresses?: number[];
  description?: string;
}

/**
 * The house load, measured by the smart meter.
 *
 * It is available twice and both copies are the same number - read back to
 * back they agree to within 0.1 W:
 *
 *  * `0x130B`, in the stable 0x1300 block, which never disappears.  This is the
 *    one that is used.
 *  * `0x162F`, in the 0x1600 meter table.  It is read as a fallback, but it can
 *    only be reached through a request that starts at the table's base address
 *    - asking for 0x162F on its own gets "illegal data address".
 */
export const HOUSE_LOAD_ADDRESS = 0x130b;
export const HOUSE_LOAD_BACKUP_ADDRESS = 0x162f;
export const HOUSE_LOAD_BACKUP_TABLE_BASE = 0x1600;

/**
 * Entities that earlier versions of the add-on published and that no longer
 * exist.  They are removed from the broker on start-up so that Home Assistant
 * does not keep showing them.
 */
export const RETIRED_FIELDS = [
  'ac_couple_voltage', // a typo in an early version
  'grid_current',      // never worked
  'daily_energy',      // a duplicate of load_daily_energy
];

/** Registers that must be read for any of the fields below. */
export const EXTRA_ADDRESSES = [0x1300, 0x1500, 0x2000, 0x2006, 0x200A, 0x1005, 0x1350];

export const FIELDS: Field[] = [
  // --- AC-couple meter (the app's "AC Couple" page) ---------------------
  // The meter sits on the inverter's AC input, so its power is the
  // production coming in from the AC-coupled PV inverter.
  {
    name: 'ac_coupler_power',
    address: 0x1504,
    kind: 's16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'AC-couple meter power - the production coming in from the AC-coupled PV inverter',
  },
  {
    name: 'ac_coupler_current',
    address: 0x1502,
    kind: 's16',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    // SIGNED: the meter current goes negative when the site is exporting
    // (the app shows 'L1 = 237.50V / -4.69A / -1.11kW'), so an unsigned
    // reading would be rejected and the entity would never appear
    plausible: [-100, 100],
    description: 'AC-couple meter current. Signed: negative while exporting',
  },
  {
    name: 'ac_coupler_voltage',
    address: 0x1500,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [180, 280],
    description: 'AC-couple meter voltage',
  },
  {
    name: 'ac_coupler_frequency',
    address: 0x150F,
    kind: 'u16',
    scale: 0.01,
    unit: 'Hz',
    deviceClass: 'frequency',
    stateClass: 'measurement',
    plausible: [45, 55],
    description: 'AC-couple meter frequency',
  },
  {
    name: 'ac_coupler_daily_energy',
    address: 0x1511,
    kind: 'u16',
    scale: 1,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 100000],
    description: 'Energy through the AC-couple meter today. Resets at midnight.',
  },
  {
    name: 'ac_coupler_total_energy',
    address: 0x1513,
    kind: 'u16',
    scale: 1,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 1000000],
    description: 'Total energy through the AC-couple meter',
  },

  // --- site power flow --------------------------------------------------
  {
    name: 'house_load',
    address: HOUSE_LOAD_ADDRESS,
    kind: 's16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'House load, measured by the meter\'s own load register (the app shows the ' +
      'same number as "Load L1"). Read from the stable block at 0x130B, with the ' +
      'meter table\'s copy at 0x162F as a fallback.',
  },
  {
    name: 'grid_power',
    address: 0x1504,
    terms: [
      {address: 0x1504, sign: 1},         // production coming in through the AC coupler
      {address: 0x200a, sign: 1},         // battery discharging into the bus
      {address: HOUSE_LOAD_ADDRESS, sign: -1}, // what the house is using
    ],
    kind: 's16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'Power flowing OUT to the grid (export positive). The balance at the AC bus ' +
      'is house_load = ac_coupler_power + battery_power - grid_power, so this is ' +
      'ac_coupler_power + battery_power - house_load. Verified against the vendor ' +
      'app: while its Grid page read 0.00W this register read 0-9W.',
  },
  {
    name: 'grid_import_power',
    address: 0x162f,
    terms: [
      {address: HOUSE_LOAD_ADDRESS, sign: 1},  // what the house is using
      {address: 0x1504, sign: -1},            // production coming in
      {address: 0x200a, sign: -1},            // battery charging takes some of it
    ],
    kind: 's16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'Power flowing IN from the grid - the opposite sign of grid_power, and the ' +
      'sign convention the vendor app uses on its Grid page (negative = exporting)',
  },
  {
    name: 'load_daily_energy',
    address: 0x1337,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 100000],
    description: 'Energy consumed by the house today. Resets at midnight.',
  },
  {
    name: 'load_total_energy',
    address: 0x1311,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 1000000],
    description: 'Total energy consumed by the house',
  },
  {
    name: 'grid_daily_feeder_energy',
    address: 0x1335,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 100000],
    description:
      'Energy fed OUT to the grid today. Resets at midnight. The vendor app ' +
      'shows the same number as "Daily feeder Energy".',
  },
  {
    name: 'grid_total_feeder_energy',
    address: 0x1309,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 1000000],
    description:
      'Total energy fed OUT to the grid since installation. The vendor app shows ' +
      'the same number as "Total feeder Energy".',
  },
  {
    name: 'grid_daily_import_energy',
    address: 0x1369,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 100000],
    description:
      'Energy taken IN from the grid today. Resets at midnight. The vendor app ' +
      'shows the same number as "Daily grid consumption".',
  },
  {
    name: 'grid_total_import_energy',
    address: 0x1307,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 1000000],
    description:
      'Total energy taken IN from the grid since installation. The vendor app ' +
      'shows the same number as "Total grid consumption".',
  },

  // --- grid voltage / frequency ----------------------------------------
  {
    name: 'grid_voltage',
    address: 0x1350,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [180, 280],
    description: 'Grid voltage',
  },
  {
    name: 'grid_frequency',
    address: 0x1005,
    kind: 'u16',
    scale: 0.01,
    unit: 'Hz',
    deviceClass: 'frequency',
    stateClass: 'measurement',
    plausible: [45, 55],
    description: 'Grid frequency',
  },

  // --- battery ----------------------------------------------------------
  {
    name: 'battery_soc',
    address: 0x2000,
    kind: 'u16',
    scale: 1,
    unit: '%',
    deviceClass: 'battery',
    stateClass: 'measurement',
    plausible: [0, 100],
    description: 'State of charge',
  },
  {
    name: 'battery_voltage',
    address: 0x2006,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [30, 70],
    description: 'Battery pack voltage',
  },
  {
    name: 'battery_power',
    address: 0x200A,
    kind: 's16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'Battery power. Signed: positive is discharging, negative is charging',
  },
  {
    name: 'battery_temperature',
    address: 0x201B,
    kind: 'u16',
    scale: 1,
    unit: '°C',
    deviceClass: 'temperature',
    stateClass: 'measurement',
    plausible: [-30, 90],
    description: 'Battery temperature',
  },
  {
    name: 'battery_health',
    address: 0x2016,
    kind: 'u16',
    scale: 1,
    unit: '%',
    deviceClass: 'battery',
    stateClass: 'measurement',
    plausible: [0, 100],
    description: 'Battery state of health',
  },
  {
    name: 'battery_capacity',
    address: 0x2035,
    kind: 'u16',
    scale: 0.1,
    unit: 'Ah',
    stateClass: 'measurement',
    description: 'Battery capacity',
  },
  {
    name: 'battery_daily_charge_energy',
    address: 0x200C,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 200],
    description: 'Energy charged today',
  },
  {
    name: 'battery_total_charge_energy',
    address: 0x200E,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 200000],
    description: 'Total energy charged',
  },
  {
    name: 'battery_daily_discharge_energy',
    address: 0x2010,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 200],
    description: 'Energy discharged today',
  },
  {
    name: 'battery_total_discharge_energy',
    address: 0x2012,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 200000],
    description: 'Total energy discharged',
  },
  {
    name: 'battery_charge_limit_voltage',
    address: 0x2030,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [30, 70],
    description: 'Charge limit voltage',
  },
  {
    name: 'battery_discharge_limit_voltage',
    address: 0x2031,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [20, 60],
    description: 'Discharge limit voltage',
  },
  {
    name: 'battery_charge_limit_current',
    address: 0x2033,
    kind: 'u16',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [0, 300],
    description: 'Charge limit current',
  },
  {
    name: 'battery_discharge_limit_current',
    address: 0x2036,
    kind: 'u16',
    scale: 0.1,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [0, 300],
    description: 'Discharge limit current',
  },
  {
    name: 'battery_cell_voltage_1',
    address: 0x2017,
    kind: 'u16',
    scale: 0.001,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [2, 4.5],
    description: 'Cell/module voltage 1',
  },
  {
    name: 'battery_cell_voltage_2',
    address: 0x2019,
    kind: 'u16',
    scale: 0.001,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [2, 4.5],
    description: 'Cell/module voltage 2',
  },
  {
    name: 'bms_status',
    address: 0x2002,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    description: 'BMS status word',
  },

  // --- inverter ---------------------------------------------------------
  {
    name: 'inverter_temperature',
    address: 0x101C,
    kind: 'u16',
    scale: 1,
    unit: '°C',
    deviceClass: 'temperature',
    stateClass: 'measurement',
    plausible: [-30, 100],
    description: 'Inverter temperature',
  },
  {
    name: 'dc_bus_voltage',
    address: 0x1050,
    kind: 'u16',
    scale: 1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [300, 450],
    description: 'DC link voltage',
  },
];
