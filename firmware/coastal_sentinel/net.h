#pragma once
// =============================================================
//  Wi-Fi + sending readings to the backend.
//  If Wi-Fi is down, readings wait in memory (up to OFFLINE_BUFFER)
//  and are sent oldest-first when it comes back. In deep-sleep mode
//  the waiting readings (without the raw spectra) survive the sleep
//  in RTC memory.
// =============================================================
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <esp_task_wdt.h>
#include "config.h"

#if __has_include("secrets.h")
  #include "secrets.h"
#else
  #include "secrets.example.h"
  #define USING_EXAMPLE_SECRETS 1
#endif

static String   g_queue[OFFLINE_BUFFER];
static int      g_qHead = 0, g_qCount = 0;
static uint32_t g_lastWifiTry = 0;
static uint32_t g_sentOk = 0, g_sentFail = 0;

// ---- RTC copy of the queue for deep sleep (compact readings only) ----
#define RTC_Q_N   12
#define RTC_Q_LEN 300
RTC_DATA_ATTR static char     g_rtcQ[RTC_Q_N][RTC_Q_LEN];
RTC_DATA_ATTR static uint8_t  g_rtcCount = 0;
RTC_DATA_ATTR static uint32_t g_rtcSeq = 0;
// (v0.3) satellite cue kept through deep sleep
RTC_DATA_ATTR static uint32_t g_rtcCueMs = 0;
RTC_DATA_ATTR static uint32_t g_rtcCueLeftS = 0;
static String g_lastReply = "";      // body of the last accepted reply (small JSON)

inline bool netConfigured() { return String(INGEST_URL).indexOf("YOUR-PROJECT") < 0; }
inline bool wifiConfigured() { return String(WIFI_SSID).indexOf("your-wifi") < 0; }
inline bool netUp() { return WiFi.status() == WL_CONNECTED; }

inline void netBegin() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (wifiConfigured()) { WiFi.begin(WIFI_SSID, WIFI_PASSWORD); g_lastWifiTry = millis(); }
}

// Wait (up to ms) for Wi-Fi, used in deep-sleep mode right after waking.
inline bool netWait(uint32_t ms) {
  if (!wifiConfigured()) return false;
  uint32_t t0 = millis();
  while (!netUp() && millis() - t0 < ms) { delay(100); esp_task_wdt_reset(); }
  return netUp();
}

inline void netLoop() {
  if (!wifiConfigured() || netUp()) return;
  if (millis() - g_lastWifiTry > 20000) {      // retry every 20 s
    WiFi.disconnect(); WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    g_lastWifiTry = millis();
  }
}

inline void queuePush(const String& json) {
  int tail = (g_qHead + g_qCount) % OFFLINE_BUFFER;
  g_queue[tail] = json;
  if (g_qCount < OFFLINE_BUFFER) g_qCount++;
  else g_qHead = (g_qHead + 1) % OFFLINE_BUFFER;   // full: drop the oldest
}

inline int postOne(const String& json) {
  WiFiClientSecure client;
  // Prototype: encryption is on, but the server certificate isn't checked.
  // The DEVICE_KEY still stops strangers from posting fake readings.
  // TODO before real deployment: pin the server's root certificate.
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  if (!http.begin(client, INGEST_URL)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-device-key", DEVICE_KEY);
  int code = http.POST(json);
  if (code >= 200 && code < 300 && http.getSize() < 1024) {   // -1 = unknown length: read, then check
    String b = http.getString();
    if (b.length() < 1024) g_lastReply = b;
  }
  http.end();
  return code;
}

// Send everything waiting. Returns how many were sent.
inline int queueFlush() {
  if (!netConfigured() || !netUp()) return 0;
  int sent = 0;
  while (g_qCount > 0) {
    esp_task_wdt_reset();
    int code = postOne(g_queue[g_qHead]);
    if (code >= 200 && code < 300) {
      g_queue[g_qHead] = String();
      g_qHead = (g_qHead + 1) % OFFLINE_BUFFER;
      g_qCount--; sent++; g_sentOk++;
    } else if (code == 400 || code == 401 || code == 403) {
      // the server will never accept this one (bad key or bad data): drop it, don't block the rest
      Serial.printf("[net] server refused a reading (HTTP %d) - check DEVICE_KEY. Dropped it.\n", code);
      g_queue[g_qHead] = String();
      g_qHead = (g_qHead + 1) % OFFLINE_BUFFER;
      g_qCount--; g_sentFail++;
    } else {
      g_sentFail++;
      Serial.printf("[net] send failed, HTTP %d. Will retry next cycle.\n", code);
      break;
    }
  }
  return sent;
}

// Deep sleep: copy what is still waiting into RTC memory / back.
inline void queueToRtc(String (*compact)(const String&)) {
  g_rtcCount = 0;
  for (int i = 0; i < g_qCount && g_rtcCount < RTC_Q_N; i++) {
    String c = compact(g_queue[(g_qHead + g_qCount - 1 - i + OFFLINE_BUFFER) % OFFLINE_BUFFER]);  // newest first
    if (c.length() < RTC_Q_LEN) { strncpy(g_rtcQ[g_rtcCount], c.c_str(), RTC_Q_LEN - 1); g_rtcQ[g_rtcCount][RTC_Q_LEN - 1] = 0; g_rtcCount++; }
  }
}
inline void queueFromRtc() {
  for (int i = g_rtcCount - 1; i >= 0; i--) queuePush(String(g_rtcQ[i]));   // oldest first
  g_rtcCount = 0;
}
