# Nadheer backend (Supabase)

The buoy sends each reading to the **ingest** function. The function checks the buoy's password, stores the reading, and opens or closes alerts. When an alert opens, it writes a short English + Arabic summary from a built-in template (no outside AI service, no subscription, no cost). The dashboard reads everything with the public key, which can only read, never write.

```
buoy --POST JSON + x-device-key--> ingest function --> ingest_reading() in the database
                                                        ├─ readings  (every reading)
                                                        ├─ alerts    (opened / extended / closed)
                                                        └─ buoys     (last seen, last position)
                                  └─ new alert? -> summary.ts -> template -> alerts.summary_en / summary_ar
dashboard <--read only (public key)-- buoys, readings, alerts, buoy_status
```

## Setup (about 20 minutes)

### 1. Create the project
1. Go to supabase.com, sign up (free) and click **New project**.
2. Name: `nadheer`. Region: the closest to the UAE (e.g. Mumbai or Frankfurt). Save the database password somewhere safe (not in the repo).

### 2. Create the tables
1. Left menu: **SQL Editor** → **New query**.
2. Paste all of `supabase/migrations/0001_init.sql` and click **Run**. It should say *Success*.

### 3. Register your buoy
Make a long random key (at least 16 characters, e.g. from a password generator). In a new SQL query, run:

```sql
select public.register_buoy('sentinel-01', 'Sentinel 01', 'PASTE-YOUR-LONG-KEY', 'Desk test', 25.12, 55.41, 'حارس 01');
```

- The two numbers are the home position (lat, lon), shown on the map until the GPS has a fix.
- The last value is the Arabic name, used in Arabic alerts. It's optional.
- Only a hash of the key is stored.

### 4. Deploy the ingest function (2 files: `index.ts` and `summary.ts`)
**Command line (recommended).** Needs Node, which you already have for the simulator. Run these from the project folder:
```bash
npx supabase login
npx supabase link            # pick your project
npx supabase functions deploy ingest --no-verify-jwt
```

**Or in the browser:** **Edge Functions → Deploy a new function → Via Editor**.
1. Name it exactly `ingest`.
2. Paste `index.ts`.
3. Add a second file named `summary.ts` and paste that too.
4. Click Deploy.
5. In the function's settings, turn **OFF "Enforce JWT verification"**. The buoy has no user login; it uses its own key.

### 4b. Glow classifier column (optional, migration 0004)
Run `migrations/0004_glow_classifier.sql` in the SQL editor (safe to run twice). It stores what the buoy's
own classifier says the glow looks like ("engine oil 91 %", "sunscreen", "clean") with every reading, and the
dashboard shows "Looks like ..." on each buoy and alert. Without it, nothing breaks.
Alert summaries always come from the built-in English + Arabic template: there is no AI key to set.

### 5. Test it without the buoy
1. Copy `.env.example` to `.env` and fill it in. The URL and anon key are under **Project Settings → API**.
2. Run:
   ```bash
   ./tools/send_test_reading.sh        # expect HTTP 201
   ./tools/send_test_reading.sh oil    # expect HTTP 201 and "alerts_opened":1
   ```
3. Check in **Table Editor**: one row each in `readings` and `alerts`.

On Windows, use Git Bash to run the script.

### 6. Point the buoy at it
In `firmware/coastal_sentinel/secrets.h`, set:
- `INGEST_URL` to your function URL
- `DEVICE_KEY` to the same key you registered

## How alerts work
- The buoy flags `oil`, `algae` or `turbidity` when a reading rises above its clean-water baseline by more than the threshold.
- **Thresholds** are in the `alert_thresholds` table (oil 5, algae 3, turbidity 8). The dashboard draws its "Alert level" lines from that table. Keep it in sync with `firmware/.../config.h` and `tools/simulator.mjs`.
- **Severity:** low = up to 2× the threshold, medium = up to 4×, high = above 4×. It updates as the alert grows.
- First flagged reading: a new alert opens. More flagged readings extend it and keep the highest value.
- The alert closes after **3 clean readings in a row**, so one noisy reading can't open and close it repeatedly.

## Security
- **Public (anon) key:** can read buoys, readings and alerts. It cannot write anything, read device keys, or call the ingest or register functions. This is tested in `test/security_test.sql`.
- **Device keys:** only SHA-256 hashes are stored, in a table nobody can read through the API.
- **Service role key:** used only inside the Edge Function on Supabase's servers. Never put it in the firmware, the dashboard or the repo.
- **Readings from the test script and simulator** are marked `simulated = true`, so they can be filtered out of real data.

## Tests
- `deno test supabase/functions/ingest/`: 20 tests. They cover keys, bad input and the size limit, plus the summary wording in both languages, a fake AI reply, and falling back to the template when the AI fails.
- `test/security_test.sql`: runs on a local Postgres and checks the permissions and the alert open/close logic.

## Optional: phone alerts on Telegram (English + Arabic)

When a new alert opens, the same summary that the dashboard shows is sent to a Telegram group.

1. In Telegram, talk to **@BotFather** → `/newbot` → copy the **bot token** (keep it secret: never put it in the repo).
2. Create a group (e.g. "Mirfa water alerts"), add your bot and the people who should get alerts.
3. Send any message in the group, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser and copy the
   `chat.id` (a negative number like `-1001234567890`).
4. Supabase → Project Settings → Edge Functions → Secrets: add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
   (`TELEGRAM_INCLUDE_SIM=1` also sends alerts from simulated buoys, handy for the demo video.)
5. Redeploy: `npx supabase functions deploy ingest --no-verify-jwt`.

## Migrations

Run them in order in the SQL Editor: `0001_init.sql`, then `0002_box_and_notes.sql` (firmware 0.2 fields:
box humidity / leak, ambient light, sample note). Both are safe to run again.
