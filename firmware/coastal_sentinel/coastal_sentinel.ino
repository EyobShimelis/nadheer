// =============================================================
//  Coastal Sentinel (حارس الساحل) — buoy firmware v0.3
//  ESP32-S3 DevKitC-1  +  AS7341 (or TCS34725 stand-in)
//
//  Every cycle:
//   1. lights off, pulse the UV and IR LEDs, read the light sensor
//   2. subtract LED-off from LED-on, then the clean-water baseline
//   3. add GPS, water temperature, box humidity (leak), battery
//   4. send as JSON (or keep it if Wi-Fi is down)
//   5. (v0.3) if the server answers with a satellite "cue" (a slick was seen
//      near this buoy from space), measure more often for a while
//
//  Serial Monitor (115200, "Newline") commands:
//   m  measure now          b  clean-water baseline     c  clear baseline
//   s  status               v  CSV log on/off (jar tests: copy into a .csv)
//   n <label>  note for the next readings, e.g.  n spirulina 2 pinches
//   t oil 6.5 | t algae 2 | t turb 10 | t show | t reset   alert levels
//   i 30   seconds between readings          h  help
//  BOOT button held 2 s = clean-water baseline
// =============================================================
#include <ArduinoJson.h>
#include <esp_task_wdt.h>
#include <esp_sleep.h>
#include "config.h"
#include "sentinel_math.h"
#include "settings.h"
#include "optics.h"
#include "classifier.h"      // (v0.9) on-buoy "what is glowing?" model
#include "aux_sensors.h"
#include "net.h"

static uint32_t g_lastMeasure = 0;
static uint32_t g_seq = 0;
static bool     g_firstDone = false;
static bool     g_csv = false;
static String   g_note = "";
static int      g_cOil = 0, g_cAlg = 0, g_cTurb = 0;    // readings in a row above the level
static String   g_line = "";
static uint32_t g_cueUntil = 0;                          // millis() when the cue ends (always-on mode)
static String   g_cueReason = "";

// ---------- helpers ----------
static void printHelp() {
  Serial.println(F("\nCommands (Serial Monitor set to 115200 and \"Newline\"):"));
  Serial.println(F("  m  measure now            b  clean-water baseline    c  clear baseline"));
  Serial.println(F("  s  status                 v  CSV log on/off (for the jar tests)"));
  Serial.println(F("  n <label>   label the next readings, e.g.  n oil 1 drop"));
  Serial.println(F("  t oil 6.5 | t algae 2 | t turb 10 | t show | t reset   (alert levels)"));
  Serial.println(F("  i 30        seconds between readings"));
  Serial.println(F("BOOT button held 2 s = clean-water baseline\n"));
}

static void baselineProgress(int i, int n) {
  Serial.printf("[baseline] reading %d of %d\n", i, n);
}

// ---------- satellite cue (v0.3) ----------
static void cueSet(uint32_t ivlS, uint32_t minutes) {
  if (ivlS == 0 || minutes == 0) { g_rtcCueMs = 0; g_rtcCueLeftS = 0; g_cueReason = ""; return; }
  if (ivlS < CUE_MIN_INTERVAL_S) ivlS = CUE_MIN_INTERVAL_S;
  if (minutes > CUE_MAX_MINUTES) minutes = CUE_MAX_MINUTES;
  g_rtcCueMs = ivlS * 1000UL;
  g_rtcCueLeftS = minutes * 60UL;
  g_cueUntil = millis() + minutes * 60000UL;
}

static uint32_t cueMs() {
  if (g_rtcCueLeftS == 0) return 0;
  if (!DEEP_SLEEP_BETWEEN && (int32_t)(millis() - g_cueUntil) >= 0) {
    Serial.println(F("[cue] finished, back to the normal interval"));
    cueSet(0, 0);
    return 0;
  }
  return g_rtcCueMs;
}

// Read the server's answer to the last reading. Only a "cue" object is used; anything else is ignored.
static void applyReply() {
  if (!g_lastReply.length()) return;
  JsonDocument d;
  DeserializationError e = deserializeJson(d, g_lastReply);
  g_lastReply = "";
  if (e) return;
  JsonObject c = d["cue"];
  if (!c.isNull()) {
    bool was = cueMs() > 0;
    cueSet(c["interval_s"] | 0, c["minutes"] | 0);
    g_cueReason = String((const char*)(c["reason"] | "satellite slick nearby")).substring(0, 60);
    if (!was && cueMs()) Serial.printf("[cue] %s: measuring every %lu s for %lu min\n", g_cueReason.c_str(),
                                       (unsigned long)(g_rtcCueMs / 1000), (unsigned long)(g_rtcCueLeftS / 60));
  } else if (cueMs()) {
    Serial.println(F("[cue] ended by the server"));
    cueSet(0, 0);
  }
}

static void doBaseline() {
  Serial.println(F("\n[baseline] Keep the buoy over CLEAN water and keep it still..."));
  statusSet(ST_BASELINE);
  statusQuiet(true);
  bool ok = opticsRunBaseline(baselineProgress);
  statusQuiet(false);
  if (ok) {
    Serial.printf("[baseline] saved. oil=%.2f algae=%.2f turbidity=%.2f\n", g_base.oil, g_base.algae, g_base.turb);
    statusSet(ST_OK);
  } else {
    Serial.println(F("[baseline] FAILED: no light sensor found."));
    statusSet(ST_ERROR);
  }
}

static void printStatus() {
  Serial.println(F("\n----- status -----"));
  Serial.printf("device %s  fw %s\n", DEVICE_ID, FW_VERSION);
  Serial.printf("sensor %s  gain %.1fx   LEDs: UV%s + IR\n", opticsSensorName(), gainFactor(), HAS_BLUE_LED ? " + blue" : "");
  Serial.printf("baseline %s (oil %.2f, algae %.2f, turb %.2f)\n",
                g_base.valid ? "SET" : "NOT SET", g_base.oil, g_base.algae, g_base.turb);
  settingsPrint();
  Serial.printf("wifi %s  %s  rssi %d\n", wifiConfigured() ? WIFI_SSID : "(not set in secrets.h)",
                netUp() ? "connected" : "not connected", netUp() ? WiFi.RSSI() : 0);
  Serial.printf("backend %s  sent %lu  failed %lu  waiting %d\n",
                netConfigured() ? "set" : "(not set - printing only)", (unsigned long)g_sentOk, (unsigned long)g_sentFail, g_qCount);
  Serial.printf("gps %s  sats %d\n", gpsHasFix() ? "FIX" : (gpsSeenData() ? "no fix yet" : "no data (check wiring)"),
                g_gps.satellites.isValid() ? (int)g_gps.satellites.value() : 0);
  float t; Serial.printf("water temp %s\n", tempRead(t) ? String(t, 2).c_str() : "not found");
  float rh, bt;
  if (boxRead(rh, bt)) Serial.printf("box %.0f %%RH %.1f C %s%s\n", rh, bt, boxLeak() ? "<< LEAK? " : "",
                                     sm_boxHot(bt, BOX_HOT_C) ? "<< TOO HOT TO CHARGE" : "");
  else Serial.println(F("box humidity: DHT22 not found"));
  float v; Serial.printf("battery %s\n", batteryRead(v) ? (String(v, 2) + " V").c_str() : "not connected (USB power)");
  if (cueMs()) Serial.printf("satellite cue: every %lu s, %lu min left (%s)\n", (unsigned long)(g_rtcCueMs / 1000),
                             (unsigned long)(g_rtcCueLeftS / 60), g_cueReason.c_str());
  if (g_note.length()) Serial.printf("note \"%s\"\n", g_note.c_str());
  Serial.println(F("------------------\n"));
}

static void addSpectrum(JsonArray a, const Spectrum& s) {
  for (int i = 0; i < g_nCh; i++) a.add(roundf(s.ch[i] * 100) / 100.0f);
}

// compact copy of a reading (no raw spectra) for RTC memory in deep-sleep mode
static String compactReading(const String& full) {
  JsonDocument d;
  if (deserializeJson(d, full)) return String();
  d.remove("raw");
  String s; serializeJson(d, s);
  return s;
}

static void printCsvHeader() {
  Serial.print(F("CSV,ms,seq,note,oil,algae,turb,oil_raw,algae_raw,turb_raw,gain,ambient,saturated,water_c"));
  for (int i = 0; i < g_nCh; i++) Serial.printf(",uv%d", i);
  for (int i = 0; i < g_nCh; i++) Serial.printf(",ir%d", i);
  Serial.println();
}

static void printCsv(const OpticalResult& r, bool hasTemp, float tempC) {
  Serial.printf("CSV,%lu,%lu,\"%s\",%.3f,%.3f,%.3f,%.3f,%.3f,%.3f,%.1f,%.3f,%d,", (unsigned long)millis(), (unsigned long)g_seq,
                g_note.c_str(), r.oil, r.algae, r.turbidity, r.oilRaw, r.algaeRaw, r.turbRaw, r.gain, r.ambient, r.saturated ? 1 : 0);
  if (hasTemp) Serial.printf("%.2f", tempC);
  for (int i = 0; i < g_nCh; i++) Serial.printf(",%.3f", r.uv.ch[i]);
  for (int i = 0; i < g_nCh; i++) Serial.printf(",%.3f", r.ir.ch[i]);
  Serial.println();
}

// ---------- one full measurement ----------
static void measureAndSend() {
  OpticalResult r;
  statusQuiet(true);                       // no stray light from the ring while measuring
  bool okOptics = opticsMeasure(r);
  statusQuiet(false);

  float tempC, battV, rh, boxT;
  bool hasTemp = tempRead(tempC);
  bool hasBatt = batteryRead(battV);
  bool hasBox = boxRead(rh, boxT);
  bool leak = hasBox && boxLeak();
  gpsPoll();

  bool usable = okOptics && g_base.valid;
  g_cOil  = usable ? sm_confirm(g_cOil, r.oil, g_set.oil) : 0;
  g_cAlg  = usable ? sm_confirm(g_cAlg, r.algae, g_set.algae) : 0;
  g_cTurb = usable ? sm_confirm(g_cTurb, r.turbidity, g_set.turb) : 0;
  bool oilAlert = g_cOil >= ALERT_CONFIRM, algaeAlert = g_cAlg >= ALERT_CONFIRM, turbAlert = g_cTurb >= ALERT_CONFIRM;

  g_seq++;
  g_rtcSeq = g_seq;
  JsonDocument doc;
  doc["device_id"] = DEVICE_ID;
  doc["fw"]        = FW_VERSION;
  doc["seq"]       = g_seq;
  doc["uptime_s"]  = millis() / 1000;
  doc["sensor"]    = opticsSensorName();
  doc["baseline_set"] = g_base.valid;

  if (okOptics) {
    doc["oil_index"]       = roundf(r.oil * 100) / 100.0f;
    doc["algae_index"]     = roundf(r.algae * 100) / 100.0f;
    doc["turbidity_index"] = roundf(r.turbidity * 100) / 100.0f;
    doc["gain"]            = r.gain;
    doc["saturated"]       = r.saturated;
    doc["ambient"]         = roundf(r.ambient * 1000) / 1000.0f;
    JsonObject raw = doc["raw"].to<JsonObject>();
    addSpectrum(raw["uv"].to<JsonArray>(), r.uv);
    if (HAS_BLUE_LED) addSpectrum(raw["blue"].to<JsonArray>(), r.blue);
    addSpectrum(raw["ir"].to<JsonArray>(), r.ir);
    // (v0.9) what the glow looks like, from the model trained on our jar tests (nothing sent until one is trained)
    float classP = 0;
    int cls = nadheer_classify(r.uv.ch, r.ir.ch, g_nCh, &classP);
    if (cls >= 0) {
#if NADHEER_HAS_MODEL
      doc["class"]       = NM_LABELS[cls];
      doc["class_kind"]  = NM_KINDS[cls];
      doc["class_p"]     = roundf(classP * 100) / 100.0f;
      doc["class_model"] = NM_MODEL_NAME;
      Serial.printf("[class] looks like %s (%s), p=%.2f%s\n", NM_LABELS[cls], NM_KINDS[cls], classP,
                    classP < NM_UNSURE_BELOW ? "  (unsure)" : "");
#endif
    }
  } else {
    doc["oil_index"] = nullptr; doc["algae_index"] = nullptr; doc["turbidity_index"] = nullptr;
  }

  // Raw "above the level" flags; the backend makes the real alert decisions.
  JsonArray alerts = doc["alerts"].to<JsonArray>();
  if (usable && r.oil > g_set.oil) alerts.add("oil");
  if (usable && r.algae > g_set.algae) alerts.add("algae");
  if (usable && r.turbidity > g_set.turb) alerts.add("turbidity");

  if (gpsHasFix()) {
    doc["lat"] = g_gps.location.lat();
    doc["lon"] = g_gps.location.lng();
    doc["gps_sats"] = g_gps.satellites.value();
  } else { doc["lat"] = nullptr; doc["lon"] = nullptr; }
  if (hasTemp) doc["water_temp_c"] = roundf(tempC * 100) / 100.0f; else doc["water_temp_c"] = nullptr;
  if (hasBatt) { doc["battery_v"] = roundf(battV * 100) / 100.0f; doc["battery_pct"] = batteryPercent(battV); }
  else { doc["battery_v"] = nullptr; }
  if (hasBox) { doc["box_rh"] = roundf(rh * 10) / 10.0f; doc["box_temp_c"] = roundf(boxT * 10) / 10.0f; doc["leak"] = leak;
                doc["box_hot"] = sm_boxHot(boxT, BOX_HOT_C); }
  if (g_note.length()) doc["note"] = g_note;
  doc["rssi"] = netUp() ? WiFi.RSSI() : 0;

  String json;
  serializeJson(doc, json);

  // Human-readable line for the Serial Monitor
  if (okOptics) {
    Serial.printf("#%lu  oil %7.2f  algae %7.2f  turb %7.2f  %s%s%s%s%s%s%s%s\n", (unsigned long)g_seq, r.oil, r.algae, r.turbidity,
                  g_base.valid ? "" : "(NO BASELINE) ", r.saturated ? "(SATURATED) " : "",
                  r.ambientHigh ? "(TOO MUCH LIGHT: check hood/lid) " : "",
                  oilAlert ? "** OIL ** " : "", algaeAlert ? "** ALGAE ** " : "", turbAlert ? "** MUDDY ** " : "",
                  leak ? "** LEAK? ** " : "", (hasBox && sm_boxHot(boxT, BOX_HOT_C)) ? "** BOX HOT **" : "");
    if (g_csv) printCsv(r, hasTemp, tempC);
  } else {
    Serial.println(F("[optics] no light sensor found - check wiring (SDA=8, SCL=9, 3V3, GND)"));
  }
  if (!g_csv) Serial.println(json);

  queuePush(json);
  if (netConfigured() && netUp()) { statusSet(ST_SENDING); queueFlush(); applyReply(); }

  // status light
  if (leak)                              statusSet(ST_LEAK);
  else if (!okOptics)                    statusSet(ST_ERROR);
  else if (oilAlert || algaeAlert)       statusSet(ST_ALERT);
  else if (!g_base.valid)                statusSet(ST_NO_BASELINE);
  else if (wifiConfigured() && !netUp()) statusSet(ST_NO_WIFI);
  else                                   statusSet(ST_OK);
}

// ---------- BOOT button: hold 2 s ----------
static void checkButton() {
  static uint32_t pressedAt = 0;
  bool down = digitalRead(PIN_BUTTON) == LOW;
  if (down && pressedAt == 0) pressedAt = millis();
  if (!down) pressedAt = 0;
  if (down && pressedAt && millis() - pressedAt > 2000) {
    pressedAt = 0;
    doBaseline();
    while (digitalRead(PIN_BUTTON) == LOW) { delay(10); esp_task_wdt_reset(); }
  }
}

static void handleLine(String line) {
  line.trim();
  if (line.length() == 0) return;
  if (settingsCommand(line)) return;
  if (line.startsWith("n ")) { g_note = line.substring(2); g_note.trim(); g_note.replace("\"", "'"); Serial.printf("[note] \"%s\"\n", g_note.c_str()); return; }
  if (line == "n") { g_note = ""; Serial.println(F("[note] cleared")); return; }
  switch (line[0]) {
    case 'm': measureAndSend(); g_lastMeasure = millis(); break;
    case 'b': doBaseline(); break;
    case 'c': baselineClear(); Serial.println(F("[baseline] cleared")); break;
    case 's': printStatus(); break;
    case 'v': g_csv = !g_csv; Serial.printf("[csv] %s\n", g_csv ? "ON - copy the CSV lines into a file" : "off");
              if (g_csv) printCsvHeader(); break;
    case 'h': case '?': printHelp(); break;
    default: Serial.println(F("? unknown command, type h for help")); break;
  }
}

static void checkSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') { if (g_line.length()) { handleLine(g_line); g_line = ""; } }
    else if (g_line.length() < 80) g_line += c;
  }
  // single-letter commands typed without a line ending still work after a short pause
  static uint32_t lastChar = 0;
  if (g_line.length() == 1 && Serial.available() == 0) {
    if (lastChar == 0) lastChar = millis();
    if (millis() - lastChar > 400) { handleLine(g_line); g_line = ""; lastChar = 0; }
  } else lastChar = 0;
}

static void goToSleep(uint32_t seconds) {
  Serial.printf("[power] sleeping %lu s\n", (unsigned long)seconds);
  Serial.flush();
  queueToRtc(compactReading);
  ledsAllOff();
  statusQuiet(true);
  if (PIN_AUX_POWER >= 0) digitalWrite(PIN_AUX_POWER, LOW);   // ring + GPS off while asleep
  esp_sleep_enable_timer_wakeup((uint64_t)seconds * 1000000ULL);
  esp_deep_sleep_start();
}

// ---------- Arduino ----------
void setup() {
  // LEDs off before anything else (MOSFET gates float at power-on)
  pinMode(PIN_LED_UV, OUTPUT); pinMode(PIN_LED_BLUE, OUTPUT); pinMode(PIN_LED_IR, OUTPUT);
  digitalWrite(PIN_LED_UV, LOW); digitalWrite(PIN_LED_BLUE, LOW); digitalWrite(PIN_LED_IR, LOW);

  if (PIN_AUX_POWER >= 0) { pinMode(PIN_AUX_POWER, OUTPUT); digitalWrite(PIN_AUX_POWER, HIGH); }   // ring + GPS on

  Serial.begin(115200);
  delay(1500);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  statusBegin(); statusSet(ST_BOOT);

  esp_task_wdt_config_t wdt = {WATCHDOG_S * 1000, 0, true};
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(NULL);

  bool woke = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER;
  if (woke) { g_seq = g_rtcSeq; queueFromRtc(); }

  Serial.println(F("\n=== Coastal Sentinel v" FW_VERSION " ==="));
#ifdef USING_EXAMPLE_SECRETS
  Serial.println(F("[setup] secrets.h not found - using the example. Wi-Fi and sending are OFF."));
#endif
  settingsLoad();
  bool okOptics = opticsBegin();
  Serial.printf("[setup] light sensor: %s\n", okOptics ? opticsSensorName() : "NOT FOUND (check wiring)");
  if (!okOptics) statusSet(ST_ERROR);
  gpsBegin();
  tempBegin();
  boxBegin();
  Serial.printf("[setup] water temp sensor: %s\n", g_dsFound ? "found" : "not found");
  netBegin();
  Serial.printf("[setup] baseline: %s\n", g_base.valid ? "loaded" : "not set - press b over clean water");
  settingsPrint();
  if (!woke) printHelp();

  if (DEEP_SLEEP_BETWEEN) {
    // wake -> measure -> send -> sleep
    netWait(12000);
    gpsPoll();
    measureAndSend();
    float v; bool hb = batteryRead(v);
    uint32_t ivl = sm_apply_cue(sm_interval(v, hb, g_set.intervalMs, BATT_LOW_V, BATT_CRITICAL_V),
                                g_set.intervalMs, cueMs(), CUE_MIN_INTERVAL_S * 1000UL);
    uint32_t sleepS = ivl == 0 ? CRITICAL_SLEEP_S : ivl / 1000;
    if (g_rtcCueLeftS > sleepS) g_rtcCueLeftS -= sleepS; else cueSet(0, 0);   // cue time passes while asleep
    goToSleep(sleepS);
  }
}

void loop() {
  esp_task_wdt_reset();
  gpsPoll();
  checkButton();
  checkSerial();
  netLoop();
  statusTick();

  static uint32_t lastBatt = 0; static float v = 0; static bool hb = false;
  if (lastBatt == 0 || millis() - lastBatt > 5000) { hb = batteryRead(v); lastBatt = millis(); }
  uint32_t ivl = sm_apply_cue(sm_interval(v, hb, g_set.intervalMs, BATT_LOW_V, BATT_CRITICAL_V),
                              g_set.intervalMs, cueMs(), CUE_MIN_INTERVAL_S * 1000UL);
  if (ivl == 0) { Serial.println(F("[power] battery critical")); goToSleep(CRITICAL_SLEEP_S); }

  if (!g_firstDone || millis() - g_lastMeasure >= ivl) {
    g_firstDone = true;
    g_lastMeasure = millis();
    measureAndSend();
  }
  delay(10);
}
