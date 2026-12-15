/**
 * The daily counters.
 *
 * The dongle's own daily counters are worked out from the meter's total minus
 * a snapshot it took at midnight, and that snapshot does not always survive
 * the night: on 13-12 the dongle's daily import read 8.63 kWh for a day in
 * which 0.9 kWh was imported, and on 14-12 its daily house load read 15.9 kWh
 * for a day whose load was around 300 W.
 *
 * The meter's **totals** are solid - they match the vendor app exactly - so
 * the dailies are worked out here instead, from the total and our own
 * snapshot.  The snapshot is taken when the day rolls over.
 *
 * The day rolls over at **midnight**, which is what the vendor app does and
 * what the user expects: the day starts at zero.  The dongle's own counters
 * reset an hour or so earlier, and following them made the daily start at
 * about a kilowatt-hour instead of nothing.
 *
 * Two things have to be got right for that:
 *
 *  - the dongle sometimes serves a **stale copy** of the meter's total, which
 *    is always lower than the real one - the meter's total only goes up - so
 *    the biggest total seen is the freshest one, and that is the one used;
 *
 *  - the dongle's own daily counter is no use as a guess for how much has
 *    been done since midnight, because it is the thing that is broken.  When
 *    the day rolls over was missed - the add-on was off, or it was started
 *    after midnight - the last total from before today is used instead.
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
  /** the local date on which each daily counter was last reset */
  resetDates: Map<string, string>;
  /**
   * the biggest total seen for each quantity, and the date it was seen on.
   *
   * The meter's totals only go up, so the biggest one is the freshest one,
   * and it survives a restart.
   */
  totals: Map<string, number>;
  totalDates: Map<string, string>;
}

export function newDailyState(): DailyState {
  return {
    snapshots: new Map(),
    rawDailies: new Map(),
    snapshotDates: new Map(),
    resetDates: new Map(),
    totals: new Map(),
    totalDates: new Map(),
  };
}

/**
 * How far the total may fall before it is taken to be a different meter.
 *
 * A meter that has been replaced starts counting from nothing again.  The
 * margin is wide because the dongle also serves stale copies of the meter
 * table, and those are only a little lower.
 */
const METER_REPLACED_RATIO = 0.2;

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
  const quantity = field.dailyFrom!;

  // What was known before this reading.
  const previousTotal = state.totals.get(quantity);

  // The biggest total seen is the freshest one: the meter's totals only go
  // up, and the dongle sometimes serves a stale copy that is lower.
  let freshest = total;
  let replaced = false;
  if (previousTotal !== undefined) {
    if (total < previousTotal * METER_REPLACED_RATIO) {
      // the meter has been replaced and is counting from nothing again
      replaced = true;
    } else if (total > previousTotal) {
      freshest = total;
    } else {
      freshest = previousTotal;
    }
  }
  if (previousTotal === undefined || replaced || total > previousTotal) {
    state.totals.set(quantity, total);
    state.totalDates.set(quantity, now.date);
  }
  if (replaced) {
    // The old snapshot was of the old meter and means nothing now.  The new
    // meter counts from nothing, so that is where the day starts.
    state.snapshots.set(name, 0);
    state.snapshotDates.set(name, now.date);
    state.resetDates.set(name, now.date);
  }

  // The day rolls over when the local date changes.  Nothing else counts: the
  // dongle's own counter resets an hour early and is not to be trusted.
  const snapshot = state.snapshots.get(name);
  const snapshotDate = state.snapshotDates.get(name);
  let reset = false;

  if (snapshot === undefined) {
    // The first run: the day starts here.
    state.snapshots.set(name, freshest);
    state.snapshotDates.set(name, now.date);
    state.resetDates.set(name, now.date);
  } else if (snapshotDate === undefined) {
    // The state is from an older version of the add-on, which did not keep
    // the date of the snapshot.  It is the last roll-over, so it is kept.
    state.snapshotDates.set(name, now.date);
    state.resetDates.set(name, now.date);
  } else if (snapshotDate !== now.date) {
    // A new day: our own snapshot of the total, taken now.
    //
    // The last total from before today is not used here even though it is
    // nearer to midnight: it counts the evening's import as part of today,
    // and the day has to start at nothing.
    state.snapshots.set(name, freshest);
    state.snapshotDates.set(name, now.date);
    state.resetDates.set(name, now.date);
    reset = true;
  }

  if (rawDaily !== undefined) state.rawDailies.set(name, rawDaily);
  return {
    value: freshest - (state.snapshots.get(name) ?? freshest),
    reset,
  };
}
