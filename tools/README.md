# Tools

## Simulator (`simulator.mjs`)

Pretends to be one or more buoys and sends readings exactly like the real firmware: the same JSON and the same alert thresholds. Every reading is marked `simulated`, so it never mixes with real data. It needs **Node 18 or newer** and nothing to install.

### Scenarios

| Command | What happens |
|---|---|
| `node tools/simulator.mjs` | Calm sea, runs until Ctrl+C |
| `node tools/simulator.mjs --scenario demo` | **About 3 minutes for the video:** calm, then an oil slick drifts past the buoys one after another, then clears. Each alert opens and closes. |
| `node tools/simulator.mjs --scenario oil` | A bigger oil spill, then calm |
| `node tools/simulator.mjs --scenario algae` | An algae bloom grows, then fades |
| `node tools/simulator.mjs --scenario storm` | Mud stirred up (turbidity) |
| `... --dry-run` | Prints readings and sends nothing (no backend needed) |

**Options:**
- `--interval 5`: seconds between readings
- `--count 10`: stop after 10 readings
- `--seed 42`: the same "random" numbers every time, so a demo repeats exactly
- `--verbose`: print the full JSON

### Several buoys on the map

1. In the Supabase SQL Editor, register the simulated buoys (any long keys):
   ```sql
   select public.register_buoy('sim-mirfa',  'Mirfa (sim)',  'PASTE-LONG-KEY-1', 'Mirfa',  24.142, 53.445, 'عوامة المرفأ (محاكاة)');
   select public.register_buoy('sim-ruwais', 'Ruwais (sim)', 'PASTE-LONG-KEY-2', 'Ruwais', 24.152, 52.74,  'عوامة الرويس (محاكاة)');
   select public.register_buoy('sim-sila',   'Sila (sim)',   'PASTE-LONG-KEY-3', 'Sila',   24.055, 51.805, 'عوامة السلع (محاكاة)');
   ```
2. Add this line to `.env`:
   ```
   SIM_BUOYS=sim-mirfa:PASTE-LONG-KEY-1,sim-ruwais:PASTE-LONG-KEY-2,sim-sila:PASTE-LONG-KEY-3
   ```
3. Run `node tools/simulator.mjs --scenario demo --seed 42`.

Without `SIM_BUOYS`, it uses the single `DEVICE_ID` / `DEVICE_KEY` from `.env`.

The positions are approximate points on the Al Dhafra coast, for the map only. The thresholds at the top of the file must match `firmware/coastal_sentinel/config.h`. Change both together after the jar tests.

### Clearing out simulated data
```sql
delete from public.alerts   where buoy_id like 'sim-%';
delete from public.readings where simulated;
```

## `send_test_reading.sh`

Sends one reading (`./tools/send_test_reading.sh` or `./tools/send_test_reading.sh oil`). It's the quickest check that the backend works.

## Glow classifier (`train_classifier.py`): the buoy's "what is glowing?" model

A small machine-learning model (softmax regression) that learns, from **your own jar tests**, to tell
clean water, engine oil, diesel, algae, sunscreen, cooking oil, mud and so on apart, from the shape of the
glow across the sensor's colours, how strong it is and how muddy the water is. It runs **on the buoy**
(`firmware/coastal_sentinel/classifier.h`): no internet, no AI service, no subscription.

1. Jar tests: on the buoy type `v` (CSV log on). Before each sample type `n <label>`, for example
   `n clean`, `n oil 2 drops`, `n diesel 1 drop`, `n sunscreen 1 drop`, `n spirulina 1 pinch`, `n mud 1 tsp`.
   Take 5+ clean readings and 8 to 15 of each substance. Copy the CSV lines into `logs/jar_1.csv`.
2. Train and test:
   ```
   pip install numpy matplotlib
   python3 tools/train_classifier.py logs/jar_*.csv --out logs/model --export
   ```
   You get `logs/model/report.md` (honest accuracy: every reading is predicted by a model that never saw it,
   plus a comparison with the plain alert level), `confusion.png` (for the slides) and `model.json`.
   `--export` writes `firmware/coastal_sentinel/classifier_model.h`.
3. Re-upload the firmware. Each reading now carries `class`, `class_kind`, `class_p` and `class_model`.
   Run migration 0004 to see them on the dashboard.

Try it now on the synthetic example (clearly marked as synthetic in every output):
`python3 tools/train_classifier.py tools/example_jar_log.csv --out /tmp/model`

Honest limits: it only knows what you measured; jars are not the sea; few readings means a first estimate.
Retrain after changing the sensor, LEDs or windows. Low-probability answers show as "unsure".
