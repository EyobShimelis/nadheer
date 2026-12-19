import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { bboxAround, haversineKm, planCues, reasonText, run } from "./index.ts";

const MIRFA = { id: "sentinel-01", lat: 24.142, lon: 53.445 };
const RUWAIS = { id: "sentinel-02", lat: 24.152, lon: 52.74 };
const NOFIX = { id: "sentinel-03", lat: null, lon: null };

// a small slick polygon about 12 km north of the Mirfa buoy
const slick = (lat: number, lon: number, id = 101) => ({
  type: "Feature", properties: { id, time: "2026-12-01T06:30:00" },
  geometry: { type: "Polygon", coordinates: [[[lon, lat], [lon + 0.01, lat], [lon + 0.01, lat + 0.01], [lon, lat]]] },
});

Deno.test("distance maths", () => {
  const d = haversineKm(24.142, 53.445, 24.25, 53.445);
  assertEquals(Math.round(d), 12);
});

Deno.test("only buoys near a slick get a cue, nearest slick wins", () => {
  const fc = { features: [slick(24.25, 53.445, 101), slick(24.17, 53.46, 102), slick(25.4, 54.5, 103)] };
  const plans = planCues([MIRFA, RUWAIS, NOFIX], fc);
  assertEquals(plans.length, 1);
  assertEquals(plans[0].buoy_id, "sentinel-01");
  assertEquals(plans[0].slick_id, "102");
  assertEquals(plans[0].distance_km < 5, true);
  assertEquals(reasonText(plans[0]).startsWith("satellite slick"), true);
});

Deno.test("no buoys with a position -> nothing to search", () => {
  assertEquals(bboxAround([NOFIX]), null);
  const b = bboxAround([MIRFA, RUWAIS])!;
  assertEquals(b[0] < 52.74 && b[2] > 53.445 && b[1] < 24.142 && b[3] > 24.152, true);
});

Deno.test("run(): fetches Cerulean once and saves one cue per nearby buoy", async () => {
  const rpcs: unknown[] = [];
  const db = {
    from: () => ({ select: () => Promise.resolve({ data: [MIRFA, RUWAIS], error: null }) }),
    rpc: (name: string, args: unknown) => { rpcs.push({ name, args }); return Promise.resolve({ error: null }); },
  };
  let url = "";
  const fakeFetch = ((u: string) => { url = u;
    return Promise.resolve(new Response(JSON.stringify({ features: [slick(24.25, 53.445)] }))); }) as unknown as typeof fetch;
  const out = await run(db, fakeFetch, new Date("2026-12-02T10:00:00Z"));
  assertEquals(url.includes("api.cerulean.skytruth.org"), true);
  assertEquals(out.cued.length, 1);
  assertEquals(rpcs.length, 1);
  // deno-lint-ignore no-explicit-any
  assertEquals((rpcs[0] as any).args.p_interval_s, 60);
});
