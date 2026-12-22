/**
 * Persistent state.
 *
 * Two things have to survive a restart of the add-on:
 *
 *  - the snapshot of each total, taken when the day rolls over, because the
 *    daily counters are worked out from it.  Without it a restart would reset
 *    every daily counter to zero until the next midnight.
 *  - the last good value of each field, because that is what the checks
 *    compare a new reading against, and it is what keeps a stale reading from
 *    being published.
 *
 * The add-on's /data directory is persistent storage in Home Assistant OS, so
 * a small JSON file there is enough.  If it cannot be written (some other
 * installation) the add-on still works, it just forgets.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {BatteryTrackerState} from './battery';

export interface StoredState {
  /** the total at the moment the day rolled over, per field */
  snapshots: Record<string, number>;
  /** the last value published for each field */
  values: Record<string, number>;
  /** the last raw value of the dongle's own daily counters */
  rawDailies: Record<string, number>;
  /** the local date at which each snapshot was taken */
  snapshotDates: Record<string, string>;
  /** the local date on which each daily counter was last reset */
  resetDates: Record<string, string>;
  /** the biggest total seen for each quantity, so that a stale reading right
   *  after a restart is not mistaken for a new day */
  totals: Record<string, number>;
  /** the local date each of those totals was seen on */
  totalDates: Record<string, string>;
  /**
   * The forced "now" windows this add-on opened, with the packed start and
   * end times it wrote.  They are remembered so that the add-on can close its
   * own window when the battery reaches the slot's end SOC, even across a
   * restart, without touching a schedule the user set in the app.
   */
  nowWindows?: Record<string, {start: number; end: number}>;
  /** Energy tracker state, so a restart does not lose the count since full */
  batteryTracker?: BatteryTrackerState;
}

const EMPTY: StoredState = {
  snapshots: {},
  values: {},
  rawDailies: {},
  snapshotDates: {},
  resetDates: {},
  totals: {},
  totalDates: {},
  nowWindows: {},
};

/** what was written last time, so the same file is not written twice */
let lastSaved: string | undefined;

/** Where to keep the state. /data is persistent in Home Assistant OS. */
export function statePath(): string {
  const override = process.env.POTISEDGE_STATE_FILE;
  if (override) return override;
  const candidates = ['/data', '/config', '/tmp'];
  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      fs.accessSync(dir, fs.constants.W_OK);
      return path.join(dir, 'potisedge-state.json');
    } catch {
      // try the next one
    }
  }
  return path.join('/tmp', 'potisedge-state.json');
}

export function loadState(): StoredState {
  try {
    const raw = fs.readFileSync(statePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredState>;
    return {
      snapshots: parsed.snapshots ?? {},
      values: parsed.values ?? {},
      rawDailies: parsed.rawDailies ?? {},
      snapshotDates: parsed.snapshotDates ?? {},
      resetDates: parsed.resetDates ?? {},
      totals: parsed.totals ?? {},
      totalDates: parsed.totalDates ?? {},
      nowWindows: parsed.nowWindows ?? {},
      batteryTracker: parsed.batteryTracker,
    };
  } catch {
    return {...EMPTY};
  }
}

export function saveState(state: StoredState): void {
  try {
    const text = JSON.stringify(state);
    // the state hardly changes between two polls, and /data is on a disk, so
    // there is no point in writing the same file over and over again
    if (text === lastSaved) return;
    fs.writeFileSync(statePath(), text, 'utf8');
    lastSaved = text;
  } catch {
    // not being able to save is not worth failing over
  }
}
