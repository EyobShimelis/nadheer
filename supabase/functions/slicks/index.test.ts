import { deepStrictEqual as eq, ok } from "node:assert/strict";
import { ceruleanUrl, handle, parseQuery, slim } from "./index.ts";

const sample = { numberMatched: 33, features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [[[52, 24], [52.1, 24], [52.1, 24.1], [52, 24]]] },
  properties: { id: 5744015, slick_timestamp: "2026-12-01T02:23:04", machine_confidence: 0.95606, hitl_cls_name: null, slick_url: "https://cerulean.skytruth.org/slicks/5744015", area: 7e5, centerlines: { big: 1 } } }] };

Deno.test("query parsing and limits", () => {
  eq(parseQuery(new URL("http://x/?bbox=51.5,23.8,54.6,25.6&days=30"))?.days, 30);
  eq(parseQuery(new URL("http://x/?bbox=1,2,3"))!, null);
  eq(parseQuery(new URL("http://x/?bbox=0,0,50,50")), null);          // too big
  eq(parseQuery(new URL("http://x/?days=999"))?.days, 90);
});

Deno.test("cerulean url has bbox, time window and confidence filter", () => {
  const u = new URL(ceruleanUrl({ bbox: [51.5, 23.8, 54.6, 25.6], days: 30, minconf: 0.9 }, new Date("2026-12-02T00:00:00Z")));
  eq(u.searchParams.get("datetime"), "2026-11-02T00:00:00Z/2026-12-02T00:00:00Z");
  eq(u.searchParams.get("filter"), "machine_confidence>0.9");
  eq(u.searchParams.get("bbox"), "51.5,23.8,54.6,25.6");
});

Deno.test("slim keeps only map fields and the credit", () => {
  const s = slim(sample);
  eq(s.total, 33);
  eq(s.features[0].properties, { id: 5744015, time: "2026-12-01T02:23:04", confidence: 0.96, verified: null, url: "https://cerulean.skytruth.org/slicks/5744015" });
  ok(s.credit.includes("SkyTruth"));
});

Deno.test("proxy answers with CORS and caches", async () => {
  let calls = 0;
  const f = (() => { calls++; return Promise.resolve(new Response(JSON.stringify(sample))); }) as unknown as typeof fetch;
  const r1 = await handle(new Request("http://x/slicks?days=7"), f, new Date("2026-12-02T00:00:00Z"));
  eq(r1.status, 200); eq(r1.headers.get("Access-Control-Allow-Origin"), "*");
  const r2 = await handle(new Request("http://x/slicks?days=7"), f, new Date("2026-12-02T00:05:00Z"));
  eq(r2.headers.get("X-Cache"), "hit"); eq(calls, 1);
});

Deno.test("upstream failure -> 502, never throws", async () => {
  const f = (() => Promise.reject(new Error("down"))) as unknown as typeof fetch;
  const r = await handle(new Request("http://x/slicks?days=3"), f);
  eq(r.status, 502);
});
