// =============================================================
//  Phone alerts: when a new alert opens, send the English + Arabic
//  summary to a Telegram group (fishermen, plant operators, the team).
//  Optional. Set two Supabase secrets to switch it on:
//    TELEGRAM_BOT_TOKEN  (from @BotFather)
//    TELEGRAM_CHAT_ID    (the group's id; see supabase/README)
//  Alerts from simulated buoys (id starting "sim-") are not sent unless
//  TELEGRAM_INCLUDE_SIM=1.
// =============================================================
import type { AlertContext, Summary } from "./summary.ts";

const ICON: Record<string, string> = { oil: "🛢️", algae: "🟢", turbidity: "🟤" };
const KIND_EN: Record<string, string> = { oil: "OIL", algae: "ALGAE BLOOM", turbidity: "MUDDY WATER" };
const KIND_AR: Record<string, string> = { oil: "زيت", algae: "تكاثر الطحالب", turbidity: "عكارة المياه" };
const SEV_AR: Record<string, string> = { low: "منخفضة", medium: "متوسطة", high: "عالية" };

export function telegramText(ctx: AlertContext, s: Summary, mapLat?: number | null, mapLon?: number | null): string {
  const k = ctx.alert.kind;
  const sev = ctx.alert.severity ?? "low";
  const name = ctx.buoy.name + (ctx.buoy.site ? ` (${ctx.buoy.site})` : "");
  const nameAr = (ctx.buoy.name_ar ?? ctx.buoy.name) + (ctx.buoy.site ? ` (${ctx.buoy.site})` : "");
  const lines = [
    `${ICON[k] ?? "⚠️"} ${KIND_EN[k] ?? k} alert · ${sev.toUpperCase()} · ${name}`,
    s.en,
    "",
    `${ICON[k] ?? "⚠️"} تنبيه ${KIND_AR[k] ?? k} · خطورة ${SEV_AR[sev] ?? sev} · ${nameAr}`,
    s.ar,
  ];
  if (mapLat != null && mapLon != null) lines.push("", `📍 https://maps.google.com/?q=${mapLat.toFixed(5)},${mapLon.toFixed(5)}`);
  lines.push("", "Nadheer · نذير — sensor estimate, confirm with a water sample");
  return lines.join("\n");
}

export type NotifyEnv = { token?: string; chatId?: string; includeSim?: boolean; fetchFn?: typeof fetch };

export async function telegramNotify(ctx: AlertContext, s: Summary, env: NotifyEnv,
                                     lat?: number | null, lon?: number | null): Promise<"sent" | "skipped" | "failed"> {
  if (!env.token || !env.chatId) return "skipped";
  if (ctx.buoy.id.startsWith("sim-") && !env.includeSim) return "skipped";
  const f = env.fetchFn ?? fetch;
  try {
    const res = await f(`https://api.telegram.org/bot${env.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.chatId, text: telegramText(ctx, s, lat, lon), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) { console.error("telegram failed: HTTP", res.status); return "failed"; }
    return "sent";
  } catch (e) {
    console.error("telegram failed:", (e as Error).message);
    return "failed";
  }
}
