// Host unit tests for sentinel_math.h  (no board needed)
//   g++ -std=c++17 -Wall -Wextra -I../../coastal_sentinel test_math.cpp -o t && ./t
#include <cstdio>
#include <cmath>
#include <cstring>
#include "sentinel_math.h"

static int fails = 0, passes = 0;
#define CHECK(cond, msg) do { if (cond) passes++; else { fails++; std::printf("FAIL: %s  (line %d)\n", msg, __LINE__); } } while (0)
#define NEAR(a, b, tol, msg) CHECK(std::fabs((a) - (b)) <= (tol), msg)

int main() {
  // ---- gain factors
  NEAR(sm_gainFactor(SM_AS7341, 0), 0.5f, 1e-6, "AS7341 gain 0 = 0.5x");
  NEAR(sm_gainFactor(SM_AS7341, 1), 1.0f, 1e-6, "AS7341 gain 1 = 1x");
  NEAR(sm_gainFactor(SM_AS7341, 9), 256.0f, 1e-6, "AS7341 gain 9 = 256x");
  NEAR(sm_gainFactor(SM_TCS34725, 2), 16.0f, 1e-6, "TCS gain 2 = 16x");
  NEAR(sm_gainFactor(SM_TCS34725, 7), 60.0f, 1e-6, "TCS gain index clamps to 60x");

  // ---- pulse averaging normalises to 1x gain
  float acc[SM_MAX_CH] = {0}, out[SM_MAX_CH];
  acc[1] = 4 * 512;   // 4 pulses, 512 counts each at 256x
  sm_pulseAverage(acc, 10, 4, 256.0f, out);
  NEAR(out[1], 2.0f, 1e-6, "4 pulses of 512 counts at 256x = 2 counts at 1x");
  CHECK(out[0] == 0 && out[9] == 0, "untouched channels stay 0");
  sm_pulseAverage(acc, 4, 4, 16.0f, out);
  CHECK(out[5] == 0, "channels above nCh are zeroed");

  // ---- indices, AS7341, UV-only (no blue LED)
  float uv[SM_MAX_CH] = {0}, ir[SM_MAX_CH] = {0}, blue[SM_MAX_CH] = {0};
  uv[1] = 3; uv[2] = 4; uv[3] = 5; uv[7] = 2.5f; ir[9] = 7;
  SmIndices x = sm_indices(SM_AS7341, uv, nullptr, ir, 0.0f);
  NEAR(x.oil, 12.0f, 1e-6, "AS7341 oil = 445+480+515");
  NEAR(x.algae, 2.5f, 1e-6, "AS7341 algae from UV at 680 nm when no blue LED");
  NEAR(x.turb, 7.0f, 1e-6, "AS7341 turbidity = NIR with IR LED");
  x = sm_indices(SM_AS7341, uv, nullptr, ir, 0.1f);
  NEAR(x.algae, 2.5f - 1.2f, 1e-5, "crosstalk correction removes 10 % of the oil band");
  blue[7] = 9;
  x = sm_indices(SM_AS7341, uv, blue, ir, 0.1f);
  NEAR(x.algae, 9.0f, 1e-6, "with a blue LED, algae comes from blue at 680 and no correction");

  // ---- indices, TCS34725
  float tuv[SM_MAX_CH] = {0}, tir[SM_MAX_CH] = {0};
  tuv[0] = 1; tuv[1] = 2; tuv[2] = 3; tir[3] = 4;
  x = sm_indices(SM_TCS34725, tuv, nullptr, tir, 0.0f);
  NEAR(x.oil, 5.0f, 1e-6, "TCS oil = blue + green");
  NEAR(x.algae, 1.0f, 1e-6, "TCS algae = red under UV");
  NEAR(x.turb, 4.0f, 1e-6, "TCS turbidity = clear under IR");
  x = sm_indices(SM_NONE, tuv, nullptr, tir, 0.0f);
  CHECK(x.oil == 0 && x.algae == 0 && x.turb == 0, "no sensor = zeros");

  // ---- baseline subtraction
  SmIndices raw = {10, 5, 3}, base = {4, 1, 1};
  SmIndices d = sm_subtract(raw, base, true);
  CHECK(d.oil == 6 && d.algae == 4 && d.turb == 2, "baseline subtracted");
  d = sm_subtract(raw, base, false);
  CHECK(d.oil == 10, "no baseline = raw values");

  // ---- debounce
  int c = 0;
  c = sm_confirm(c, 6, 5); c = sm_confirm(c, 7, 5);
  CHECK(c == 2, "two readings above the level");
  c = sm_confirm(c, 4, 5);
  CHECK(c == 0, "one reading below resets");
  CHECK(sm_confirm(0, 5.0f, 5.0f) == 0, "equal to the level is not above");

  // ---- battery
  CHECK(sm_batteryPercent(4.25f) == 100, "full");
  CHECK(sm_batteryPercent(3.2f) == 0, "empty");
  int p1 = sm_batteryPercent(3.7f), p2 = sm_batteryPercent(3.9f);
  CHECK(p1 > 25 && p1 < 45, "3.7 V is about a third");
  CHECK(p2 > p1, "monotonic");
  int prev = -1; bool mono = true;
  for (float v = 3.0f; v <= 4.3f; v += 0.01f) { int p = sm_batteryPercent(v); if (p < prev) mono = false; prev = p; }
  CHECK(mono, "battery % never goes down as voltage goes up");

  // ---- leak
  CHECK(!sm_leak(55, 50, 85, 15), "normal humidity");
  CHECK(sm_leak(90, 50, 85, 15), "very humid = leak");
  CHECK(sm_leak(70, 50, 85, 15), "big rise = leak");
  CHECK(!sm_leak(NAN, 50, 85, 15), "no sensor = no leak");
  CHECK(!sm_leak(60, NAN, 85, 15), "no start value, under limit = ok");

  // ---- interval / battery protection
  CHECK(sm_interval(4.0f, true, 30000, 3.45f, 3.3f) == 30000, "normal interval");
  CHECK(sm_interval(3.4f, true, 30000, 3.45f, 3.3f) == 60000, "low battery doubles the interval");
  CHECK(sm_interval(3.2f, true, 30000, 3.45f, 3.3f) == 0, "critical = sleep");
  CHECK(sm_interval(0, false, 30000, 3.45f, 3.3f) == 30000, "USB power = normal");

  // ---- ambient
  CHECK(sm_ambientHigh(40000, 65535, 0.5f), "sun leak detected");
  CHECK(!sm_ambientHigh(100, 65535, 0.5f), "dark is fine");

  // ---- satellite cue (v0.3)
  CHECK(sm_apply_cue(300000, 300000, 60000, 30000) == 60000, "cue speeds up normal readings");
  CHECK(sm_apply_cue(300000, 300000, 5000, 30000) == 30000, "cue never goes below the minimum");
  CHECK(sm_apply_cue(30000, 30000, 60000, 30000) == 30000, "cue never slows readings down");
  CHECK(sm_apply_cue(600000, 300000, 60000, 30000) == 600000, "low battery keeps its slower interval");
  CHECK(sm_apply_cue(0, 300000, 60000, 30000) == 0, "critical battery still sleeps");
  CHECK(sm_apply_cue(300000, 300000, 0, 30000) == 300000, "no cue, no change");
  // ---- box heat (v0.3)
  CHECK(sm_boxHot(46.0f, 45.0f), "46 C box is too hot to charge");
  CHECK(!sm_boxHot(30.0f, 45.0f), "30 C box is fine");
  CHECK(!sm_boxHot(NAN, 45.0f), "no reading is not 'hot'");

  // ---- an end-to-end case: oil drop on clean water, AS7341
  // clean: small lens glow; oil: big blue-green rise, a little red tail
  float cuv[SM_MAX_CH] = {0}, oil[SM_MAX_CH] = {0}, cir[SM_MAX_CH] = {0};
  cuv[1] = 0.4f; cuv[2] = 0.5f; cuv[3] = 0.3f; cuv[7] = 0.2f; cir[9] = 1.0f;
  for (int i = 0; i < SM_MAX_CH; i++) oil[i] = cuv[i];
  oil[1] += 6; oil[2] += 8; oil[3] += 5; oil[7] += 0.9f;
  SmIndices b = sm_indices(SM_AS7341, cuv, nullptr, cir, 0.05f);
  SmIndices o = sm_subtract(sm_indices(SM_AS7341, oil, nullptr, cir, 0.05f), b, true);
  CHECK(o.oil > 5.0f, "oil drop crosses the oil level (5)");
  CHECK(o.algae < 3.0f, "oil alone does not trigger the algae level (3)");
  NEAR(o.turb, 0.0f, 1e-6, "oil does not change turbidity");
  // spirulina: red rises, oil band barely
  float alg[SM_MAX_CH]; for (int i = 0; i < SM_MAX_CH; i++) alg[i] = cuv[i];
  alg[7] += 4.0f; alg[1] += 0.3f;
  SmIndices a = sm_subtract(sm_indices(SM_AS7341, alg, nullptr, cir, 0.05f), b, true);
  CHECK(a.algae > 3.0f && a.oil < 5.0f, "spirulina triggers algae, not oil");
  // mud: IR rises, fluorescence does not
  float mir[SM_MAX_CH]; for (int i = 0; i < SM_MAX_CH; i++) mir[i] = cir[i];
  mir[9] += 12;
  SmIndices m = sm_subtract(sm_indices(SM_AS7341, cuv, nullptr, mir, 0.05f), b, true);
  CHECK(m.turb > 8.0f && m.oil < 5.0f && m.algae < 3.0f, "mud triggers turbidity only (false-alarm test)");

  std::printf("\n%d passed, %d failed\n", passes, fails);
  return fails ? 1 : 0;
}
