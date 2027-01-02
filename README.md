# Adlar Castra Heat Pump Gateway

This app connects the Adlar Castra or Aurora I/II heat pump to Homey Pro using
a wired Modbus RS485 gateway on your local network. No cloud connection is
needed for daily operation.

## Requirements

- Homey Pro with firmware `12.3.0` or newer
- Adlar Castra / Aurora I/II heat pump with Modbus/RS485 connection
- Modbus TCP gateway such as an Elfin EW11A

## What Works Today

### Readout

- Heating, cooling, DHW and floor heating setpoints
- Outlet, inlet, ambient, coil, suction, exhaust, DHW, economizer, saturation, buffer and zone temperatures
- Power, energy, voltage, current, compressor frequency, fan speed, EEV step, pump PWM and water flow
- Running state, defrost, antifreeze, sterilization and decoded fault information
- Local dashboards at `http://<homey-ip>:8090/` by default, including an expert register dashboard that shows Modbus addresses plus P/L parameter IDs such as `P88` and `L28`

### Control From Homey

- Main on/off
- Operating mode and work mode
- Heating setpoint
- Cooling setpoint
- DHW setpoint
- Heating curve preset and hot water curve preset
- Desired indoor temperature for adaptive control
- Direct Modbus register read/write flow cards and a DIY heating curve flow card

### Calculated Values

- COP based on Modbus power, water temperature delta and water flow
- Compressor starts and running hours, counted by the app itself
- External power, flow, ambient, indoor temperature, energy prices, solar power, solar radiation and wind data can be supplied via flow cards
- Threshold, alert and fault flow cards are available for monitored Modbus values

## Current Limitations

- A Modbus TCP gateway is required; this app does not use Tuya cloud or Tuya local credentials.
- The floor heating setpoint is read, displayed and writable from the device capability; there is no dedicated flow action for it yet.
- Advanced Modbus write tools are available through flow cards and the expert dashboard; use them with care.
- COP can be missing or less accurate when usable power or flow data is unavailable.
- The code warns when the detected refrigerant is not `R32`, so other register maps are not the target of this version.

## Installation

1. Connect the heat pump RS485/Modbus bus to an Elfin EW11A or equivalent Modbus TCP gateway.
2. Make sure the gateway is reachable from Homey on the local network.
3. Add the `Adlar Castra Heat Pump` device in Homey.
4. Enter the gateway IP address, TCP port and Modbus Unit ID.
5. Optionally adjust polling intervals and other device settings after pairing.

For the full setup procedure for connecting the heat pump via a Modbus TCP gateway, see [docs/setup](docs/setup/README.md).

## Homey Flows

The [Aurora I/II Modbus Flow card catalog](https://github.com/hhi/org.hhi.adlar-heatpump/blob/main/docs/setup/guide/flow-catalog/aurora-i-ii.nl.md)
(Dutch) lists triggers, conditions and actions with their options and capability IDs.

## Local Dashboards

In Homey, open the heat pump's device settings and go to **Local Dashboards**.
**Live monitoring address** shows the full URL, including the port. Copy it
into a browser on the same local network as Homey. To change the port, edit
**Dashboard port** and save the settings. Then copy the updated address.

The default port is `8090`. Use the paths below with the address shown in Homey.

- `/` shows current heat pump readings.
- `/interactive` shows live readings for COP, temperatures, compressor and flow, and lets you set target temperatures.
- `/live` groups device capabilities by category and includes a Diagnostics section.
- `/expert` shows Modbus addresses and P/L parameter IDs with read and write tools.
- `/changelog` shows the change count, average interval and recommended poll group for each observed register.
- `/grafieken` shows charts of the last 31 days, with the current and changed settings, totals per day and saving as CSV.
- `/heating-curve` opens the DIY heating curve editor.
- `/processchema` shows a live process diagram.

Viewing works without a code. To change a value, enter the access code once per
browser. You find it in the heat pump's device settings, under
**Live monitoring access code**. **Create a new access code** ends access for all
browsers that use the old code.

Use the expert dashboard with care. Writing to Modbus registers can change heat pump behaviour.

## Device Settings

- IP address of the Modbus gateway
- TCP port
- Modbus Unit ID
- Dashboard port (default `8090`)
- Live monitoring address (full dashboard URL, filled in by the app)
- Live monitoring access code (needed to change values, filled in by the app)
- Record measured values (on by default): keeps the measured values and changed settings of the last 31 days on this Homey, for the charts; turning it off deletes them
- Superfast, fast, medium and slow polling intervals
- Log level

### Emitter system and buffer tank (v3.7.0+)

The building model accounts for the time between the heat the heat pump delivers and the heat that reaches the room. Under **Building Model Learning**, set **Emitter System** (radiators or floor heating) and **Buffer Tank** (litres) as the start value; if **Enable building model learning** is on, the model then learns the delay itself. The current value is shown as **ML Emitter Delay**. Enter the litres only if the warm water from the heat pump goes through the buffer tank first, and only then to the radiators or underfloor heating; otherwise leave it at 0. Example: radiators with such a 120-litre tank start at 150 minutes. With such a tank or floor heating, set both before changing the building profile: without them, the thermal mass and time constant appear too large.

Full explanation: [Configuration guide (EN)](https://github.com/hhi/org.hhi.adlar-heatpump/blob/main/docs/setup/advanced-settings/CONFIGURATION_GUIDE.en.md#emitter-system-and-buffer-tank-v370) · [Configuratiegids (NL)](https://github.com/hhi/org.hhi.adlar-heatpump/blob/main/docs/setup/advanced-settings/CONFIGURATION_GUIDE.nl.md#afgiftesysteem-en-buffervat-v370).

### Compressor counters: starting values (v3.18.0+)

The heat pump does not report how often the compressor started or how long it ran. The app therefore counts from the moment the sensors **Compressor starts (total)** and **Compressor running hours (total)** appeared. Under **Compressor counters: starting values**, enter what the heat pump had done before that; it is added to the totals. If you know today's total, enter that total minus what the app has counted itself. You can correct it at any time. Insights shows the added amount as a one-time jump. Time without a connection does not count as running time, so the app can end up slightly lower than the heat pump itself.

## Practical Notes

- Recommended defaults: port `502`, Unit ID `1`.
- Give the gateway a fixed DHCP lease or static IP address to avoid reconnect issues.
