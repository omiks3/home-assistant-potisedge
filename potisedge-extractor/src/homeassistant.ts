/**
 * MQTT publishing with Home Assistant discovery.
 *
 * State topics live under <prefix>/potisedge/<name>/state and the discovery
 * configs under <discoveryPrefix>/sensor/potisedge_<name>/config.
 */
import mqtt, {MqttClient} from 'mqtt';
import type {Field} from './registers';
import type {Setting} from './control';
import type {BatteryTrackerField} from './battery';
import {redactUrl, type Config} from './config';

const DEVICE_IDENTIFIER = 'ipotisedge_ips6k_l120_s';
const BATTERY_TRACKER_IDENTIFIER = 'ipotisedge_battery_tracker';

export class HomeAssistantPublisher {
  private readonly client: MqttClient;
  private readonly discovered = new Set<string>();
  private readonly retired = new Set<string>();
  private connected = false;

  constructor(
    private readonly config: Config,
    /** called when a command for the inverter arrives */
    private readonly onCommand?: (name: string, payload: string) => void,
  ) {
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
      // now that we are connected, take the retired entities off the broker
      for (const name of this.retired) this.publishRetirement(name);
      // and listen for commands for the inverter
      this.client.subscribe(
        `${this.config.mqttPrefix}/potisedge/set/#`,
        {qos: 1},
        (error) => {
          if (error) console.error('could not subscribe:', error.message);
        },
      );
    });
    this.client.on('close', () => {
      this.connected = false;
      console.log('MQTT connection closed');
    });
    this.client.on('error', (error) => {
      console.error('MQTT error:', error.message);
    });
    this.client.on('message', (topic, payload) => {
      const prefix = `${this.config.mqttPrefix}/potisedge/set/`;
      if (!topic.startsWith(prefix)) return;
      const name = topic.slice(prefix.length);
      if (!name || name === 'result') return;
      this.onCommand?.(name, payload.toString());
    });
  }

  /**
   * Publish a setting as a number or a text entity, so that it can be changed
   * from Home Assistant.
   *
   * A number entity has a slider and a text entity a box, which is what a time
   * wants: the times are shown as HH:MM and written as HHMM.
   */
  publishControl(name: string, setting: Setting, value: number | undefined): void {
    if (!this.connected) return;
    const platform = setting.time
      ? 'text'
      : setting.switch === true
        ? 'switch'
        : setting.options && setting.options.length > 0
          ? 'select'
          : 'number';
    const topic = `${this.config.discoveryPrefix}/${platform}/potisedge_setting_${name}/config`;
    if (this.discovered.has(`control-${name}`)) return;
    this.discovered.add(`control-${name}`);
    const config: Record<string, unknown> = {
      name: `PotisEdge ${setting.name}`,
      unique_id: `${DEVICE_IDENTIFIER}_setting_${name}`,
      object_id: `${DEVICE_IDENTIFIER}_setting_${name}`,
      state_topic: setting.time
        ? `${this.config.mqttPrefix}/potisedge/setting_${name}/time`
        : platform === 'select'
          ? `${this.config.mqttPrefix}/potisedge/setting_${name}/option`
          : `${this.config.mqttPrefix}/potisedge/setting_${name}/state`,
      command_topic: `${this.config.mqttPrefix}/potisedge/set/${name}`,
      device: {
        identifiers: [DEVICE_IDENTIFIER],
        name: this.config.deviceName,
        manufacturer: 'iPotisEdge',
        model: 'IPS-6K-L120-S',
      },
      description: setting.note ?? setting.name,
    };
    if (setting.time) {
      config.command_template = "{{ value | replace(':','') }}";
    } else if (platform === 'select') {
      config.options = setting.options;
    } else if (setting.switch === true) {
      config.payload_on = '1';
      config.payload_off = '0';
      config.state_on = '1';
      config.state_off = '0';
      if (setting.icon) config.icon = setting.icon;
    } else {
      config.min = setting.min ?? 0;
      config.max = setting.max ?? 6000;
      config.step = setting.step ?? 1;
      if (setting.unit) config.unit_of_measurement = setting.unit;
    }
    // a switch's state is published by the setting's sensor field as "0"/"1"
    this.client.publish(topic, JSON.stringify(config), {retain: true, qos: 1});
  }

  /** Publish a time of day as HH:MM, for the text entities. */
  publishSettingTime(name: string, text: string): void {
    if (!this.connected) return;
    this.client.publish(
      `${this.config.mqttPrefix}/potisedge/setting_${name}/time`,
      text,
      {retain: true, qos: 0},
    );
  }

  /** Publish the chosen option label for a select setting, e.g. "Everyday". */
  publishSettingOption(name: string, option: string): void {
    if (!this.connected) return;
    this.client.publish(
      `${this.config.mqttPrefix}/potisedge/setting_${name}/option`,
      option,
      {retain: true, qos: 0},
    );
  }

  /**
   * Publish a switch that turns a charge or discharge window on and off.
   *
   * The state is whether a window is open now; the command opens one that
   * starts at the current minute, or closes the one that is open.
   */
  publishSwitch(name: string, label: string, on: boolean, icon: string): void {
    if (!this.connected) return;
    const topic = `${this.config.mqttPrefix}/potisedge/${name}/state`;
    this.client.publish(topic, on ? 'ON' : 'OFF', {retain: true, qos: 0});
    if (this.discovered.has(`switch-${name}`)) return;
    this.discovered.add(`switch-${name}`);
    const config: Record<string, unknown> = {
      name: `PotisEdge ${label}`,
      unique_id: `${DEVICE_IDENTIFIER}_${name}`,
      object_id: `${DEVICE_IDENTIFIER}_${name}`,
      state_topic: topic,
      command_topic: this.commandTopic(name),
      payload_on: 'ON',
      payload_off: 'OFF',
      state_on: 'ON',
      state_off: 'OFF',
      icon,
      device: {
        identifiers: [DEVICE_IDENTIFIER],
        name: this.config.deviceName,
        manufacturer: 'iPotisEdge',
        model: 'IPS-6K-L120-S',
      },
      description: `${label} without waiting for a scheduled time`,
    };
    this.client.publish(
      `${this.config.discoveryPrefix}/switch/potisedge_${name}/config`,
      JSON.stringify(config),
      {retain: true, qos: 1},
    );
  }

  /** The topic a command for the inverter is published to. */
  commandTopic(name: string): string {
    return `${this.config.mqttPrefix}/potisedge/set/${name}`;
  }

  /** The topic the result of the last command is published to. */
  resultTopic(): string {
    return `${this.config.mqttPrefix}/potisedge/set/result`;
  }

  /** Say what happened to the last command. */
  publishResult(result: Record<string, unknown>): void {
    if (!this.connected) return;
    this.client.publish(this.resultTopic(), JSON.stringify(result), {
      retain: true,
      qos: 1,
    });
  }

  /**
   * Publish the inverter's settings as one sensor, with the whole map in its
   * attributes.
   *
   * A setting changed in the vendor app can then be matched to its register by
   * looking at which one changed.
   */
  publishSettings(settings: Record<string, number>): void {
    if (!this.connected) return;
    const topic = `${this.config.mqttPrefix}/potisedge/settings`;
    this.client.publish(`${topic}/state`, 'ok', {retain: true, qos: 0});
    this.client.publish(`${topic}/attributes`, JSON.stringify(settings), {
      retain: true,
      qos: 1,
    });
    if (this.discovered.has('settings')) return;
    this.discovered.add('settings');
    this.client.publish(
      `${this.config.discoveryPrefix}/sensor/potisedge_settings/config`,
      JSON.stringify({
        name: 'PotisEdge settings',
        unique_id: `${DEVICE_IDENTIFIER}_settings`,
        object_id: `${DEVICE_IDENTIFIER}_settings`,
        state_topic: `${topic}/state`,
        json_attributes_topic: `${topic}/attributes`,
        device: {
          identifiers: [DEVICE_IDENTIFIER],
          name: this.config.deviceName,
          manufacturer: 'iPotisEdge',
          model: 'IPS-6K-L120-S',
        },
        description:
          "The inverter's settings, by register. The work mode and the " +
          'switches are in here, and so are the time-based control slots',
      }),
      {retain: true, qos: 1},
    );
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

  /**
   * Publish one reading of the battery energy tracker.
   *
   * These entities live on a device of their own, so Home Assistant can show
   * the energy in and out since the last full charge and the comparison with
   * the inverter's own SoC separately from the inverter's sensors.
   */
  publishBatteryTracker(
    field: BatteryTrackerField,
    value: number | string | undefined,
  ): void {
    if (!this.connected) return;
    const topic = this.stateTopic(field.name);
    this.client.publish(
      topic,
      value === undefined ? '' : value.toString(),
      {retain: true, qos: 0},
    );
    const key = `tracker-${field.name}`;
    if (this.discovered.has(key)) return;
    this.discovered.add(key);

    const config: Record<string, unknown> = {
      name: field.label,
      unique_id: `${BATTERY_TRACKER_IDENTIFIER}_${field.name}`,
      object_id: `${BATTERY_TRACKER_IDENTIFIER}_${field.name}`,
      state_topic: topic,
      device: {
        identifiers: [BATTERY_TRACKER_IDENTIFIER],
        name: `${this.config.deviceName} Battery Tracker`,
        manufacturer: 'iPotisEdge',
        model: 'Battery energy tracker',
        via_device: DEVICE_IDENTIFIER,
      },
      description: field.description,
    };
    if (field.unit) config.unit_of_measurement = field.unit;
    if (field.deviceClass) config.device_class = field.deviceClass;
    if (field.stateClass) config.state_class = field.stateClass;
    if (field.icon) config.icon = field.icon;
    if (!field.timestamp) config.value_template = '{{ value | float(0) }}';
    for (const key of Object.keys(config)) {
      if (config[key] === undefined) delete config[key];
    }
    this.client.publish(
      this.discoveryTopic(field.name),
      JSON.stringify(config),
      {retain: true, qos: 1},
    );
  }

  /**
   * Remove an entity that an earlier version of the add-on published.
   *
   * An empty payload on the discovery topic tells Home Assistant to drop the
   * entity, and an empty state payload clears the retained value.  If the
   * broker connection is not up yet the removal waits for it.
   */
  retire(name: string, platform: 'sensor' | 'number' | 'text' = 'sensor'): void {
    this.retired.add(`${platform}/${name}`);
    if (this.connected) this.publishRetirement(`${platform}/${name}`);
  }

  private publishRetirement(name: string): void {
    const [platform, entity] = name.split('/');
    if (platform === 'sensor') {
      this.client.publish(this.stateTopic(entity), '', {retain: true, qos: 0});
      this.client.publish(this.discoveryTopic(entity), '', {retain: true, qos: 1});
    } else {
      // a number or a text entity: the state of a time is on its own topic
      this.client.publish(
        `${this.config.mqttPrefix}/potisedge/setting_${entity}/state`,
        '',
        {retain: true, qos: 0},
      );
      this.client.publish(
        `${this.config.mqttPrefix}/potisedge/setting_${entity}/time`,
        '',
        {retain: true, qos: 0},
      );
      this.client.publish(
        `${this.config.discoveryPrefix}/${platform}/potisedge_setting_${entity}/config`,
        '',
        {retain: true, qos: 1},
      );
    }
    console.log(`removed the retired entity ${name}`);
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.client.end(false, {}, () => resolve()),
    );
  }
}
