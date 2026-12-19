# Nadheer (نذير): guide for the judges

**Nadheer** ("the warner") is a low-cost solar buoy that detects **oil sheens and algal blooms** on the sea surface and warns water intakes, beaches and fishermen within minutes, in **Arabic and English**. It is built for the Al Dhafra coast.

| Try it | Link |
|---|---|
| Project page with the interactive 3D design | https://eyobshimelis.github.io/nadheer/ |
| Live dashboard (demo mode, press **Simulate oil spill**) | https://eyobshimelis.github.io/nadheer/dashboard/ |
| Automatic tests | the **Actions** tab of this repository |

> **Honest status.** The software runs end to end: buoy firmware → cloud → dashboard → Telegram alert. It is tested automatically and with simulated buoys, and the Telegram bot posts to our alert group. The physical buoy is being assembled from printed and bought parts. Results marked *simulated* or *calculated* are not field measurements.

---

## 1. Hardware

<!-- Add your photos and video here before submitting: e.g. ![Buoy](media/buoy.jpg) -->

- The 3D design (CAD v2.2c) can be rotated and taken apart on the project page.
- Parts: ESP32-S3, AS7341 8-channel colour sensor (TCS34725 as backup), 365 nm UV LED and 850 nm IR LED (3 W), DS18B20 sea temperature, DHT22 box humidity, NEO-6M GPS, 6 V 2 W solar panel, TP4056 charger, MT3608 5 V boost, 18650 cells, IP67 box, PETG prints, pool noodles.

---

## 2. How it works

### 2.1 The measurement

Oil and algae both **glow** under ultraviolet light, but in different colours. Oil glows blue-green (about 445–515 nm). Algae chlorophyll glows deep red (680 nm). Nadheer sits in a dark printed hood and looks **down at the water from 45 mm above it**, through a sapphire window, so the optics never touch the sea.

```mermaid
flowchart LR
    A["UV LED 365 nm flashes<br/>a few ms"] --> B["Colour sensor reads<br/>8 colours + NIR"]
    B --> C["LED off: read again"]
    C --> D["On minus off<br/>(sunlight cancels)"]
    D --> E["Minus the clean-water baseline"]
    E --> F["Oil index<br/>(445-515 nm)"]
    E --> G["Algae index<br/>(680 nm)"]
    H["IR LED 850 nm"] --> I["Mud index<br/>(NIR scatter)"]
    E --> J["On-buoy classifier:<br/>'engine oil 0.91'"]
```

Each LED is pulsed **4 times, interleaved on/off**, with automatic sensor gain. The difference cancels sunlight and the sensor's dark signal. A clean-water baseline, saved on the buoy, removes the glow of the water and windows themselves.

### 2.2 The data flow

```mermaid
flowchart LR
    subgraph BUOY["Buoy (ESP32-S3, firmware 0.4.0)"]
        S["Sensors<br/>colour, UV/IR LEDs,<br/>temperature, humidity,<br/>GPS, battery"] --> FW["Firmware<br/>measure, classify,<br/>queue if offline"]
    end
    FW -- "HTTPS POST JSON<br/>+ x-device-key" --> ING
    subgraph CLOUD["Cloud (Supabase)"]
        ING["ingest function<br/>validate, store"] --> DB[("PostgreSQL<br/>readings, alerts,<br/>buoys, cues, reports")]
        ING -- "new alert" --> SUM["Template summary<br/>English + Arabic"]
        SUM --> TG["Telegram bot"]
        CUE["cue function"] --> DB
        ING -- "reply: measure faster?" --> FW
    end
    SAT["SkyTruth Cerulean<br/>satellite slicks"] --> CUE
    DB -- "read-only key<br/>+ realtime" --> DASH["Web dashboard<br/>map, alerts, charts"]
    WX["Open-Meteo<br/>wind + current"] --> DASH
    PUB["Public: 'Report a sheen'"] --> DB
    TG --> PEOPLE["Security / plant / fishermen<br/>phone alert"]
    DASH --> PEOPLE
```

1. Every few minutes (faster during a satellite cue), the buoy measures and sends one JSON reading over Wi-Fi. If Wi-Fi drops, up to 40 readings wait in a queue.
2. The **ingest** function checks the buoy's key (stored only as a SHA-256 hash), validates every field and calls `ingest_reading()` in the database.
3. The database stores the reading and **opens, extends or closes an alert**. An alert opens when an index goes over its alert level, and closes after 3 clean readings. Severity is low under 2×, medium under 4×, and high from 4× the level.
4. When an alert opens, a **template** writes a short English and Arabic message, which is saved and sent to the **Telegram group**. No outside AI service is involved.
5. The **dashboard** reads everything with a public, read-only key and updates live: map, alerts, charts, buoy health, drift estimate and public reports.
6. The **cue** function checks satellite slick detections. If one is near a buoy, the next reply tells that buoy to measure every minute for a few hours.

### 2.3 The data structure

One reading, as the buoy sends it (shortened):

```json
{ "device_id": "nadheer-01", "fw": "0.4.0", "seq": 1842, "sensor": "AS7341",
  "oil_index": 9.5, "algae_index": 0.3, "turbidity_index": 0.2, "alerts": ["oil"],
  "water_temp_c": 24.6, "box_rh": 41, "box_temp_c": 31, "leak": false,
  "battery_v": 3.95, "battery_pct": 72, "lat": 24.142, "lon": 53.445,
  "class": "engine oil", "class_kind": "oil", "class_p": 0.91,
  "raw": { "uv": [/* 10 channels */], "ir": [/* 10 channels */] } }
```

| Table / view | What it holds | Who can write |
|---|---|---|
| `buoys` | name (EN/AR), site, home and last position, last seen | SQL editor only (`register_buoy`) |
| `device_keys` | **SHA-256 hash** of each buoy's key | nobody can read it |
| `readings` | every reading: indices, temperature, battery, box health, spectra (`raw`), classifier answer | only `ingest_reading()` (service role) |
| `alerts` | kind, severity, start/end, peak, English + Arabic summary | only the database functions |
| `alert_thresholds` | alert levels (oil 5, algae 3, mud 8) | admin |
| `buoy_cues` | satellite cue per buoy: interval, expiry, reason, distance | only `set_cue()` (cue function) |
| `sheen_reports` | public reports: kind, rounded position, cleaned note | only `submit_report()` (rate-limited) |
| `buoy_status` (view) | latest state of each buoy for the dashboard | read-only |

Row-level security: the public key can **only read**. Every write goes through a checked database function.

---

## 3. Technical notes: how the code works and how to run it

### 3.1 Repository map

| Folder | What it is |
|---|---|
| `firmware/coastal_sentinel/` | Arduino firmware for the ESP32-S3. `optics.h` (LED pulsing, spectra), `sentinel_math.h` (indices, alarms, cue logic), `net.h` (HTTPS, queue), `classifier.h` + `classifier_model.h` (on-buoy AI), `config.h` (pins, alert levels), `secrets.example.h` |
| `firmware/tests/host/` | the same maths compiled and tested on a laptop (`test_math.cpp`, `test_classifier.cpp`) |
| `supabase/migrations/` | database: `0001` tables + security, `0002` box health, `0003` satellite cues + public reports, `0004` classifier columns |
| `supabase/functions/` | `ingest` (readings, alerts, Telegram), `cue` (satellite cue), `slicks` (Cerulean proxy), each with Deno tests |
| `dashboard/` | static web app (HTML/JS, no build step): `app.js`, `drift.js`, `chart.js`, `demo.js`, `i18n.js` |
| `tools/` | simulator, test sender, jar-test analysis, glow classifier trainer, fingerprint library, power budget, threshold sync check |
| `test/` | SQL security and feature tests, drift tests, browser test scripts |
| `docs/` | novelty notes, safety and risks |
| `.github/workflows/ci.yml` | runs all tests on every upload |

### 3.2 Run it

**Nothing to install:** open the dashboard link and press **Simulate oil spill**. Three simulated buoys run in the browser with the same alert rules as the database. You can switch to Arabic, open a buoy's charts, see the drift estimate and try "Report a sheen".

**On a laptop (Node 18+, Python 3 + numpy, a C++ compiler):**

```bash
node test/drift_test.mjs                                    # drift maths, 14 checks
node tools/simulator.mjs --scenario demo --dry-run          # simulated buoys, prints readings
node tools/check_sync.mjs                                   # alert levels match everywhere
python3 tools/train_classifier.py tools/example_jar_log.csv --out /tmp/model   # classifier on the (synthetic) example log
g++ -std=c++17 -Ifirmware/coastal_sentinel firmware/tests/host/test_math.cpp -o t && ./t
deno test --allow-all supabase/functions/                   # backend tests (35)
```

**The full system with your own accounts** (free Supabase project and Telegram bot):

1. Run `supabase/migrations/0001`–`0004` in the Supabase SQL editor.
2. Register a buoy: `select register_buoy('nadheer-01', 'Nadheer prototype', '<long random key>', 'Site', lat, lon, 'نذير 1');`
3. Deploy `supabase/functions/ingest` (index.ts, summary.ts, notify.ts) with JWT verification **off**.
4. Add the secrets `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
5. Send a test reading with `tools/send_test_reading.sh oil` (HTTP 201), and an alert appears in Telegram.
6. Put the project URL and anon key in `dashboard/config.js`, and copy `secrets.example.h` to `secrets.h` (Wi-Fi, ingest URL, key) for the firmware.

Full steps: `supabase/README.md`, `firmware/README.md`, `dashboard/README.md`, `tools/README.md`.

**Firmware:** Arduino IDE with ESP32 core 3.x, board "ESP32S3 Dev Module". Libraries: Adafruit AS7341, Adafruit TCS34725, ArduinoJson 7, TinyGPSPlus, OneWire, DallasTemperature, DHT. Upload `firmware/tests/01_blink`, then `02_i2c_scan`, then the main sketch. Serial Monitor at 115200: `b` saves the clean-water baseline, `v` logs CSV for jar tests, and `n <label>` labels a sample.

### 3.3 Tests that run automatically

| What | Where |
|---|---|
| Firmware maths (indices, alarms, cue, battery) | `firmware/tests/host/test_math.cpp` (52 checks) |
| On-buoy classifier: C gives the same answers as Python | `firmware/tests/host/test_classifier.cpp` |
| Backend (validation, alerts, summaries, Telegram text, cue) | `supabase/functions/**/*.test.ts` (35 tests) |
| Database security (public key cannot write, wrong key refused) | `test/security_test.sql` |
| Cues, public reports (phone and e-mail removed, rate limit), classifier columns (hostile input cleaned) | `test/v06_test.sql`, `test/v09_test.sql` |
| Drift estimate maths | `test/drift_test.mjs` |

---

## 4. Novelty: what is new and where to see it

Professional water-quality buoys and commercial UV-fluorescence oil sensors already exist. Abu Dhabi's environment agency runs about ten real-time buoys, and a professional buoy platform or sonde costs about USD 7,000 each. **What Nadheer adds:**

| # | What is new | Why it matters | Where to see it |
|---|---|---|---|
| 1 | **An oil and algae node for about AED 600**, built from printed parts and off-the-shelf modules | cheap enough for every intake, port and beach, not just a few research sites; built and repaired locally | project page (3D model), parts list above |
| 2 | **It looks down at the surface film from 45 mm above, inside a dark hood.** The optics never touch the water. | a thin sheen floats on top, where submerged probes miss it; windows stay clean, with no fouling | 3D design; oil-flow and ray-tracing checks (oil reaches the sensor in 11–18 s in a 5 cm/s current; sensor view 0% blocked; calculated) |
| 3 | **One UV flash, two answers, plus a mud check:** oil (445–515 nm) and chlorophyll (680 nm) from the same flash; IR scatter so mud is not taken for oil | fewer parts, less power, one sensor | `firmware/coastal_sentinel/optics.h`, `sentinel_math.h` |
| 4 | **Lock-in measurement** with interleaved LED on/off pulses and auto-gain | works in full daylight without a dark room | `optics.h` (pulse loop) |
| 5 | **A small AI on the buoy recognises what is glowing:** a softmax model trained on our own jar tests says "engine oil", "diesel", "algae", "sunscreen", "mud" with a confidence; below 60% it says "unsure" | fewer false alarms (sunscreen is not oil); runs offline, no AI subscription | `tools/train_classifier.py` (honest cross-validated report + chart), `firmware/coastal_sentinel/classifier.h`, `firmware/tests/host/test_classifier.cpp` (C = Python), "Looks like..." on the dashboard |
| 6 | **Satellite tip-and-cue:** a SkyTruth Cerulean slick detected near a buoy makes that buoy measure every minute for a few hours | the satellite sees far but rarely; the buoy confirms on the spot, all the time | `supabase/functions/cue/`, `cueFor()` in `supabase/functions/ingest/index.ts`, `sm_apply_cue` in the firmware, purple badge on the dashboard |
| 7 | **Drift estimate to the places that matter:** "may reach Al Mirfa beach in about 3 h", with a 6/12/24 h path on the map | turns a reading into a decision for intakes and beaches; uses free live wind and current; labelled as a rough estimate | `dashboard/drift.js`, `test/drift_test.mjs` |
| 8 | **Alerts people can act on, in Arabic and English,** sent to a Telegram group with a map link and advice | security, plant staff and fishermen get it on their phones within minutes | `supabase/functions/ingest/summary.ts`, `notify.ts` |
| 9 | **Public sheen reports with privacy built in:** anyone can report; the database removes phone numbers and e-mails, rounds the position and limits the rate | the community becomes extra sensors without leaking personal data | `supabase/migrations/0003_cues_and_reports.sql` (`submit_report`), "Report a sheen" on the dashboard |
| 10 | **Secure by design:** hashed device keys, read-only public access, every input validated and cleaned | a cheap device that is not a weak point | `0001_init.sql`, `0004_glow_classifier.sql`, `test/security_test.sql` |
| 11 | **Self-checks:** box leak alarm (humidity), too-hot-to-charge warning, battery saving, offline queue | it keeps working unattended at sea | `sentinel_math.h`, buoy health charts on the dashboard |

**Limits we are honest about:** it is best for crude, fuel and engine oil, because light diesel and petrol glow mostly below the sensor's range (a 275 nm UV-C channel is the next step). The classifier only knows what it was trained on, and jars are not the sea. The drift estimate is a straight-line rule of thumb, not a full drift model. It uses Wi-Fi today; 4G or LoRa would be needed for remote sites.

---

*Open source under the MIT licence. Tatweer Hackathon Edition 2, Track 1: Environment (Al Dhafra).*
