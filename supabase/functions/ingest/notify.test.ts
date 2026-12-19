import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import { telegramNotify, telegramText } from "./notify.ts";
import type { AlertContext } from "./summary.ts";

const ctx: AlertContext = {
  alert: { id: 1, kind: "oil", value: 9, severity: "medium", started_at: "2026-12-11T10:00:00Z" },
  threshold: 5,
  buoy: { id: "sentinel-01", name: "Sentinel 01", name_ar: "حارس 01", site: "Mirfa" },
  recent: [], others: [],
};
const s = { en: "Possible oil at Sentinel 01.", ar: "زيت محتمل عند حارس 01." };

Deno.test("telegram text has both languages, severity and a map link", () => {
  const t = telegramText(ctx, s, 24.11, 53.44);
  assert(t.includes("OIL alert · MEDIUM · Sentinel 01 (Mirfa)"));
  assert(t.includes("تنبيه زيت"));
  assert(t.includes(s.en) && t.includes(s.ar));
  assert(t.includes("maps.google.com/?q=24.11000,53.44000"));
});

Deno.test("no token -> skipped, no network", async () => {
  let called = false;
  const r = await telegramNotify(ctx, s, { fetchFn: (() => { called = true; return Promise.resolve(new Response("{}")); }) as typeof fetch });
  assertEquals(r, "skipped"); assertEquals(called, false);
});

Deno.test("sends to the right chat", async () => {
  let url = "", body: Record<string, unknown> = {};
  const fake = ((u: string, init: RequestInit) => { url = u; body = JSON.parse(String(init.body)); return Promise.resolve(new Response("{}", { status: 200 })); }) as unknown as typeof fetch;
  const r = await telegramNotify(ctx, s, { token: "123:abc", chatId: "-100555", fetchFn: fake });
  assertEquals(r, "sent");
  assertEquals(url, "https://api.telegram.org/bot123:abc/sendMessage");
  assertEquals(body.chat_id, "-100555");
});

Deno.test("simulated buoys are not sent by default", async () => {
  const r = await telegramNotify({ ...ctx, buoy: { ...ctx.buoy, id: "sim-01" } }, s, { token: "t", chatId: "c", fetchFn: (() => Promise.resolve(new Response("{}"))) as typeof fetch });
  assertEquals(r, "skipped");
});

Deno.test("telegram error never throws", async () => {
  const r = await telegramNotify(ctx, s, { token: "t", chatId: "c", fetchFn: (() => Promise.reject(new Error("offline"))) as typeof fetch });
  assertEquals(r, "failed");
});
