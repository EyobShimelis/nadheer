# Nadheer hardware

## Printed parts (CAD v2.2c)

Black PETG, 100 % scale, 0.2 mm layers. Tested on a Creality Ender-3 V3 KE.

| File | Pieces | Walls | Infill | Supports |
|---|---|---|---|---|
| `print-files/01_hood_x1.stl` | 1 | 4 | 15 % | On, "on build plate only" (under the rail ends), 5 mm brim |
| `print-files/02_noodle_clip_x8.stl` | 8 | 4 | 15 % | On (2 per plate) |
| `print-files/03_optical_block_x1.stl` | 1 | 3 | 15 % | Off (windows side down) |
| `print-files/04_lid_crown_x1.stl` | 1 | 3 | 15 % | Off (letters up) |

## How it fits together

- **Hood:** a dark printed hood blocks sunlight. The sealed IP67 box (150 × 150 × 90 mm) sits on top of it, with its floor **45 mm above the water**, so the optics never touch the sea.
- **Floats:** 8 printed clips slide onto rails on the hood and hold pool-noodle floats (61 mm). Buoyancy pushes each clip up against the end of its rail; a pin or zip tie stops it sliding down when the buoy is lifted out of the water. Noodle cuts: 4 × 170, 2 × 202, 2 × 324 mm.
- **Ballast:** about 30 g in each clip pocket, sealed with 5-minute epoxy, keeps the buoy upright.
- **Windows:** the box floor has a Ø22 mm hole for the 26 mm sapphire window (sensor) and a Ø46 mm hole for the 60 × 60 × 3 mm glass (LEDs), both epoxied on the inside. A PG7 gland (Ø13 mm) brings the sea-temperature probe out.
- **Mooring:** a line from the hood to a weight on the bottom.

## Electronics (inside the box)

| Part | Connection |
|---|---|
| ESP32-S3 | main board, Wi-Fi |
| AS7341 colour sensor | I2C: SDA GPIO 8, SCL GPIO 9; address 0x39 (TCS34725 at 0x29 as backup) |
| 365 nm UV LED, 3 W | GPIO 4 → LR7843 MOSFET module + 4.7 Ω 1 W resistor |
| 850 nm IR LED, 3 W | GPIO 6 → LR7843 MOSFET module + 5.6 Ω 1 W resistor |
| DS18B20 sea temperature | GPIO 15, 4.7 kΩ pull-up |
| DHT22 box humidity / temperature | GPIO 16 (leak and heat alarm) |
| NEO-6M GPS | GPS TX → GPIO 18, GPS RX → GPIO 17 |
| Battery voltage | GPIO 1 through a 100 k / 100 k divider |
| BOOT button | GPIO 0: hold 2 s to save the clean-water baseline |

**Power:** 6 V 2 W solar panel → TP4056 charger → two 18650 cells **in parallel** (3.7 V) → MT3608 boost set to 5.0 V → ESP32 5V pin, MOSFET modules and GPS. 1000 µF and 100 µF capacitors on the 5 V rail.

Pin numbers and alert levels are set in `firmware/coastal_sentinel/config.h`.
