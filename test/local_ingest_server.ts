// Local stand-in for Supabase: runs the REAL ingest handler (and summary step)
// against a local Postgres.   deno run -A test/local_ingest_server.ts
// Alerts get the built-in English + Arabic template summary.
import postgres from "npm:postgres@3";
import { type Db, handle } from "../supabase/functions/ingest/index.ts";
import { summarizeAlert } from "../supabase/functions/ingest/summary.ts";

const sql = postgres(Deno.env.get("DATABASE_URL") ?? "postgres://postgres:localtest@127.0.0.1:5432/sentinel_test");
const wrap = async (q: () => Promise<{ d: unknown }[]>) => {
  try { return { data: (await q())[0]?.d ?? null, error: null }; }
  catch (e) { const err = e as { code?: string; message: string }; return { data: null, error: { code: err.code, message: err.message } }; }
};
const db: Db = {
  rpc: (fn, a) => {
    if (fn === "ingest_reading") return wrap(() => sql`select ingest_reading(${a.p_key_hash as string}, ${sql.json(a.p as never)}, ${a.p_simulated as boolean}) as d`);
    if (fn === "alert_context") return wrap(() => sql`select alert_context(${a.p_alert_id as number}) as d`);
    if (fn === "save_alert_summary") return wrap(() => sql`select save_alert_summary(${a.p_alert_id as number}, ${a.p_en as string}, ${a.p_ar as string}, ${a.p_source as string}) as d`);
    return Promise.resolve({ data: null, error: { message: "unknown rpc " + fn } });
  },
};
const env = {};
Deno.serve({ port: 8787 }, (req) => handle(req, db, { onOpened: (ids) => Promise.all(ids.map((id) => summarizeAlert(id, db, env))) }));
