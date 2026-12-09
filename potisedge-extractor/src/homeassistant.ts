/**
 * MQTT publishing with Home Assistant discovery.
 *
 * State topics live under <prefix>/potisedge/<name>/state and the discovery
 * configs under <discoveryPrefix>/sensor/potisedge_<name>/config.
 */
import mqtt, {MqttClient} from 'mqtt';
import type {Field} from './registers';
import {redactUrl, type Config} from './config';

const DEVICE_IDENTIFIER = 'ipotisedge_ips6k_l120_s';

export class HomeAssistantPublisher {
  private readonly client: MqttClient;
  private readonly discovered = new Set<string>();
  private connected = false;

  constructor(private readonly config: Config) {
    this.client = mqtt.connect(config.mqttUrl, {
      username: config.mqttUser,
      password: config.mqttPass,
      reconnectPeriod: 10000,
      connectTimeout: 15000,
      clean: true,
    });
    this.client.on('connect', () => {
      this.connected = true;
      this.client.publish(
        `${this.config.mqttPrefix}/potisedge/status`,
        'online',
        {retain: true},
      );
      console.log(
        `connected to MQTT broker at ${redactUrl(this.config.mqttUrl)}`,
      );
    });
    this.client.on('close', () => {
      this.connected = false;
      console.log('MQTT connection closed');
    });
    this.client.on('error', (error) => {
      console.error('MQTT error:', error.message);
    });
  }

  private stateTopic(name: string): string {
    return `${this.config.mqttPrefix}/potisedge/${name}/state`;
  }

  private discoveryTopic(name: string): string {
    return `${this.config.discoveryPrefix}/sensor/potisedge_${name}/config`;
  }

  /**
   * Publish one reading and, the first time, the discovery config.
   *
   * A value of undefined means the register could not be read this cycle - the
   * dongle's map is dynamic and some tables come and go.  We publish an empty
   * payload so Home Assistant shows the entity as unavailable rather than
   * leaving a stale retained number on screen.
   */
  publish(field: Field, value: number | undefined): void {
    if (!this.connected) return;
    this.client.publish(
      this.stateTopic(field.name),
      value === undefined ? '' : value.toString(),
      {retain: true, qos: 0},
    );
    if (this.discovered.has(field.name)) return;
    this.discovered.add(field.name);

    const config: Record<string, unknown> = {
      name: `PotisEdge ${field.name.replace(/_/g, ' ')}`,
      unique_id: `${DEVICE_IDENTIFIER}_${field.name}`,
      object_id: `${DEVICE_IDENTIFIER}_${field.name}`,
      state_topic: this.stateTopic(field.name),
      device: {
        identifiers: [DEVICE_IDENTIFIER],
        name: this.config.deviceName,
        manufacturer: 'iPotisEdge',
        model: 'IPS-6K-L120-S',
      },
      state_class: field.stateClass,
      unit_of_measurement: field.unit,
      device_class: field.deviceClass,
      value_template: '{{ value | float(0) }}',
    };
    if (field.description) config.description = field.description;
    for (const key of Object.keys(config)) {
      if (config[key] === undefined) delete config[key];
    }
    this.client.publish(
      this.discoveryTopic(field.name),
      JSON.stringify(config),
      {retain: true, qos: 1},
    );
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.client.end(false, {}, () => resolve()),
    );
  }
}
