# Changelog

## 0.9.4

- **The rest of the Work mode settings, decoded from the CloudInverter portal.**
  The portal's own Remote Setting form (its frontend JavaScript and
  `getDeviceShadow_v2` response) gives the field-to-register map; all of it
  matches the live registers on 29-12. New entities and settings:

  | Entity | Register | Meaning |
  |---|---|---|
  | `select.potisedge_setting_hybrid_work_mode` | `0x2100` | Work mode: 0 Self-consumption, 1 Feed-in priority, 3 Back-up (this firmware's `0x1A18` = 1049; on older firmware 2 was Time-based control) |
  | `switch.potisedge_setting_time_based_control` | `0x214C` | Time-based Control switch (the previously unfound switch) |
  | `select.potisedge_setting_capacity_mode` | `0x2124` | Capacity Mode: 0 SOC(%), 1 Voltage(V) |
  | `number.potisedge_setting_charge_by_grid_end_soc` | `0x2117` | Charge by grid to (%) |
  | `number.potisedge_setting_charge_by_grid_end_voltage` | `0x2148` | Charge-by-grid end battery voltage, register in 0.1 V, shown/written in V |
  | `select.potisedge_setting_charge_2_frequency` / `_3_` | `0x2106` / `0x210B` | Frequency (Once/Everyday) of time pairs 2 and 3 |
  | `number.potisedge_setting_<charge|discharge>_<n>_end_voltage` | `0x216B`, `0x216F`, ... | Each slot's end battery voltage, register in 0.1 V, shown/written in V |

  `select` settings can now map their labels to register values that are not
  the option index (`optionValues`), and number settings can carry a scale
  (`scale`, e.g. 0.1 V). The write guard covers `0x2100`–`0x2117`, `0x2124`,
  `0x2148` and `0x214C`, and refuses work-mode value 2 on this firmware.

- **New sensors:** `sensor.potisedge_running_hours` is `0x1024`, the portal's
  H-Total (inverter running hours; matched 348 on 23-12 and 491/492 on 29-12).
  `sensor.potisedge_grid_meter_current` is `0x131D`/`0x131E`, the meter's
  measured grid L1 current (S32, 0.01 A). The vendor app's Grid current is
  cloud-derived from power/voltage, so it may differ from this register.

## 0.9.3

- **The app / user-manual fault code letters on the error-word sensors.** The
  app's Log page and the inverter user manual (§8.2 Inverter Troubleshooting)
  use codes like `A1-Grid under voltage`, `A2-Grid absent`, `D3-Low battery`,
  `D7-Backup output voltage abnormal` and `D8-Communication error
  (Inverter-BMS)`. Those are exactly the bits of the four error words
  (`0x101E`, `0x101F`, `0x1020`, `0x2013`), so each bit in the descriptions
  now carries its manual code, e.g. bit 6 of `0x1020` = meter lost (`CJ`),
  bit 2 of `0x2013` = battery under voltage (`D3`). The A..D/P letters are
  the manual's groups (A grid, B PV, C inverter/comms, D battery/backup,
  P parallel); the bits themselves are scattered across the four words.

## 0.9.2

- **The inverter's own AC measurement and its diagnostics, from the
  Senergy/APD Modbus protocol V1.2.** The 29-12 incident (meter-fed grid
  voltage collapsed to 0 while the battery started charging) showed the
  extractor had no way to tell "the grid is at 0 V" from "the meter's data is
  wrong". The protocol document identifies the inverter's own L1
  measurements and the error words; they are now published:

  | Entity | Register | Meaning |
  |---|---|---|
  | `sensor.potisedge_inverter_voltage` | `0x1001` | the inverter's own L1 AC voltage (V) |
  | `sensor.potisedge_inverter_current` | `0x1002` | the inverter's own L1 AC current (A) |
  | `sensor.potisedge_inverter_power` | `0x1003` (S32, 0.1 W) | the inverter's own L1 AC power (W, negative while importing) |
  | `sensor.potisedge_inverter_mode` | `0x101D` | 0 initial, 1 standby, 3 on-grid, 4 off-grid, 5 fault, 9 shutdown |
  | `sensor.potisedge_error_code_1` | `0x101E` | error word 1 (bit field) |
  | `sensor.potisedge_error_code_2` | `0x101F` | error word 2: bit 1 grid under voltage, bit 2 grid absent, bit 13 grid abnormal |
  | `sensor.potisedge_error_code_3` | `0x1020` | error word 3: bit 5 data logger lost, **bit 6 meter lost**, bit 7 inverter lost |
  | `sensor.potisedge_battery_error` | `0x2013` | battery/backup error word 4: bit 2 battery under voltage, bit 7 backup output voltage abnormal, bit 8 inverter-BMS communication error |

  Decoding a signed 32-bit value is new (`s32be`, `toSigned32` in
  `modbus.ts`): the power pair reads e.g. `0xFFFF/E333` = −7373 = −737.3 W.
- **The time-based control slot registers decoded.** The protocol lists each
  of the six slots as four consecutive registers — 32-bit power (high word,
  low word), end SOC, end battery voltage (0.1 V) — at `0x2168`–`0x217F`,
  with `0x2180` an unlabelled register after them. The "register 3" of the
  old notes is the slot's end battery voltage (600 = 60.0 V for charge, 400 =
  40.0 V for discharge) and "register 4" was really the next slot's power
  high word. The web page now shows these as *Power*, *End SOC*, *End
  voltage* and *Power high word*; the write guard covers `0x2168`–`0x2180`
  and the slot block is read from `0x2168`.

## 0.9.1

- **Charge time 1's Frequency is now a setting.** The app's Work mode page was
  changed from **Once** to **Everyday** for Charge time 1 and register
  `0x2101` went from `0` to `1` (and nothing else in the settings blocks
  changed). It is published as `select.potisedge_setting_charge_1_frequency`
  with the options `Once` and `Everyday`, and is writable by name or by its
  register. `0` = Once (the window clears its times after firing), `1` =
  Everyday (the times stay and it repeats daily).

## 0.9.0

- **A battery energy tracker device.** It follows the battery's cumulative
  charge and discharge counters since the last full charge and works out an
  estimated state of charge from the configured full capacity (28.8 kWh by
  default), so the estimate can be compared with the SoC the inverter reports
  over Modbus. The new Home Assistant device publishes:

  | Entity | Meaning |
  |---|---|
  | `sensor.potisedge_battery_tracker_charged_since_full` | energy put in since the last full charge, kWh |
  | `sensor.potisedge_battery_tracker_discharged_since_full` | energy taken out since the last full charge, kWh |
  | `sensor.potisedge_battery_tracker_remaining` | estimated energy left, kWh |
  | `sensor.potisedge_battery_tracker_soc_estimate` | estimated state of charge, % |
  | `sensor.potisedge_battery_tracker_soc_modbus` | SoC the inverter reports, % |
  | `sensor.potisedge_battery_tracker_soc_difference` | estimate minus Modbus SoC, % |
  | `sensor.potisedge_battery_tracker_last_full_charge` | when a full charge was last seen |

  The tracker starts by anchoring its estimate on the reported SoC, resets its
  counters at a full charge (reported 100 %, or the energy estimate reaching
  full and charging stopping), handles the 16-bit counters wrapping at
  655.36 kWh, and keeps its state across restarts. The capacity is configurable
  with the new `battery_capacity_kwh` option.

## 0.8.4

- **Fix the write-multiple (function code 16) request header.** The quantity of
  registers was missing its high byte, so `writeMany` was malformed.  It is now
  encoded as FC16 expects (quantity is two bytes, followed by a one-byte byte
  count), and a test checks the request fields.  This is what the `charge_now`
  and `discharge_now` switches and the auto-close use to write a slot's start
  and end times.

- **Auto-close runs through the command queue and re-reads the window.** It
  cannot race a newer switch command, and a window that reaches its end time
  while it is still tracked is cleared from the inverter registers as well as
  from the tracked state.

## 0.8.3

- **A forced "now" window closes itself at the slot's end SOC.** The inverter
  stops the battery when a charge or discharge window reaches its end SOC, but
  it leaves the window times in place.  With a discharge window still open the
  battery also stops supplying the house, so the house imported from the grid
  until the window was cleared.  The add-on now remembers the windows it
  opened, closes them when the battery reaches the slot's end SOC (also across
  a restart), and publishes the switch off in the same poll.  A schedule set in
  the app is not touched.

- **Control writes are serialized and verified.** Polls and commands now share
  one Modbus operation queue, so a command cannot open a second connection
  while a poll is using the dongle.  Command processing is queued in arrival
  order, each write is read back and retried if it did not take, the two times
  of a "now" window are written together with function code 16, TCP connects
  have a timeout, and empty or malformed times are refused before they reach
  the inverter.

## 0.8.2

- **A combined house-load sensor**: `sensor.potisedge_load_combined_total_energy`
  and `sensor.potisedge_load_combined_daily_energy` - the normal load plus the
  backup circuit.  The backup circuit is the larger part of the house (about
  16 kWh a day against 1-2 kWh on the normal load), so the energy dashboard's
  "Home" wants the two added together.

- **Why the energy dashboard showed a 15 kWh spike at midnight**: the daily
  sensors are `state_class: total`, so Home Assistant counts their reset to
  zero as a negative change.  The `*_total_energy` sensors are
  `total_increasing` and are the ones for the energy dashboard; the daily
  ones are for the dashboard's own day bars only.

## 0.8.1

- **The "Charge by Grid" switch is in Home Assistant**: `switch.potisedge_setting_charge_by_grid`
  (register `0x2115`, 0 or 1). With it off a charge window does nothing; with
  it on the charge window charged from the grid at 6 kW. It was found by
  turning the switch on in the app and pressing SET - the register went 0 to 1
  - and it is now writable by name like the other settings.

- **The web page no longer wipes what you are typing.** It used to rebuild
  every row every 5 seconds, so a time box lost its contents as you typed.
  Now the rows are built once and only the values are updated, and a box you
  have edited or are focused on is left alone until you press Write (or
  Enter). The page has been restyled as well: cards, a sticky table header, a
  toggle for the switch settings, and a grid for the whole settings block.

## 0.8.0

- **A switch to charge or discharge now.** `switch.potisedge_discharge_now`
  and `switch.potisedge_charge_now` turn a window on at the current minute -
  the inverter starts on the minute, so it acts within seconds - and off
  again by clearing the times, which stops it within a few seconds. The
  window runs to 23:59, so it stays on until the switch is turned off or the
  end of the day. The state of the switch follows whether the slot's window
  is open now.

- The hourly roll-over check now has the minutes as well as the hour, and the
  window logic lives with the rest of the time-based control, where it is
  tested.

## 0.7.2

- **The battery's power is right when it is just over 3276.7 W.** The power
  register is 16 bits and can only carry +/-3276.7 W; above that the value
  wraps round and the sign flips. Yesterday's fix only caught the readings
  that were *far* from what the voltage and the current said - a charge of
  3.3 kW wrapped to +3153.6 W, close enough to the truth for the tolerance to
  let it through with the wrong sign, and the sensor read a discharge. The
  wrap always flips the sign, so above the limit the size is taken from the
  voltage and the current and the register's sign is flipped.

## 0.7.1

- **The two sensors that were the dongle's own copy of the first slot's times
  are taken off Home Assistant**, now that the real times - the inverter's own
  registers - are published as text entities.

## 0.7.0

- **The times of the time-based control are in Home Assistant, and they can be
  changed from it.** The app's Work mode page has six windows - a charge slot
  and a discharge slot, three of each - and each has a start and an end, so
  twelve times. They are kept by the inverter in its own registers at
  `0x2102`-`0x210F`, with the hour in the high byte and the minute in the low
  one, so 10:15 is 2575. All twelve are published as text entities now, and
  they can be set from Home Assistant or from an automation - which is what
  the wholesale market needs.

  A window with the app's Frequency set to *Once* fires and then the times
  are gone again: that is the inverter's own behaviour, and it is how the
  times were found - the ones that had fired read zero, and the ones that had
  not still held their values.

- **A window that has fired no longer shows on the web page as a time of
  zero**, because the times are read as they are packed.

## 0.6.3

- **The battery's power is right during a discharge to the grid.** The power
  register is 16 bits and signed, so it can only carry +/-3276.7 W. When the
  inverter pushes more than that to the grid - which is what a discharge to
  the grid is for - its own value overflows and comes out with the wrong size
  and the wrong sign: 53070, which reads as -1246.6 W. The add-on used to
  throw that reading away, which left the sensor stuck on its last value for
  the whole export. It is worked out from the pack voltage and the current
  now, with the direction taken from the last reading that was not zero.

- **A setting that may not be written is refused by name as well as by
  address.** The grid protection parameters were already refused both ways,
  but a setting known by name was only checked against its own limits. Being
  known by name is not a licence to write it.

- **A time is checked against the range a time can have**, so a value that is
  not a time is refused before it reaches the inverter.

## 0.6.2

- **The web page shows the time-based control slots in full.** Each slot is four
  registers - the power, the SOC to stop at, and two more whose meaning is not
  known yet - and the page now lists all four of them for each of the six
  slots, so a setting changed in the app can be watched as it moves.

## 0.6.1

- **The web page's settings are corrected, so that Home Assistant accepts the
  add-on.** The way the add-on's web page was declared was wrong - the page's
  address has to be given as an address, not as a yes or no - and Home
  Assistant quietly left the add-on out of its add-on store, so no update was
  ever offered and the page never appeared. The page is on port 8099 on the
  host, and the port can be changed under the add-on's Network settings.

## 0.6.0

- **The add-on has a web page of its own**, on port 8099. It shows the
  inverter's settings - the ones whose meaning is known by name, and the whole
  of the dongle's settings block by register - and lets them be changed. Any
  register in the settings blocks can be written by its number, which is how a
  setting whose address is not known yet can still be found and changed.

  The page has no password of its own, so keep it on the network you trust.

- **The settings can be changed from Home Assistant.** The ones that can be
  changed are published as entities Home Assistant can write to: a number for
  the powers and the SOC limits, and a text box for the times, which are shown
  as `HH:MM`. So an automation can switch the inverter between charging from
  the grid and feeding it, which is what the wholesale market wants.

  The grid protection parameters - the ones on the app's Grid Parameters page -
  are read only, and both the command channel and the web page refuse them.

## 0.5.2

- **Every daily counter now starts the day at zero.** The battery's daily
  charge and discharge energy, the backup circuit's daily energy and the
  AC-coupled meter's daily energy were still being read straight out of the
  dongle, and the dongle's counters are the broken ones: they reset an hour
  before midnight and start the day at whatever was left over. They are
  worked out from the totals now, the same way the grid's and the house's
  were, so a day starts at nothing.

- The AC-coupled meter's counters are in whole kWh, so they move in steps of
  one - the check that keeps a stale reading out was set for hundredths and
  would have thrown the real readings away.

## 0.5.1

- **The grid protection parameters are published.** The app's Grid Parameters
  page was matched against the dongle's register map, and the ones that are
  there are now sensors:

  | The app's Grid Parameters | Entity | Register |
  |---|---|---|
  | Frequency High Loss Level L1 | `sensor.potisedge_grid_freq_high_loss` | `0x5022` |
  | Frequency Low loss Level L1 | `sensor.potisedge_grid_freq_low_loss` | `0x2110` |
  | Voltage Low Loss Level L1 | `sensor.potisedge_grid_voltage_low_loss_l1` | `0x5063` |
  | Voltage Low Loss Level L2 | `sensor.potisedge_grid_voltage_low_loss_l2` | `0x1A33` |
  | First Connect Power Gradient | `sensor.potisedge_grid_first_connect_power_gradient` | `0x5019` |
  | Reconnect Power Gradient | `sensor.potisedge_grid_reconnect_power_gradient` | `0x5029` |
  | Grid First Connection Voltage High Limit | `sensor.potisedge_grid_first_connect_voltage_high` | `0x5072` |
  | Grid First Connection Frequency High Limit | `sensor.potisedge_grid_first_connect_frequency_high` | `0x5070` |
  | Grid Reconnection Voltage High Limit | `sensor.potisedge_grid_reconnect_voltage_high` | `0x5027` |
  | Grid Reconnection Voltage Low Limit | `sensor.potisedge_grid_reconnect_voltage_low` | `0x5028` |
  | Grid Reconnection Frequency High Limit | `sensor.potisedge_grid_reconnect_frequency_high` | `0x5014` |
  | Frequency High Loss Time Level L1 | `sensor.potisedge_grid_freq_high_loss_time` | `0x501D` |
  | a connect or reconnect delay time | `sensor.potisedge_grid_delay_time` | `0x505B` |

  The rest of the page - the voltage high loss levels, the loss times and the
  reconnection frequency low limit - is not in the dongle's map at all; the app
  keeps those in the cloud.

  **They are read only.** The command channel refuses to write them, whatever
  else is allowed.

- The whole of the dongle's settings block is read every tenth poll instead of
  every poll: the dongle reads it from the inverter over RS485, which takes a
  second, and it hardly ever changes.

## 0.5.0

- **The inverter can be controlled.** The dongle passes Modbus writes on to
  the inverter, so the settings on the app's Work mode page can be read and
  written from here. Function code 6 (write one register) and function code 16
  (write several) are both accepted, and the value is read back to check it
  took.

  The time-based control was pinned down by matching the registers against the
  app's own page: the charge and discharge slots, three of each, are at
  `0x2169`-`0x2180`, and the charge and discharge powers and their SOC limits
  are the first two registers of each slot.

- **The settings are published.** `sensor.potisedge_settings` carries the whole
  of the dongle's settings block in its attributes, so a setting changed in the
  app can be matched to its register by looking at which one changed. The
  settings that are known are published as sensors of their own, with names
  like `sensor.potisedge_setting_charge_1_power`.

- **Commands are taken over MQTT.** Publish a value to
  `<prefix>/potisedge/set/<setting>` - by name, like `charge_1_power`, or by
  address, like `0x2169` - and the setting is written. What happened is
  published on `<prefix>/potisedge/set/result`:

  ```json
  {"ok":true,"setting":"charge_1_power","address":8553,"value":6000,"readBack":6000}
  ```

  Only the registers that hold settings may be written, and a value outside
  what a setting will take is refused.

## 0.4.1

- **The day rolls over at midnight now, not when the dongle's counter does.**
  The dongle's daily counters reset an hour or so before midnight, and they are
  the thing that is broken anyway - following them made the daily counters
  start the day at about a kilowatt-hour instead of nothing, and they kept
  resetting the day over and over as the broken counter wobbled.

  The day now rolls over when the local date changes, which is what the vendor
  app does. The log says so when it happens.

- **The daily counters follow the freshest total.** The dongle sometimes serves
  a stale copy of the meter's table, and a stale total is always lower than the
  real one - the meter's totals only go up. The biggest total seen is therefore
  the freshest one, and that is the one the daily counters are worked out
  from. Before, a stale copy made the daily counters jump about between zero
  and a fifth of a kilowatt-hour.

- **The battery's power has to agree with the battery's voltage and current.**
  The power is the pack voltage times the pack current, and on 14-12 the dongle
  served a power reading that the other two did not agree with: the sensor
  swung between +1919 W and -2818 W while the battery was doing nothing at all.
  A reading that does not agree is now kept out.

  `sensor.potisedge_battery_current` is published as well - it is what the
  check is made against, and it is interesting on its own.

## 0.4.0

- **The backup circuit is published.** The inverter has a backup (EPS) output
  and the app has a page of its own for it. Its six numbers are now sensors:

  | App page | Entity | Register |
  |---|---|---|
  | L1 | `sensor.potisedge_backup_voltage` | `0x1350` |
  | L1 | `sensor.potisedge_backup_current` | `0x1352` |
  | L1 | `sensor.potisedge_backup_power` | `0x1354` |
  | Frequency | `sensor.potisedge_backup_frequency` | `0x1355` |
  | Daily load Energy | `sensor.potisedge_backup_daily_energy` | `0x1361` |
  | Total load Energy | `sensor.potisedge_backup_total_energy` | `0x1363` |

  They were matched against the app on 14-12: the app showed 232.80 V /
  9.16 A / 2.23 kW while the registers read 233.6 V / 9.06 A / 2193 W, and the
  app's "9.00 kWh" for both the daily and the total load energy was a
  register reading 9.82 kWh - the app rounds down, and the two are the same
  because the backup circuit had not been used before that day.

- **The grid voltage comes from the right register now.** The backup circuit
  runs at the inverter's own output voltage, a little higher than the grid's,
  so `sensor.potisedge_grid_voltage` now reads `0x131A` (what the app's Grid
  page shows) instead of `0x1350` (the backup circuit's voltage).

- **A value that is kept out is not kept out for ever.** The checks exist to
  stop a stale reading getting through, but a stale reading that got in once
  was then held for good: the battery's state of charge was latched at 38 %
  because the dongle served a stale copy of the battery table, and every
  correct reading after that - 96 % - was rejected as too big a jump. The
  grid's energy counters were latched at 0 the same way.

  A value that is rejected again and again is now taken as it is after eight
  polls, because by then it is more likely to be the truth than the value
  being held on to.

## 0.3.4

- **The time zone is worked out by itself.** The add-on runs in a container,
  which is on UTC, while the house is on AEDT - and the daily counters roll
  over at the house's midnight. Home Assistant is now asked what time zone it
  is configured for, through the supervisor's API, so the roll-over happens at
  the right time without anyone having to fill a field in. The `timezone`
  option is still there, and still wins when it is set.

- The add-on now asks for the `homeassistant_api` permission, which is what
  lets it make that one read-only call.

## 0.3.3

- The log now says what the day's counters are on every poll, and says so
  when the day rolls over:

  ```
  today: load_energy=15.96 grid_feeder_energy=0.36 grid_import_energy=0.00 kWh
  the day has rolled over: grid_daily_import_energy is now 0.00 kWh
  ```

- The state file is only written when something in it has changed, instead of
  every poll.

- `tools/fake-dongle.cjs` is a fake dongle, for trying the add-on out
  without the inverter. It answers with the register values the real dongle
  gave on 13-12, and with `--reset-after 30` it resets its own daily counters
  after half a minute, which is what it does at midnight.

## 0.3.2

- **The day roll-over is noticed properly.** 0.3.1 looked for a daily counter
  that jumped *and* landed on its total, which a healthy counter never does -
  at midnight it starts again from nothing, not from the total.  So the
  roll-over was never noticed and the daily counters would have carried on
  from one day into the next.

  The roll-over is now noticed when the dongle's own counter drops to less than
  a quarter of what it was, which is what it does at midnight, and - if that
  was missed, because the add-on was off or the counter has gone bad - when the
  local date changes.

- **A new `timezone` option.** The add-on runs in a container, which has no
  idea what time it is at the house. The daily counters roll over at midnight
  *there*, so set this to the time zone the house is in, e.g.
  `Australia/Melbourne`.

- **A stale reading is never taken for a new day.** The dongle serves its
  meter table from a cache now and then, and a stale copy has a total that has
  gone backwards. That used to look like a counter that had been reset, which
  would throw the day away. The last good total of each quantity is now kept
  - across restarts as well - and a reading that goes backwards is ignored.

- The daily counters are now worked out in their own module, with tests of
  their own.

## 0.3.1

- **The daily counters survive a restart.** The snapshot of each total is now
  kept on disk (in the add-on's `/data` directory), so restarting or updating
  the add-on no longer resets every daily counter to zero until the next
  midnight. The last good value of each field is kept there too, so the checks
  that keep out stale readings keep working across a restart.

- **The day roll-over is noticed without a clock.** A daily counter that jumps
  and lands on its total has just been reset - that is the moment to take the
  snapshot. It works whichever way the jump goes: a healthy daily counter jumps
  up to the total at midnight, and one that has gone bad jumps back down to it.
  The add-on's container timezone no longer matters.

## 0.3.0

- **The daily counters are worked out here, not read from the dongle.** The
  dongle derives them from the meter's total minus a snapshot it took at
  midnight, and that snapshot does not always survive the night: on 13-12 its
  daily import read 8.63 kWh for a day in which 0.9 kWh was imported, and its
  daily house load read 15.9 kWh for a day whose load was around 300 W.

  The meter's **totals** are solid - they match the vendor app exactly - so the
  extractor now takes its own snapshot of each total when the day rolls over
  and works the daily out from it, which is what the app does with the cloud's
  own record. The daily counters are then consistent with the totals by
  construction.

## 0.2.11

- **A daily counter may not be more than the total it belongs to.** The dongle
  works the daily counters out by subtracting a snapshot it took at midnight, so
  a stale reading of the meter's total makes the daily figure jump - on
  13-12 the daily import read 8.51 kWh while its total read 5.09 kWh. That is
  now kept out, and the entity reports "unavailable" until the meter gives a
  reading that makes sense again.

## 0.2.10

- **A negative amount of energy is kept out.** The daily counters are worked out
  by the dongle by subtracting a snapshot it took at midnight, so a stale reading
  of the meter's total can make the daily figure go negative. That is now
  discarded like any other reading that cannot be real.

## 0.2.9

- **Cleaned up the graphs.** The dongle's meter table comes and goes, and when
  it answers from a stale copy it hands out values from hours ago. In Home
  Assistant that showed up as the grid energy counters saw-toothing up and
  down between 1 and 13 kWh, and the battery's state of charge dropping to 0 %
  and jumping back.

  Readings are now checked against the previous one before they are published:

  * a counter cannot move by more than the inverter can deliver between two
    polls, so a jump of 12 kWh is kept out,
  * a running total never goes down,
  * a daily counter only goes down when it resets, and that happens at
    midnight,
  * and the state of charge cannot fall 90 % to 0 % between two polls.

  A reading that cannot be real is discarded and the last good value is kept,
  so the graphs are clean instead of spiky.

## 0.2.8

- **Put the grid import energy counters back.** v0.2.7 swapped them, and that
  swap was wrong - it was my own mistake being "fixed".

  The vendor app's Grid page settles it. On 13-12 at 05:10 it showed:

  ```
  Daily feeder Energy        0 kWh     Total feeder Energy     55 kWh
  Daily grid consumption     0 kWh     Total grid consumption  4 kWh
  ```

  and the registers at that moment were:

  ```
  0x1335 =  0.19 kWh   0x1309 = 55.19 kWh
  0x1369 =  0.91 kWh   0x1307 =  4.30 kWh
  ```

  so `0x1335` is the daily export, `0x1309` the total export, `0x1369` the
  daily import and `0x1307` the total import - which is what the add-on
  published before v0.2.7.

  What sent me wrong was a rule that looked safe but is not: a daily counter
  can never be larger than the total it belongs to. That is true of the
  counters, but the meter's **totals are reset when the meter is
  re-registered**, and on 11-12 the total import read 2.95 kWh while that
  day's import read 12.90 kWh.

## 0.2.7

- **A frozen dongle is now spotted.** The dongle caches the inverter's values
  and serves them; when the link between it and the inverter goes quiet it
  keeps handing out the same frozen numbers - the reads succeed, but the data
  is hours old. That is what happened on 11-12: the extractor published the
  same values for four hours while the log showed perfectly normal, successful
  polls.

  The inverter's free-running counter (`0x1064`, about a hundred ticks a
  second) is the liveness probe: it cannot repeat between two polls unless the
  dongle has stopped refreshing its cache. When it does, everything is
  published as **unavailable** instead of looking live.

## 0.2.5

- **The AC couple reading no longer goes negative.** The meter's power register
  holds the magnitude in tenths of a watt, so it runs out of room at 6553.5 W -
  and reading it as a signed 16 bit number turns every reading above
  3276.7 W into a negative one. That is what happened: a real production of
  5084 W was published as **-1469.6 W**.

  The meter's registers are magnitudes and are now read as unsigned. The house
  load had the same problem (a real 3511 W was published as -3042.6 W).

- **Stale readings are now marked unavailable.** If three polls in a row fail,
  every entity is published as unavailable instead of keeping the last value on
  screen - a stale number is worse than no number.

## 0.2.4

- **The grid power is now measured instead of worked out.** The grid connection's
  power is read directly from the grid meter in the `0x2F00` table (`0x2F09`, in
  watts, negative while the site is exporting).

  The old version worked it out from a balance -
  `ac_coupler_power + battery_power - house_load` - and that was wrong: the
  AC-couple meter's own power register (`0x1504`) does not always hold the
  production. Over one afternoon it read -1500 to -3200 W while the production
  was really about 5000 W, which put the grid power thousands of watts out.

  The direct reading was checked against a second inverter on the same grid:
  over an hour the two meters agreed to within 36 W on average (correlation
  0.87 over the samples, which include the meter noise of both).

## 0.2.3

- **The house load actually reads now.** The meter table can only be read from
  its base address: a request for `0x162F` on its own is answered with "illegal
  data address", so the register was never read and the house load, the grid
  power and the grid import power never appeared. Tables are now read through
  their base address.
- **The house load comes from a stable register.** The same number is available
  at `0x130B`, in the 0x1300 block, which never disappears - read back to back
  the two copies agree to within 0.1 W. That is now the primary source, with
  the meter table's copy as a fallback.
- **The grid connection now has all four energy counters.** The vendor app's
  Grid page shows "Daily feeder Energy", "Total feeder Energy", "Daily grid
  consumption" and "Total grid consumption"; they are `0x1335`, `0x1309`,
  `0x1369` and `0x1307` respectively.
- The counters that reset at midnight are now published with state class
  `total` instead of `total_increasing`, so Home Assistant does not see a huge
  negative jump when they reset.
- **Stale entities clean themselves up.** `potisedge_ac_couple_voltage` (a typo
  in an early version), `potisedge_grid_current` (which never worked) and
  `potisedge_daily_energy` (a duplicate of the load energy) are taken off the
  MQTT broker on start-up, so Home Assistant no longer shows them.  The
  entities still have to be removed from Home Assistant's entity registry once
  - after that they do not come back.

## 0.2.2

- **Fix the energy balance.** The grid power was derived as
  `ac_coupler_power - house_load`, which left out the battery entirely and was
  therefore wrong whenever the battery was moving power. The balance at the AC bus
  is
  `house_load = ac_coupler_power + battery_power - grid_power`,
  so the grid power is now
  `ac_coupler_power + battery_power - house_load`.
  Verified against the vendor app: over a stretch when its Grid page read 0.00 W the
  old formula read -78 to -171 W while the new one reads 0-9 W.

## 0.2.1

Bug fixes from a full code review:

- **Reassemble Modbus frames properly.** A TCP 'data' event is not guaranteed to
  contain a whole Modbus frame - it can be split across several, or several frames
  can arrive together. The reader now uses the length in the MBAP header and waits
  for the rest of the frame. Previously a split frame would read a garbage length
  and leave the request hanging until it timed out.
- **Close the socket if the connection attempt fails**, instead of leaving it to
  the runtime to clean up.
- Report a connection that closes before a reply arrives as a timeout rather than
  leaving the request pending.

## 0.2.0

Performance and robustness, after a review of the polling behaviour:

- A rejected range is now **bisected** instead of being probed one address at a
  time. A table that disappears used to cost one request per register; it now
  costs two, with a budget so a whole missing table cannot eat the poll.
- A **deadline** on the whole poll (8 s). If the inverter stops answering, the
  dongle's live RS485 fetch can block for seconds - the poll now gives up rather
  than sitting on the dongle.
- **Exponential backoff** when reads fail, so a dongle that is refusing
  connections is not hammered.
- A **minimum poll interval of 5 s**, whatever the option says. Verified with 20
  consecutive polls at 5 s: no refusals, no wedges, ~1.7 s per poll.
- An entity is only marked unavailable after **two** missed polls, so a table
  that briefly disappears does not make the entity flap.

## 0.1.5

- Rename the AC-couple entities so they say what they are: `ac_coupler_power`,
  `ac_coupler_current`, `ac_coupler_voltage`, `ac_coupler_frequency`, plus
  `ac_coupler_daily_energy` and `ac_coupler_total_energy`.
- `house_load` is now the meter's own load register (`0x162F`), which is the same
  number the vendor app shows as "Load L1", instead of a derived grid + battery.
- New `grid_power` (export positive) and `grid_import_power` (import positive,
  the vendor app's convention), so `house_load = ac_coupler_power - grid_power`
  holds exactly.
- New `load_daily_energy`, `load_total_energy` and `grid_daily_feeder_energy`.
- A register that cannot be read is now published as *unavailable* instead of
  leaving a stale retained value on screen.
- Fix a listener leak in the Modbus client that produced a MaxListeners warning.

## 0.1.4

- Fix: the AC-couple meter current was read as unsigned with a plausible range
  of 0..100, so it was rejected (and never published) whenever the site was
  exporting and the current went negative. It is now read as a signed value.

## 0.1.3

- The MQTT broker credentials can now be given either embedded in the broker URL
  (`mqtt://username:password@host:1883`) or in their own `mqtt_user` /
  `mqtt_pass` fields. Both forms are accepted and both are verified working.
- An option left blank in the Home Assistant form now falls back to its default
  instead of being treated as an empty value.

## 0.1.2

- Fix the add-on repository name and maintainer, which were still pointing at
  the winet-extractor author's repository.
- Redact any MQTT credentials from the broker URL before it is written to the
  log.
- Credit Nick Stallman's winet-extractor add-on and SG-Docs in the README - the
  add-on structure and the whole local-Modbus-instead-of-cloud approach follow
  his work.

## 0.1.1

- Fix: the Modbus unit id was read from the `potisedge_port` option, so it came
  out as 502 and every read failed with "The value of \"value\" is out of range.
  It must be >= 0 and <= 255. Received 502". The unit id now comes from its own
  `potisedge_unit` option (default 1) and there is a regression test for it.

## 0.1.0

- Initial release.
- Reads the iPotisEdge IPS-6K-L120-S communication dongle over local Modbus TCP.
- Publishes grid, battery and inverter values to Home Assistant over MQTT with
  automatic discovery.
