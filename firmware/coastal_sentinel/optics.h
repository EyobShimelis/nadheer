#pragma once
// =============================================================
//  Optics: pulse each LED, read the light sensor, subtract
//  LED-off from LED-on, then subtract the clean-water baseline.
//
//  UV 365 nm  -> oil glows blue-green (445/480/515 nm)
//             -> chlorophyll (algae) glows red (680 nm)   [no blue LED needed]
//  IR 850 nm  -> light scattered back by mud/particles (turbidity)
//  (blue 470 nm LED is optional: set HAS_BLUE_LED 1 if you fit one)
// =============================================================
#include <Wire.h>
#include <Preferences.h>
#include <Adafruit_TCS34725.h>
#include <Adafruit_AS7341.h>
#include "config.h"
#include "sentinel_math.h"

enum SensorType { SENSOR_NONE = SM_NONE, SENSOR_TCS34725 = SM_TCS34725, SENSOR_AS7341 = SM_AS7341 };

#define MAX_CH SM_MAX_CH

struct Spectrum { float ch[MAX_CH]; };

struct OpticalResult {
  Spectrum uv, blue, ir;             // LED-on minus LED-off, per channel, counts at 1x gain
  float oilRaw, algaeRaw, turbRaw;   // before baseline
  float oil, algae, turbidity;       // after baseline (what alerts use)
  float ambient;                     // brightest LED-off reading (fraction of full scale)
  bool  saturated, ambientHigh;
  float gain;
};

struct Baseline { float oil, algae, turb; bool valid; uint8_t sensor; };

static SensorType        g_sensor = SENSOR_NONE;
static Adafruit_TCS34725 g_tcs(TCS_INTEGRATION, TCS34725_GAIN_16X);
static Adafruit_AS7341   g_as;
static Baseline          g_base = {0, 0, 0, false, 0};
static int               g_gainIdx = 0;
static int               g_nCh = 0;
static float             g_maxOff = 0;      // brightest LED-off count seen in the last measurement

inline const char* opticsSensorName() {
  return g_sensor == SENSOR_AS7341 ? "AS7341" : g_sensor == SENSOR_TCS34725 ? "TCS34725" : "none";
}

inline void ledsAllOff() {
  digitalWrite(PIN_LED_UV, LOW);
  digitalWrite(PIN_LED_BLUE, LOW);
  digitalWrite(PIN_LED_IR, LOW);
}

// ---------- gain handling ----------
inline float gainFactor() { return sm_gainFactor((SmSensor)g_sensor, g_gainIdx); }
inline void applyGain() {
  if (g_sensor == SENSOR_AS7341) g_as.setGain((as7341_gain_t)g_gainIdx);
  else if (g_sensor == SENSOR_TCS34725) g_tcs.setGain((tcs34725Gain_t)g_gainIdx);
}
inline uint32_t maxCount() {
  uint32_t m = (g_sensor == SENSOR_AS7341) ? (uint32_t)(AS_ATIME + 1) * (AS_ASTEP + 1)
                                           : (uint32_t)(256 - TCS_INTEGRATION) * 1024;
  return m > 65535 ? 65535 : m;
}

// ---------- one raw read of all channels ----------
inline int readRaw(uint16_t* out) {
  if (g_sensor == SENSOR_AS7341) {
    uint16_t b[12];
    if (!g_as.readAllChannels(b)) return 0;
    // library order: F1 F2 F3 F4 CLR NIR | F5 F6 F7 F8 CLR NIR
    out[0] = b[0]; out[1] = b[1]; out[2] = b[2]; out[3] = b[3];
    out[4] = b[6]; out[5] = b[7]; out[6] = b[8]; out[7] = b[9];
    out[8] = b[10]; out[9] = b[11];
    return 10;
  }
  if (g_sensor == SENSOR_TCS34725) {
    uint16_t r, g, bl, c;
    g_tcs.getRawDataOneShot(&r, &g, &bl, &c);   // whole integration happens now
    out[0] = r; out[1] = g; out[2] = bl; out[3] = c;
    return 4;
  }
  return 0;
}

// Lower the gain if sunlight is filling the sensor up.
inline void autoGain() {
  int def = (g_sensor == SENSOR_AS7341) ? AS_GAIN_DEFAULT : TCS_GAIN_DEFAULT;
  g_gainIdx = def; applyGain();
  for (int t = 0; t < 10; t++) {
    uint16_t raw[MAX_CH]; int n = readRaw(raw);
    uint16_t peak = 0;
    for (int i = 0; i < n; i++) if (raw[i] > peak) peak = raw[i];
    if (peak > 0.6f * maxCount() && g_gainIdx > 0) { g_gainIdx--; applyGain(); continue; }
    break;
  }
}

// Pulse one LED several times: off-read, on-read, subtract. Interleaving
// off/on cancels slow changes such as clouds passing over the sun.
// Safety: the LED is switched off before any return, and one pulse can never
// last longer than LED_MAX_ON_MS.
inline bool measureLed(int pin, Spectrum& out) {
  for (int attempt = 0; attempt < 4; attempt++) {
    float acc[MAX_CH] = {0};
    bool sat = false, ok = true;
    uint16_t off[MAX_CH], on[MAX_CH];
    for (int p = 0; p < PULSES_PER_LED; p++) {
      digitalWrite(pin, LOW);  delay(LED_SETTLE_MS);
      int n1 = readRaw(off);
      uint32_t t0 = millis();
      digitalWrite(pin, HIGH); delay(LED_SETTLE_MS);
      int n2 = readRaw(on);
      digitalWrite(pin, LOW);
      if (millis() - t0 > LED_MAX_ON_MS) Serial.println(F("[optics] warning: LED pulse longer than LED_MAX_ON_MS"));
      if (n1 == 0 || n2 == 0) { ok = false; break; }
      for (int i = 0; i < g_nCh; i++) {
        if (on[i] >= maxCount() * 0.98f || off[i] >= maxCount() * 0.98f) sat = true;
        if (off[i] > g_maxOff) g_maxOff = off[i];
        acc[i] += (float)on[i] - (float)off[i];
      }
    }
    digitalWrite(pin, LOW);
    if (!ok) return false;
    if (sat && g_gainIdx > 0) { g_gainIdx--; applyGain(); continue; }  // too bright: retry
    sm_pulseAverage(acc, g_nCh, PULSES_PER_LED, gainFactor(), out.ch);
    return !sat;
  }
  return false;
}

inline void computeRaw(OpticalResult& r) {
  SmIndices x = sm_indices((SmSensor)g_sensor, r.uv.ch, HAS_BLUE_LED ? r.blue.ch : nullptr, r.ir.ch, ALGAE_OIL_CROSSTALK);
  r.oilRaw = x.oil; r.algaeRaw = x.algae; r.turbRaw = x.turb;
}

// ---------- baseline storage (survives power-off) ----------
inline void baselineLoad() {
  Preferences p; p.begin("sentinel", true);
  g_base.valid  = p.getBool("bvalid", false);
  g_base.oil    = p.getFloat("boil", 0);
  g_base.algae  = p.getFloat("balg", 0);
  g_base.turb   = p.getFloat("bturb", 0);
  g_base.sensor = p.getUChar("bsens", 0);
  bool sameLeds = p.getUChar("bleds", 255) == (uint8_t)HAS_BLUE_LED;
  p.end();
  // another sensor or another LED set = the old baseline is useless
  if (g_base.sensor != (uint8_t)g_sensor || !sameLeds) g_base.valid = false;
}
inline void baselineSave() {
  Preferences p; p.begin("sentinel", false);
  p.putBool("bvalid", g_base.valid);
  p.putFloat("boil", g_base.oil);
  p.putFloat("balg", g_base.algae);
  p.putFloat("bturb", g_base.turb);
  p.putUChar("bsens", (uint8_t)g_sensor);
  p.putUChar("bleds", (uint8_t)HAS_BLUE_LED);
  p.end();
}
inline void baselineClear() { g_base = {0, 0, 0, false, (uint8_t)g_sensor}; baselineSave(); }

// ---------- public ----------
inline bool opticsInitSensor() {
  if (g_as.begin()) {
    g_sensor = SENSOR_AS7341; g_nCh = 10;
    g_as.setATIME(AS_ATIME); g_as.setASTEP(AS_ASTEP);
  } else if (g_tcs.begin()) {
    g_sensor = SENSOR_TCS34725; g_nCh = 4;
  } else {
    g_sensor = SENSOR_NONE; g_nCh = 0;
    return false;
  }
  autoGain();
  return true;
}

inline bool opticsBegin() {
  pinMode(PIN_LED_UV, OUTPUT); pinMode(PIN_LED_BLUE, OUTPUT); pinMode(PIN_LED_IR, OUTPUT);
  ledsAllOff();
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setTimeOut(50);
  bool ok = opticsInitSensor();
  baselineLoad();
  return ok;
}

static void measureAllLeds(OpticalResult& r, bool& okAll) {
  g_maxOff = 0;
  bool ok1 = measureLed(PIN_LED_UV, r.uv);
  bool ok2 = true;
  if (HAS_BLUE_LED) ok2 = measureLed(PIN_LED_BLUE, r.blue);
  bool ok3 = measureLed(PIN_LED_IR, r.ir);
  ledsAllOff();
  okAll = ok1 && ok2 && ok3;
}

inline bool opticsMeasure(OpticalResult& r) {
  memset(&r, 0, sizeof(r));
  if (g_sensor == SENSOR_NONE) {
    // the sensor may have come loose and back: try again every cycle
    if (!opticsInitSensor()) return false;
    baselineLoad();
  }
  autoGain();
  bool okAll;
  measureAllLeds(r, okAll);
  if (!okAll && g_maxOff == 0) {          // I2C failed completely: re-detect next time
    g_sensor = SENSOR_NONE;
    return false;
  }
  r.saturated = !okAll;
  r.gain = gainFactor();
  r.ambient = maxCount() ? g_maxOff / (float)maxCount() : 0;
  r.ambientHigh = sm_ambientHigh(g_maxOff, maxCount(), AMBIENT_WARN_FRACTION);
  computeRaw(r);
  SmIndices raw = {r.oilRaw, r.algaeRaw, r.turbRaw};
  SmIndices base = {g_base.oil, g_base.algae, g_base.turb};
  SmIndices out = sm_subtract(raw, base, g_base.valid);
  r.oil = out.oil; r.algae = out.algae; r.turbidity = out.turb;
  return true;
}

// Hold the buoy over CLEAN water and call this. Averages several readings
// and stores them. Every later reading has this subtracted, so lens glow and
// LED leakage cancel out and only the extra glow from oil/algae remains.
inline bool opticsRunBaseline(void (*progress)(int, int)) {
  if (g_sensor == SENSOR_NONE && !opticsInitSensor()) return false;
  float o = 0, a = 0, t = 0;
  for (int i = 0; i < BASELINE_SAMPLES; i++) {
    if (progress) progress(i + 1, BASELINE_SAMPLES);
    OpticalResult r; memset(&r, 0, sizeof(r));
    autoGain();
    bool okAll; measureAllLeds(r, okAll);
    computeRaw(r);
    o += r.oilRaw; a += r.algaeRaw; t += r.turbRaw;
  }
  g_base.oil = o / BASELINE_SAMPLES;
  g_base.algae = a / BASELINE_SAMPLES;
  g_base.turb = t / BASELINE_SAMPLES;
  g_base.valid = true;
  g_base.sensor = (uint8_t)g_sensor;
  baselineSave();
  return true;
}
