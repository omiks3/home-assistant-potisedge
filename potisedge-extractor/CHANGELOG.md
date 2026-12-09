# Changelog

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
