#!/usr/bin/env node
// Checks that the alert levels match everywhere they are written down:
// firmware config.h, the database migration, the simulator and the dashboard demo.
// node tools/check_sync.mjs   -> exit code 1 if anything differs.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const num = (s) => Number(String(s).replace(/f$/, ""));

const fw = read("firmware/coastal_sentinel/config.h");
const firmware = {
  oil: num(fw.match(/#define\s+OIL_ALERT\s+([\d.]+f?)/)[1]),
  algae: num(fw.match(/#define\s+ALGAE_ALERT\s+([\d.]+f?)/)[1]),
  turbidity: num(fw.match(/#define\s+TURBIDITY_ALERT\s+([\d.]+f?)/)[1]),
};
const sql = read("supabase/migrations/0001_init.sql");
const database = {};
for (const m of sql.matchAll(/\('(oil|algae|turbidity)',\s*([\d.]+)\)/g)) database[m[1]] = num(m[2]);
const sim = read("tools/simulator.mjs").match(/THRESHOLDS\s*=\s*\{([^}]*)\}/)[1];
const simulator = Object.fromEntries([...sim.matchAll(/(oil|algae|turbidity):\s*([\d.]+)/g)].map((m) => [m[1], num(m[2])]));
const demo = read("dashboard/demo.js").match(/const TH\s*=\s*\{([^}]*)\}/)[1];
const dashboard = Object.fromEntries([...demo.matchAll(/(oil|algae|turbidity):\s*([\d.]+)/g)].map((m) => [m[1], num(m[2])]));

const all = { firmware, database, simulator, dashboard };
let bad = false;
for (const k of ["oil", "algae", "turbidity"]) {
  const vals = Object.entries(all).map(([n, v]) => `${n}=${v[k]}`);
  const same = new Set(Object.values(all).map((v) => v[k])).size === 1;
  console.log(`${same ? "ok  " : "DIFF"} ${k.padEnd(10)} ${vals.join("  ")}`);
  if (!same) bad = true;
}
if (bad) { console.log("\nAlert levels differ. Update them together (see firmware/README)."); process.exit(1); }
console.log("\nAll alert levels match.");
