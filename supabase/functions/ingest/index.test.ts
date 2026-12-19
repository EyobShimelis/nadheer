// Run:  deno test supabase/functions/ingest/index.test.ts
import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { type Db, handle, validate } from "./index.ts";

// fake database that records what it was asked
function fakeDb(result: { data?: unknown; error?: { code?: string; message: string } }) {
  const calls: unknown[] = [];
  return {
    calls,
    rpc: (name: string, args: unknown) => {
      calls.push({ name, args });
      return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
    },
  };
}

const KEY = "test-device-key-1234567890";
const post = (body: string, headers: Record<string, string> = { "x-device-key": KEY }) =>
  new Request("http://x/ingest", { method: "POST", body, headers });

const good = JSON.stringify({ device_id: "sentinel-01", seq: 1, oil_index: 1.5, alerts: [], lat: null });

Deno.test("valid reading is stored (201) and key is hashed", async () => {
  const db = fakeDb({ data: { reading_id: 7 } });
  const res = await handle(post(good), db as Db);
  assertEquals(res.status, 201);
  assertEquals((await res.json()).reading_id, 7);
  // deno-lint-ignore no-explicit-any
  const args = (db.calls[0] as any).args;
  assertEquals(args.p_key_hash.length, 64);          // sha-256 hex, never the raw key
  assertEquals(args.p_key_hash === KEY, false);
  assertEquals(args.p_simulated, false);
});

Deno.test("missing key -> 401, database never called", async () => {
  const db = fakeDb({});
  // deno-lint-ignore no-explicit-any
  const res = await handle(post(good, {}), db as any);
  assertEquals(res.status, 401);
  assertEquals(db.calls.length, 0);
});

Deno.test("wrong key -> 401", async () => {
  const db = fakeDb({ error: { code: "28000", message: "unauthorized" } });
  const res = await handle(post(good), db as Db);
  assertEquals(res.status, 401);
});

Deno.test("bad JSON -> 400", async () => {
  // deno-lint-ignore no-explicit-any
  const res = await handle(post("{oops"), fakeDb({}) as any);
  assertEquals(res.status, 400);
});

Deno.test("GET -> 405", async () => {
  // deno-lint-ignore no-explicit-any
  const res = await handle(new Request("http://x/ingest"), fakeDb({}) as any);
  assertEquals(res.status, 405);
});

Deno.test("huge body -> 413", async () => {
  // deno-lint-ignore no-explicit-any
  const res = await handle(post("x".repeat(9000)), fakeDb({}) as any);
  assertEquals(res.status, 413);
});

Deno.test("validation", () => {
  assertEquals(validate({ device_id: "sentinel-01" }), null);
  assertEquals(validate({ device_id: "Bad ID!" }) !== null, true);
  assertEquals(validate({ device_id: "sentinel-01", oil_index: "9" }) !== null, true);
  assertEquals(validate({ device_id: "sentinel-01", oil_index: null }), null);
  assertEquals(validate({ device_id: "sentinel-01", alerts: "oil" }) !== null, true);
});

Deno.test("simulator header marks reading as simulated", async () => {
  const db = fakeDb({ data: {} });
  // deno-lint-ignore no-explicit-any
  await handle(post(good, { "x-device-key": KEY, "x-simulated": "1" }), db as any);
  // deno-lint-ignore no-explicit-any
  assertEquals((db.calls[0] as any).args.p_simulated, true);
});

Deno.test("validate: firmware v0.2 fields (box humidity, leak, ambient, note)", () => {
  const ok = { device_id: "sentinel-01", box_rh: 55.2, box_temp_c: 31.5, leak: false, ambient: 0.02, note: "spirulina 2 pinches" };
  assertEquals(validate(ok), null);
  assertEquals(validate({ ...ok, box_rh: "55" }) !== null, true);
  assertEquals(validate({ ...ok, leak: "no" }) !== null, true);
  assertEquals(validate({ ...ok, note: 5 }) !== null, true);
  assertEquals(validate({ ...ok, note: "x".repeat(81) }) !== null, true);
  assertEquals(validate({ ...ok, leak: null, note: null, ambient: null }), null);
});

Deno.test("reply carries a satellite cue when one is active", async () => {
  const calls: string[] = [];
  const db = { rpc: (name: string) => { calls.push(name);
    return Promise.resolve(name === "buoy_cue"
      ? { data: { interval_s: 60, minutes: 359.6, reason: "satellite slick 12 km away" }, error: null }
      : { data: { reading_id: 9 }, error: null }); } };
  // deno-lint-ignore no-explicit-any
  const res = await handle(post(JSON.stringify({ device_id: "sentinel-01", oil_index: 1 })), db as any);
  const body = await res.json();
  assertEquals(res.status, 201);
  assertEquals(body.reading_id, 9);
  assertEquals(body.cue, { interval_s: 60, minutes: 360, reason: "satellite slick 12 km away" });
  assertEquals(calls, ["ingest_reading", "buoy_cue"]);
});

Deno.test("no cue table (migration 0003 not run) -> cue null, reading still stored", async () => {
  const db = { rpc: (name: string) => Promise.resolve(name === "buoy_cue"
      ? { data: null, error: { message: "function buoy_cue does not exist" } }
      : { data: { reading_id: 10 }, error: null }) };
  // deno-lint-ignore no-explicit-any
  const res = await handle(post(JSON.stringify({ device_id: "sentinel-01" })), db as any);
  const body = await res.json();
  assertEquals(res.status, 201);
  assertEquals(body.reading_id, 10);
  assertEquals(body.cue, null);
});

Deno.test("box_hot must be a boolean", () => {
  assertEquals(validate({ device_id: "sentinel-01", box_hot: true }), null);
  assertEquals(validate({ device_id: "sentinel-01", box_hot: "yes" }) !== null, true);
});

// ---------- (v0.9) on-buoy classifier fields ----------
import { withClass } from "./index.ts";
const eq = (a: unknown, b: unknown): void => assertEquals(a, b);
const ok = (c: boolean) => { if (!c) throw new Error("expected true"); };
Deno.test("validate: classifier fields", () => {
  eq(validate({ device_id: "sim-mirfa", class: "oil", class_kind: "oil", class_p: 0.91, class_model: "AS7341-2026-12-19" }), null);
  ok(validate({ device_id: "sim-mirfa", class_kind: "rocket" }) !== null);
  ok(validate({ device_id: "sim-mirfa", class_p: 1.5 }) !== null);
  ok(validate({ device_id: "sim-mirfa", class: "x".repeat(41) }) !== null);
});
Deno.test("withClass: classifier answer travels inside raw", () => {
  const p: Record<string, unknown> = { device_id: "a1b", class: "sunscreen", class_kind: "false_alarm", class_p: 0.77, raw: { uv: [1, 2] } };
  withClass(p);
  eq((p.raw as Record<string, unknown>).class, { label: "sunscreen", kind: "false_alarm", p: 0.77, model: null });
  eq((p.raw as Record<string, unknown>).uv, [1, 2]);
  const q: Record<string, unknown> = { device_id: "a1b" };
  withClass(q);
  eq(q.raw, undefined);
});
