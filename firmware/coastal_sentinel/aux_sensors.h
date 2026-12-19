#pragma once
// =============================================================
//  GPS, water temperature, box humidity (leak), battery voltage
//  and the status lights. Every part is optional: if it isn't
//  wired, the buoy keeps going and sends "null" for that value.
// =============================================================
#include <TinyGPSPlus.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Adafruit_NeoPixel.h>
#if HAS_DHT22
  #include <DHT.h>
#endif
#include "config.h"
#include "sentinel_math.h"

// ---------- GPS ----------
static TinyGPSPlus    g_gps;
static HardwareSerial GPSSerial(1);

inline void gpsBegin() {
  GPSSerial.setRxBufferSize(1024);   // big buffer so sentences survive while we measure
  GPSSerial.begin(9600, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
}
inline void gpsPoll() { while (GPSSerial.available()) g_gps.encode(GPSSerial.read()); }
inline bool gpsHasFix() { return g_gps.location.isValid() && g_gps.location.age() < 10000; }
inline bool gpsSeenData() { return g_gps.charsProcessed() > 50; }

// ---------- Water temperature (DS18B20) ----------
static OneWire           g_ow(PIN_TEMP);
static DallasTemperature g_ds(&g_ow);
static bool              g_dsFound = false;

inline void tempBegin() {
  g_ds.begin();
  g_dsFound = g_ds.getDeviceCount() > 0;
  if (g_dsFound) g_ds.setResolution(10);  // 10-bit = 0.25 C, ~190 ms per reading
}
inline bool tempRead(float& c) {
  if (!g_dsFound) { tempBegin(); if (!g_dsFound) return false; }   // plugged in later? find it
  g_ds.requestTemperatures();
  c = g_ds.getTempCByIndex(0);
  if (c == DEVICE_DISCONNECTED_C || c < -40.0f || c > 85.0f) return false;
  return true;
}

// ---------- Box humidity / temperature (DHT22) = leak warning ----------
#if HAS_DHT22
static DHT   g_dht(PIN_DHT, DHT22);
#endif
static float g_rhStart = NAN;
static float g_boxRh = NAN, g_boxT = NAN;
#if HAS_DHT22
static uint32_t g_dhtLast = 0;
#endif

inline void boxBegin() {
#if HAS_DHT22
  g_dht.begin();
#endif
}
// The DHT22 needs 2 s between readings; we keep the last good values.
inline bool boxRead(float& rh, float& t) {
#if HAS_DHT22
  if (millis() - g_dhtLast > 2200 || isnan(g_boxRh)) {
    float h = g_dht.readHumidity(), tt = g_dht.readTemperature();
    g_dhtLast = millis();
    if (!isnan(h) && !isnan(tt)) {
      g_boxRh = h; g_boxT = tt;
      if (isnan(g_rhStart)) g_rhStart = h;
    }
  }
#endif
  rh = g_boxRh; t = g_boxT;
  return !isnan(rh);
}
inline bool boxLeak() { return sm_leak(g_boxRh, g_rhStart, LEAK_RH, LEAK_RISE_RH); }

// ---------- Battery ----------
inline bool batteryRead(float& v) {
  uint32_t mv = 0;
  for (int i = 0; i < 8; i++) mv += analogReadMilliVolts(PIN_BATT_ADC);
  v = (mv / 8.0f) * BATT_DIVIDER / 1000.0f;
  return v > 2.5f;   // below this: no battery wired (running from USB)
}
inline int batteryPercent(float v) { return sm_batteryPercent(v); }

// ---------- Status lights: 24-LED ring under the lid + the board's own RGB LED ----------
static Adafruit_NeoPixel g_ring(RING_PIXELS, PIN_RING, NEO_GRB + NEO_KHZ800);
static Adafruit_NeoPixel g_pixBoard(1, PIN_ONBOARD_RGB, NEO_GRB + NEO_KHZ800);

enum Status { ST_BOOT, ST_OK, ST_NO_WIFI, ST_NO_BASELINE, ST_SENDING, ST_ALERT, ST_BASELINE, ST_ERROR, ST_LEAK };

static Status   g_status = ST_BOOT;
static bool     g_quiet = false;     // true while measuring: all lights off (no stray light)
static uint32_t g_animT0 = 0;

inline uint32_t statusColor(Status s) {
  switch (s) {
    case ST_OK:          return 0x00FF30;  // green  : all good
    case ST_NO_WIFI:     return 0xFFA000;  // amber  : no Wi-Fi, saving readings
    case ST_NO_BASELINE: return 0xFFFF00;  // yellow : do the clean-water baseline
    case ST_SENDING:     return 0x0040FF;  // blue   : sending
    case ST_ALERT:       return 0xFF0000;  // red    : oil/algae detected
    case ST_BASELINE:    return 0xFFFFFF;  // white  : measuring baseline
    case ST_ERROR:       return 0xFF00FF;  // purple : sensor not found
    case ST_LEAK:        return 0x00FFFF;  // cyan   : humidity in the box = leak!
    default:             return 0x202020;  // dim    : starting
  }
}

inline void statusBegin() {
  g_ring.begin(); g_pixBoard.begin();
  g_ring.setBrightness(RING_BRIGHTNESS); g_pixBoard.setBrightness(25);
  g_ring.clear(); g_ring.show();
}

static inline uint32_t scaleColor(uint32_t c, float k) {
  uint8_t r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
  return ((uint32_t)(r * k) << 16) | ((uint32_t)(g * k) << 8) | (uint32_t)(b * k);
}

// Call often from loop(): animations are time-based, never blocking.
inline void statusTick() {
  if (g_quiet) return;
  uint32_t t = millis() - g_animT0;
  uint32_t c = statusColor(g_status);
  g_ring.clear();
  switch (g_status) {
    case ST_ALERT: {                       // fast red flash on the whole ring
      bool on = (t / 250) % 2 == 0;
      for (int i = 0; i < RING_PIXELS; i++) g_ring.setPixelColor(i, on ? c : 0);
      break;
    }
    case ST_LEAK: {                        // cyan flash, slower
      bool on = (t / 600) % 2 == 0;
      for (int i = 0; i < RING_PIXELS; i++) g_ring.setPixelColor(i, on ? c : 0);
      break;
    }
    case ST_BOOT: case ST_SENDING: case ST_BASELINE: {   // spinner
      int head = (t / 60) % RING_PIXELS;
      for (int k = 0; k < 6; k++) g_ring.setPixelColor((head - k + RING_PIXELS) % RING_PIXELS, scaleColor(c, 1.0f - k / 6.0f));
      break;
    }
    default: {                             // slow breathing; the beacon LED stays bright
      float k = 0.25f + 0.75f * (0.5f + 0.5f * sinf(t / 900.0f));
      for (int i = 0; i < RING_PIXELS; i++) g_ring.setPixelColor(i, scaleColor(c, i == RING_BEACON_PIXEL ? 1.0f : k * 0.5f));
    }
  }
  g_ring.show();
  g_pixBoard.setPixelColor(0, c); g_pixBoard.show();
}

inline void statusSet(Status s) {
  if (s != g_status) { g_status = s; g_animT0 = millis(); }
  statusTick();
}

// Lights fully off while the optics measure (ring light could leak to the sensor).
inline void statusQuiet(bool q) {
  g_quiet = q;
  if (q) { g_ring.clear(); g_ring.show(); g_pixBoard.clear(); g_pixBoard.show(); }
  else statusTick();
}
