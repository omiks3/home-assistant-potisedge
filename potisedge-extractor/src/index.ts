/**
 * PotisEdge Extractor - reads the iPotisEdge IPS inverter over local Modbus
 * TCP and publishes it to Home Assistant over MQTT.
 *
 * The dongle serves a single Modbus client at a time and stops talking to the
 * cloud while we are connected, so each poll opens a connection, reads the
 * registers it needs and disconnects again.
 */
import {ModbusClient, toSigned16} from './modbus';
import {resetSanity, restoreSanity, saneValue, sanityHistory} from './sanity';
import {loadState, saveState} from './state';
import {
  FIELDS,
  EXTRA_ADDRESSES,
  LIVENESS_COUNTER,
  RETIRED_FIELDS,
  HOUSE_LOAD_ADDRESS,
  HOUSE_LOAD_BACKUP_ADDRESS,
  HOUSE_LOAD_BACKUP_TABLE_BASE,
  type Field,
} from './registers';
import {loadConfig, redactUrl} from './config';
import {HomeAssistantPublisher} from './homeassistant';
import {VERSION} from './version';

function decodeValue(
  field: Field,
  raw: Map<number, number>,
): number | undefined {
  const first = raw.get(field.address);
  if (first === undefined) return undefined;
  let value: number;
  switch (field.kind) {
    case 'u16':
      value = first;
      break;
    case 's16':
      value = toSigned16(first);
      break;
    case 'u32be':
      value = (first << 16) | (raw.get(field.address + 1) ?? 0);
      break;
    case 'u32le':
      value = ((raw.get(field.address + 1) ?? 0) << 16) | first;
      break;
    default:
      value = first;
  }
  if (field.terms) {
    let total = 0;
    for (const term of field.terms) {
      const rawValue = raw.get(term.address);
      if (rawValue === undefined) return undefined;
      const termValue =
        field.kind === 's16' ? toSigned16(rawValue) : rawValue;
      total += term.sign * termValue;
    }
    value = total;
  }
  value *= field.scale;
  if (field.plausible) {
    const [low, high] = field.plausible;
    if (value < low || value > high) return undefined;
  }
  return value;
}

/** Hard limit on how long one poll may occupy the dongle. */
const POLL_BUDGET_MS = 8000;

/**
 * Never poll faster than this, whatever the option says.
 *
 * The dongle refuses a new connection for about a second after the previous
 * client disconnects, and it serves only one client at a time.  Hammering it
 * more often than this does not give fresher data - the inverter itself only
 * refreshes its measurements about once a second - but it does keep the dongle
 * busy, and a dongle that is constantly busy stops talking to the cloud and
 * destabilises its own WiFi link.
 */
const MIN_POLL_INTERVAL_S = 5;

async function main(): Promise<void> {
  const config = loadConfig();
  console.log(`PotisEdge extractor ${VERSION}`);
  console.log(
    `dongle ${config.host}:${config.port}, mqtt ${redactUrl(config.mqttUrl)}, ` +
      `poll every ${config.pollInterval}s`,
  );

  const modbus = new ModbusClient({
    host: config.host,
    port: config.port,
    unitId: config.unitId,
  });
  const publisher = new HomeAssistantPublisher(config);

  // Entities from earlier versions of the add-on are taken off the broker, so
  // Home Assistant does not keep showing sensors that no longer exist.
  for (const name of RETIRED_FIELDS) publisher.retire(name);

  const addresses = new Set<number>(EXTRA_ADDRESSES);
  for (const field of FIELDS) {
    addresses.add(field.address);
    if (field.terms) for (const term of field.terms) addresses.add(term.address);
    for (const extra of field.extraAddresses ?? []) addresses.add(extra);
  }

  // The meter table carries a second copy of the house load, but the dongle
  // only answers a request that starts at the table's base address, so it is
  // read as one block and used as a fallback.
  const tables = [
    {
      base: HOUSE_LOAD_BACKUP_TABLE_BASE,
      addresses: [HOUSE_LOAD_BACKUP_ADDRESS],
    },
  ];

  // A register that cannot be read for a couple of polls in a row is reported as
  // unavailable; a single missed poll keeps the last value so a table that
  // briefly disappears does not make the entity flap.
  const misses = new Map<string, number>();
  let failures = 0;
  let backoff = 0;

  // Liveness: the dongle caches the inverter's values and serves them, and if
  // the link between the dongle and the inverter goes quiet it keeps serving
  // the same frozen numbers - reads succeed, but the data is hours old.  The
  // inverter's free-running counter shows this: it ticks about a hundred times
  // a second, so it cannot repeat between two polls unless the dongle has
  // stopped refreshing.
  let lastCounter: number | undefined;
  let frozenPolls = 0;

  // Our own snapshot of each total, taken when the dongle's daily counter for
  // the same quantity resets, and the last raw value of those counters.  All of
  // it is kept on disk, so that restarting the add-on does not reset the daily
  // counters to zero.
  const stored = loadState();
  const dailySnapshots = new Map(Object.entries(stored.snapshots));
  const lastRawDaily = new Map(Object.entries(stored.rawDailies));
  const lastSnapshotHour = new Map(Object.entries(stored.hours));
  restoreSanity(stored.values);

  for (;;) {
    const started = Date.now();
    try {
      const raw = await modbus.read(
        [...addresses],
        Date.now() + POLL_BUDGET_MS,
        tables,
      );
      // The two copies of the house load are the same number.  Prefer the one
      // in the stable block and fall back to the meter table's copy.
      if (
        !raw.has(HOUSE_LOAD_ADDRESS) &&
        raw.has(HOUSE_LOAD_BACKUP_ADDRESS)
      ) {
        raw.set(HOUSE_LOAD_ADDRESS, raw.get(HOUSE_LOAD_BACKUP_ADDRESS)!);
      }
      failures = 0;
      backoff = 0;
      // The local hour, used to tell a daily counter's midnight reset from a
      // stale reading.
      const hour = new Date().getHours();

      // Is the dongle still refreshing its cache?
      const counter = raw.get(LIVENESS_COUNTER);
      if (counter !== undefined) {
        if (lastCounter !== undefined && counter === lastCounter) {
          frozenPolls++;
        } else {
          frozenPolls = 0;
        }
        lastCounter = counter;
      }
      if (frozenPolls >= 2) {
        // The dongle is handing out the same values over and over: everything
        // it reports is stale, so say so rather than publish a number that
        // looks live.
        for (const field of FIELDS) publisher.publish(field, undefined);
        console.log(
          `the dongle's values have not changed for ${frozenPolls} polls - ` +
            'publishing unavailable',
        );
      } else {
        // decode everything first, so the checks can compare a daily counter
        // with the total it belongs to
        const decoded = new Map<string, number>();
        for (const field of FIELDS) {
          const value = decodeValue(field, raw);
          if (value !== undefined) decoded.set(field.name, value);
        }
        // The dongle's own daily counters are worked out from the meter's total
        // minus a snapshot it took at midnight, and that snapshot does not
        // always survive the night - one of them was reading 8.63 kWh for a
        // day in which 0.9 kWh was imported.  So the dailies are worked out
        // here instead, from the meter's totals (which are solid) and our own
        // snapshot, taken when the dongle's counter resets.
        for (const field of FIELDS) {
          if (!field.dailyFrom) continue;
          const total = decoded.get(field.dailyFrom);
          if (total === undefined) continue;
          const rawDaily = raw.get(field.address);
          const previous = lastRawDaily.get(field.name);
          if (rawDaily !== undefined) {
            // A daily counter that jumps and then lands on its total has just
            // been reset - that is the moment to take our own snapshot.  This
            // works whichever way round the jump goes: a healthy daily counter
            // jumps up to the total at midnight, and one that has gone bad
            // jumps back down to it.  It needs no clock, so it does not matter
            // what timezone the add-on's container is in.
            const jumped =
              previous !== undefined &&
              Math.abs(rawDaily - previous) > previous * 0.5;
            const landedOnTotal =
              Math.abs(rawDaily * field.scale - total) < total * 0.02;
            if (jumped && landedOnTotal) {
              dailySnapshots.set(field.name, total);
              lastSnapshotHour.set(field.name, hour);
              resetSanity(field.name);
            } else if (
              hour === 0 &&
              lastSnapshotHour.get(field.name) !== 0 &&
              dailySnapshots.has(field.name)
            ) {
              // the counter did not move at all - fall back on the clock
              dailySnapshots.set(field.name, total);
              lastSnapshotHour.set(field.name, hour);
              resetSanity(field.name);
            }
            lastRawDaily.set(field.name, rawDaily);
          }
          if (!dailySnapshots.has(field.name)) {
            // first run: the dongle's own daily counter is the best idea of how
            // much has been done since midnight, as long as it is plausible
            const dongleDaily =
              rawDaily !== undefined ? rawDaily * field.scale : undefined;
            dailySnapshots.set(
              field.name,
              dongleDaily !== undefined && dongleDaily >= 0 && dongleDaily <= total
                ? total - dongleDaily
                : total,
            );
            lastSnapshotHour.set(field.name, hour);
          }
          decoded.set(field.name, total - (dailySnapshots.get(field.name) ?? total));
        }
        let published = 0;
        for (const field of FIELDS) {
          // use the value from the map above: for the dailies it is the one
          // worked out from the total, not the raw register
          const value = decoded.get(field.name);
          if (value === undefined) {
            const count = (misses.get(field.name) ?? 0) + 1;
            misses.set(field.name, count);
            if (count < 2) continue;
            publisher.publish(field, undefined);
            continue;
          }
          const sane = saneValue(field, value, hour, decoded);
          if (sane === undefined) {
            // nothing worth publishing this time
            publisher.publish(field, undefined);
            continue;
          }
          misses.set(field.name, 0);
          publisher.publish(field, sane);
          published++;
        }
        console.log(
          `read ${raw.size} registers, published ${published} values ` +
            `in ${Date.now() - started}ms`,
        );
      }
      saveState({
        snapshots: Object.fromEntries(dailySnapshots),
        values: sanityHistory(),
        rawDailies: Object.fromEntries(lastRawDaily),
        hours: Object.fromEntries(lastSnapshotHour),
      });
    } catch (error) {
      failures++;
      // back off when the dongle is unhappy rather than hammering it - a
      // connection refused straight after a disconnect usually means the dongle
      // is still busy with the previous client
      backoff = Math.min(backoff === 0 ? 5 : backoff * 2, 120);
      console.error(
        `read failed (${failures} in a row, backing off ${backoff}s): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      // After a few failures in a row the numbers on screen are stale, and a
      // stale reading is worse than no reading: say "unavailable" instead.
      if (failures >= 3) {
        for (const field of FIELDS) publisher.publish(field, undefined);
      }
    }
    const wait =
      Math.max(MIN_POLL_INTERVAL_S, config.pollInterval) * 1000 +
      backoff * 1000;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

main().catch((error) => {
  console.error('fatal:', error);
  process.exit(1);
});
