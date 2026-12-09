/**
 * PotisEdge Extractor - reads the iPotisEdge IPS inverter over local Modbus
 * TCP and publishes it to Home Assistant over MQTT.
 *
 * The dongle serves a single Modbus client at a time and stops talking to the
 * cloud while we are connected, so each poll opens a connection, reads the
 * registers it needs and disconnects again.
 */
import {ModbusClient, toSigned16} from './modbus';
import {FIELDS, EXTRA_ADDRESSES, type Field} from './registers';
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
  if (field.address2 !== undefined) {
    const second = raw.get(field.address2);
    if (second === undefined) return undefined;
    const secondValue =
      field.kind === 's16' ? toSigned16(second) : second;
    value += field.op === '-' ? -secondValue : secondValue;
  }
  value *= field.scale;
  if (field.plausible) {
    const [low, high] = field.plausible;
    if (value < low || value > high) return undefined;
  }
  return value;
}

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

  const addresses = new Set<number>(EXTRA_ADDRESSES);
  for (const field of FIELDS) {
    addresses.add(field.address);
    if (field.address2 !== undefined) addresses.add(field.address2);
    for (const extra of field.extraAddresses ?? []) addresses.add(extra);
  }

  let failures = 0;
  for (;;) {
    const started = Date.now();
    try {
      const raw = await modbus.read([...addresses]);
      failures = 0;
      let published = 0;
      for (const field of FIELDS) {
        const value = decodeValue(field, raw);
        // publish even when the value is missing, so a stale retained reading
        // does not linger in Home Assistant
        publisher.publish(field, value);
        if (value !== undefined) published++;
      }
      console.log(
        `read ${raw.size} registers, published ${published} values ` +
          `in ${Date.now() - started}ms`,
      );
    } catch (error) {
      failures++;
      console.error(
        `read failed (${failures} in a row): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(1, config.pollInterval * 1000)),
    );
  }
}

main().catch((error) => {
  console.error('fatal:', error);
  process.exit(1);
});
