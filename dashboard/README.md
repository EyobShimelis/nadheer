# Nadheer dashboard

A map of the buoys, live charts of oil, algae and turbidity, and an alert list with English and Arabic summaries. It's plain HTML and JavaScript with no build step, and the map and database libraries are included in `vendor/`, so it doesn't depend on outside CDNs.

## Try it now (demo mode)
Double-click `index.html`. With no Supabase details in `config.js`, it runs **three simulated buoys in the browser**. About 25 seconds after opening, an oil slick drifts past them; press **Simulate oil spill** to replay it. The map background needs internet; everything else works offline.

## Connect your real data
1. Supabase → **Project Settings → API**: copy the **Project URL** and the **anon / publishable key**.
2. Paste them into `config.js`.
3. Open `index.html` again. The orange dot changes to a green **Live** dot, and new readings appear as they arrive.

The anon key is designed to be public. The database rules only let it **read**. Never put the `service_role` / secret key in the dashboard.

Add `?demo=1` to the address to force demo mode, which is useful as a backup during a presentation.

## Put it online (free)
- **GitHub Pages:** repo → Settings → Pages → deploy from your branch, folder `/dashboard`. If Pages only offers the root folder, copy the dashboard files to a `docs/` folder and pick that.
- **Netlify Drop:** drag the `dashboard` folder onto app.netlify.com/drop.

## What's on the screen
| Part | Shows |
|---|---|
| Top numbers | buoys online, open alerts, time of the last reading |
| Map | each buoy: green = normal, red pulsing = alert, grey = offline (silent 15+ min), amber = needs a clean-water baseline |
| Readings | the selected buoy's last 150 readings, with the red dashed **alert level** and red dots above it. Hover for exact values; **Show data table** lists the numbers. |
| Alerts | open alerts first, with severity, summary and peak; resolved alerts below |
| Buoys | latest values, water temperature, battery, last seen, and a purple badge if a satellite cue is active. Click one to see its charts. |
| Buoy health (v0.7) | the selected buoy's battery, box humidity and box temperature, each with its warning line |

- **Language:** the **عربي / English** button switches the whole page, including right-to-left layout and the alert summaries.
- **Show simulated buoys:** hides or shows buoys whose ID starts with `sim-`.
- **Phones:** alerts come first, then the map and charts.

## New in v0.7

| Feature | What it does | Needs |
|---|---|---|
| **Buoy health charts** | Battery voltage (line at 3.45 V = low battery), humidity inside the box (line at 85 % = leak warning) and box temperature (line at 45 °C = too hot to charge). Same limits as the firmware's `config.h`. | Migration 0002 |
| **Satellite cue badge** | When the `cue` function has told a buoy to measure faster because a satellite slick was seen nearby, the buoy card shows "Satellite cue: measuring faster · every 1 min · 3 h left" and the map marker gets a spinning dashed ring. | Migration 0003, `cue` function run on a schedule |
| **Report a sheen** | Anyone can report an oil sheen, dead fish, discoloured water, a smell or something else: tap the map (or use the phone's location), choose the type, add a note, send. No account. Reports show on the map for 7 days, marked "not verified". The database removes phone numbers and e-mails from the note, rounds the position to about 100 m and limits the rate (30 reports per 10 minutes). | Migration 0003 |
| **Drift estimate** | For each open **oil** alert: which way the oil is likely to drift, and whether it may reach an intake, beach or reserve within 48 h ("may reach Al Mirfa beach and port: about 3 h"). A dashed red line on the map shows the 6, 12 and 24 h positions. | Nothing (uses free Open-Meteo data in the browser) |

If migration 0003 has not been run, the cue badges, the report button and the reports layer simply stay hidden.
Everything else works as before.

### How the drift estimate works (and its limits)

`drift.js` uses the standard rule of thumb for oil on the sea surface:

> oil drift = surface current + 3 % of the wind speed, downwind

- Wind (10 m) comes from the free **Open-Meteo forecast API**. Surface current comes from the free **Open-Meteo marine API**, where the direction is the way the current flows *to*. Both are free for non-commercial use and need no key.
- If they can't be reached, typical December values are used, and the dashboard says so: Shamal wind 6 m/s from the north-west, 0.1 m/s current to the east.
- A site counts as "may reach" if the straight drift path passes within **3 km** of it within **48 h**.
- It is a **rough first guess**, labelled as one on screen. It assumes a straight line, ignores tides, the coastline and oil spreading, and keeps conditions constant. Real response planning should use a proper drift model (e.g. OpenDrift / NOAA GNOME) with real current data.
- **Places checked:** Mirfa and Shuweihat water and power plant intakes (positions from the Global Energy Monitor plant tracker), Jebel Dhanna beach, Al Mirfa beach and port, Marawah marine reserve, Sir Bani Yas, Delma and Al Sila (approximate). Change the list with `window.CS_CONFIG.DRIFT_SITES` in `config.js`.
- **Tests:** `node test/drift_test.mjs` (14 checks; also run on GitHub).

## New in v0.9

- **"Looks like ..."**: each buoy card and each open alert show what the buoy's own classifier thinks is glowing ("Looks like engine oil · 91 %"; "unsure" below 60 %), coloured by kind. Needs migration 0004 and a trained model on the buoy (`tools/train_classifier.py`). In demo mode the answers are simulated.
- Alert summaries now always come from the built-in English + Arabic template (no AI service).

## Files

- `index.html`, `styles.css`: page and styles.
- `app.js`: data loading, live updates, map, alerts, charts, report form, drift display.
- `drift.js`: drift maths plus the Open-Meteo fetch. Pure functions, also runs in Node for the tests.
- `chart.js`: small SVG line chart with alert line and hover tooltip.
- `demo.js`: in-browser simulated buoys, alerts, a satellite cue and public reports (same rules as the database).
- `i18n.js`: all English and Arabic text.
- `config.js`: Supabase URL and anon key (the anon key is meant to be public; never put the service_role key here).
- `vendor/`: Leaflet and supabase-js, bundled so the page works offline from disk.
