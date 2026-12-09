# PotisEdge Extractor

Reads an **iPotisEdge IPS** inverter (IPS-6K-L120-S and similar) directly over
the local network and publishes the readings to Home Assistant over MQTT.

No cloud account, no vendor API, no polling of the PotisEdge servers — this talks
to the inverter's own communication dongle over Modbus TCP.

## What you get

| Entity | Unit | Register | Notes |
|---|---|---|---|
| `sensor.potisedge_grid_power` | W | `0x1504` | **Signed**: positive = importing from the grid, negative = exporting to it |
| `sensor.potisedge_grid_voltage` | V | `0x1350` | |
| `sensor.potisedge_grid_frequency` | Hz | `0x1005` | |
| `sensor.potisedge_grid_current` | A | `0x1502` | AC-couple meter current |
| `sensor.potisedge_ac_couple_voltage` | V | `0x1500` | AC-couple meter voltage |
| `sensor.potisedge_battery_soc` | % | `0x2000` | State of charge |
| `sensor.potisedge_battery_voltage` | V | `0x2006` | Pack voltage |
| `sensor.potisedge_battery_power` | W | `0x200A` | **Signed**: positive = discharging, negative = charging |
| `sensor.potisedge_battery_temperature` | °C | `0x201B` | |
| `sensor.potisedge_battery_health` | % | `0x2016` | State of health |
| `sensor.potisedge_battery_capacity` | Ah | `0x2035` | |
| `sensor.potisedge_battery_daily_charge_energy` | kWh | `0x200C` | |
| `sensor.potisedge_battery_total_charge_energy` | kWh | `0x200E` | |
| `sensor.potisedge_battery_daily_discharge_energy` | kWh | `0x2010` | |
| `sensor.potisedge_battery_total_discharge_energy` | kWh | `0x2012` | |
| `sensor.potisedge_battery_charge_limit_voltage` | V | `0x2030` | |
| `sensor.potisedge_battery_discharge_limit_voltage` | V | `0x2031` | |
| `sensor.potisedge_battery_charge_limit_current` | A | `0x2033` | |
| `sensor.potisedge_battery_discharge_limit_current` | A | `0x2036` | |
| `sensor.potisedge_battery_cell_voltage_1` / `_2` | V | `0x2017` / `0x2019` | Cell/module voltages |
| `sensor.potisedge_bms_status` | – | `0x2002` | BMS status word |
| `sensor.potisedge_inverter_temperature` | °C | `0x101C` | |
| `sensor.potisedge_dc_bus_voltage` | V | `0x1050` | |
| `sensor.potisedge_house_load` | W | computed | Grid power + battery power. Equals the true house load when there is no solar production |
| `sensor.potisedge_daily_energy` | kWh | `0x1337` | |

## Installation

1. In Home Assistant go to **Settings → Add-ons → Add-on store → ⋮ → Repositories**
2. Add `https://github.com/omiks3/home-assistant-potisedge`
3. Install **PotisEdge Extractor** from the store
4. Set the options below and start it

| Option | Value |
|---|---|
| `potisedge_host` | IP address of the communication dongle, e.g. `192.168.20.15` |
| `mqtt_url` | The broker, e.g. `mqtt://192.168.20.19:1883`. Leave empty to use the Mosquitto add-on (`mqtt://core-mosquitto:1883`) |
| `mqtt_user` / `mqtt_pass` | Only if your broker requires them |

The broker credentials can be given **either way** - embedded in the URL

```
mqtt://username:password@192.168.20.19:1883
```

or in their own fields with a plain URL. Both work, and if both are given the
separate fields win. Whichever you use, the password is redacted from the log.

The MQTT integration in Home Assistant then picks the sensors up automatically
through discovery.

## Important: the dongle only talks to one client at a time

The dongle serves **one** Modbus TCP client at a time, and while it is talking to
you it **stops talking to the cloud** — so the PotisEdge vendor app freezes for a
moment around each poll. This add-on therefore:

* opens a connection, reads only the registers it needs, and **closes it again**
  immediately, and
* defaults to a 30 second poll interval.

Do not set the interval below about 5 seconds. If the vendor app matters more than
the poll rate, raise the interval.

## The register map is dynamic

The dongle assembles its Modbus map from the devices it finds on the RS485 bus.
Tables come and go — a duplicate battery table at `0x1600` disappeared entirely when
that device dropped off the bus. The add-on treats every register as optional: if
one stops answering, that entity simply stops updating rather than the add-on
failing.

The dongle also occasionally returns a corrupt block scaled up by roughly 15x. Every
field has a plausible range and out-of-range values are discarded.

## Notes on the numbers

* The inverter is **AC coupled** in this installation — there is no DC PV input,
  so all solar production is measured by the meter, not the inverter.
* `grid_power` is the power at the grid connection. With solar on the roof and the
  battery charging, this goes negative while the system exports.
* `battery_power` is positive when the battery is discharging and negative when it
  is charging, matching the vendor app's convention.
* `house_load` is `grid_power + battery_power`. When solar is producing it is
  actually *load minus production*, so it reads negative or small during the day.
  Use `grid_power` and `battery_power` for the individual flows.

## Running outside Home Assistant

```bash
npm install
POTISEDGE_HOST=192.168.20.15 MQTT_URL=mqtt://192.168.20.19:1883 npm start
```

Credentials can be in the URL or in `MQTT_USER` / `MQTT_PASS`; both are accepted.

## Building from source

```bash
cd potisedge-extractor
npm install
npm run compile
npm test
```

## Credits

This add-on is modelled closely on
[**WiNet Extractor**](https://github.com/NickStallman/home-assistant-repo/tree/main/winet-extractor)
by **Nick Stallman** — the add-on layout (`config.yaml` options and schema,
`Dockerfile` multi-arch build, `run.sh` with `with-contenv`, TypeScript sources
compiled to `build/src`, `translations/en.yaml`), the MQTT-with-discovery
approach, and the read-only-by-design philosophy all come from that project.

Nick's
[SG-Docs](https://github.com/NickStallman/SG-Docs) is also the reference that
showed this whole approach is possible: reading a Chinese inverter's own
communication dongle over local Modbus TCP and publishing it to Home Assistant
directly, rather than going through the vendor's cloud. His WiNet/Sungrow work is
what made it obvious that the same thing should be possible for a PotisEdge
dongle.

The **register map for the iPotisEdge IPS inverter itself was reverse engineered
from scratch** for this add-on, by reading the dongle's Modbus registers and
matching them against the values the PotisEdge app displayed on the same device.
The method is written up in detail in
`~/Potisedge_docs/NOTES.md`.

Thanks also to Nick for the `winet-extractor` sibling add-ons and for maintaining
the pattern that made a second one straightforward to write.

## Licence

MIT

The register map reverse engineering for the iPotisEdge IPS inverter is original work
for this add-on; see the Credits section above for the parts that are not.
