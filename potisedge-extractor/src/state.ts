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

export interface StoredState {
  /** the total at the moment the day rolled over, per field */
  snapshots: Record<string, number>;
  /** the last value published for each field */
  values: Record<string, number>;
  /** the last raw value of the dongle's own daily counters */
  rawDailies: Record<string, number>;
  /** the local hour at which each snapshot was taken */
  hours: Record<string, number>;
}

const EMPTY: StoredState = {snapshots: {}, values: {}, rawDailies: {}, hours: {}};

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
      hours: parsed.hours ?? {},
    };
  } catch {
    return { ...EMPTY, snapshots: {}, values: {}, rawDailies: {}, hours: {}};
  }
}

export function saveState(state: StoredState): void {
  try {
    fs.writeFileSync(statePath(), JSON.stringify(state), 'utf8');
  } catch {
    // not being able to save is not worth failing over
  }
}
