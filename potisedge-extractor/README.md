# PotisEdge Extractor

Reads an **iPotisEdge IPS** inverter (IPS-6K-L120-S and similar) directly over
the local network and publishes the readings to Home Assistant over MQTT.

No cloud account, no vendor API, no polling of the PotisEdge servers — this talks
to the inverter's own communication dongle over Modbus TCP.

## What you get

### Grid and site flow

| Entity | Unit | Register | Notes |
|---|---|---|---|
| `sensor.potisedge_ac_coupler_power` | W | `0x1504` | The AC-couple meter: production coming in from the AC-coupled PV inverter. A magnitude, so never negative |
| `sensor.potisedge_ac_coupler_current` | A | `0x1502` | **Signed** - negative while exporting |
| `sensor.potisedge_ac_coupler_voltage` | V | `0x1500` | |
| `sensor.potisedge_ac_coupler_frequency` | Hz | `0x150F` | |
| `sensor.potisedge_ac_coupler_daily_energy` | kWh | from `0x1513` | |
| `sensor.potisedge_ac_coupler_total_energy` | kWh | `0x1513` | |
| `sensor.potisedge_backup_voltage` | V | `0x1350` | The backup circuit's voltage |
| `sensor.potisedge_backup_current` | A | `0x1352` | The backup circuit's current |
| `sensor.potisedge_backup_power` | W | `0x1354` | The backup circuit's power |
| `sensor.potisedge_backup_frequency` | Hz | `0x1355` | The backup circuit's frequency |
| `sensor.potisedge_backup_daily_energy` | kWh | from `0x1363` | Energy used on the backup circuit today |
| `sensor.potisedge_backup_total_energy` | kWh | `0x1363` | Total energy used on the backup circuit |
| `sensor.potisedge_house_load` | W | `0x130B` | The meter's own load register - the same number the app shows as "Load L1". The meter table holds the same value at `0x162F`, which is used as a fallback. A magnitude, so never negative |
| `sensor.potisedge_grid_power` | W | `0x2F09` | **Export positive**. Read straight from the grid meter in the `0x2F00` table - a direct measurement, not a balance |
| `sensor.potisedge_grid_import_power` | W | `0x2F09` | The opposite sign - import positive, which is the convention the vendor app's Grid page uses (and the one the grid meter itself uses) |
| `sensor.potisedge_grid_voltage` | V | `0x131A` | The grid connection's voltage |
| `sensor.potisedge_grid_meter_current` | A | `0x131D` | The meter's measured grid L1 current (32-bit signed, 0.01 A). The vendor app's Grid current is derived from power / voltage, so it may differ |
| `sensor.potisedge_grid_frequency` | Hz | `0x1005` | |
| `sensor.potisedge_grid_daily_feeder_energy` | kWh | from `0x1309` | Energy fed OUT to the grid today |
| `sensor.potisedge_grid_total_feeder_energy` | kWh | `0x1309` | Total energy fed OUT to the grid |
| `sensor.potisedge_grid_daily_import_energy` | kWh | from `0x1307` | Energy taken IN from the grid today |
| `sensor.potisedge_grid_total_import_energy` | kWh | `0x1307` | Total energy taken IN from the grid |
| `sensor.potisedge_load_daily_energy` | kWh | from `0x1311` | Energy consumed by the house today |
| `sensor.potisedge_load_total_energy` | kWh | `0x1311` | Total energy consumed by the house |

### The backup circuit

The inverter has a backup (EPS) output, and the app has a page of its own for
it. When the backup circuit is switched on, the loads move onto it and the
house load drops to nearly nothing.

The six numbers on that page are now published as well:

| App page | Entity | Register |
|---|---|---|
| L1 | `sensor.potisedge_backup_voltage` | `0x1350` |
| L1 | `sensor.potisedge_backup_current` | `0x1352` |
| L1 | `sensor.potisedge_backup_power` | `0x1354` |
| Frequency | `sensor.potisedge_backup_frequency` | `0x1355` |
| Daily load Energy | `sensor.potisedge_backup_daily_energy` | `0x1363` |
| Total load Energy | `sensor.potisedge_backup_total_energy` | `0x1363` |

They were matched against the app on 14-12: the app showed 232.80 V / 9.16 A /
2.23 kW while the registers read 233.6 V / 9.06 A / 2193 W, and the app's
"9.00 kWh" for both the daily and the total load energy was a register reading
9.82 kWh (the app rounds down, and the two are the same because the backup
circuit had not been used before that day).

The backup circuit runs at the inverter's own output voltage, which is a little
higher than the grid's - so `sensor.potisedge_grid_voltage` now comes from
`0x131A`, which is what the app's Grid page shows (229.90 V).

### Battery

| Entity | Unit | Register | Notes |
|---|---|---|---|
| `sensor.potisedge_battery_soc` | % | `0x2000` | |
| `sensor.potisedge_battery_voltage` | V | `0x2006` | |
| `sensor.potisedge_battery_power` | W | `0x200A` | **Signed**: positive = discharging, negative = charging. Checked against the pack voltage and current |
| `sensor.potisedge_battery_current` | A | `0x2008` | The battery's current |
| `sensor.potisedge_battery_temperature` | °C | `0x201B` | |
| `sensor.potisedge_battery_health` | % | `0x2016` | State of health |
| `sensor.potisedge_battery_capacity` | Ah | `0x2035` | |
| `sensor.potisedge_battery_daily_charge_energy` | kWh | from `0x200E` | |
| `sensor.potisedge_battery_total_charge_energy` | kWh | `0x200E` | |
| `sensor.potisedge_battery_daily_discharge_energy` | kWh | from `0x2012` | |
| `sensor.potisedge_battery_total_discharge_energy` | kWh | `0x2012` | |
| `sensor.potisedge_battery_charge_limit_voltage` | V | `0x2030` | |
| `sensor.potisedge_battery_discharge_limit_voltage` | V | `0x2031` | |
| `sensor.potisedge_battery_charge_limit_current` | A | `0x2033` | |
| `sensor.potisedge_battery_discharge_limit_current` | A | `0x2036` | |
| `sensor.potisedge_battery_cell_voltage_1` / `_2` | V | `0x2017` / `0x2019` | Cell/module voltages |
| `sensor.potisedge_bms_status` | – | `0x2002` | |

### Battery energy tracker

The battery's own state of charge can sit on the same figure for hours while
the battery keeps discharging. The extractor therefore publishes a second
Home Assistant device, **Battery Tracker**, which follows the energy that has
actually gone in and out of the battery since its last full charge, using the
battery's cumulative charge (`0x200E`) and discharge (`0x2012`) counters, and
compares an energy-based SoC with the one the inverter reports:

| Entity | Meaning |
|---|---|
| `sensor.potisedge_battery_tracker_charged_since_full` | Energy put into the battery since the last full charge (kWh) |
| `sensor.potisedge_battery_tracker_discharged_since_full` | Energy taken out of the battery since the last full charge (kWh) |
| `sensor.potisedge_battery_tracker_remaining` | Estimated energy left in the battery (kWh) |
| `sensor.potisedge_battery_tracker_soc_estimate` | Estimated state of charge from the energy balance (%) |
| `sensor.potisedge_battery_tracker_soc_modbus` | State of charge the inverter reports over Modbus (%) |
| `sensor.potisedge_battery_tracker_soc_difference` | Estimated SoC minus the Modbus SoC (%) |
| `sensor.potisedge_battery_tracker_last_full_charge` | When the last full charge was seen |

The estimate is anchored on the reported SoC when the tracker first starts,
and the counters reset to zero when a full charge is seen. A full charge is
recognised when the battery reports 100 %, or when the energy estimate reaches
the configured capacity and charging has stopped. The full capacity is
`battery_capacity_kwh`, 28.8 kWh by default (600 Ah at 48 V). The tracker's
state is kept in the add-on's `/data` file, so restarting the add-on does not
lose the count since the last full charge.

### Inverter

| Entity | Unit | Register |
|---|---|---|
| `sensor.potisedge_inverter_temperature` | °C | `0x101C` |
| `sensor.potisedge_running_hours` | h | `0x1024` |
| `sensor.potisedge_dc_bus_voltage` | V | `0x1050` |
| `sensor.potisedge_inverter_voltage` | V | `0x1001` |
| `sensor.potisedge_inverter_current` | A | `0x1002` |
| `sensor.potisedge_inverter_power` | W | `0x1003` (32-bit, 0.1 W) |
| `sensor.potisedge_inverter_mode` | – | `0x101D` |
| `sensor.potisedge_error_code_1` | bit field | `0x101E` |
| `sensor.potisedge_error_code_2` | bit field | `0x101F` |
| `sensor.potisedge_error_code_3` | bit field | `0x1020` |
| `sensor.potisedge_battery_error` | bit field | `0x2013` |

`inverter_voltage`, `inverter_current` and `inverter_power` are the
**inverter's own** L1 AC measurements at its own terminal — they do not come
from the grid meter and do not depend on it. They are there to tell the two
apart when the meter data goes wrong: on 29-12 the meter-fed
`grid_voltage` fell to 10.7 V and `grid_import_power` read −45 W while the
inverter's own readings were still 234.8 V, 3.21 A and −737.3 W. The 32-bit
power is signed — it is negative while power is flowing in (importing /
charging).

`inverter_mode` is 0 initial, 1 standby, 3 on-grid, 4 off-grid, 5 fault or
9 shutdown. The four error words are bit fields; the bit meanings are in each
sensor's definition in the add-on source (they come from the Senergy/APD
Modbus protocol V1.2). The ones worth knowing about:

* `error_code_2` — bit 1 grid under voltage (**A1**), bit 2 grid absent
  (**A2**), bit 13 grid abnormal (**A6**)
* `error_code_3` — bit 5 data logger lost (**CH**), **bit 6 meter lost
  (CJ)**, bit 7 inverter lost (no manual code)
* `battery_error` — bit 2 battery under voltage / app "Low battery"
  (**D3**), bit 7 backup output voltage abnormal (**D7**), bit 8
  communication error inverter-BMS (**D8**)

The **A/B/C/D/P letter codes** in brackets are the fault codes the app's Log
page and the inverter user manual (section 8.2, Inverter Troubleshooting)
show — e.g. the app's `A1-Grid under voltage`, `A2-Grid absent`,
`D3-Low battery`, `D7-Backup output voltage abnormal` and
`D8-Communication error(Inverter-BMS)` are the manual's A1, A2, D3, D7 and
D8, and each one is a single bit in one of the four error words. The mapping
is not by letter: A1/A2/A3/A4/A0/A6/A7 are bits 1/2/3/4/0/13/15 of
`error_code_2` (`0x101F`), D1–D8 and A8 are in `battery_error` (`0x2013`),
C-codes are mostly in `error_code_1` (`0x101E`), and parallel/logger/meter
codes are in `error_code_3` (`0x1020`). A few protocol bits have no code in
the manual (arc fault, AFCI lost, SPD defective, generator voltage abnormal,
…).

When the meter's data went wrong on 29-12 none of these bits were set (the
meter was still answering — just with wrong numbers), which is why the
incident left nothing in the alarm log either. A genuinely missing meter sets
bit 6 of `error_code_3`.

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
| `timezone` | The time zone the house is in, e.g. `Australia/Melbourne`. Leave empty and Home Assistant is asked instead. See [the daily counters](#the-daily-counters-are-worked-out-here) |
| `battery_capacity_kwh` | Full battery capacity in kWh for the [battery energy tracker](#battery-energy-tracker). Default `28.8` |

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

## The daily counters are worked out here

Every daily counter is worked out here, from the totals, with the day rolling
over at **midnight** - so a day starts at nothing. The dongle's own daily
counters are not used: they are derived from a midnight snapshot that does not
always survive the night (its daily import once read 8.63 kWh for a day in
which 0.9 kWh was imported) and they reset an hour early, which made the
day start at about a kilowatt-hour instead of zero. Its
counters also reset an hour or so before midnight.

So the daily counters are worked out here instead, from the meter's totals -
which are solid and match the vendor app exactly - and our own snapshot of
them, taken when the day rolls over. The day rolls over at **midnight**, the
same as the app's, so a day starts at nothing.

The dongle sometimes serves a stale copy of the meter's table, and a stale
total is always lower than the real one, so the biggest total seen is the
freshest one - and that is the one the daily counters are worked out from.

The meter's **totals** are solid - they match the vendor app exactly - so the
extractor takes its own snapshot of each total when the day rolls over and
works the daily out from it, which is what the app does with the cloud's own
record. The snapshot is kept in the add-on's `/data` directory, so restarting
the add-on does not throw the daily counters away.

The day roll-over is noticed when the dongle's own counter drops - that is the
dongle taking its midnight snapshot - and, if that was missed (the add-on was
off, or the counter has gone bad), when the local date changes.

"Midnight" means midnight at the house, and the add-on runs in a container that
has no idea what time it is, so it asks Home Assistant what time zone it is
configured for. The `timezone` option overrides that if the house is in a
different one.

## Controlling the inverter

The dongle passes Modbus writes on to the inverter, so the settings on the
app's **Work mode** page - the hybrid work mode, the "charge by grid" and
"time based control" switches, and the charge and discharge slots of the
time-based control - can be read and written from here.

Two things are published:

* `sensor.potisedge_settings` carries the whole of the dongle's settings block
  in its attributes, so a setting changed in the app can be matched to its
  register by looking at which one changed;
* the settings that are known are published as sensors of their own, with
  names like `sensor.potisedge_setting_charge_1_power`.

A setting is changed by publishing a value to
`<mqtt_prefix>/potisedge/set/<setting>` - by name (`charge_1_power`) or by
address (`0x2169`) - and the result is published on
`<mqtt_prefix>/potisedge/set/result`:

```json
{"ok":true,"setting":"charge_1_power","address":8553,"value":6000,"readBack":6000}
```

Only the registers that hold settings may be written, so a mistyped address
cannot change something else on the inverter.

### From Home Assistant

The settings that can be changed are published as entities Home Assistant can
write to - a **number** for the powers, SOC and voltage limits, a **select**
for the work mode, capacity mode and frequencies, a **switch** for the
switches, and a **text** box for the times, which are shown as `HH:MM`:

| Entity | Register | Setting |
|---|---|---|
| `select.potisedge_setting_hybrid_work_mode` | `0x2100` | Work mode: `Self-consumption mode`, `Feed-in priority mode` (1) or `Back-up mode` (3) |
| `switch.potisedge_setting_time_based_control` | `0x214C` | Time-based Control switch (1 = on) |
| `select.potisedge_setting_capacity_mode` | `0x2124` | `SOC(%)` (0) or `Voltage(V)` (1): what a slot stops at |
| `switch.potisedge_setting_charge_by_grid` | `0x2115` | Charge by Grid switch (1 = on) |
| `number.potisedge_setting_charge_by_grid_end_soc` | `0x2117` | Charge by grid to (%) when Capacity Mode is SOC |
| `number.potisedge_setting_charge_by_grid_end_voltage` | `0x2148` | Charge-by-grid end battery voltage (V; register in 0.1 V) when Capacity Mode is Voltage |
| `number.potisedge_setting_charge_1_power` | `0x2169` | the power slot 1 charges with |
| `number.potisedge_setting_discharge_1_power` | `0x216D` | the power slot 1 discharges with |
| `number.potisedge_setting_charge_1_end_soc` | `0x216A` | the SOC slot 1 stops charging at |
| `number.potisedge_setting_charge_1_end_voltage` | `0x216B` | the battery voltage slot 1 stops charging at (V; register in 0.1 V) |
| `number.potisedge_setting_discharge_1_end_soc` | `0x216E` | the SOC slot 1 stops discharging at |
| `number.potisedge_setting_discharge_1_end_voltage` | `0x216F` | the battery voltage slot 1 stops discharging at (V; register in 0.1 V) |
| `select.potisedge_setting_charge_1_frequency` | `0x2101` | how often Charge time 1 repeats: `Once` or `Everyday` |
| `select.potisedge_setting_charge_2_frequency` | `0x2106` | the same for time pair 2 |
| `select.potisedge_setting_charge_3_frequency` | `0x210B` | the same for time pair 3 |
| `text.potisedge_setting_charge_1_start_time` | `0x2102` | the time charge slot 1 starts |
| `text.potisedge_setting_charge_1_end_time` | `0x2103` | the time charge slot 1 ends |
| `text.potisedge_setting_discharge_1_start_time` | `0x2104` | the time discharge slot 1 starts |
| `text.potisedge_setting_discharge_1_end_time` | `0x2105` | the time discharge slot 1 ends |

and the same power / end SOC / end voltage / start and end times for slots 2
and 3 (`0x2170`–`0x217F` and `0x2107`–`0x210F`). The Work mode, switches,
Capacity Mode and end-voltage registers were decoded from the CloudInverter
portal's own Remote Setting form on 29-12; the charge slot 1 frequency was
identified on 23-12 (changing Charge time 1 from Once to Everyday in the app
moved `0x2101` from 0 to 1). They can be set from the Home Assistant
interface, or by an automation - which is what the wholesale market needs:
switch the inverter between charging from the grid and feeding it when the
price says so.

A time is written as `HH:MM` and packed into the register the way the inverter
keeps it: the hour in the high byte and the minute in the low one, so 10:15 is
2575. The inverter keeps each time pair in the `0x2100` block with its
frequency register first: `0x2101` then the four times `0x2102`–`0x2105`,
`0x2106` then `0x2107`–`0x210A`, and `0x210B` then `0x210C`–`0x210F` (charge
start, charge end, discharge start, discharge end).

**A window that is set to *Once* fires and then the times are gone again.**
That is the inverter's own behaviour, and it is why a schedule that has been
running does not show up in the registers afterwards. Set the **Frequency** to
*Everyday* for a schedule that is to repeat; that is `0x2101` = 1 for Charge
time 1 (0 = Once).

### Charging or discharging now

A window whose start time is the current minute opens at once, so these two
switches turn the inverter on without setting a schedule:

| Entity | What it does |
|---|---|
| `switch.potisedge_discharge_now` | opens the discharge slot's window now - the battery feeds the grid within seconds |
| `switch.potisedge_charge_now` | opens the charge slot's window now - the battery charges from the grid, as fast as its BMS allows |

Turning one on writes the slot's start as the current time and its end as
23:59, both in one Modbus request; turning it off clears both, which stops the
window within a few seconds. The switch shows on while the slot's window is
open.

**These switches still work alongside a built-in daily schedule.** They write
directly to the same slot registers, so using `charge_now` overrides the
built-in window's start/end times, and turning it off clears them. After using
the instantaneous switches, restore the daily schedule's start time, end time
and Frequency (Everyday) from the app or from the HA text/select entities if
you want the built-in schedule to run again.

Two things the inverter decides for itself: the battery will not charge at
the full 6 kW when it is nearly full, and it will not discharge below the
slot's end SOC. While a forced window is still open at that end SOC, the
inverter stops the battery completely, so the house would import from the
grid. The add-on tracks the windows it opened and closes a `charge_now` or
`discharge_now` window itself as soon as the battery reaches the end SOC (or
the window passes its end time), which returns the inverter to normal
self-consumption. A window set as a schedule in the app is left alone.

### The web page

The add-on has a web page of its own, on port **8099** on the host
(`http://<the address of Home Assistant>:8099`). The port can be changed under
the add-on's Network settings, and the add-on's **Open Web UI** button opens the
page as well. It shows:

* the settings, by name and by register, with their current values,
* the whole of the dongle's settings block, so a setting whose address is not
  known yet can still be found and changed,
* a box for writing any register in the settings blocks by its number.

The page has no password of its own, so keep it on the network you trust.

The grid protection parameters - the ones on the app's Grid Parameters page -
are read only: the command channel and the web page both refuse them.

### The grid protection parameters

The app has a **Grid Parameters** page - the grid protection settings, the
connection and reconnection limits and the loss levels. The ones that are in
the dongle's register map are published as sensors:

| The app's Grid Parameters | Entity |
|---|---|
| Frequency High Loss Level L1 | `sensor.potisedge_grid_freq_high_loss` |
| Frequency Low loss Level L1 | `sensor.potisedge_grid_freq_low_loss` |
| Voltage Low Loss Level L1 | `sensor.potisedge_grid_voltage_low_loss_l1` |
| Voltage Low Loss Level L2 | `sensor.potisedge_grid_voltage_low_loss_l2` |
| First Connect Power Gradient | `sensor.potisedge_grid_first_connect_power_gradient` |
| Reconnect Power Gradient | `sensor.potisedge_grid_reconnect_power_gradient` |
| Grid First Connection Voltage High Limit | `sensor.potisedge_grid_first_connect_voltage_high` |
| Grid First Connection Frequency High Limit | `sensor.potisedge_grid_first_connect_frequency_high` |
| Grid Reconnection Voltage High Limit | `sensor.potisedge_grid_reconnect_voltage_high` |
| Grid Reconnection Voltage Low Limit | `sensor.potisedge_grid_reconnect_voltage_low` |
| Grid Reconnection Frequency High Limit | `sensor.potisedge_grid_reconnect_frequency_high` |
| Frequency High Loss Time Level L1 | `sensor.potisedge_grid_freq_high_loss_time` |
| a connect or reconnect delay time | `sensor.potisedge_grid_delay_time` |

The rest of the page - the voltage high loss levels, the loss times and the
reconnection frequency low limit - is not in the dongle's map at all; the app
keeps those in the cloud. These parameters are read only, and the command
channel refuses to write them.

## Clean readings

The dongle's meter table comes and goes, and when it answers from a stale copy
it hands out values from hours ago.  In Home Assistant that showed up as the
grid energy counters saw-toothing up and down between 1 and 13 kWh, and the
battery's state of charge dropping to 0 % and jumping back.

Every reading is therefore checked against the previous one before it is
published:

* a counter cannot move by more than the inverter can deliver between two
  polls, so a jump of 12 kWh is kept out,
* a running total never goes down,
* a daily counter only goes down when it resets, and that happens at midnight,
* an amount of energy is never negative,
* and a daily counter is never more than the total it belongs to,
* and the state of charge cannot fall from 90 % to 0 % between two polls.

A reading that cannot be real is discarded and the last good value is kept, so
the graphs come out clean instead of spiky.

## When the dongle stops talking to the inverter

The dongle caches the inverter's values and serves them from that cache. When
the link between the dongle and the inverter goes quiet, the dongle keeps
handing out the same frozen numbers - the reads succeed, so nothing looks
wrong, but the data is hours old.

The inverter has a free-running counter (`0x1064`) that ticks about a hundred
times a second. It cannot read the same value twice in a row unless the dongle
has stopped refreshing its cache, so the extractor uses it as a liveness probe:
when the values freeze, every entity is published as **unavailable** rather
than showing a number that looks live.

## Some registers are magnitudes, not signed numbers

The smart meter's registers hold the **magnitude** of a measurement, in tenths
of a watt. That means they run out of room at 6553.5 W, and a signed 16 bit
read turns every reading above 3276.7 W into a negative number:

```
real production 5084 W  ->  register 50840  ->  read as signed: -1469.6 W
```

Both the AC couple power (`0x1504`) and the house load (`0x130B`) are read as
unsigned, so they cannot go negative.

The inverter's own registers - the battery power (`0x200A`) and the grid
meter's power (`0x2F09`) - really are signed, and are read that way.

## The grid power is measured, not worked out

The grid connection's power is read directly from the grid meter, which lives in
the `0x2F00` table:

| Register | Meaning |
|---|---|
| `0x2F09` | The grid connection's power, in watts. **Negative while the site is exporting** |

Earlier versions worked the grid power out from a balance
(`ac_coupler_power + battery_power − house_load`). That is wrong: the
AC-couple meter's own power register (`0x1504`) does not always hold the
production - it can read something else entirely for hours at a time - and a
balance built on it drifts by thousands of watts.

The direct reading was checked against a second inverter on the same grid: over
an hour the two meters agreed to within 36 W on average.

## Using it with the Home Assistant energy dashboard

The energy dashboard wants two energy entities per grid: one for what comes in
from the grid and one for what goes out to the grid. They are here:

| Dashboard slot | Entity |
|---|---|
| Grid import | `sensor.potisedge_grid_total_import_energy` (`0x1307`) |
| Grid export | `sensor.potisedge_grid_total_feeder_energy` (`0x1309`) |

Both are totals in kWh that only ever go up. The matching *power* entities are
`sensor.potisedge_grid_import_power` (positive while importing) and
`sensor.potisedge_grid_power` (positive while exporting).

## Some tables can only be read from their base address

The `0x1600` meter table is not a normal block of registers: a request for
`0x162F` on its own is answered with "illegal data address", and so is a request
for `0x1620` with any count - but a request for `0x1600` comes back with the
whole table (the dongle always answers with the complete table, whatever count
was asked for). The extractor therefore reads such tables through their base
address and never asks for the individual registers.

The house load lives in the meter table, but the same number is also available at
`0x130B`, in the stable `0x1300` block, which never disappears. Read back to
back the two copies agree to within 0.1 W, so `0x130B` is what is used and the
meter table's copy is the fallback.

## The register map is dynamic

The dongle assembles its Modbus map from the devices it finds on the RS485 bus, and
**tables come and go**. The `0x1600` table held duplicate copies of the battery
fields plus the meter's own load register, and at times it shrank to a single
register or vanished entirely.

Every register is therefore treated as optional:

* if one stops answering, that entity is published as **unavailable** rather than
  leaving a stale retained number on screen, and
* a single missed poll does not blank an entity - it takes two in a row, so a table
  that briefly disappears does not make the entity flap.

## Poll interval, and being a good WiFi neighbour

The dongle serves **one Modbus client at a time** and stops talking to the cloud
while it is serving you, so every poll takes the PotisEdge vendor app offline for
the length of the poll. This add-on is built to keep that window as small as
possible:

* **one TCP connection per poll**, reused for every register in that poll
* **one request per block of registers** - a poll is 11 requests for 36 fields,
  not 36 requests
* a **failed range is bisected**, not probed address by address, so a table that
  disappeared costs 2 requests rather than 20
* an **8 second budget** on the whole poll - if the inverter stops answering, the
  dongle's live RS485 fetch can block for seconds, and the poll gives up rather
  than sitting on the dongle
* **exponential backoff** when reads fail, so a busy dongle is not hammered
* a **minimum interval of 5 seconds**, whatever the option says

| `poll_interval` | Effect |
|---|---|
| 5 s | Fastest allowed. The inverter only refreshes its own measurements about once a second, so this gains little, and the vendor app will suffer. |
| 15–30 s | A good balance. The default is 30 s. |
| 60 s+ | Lightest on the dongle and the network. |

**About the WiFi.** This add-on itself is not a bandwidth problem - 10 small
Modbus requests and 31 small MQTT messages every 30 seconds is nothing. The risk is
indirect: a dongle that is constantly being polled stops serving its cloud link, and
a dongle that has wedged (which happened during development, and which is exactly
what the backoff and the budget above exist to prevent) can sit in a TCP-retry
storm that upsets other WiFi clients on the same access point. If your WiFi is
unstable, raise `poll_interval`, and if the vendor app starts missing data, that is
the first thing to change.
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

## Trying it out without the inverter

`tools/fake-dongle.cjs` is a fake dongle: it speaks enough Modbus TCP to
answer the add-on's reads, with the register values the real dongle gave on
13-12, and it serves the `0x1600` meter table the way the real one does.

```bash
node tools/fake-dongle.cjs 5020 &
POTISEDGE_HOST=127.0.0.1 POTISEDGE_PORT=5020 \
  MQTT_URL=mqtt://192.168.20.19:1883 node build/src/index.js
```

With `--reset-after 30` it resets its own daily counters after 30 seconds,
which is what it does at midnight - the add-on should notice and start a new
day, and say so in the log.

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
