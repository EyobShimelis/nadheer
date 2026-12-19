#!/usr/bin/env node
// =============================================================
//  Coastal Sentinel — buoy simulator
//  Pretends to be one or more buoys and sends readings exactly like
//  the real firmware does (same JSON, same thresholds), marked as
//  simulated. No installs needed: Node 18 or newer.
//
//  node tools/simulator.mjs                      calm sea, forever
//  node tools/simulator.mjs --scenario demo      ~3-min story: calm -> oil slick drifts past the buoys -> clears
//  node tools/simulator.mjs --scenario oil       oil spill, then calm
//  node tools/simulator.mjs --scenario algae     algae bloom grows, then fades
//  node tools/simulator.mjs --scenario storm     mud stirred up (turbidity)
//  node tools/simulator.mjs --scenario leak      humidity rises inside the box (leak warning)
//  node tools/simulator.mjs --replay jar.csv     replay REAL readings logged from the buoy (CSV mode "v")
//  node tools/simulator.mjs --dry-run            print readings, send nothing
//
//  Options: --interval <seconds> (default 5)   --count <n>   --verbose   --seed <n>
//  Buoys come from .env: SIM_BUOYS=id:key,id:key  (or DEVICE_ID + DEVICE_KEY)
// =============================================================
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------- settings that must match firmware/config.h ----------
export const THRESHOLDS = { oil: 5.0, algae: 3.0, turbidity: 8.0 };

// Approximate positions along the Al Dhafra coast (for the map only).
const SITES = [
  { name: "Mirfa", lat: 24.142, lon: 53.445 },
  { name: "Ruwais", lat: 24.152, lon: 52.74 },
  { name: "Sila", lat: 24.055, lon: 51.805 },
  { name: "Jebel Dhanna", lat: 24.21, lon: 52.6 },
];

// ---------- tiny helpers ----------
function loadEnv() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const file = join(root, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

function parseArgs(argv) {
  const a = { scenario: "calm", interval: 5, count: Infinity, dryRun: false, verbose: false, seed: Date.now() };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--scenario") a.scenario = argv[++i];
    else if (k === "--interval") a.interval = Number(argv[++i]);
    else if (k === "--count") a.count = Number(argv[++i]);
    else if (k === "--seed") a.seed = Number(argv[++i]);
    else if (k === "--dry-run") a.dryRun = true;
    else if (k === "--replay") a.replay = argv[++i];
    else if (k === "--verbose") a.verbose = true;
    else if (k === "--help" || k === "-h") a.help = true;
  }
  return a;
}

// Seeded random numbers, so a demo can be repeated exactly (--seed).
export function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  next.gauss = (sd = 1) => {
    const u = Math.max(next(), 1e-9), v = next();
    return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return next;
}

const r2 = (x) => Math.round(x * 100) / 100;

// ---------- event shapes ----------
// A slick passing a buoy: rises over `rise` readings, holds, then fades.
function pulse(t, { start, rise = 4, hold = 4, fall = 3, peak }) {
  const x = t - start;
  if (x < 0) return 0;
  if (x < rise) return peak * (x + 1) / rise;
  if (x < rise + hold) return peak;
  return peak * Math.exp(-(x - rise - hold + 1) / fall);
}

// Each scenario returns extra signal for (buoy number, reading number).
export const SCENARIOS = {
  calm: { length: Infinity, oil: () => 0, algae: () => 0, turb: () => 0 },
  // slick reaches buoy 0 first, then each next buoy 3 readings later
  demo: {
    length: 36,
    oil: (b, t) => pulse(t, { start: 6 + 3 * b, peak: 12 - 2 * b }),
    algae: () => 0,
    turb: (b, t) => 0.25 * pulse(t, { start: 6 + 3 * b, peak: 6 }),   // oil also scatters a little light
  },
  oil: { length: 30, oil: (b, t) => pulse(t, { start: 4 + 2 * b, hold: 6, fall: 4, peak: 14 }), algae: () => 0, turb: () => 0 },
  algae: {
    length: 60,
    oil: () => 0,
    algae: (b, t) => 7 / (1 + Math.exp(-(t - 20 - 4 * b) / 4)) * (t > 40 ? Math.exp(-(t - 40) / 6) : 1),
    turb: (b, t) => 0.3 * (7 / (1 + Math.exp(-(t - 20 - 4 * b) / 4))),
  },
  storm: { length: 30, oil: () => 0, algae: () => 0, turb: (b, t) => pulse(t, { start: 5, rise: 3, hold: 8, fall: 5, peak: 18 }) },
  // seal failing on buoy 0: humidity inside the box climbs (the firmware flags a leak above 85 %)
  leak: { length: 30, oil: () => 0, algae: () => 0, turb: () => 0, rh: (b, t) => (b === 0 ? 45 + 48 / (1 + Math.exp(-(t - 14) / 3)) : 45) },
};

// AS7341 slots: 415 445 480 515 555 590 630 680 clear NIR
const OIL_SHAPE   = [0.30, 0.80, 1.00, 0.70, 0.35, 0.15, 0.08, 0.05, 2.50, 0.02]; // blue-green glow
const CHL_SHAPE   = [0.00, 0.00, 0.02, 0.03, 0.05, 0.08, 0.25, 1.00, 1.20, 0.10]; // red glow at 680
const SCAT_SHAPE  = [0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.02, 0.05, 0.30, 1.00]; // NIR scatter
const BASE_UV = [0.6, 1.0, 1.1, 0.9, 0.5, 0.3, 0.2, 0.2, 4.0, 0.1];               // lens glow + leakage
const BASE_IR = [0, 0, 0, 0, 0, 0, 0.1, 0.2, 1.0, 2.0];
const OIL_NORM = OIL_SHAPE[1] + OIL_SHAPE[2] + OIL_SHAPE[3];

// ---------- one simulated buoy ----------
export class SimBuoy {
  constructor(index, id, key, rand) {
    this.index = index; this.id = id; this.key = key; this.rand = rand;
    this.site = SITES[index % SITES.length];
    this.seq = 0; this.uptime = 0;
    this.battery = 3.85 + rand() * 0.25;
  }

  reading(t, scenario, intervalS) {
    const g = this.rand.gauss;
    const sc = SCENARIOS[scenario];
    this.seq++; this.uptime += intervalS;

    const oil = Math.max(-1, sc.oil(this.index, t) + g(0.35));
    const algae = Math.max(-1, sc.algae(this.index, t) + g(0.25));
    const turb = Math.max(-1, sc.turb(this.index, t) + 0.3 + g(0.4));

    const spec = (base, shape, amount, norm = shape.reduce((a, b) => a + b, 0) || 1) =>
      base.map((v, i) => r2(v + (shape[i] * Math.max(0, amount)) / norm + g(0.05)));

    const hour = new Date().getHours() + new Date().getMinutes() / 60;
    const sun = Math.max(0, Math.sin(((hour - 6) / 12) * Math.PI));   // 0 at night, 1 at noon
    this.battery = Math.min(4.15, Math.max(3.4, this.battery + (sun > 0.2 ? 0.002 : -0.001) + g(0.002)));

    const boxRh = Math.min(99, (sc.rh ? sc.rh(this.index, t) : 45) + g(0.6));

    const alerts = [];
    if (oil > THRESHOLDS.oil) alerts.push("oil");
    if (algae > THRESHOLDS.algae) alerts.push("algae");
    if (turb > THRESHOLDS.turbidity) alerts.push("turbidity");

    return {
      device_id: this.id,
      fw: "sim-0.2",
      seq: this.seq,
      uptime_s: this.uptime,
      sensor: "AS7341",
      baseline_set: true,
      oil_index: r2(oil),
      algae_index: r2(algae),
      turbidity_index: r2(turb),
      gain: 256,
      saturated: false,
      ambient: r2(0.01 + 0.04 * sun + Math.abs(g(0.005))),
      // firmware 0.2: no blue LED, the UV LED excites both oil (445-515 nm) and chlorophyll (680 nm)
      raw: {
        uv: spec(BASE_UV, OIL_SHAPE, oil, OIL_NORM).map((v, i) => r2(v + (CHL_SHAPE[i] * Math.max(0, algae)) / CHL_SHAPE[7])),
        ir: spec(BASE_IR, SCAT_SHAPE, turb, SCAT_SHAPE[9]),
      },
      alerts,
      // moored buoy swings ~20 m around its anchor
      lat: Number((this.site.lat + g(0.00015)).toFixed(6)),
      lon: Number((this.site.lon + g(0.00015)).toFixed(6)),
      gps_sats: 7 + Math.floor(this.rand() * 5),
      water_temp_c: r2(23.2 + 1.2 * sun + g(0.08)),
      battery_v: r2(this.battery),
      battery_pct: Math.round(Math.min(100, Math.max(0, ((this.battery - 3.3) / 0.9) * 100))),
      rssi: Math.round(-62 + g(4)),
      box_rh: r2(boxRh),
      box_temp_c: r2(27 + 9 * sun + g(0.2)),
      leak: boxRh > 85,
    };
  }
}

async function send(url, key, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-device-key": key, "x-simulated": "1" },
    body: JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

function buoysFromEnv() {
  if (process.env.SIM_BUOYS) {
    return process.env.SIM_BUOYS.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
      const i = s.indexOf(":");
      return { id: s.slice(0, i), key: s.slice(i + 1) };
    });
  }
  if (process.env.DEVICE_ID && process.env.DEVICE_KEY) return [{ id: process.env.DEVICE_ID, key: process.env.DEVICE_KEY }];
  return [{ id: "sim-01", key: "dry-run-only-key-000" }];
}

const HELP = `Coastal Sentinel simulator
  node tools/simulator.mjs [--scenario calm|demo|oil|algae|storm|leak] [--interval 5] [--count N] [--dry-run] [--verbose] [--seed N]
  node tools/simulator.mjs --replay logs/jar_test.csv [--interval 3]   (real buoy readings, CSV from the firmware "v" mode)`;

// ---------- replay real readings logged by the firmware (CSV mode) ----------
// Lines look like: CSV,ms,seq,"note",oil,algae,turb,oil_raw,algae_raw,turb_raw,gain,ambient,saturated,water_c,uv0..,ir0..
export function parseFirmwareCsv(text) {
  const rows = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line) continue;
    const i = line.indexOf("CSV,");
    if (i < 0) continue;
    line = line.slice(i + 4);
    if (line.startsWith("ms,")) continue;                      // header
    const cells = []; let cur = "", q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === "," && !q) { cells.push(cur); cur = ""; }
      else cur += ch;
    }
    cells.push(cur);
    const n = (k) => (cells[k] === undefined || cells[k] === "" ? null : Number(cells[k]));
    const rest = cells.slice(13).map(Number).filter((x) => Number.isFinite(x));
    const half = Math.floor(rest.length / 2);
    rows.push({
      ms: n(0), seq: n(1), note: cells[2] || "", oil: n(3), algae: n(4), turb: n(5),
      gain: n(9), ambient: n(10), saturated: n(11) === 1, water: n(12),
      uv: rest.slice(0, half), ir: rest.slice(half),
    });
  }
  return rows.filter((r) => Number.isFinite(r.oil));
}

export function replayReading(row, id, i) {
  const alerts = [];
  if (row.oil > THRESHOLDS.oil) alerts.push("oil");
  if (row.algae > THRESHOLDS.algae) alerts.push("algae");
  if (row.turb > THRESHOLDS.turbidity) alerts.push("turbidity");
  return {
    device_id: id, fw: "replay", seq: i + 1, uptime_s: Math.round((row.ms ?? 0) / 1000), sensor: "AS7341", baseline_set: true,
    oil_index: r2(row.oil), algae_index: r2(row.algae), turbidity_index: r2(row.turb), gain: row.gain, saturated: row.saturated,
    ambient: row.ambient, raw: { uv: row.uv, ir: row.ir }, alerts, lat: null, lon: null,
    water_temp_c: row.water, note: row.note ? row.note.slice(0, 80) : null,
  };
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  if (!args.replay && !SCENARIOS[args.scenario]) { console.error(`Unknown scenario "${args.scenario}".\n${HELP}`); process.exit(1); }

  const url = process.env.INGEST_URL;
  if (!args.dryRun && (!url || url.includes("YOUR-PROJECT"))) {
    console.error("INGEST_URL is not set in .env. Use --dry-run to only print readings.");
    process.exit(1);
  }

  if (args.replay) {
    const rows = parseFirmwareCsv(readFileSync(args.replay, "utf8"));
    const b = buoysFromEnv()[0];
    console.log(`Replaying ${rows.length} real readings from ${args.replay} as ${b.id}, every ${args.interval}s\n`);
    for (let i = 0; i < Math.min(rows.length, args.count); i++) {
      const r = replayReading(rows[i], b.id, i);
      let line = `[${String(i + 1).padStart(3)}] oil ${r.oil_index.toFixed(2).padStart(6)}  algae ${r.algae_index.toFixed(2).padStart(6)}  turb ${r.turbidity_index.toFixed(2).padStart(6)}  ${r.note ?? ""}${r.alerts.length ? "  ** " + r.alerts.join(", ").toUpperCase() + " **" : ""}`;
      if (!args.dryRun) {
        try { const res = await send(url, b.key, r); line += res.status === 201 ? "  -> stored" : `  -> HTTP ${res.status}`; }
        catch (e) { line += `  -> send failed: ${e.message}`; }
      }
      console.log(line);
      if (i < rows.length - 1) await new Promise((res) => setTimeout(res, args.interval * 1000));
    }
    return;
  }

  const rand = rng(args.seed);
  const buoys = buoysFromEnv().map((b, i) => new SimBuoy(i, b.id, b.key, rand));
  const sc = SCENARIOS[args.scenario];
  const steps = Math.min(args.count, sc.length);

  console.log(`Simulating ${buoys.length} buoy(s): ${buoys.map((b) => `${b.id} @ ${b.site.name}`).join(", ")}`);
  console.log(`Scenario "${args.scenario}", every ${args.interval}s, ${Number.isFinite(steps) ? steps + " readings each" : "until Ctrl+C"}${args.dryRun ? ", DRY RUN (nothing sent)" : ""}\n`);

  let stop = false;
  process.on("SIGINT", () => { stop = true; console.log("\nStopping..."); });

  for (let t = 0; t < steps && !stop; t++) {
    for (const b of buoys) {
      const r = b.reading(t, args.scenario, args.interval);
      const flag = r.alerts.length ? `  ** ${r.alerts.join(", ").toUpperCase()} **` : "";
      let line = `[${String(t + 1).padStart(3)}] ${b.id.padEnd(14)} oil ${r.oil_index.toFixed(2).padStart(6)}  algae ${r.algae_index.toFixed(2).padStart(6)}  turb ${r.turbidity_index.toFixed(2).padStart(6)}${flag}`;
      if (!args.dryRun) {
        try {
          const res = await send(url, b.key, r);
          line += res.status === 201 ? "  -> stored" : `  -> HTTP ${res.status} ${JSON.stringify(res.data)}`;
          if (res.data?.alerts_opened) line += "  (alert OPENED)";
          if (res.data?.alerts_resolved) line += "  (alert CLOSED)";
        } catch (e) {
          line += `  -> send failed: ${e.message}`;
        }
      }
      console.log(line);
      if (args.verbose) console.log(JSON.stringify(r));
    }
    if (t < steps - 1 && !stop) await new Promise((res) => setTimeout(res, args.interval * 1000));
  }
  console.log("\nDone.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
