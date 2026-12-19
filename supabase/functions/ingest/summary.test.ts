// Run:  deno test supabase/functions/ingest/
import { deepStrictEqual as eq, ok } from "node:assert/strict";
import { type AlertContext, facts, summarizeAlert, templateSummary } from "./summary.ts";
import { type Db, handle } from "./index.ts";

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  alert: { id: 1, kind: "oil", value: 12, severity: "medium", started_at: "2026-12-10T08:00:00Z" },
  threshold: 5,
  buoy: { id: "sim-mirfa", name: "Mirfa (sim)", name_ar: "عوامة المرفأ", site: "Mirfa" },
  recent: [3, 6, 9.5, 12].map((v, i) => ({
    received_at: `2026-12-10T08:0${i}:00Z`, oil_index: v, algae_index: 0.2, turbidity_index: 0.5, water_temp_c: 23.8,
  })),
  others: [],
  ...over,
});

Deno.test("facts: ratio, trend, temperature", () => {
  const f = facts(ctx());
  eq(f.ratio, 2.4);
  eq(f.trend, "rising");
  eq(f.waterTemp, 23.8);
});

Deno.test("template: oil, English + Arabic, mentions level and action", () => {
  const s = templateSummary(ctx());
  ok(s.en.startsWith("Possible oil at Mirfa (sim)."));
  ok(s.en.includes("2.4× the alert level and rising"));
  ok(s.en.includes("patrol"));
  ok(s.ar.includes("عوامة المرفأ"));
  ok(s.ar.includes("2.4 ضعف حد الإنذار"));
  ok(!s.en.toLowerCase().includes("confirmed"));
});

Deno.test("template: spreading when other buoys report the same", () => {
  const s = templateSummary(ctx({ others: [{ name: "Ruwais (sim)", name_ar: "عوامة الرويس", site: "Ruwais", started_at: "" }] }));
  ok(s.en.includes("Also reported by 1 other buoy: Ruwais"));
  ok(s.ar.includes("عوامة أخرى عن الحالة نفسها: عوامة الرويس"));
  const two = templateSummary(ctx({ others: [
    { name: "R", name_ar: "عوامة الرويس", site: "Ruwais", started_at: "" },
    { name: "S", name_ar: "عوامة السلع", site: "Sila", started_at: "" }] }));
  ok(two.ar.includes("عوامتان أخريان"));
});

Deno.test("template: algae and turbidity", () => {
  const a = templateSummary(ctx({ alert: { id: 2, kind: "algae", value: 7, severity: "medium", started_at: "" }, threshold: 3 }));
  ok(a.en.includes("algae bloom") && a.en.includes("23.8 °C") && a.ar.includes("طحالب"));
  const t = templateSummary(ctx({ alert: { id: 3, kind: "turbidity", value: 18, severity: "medium", started_at: "" }, threshold: 8 }));
  ok(t.en.includes("Muddy water") && t.ar.includes("عكرة"));
});

Deno.test("template: just above the level reads naturally", () => {
  const s = templateSummary(ctx({ alert: { id: 1, kind: "oil", value: 5.2, severity: "low", started_at: "" } }));
  ok(s.en.includes("just above the alert level"));
  ok(s.ar.includes("تجاوزت حد الإنذار بقليل"));
});

// fake database for summarizeAlert / handle
function fakeDb(context: AlertContext) {
  const saved: Record<string, unknown>[] = [];
  const db: Db = {
    rpc: (fn, args) => {
      if (fn === "alert_context") return Promise.resolve({ data: context, error: null });
      if (fn === "save_alert_summary") { saved.push(args); return Promise.resolve({ data: null, error: null }); }
      if (fn === "ingest_reading") return Promise.resolve({ data: { reading_id: 9, opened_alert_ids: [1] }, error: null });
      return Promise.resolve({ data: null, error: { message: "unknown" } });
    },
  };
  return { db, saved };
}

Deno.test("summarizeAlert: template saved (no outside AI)", async () => {
  const { db, saved } = fakeDb(ctx());
  eq(await summarizeAlert(1, db), "template");
  eq(saved[0].p_source, "template");
  ok(String(saved[0].p_en).startsWith("Possible oil"));
});

Deno.test("ingest: opened alert triggers the summary step", async () => {
  const { db, saved } = fakeDb(ctx());
  const req = new Request("http://x/ingest", {
    method: "POST",
    headers: { "x-device-key": "test-device-key-1234567890" },
    body: JSON.stringify({ device_id: "sim-mirfa", oil_index: 12, alerts: ["oil"] }),
  });
  const res = await handle(req, db, { onOpened: (ids) => Promise.all(ids.map((id) => summarizeAlert(id, db))) });
  eq(res.status, 201);
  eq(saved.length, 1);
});
