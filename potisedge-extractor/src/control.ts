/**
 * Controlling the inverter.
 *
 * The dongle passes Modbus writes on to the inverter, so the settings the
 * vendor app's Work mode page shows can be read and written from here:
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
 * values against the app's own page (15-12 18:48):
 *
 *   app: Charge time 1      Start 00:00  End 00:00  Charge power 6000
 *                            Charge end SOC 100
 *        Discharge time 1   Start 00:00  End 00:00  Discharge power 6000
 *                            Discharge end SOC 10
 *
 *   0x2169  6000   the charge power of slot 1
 *   0x216A  100    the charge end SOC of slot 1
 *   0x216B  600
 *   0x216C  0      a flag
 *   0x216D  6000   the discharge power of slot 1
 *   0x216E  10     the discharge end SOC of slot 1
 *   0x216F  400
 *   0x2170  0      a flag
 *
 * and the same four registers again every eight, for slots 2 and 3.
 *
 * The work mode itself - self-consumption, feed-in priority, back-up - and the
 * "charge by grid" and "time based control" switches have not been pinned down
 * yet, so the whole of the 0x5000 block is published and can be written by
 * address.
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
  /** what is known about it */
  note?: string;
}

/**
 * The time-based control: a charge slot and a discharge slot, three of each.
 *
 * Each slot is four registers: the power, the SOC to stop at, and two more
 * whose meaning is not known yet.
 */
export const SLOTS: Array<{
  index: number;
  kind: 'charge' | 'discharge';
  power: number;
  endSoc: number;
  extra: number;
  flag: number;
}> = [
  {index: 1, kind: 'charge', power: 0x2169, endSoc: 0x216a, extra: 0x216b, flag: 0x216c},
  {index: 1, kind: 'discharge', power: 0x216d, endSoc: 0x216e, extra: 0x216f, flag: 0x2170},
  {index: 2, kind: 'charge', power: 0x2171, endSoc: 0x2172, extra: 0x2173, flag: 0x2174},
  {index: 2, kind: 'discharge', power: 0x2175, endSoc: 0x2176, extra: 0x2177, flag: 0x2178},
  {index: 3, kind: 'charge', power: 0x2179, endSoc: 0x217a, extra: 0x217b, flag: 0x217c},
  {index: 3, kind: 'discharge', power: 0x217d, endSoc: 0x217e, extra: 0x217f, flag: 0x2180},
];

/**
 * The settings that can be written by name.
 *
 * The addresses of the work mode and the switches have not been found yet;
 * everything in the 0x5000 block can be written by address instead.
 */
export const SETTINGS: Record<string, Setting> = {};

for (const slot of SLOTS) {
  const prefix = `${slot.kind}_${slot.index}`;
  SETTINGS[`${prefix}_power`] = {
    address: slot.power,
    name: `Charge power of slot ${slot.index}`,
    unit: 'W',
    min: 0,
    max: 6000,
    note: 'The power the slot charges or discharges with',
  };
  SETTINGS[`${prefix}_end_soc`] = {
    address: slot.endSoc,
    name: `End SOC of slot ${slot.index}`,
    unit: '%',
    min: 0,
    max: 100,
    note: 'The state of charge the slot stops at',
  };
}

/**
 * The work mode and the switches, as far as they are known.
 *
 * These are the dongle's own view of the schedule - the times and the SOC
 * limits of the first slot - and the inverter's copy of the limits.
 */
SETTINGS['slot1_end_soc_charge'] = {
  address: 0x5037,
  name: 'Charge end SOC',
  unit: '%',
  min: 0,
  max: 100,
  note: "The dongle's view of the charge slot's SOC limit",
};
SETTINGS['slot1_end_soc_discharge'] = {
  address: 0x5033,
  name: 'Discharge end SOC',
  unit: '%',
  min: 0,
  max: 100,
  note: "The dongle's view of the discharge slot's SOC limit",
};
SETTINGS['slot1_start_time'] = {
  address: 0x5032,
  name: 'Start time',
  unit: 'HHMM',
  min: 0,
  max: 2359,
  note: 'The time the slot starts',
};
SETTINGS['slot1_end_time'] = {
  address: 0x5034,
  name: 'End time',
  unit: 'HHMM',
  min: 0,
  max: 2359,
  note: 'The time the slot ends',
};

/** The whole of the dongle's settings block, which is where the work mode is. */
export const SETTINGS_BLOCK = {
  base: 0x5014,
  count: 0xc8,
};

/** The registers that may be written. */
export const WRITABLE_BLOCKS: Array<{base: number; count: number}> = [
  {base: SETTINGS_BLOCK.base, count: SETTINGS_BLOCK.count},
  {base: 0x2169, count: 0x18},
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
 * change something else on the inverter.
 */
export function isWritable(address: number): boolean {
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
    fields.push({
      name: `setting_${name}`,
      address: setting.address,
      kind: 'u16',
      scale: 1,
      unit: setting.unit,
      stateClass: 'measurement',
      plausible: [0, 65535],
      description: `${setting.name}${setting.note ? ` - ${setting.note}` : ''}`,
    });
  }
  return fields;
}
