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
import {localTime} from './clock';
import {fetchHomeAssistantTimeZone} from './hass';
import {dailyValue, newDailyState} from './daily';
import {
  GRID_PARAMETERS,
  SETTINGS,
  SETTINGS_BLOCK,
  registerToTime,
  settingByAddress,
  settingFields,
  timeToRegister,
  windowOpen,
} from './control';
import {checkTarget, startWebUi} from './webui';
import {
  FIELDS,
  EXTRA_ADDRESSES,
  LIVENESS_COUNTER,
  RETIRED_FIELDS,
  HOUSE_LOAD_ADDRESS,
  HOUSE_LOAD_BACKUP_ADDRESS,
  HOUSE_LOAD_BACKUP_TABLE_BASE,
  addSums,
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

  // The time zone the house is in.  The user can set it in the add-on's
  // options; if they have not, Home Assistant is asked what it is, because the
  // container has no idea and the daily counters roll over at the house's
  // midnight.
  let timeZone = config.timezone;
  if (!timeZone && config.supervisorToken) {
    for (let attempt = 0; attempt < 3 && !timeZone; attempt++) {
      timeZone = await fetchHomeAssistantTimeZone(config.supervisorToken);
      if (!timeZone) {
        // Home Assistant may not be up yet - wait a moment and try again
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }
  console.log(
    timeZone
      ? `the house is in ${timeZone}`
      : 'no time zone given - using the container\'s own time',
  );

  const modbus = new ModbusClient({
    host: config.host,
    port: config.port,
    unitId: config.unitId,
  });
  /** the last poll's registers, so a command can report what it read back */
  let lastRaw = new Map<number, number>();
  /** the settings as they were last published */
  let lastSettings = '';

  const publisher = new HomeAssistantPublisher(config, (name, payload) => {
    void applyCommand(name, payload);
  });

  /**
   * Write a setting on the inverter.
   *
   * The setting is named - "charge_1_power" - or given by its register -
   * "0x5037" or "20535".  Only the registers that hold settings may be
   * written, so a mistyped address cannot change something else.
   */
  async function writeSetting(
    target: string,
    value: number,
  ): Promise<{
    ok: boolean;
    error?: string;
    value?: number;
    readBack?: number;
    address?: number;
  }> {
    const checked = checkTarget(target, value);
    if (checked.error || checked.address === undefined) {
      return {ok: false, error: checked.error ?? 'no setting was named'};
    }
    const address = checked.address;
    try {
      // a time is given as HH:MM and packed into the register the way the
      // inverter keeps it - the hour in the high byte and the minute in the
      // low one, for the time-based control slots
      const setting = settingByAddress(address);
      const toWrite =
        setting?.time === true
          ? timeToRegister(setting.timeFormat ?? 'hhmm', Math.round(value))
          : Math.round(value);
      await modbus.write(address, toWrite);
      // read it back fresh, to be sure it took
      const readBack = (await modbus.read([address])).get(address);
      console.log(
        `set 0x${address.toString(16)} (${settingByAddress(address)?.name ?? 'a register'}) ` +
          `to ${value}, it reads ${readBack}`,
      );
      return {
        ok: true,
        value: Math.round(value),
        readBack,
        address,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`could not set 0x${address.toString(16)}: ${message}`);
      return {ok: false, error: message, value: Math.round(value), address};
    }
  }

  /**
   * Turn a charge or discharge window on now, or off.
   *
   * The inverter runs its windows from its own clock, and a window whose
   * start is the current minute opens at once: so "on" writes the start as
   * the current time and the end as the end of the day.  "Off" clears both,
   * which stops a window that is running.
   */
  async function applyNowSwitch(
    name: 'charge_now' | 'discharge_now',
    on: boolean,
  ): Promise<void> {
    const slot = name === 'charge_now' ? 'charge_1' : 'discharge_1';
    const now = localTime(timeZone);
    let result;
    if (on) {
      result = await writeSetting(`${slot}_start_time`, now.hour * 100 + now.minute);
      if (result.ok) result = await writeSetting(`${slot}_end_time`, 2359);
    } else {
      result = await writeSetting(`${slot}_start_time`, 0);
      if (result.ok) result = await writeSetting(`${slot}_end_time`, 0);
    }
    publisher.publishResult({...result, setting: name, action: on ? 'on' : 'off'});
  }

  /**
   * Apply a command for the inverter, from the MQTT command channel.
   */
  async function applyCommand(name: string, payload: string): Promise<void> {
    if (name === 'charge_now' || name === 'discharge_now') {
      const text = payload.trim().toUpperCase();
      await applyNowSwitch(name, text === 'ON' || text === '1' || text === 'TRUE');
      return;
    }
    const value = Number(payload.trim());
    if (!Number.isFinite(value)) {
      publisher.publishResult({ok: false, error: `"${payload}" is not a number`});
      return;
    }
    const result = await writeSetting(name, value);
    publisher.publishResult({
      ...result,
      setting: name,
      address: result.address,
    });
  }

  // The web page, so the settings can be seen and changed without Home
  // Assistant.
  startWebUi({
    port: config.webPort ?? 8099,
    registers: () => lastRaw,
    write: (target, value) => writeSetting(target, value),
  });

  // Entities from earlier versions of the add-on are taken off the broker, so
  // Home Assistant does not keep showing sensors that no longer exist.
  for (const name of RETIRED_FIELDS) publisher.retire(name);
  // and the two text entities that were the dongle's own copy of the first
  // slot's times: the real ones are the inverter's own registers now
  for (const name of ['slot1_start_time', 'slot1_end_time']) {
    publisher.retire(name, 'text');
  }

  // The settings are published as sensors as well, so that they can be seen
  // and changed from Home Assistant.
  const fields = [...FIELDS, ...settingFields()];

  const addresses = new Set<number>(EXTRA_ADDRESSES);

  // The inverter's settings: the dongle's own block, which is where the work
  // mode and the switches are, and the time-based control slots.  They are
  // read in fixed chunks, because the dongle rejects a request that has an
  // invalid address in it and these blocks have gaps in them.
  // The settings are read in small pieces, because the dongle reads the whole
  // of the inverter's settings block from the inverter over RS485, and that
  // takes a second.  The pieces hold everything that is published as a sensor
  // of its own; the whole block is read every tenth poll, for the settings
  // sensor, which is how a setting changed in the app is matched to its
  // register.
  const settingRanges: Array<[number, number]> = [
    [0x5014, 22],
    [0x504d, 15],
    [0x5070, 3],
    [0x2169, 24],
    [0x1a33, 1],
  ];
  const wholeSettingRanges: Array<[number, number]> = [
    [SETTINGS_BLOCK.base, 100],
    [SETTINGS_BLOCK.base + 0x64, 100],
    [0x1a10, 64],
  ];
  const settingAddresses = new Set<number>();
  for (const [start, count] of [...settingRanges, ...wholeSettingRanges]) {
    for (let i = 0; i < count; i++) settingAddresses.add(start + i);
  }
  for (const parameter of GRID_PARAMETERS) {
    settingAddresses.add(parameter.address);
  }
  let pollCount = 0;
  for (const field of fields) {
    // a sum of other fields has no register of its own
    if (!field.sumOf) addresses.add(field.address);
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

  // Our own snapshot of each total, taken when the day rolls over, and the
  // last raw value of the dongle's own daily counters.  All of it is kept on
  // disk, so that restarting the add-on does not reset the daily counters.
  const stored = loadState();
  const daily = newDailyState();
  for (const [name, value] of Object.entries(stored.snapshots)) {
    daily.snapshots.set(name, value);
  }
  for (const [name, value] of Object.entries(stored.rawDailies)) {
    daily.rawDailies.set(name, value);
  }
  for (const [name, value] of Object.entries(stored.snapshotDates)) {
    daily.snapshotDates.set(name, value);
  }
  for (const [name, value] of Object.entries(stored.resetDates)) {
    daily.resetDates.set(name, value);
  }
  for (const [name, value] of Object.entries(stored.totals)) {
    daily.totals.set(name, value);
  }
  for (const [name, value] of Object.entries(stored.totalDates)) {
    daily.totalDates.set(name, value);
  }
  restoreSanity(stored.values);

  for (;;) {
    const started = Date.now();
    try {
      pollCount++;
      const whole = pollCount % 10 === 0;
      const raw = await modbus.read(
        [...addresses],
        Date.now() + POLL_BUDGET_MS,
        tables,
        whole ? [...settingRanges, ...wholeSettingRanges] : settingRanges,
      );
      lastRaw = raw;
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
      // The local time of the house.  The hour tells the checks when a daily
      // counter is allowed to go down, and the date tells us when a new day
      // has started.
      const now = localTime(timeZone);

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
        for (const field of fields) {
          const value = decodeValue(field, raw);
          if (value !== undefined) decoded.set(field.name, value);
        }
        // The dailies are worked out here, from the meter's totals and our own
        // snapshot of them, taken when the day rolls over.  See daily.ts.
        for (const field of fields) {
          if (!field.dailyFrom) continue;
          const total = decoded.get(field.dailyFrom);
          if (total === undefined) continue;
          const result = dailyValue(
            field,
            total,
            raw.get(field.address),
            now,
            daily,
          );
          if (result.reset) {
            // the day has rolled over: the counter is allowed to drop to
            // nothing now, wherever it happens to be
            resetSanity(field.name);
            console.log(
              `the day has rolled over: ${field.name} is now ` +
                `${result.value.toFixed(2)} kWh`,
            );
          }
          decoded.set(field.name, result.value);
        }
        // and the fields that are the sum of others - the whole house load is
        // the normal load plus the backup circuit
        addSums(fields, decoded);
        let published = 0;
        for (const field of fields) {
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
          const sane = saneValue(field, value, now.hour, decoded);
          if (sane === undefined) {
            // nothing worth publishing this time
            publisher.publish(field, undefined);
            continue;
          }
          misses.set(field.name, 0);
          publisher.publish(field, sane);
          published++;
        }
        // A short summary of the day's counters: it is the quickest way to see
        // that the dailies are behaving.
        const today = FIELDS.filter((field) => field.dailyFrom)
          .map((field) => {
            const value = decoded.get(field.name);
            return `${field.name.replace(/_(daily|total)_/, '_')}=` +
              (value === undefined ? '?' : value.toFixed(2));
          })
          .join(' ');
        console.log(
          `read ${raw.size} registers, published ${published} values ` +
            `in ${Date.now() - started}ms`,
        );
        if (today) console.log(`today: ${today} kWh`);

        // The inverter's settings, by register.  They only change when
        // something is changed, so they are only published when they do.
        if (whole) {
          const settings: Record<string, number> = {};
          for (const address of settingAddresses) {
            const value = raw.get(address);
            if (value !== undefined) {
              settings[`0x${address.toString(16).toUpperCase()}`] = value;
            }
          }
          if (JSON.stringify(settings) !== lastSettings) {
            lastSettings = JSON.stringify(settings);
            publisher.publishSettings(settings);
          }
        }

        // The settings that can be changed, as entities Home Assistant can
        // write to: a number for the powers and the SOC limits, a box for the
        // times.
        for (const [name, setting] of Object.entries(SETTINGS)) {
          const value = raw.get(setting.address);
          if (value === undefined) continue;
          publisher.publishControl(name, setting, value);
          if (setting.time) {
            publisher.publishSettingTime(
              name,
              registerToTime(setting.timeFormat ?? 'hhmm', value),
            );
          }
        }

        // The two "now" switches: on while a window is open.
        const nowMinutes = now.hour * 60 + now.minute;
        publisher.publishSwitch(
          'charge_now',
          'Charge now',
          windowOpen(raw.get(0x2102) ?? 0, raw.get(0x2103) ?? 0, nowMinutes),
          'mdi:battery-charging',
        );
        publisher.publishSwitch(
          'discharge_now',
          'Discharge now',
          windowOpen(raw.get(0x2104) ?? 0, raw.get(0x2105) ?? 0, nowMinutes),
          'mdi:transmission-tower-export',
        );
      }
      saveState({
        snapshots: Object.fromEntries(daily.snapshots),
        values: sanityHistory(),
        rawDailies: Object.fromEntries(daily.rawDailies),
        snapshotDates: Object.fromEntries(daily.snapshotDates),
        resetDates: Object.fromEntries(daily.resetDates),
        totals: Object.fromEntries(daily.totals),
        totalDates: Object.fromEntries(daily.totalDates),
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
        for (const field of fields) publisher.publish(field, undefined);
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
