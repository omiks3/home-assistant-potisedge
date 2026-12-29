/**
 * PotisEdge Extractor - reads the iPotisEdge IPS inverter over local Modbus
 * TCP and publishes it to Home Assistant over MQTT.
 *
 * The dongle serves a single Modbus client at a time and stops talking to the
 * cloud while we are connected, so each poll opens a connection, reads the
 * registers it needs and disconnects again.
 */
import {ModbusClient, toSigned16, toSigned32} from './modbus';
import {resetSanity, restoreSanity, saneValue, sanityHistory} from './sanity';
import {loadState, saveState} from './state';
import {localTime} from './clock';
import {fetchHomeAssistantTimeZone} from './hass';
import {dailyValue, newDailyState} from './daily';
import {
  BATTERY_TRACKER_FIELDS,
  updateBatteryTracker,
  type BatteryTrackerReading,
  type BatteryTrackerState,
} from './battery';
import {
  GRID_PARAMETERS,
  SETTINGS,
  SETTINGS_BLOCK,
  nowWindowReached,
  optionText,
  optionValue,
  registerToTime,
  settingByAddress,
  settingByName,
  settingDisplayValue,
  settingFields,
  settingRegisterValue,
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
    case 's32be':
      // two 16-bit registers, high word first, as a signed 32-bit value
      value = toSigned32(((first << 16) | (raw.get(field.address + 1) ?? 0)) >>> 0);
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

/** The battery's state-of-charge register (the `battery_soc` field). */
const BATTERY_SOC_ADDRESS = 0x2000;

type NowSwitchName = 'charge_now' | 'discharge_now';

interface NowSwitchDefinition {
  slot: 'charge_1' | 'discharge_1';
  kind: 'charge' | 'discharge';
  label: string;
  icon: string;
  startAddress: number;
  endAddress: number;
  endSocAddress: number;
}

const NOW_SWITCHES: Record<NowSwitchName, NowSwitchDefinition> = {
  charge_now: {
    slot: 'charge_1',
    kind: 'charge',
    label: 'Charge now',
    icon: 'mdi:battery-charging',
    startAddress: SETTINGS['charge_1_start_time'].address,
    endAddress: SETTINGS['charge_1_end_time'].address,
    endSocAddress: SETTINGS['charge_1_end_soc'].address,
  },
  discharge_now: {
    slot: 'discharge_1',
    kind: 'discharge',
    label: 'Discharge now',
    icon: 'mdi:transmission-tower-export',
    startAddress: SETTINGS['discharge_1_start_time'].address,
    endAddress: SETTINGS['discharge_1_end_time'].address,
    endSocAddress: SETTINGS['discharge_1_end_soc'].address,
  },
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

  // The battery energy tracker: energy in and out since the last full charge,
  // the estimated SoC, and how far it is from the inverter's own SoC.
  let batteryState: BatteryTrackerState | undefined = stored.batteryTracker;

  // The "now" windows this add-on opened, so it can close its own window
  // when the battery reaches the slot's SOC limit.
  const nowWindows = new Map<string, {start: number; end: number}>();
  for (const [name, window] of Object.entries(stored.nowWindows ?? {})) {
    nowWindows.set(name, {start: window.start, end: window.end});
  }

  function persistState(): void {
    saveState({
      snapshots: Object.fromEntries(daily.snapshots),
      values: sanityHistory(),
      rawDailies: Object.fromEntries(daily.rawDailies),
      snapshotDates: Object.fromEntries(daily.snapshotDates),
      resetDates: Object.fromEntries(daily.resetDates),
      totals: Object.fromEntries(daily.totals),
      totalDates: Object.fromEntries(daily.totalDates),
      nowWindows: Object.fromEntries(nowWindows),
      batteryTracker: batteryState,
    });
  }

  let publisher: HomeAssistantPublisher;
  let commandQueue: Promise<void> = Promise.resolve();
  function enqueueTask(label: string, task: () => Promise<void>): Promise<void> {
    const run = commandQueue.then(task).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${label} failed: ${message}`);
    });
    commandQueue = run;
    return run;
  }
  function enqueueCommand(name: string, payload: string): void {
    void enqueueTask(`command ${name}`, async () => {
      try {
        await applyCommand(name, payload);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        publisher.publishResult({ok: false, error: message, setting: name});
        throw error;
      }
    });
  }

  publisher = new HomeAssistantPublisher(config, (name, payload) => {
    enqueueCommand(name, payload);
  });

  /** Publish the battery tracker's readings, or mark them unavailable. */
  function publishBatteryReading(reading?: BatteryTrackerReading): void {
    for (const field of BATTERY_TRACKER_FIELDS) {
      const raw = reading?.[field.key];
      let value: number | string | undefined = raw;
      if (typeof value === 'number') {
        const decimals =
          field.key === 'estimatedSoc' ||
          field.key === 'modbusSoc' ||
          field.key === 'socDifference'
            ? 1
            : 3;
        const factor = 10 ** decimals;
        value = Math.round(value * factor) / factor;
      }
      publisher.publishBatteryTracker(field, value);
    }
  }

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
    // a time is given as HH:MM and packed into the register the way the
    // inverter keeps it - the hour in the high byte and the minute in the
    // low one, for the time-based control slots.  A scaled setting is given
    // in its own unit (e.g. volts) and converted back to the tenths register.
    const setting = settingByAddress(address);
    let toWrite: number;
    let written: number;
    if (setting?.time === true) {
      written = Math.round(value);
      toWrite = timeToRegister(setting.timeFormat ?? 'hhmm', written);
    } else if (setting && setting.scale !== undefined) {
      toWrite = settingRegisterValue(setting, value);
      written = settingDisplayValue(setting, toWrite);
    } else {
      toWrite = Math.round(value);
      written = toWrite;
    }
    let lastError = 'the write did not take';
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await modbus.write(address, toWrite);
        // read it back fresh, to be sure it took
        const readBack = (await modbus.read([address])).get(address);
        if (readBack === toWrite) {
          console.log(
            `set 0x${address.toString(16)} (${settingByAddress(address)?.name ?? 'a register'}) ` +
              `to ${written}, it reads ${readBack}`,
          );
          return {ok: true, value: written, readBack, address};
        }
        lastError = `read-back was ${readBack ?? 'nothing'}, expected ${toWrite}`;
        console.error(
          `could not set 0x${address.toString(16)} (attempt ${attempt}): ${lastError}`,
        );
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        console.error(
          `could not set 0x${address.toString(16)} (attempt ${attempt}): ${lastError}`,
        );
      }
      await wait(200);
    }
    return {ok: false, error: lastError, value: written, address};
  }

  /**
   * Write both times of a slot in one Modbus request and verify both.
   *
   * The start and end times are consecutive registers, so writing them with
   * function code 16 cannot leave a half-open window behind if the second
   * register would have failed.  The read-back is checked before a command is
   * reported as successful.
   */
  async function writeSlotWindow(
    slot: NowSwitchDefinition['slot'],
    startHHMM: number,
    endHHMM: number,
  ): Promise<{
    ok: boolean;
    error?: string;
    value?: number;
    address?: number;
    readBack?: {start: number; end: number};
    packed?: [number, number];
  }> {
    const startSetting = SETTINGS[`${slot}_start_time`];
    const endSetting = SETTINGS[`${slot}_end_time`];
    if (
      !startSetting ||
      !endSetting ||
      endSetting.address !== startSetting.address + 1
    ) {
      return {ok: false, error: `the times of ${slot} are not consecutive registers`};
    }
    const address = startSetting.address;
    const packed: [number, number] = [
      timeToRegister('packed', startHHMM),
      timeToRegister('packed', endHHMM),
    ];
    let lastError = 'the write did not take';
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await modbus.writeMany(address, packed);
        const read = await modbus.read([address, address + 1]);
        const startRead = read.get(address);
        const endRead = read.get(address + 1);
        if (startRead === packed[0] && endRead === packed[1]) {
          console.log(
            `set ${slot} window to ${registerToTime('packed', packed[0])}-${registerToTime('packed', packed[1])}`,
          );
          return {
            ok: true,
            value: startHHMM,
            address,
            readBack: {start: startRead, end: endRead},
            packed,
          };
        }
        lastError = `read-back was ${startRead ?? 'nothing'},${endRead ?? 'nothing'}, expected ${packed[0]},${packed[1]}`;
        console.error(
          `could not set the ${slot} window (attempt ${attempt}): ${lastError}`,
        );
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        console.error(
          `could not set the ${slot} window (attempt ${attempt}): ${lastError}`,
        );
      }
      await wait(200);
    }
    return {ok: false, error: lastError, value: startHHMM, address};
  }

  /**
   * Turn a charge or discharge window on now, or off.
   *
   * The inverter runs its windows from its own clock, and a window whose
   * start is the current minute opens at once: so "on" writes the start as
   * the current time and the end as the end of the day.  "Off" clears both,
   * which stops a window that is running.  Both registers are written in one
   * request, and the window is only tracked after its read-back matches.
   */
  async function applyNowSwitch(
    name: NowSwitchName,
    on: boolean,
  ): Promise<void> {
    const sw = NOW_SWITCHES[name];
    const now = localTime(timeZone);
    if (on && now.hour === 23 && now.minute === 59) {
      publisher.publishResult({
        ok: false,
        error: 'a window opened at 23:59 would already be at its end',
        setting: name,
        action: 'on',
      });
      return;
    }
    const start = on ? now.hour * 100 + now.minute : 0;
    const end = on ? 2359 : 0;
    const result = await writeSlotWindow(sw.slot, start, end);
    if (result.ok && result.packed) {
      if (on) {
        nowWindows.set(name, {start: result.packed[0], end: result.packed[1]});
      } else {
        nowWindows.delete(name);
      }
      persistState();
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
    const text = payload.trim();
    if (text === '') {
      publisher.publishResult({ok: false, error: 'the value is empty'});
      return;
    }
    let value = Number(text);
    if (!Number.isFinite(value)) {
      // a select entity sends the option label ("Everyday"), not its index
      const setting = settingByName(name);
      const index = setting?.options?.findIndex(
        (option) => option.toLowerCase() === text.toLowerCase(),
      );
      if (setting && index !== undefined && index >= 0) {
        value = optionValue(setting, index);
      } else {
        publisher.publishResult({ok: false, error: `"${payload}" is not a number`});
        return;
      }
    }
    const result = await writeSetting(name, value);
    publisher.publishResult({
      ...result,
      setting: name,
      address: result.address,
    });
  }

  /**
   * Close a forced window the add-on opened when its battery has reached the
   * slot's end SOC.
   *
   * The inverter stops the battery at the end SOC but leaves the window times
   * in place.  While a discharge window is still open at the end SOC the
   * house is supplied from the grid instead of the battery, so closing the
   * window is what returns the inverter to normal self-consumption.  Only
   * windows this add-on opened are tracked, so a schedule set in the app is
   * never cleared here.
   */
  async function closeFinishedNowWindows(
    raw: Map<number, number>,
  ): Promise<void> {
    for (const name of Object.keys(NOW_SWITCHES) as NowSwitchName[]) {
      const tracked = nowWindows.get(name);
      if (!tracked) continue;
      const sw = NOW_SWITCHES[name];
      // Read the window and the battery fresh after acquiring the command
      // queue, so an earlier command in the queue cannot have replaced the
      // window this decision was based on.
      const fresh = await modbus.read([
        sw.startAddress,
        sw.endAddress,
        sw.endSocAddress,
        BATTERY_SOC_ADDRESS,
      ]);
      const start = fresh.get(sw.startAddress);
      const end = fresh.get(sw.endAddress);
      if (start === undefined || end === undefined) continue;
      if (start !== tracked.start || end !== tracked.end) {
        // The window was changed or cleared elsewhere; stop managing it.
        nowWindows.delete(name);
        persistState();
        continue;
      }
      const now = localTime(timeZone);
      const nowMinutes = now.hour * 60 + now.minute;
      if (!windowOpen(start, end, nowMinutes)) {
        // Our tracked window has passed its end time.  Clear its registers as
        // well, otherwise the inverter would keep a stale window that could
        // fire again and the switch would report off while the registers are
        // still set.
        console.log(`expiring ${name}: its window has reached its end time`);
        const result = await writeSlotWindow(sw.slot, 0, 0);
        publisher.publishResult({...result, setting: name, action: 'expired_off'});
        if (result.ok) {
          raw.set(sw.startAddress, 0);
          raw.set(sw.endAddress, 0);
          nowWindows.delete(name);
          persistState();
        } else {
          console.error(
            `could not expire ${name}: ${result.error ?? 'unknown error'}`,
          );
        }
        continue;
      }
      const soc = fresh.get(BATTERY_SOC_ADDRESS);
      const endSoc = fresh.get(sw.endSocAddress);
      if (
        soc === undefined ||
        endSoc === undefined ||
        soc < 0 ||
        soc > 100 ||
        endSoc < 0 ||
        endSoc > 100
      ) {
        continue;
      }
      if (!nowWindowReached(sw.kind, soc, endSoc)) continue;
      console.log(
        `closing ${name}: battery SOC ${soc}% reached the ${sw.slot} end SOC ${endSoc}%`,
      );
      const result = await writeSlotWindow(sw.slot, 0, 0);
      publisher.publishResult({...result, setting: name, action: 'auto_off'});
      if (result.ok) {
        raw.set(sw.startAddress, 0);
        raw.set(sw.endAddress, 0);
        nowWindows.delete(name);
        persistState();
      } else {
        console.error(
          `could not close ${name} automatically: ${result.error ?? 'unknown error'}`,
        );
      }
    }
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
    [0x2168, 25],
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
        publishBatteryReading(undefined);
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
        const saneValues = new Map<string, number>();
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
          saneValues.set(field.name, sane);
          publisher.publish(field, sane);
          published++;
        }

        // The battery tracker: energy in and out since the last full charge,
        // and an estimated SoC from the pack's full capacity to compare with
        // the SoC the inverter reports.  It uses the checked values above so a
        // stale battery counter cannot move the tracker.
        const tracker = updateBatteryTracker(
          batteryState,
          {
            soc: saneValues.get('battery_soc'),
            chargeTotal: saneValues.get('battery_total_charge_energy'),
            dischargeTotal: saneValues.get('battery_total_discharge_energy'),
            power: saneValues.get('battery_power'),
          },
          config.batteryCapacityKwh,
          new Date(started).toISOString(),
        );
        batteryState = tracker.state;
        publishBatteryReading(tracker.reading);
        if (tracker.fullReset) {
          console.log(
            `the battery has reached a full charge: the tracker's energy ` +
              `counters are reset (${config.batteryCapacityKwh} kWh full)`,
          );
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

        // A forced window stops when the battery reaches its end SOC, but
        // the inverter leaves the window open.  Close our own window there so
        // the house goes back to being supplied by the battery instead of
        // the grid, and so the switch's state reflects that it is finished.
        // Only do the extra fresh read when this poll suggests a tracked
        // window may need attention, then run the decision through the
        // command queue so it cannot interleave with a newer switch command.
        const nowMinutes = now.hour * 60 + now.minute;
        let attention = false;
        for (const name of Object.keys(NOW_SWITCHES) as NowSwitchName[]) {
          const tracked = nowWindows.get(name);
          if (!tracked) continue;
          const sw = NOW_SWITCHES[name];
          const start = raw.get(sw.startAddress);
          const end = raw.get(sw.endAddress);
          if (start === undefined || end === undefined) continue;
          if (
            start !== tracked.start ||
            end !== tracked.end ||
            !windowOpen(start, end, nowMinutes)
          ) {
            attention = true;
            break;
          }
          const soc = saneValues.get('battery_soc');
          const endSoc = saneValues.get(`setting_${sw.slot}_end_soc`);
          if (
            soc !== undefined &&
            endSoc !== undefined &&
            nowWindowReached(sw.kind, soc, endSoc)
          ) {
            attention = true;
            break;
          }
        }
        if (attention) {
          await enqueueTask('auto-close now-window', () =>
            closeFinishedNowWindows(raw),
          );
        }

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
          } else if (setting.options) {
            publisher.publishSettingOption(name, optionText(setting, value));
          }
        }

        // The two "now" switches: on while a window is open.
        for (const name of Object.keys(NOW_SWITCHES) as NowSwitchName[]) {
          const sw = NOW_SWITCHES[name];
          publisher.publishSwitch(
            name,
            sw.label,
            windowOpen(
              raw.get(sw.startAddress) ?? 0,
              raw.get(sw.endAddress) ?? 0,
              nowMinutes,
            ),
            sw.icon,
          );
        }
      }
      persistState();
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
        publishBatteryReading(undefined);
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
