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

export type FieldKind = 'u16' | 's16' | 'u32be' | 'u32le' | 's32be';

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
  /**
   * Sanity rules for values the dongle sometimes serves from a stale cache.
   *
   * The meter table comes and goes, and when the dongle answers from a stale
   * copy it hands out values from hours ago - which shows up in Home
   * Assistant as a graph that saw-tooths up and down.
   */
  sanity?: {
    /** the largest change the value may make between two polls */
    maxStep?: number;
    /** the value may not be below this - it is an amount of energy */
    minValue?: number;
    /**
     * the value may not be larger than the value of this other field - a
     * daily counter can never be more than the total it belongs to
     */
    maxOf?: string;
    /** the value may never go down (it is a running total) */
    monotonic?: boolean;
    /**
     * the local hours in which the value may go down - a daily counter
     * resets at midnight, and only then
     */
    resetWindow?: [number, number];
    /**
     * the value must agree with two other values multiplied together.
     *
     * The battery's power is the pack voltage times the pack current, and the
     * dongle sometimes serves a power reading that the other two registers do
     * not agree with: on 14-12 the power swung between +1919 W and -2818 W
     * while the battery was doing nothing at all.
     */
    product?: {a: string; b: string; tolerance: number};
  };
  /**
   * This value is worked out from that total instead of being read.
   *
   * The dongle's own daily counters go wrong: it derives them from the meter's
   * total minus a snapshot it took at midnight, and that snapshot does not
   * always survive the night - one of them read 8.63 kWh for a day in which
   * 0.9 kWh was imported.
   */
  dailyFrom?: string;
  /** extra address needed to work out this field */
  extraAddresses?: number[];
  /**
   * This value is the sum of other fields, not a register of its own.
   *
   * The whole house load is the normal load plus the backup circuit, and
   * Home Assistant's energy dashboard wants one sensor for "Home".
   */
  sumOf?: string[];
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
  // the dongle's own copy of the first slot's times: the real ones are the
  // inverter's own registers now, and are published as text entities
  'setting_slot1_start_time',
  'setting_slot1_end_time',
];

/**
 * A free-running counter in the inverter's own block.  It ticks about a hundred
 * times a second, so it is a liveness probe: if it does not move between two
 * polls the dongle has stopped refreshing its cached values, and everything it
 * reports is stale.
 */
export const LIVENESS_COUNTER = 0x1064;

/** Registers that must be read for any of the fields below. */
export const EXTRA_ADDRESSES = [
  LIVENESS_COUNTER,
  0x1300,
  0x1500,
  0x2000,
  0x2006,
  0x200a,
  0x1005,
  0x1350,
];

export const FIELDS: Field[] = [
  // --- AC-couple meter (the app's "AC Couple" page) ---------------------
  // The meter sits on the inverter's AC input, so its power is the
  // production coming in from the AC-coupled PV inverter.
  {
    name: 'ac_coupler_power',
    address: 0x1504,
    // UNSIGNED.  The meter's power register holds the magnitude in tenths of
    // a watt, so it runs out of room at 6553.5 W - and reading it as a signed
    // 16 bit number turns every reading above 3276.7 W into a negative one.
    // That is what the AC couple reading did: -1469.6 W was really 5084 W.
    kind: 'u16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [0, 6553],
    description:
      'AC-couple meter power - the production coming in from the AC-coupled PV ' +
      'inverter. A magnitude, so it never goes below zero',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      // this counter is in whole kWh, so it moves in steps of 1 kWh
      maxStep: 5,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'ac_coupler_total_energy',
    },
    dailyFrom: 'ac_coupler_total_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      // this counter is in whole kWh, so it moves in steps of 1 kWh
      maxStep: 5,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

  },

  // --- site power flow --------------------------------------------------
  {
    // The backup circuit: the inverter's backup (EPS) output and the meter
    // that watches it.  The app's "Backup" page shows exactly these six
    // numbers, and they were matched against it:
    //
    //   18:16  the app's Backup page    L1 232.80V / 9.16A / 2.23kW
    //   18:15  the meter's own registers 233.6V / 9.06A / 2193W
    //
    // and the energy counters are certain: the app showed "Daily load Energy
    // 9.00kWh" and "Total load Energy 9.00kWh" while the register read
    // 9.82 kWh - the app rounds down, and the two are the same because the
    // backup circuit had not been used before today.
    name: 'backup_voltage',
    address: 0x1350,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [180, 280],
    description: 'Voltage on the backup circuit',
  },
  {
    name: 'backup_current',
    address: 0x1352,
    kind: 'u16',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [0, 100],
    description: 'Current on the backup circuit',
  },
  {
    name: 'backup_power',
    address: 0x1354,
    kind: 'u16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [0, 6553],
    description: 'Power on the backup circuit',
  },
  {
    name: 'backup_frequency',
    address: 0x1355,
    kind: 'u16',
    scale: 0.01,
    unit: 'Hz',
    deviceClass: 'frequency',
    stateClass: 'measurement',
    plausible: [45, 55],
    description: 'Frequency on the backup circuit',
  },
  {
    name: 'backup_daily_energy',
    address: 0x1361,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    plausible: [0, 100000],
    description: 'Energy used on the backup circuit today. Resets at midnight',
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'backup_total_energy',
    },
    dailyFrom: 'backup_total_energy',
  },
  {
    name: 'backup_total_energy',
    address: 0x1363,
    kind: 'u16',
    scale: 0.01,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    plausible: [0, 1000000],
    description: 'Total energy used on the backup circuit',
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },
  },
  {
    name: 'house_load',
    address: HOUSE_LOAD_ADDRESS,
    // UNSIGNED, like the meter's other registers - see ac_coupler_power above.
    kind: 'u16',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [0, 6553],
    description:
      'House load, measured by the meter\'s own load register (the app shows the ' +
      'same number as "Load L1"). Read from the stable block at 0x130B, with the ' +
      'meter table\'s copy at 0x162F as a fallback.',
  },
  {
    name: 'grid_import_power',
    address: 0x2f09,
    kind: 's16',
    scale: 1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'Power flowing IN from the grid, read straight from the grid meter in the ' +
      '0x2F00 table. Negative while the site is exporting, which is the sign ' +
      'convention the vendor app uses on its Grid page.',
  },
  {
    name: 'grid_power',
    address: 0x2f09,
    terms: [{address: 0x2f09, sign: -1}],
    kind: 's16',
    scale: 1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      'Power flowing OUT to the grid (export positive). The grid meter\'s own ' +
      'reading with the sign flipped - a direct measurement, not a balance.',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'load_total_energy',
    },
    dailyFrom: 'load_total_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

  },
  {
    // the whole house: the normal load plus the backup circuit.  This is the
    // one for the energy dashboard's "Home" - the two parts separately just
    // sum to the same thing, and the backup circuit is the larger half.
    name: 'load_combined_total_energy',
    address: 0,
    kind: 'u16',
    scale: 1,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total_increasing',
    sumOf: ['load_total_energy', 'backup_total_energy'],
    description:
      'Total energy consumed by the whole house: the normal load and the ' +
      'backup circuit together. For the energy dashboard.',
  },
  {
    name: 'load_combined_daily_energy',
    address: 0,
    kind: 'u16',
    scale: 1,
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    sumOf: ['load_daily_energy', 'backup_daily_energy'],
    description:
      'Energy consumed by the whole house today: the normal load and the ' +
      'backup circuit together. Resets at midnight.',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'grid_total_feeder_energy',
    },
    dailyFrom: 'grid_total_feeder_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'grid_total_import_energy',
    },
    dailyFrom: 'grid_total_import_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

  },

  // --- grid voltage / frequency ----------------------------------------
  {
    name: 'grid_voltage',
    // The app's Grid page shows the grid connection's L1 voltage as 229.90 V,
    // and this register reads 229.9-231.6 V.  The meter's own voltage
    // (0x1350) is 232.8-233.7 V, which is what the app shows on its Backup
    // page instead - the backup circuit runs at the inverter's own output
    // voltage, not at the grid's.
    address: 0x131a,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [180, 280],
    description: 'Grid voltage',
  },
  {
    name: 'grid_meter_current',
    // 0x131D/0x131E is the meter's measured L1 grid current (S32, 0.01 A),
    // confirmed on 29-12 during the fault: -2.10 A while 0x131A was 19.0 V
    // and 0x1300/0x1301 was -40.0 W (19.0 x -2.10 = -39.9). The vendor app's
    // Grid page shows its own value derived from power / voltage, so it does
    // not have to match this register.
    address: 0x131d,
    kind: 's32be',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [-100, 100],
    description:
      'Grid meter L1 current (32-bit signed, 0.01 A). The vendor app derives ' +
      'its displayed grid current from power / voltage instead',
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

  // --- the inverter's own AC measurement and diagnostics ----------------
  //
  // The Senergy/APD-family protocol document (V1.2) lists these registers as
  // the inverter's "real time data" at its own L1 terminal: L1 Voltage
  // (0x1001), L1 Current (0x1002), L1 Power (0x1003/0x1004, S32, 0.1 W) and
  // L1 Frequency (0x1005, above).  They are measured by the inverter itself
  // and do NOT come from the grid meter (0x131A / 0x2F09), so they show what
  // the inverter's own AC side is doing when the meter data goes wrong.
  // Verified live on 29-12: 234.8 V, 3.21 A, -737.3 W (0xFFFF/E333) while the
  // meter-fed grid_voltage was 10.7 V.
  {
    name: 'inverter_voltage',
    address: 0x1001,
    kind: 'u16',
    scale: 0.1,
    unit: 'V',
    deviceClass: 'voltage',
    stateClass: 'measurement',
    plausible: [0, 300],
    description:
      "The inverter's own L1 AC voltage - internal measurement, independent " +
      'of the grid meter (unlike grid_voltage, 0x131A)',
  },
  {
    name: 'inverter_current',
    address: 0x1002,
    kind: 'u16',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [0, 100],
    description:
      "The inverter's own L1 AC current - internal measurement, independent " +
      'of the grid meter',
  },
  {
    name: 'inverter_power',
    address: 0x1003,
    kind: 's32be',
    scale: 0.1,
    unit: 'W',
    deviceClass: 'power',
    stateClass: 'measurement',
    plausible: [-15000, 15000],
    description:
      "The inverter's own L1 AC power (32-bit signed, 0.1 W). Negative while " +
      'power is flowing in (importing/charging) - measured by the inverter, ' +
      'not the grid meter',
  },
  {
    name: 'inverter_mode',
    address: 0x101d,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    plausible: [0, 20],
    description:
      'Inverter mode: 0 initial, 1 standby, 3 on-grid, 4 off-grid, 5 fault, ' +
      '9 shutdown',
  },
  {
    name: 'error_code_1',
    address: 0x101e,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    plausible: [0, 65535],
    description:
      'Error code word 1 (bit field) - the app / user-manual fault code in ' +
      'brackets: 0 inverter over dc-bias current (C2), 1 inverter relay ' +
      'abnormal (C3), 2 remote off (CN), 3 inverter over temperature (C5), 4 ' +
      'GFCI abnormal (C6), 5 PV string reverse (B7), 6 system type error ' +
      '(C7), 7 fan abnormal (C8), 8 DC-link unbalance or under voltage (C9), ' +
      '9 DC-link over voltage (CA), 10 internal communication error (CB), 11 ' +
      'software incompatibility (CC), 12 internal storage error (CD), 13 ' +
      'data inconsistency (CE), 14 inverter abnormal (CF), 15 boost abnormal ' +
      '(CG)',
  },
  {
    name: 'error_code_2',
    address: 0x101f,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    plausible: [0, 65535],
    description:
      'Error code word 2 (bit field) - the app / user-manual fault code in ' +
      'brackets: 0 grid over voltage (A0), 1 grid under voltage (A1), 2 grid ' +
      'absent (A2), 3 grid over frequency (A3), 4 grid under frequency (A4), ' +
      '5 PV over voltage (B0), 6 PV insulation abnormal (B1), 7 leakage ' +
      'current abnormal (B2), 8 inverter in power limit state (CL), 9 ' +
      'internal power supply abnormal (C0), 10 PV string abnormal (B3), 11 ' +
      'PV under voltage (B4), 12 PV irradiation weak (B5), 13 grid abnormal ' +
      '(A6), 14 arc fault detection (no manual code), 15 AC moving average ' +
      'voltage high (A7)',
  },
  {
    name: 'error_code_3',
    address: 0x1020,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    plausible: [0, 65535],
    description:
      'Error code word 3 (bit field) - the app / user-manual fault code in ' +
      'brackets: 1 logger/E-Display EEPROM fail (no manual code), 3 single ' +
      'tracker detect warning (no manual code), 4 AFCI lost (no manual ' +
      'code), 5 data logger lost (CH), 6 meter lost (CJ), 7 inverter lost ' +
      '(no manual code), 8 grid N abnormal (A8), 9 SPD defective (no ' +
      'manual code), 10 parallel ID warning (P1), 11 parallel SYN signal ' +
      'warning (P2), 12 parallel BAT abnormal (P3), 13 parallel GRID ' +
      'abnormal (P4), 14 generator voltage abnormal (no manual code)',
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
    sanity: {
      // a battery cannot go from 90 % to 0 % between two polls - when the
      // dongle serves the battery table from a stale cache it does exactly
      // that
      maxStep: 20,
    },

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
    name: 'battery_current',
    address: 0x2008,
    kind: 'u16',
    scale: 0.01,
    unit: 'A',
    deviceClass: 'current',
    stateClass: 'measurement',
    plausible: [0, 200],
    description:
      'Battery current. The pack voltage and this are what the power is ' +
      'worked out from, and the two together catch a bad power reading.',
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
    sanity: {
      // the power is the pack voltage times the pack current, and the dongle
      // sometimes serves a power reading that the other two do not agree
      // with - on 14-12 it swung between +1919 W and -2818 W while the battery
      // was doing nothing at all
      product: {
        a: 'battery_voltage',
        b: 'battery_current',
        tolerance: 0.35,
      },
    },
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'battery_total_charge_energy',
    },
    dailyFrom: 'battery_total_charge_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a daily counter only goes down when it resets, and that happens at
      // midnight
      resetWindow: [21, 3],
      maxOf: 'battery_total_discharge_energy',
    },
    dailyFrom: 'battery_total_discharge_energy',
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
    sanity: {
      // the meter counters cannot move by more than the inverter can deliver
      // between two polls - 6 kW for two minutes
      maxStep: 0.2,
      // an amount of energy is never negative
      minValue: 0,
      // a running total never goes down
      monotonic: true,
    },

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
  {
    name: 'battery_error',
    address: 0x2013,
    kind: 'u16',
    scale: 1,
    stateClass: 'measurement',
    plausible: [0, 65535],
    description:
      'Battery / backup error word 4 (bit field) - the app / user-manual ' +
      'fault code in brackets: 0 battery absent (D1), 1 battery over voltage ' +
      '(D2), 2 battery under voltage / app "Low battery" (D3), 3 battery ' +
      'discharge over current (D4), 4 battery over temperature (D5), 5 ' +
      'battery under temperature (D6), 6 neutral live wire reversed (A8), 7 ' +
      'backup output voltage abnormal (D7), 8 communication error ' +
      'inverter-BMS (D8), 9 internal communication loss E-M (D9), 10 ' +
      'internal communication loss M-D (DA), 11 DCDC abnormal (CU), 12 ' +
      'backup over dc-bias voltage (CP), 13 backup short circuit (DB), 14 ' +
      'backup over load (DC)',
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
  {
    name: 'running_hours',
    // 0x1024 is the portal's H-Total. Matched against the CloudInverter
    // history: 348 on 23-12 11:38 and 491/492 on 29-12, incrementing about
    // every 55-60 minutes.
    address: 0x1024,
    kind: 'u16',
    scale: 1,
    unit: 'h',
    stateClass: 'total_increasing',
    plausible: [0, 65535],
    description: 'H-Total - inverter running hours',
  },
];

/**
 * Work out the fields that are the sum of other fields.
 *
 * A sum is only added when every part of it is there.  The values are rounded
 * to the millikilowatt-hour so that 0.1 + 0.2 does not come out as
 * 0.30000000000000004.
 */
export function addSums(
  fields: Field[],
  decoded: Map<string, number>,
): Map<string, number> {
  for (const field of fields) {
    if (!field.sumOf) continue;
    let total = 0;
    let complete = true;
    for (const name of field.sumOf) {
      const value = decoded.get(name);
      if (value === undefined) {
        complete = false;
        break;
      }
      total += value;
    }
    if (complete) decoded.set(field.name, Math.round(total * 1000) / 1000);
  }
  return decoded;
}
