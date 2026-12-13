/**
 * The daily counters.
 *
 * The dongle's own daily counters are worked out from the meter's total minus
 * a snapshot the dongle took at midnight, and that snapshot does not always
 * survive the night: on 13-12 the dongle's daily import read 8.63 kWh for a
 * day in which 0.9 kWh was imported, and its daily house load read 15.9 kWh
 * for a day whose load was around 300 W.
 *
 * The meter's **totals** are solid - they match the vendor app exactly - so
 * the dailies are worked out here instead, from the total and our own
 * snapshot.  The snapshot is taken when the day rolls over.
 *
 * The day rolls over when the dongle's own counter drops - that is the dongle
 * taking its midnight snapshot - and, if that was missed (the add-on was off,
 * or the counter has gone bad), when the local date changes.
 */
import type {Field} from './registers';
import type {LocalTime} from './clock';

export interface DailyState {
  /** the total at the moment the day rolled over, per field */
  snapshots: Map<string, number>;
  /** the last raw value of the dongle's own daily counter, per field */
  rawDailies: Map<string, number>;
  /** the local date the snapshot was taken on, per field */
  snapshotDates: Map<string, string>;
  /** the local date the counter was last reset on, per field */
  resetDates: Map<string, string>;
  /** the last good total of each quantity, so a stale reading is not mistaken
   *  for a new day */
  totals: Map<string, number>;
}

export function newDailyState(): DailyState {
  return {
    snapshots: new Map(),
    rawDailies: new Map(),
    snapshotDates: new Map(),
    resetDates: new Map(),
    totals: new Map(),
  };
}

/**
 * How far the dongle's own counter has to drop before it counts as a reset.
 *
 * At midnight it starts again from nothing, so it drops by everything.  A
 * quarter is a wide margin, which keeps a stale reading - the dongle serves
 * its meter table from a cache now and then - from being taken for a reset.
 */
const DROP_FACTOR = 0.25;

/** A counter of less than this is too small to tell a reset from a rounding. */
const MIN_COUNTER = 0.05;

export interface DailyResult {
  /** the daily value to publish, in kWh */
  value: number;
  /** true when the day has just rolled over */
  reset: boolean;
}

/**
 * Work out one daily counter.
 *
 * Returns the daily value to publish, in kWh.
 */
export function dailyValue(
  field: Field,
  total: number,
  rawDaily: number | undefined,
  now: LocalTime,
  state: DailyState,
): DailyResult {
  const name = field.name;
  const dongleDaily =
    rawDaily !== undefined ? rawDaily * field.scale : undefined;
  const previous = state.rawDailies.get(name);

  // A total that has gone backwards is a stale reading, not a new day.
  const lastTotal = state.totals.get(field.dailyFrom!);
  const fresh = lastTotal === undefined || total >= lastTotal - 0.001;
  if (fresh) state.totals.set(field.dailyFrom!, total);

  // The dongle's counter has been reset if it has dropped to less than a
  // quarter of what it was: at midnight it starts again from nothing.
  const dropped =
    fresh &&
    dongleDaily !== undefined &&
    previous !== undefined &&
    previous * field.scale > MIN_COUNTER &&
    dongleDaily < previous * field.scale * DROP_FACTOR;

  const dateChanged = state.snapshotDates.get(name) !== now.date;
  const alreadyResetToday = state.resetDates.get(name) === now.date;
  // The very first run is not a roll-over: there is nothing to roll over from.
  const firstRun = !state.snapshots.has(name);
  // A stale reading is never acted on: it would start a new day at the wrong
  // place and throw the day away.
  const reset =
    !firstRun &&
    fresh &&
    (dropped || (dateChanged && !alreadyResetToday));

  if (reset) {
    // A new day: take our own snapshot of the total.  If the dongle's own
    // counter still looks believable we use it to work out how much has been
    // done since its midnight, so that the first reading of the day is not
    // simply zero.
    state.snapshots.set(name, snapshotFor(total, dongleDaily));
    state.snapshotDates.set(name, now.date);
    state.resetDates.set(name, now.date);
  } else if (firstRun) {
    // The first run: the dongle's own counter is the best idea of how much has
    // been done since midnight, as long as it is believable.
    state.snapshots.set(name, snapshotFor(total, dongleDaily));
    state.snapshotDates.set(name, now.date);
  }

  if (rawDaily !== undefined) state.rawDailies.set(name, rawDaily);
  return {
    value: total - (state.snapshots.get(name) ?? total),
    reset,
  };
}

/**
 * The total as it was when the day rolled over.
 *
 * The dongle's own counter is only used when it still looks believable: it
 * must be an amount of energy that has been done since its midnight, and it
 * cannot be more than the total it belongs to.
 */
function snapshotFor(total: number, dongleDaily: number | undefined): number {
  const believable =
    dongleDaily !== undefined && dongleDaily >= 0 && dongleDaily <= total;
  return believable ? total - dongleDaily : total;
}
