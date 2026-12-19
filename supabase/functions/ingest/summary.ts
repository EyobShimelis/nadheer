// =============================================================
//  Alert summaries in English and Arabic.
//
//  When a new alert opens, the ingest function calls summarizeAlert().
//  It gathers the facts (buoy, value, trend, other buoys with the same
//  alert) and fills a fixed English + Arabic template (source = "template").
//  No outside AI service and no subscription: it works offline and costs nothing.
//  (v0.9: the optional Claude writer was removed on purpose.)
// =============================================================
import type { Db } from "./index.ts";

export type Kind = "oil" | "algae" | "turbidity";

export type AlertContext = {
  alert: { id: number; kind: Kind; value: number | null; severity: string | null; started_at: string };
  threshold: number | null;
  buoy: { id: string; name: string; name_ar: string | null; site: string | null };
  recent: { received_at: string; oil_index: number | null; algae_index: number | null; turbidity_index: number | null; water_temp_c: number | null }[];
  others: { name: string; name_ar: string | null; site: string | null; started_at: string }[];
};

export type Summary = { en: string; ar: string };

const FIELD: Record<Kind, "oil_index" | "algae_index" | "turbidity_index"> = {
  oil: "oil_index", algae: "algae_index", turbidity: "turbidity_index",
};

// "Mirfa buoy" + "Mirfa" -> "Mirfa buoy", not "Mirfa buoy (Mirfa)"
const withSite = (name: string, site: string | null) =>
  site && !name.toLowerCase().includes(site.toLowerCase()) ? `${name} (${site})` : name;

// ---------- facts ----------
export function facts(ctx: AlertContext) {
  const k = ctx.alert.kind;
  const series = ctx.recent.map((r) => r[FIELD[k]]).filter((v): v is number => typeof v === "number");
  const value = ctx.alert.value ?? series.at(-1) ?? 0;
  const ratio = ctx.threshold ? value / ctx.threshold : null;
  let trend: "rising" | "falling" | "steady" = "steady";
  if (series.length >= 3) {
    const last = series.at(-1)!, before = series.at(-3)!;
    if (last > before * 1.15) trend = "rising";
    else if (last < before * 0.85) trend = "falling";
  }
  const temps = ctx.recent.map((r) => r.water_temp_c).filter((v): v is number => typeof v === "number");
  return {
    kind: k,
    value: Math.round(value * 10) / 10,
    ratio: ratio === null ? null : Math.round(ratio * 10) / 10,
    severity: ctx.alert.severity ?? "low",
    trend,
    waterTemp: temps.length ? Math.round(temps.at(-1)! * 10) / 10 : null,
    buoyEn: withSite(ctx.buoy.name, ctx.buoy.site),
    buoyAr: ctx.buoy.name_ar ?? withSite(ctx.buoy.name, ctx.buoy.site),
    othersEn: ctx.others.map((o) => o.site ?? o.name),
    othersAr: ctx.others.map((o) => o.name_ar ?? o.site ?? o.name),
  };
}

// ---------- template (always works) ----------
export function templateSummary(ctx: AlertContext): Summary {
  const f = facts(ctx);
  const x = f.ratio === null ? "" : `${f.ratio}`;
  const trendEn = f.trend === "rising" ? " and rising" : f.trend === "falling" ? " and falling" : "";
  const trendAr = f.trend === "rising" ? " وهي في ازدياد" : f.trend === "falling" ? " وهي في انخفاض" : "";
  const n = f.othersEn.length;
  const spreadEn = n ? ` Also reported by ${n} other buoy${n > 1 ? "s" : ""}: ${f.othersEn.join(", ")}, so it may be spreading.` : "";
  const othersAr = n === 1 ? "عوامة أخرى" : n === 2 ? "عوامتان أخريان" : n <= 10 ? `${n} عوامات أخرى` : `${n} عوامة أخرى`;
  const spreadAr = n ? ` كما تُبلغ ${othersAr} عن الحالة نفسها: ${f.othersAr.join("، ")}، ما يشير إلى احتمال انتشارها.` : "";
  let levelEn = "", levelAr = "";
  if (f.ratio !== null && f.ratio < 1.15) {
    levelEn = ` The reading is just above the alert level${trendEn}.`;
    levelAr = ` القراءة تجاوزت حد الإنذار بقليل${trendAr}.`;
  } else if (f.ratio !== null) {
    levelEn = ` The reading is ${x}× the alert level${trendEn}.`;
    levelAr = ` القراءة تبلغ ${x} ضعف حد الإنذار${trendAr}.`;
  }
  const tempEn = f.waterTemp !== null ? ` Water ${f.waterTemp} °C.` : "";
  const tempAr = f.waterTemp !== null ? ` درجة حرارة المياه ${f.waterTemp} درجة مئوية.` : "";

  switch (f.kind) {
    case "oil":
      return {
        en: `Possible oil at ${f.buoyEn}.${levelEn}${spreadEn} Recommended: send a patrol to look for a sheen and take a water sample.`,
        ar: `رصد محتمل لزيت عند ${f.buoyAr}.${levelAr}${spreadAr} يوصى بإرسال دورية للتحقق من وجود بقعة زيت وأخذ عينة من المياه.`,
      };
    case "algae":
      return {
        en: `Possible algae bloom at ${f.buoyEn}.${levelEn}${tempEn}${spreadEn} Recommended: check for discoloured water and warn nearby desalination intakes and fish farms.`,
        ar: `احتمال ازدهار طحالب عند ${f.buoyAr}.${levelAr}${tempAr}${spreadAr} يوصى بالتحقق من تغيّر لون المياه وتنبيه مآخذ محطات التحلية ومزارع الأسماك القريبة.`,
      };
    default:
      return {
        en: `Muddy water at ${f.buoyEn}.${levelEn}${spreadEn} This can follow storms, dredging or discharge. Recommended: check for nearby works or outflows.`,
        ar: `مياه عكرة عند ${f.buoyAr}.${levelAr}${spreadAr} قد يحدث ذلك بعد العواصف أو أعمال الحفر أو التصريف. يوصى بالتحقق من وجود أعمال أو مصبّات قريبة.`,
      };
  }
}

// ---------- the whole step ----------
export type SummaryEnv = {
  // called after the summary is saved (phone alerts); errors never block the alert
  notify?: (ctx: AlertContext, s: Summary, source: "template") => Promise<unknown>;
};

export async function summarizeAlert(alertId: number, db: Db, env: SummaryEnv = {}): Promise<"template" | "failed"> {
  const { data, error } = await db.rpc("alert_context", { p_alert_id: alertId });
  if (error || !data) {
    console.error("alert_context failed:", error?.message);
    return "failed";
  }
  const ctx = data as AlertContext;
  const source = "template" as const;
  const summary = templateSummary(ctx);
  const save = await db.rpc("save_alert_summary", { p_alert_id: alertId, p_en: summary.en, p_ar: summary.ar, p_source: source });
  if (save.error) {
    console.error("save_alert_summary failed:", save.error.message);
    return "failed";
  }
  if (env.notify) {
    try { await env.notify(ctx, summary, source); } catch (e) { console.error("notify failed:", (e as Error).message); }
  }
  return source;
}
