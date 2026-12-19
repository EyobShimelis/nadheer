// =============================================================
//  Coastal Sentinel — satellite tip-and-cue (v0.6, optional)
//
//  Radar satellites see big slicks over a wide area but only every few
//  days, and only from far away. Our buoys see small amounts close up,
//  all the time. This function joins the two:
//
//    1. fetch recent oil-slick detections near our buoys from SkyTruth
//       Cerulean (Sentinel-1 radar + machine learning, free and open)
//    2. any buoy within RADIUS_KM of a detection gets a "cue":
//       measure every CUE_INTERVAL_S seconds for CUE_MINUTES minutes
//    3. the buoy picks the cue up in the reply to its next reading
//       (functions/ingest), measures more often, and confirms or rules
//       out oil on the spot. The dashboard shows which buoys are cued.
//
//  Run it every few hours (see supabase/README.md "Satellite cue"):
//    POST /functions/v1/cue   header  x-cue-secret: <CUE_SECRET>
//  Deploy:  npx supabase functions deploy cue --no-verify-jwt
//           npx supabase secrets set CUE_SECRET=<long random text>
// =============================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { ceruleanUrl, slim } from "../slicks/index.ts";

export const RADIUS_KM = 30;
export const CUE_INTERVAL_S = 60;
export const CUE_MINUTES = 360;
export const DAYS = 2;            // only fresh detections
export const MIN_CONF = 0.9;

type Buoy = { id: string; lat: number | null; lon: number | null };
// deno-lint-ignore no-explicit-any
type FC = { features: any[] };
export type Plan = { buoy_id: string; distance_km: number; slick_id: string | null; slick_time: string | null };

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371, r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// every [lon, lat] vertex of a (Multi)Polygon / (Multi)LineString / Point
// deno-lint-ignore no-explicit-any
export function vertices(g: any): number[][] {
  if (!g || !g.coordinates) return [];
  const out: number[][] = [];
  // deno-lint-ignore no-explicit-any
  const walk = (c: any) => {
    if (typeof c[0] === "number") out.push(c as number[]);
    else for (const x of c) walk(x);
  };
  walk(g.coordinates);
  return out;
}

// Which buoys are within radiusKm of any slick vertex (nearest slick per buoy).
export function planCues(buoys: Buoy[], fc: FC, radiusKm = RADIUS_KM): Plan[] {
  const plans: Plan[] = [];
  for (const b of buoys) {
    if (b.lat == null || b.lon == null) continue;
    let best: Plan | null = null;
    for (const f of fc.features ?? []) {
      for (const [lon, lat] of vertices(f.geometry)) {
        const d = haversineKm(b.lat, b.lon, lat, lon);
        if (d <= radiusKm && (!best || d < best.distance_km)) {
          best = { buoy_id: b.id, distance_km: Math.round(d * 10) / 10,
                   slick_id: f.properties?.id != null ? String(f.properties.id) : null,
                   slick_time: f.properties?.time ?? null };
        }
      }
    }
    if (best) plans.push(best);
  }
  return plans;
}

// search box around all buoys, padded by the radius (about 0.3 deg = 30 km)
export function bboxAround(buoys: Buoy[], padDeg = 0.35): number[] | null {
  const pts = buoys.filter((b) => b.lat != null && b.lon != null);
  if (!pts.length) return null;
  const lats = pts.map((b) => b.lat as number), lons = pts.map((b) => b.lon as number);
  return [Math.min(...lons) - padDeg, Math.min(...lats) - padDeg, Math.max(...lons) + padDeg, Math.max(...lats) + padDeg];
}

export function reasonText(p: Plan): string {
  const when = p.slick_time ? ` on ${String(p.slick_time).slice(0, 10)}` : "";
  return `satellite slick ${p.distance_km} km away${when}`.slice(0, 60);
}

// deno-lint-ignore no-explicit-any
export async function run(db: any, fetchFn: typeof fetch = fetch, now = new Date()) {
  const { data: buoys, error } = await db.from("buoy_status").select("id,lat,lon");
  if (error) throw new Error("could not read buoys: " + error.message);
  const bbox = bboxAround(buoys ?? []);
  if (!bbox) return { buoys: 0, slicks: 0, cued: [] };
  const res = await fetchFn(ceruleanUrl({ bbox, days: DAYS, minconf: MIN_CONF }, now), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error("Cerulean HTTP " + res.status);
  const fc = slim(await res.json());
  const plans = planCues(buoys ?? [], fc);
  for (const p of plans) {
    const { error: e } = await db.rpc("set_cue", {
      p_buoy: p.buoy_id, p_interval_s: CUE_INTERVAL_S, p_minutes: CUE_MINUTES, p_reason: reasonText(p),
      p_slick_id: p.slick_id, p_distance_km: p.distance_km,
    });
    if (e) throw new Error("could not save cue: " + e.message);
  }
  return { buoys: (buoys ?? []).length, slicks: fc.features.length, cued: plans };
}

if (import.meta.main) {
  const secret = Deno.env.get("CUE_SECRET") ?? "";
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
                          { auth: { persistSession: false } });
  Deno.serve(async (req) => {
    if (secret.length < 16 || req.headers.get("x-cue-secret") !== secret) {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }
    try {
      return new Response(JSON.stringify(await run(db)), { headers: { "Content-Type": "application/json" } });
    } catch (e) {
      console.error(e);
      return new Response(JSON.stringify({ error: (e as Error).message }), { status: 502 });
    }
  });
}
