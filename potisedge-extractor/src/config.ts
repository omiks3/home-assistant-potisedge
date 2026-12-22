/**
 * Configuration for the add-on.
 *
 * Home Assistant passes add-on options as environment variables (when the
 * add-on declares `environment: true`) and/or as /data/options.json.  Both are
 * supported; environment variables win.
 */
import fs from 'node:fs';
import {DEFAULT_BATTERY_CAPACITY_KWH} from './battery';

export interface Config {
  /** IP or hostname of the inverter communication dongle */
  host: string;
  /** Modbus TCP port, normally 502 */
  port: number;
  /** Modbus unit id. The dongle ignores this, but keep it at 1. */
  unitId: number;
  /** MQTT broker URL, e.g. mqtt://core-mosquitto:1883 */
  mqttUrl: string;
  /** MQTT username, empty for an anonymous broker */
  mqttUser?: string;
  /** MQTT password */
  mqttPass?: string;
  /** Topic prefix for the state topics */
  mqttPrefix: string;
  /** Seconds between polls.  The dongle serves one client at a time and will
   *  not talk to the cloud while we are connected, so keep this gentle. */
  pollInterval: number;
  /** MQTT server for HA discovery */
  discoveryPrefix: string;
  /** Friendly name for the device */
  deviceName: string;
  /**
   * The time zone the house is in, as a name like "Australia/Melbourne".
   *
   * The add-on runs in a container, which has no idea what time it is at the
   * house, and the daily counters roll over at midnight *there*.  Left empty,
   * the container's own time is used.
   */
  timezone?: string;
  /** The port the add-on's own web page is on */
  webPort?: number;
  /** Full capacity of the battery in kWh, for the energy tracker */
  batteryCapacityKwh: number;
  /**
   * The supervisor's token, given to the add-on when `homeassistant_api` is
   * set in config.yaml.  It is used once, to ask Home Assistant what time
   * zone the house is in.
   */
  supervisorToken?: string;
}

interface AddonOptions {
  potisedge_host?: string;
  potisedge_port?: string | number;
  potisedge_unit?: string | number;
  mqtt_url?: string;
  mqtt_user?: string;
  mqtt_pass?: string;
  mqtt_prefix?: string;
  poll_interval?: string | number;
  discovery_prefix?: string;
  device_name?: string;
  timezone?: string;
  web_port?: string | number;
  battery_capacity_kwh?: string | number;
}

function readOptionsFile(): AddonOptions {
  try {
    const raw = fs.readFileSync('/data/options.json', 'utf8');
    return JSON.parse(raw) as AddonOptions;
  } catch {
    return {};
  }
}

function asNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface MqttTarget {
  /** the URL to connect to, with credentials embedded if we have them */
  url: string;
  username?: string;
  password?: string;
}

/**
 * Work out the broker URL and credentials.
 *
 * Both forms are accepted, because Home Assistant add-on forms make it easy to
 * paste credentials into the URL:
 *
 *   mqtt://user:password@broker:1883        (in the URL)
 *   mqtt://broker:1883  +  user / password   (in their own fields)
 *
 * Credentials given in their own fields win over credentials in the URL, and if
 * the credentials only live in the URL we do not override them.
 */
export function resolveMqtt(
  url: string,
  username?: string,
  password?: string,
): MqttTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, username, password };
  }
  const urlUser = parsed.username
    ? decodeURIComponent(parsed.username)
    : undefined;
  const urlPass = parsed.password
    ? decodeURIComponent(parsed.password)
    : undefined;

  const user = username || urlUser;
  const pass = password || urlPass;

  if (!urlUser && user) {
    // put the credentials in the URL so there is one source of truth
    parsed.username = encodeURIComponent(user);
    if (pass) parsed.password = encodeURIComponent(pass);
  }
  return { url: parsed.toString(), username: user, password: pass };
}

/** Strip any credentials out of an MQTT URL so it can be logged safely. */
export function redactUrl(url: string): string {
  return url.replace(/^([a-z+]+:\/\/)([^@/]+)@/i, '$1***@');
}

export function loadConfig(): Config {
  const file = readOptionsFile();
  const env = process.env;

  const pick = <T extends keyof AddonOptions>(
    key: T,
    envKey: string,
  ): AddonOptions[T] | undefined => {
    const fromEnv = env[envKey];
    if (fromEnv !== undefined && fromEnv !== '') {
      return fromEnv as AddonOptions[T];
    }
    const fromFile = file[key];
    // an option left blank in the UI must fall back to the default, not become
    // an empty string
    if (fromFile === undefined || fromFile === '') return undefined;
    return fromFile;
  };

  const host =
    (pick('potisedge_host', 'POTISEDGE_HOST') as string | undefined) ??
    '192.168.20.15';
  const batteryCapacityKwh = asNumber(
    pick('battery_capacity_kwh', 'BATTERY_CAPACITY_KWH'),
    DEFAULT_BATTERY_CAPACITY_KWH,
  );

  return {
    host,
    port: asNumber(pick('potisedge_port', 'POTISEDGE_PORT'), 502),
    unitId: asNumber(pick('potisedge_unit', 'POTISEDGE_UNIT'), 1),
    ...(() => {
      const target = resolveMqtt(
        (pick('mqtt_url', 'MQTT_URL') as string | undefined) ??
          'mqtt://core-mosquitto:1883',
        (pick('mqtt_user', 'MQTT_USER') as string | undefined) || undefined,
        (pick('mqtt_pass', 'MQTT_PASS') as string | undefined) || undefined,
      );
      return {
        mqttUrl: target.url,
        mqttUser: target.username,
        mqttPass: target.password,
      };
    })(),
    mqttPrefix:
      (pick('mqtt_prefix', 'MQTT_PREFIX') as string | undefined) ?? 'homeassistant',
    pollInterval: asNumber(pick('poll_interval', 'POLL_INTERVAL'), 30),
    discoveryPrefix:
      (pick('discovery_prefix', 'DISCOVERY_PREFIX') as string | undefined) ??
      'homeassistant',
    deviceName:
      (pick('device_name', 'DEVICE_NAME') as string | undefined) ??
      'PotisEdge IPS-6K-L120-S',
    timezone: pick('timezone', 'POTISEDGE_TIMEZONE') as string | undefined,
    webPort: asNumber(pick('web_port', 'WEB_PORT'), 8099),
    batteryCapacityKwh:
      batteryCapacityKwh > 0
        ? batteryCapacityKwh
        : DEFAULT_BATTERY_CAPACITY_KWH,
    supervisorToken: env.SUPERVISOR_TOKEN,
  };
}
