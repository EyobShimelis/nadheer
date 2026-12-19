// =============================================================
//  Nadheer — ingest Edge Function
//  The buoy POSTs one JSON reading here with header  x-device-key.
//  This function checks the input, hashes the key, and calls the
//  database function ingest_reading(), which checks the key, stores
//  the reading and opens/closes alerts in one transaction.
//
//  When a reading opens a new alert, a short English + Arabic
//  summary is filled from a template in the background (summary.ts).
//
//  Deploy with JWT verification OFF (the buoy has no user login):
//    supabase functions deploy ingest --no-verify-jwt
// =============================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { summarizeAlert } from "./summary.ts";
import { telegramNotify } from "./notify.ts";

const MAX_BODY = 8_000; // bytes; a normal reading is ~600

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const NUM_FIELDS = [
  "seq", "uptime_s", "oil_index", "algae_index", "turbidity_index", "gain",
  "lat", "lon", "gps_sats", "water_temp_c", "battery_v", "battery_pct", "rssi",
  "box_rh", "box_temp_c", "ambient", "class_p",
];
const CLASS_KINDS = ["clean", "oil", "algae", "mud", "false_alarm"];

// Returns an error message, or null if the reading looks valid.
export function validate(p: Record<string, unknown>): string | null {
  if (typeof p.device_id !== "string" || !/^[a-z0-9-]{3,40}$/.test(p.device_id)) {
    return "device_id missing or invalid";
  }
  for (const f of NUM_FIELDS) {
    const v = p[f];
    if (v !== undefined && v !== null && (typeof v !== "number" || !Number.isFinite(v))) {
      return `${f} must be a number or null`;
    }
  }
  if (p.alerts !== undefined && !Array.isArray(p.alerts)) return "alerts must be a list";
  if (p.raw !== undefined && p.raw !== null && typeof p.raw !== "object") return "raw must be an object";
  if (p.leak !== undefined && p.leak !== null && typeof p.leak !== "boolean") return "leak must be true/false";
  if (p.box_hot !== undefined && p.box_hot !== null && typeof p.box_hot !== "boolean") return "box_hot must be true/false";
  if (p.note !== undefined && p.note !== null && (typeof p.note !== "string" || p.note.length > 80)) {
    return "note must be text, at most 80 characters";
  }
  // (v0.9) the on-buoy classifier's answer
  if (p.class !== undefined && p.class !== null && (typeof p.class !== "string" || p.class.length > 40)) return "class must be text, at most 40 characters";
  if (p.class_kind !== undefined && p.class_kind !== null && !CLASS_KINDS.includes(p.class_kind as string)) return "class_kind is not a known kind";
  if (typeof p.class_p === "number" && (p.class_p < 0 || p.class_p > 1)) return "class_p must be between 0 and 1";
  if (p.class_model !== undefined && p.class_model !== null && (typeof p.class_model !== "string" || p.class_model.length > 40)) return "class_model must be text, at most 40 characters";
  return null;
}

// The only database call we need. Kept small so tests can use a fake.
export type Db = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
};

export type Options = {
  // called with the ids of alerts this reading opened
  onOpened?: (ids: number[]) => Promise<unknown>;
  // lets work continue after the response is sent (Supabase EdgeRuntime.waitUntil)
  waitUntil?: (p: Promise<unknown>) => void;
};

export async function handle(req: Request, db: Db, opts: Options = {}): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "use POST" });

  const key = req.headers.get("x-device-key") ?? "";
  if (key.length < 16) return json(401, { error: "unauthorized" });

  const text = await req.text();
  if (text.length > MAX_BODY) return json(413, { error: "reading too large" });

  let p: Record<string, unknown>;
  try {
    p = JSON.parse(text);
  } catch {
    return json(400, { error: "not valid JSON" });
  }
  if (typeof p !== "object" || p === null || Array.isArray(p)) return json(400, { error: "expected a JSON object" });

  const problem = validate(p);
  if (problem) return json(400, { error: problem });

  const simulated = req.headers.get("x-simulated") === "1";
  withClass(p);
  const { data, error } = await db.rpc("ingest_reading", {
    p_key_hash: await sha256Hex(key),
    p,
    p_simulated: simulated,
  });

  if (error) {
    if (error.code === "28000" || /unauthorized/.test(error.message)) {
      return json(401, { error: "unauthorized" });
    }
    console.error("ingest failed:", error.message);
    return json(500, { error: "could not store reading" });
  }
  const opened = ((data as { opened_alert_ids?: number[] })?.opened_alert_ids ?? []).filter(Number.isFinite);
  if (opened.length && opts.onOpened) {
    const job = opts.onOpened(opened).catch((e) => console.error("summary step failed:", e));
    if (opts.waitUntil) opts.waitUntil(job);   // buoy gets its answer right away
    else await job;
  }
  return json(201, { ...(data as Record<string, unknown> ?? {}), cue: await cueFor(db, p.device_id as string) });
}

// (v0.9) The database stores p.raw; the classifier's answer travels inside it as raw.class and a
// trigger (migration 0004) copies it into its own columns. Without migration 0004 it simply stays in raw.
export function withClass(p: Record<string, unknown>): void {
  if (typeof p.class !== "string") return;
  const raw = (p.raw && typeof p.raw === "object") ? p.raw as Record<string, unknown> : {};
  raw.class = { label: p.class, kind: p.class_kind ?? null, p: typeof p.class_p === "number" ? p.class_p : null, model: p.class_model ?? null };
  p.raw = raw;
}

// (v0.6) Satellite cue: if a satellite slick was seen near this buoy (see functions/cue), tell the
// buoy to measure more often for a while. Optional: if migration 0003 isn't installed, or anything
// fails, the buoy simply gets cue: null and carries on as before.
export type Cue = { interval_s: number; minutes: number; reason: string };
export async function cueFor(db: Db, buoy: string): Promise<Cue | null> {
  try {
    const { data, error } = await db.rpc("buoy_cue", { p_buoy: buoy });
    // deno-lint-ignore no-explicit-any
    const c = data as any;
    if (error || !c || !Number.isFinite(c.interval_s) || !Number.isFinite(c.minutes)) return null;
    return { interval_s: Math.max(30, Math.round(c.interval_s)), minutes: Math.max(1, Math.round(c.minutes)),
             reason: String(c.reason ?? "satellite slick nearby").slice(0, 60) };
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const db = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );
  const tg = { token: Deno.env.get("TELEGRAM_BOT_TOKEN"), chatId: Deno.env.get("TELEGRAM_CHAT_ID"),
               includeSim: Deno.env.get("TELEGRAM_INCLUDE_SIM") === "1" };
  const summaryEnv = {
    // deno-lint-ignore no-explicit-any
    notify: (ctx: any, s: any) => telegramNotify(ctx, s, tg, ctx.alert?.lat, ctx.alert?.lon),
  };
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  const opts: Options = {
    onOpened: (ids) => Promise.all(ids.map((id) => summarizeAlert(id, db as unknown as Db, summaryEnv))),
    waitUntil: runtime?.waitUntil ? (p) => runtime.waitUntil(p) : undefined,
  };
  Deno.serve((req) => handle(req, db as unknown as Db, opts));
}
