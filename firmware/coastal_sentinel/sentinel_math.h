#pragma once
// =============================================================
//  Pure maths with no Arduino calls, so it can be unit-tested on
//  a laptop (tests/host). Everything the alerts depend on is here.
// =============================================================
#include <stdint.h>
#include <math.h>

#define SM_MAX_CH 10

enum SmSensor { SM_NONE = 0, SM_TCS34725 = 1, SM_AS7341 = 2 };

// AS7341 channel slots: 0=415 1=445 2=480 3=515 4=555 5=590 6=630 7=680 8=clear 9=NIR
// TCS34725 slots:       0=red 1=green 2=blue 3=clear

struct SmIndices { float oil, algae, turb; };

// Gain as a multiplier. AS7341 gain index 0 = 0.5x, 1 = 1x, 2 = 2x ... 10 = 512x.
inline float sm_gainFactor(SmSensor s, int idx) {
  static const float TCS[4] = {1, 4, 16, 60};
  if (s == SM_AS7341) return idx <= 0 ? 0.5f : (float)(1u << (idx - 1));
  if (s == SM_TCS34725) return TCS[idx < 0 ? 0 : idx > 3 ? 3 : idx];
  return 1.0f;
}

// Average of (on - off) pairs, normalised to counts at 1x gain.
inline void sm_pulseAverage(const float* sumOnMinusOff, int nCh, int pulses, float gain, float* out) {
  for (int i = 0; i < SM_MAX_CH; i++)
    out[i] = (i < nCh && pulses > 0 && gain > 0) ? sumOnMinusOff[i] / pulses / gain : 0.0f;
}

// Turn the spectra into the three indices.
//   uv   = spectrum with the UV LED on (minus off)
//   blue = spectrum with the blue LED (or nullptr when there is no blue LED)
//   ir   = spectrum with the IR LED
inline SmIndices sm_indices(SmSensor s, const float* uv, const float* blue, const float* ir, float crosstalk) {
  SmIndices r = {0, 0, 0};
  if (s == SM_AS7341) {
    r.oil = uv[1] + uv[2] + uv[3];                         // 445 + 480 + 515 nm, oil glows blue-green
    float red = blue ? blue[7] : uv[7];                    // 680 nm chlorophyll
    r.algae = red - (blue ? 0.0f : crosstalk * r.oil);
    r.turb = ir[9];                                        // NIR back-scatter
  } else if (s == SM_TCS34725) {
    r.oil = uv[2] + uv[1];                                 // blue + green
    float red = blue ? blue[0] : uv[0];
    r.algae = red - (blue ? 0.0f : crosstalk * r.oil);
    r.turb = ir[3];                                        // clear (weak: IR-cut filter)
  }
  return r;
}

inline SmIndices sm_subtract(SmIndices raw, SmIndices base, bool baseValid) {
  if (!baseValid) return raw;
  SmIndices r = {raw.oil - base.oil, raw.algae - base.algae, raw.turb - base.turb};
  return r;
}

// Debounce: count readings in a row above the level.
inline int sm_confirm(int count, float value, float level) {
  return value > level ? count + 1 : 0;
}

inline int sm_batteryPercent(float v) {
  // Li-ion resting curve, piecewise linear (good enough for a status number)
  static const float V[] = {3.30f, 3.50f, 3.65f, 3.75f, 3.85f, 3.95f, 4.10f, 4.20f};
  static const float P[] = {0, 8, 25, 45, 60, 75, 92, 100};
  if (v <= V[0]) return 0;
  if (v >= V[7]) return 100;
  for (int i = 0; i < 7; i++)
    if (v < V[i + 1]) return (int)lroundf(P[i] + (P[i + 1] - P[i]) * (v - V[i]) / (V[i + 1] - V[i]));
  return 100;
}

// Leak: humidity high, or risen a lot since power-on.
inline bool sm_leak(float rh, float rhAtStart, float limit, float rise) {
  if (isnan(rh)) return false;
  if (rh > limit) return true;
  if (!isnan(rhAtStart) && rh - rhAtStart > rise) return true;
  return false;
}

// Next interval depending on battery (ms). 0 means "go to protective sleep".
inline uint32_t sm_interval(float battV, bool hasBatt, uint32_t normal, float low, float critical) {
  if (!hasBatt) return normal;
  if (battV < critical) return 0;
  if (battV < low) return normal * 2;
  return normal;
}

// Satellite cue (v0.3): the server can ask for faster readings for a while when a satellite
// slick was seen near this buoy. It can only make readings MORE frequent, never less, it never
// goes below minMs, and it never overrides the battery rules (low battery keeps its slower
// interval, critical keeps 0 = protective sleep).
inline uint32_t sm_apply_cue(uint32_t ivl, uint32_t normal, uint32_t cueMs, uint32_t minMs) {
  if (ivl == 0 || ivl > normal || cueMs == 0) return ivl;
  uint32_t c = cueMs < minMs ? minMs : cueMs;
  return c < ivl ? c : ivl;
}

// Box too hot (v0.3): Li-ion cells should not be charged above about 45 C.
inline bool sm_boxHot(float boxC, float limitC) { return boxC == boxC && boxC > limitC; }

// Did ambient light fill the sensor? (sun leaking under the hood, lid open...)
inline bool sm_ambientHigh(float maxOff, float fullScale, float fraction) {
  return fullScale > 0 && maxOff > fraction * fullScale;
}
