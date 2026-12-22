/**
 * Battery energy tracker.
 *
 * The inverter's state of charge comes from the battery's BMS over Modbus, and
 * it can sit on the same number for hours while the battery carries on
 * discharging.  This tracks the energy that has actually gone in and out of
 * the battery since its last full charge, using the battery's cumulative
 * charge and discharge counters, and works out a second state of charge from
 * the pack's full capacity so the two can be compared.
 *
 * The cumulative counters are 16-bit hundredths of a kilowatt-hour, so they
 * wrap at 655.36 kWh.  A drop back to near zero is treated as a wrap rather
 * than a reset.
 */
/** The battery in this installation is 600 Ah at 48 V = 28.8 kWh. */
export const DEFAULT_BATTERY_CAPACITY_KWH = 28.8;

/** 16-bit register at 0.01 kWh per count. */
const COUNTER_RANGE_KWH = 655.36;

/** How long a reported 100 % is kept as "full" before a small dip counts. */
const FULL_HYSTERESIS_SOC = 98;

export interface BatteryTrackerState {
  /** Whether the tracker has seen enough to know its remaining energy. */
  initialized: boolean;
  /** Cumulative charge counter at the last update, kWh. */
  chargeTotal?: number;
  /** Cumulative discharge counter at the last update, kWh. */
  dischargeTotal?: number;
  /** Estimated energy stored in the battery, kWh. */
  remaining: number;
  /** Energy charged since the last full charge (or tracker start), kWh. */
  chargedSinceFull: number;
  /** Energy discharged since the last full charge (or tracker start), kWh. */
  dischargedSinceFull: number;
  /** ISO timestamp of the last full charge, if one has been seen. */
  lastFullCharge?: string;
  /** True while the battery is sitting at full, to catch the next full charge. */
  atFull: boolean;
}

export interface BatterySample {
  /** The state of charge reported by the inverter over Modbus, % */
  soc?: number;
  /** The battery's cumulative charge counter, kWh */
  chargeTotal?: number;
  /** The battery's cumulative discharge counter, kWh */
  dischargeTotal?: number;
  /** Battery power in W: positive is discharging, negative charging */
  power?: number;
}

export interface BatteryTrackerReading {
  chargedSinceFull: number;
  dischargedSinceFull: number;
  remaining: number;
  estimatedSoc: number;
  modbusSoc?: number;
  /** Estimated SoC minus the Modbus SoC, in percentage points */
  socDifference?: number;
  lastFullCharge?: string;
}

export interface BatteryTrackerField {
  key: keyof BatteryTrackerReading;
  /** Home Assistant entity id suffix */
  name: string;
  label: string;
  unit?: string;
  deviceClass?: string;
  stateClass?: string;
  icon?: string;
  description: string;
  /** timestamp fields carry an ISO time instead of a number */
  timestamp?: boolean;
}

export const BATTERY_TRACKER_FIELDS: BatteryTrackerField[] = [
  {
    key: 'chargedSinceFull',
    name: 'battery_tracker_charged_since_full',
    label: 'Battery charged since full',
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    icon: 'mdi:battery-plus',
    description:
      'Energy put into the battery since its last full charge, from the ' +
      "battery's cumulative charge counter. Resets at a full charge.",
  },
  {
    key: 'dischargedSinceFull',
    name: 'battery_tracker_discharged_since_full',
    label: 'Battery discharged since full',
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'total',
    icon: 'mdi:battery-minus',
    description:
      'Energy taken out of the battery since its last full charge, from the ' +
      "battery's cumulative discharge counter. Resets at a full charge.",
  },
  {
    key: 'remaining',
    name: 'battery_tracker_remaining',
    label: 'Battery remaining energy',
    unit: 'kWh',
    deviceClass: 'energy',
    stateClass: 'measurement',
    icon: 'mdi:battery',
    description:
      'Estimated energy left in the battery, worked out from the energy in ' +
      'and out since the last full charge and the configured full capacity.',
  },
  {
    key: 'estimatedSoc',
    name: 'battery_tracker_soc_estimate',
    label: 'Battery SoC estimate',
    unit: '%',
    deviceClass: 'battery',
    stateClass: 'measurement',
    icon: 'mdi:battery-sync',
    description:
      'State of charge worked out from the energy in and out of the battery ' +
      'since the last full charge, compared with the SoC the inverter reports.',
  },
  {
    key: 'modbusSoc',
    name: 'battery_tracker_soc_modbus',
    label: 'Battery SoC reported',
    unit: '%',
    deviceClass: 'battery',
    stateClass: 'measurement',
    icon: 'mdi:battery',
    description: 'The state of charge the inverter reports over Modbus.',
  },
  {
    key: 'socDifference',
    name: 'battery_tracker_soc_difference',
    label: 'Battery SoC difference',
    unit: '%',
    stateClass: 'measurement',
    icon: 'mdi:scale-balance',
    description:
      'The estimated SoC minus the SoC reported by the inverter over Modbus. ' +
      'A large gap means the battery\'s own SoC has drifted.',
  },
  {
    key: 'lastFullCharge',
    name: 'battery_tracker_last_full_charge',
    label: 'Battery last full charge',
    deviceClass: 'timestamp',
    icon: 'mdi:calendar-check',
    description:
      'When the battery last reached a full charge, as far as the tracker has ' +
      'seen since it was installed.',
    timestamp: true,
  },
];

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * Work out the change in a cumulative counter between two readings.
 *
 * Returns the positive change in kWh.  A counter that jumps from near its
 * 16-bit limit back to zero has wrapped; a small backward step is ignored so
 * a stale reading cannot take the tracker back.
 */
export function counterDelta(
  previous: number | undefined,
  current: number | undefined,
): number {
  if (previous === undefined || current === undefined) return 0;
  if (current >= previous) return current - previous;
  if (previous - current > COUNTER_RANGE_KWH / 2) {
    return current + COUNTER_RANGE_KWH - previous;
  }
  return 0;
}

function readingFor(
  state: BatteryTrackerState,
  capacityKwh: number,
  modbusSoc?: number,
): BatteryTrackerReading {
  const estimatedSoc = (state.remaining / capacityKwh) * 100;
  return {
    chargedSinceFull: state.chargedSinceFull,
    dischargedSinceFull: state.dischargedSinceFull,
    remaining: state.remaining,
    estimatedSoc,
    modbusSoc,
    socDifference:
      modbusSoc === undefined ? undefined : estimatedSoc - modbusSoc,
    lastFullCharge: state.lastFullCharge,
  };
}

/**
 * Advance the tracker by one poll.
 *
 * The first reading anchors the estimate on the SoC the inverter reports, so
 * the comparison starts at zero difference.  A full charge resets the
 * counters and puts the estimate back to the configured capacity.
 */
export function updateBatteryTracker(
  previous: BatteryTrackerState | undefined,
  sample: BatterySample,
  capacityKwh: number,
  nowIso: string,
): {
  state: BatteryTrackerState;
  reading?: BatteryTrackerReading;
  fullReset: boolean;
} {
  const capacity = capacityKwh > 0 ? capacityKwh : DEFAULT_BATTERY_CAPACITY_KWH;

  if (!previous || !previous.initialized) {
    if (sample.soc === undefined) {
      return {
        state: previous ?? {
          initialized: false,
          remaining: 0,
          chargedSinceFull: 0,
          dischargedSinceFull: 0,
          atFull: false,
        },
        fullReset: false,
      };
    }
    const isFull = sample.soc >= 100;
    const state: BatteryTrackerState = {
      initialized: true,
      chargeTotal: sample.chargeTotal,
      dischargeTotal: sample.dischargeTotal,
      remaining: isFull
        ? capacity
        : clamp((capacity * sample.soc) / 100, 0, capacity),
      chargedSinceFull: 0,
      dischargedSinceFull: 0,
      atFull: isFull,
      lastFullCharge: isFull ? nowIso : undefined,
    };
    return {
      state,
      reading: readingFor(state, capacity, sample.soc),
      fullReset: false,
    };
  }

  const chargeDelta = counterDelta(
    previous.chargeTotal,
    sample.chargeTotal,
  );
  const dischargeDelta = counterDelta(
    previous.dischargeTotal,
    sample.dischargeTotal,
  );

  let charged = previous.chargedSinceFull + chargeDelta;
  let discharged = previous.dischargedSinceFull + dischargeDelta;
  let remaining = clamp(
    previous.remaining + chargeDelta - dischargeDelta,
    0,
    capacity,
  );
  let atFull = previous.atFull;
  let lastFullCharge = previous.lastFullCharge;
  let fullReset = false;

  if (sample.soc !== undefined && sample.soc < FULL_HYSTERESIS_SOC) {
    atFull = false;
  }
  if (atFull && remaining < capacity - 0.5) {
    // the battery has left full even if its own SoC has not moved
    atFull = false;
  }

  const reportedFull = sample.soc !== undefined && sample.soc >= 100;
  const energyFull =
    remaining >= capacity - 0.05 &&
    charged >= 0.5 &&
    sample.power !== undefined &&
    sample.power > -100 &&
    sample.power < 100;

  if (!atFull && (reportedFull || energyFull)) {
    charged = 0;
    discharged = 0;
    remaining = capacity;
    atFull = true;
    lastFullCharge = nowIso;
    fullReset = true;
  }

  const state: BatteryTrackerState = {
    initialized: true,
    chargeTotal: sample.chargeTotal ?? previous.chargeTotal,
    dischargeTotal: sample.dischargeTotal ?? previous.dischargeTotal,
    remaining,
    chargedSinceFull: charged,
    dischargedSinceFull: discharged,
    atFull,
    lastFullCharge,
  };

  return {
    state,
    reading: readingFor(state, capacity, sample.soc),
    fullReset,
  };
}
