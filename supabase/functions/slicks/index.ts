// =============================================================
//  Coastal Sentinel — satellite slicks proxy (optional)
//  Returns recent oil-slick detections from SkyTruth Cerulean
//  (free, open OGC API: radar satellite Sentinel-1 + machine learning)
//  for the dashboard map. Running it here avoids browser CORS issues
//  and caches the answer for 15 minutes.
//    GET /functions/v1/slicks?bbox=51.5,23.8,54.6,25.6&days=30&minconf=0.9
//  Deploy:  npx supabase functions deploy slicks --no-verify-jwt
//  Cerulean data: SkyTruth, cerulean.skytruth.org (credit it when shown).
// =============================================================
const API = "https://api.cerulean.skytruth.org/collections/public.slick_plus/items";
const cache = new Map<string, { t: number; body: string }>();
const TTL = 15 * 60 * 1000;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };

export function parseQuery(u: URL) {
  const bbox = (u.searchParams.get("bbox") ?? "51.5,23.8,54.6,25.6").split(",").map(Number);
  if (bbox.length !== 4 || bbox.some((x) => !Number.isFinite(x)) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3] ||
      bbox[2] - bbox[0] > 10 || bbox[3] - bbox[1] > 10) return null;
  const days = Math.min(90, Math.max(1, Number(u.searchParams.get("days") ?? 30) || 30));
  const minconf = Math.min(0.99, Math.max(0, Number(u.searchParams.get("minconf") ?? 0.9) || 0.9));
  return { bbox, days, minconf };
}

export function ceruleanUrl(q: { bbox: number[]; days: number; minconf: number }, now = new Date()) {
  const from = new Date(now.getTime() - q.days * 86400000).toISOString().slice(0, 19) + "Z";
  const to = now.toISOString().slice(0, 19) + "Z";
  const p = new URLSearchParams({
    bbox: q.bbox.join(","), limit: "200", sortby: "-slick_timestamp",
    datetime: `${from}/${to}`, filter: `machine_confidence>${q.minconf}`,
  });
  return `${API}?${p}`;
}

// keep only what the map needs (Cerulean features are large)
// deno-lint-ignore no-explicit-any
export function slim(fc: any) {
  // deno-lint-ignore no-explicit-any
  const features = (fc?.features ?? []).map((f: any) => ({
    type: "Feature",
    geometry: f.geometry,
    properties: {
      id: f.properties?.id, time: f.properties?.slick_timestamp,
      confidence: Math.round((f.properties?.machine_confidence ?? 0) * 100) / 100,
      verified: f.properties?.hitl_cls_name ?? null, url: f.properties?.slick_url ?? null,
    },
  }));
  return { type: "FeatureCollection", features, total: fc?.numberMatched ?? features.length,
           credit: "Oil-slick detections: SkyTruth Cerulean (Sentinel-1 radar + machine learning). Not verified." };
}

export async function handle(req: Request, fetchFn: typeof fetch = fetch, now = new Date()): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "GET") return new Response(JSON.stringify({ error: "use GET" }), { status: 405, headers: CORS });
  const q = parseQuery(new URL(req.url));
  if (!q) return new Response(JSON.stringify({ error: "bad bbox" }), { status: 400, headers: CORS });
  const key = JSON.stringify(q);
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.t < TTL) return new Response(hit.body, { headers: { ...CORS, "Content-Type": "application/geo+json", "X-Cache": "hit" } });
  try {
    const res = await fetchFn(ceruleanUrl(q, now), { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error("Cerulean HTTP " + res.status);
    const body = JSON.stringify(slim(await res.json()));
    cache.set(key, { t: now.getTime(), body });
    return new Response(body, { headers: { ...CORS, "Content-Type": "application/geo+json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: "satellite data unavailable", detail: (e as Error).message }), { status: 502, headers: CORS });
  }
}

if (import.meta.main) Deno.serve((req) => handle(req));
