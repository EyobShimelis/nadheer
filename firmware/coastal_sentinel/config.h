#pragma once
// =============================================================
//  Coastal Sentinel — firmware settings
//  Change values here, not inside the other files.
//  Alert levels can ALSO be changed over USB without reflashing
//  (Serial Monitor:  t oil 6.5   — see "help").
// =============================================================

#define FW_VERSION "0.4.0"   // (v0.4) on-buoy glow classifier (classifier.h)
#define DEVICE_ID  "sentinel-01"

// ---------- Pins (ESP32-S3 DevKitC-1) ----------
#define PIN_SDA         8    // I2C data  -> sensor SDA
#define PIN_SCL         9    // I2C clock -> sensor SCL
#define PIN_GPS_RX      18   // ESP32 listens here  <- GPS "TX"
#define PIN_GPS_TX      17   // ESP32 talks here    -> GPS "RX"
#define PIN_LED_UV      4    // MOSFET module for the 365 nm UV LED  (oil AND algae)
#define PIN_LED_BLUE    5    // MOSFET module for a 470 nm blue LED  (optional, not fitted)
#define PIN_LED_IR      6    // MOSFET module for the 850 nm IR LED  (turbidity). 3 W star + 4.7 ohm 1 W
                             // from 5 V, or a 5 mm IR LED + 100 ohm (same code, same pin)
#define PIN_RING        7    // WS2812 24-LED ring under the lid (DIN), 5 V
#define PIN_ONBOARD_RGB 48   // RGB LED on the board itself (some clones use 38)
#define PIN_TEMP        15   // DS18B20 water temperature (4.7k pull-up to 3V3)
#define PIN_DHT         16   // DHT22 inside the box: humidity = leak warning
#define PIN_BATT_ADC    1    // battery through a 100k/100k divider
#define PIN_BUTTON      0    // the BOOT button: hold 2 s = clean-water baseline
#define PIN_AUX_POWER   -1   // -1 = not fitted. Set to 21 if a spare MOSFET module switches the ring + GPS
                             // power (deployment: they draw ~0.1 W even when idle, see tools/power_budget.py)

// ---------- What is fitted ----------
#define HAS_BLUE_LED    0    // 0 = no blue LED: the UV LED also excites chlorophyll (680 nm)
#define HAS_DHT22       1
#define RING_PIXELS     24
#define RING_BEACON_PIXEL 0  // the ring LED that sits under the beacon hole in the lid
#define RING_BRIGHTNESS 40   // 0-255. Keep low: the ring runs from the battery

#define BATT_DIVIDER    2.0f // 100k/100k divider halves the voltage

// ---------- Timing ----------
#define MEASURE_INTERVAL_MS 30000UL  // one reading every 30 s for demos.
                                     // At sea use 300000UL (5 min) to save battery.
#define LED_SETTLE_MS       5        // wait after switching an LED before reading
#define LED_MAX_ON_MS       150      // safety: no LED pulse may ever last longer than this
#define PULSES_PER_LED      4        // off/on pairs averaged per LED (less noise)
#define BASELINE_SAMPLES    8        // readings averaged for the clean-water baseline
#define ALERT_CONFIRM       2        // readings in a row above the level before the light goes red

// ---------- Power ----------
#define DEEP_SLEEP_BETWEEN  0        // 1 = sleep between readings (deployment). 0 = always on (demo)
#define BATT_LOW_V          3.45f    // below this: measure half as often
#define BATT_CRITICAL_V     3.30f    // below this: sleep 30 min to protect the cells
#define CRITICAL_SLEEP_S    1800

// ---------- Light sensor ----------
// The firmware finds the sensor by itself: AS7341 first, else TCS34725.
#define TCS_INTEGRATION  TCS34725_INTEGRATIONTIME_50MS
#define TCS_GAIN_DEFAULT 2           // 0=1x 1=4x 2=16x 3=60x
// AS7341: integration = (ATIME+1) x (ASTEP+1) x 2.78 us = 30 x 600 x 2.78 us = 50 ms
#define AS_ATIME         29
#define AS_ASTEP         599
#define AS_GAIN_DEFAULT  9           // 9 = 256x (fluorescence is faint). Auto-lowered in sunlight.
#define AMBIENT_WARN_FRACTION 0.5f   // LED-off light above 50 % of full scale = light leak / sun

// Oil fluorescence has a small red tail. With UV doing both jobs, a little of the
// oil signal shows up in the algae (680 nm) channel. Set from the jar tests:
// algae = red - ALGAE_OIL_CROSSTALK * oilband.  0 = no correction.
#define ALGAE_OIL_CROSSTALK 0.0f

// ---------- Alert levels (defaults; saved values in memory win) ----------
// Signal ABOVE the clean-water baseline, in "counts at 1x gain".
// Placeholders until the jar tests (11-12 Dec): run tools/thresholds.py on the logs.
#define OIL_ALERT        5.0f
#define ALGAE_ALERT      3.0f
#define TURBIDITY_ALERT  8.0f

// ---------- Box leak warning (DHT22) ----------
#define LEAK_RH          85.0f       // relative humidity inside the box above this = water getting in
#define LEAK_RISE_RH     15.0f       // or a rise of this much since power-on
#define BOX_HOT_C        45.0f       // (v0.3) box air above this = too hot to charge Li-ion cells: warning sent

// ---------- Satellite cue (v0.3) ----------
// When the server sees a satellite oil-slick detection near this buoy it can answer a reading
// with {"cue":{"interval_s":60,"minutes":360,"reason":"..."}}. The buoy then measures more often
// for that long. Limits below always win; battery rules always win.
#define CUE_MIN_INTERVAL_S 30        // never faster than this
#define CUE_MAX_MINUTES    720       // a cue lasts at most 12 h

// ---------- Network ----------
#define OFFLINE_BUFFER   40          // readings kept in memory while Wi-Fi is down
#define HTTP_TIMEOUT_MS  8000
#define WATCHDOG_S       60          // reboot if the loop ever hangs this long
