# Nadheer firmware

ESP32-S3 firmware for the buoy. It pulses the UV, blue and IR LEDs, reads the light sensor, subtracts the LED-off reading and the clean-water baseline, and sends oil, algae and turbidity readings with GPS, water temperature and battery voltage.

## 1. Set up Arduino IDE (once)

1. Install **Arduino IDE 2**.
2. *File → Preferences → Additional boards manager URLs*, add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. *Tools → Board → Boards Manager*, search **esp32** (by Espressif), install.
4. *Tools → Manage Libraries*, install:
   - Adafruit TCS34725
   - Adafruit AS7341
   - TinyGPSPlus
   - OneWire
   - DallasTemperature
   - Adafruit NeoPixel
   - ArduinoJson (version 7)

## 2. Board settings (Tools menu)

| Setting | Value |
|---|---|
| Board | ESP32S3 Dev Module |
| Port | the one that appears when you plug into the **USB-C marked UART/COM** |
| Flash Size | 16MB |
| PSRAM | OPI PSRAM |
| USB CDC On Boot | Disabled (when using the UART port) |

If uploading fails: hold **BOOT**, tap **RST**, release BOOT, then upload again.

## 3. Test order

1. `tests/01_blink` — board LED cycles colours, Serial Monitor counts.
2. `tests/02_i2c_scan` — finds the sensor at `0x29` (TCS34725) or `0x39` (AS7341).
3. `coastal_sentinel` — the real firmware.

## 4. Secrets

Copy `coastal_sentinel/secrets.example.h` to `coastal_sentinel/secrets.h` and fill in your Wi-Fi. `secrets.h` is in `.gitignore`, so it never goes to GitHub. Without it, the firmware still runs and prints readings; it just doesn't send.

## 5. Using it

Serial Monitor at **115200**:

| Key | Does |
|---|---|
| `m` | measure now |
| `b` | clean-water baseline (8 readings, saved through power-off) |
| `c` | clear baseline |
| `s` | status of every part |
| `h` | help |

Holding the **BOOT** button for 2 seconds also runs the baseline.

**Status light:** green OK · yellow no baseline yet · amber no Wi-Fi (saving readings) · blue sending · red oil/algae alert · white baseline running · purple sensor not found.

## 6. Pins

| Part | Pin |
|---|---|
| Sensor SDA / SCL | 8 / 9 |
| GPS TX → ESP32 | 18 |
| ESP32 → GPS RX | 17 |
| UV / blue / IR MOSFET gate | 4 / 5 / 6 |
| WS2812 status light | 7 |
| DS18B20 data (4.7 kΩ to 3V3) | 15 |
| Battery divider (100k/100k) | 1 |
| Baseline button | 0 (BOOT) |

## Notes

- **Sensor auto-detect:** AS7341 first, otherwise TCS34725.
- **TCS34725 and IR:** the TCS34725 has a built-in IR-blocking filter, so the turbidity reading is weak until the AS7341 arrives. Oil (UV) and algae (blue) work.
- **Alert thresholds** in `config.h` are starting values, to be tuned with the jar tests.
- **Sunlight:** the gain is lowered automatically when sunlight fills the sensor, and every value is converted to "counts at 1× gain", so readings at different gains can be compared.

## Glow classifier (v0.4)
`classifier.h` runs a small model trained on our jar tests (see `tools/README.md`, "Glow classifier").
Until you train one, `classifier_model.h` says `NADHEER_HAS_MODEL 0` and nothing extra is sent.
After `python3 tools/train_classifier.py logs/jar_*.csv --export`, re-upload: the Serial Monitor shows
`[class] looks like engine oil (oil), p=0.91` and each reading sends `class`, `class_kind`, `class_p`, `class_model`.
The C code is checked against the Python model by `tests/host/test_classifier.cpp` (also on GitHub).
