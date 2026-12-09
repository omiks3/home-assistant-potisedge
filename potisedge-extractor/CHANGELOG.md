# Changelog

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
