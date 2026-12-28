# Garden Bar Solar Card

A Home Assistant dashboard card for a small off-grid solar system in a garden bar. An animated picture shows solar charging the battery, the battery feeding the inverter, and the inverter powering the bar and garden lights.

![The card at night with the lights on](images/night.png)

<details>
<summary>Day and phone views</summary>

![Daytime](images/day.png)

![Phone](images/phone.png)

</details>

The screenshots use made-up readings.

## Features

- Animated flow from panels to battery to inverter to bar, faster as the power goes up
- Headline in plain words, such as "Running on solar" or "Battery low at 14%"
- Solar today, stored energy and inverter load, with the estimated time left under the headline
- Sky follows the sun, and the weather if you pick a weather entity
- Garden lights button for a smart plug. The lights in the picture follow it, and it is disabled while the inverter is off
- Inverter on/off button with a second tap to confirm, shown only if the inverter device has a switch
- Warnings for a low or very cold battery, charger errors, BMS problems and devices that stop reporting
- Visual editor, phone layout, and no animation when off screen or when the device asks for reduced motion

## What it was made for

| Part | Device | Integration |
| --- | --- | --- |
| Solar | Victron SmartSolar MPPT | Victron BLE |
| Battery | 12 V LiFePO4 with Bluetooth BMS | BLE Battery Management System (`bms_ble`) |
| Inverter | Eco-Worthy 1100 W, read by an ESP32 over RS485 | ESPHome |

Other hardware can work if you set the sensors by hand (see [Setting entities by hand](#setting-entities-by-hand)).

## Install

### HACS

1. HACS → ⋮ → **Custom repositories**
2. Add `https://github.com/sargeantpepper/GardenBarSolarCard` with type **Dashboard**
3. Download **Garden Bar Solar Card**, then hard-refresh the browser

### Manual

1. Copy `garden-bar-solar-card.js` to `/config/www/`
2. Add a dashboard resource: `/local/garden-bar-solar-card.js?v=1.3.0`, type **JavaScript module**
3. Hard-refresh the browser. Change `?v=` each time you update the file

## Set up

Add **Garden Bar Solar Card** from the card picker. It looks for the three devices itself; if it misses one, pick it in the editor. Everything can be set in the editor except `entities`, which is YAML only.

```yaml
type: custom:garden-bar-solar-card
solar_device: <device id>
battery_device: <device id>
inverter_device: <device id>
lights_switch: switch.garden_lights_plug
weather: weather.home
```

The editor fills in the device IDs.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `solar_device` | | Solar charger device |
| `battery_device` | | Battery BMS device |
| `inverter_device` | | Device with the inverter sensors |
| `title` | `Garden bar` | Small title at the top |
| `sign` | `GARDEN BAR` | Text on the sign in the picture |
| `weather` | | Weather entity, for the sky |
| `lights_switch` | | Plug or switch for the garden lights, powered by the inverter |
| `lights_name` | `Garden lights` | Name on the lights button |
| `auto_entity` | | Helper or automation that switches the inverter. Adds an Automatic button and the restart marker |
| `loads` | `[]` | Extra sensors, switches or lights to list underneath |
| `low_soc` | `20` | Low battery level, % |
| `restore_soc` | `50` | Restart marker, % |
| `low_voltage` | `12` | Low battery voltage, used only without a charge level |
| `cold_temp` | `2` | Cold battery warning, °C |
| `solar_peak` | `0` | Panel size in W. `0` hides the percentage |
| `inverter_max` | `1100` | Inverter rating in W |
| `battery_invert` | `false` | Swap charging and discharging |
| `confirm_switch` | `true` | Ask for a second tap before switching the inverter |
| `animate` | `true` | Animate the picture |
| `background_opacity` | `100` | Card background, % |
| `glass_background` | `false` | Frosted glass background |
| `card_background` | | Background colour, such as `#1c1c1c` |
| `entities` | `{}` | Entities set by hand |

The card does no automatic switching. `low_soc` and `restore_soc` only set the markers and the low battery warning, so match them to your own automation.

### Setting entities by hand

Anything under `entities` wins over what was found on the devices:

```yaml
entities:
  solar_power: sensor.my_solar_power
  soc: sensor.my_battery_level
```

Keys: `solar_power`, `solar_today`, `solar_total`, `charge_stage`, `charger_error`, `soc`, `battery_voltage`, `battery_current`, `battery_power`, `battery_temp`, `stored_energy`, `battery_problem`, `inverter_running`, `inverter_power`, `ac_voltage`, `inverter_battery_voltage`, `inverter_switch`.

## Good to know

- Positive battery power is taken as charging. If yours is the other way round, turn on `battery_invert`.
- Time left appears under the headline. It needs both a stored energy and a charge level sensor, and shows only when the battery is moving at least 5 W.
- An inverter that reads `unknown` is shown as off, because the Eco-Worthy stops sending data when it is off. `unavailable` is shown as offline.
- On ESPHome devices, the card finds the inverter sensors by name: "Inverter Running", "Inverter Output Power", "Inverter AC Voltage" and "Inverter Battery Voltage". A switch with "inverter" in its name becomes the on/off button.
