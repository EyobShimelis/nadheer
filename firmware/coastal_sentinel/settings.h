#pragma once
// =============================================================
//  Settings that can be changed over USB and are kept in flash:
//  alert levels and the measuring interval. So after the jar
//  tests you type the new levels; no reflashing needed.
// =============================================================
#include <Preferences.h>
#include "config.h"

struct Settings {
  float oil, algae, turb;      // alert levels
  uint32_t intervalMs;
};

static Settings g_set = {OIL_ALERT, ALGAE_ALERT, TURBIDITY_ALERT, MEASURE_INTERVAL_MS};

inline void settingsLoad() {
  Preferences p; p.begin("sentset", true);
  g_set.oil = p.getFloat("oil", OIL_ALERT);
  g_set.algae = p.getFloat("alg", ALGAE_ALERT);
  g_set.turb = p.getFloat("turb", TURBIDITY_ALERT);
  g_set.intervalMs = p.getULong("ivl", MEASURE_INTERVAL_MS);
  p.end();
  if (g_set.intervalMs < 5000) g_set.intervalMs = 5000;
}

inline void settingsSave() {
  Preferences p; p.begin("sentset", false);
  p.putFloat("oil", g_set.oil);
  p.putFloat("alg", g_set.algae);
  p.putFloat("turb", g_set.turb);
  p.putULong("ivl", g_set.intervalMs);
  p.end();
}

inline void settingsReset() {
  g_set = {OIL_ALERT, ALGAE_ALERT, TURBIDITY_ALERT, MEASURE_INTERVAL_MS};
  settingsSave();
}

inline void settingsPrint() {
  Serial.printf("alert levels: oil %.2f  algae %.2f  turbidity %.2f   interval %lu s\n",
                g_set.oil, g_set.algae, g_set.turb, (unsigned long)(g_set.intervalMs / 1000));
}

// "t oil 6.5" / "t algae 2" / "t turb 10" / "t show" / "t reset" / "i 10"
// Returns true if the line was a settings command.
inline bool settingsCommand(const String& line) {
  if (line.startsWith("t ")) {
    String rest = line.substring(2); rest.trim();
    if (rest == "show") { settingsPrint(); return true; }
    if (rest == "reset") { settingsReset(); Serial.println(F("[settings] back to defaults")); settingsPrint(); return true; }
    int sp = rest.indexOf(' ');
    if (sp < 0) { Serial.println(F("[settings] use: t oil 6.5  |  t algae 2  |  t turb 10  |  t show  |  t reset")); return true; }
    String what = rest.substring(0, sp); float v = rest.substring(sp + 1).toFloat();
    if (v <= 0) { Serial.println(F("[settings] the level must be a number above 0")); return true; }
    if (what == "oil") g_set.oil = v;
    else if (what == "algae" || what == "alg") g_set.algae = v;
    else if (what == "turb" || what == "turbidity") g_set.turb = v;
    else { Serial.println(F("[settings] unknown: use oil, algae or turb")); return true; }
    settingsSave(); settingsPrint();
    return true;
  }
  if (line.startsWith("i ")) {
    long s = line.substring(2).toInt();
    if (s < 5 || s > 86400) { Serial.println(F("[settings] interval: 5 to 86400 seconds")); return true; }
    g_set.intervalMs = (uint32_t)s * 1000UL; settingsSave(); settingsPrint();
    return true;
  }
  return false;
}
