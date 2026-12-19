// =============================================================
//  Demo data source: three simulated buoys running in the browser.
//  Same shapes as the Supabase source, same alert rules as the
//  backend (open on a flagged reading, close after 3 clean ones),
//  and the same English/Arabic template wording. Used when no
//  Supabase project is configured, or with ?demo=1.
// =============================================================
window.CS = window.CS || {};

CS.demoSource = function () {
  const TH = { oil: 5, algae: 3, turbidity: 8 };
  const STEP_MS = 3000;
  const FIELD = { oil: "oil_index", algae: "algae_index", turbidity: "turbidity_index" };
  const BUOYS = [
    { id: "sim-mirfa", name: "Mirfa (sim)", name_ar: "عوامة المرفأ (محاكاة)", site: "Mirfa", lat: 24.142, lon: 53.445 },
    { id: "sim-ruwais", name: "Ruwais (sim)", name_ar: "عوامة الرويس (محاكاة)", site: "Ruwais", lat: 24.152, lon: 52.74 },
    { id: "sim-sila", name: "Sila (sim)", name_ar: "عوامة السلع (محاكاة)", site: "Sila", lat: 24.055, lon: 51.805 },
  ];

  let seed = 42;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = (sd) => sd * Math.sqrt(-2 * Math.log(Math.max(rand(), 1e-9))) * Math.cos(2 * Math.PI * rand());
  const r2 = (v) => Math.round(v * 100) / 100;
  const pulse = (x, peak) => (x < 0 ? 0 : x < 4 ? (peak * (x + 1)) / 4 : x < 8 ? peak : peak * Math.exp(-(x - 7) / 3));

  const readings = {};          // buoy id -> rows
  const alerts = [];
  let alertId = 1, tick = 0, spillAt = 8;
  const handlers = [];
  const state = BUOYS.map((b) => ({ ...b, battery: 3.9 + rand() * 0.2, rh: 34 + rand() * 8 }));
  // (v0.7) satellite cue: a slick seen by satellite near the Ruwais buoy made it measure faster
  const cues = [{ buoy_id: "sim-ruwais", interval_s: 60, expires_at: new Date(Date.now() + 3 * 3600e3).toISOString(),
                  reason: "Satellite slick 6.2 km away", slick_id: "demo", distance_km: 6.2, updated_at: new Date().toISOString() }];
  // (v0.7) public sheen reports (no names, no phone numbers)
  const reports = [
    { id: 2, created_at: new Date(Date.now() - 40 * 60e3).toISOString(), kind: "sheen", lat: 24.131, lon: 53.462, note: "Rainbow sheen near the jetty", lang: "en" },
    { id: 1, created_at: new Date(Date.now() - 5 * 3600e3).toISOString(), kind: "discoloured", lat: 24.07, lon: 51.82, note: "مياه بنية قرب الشاطئ", lang: "ar" },
  ];
  let reportId = 3;

  function makeReading(b, i, when) {
    const s = spillAt === null ? -999 : tick - spillAt - 3 * i;
    const oil = Math.max(-1, pulse(s, 12 - 2 * i) + gauss(0.35));
    const algae = Math.max(-1, 0.2 + gauss(0.25));
    const turb = Math.max(-1, 0.4 + 0.25 * pulse(s, 6) + gauss(0.4));
    b.battery = Math.min(4.15, b.battery + gauss(0.002));
    b.rh = Math.min(70, Math.max(25, b.rh + gauss(0.15)));
    const hr = new Date(when).getHours() + new Date(when).getMinutes() / 60;
    const boxT = 26 + 7 * Math.max(0, Math.sin(((hr - 8) / 12) * Math.PI)) + i * 0.8 + gauss(0.08);   // warms in the sun
    const flags = [];
    if (oil > TH.oil) flags.push("oil");
    if (algae > TH.algae) flags.push("algae");
    if (turb > TH.turbidity) flags.push("turbidity");
    return {
      id: Math.random(), buoy_id: b.id, received_at: new Date(when).toISOString(),
      oil_index: r2(oil), algae_index: r2(algae), turbidity_index: r2(turb),
      water_temp_c: r2(23.6 + gauss(0.06)), battery_v: r2(b.battery),
      battery_pct: Math.round(((b.battery - 3.3) / 0.9) * 100), baseline_set: true,
      lat: b.lat + gauss(0.00015), lon: b.lon + gauss(0.00015), alerts: flags, simulated: true,
      box_rh: r2(b.rh), box_temp_c: r2(boxT), leak: false,
      ...demoClass(i, oil, turb),
    };
  }

  // (v0.9) what the on-buoy classifier would say (simulated, like everything in demo mode)
  function demoClass(i, oil, turb) {
    if (oil > 2.5) {
      const p = Math.min(0.96, 0.55 + oil / 25 + gauss(0.02));
      return i === 1 ? { class_label: "diesel", class_kind: "oil", class_p: r2(p) } : { class_label: "oil", class_kind: "oil", class_p: r2(p) };
    }
    if (turb > 5) return { class_label: "mud", class_kind: "mud", class_p: r2(0.8 + gauss(0.03)) };
    return { class_label: "clean", class_kind: "clean", class_p: r2(Math.min(0.99, 0.93 + gauss(0.02))) };
  }

  function sev(v, t) { return v < 2 * t ? "low" : v < 4 * t ? "medium" : "high"; }

  function summary(b, kind, value, others, trendUp) {
    const ratio = Math.round((value / TH[kind]) * 10) / 10;
    const n = others.length;
    const lvEn = ratio < 1.15 ? ` The reading is just above the alert level${trendUp ? " and rising" : ""}.` : ` The reading is ${ratio}× the alert level${trendUp ? " and rising" : ""}.`;
    const lvAr = ratio < 1.15 ? ` القراءة تجاوزت حد الإنذار بقليل${trendUp ? " وهي في ازدياد" : ""}.` : ` القراءة تبلغ ${ratio} ضعف حد الإنذار${trendUp ? " وهي في ازدياد" : ""}.`;
    const spEn = n ? ` Also reported by ${n} other buoy${n > 1 ? "s" : ""}: ${others.map((o) => o.site).join(", ")}, so it may be spreading.` : "";
    const spAr = n ? ` كما تُبلغ ${n === 1 ? "عوامة أخرى" : n === 2 ? "عوامتان أخريان" : n + " عوامات أخرى"} عن الحالة نفسها: ${others.map((o) => o.name_ar).join("، ")}، ما يشير إلى احتمال انتشارها.` : "";
    if (kind === "oil") return {
      en: `Possible oil at ${b.name}.${lvEn}${spEn} Recommended: send a patrol to look for a sheen and take a water sample.`,
      ar: `رصد محتمل لزيت عند ${b.name_ar}.${lvAr}${spAr} يوصى بإرسال دورية للتحقق من وجود بقعة زيت وأخذ عينة من المياه.`,
    };
    if (kind === "algae") return {
      en: `Possible algae bloom at ${b.name}.${lvEn}${spEn} Recommended: check for discoloured water and warn nearby desalination intakes and fish farms.`,
      ar: `احتمال ازدهار طحالب عند ${b.name_ar}.${lvAr}${spAr} يوصى بالتحقق من تغيّر لون المياه وتنبيه مآخذ محطات التحلية ومزارع الأسماك القريبة.`,
    };
    return {
      en: `Muddy water at ${b.name}.${lvEn}${spEn} Recommended: check for nearby works or outflows.`,
      ar: `مياه عكرة عند ${b.name_ar}.${lvAr}${spAr} يوصى بالتحقق من وجود أعمال أو مصبّات قريبة.`,
    };
  }

  // same rules as ingest_reading() in the database
  function applyAlerts(b, r, emit) {
    for (const kind of r.alerts) {
      const v = r[FIELD[kind]];
      let a = alerts.find((x) => x.buoy_id === b.id && x.kind === kind && !x.resolved_at);
      if (a) {
        a.value = Math.max(a.value, v); a.readings_count++; a.last_seen_at = r.received_at; a.severity = sev(a.value, TH[kind]);
      } else {
        const others = alerts.filter((x) => x.kind === kind && !x.resolved_at).map((x) => BUOYS.find((bb) => bb.id === x.buoy_id));
        const prev = readings[b.id].slice(-3, -1).map((x) => x[FIELD[kind]]);
        const s = summary(b, kind, v, others, prev.length && v > prev[0] * 1.15);
        a = { id: alertId++, buoy_id: b.id, kind, value: v, severity: sev(v, TH[kind]), started_at: r.received_at,
              last_seen_at: r.received_at, readings_count: 1, resolved_at: null, lat: r.lat, lon: r.lon,
              summary_en: s.en, summary_ar: s.ar, summary_source: "template",
              buoys: { name: b.name, name_ar: b.name_ar, site: b.site } };
        alerts.unshift(a);
      }
      if (emit) handlers.forEach((h) => h.onAlert && h.onAlert({ ...a }));
    }
    const last3 = readings[b.id].slice(-3);
    for (const a of alerts) {
      if (a.buoy_id === b.id && !a.resolved_at && !r.alerts.includes(a.kind) && last3.length === 3 && last3.every((x) => !x.alerts.includes(a.kind))) {
        a.resolved_at = r.received_at;
        if (emit) handlers.forEach((h) => h.onAlert && h.onAlert({ ...a }));
      }
    }
  }

  function step(when, emit) {
    state.forEach((b, i) => {
      const r = makeReading(b, i, when);
      readings[b.id] = readings[b.id] || [];
      readings[b.id].push(r);
      if (readings[b.id].length > 400) readings[b.id].shift();
      b.last = r;
      applyAlerts(b, r, emit);
      if (emit) handlers.forEach((h) => h.onReading && h.onReading(r));
    });
    tick++;
  }

  // three minutes of calm history, then live
  const HISTORY = 60;
  const saveSpill = spillAt; spillAt = null;
  for (let k = HISTORY; k > 0; k--) step(Date.now() - k * STEP_MS, false);
  spillAt = tick + saveSpill;
  let timer = null;

  return {
    demo: true,
    async thresholds() { return { ...TH }; },
    async buoys() {
      return state.map((b) => ({
        id: b.id, name: b.name, name_ar: b.name_ar, site: b.site, lat: b.last.lat, lon: b.last.lon,
        last_seen: b.last.received_at, oil_index: b.last.oil_index, algae_index: b.last.algae_index,
        turbidity_index: b.last.turbidity_index, water_temp_c: b.last.water_temp_c, battery_v: b.last.battery_v,
        battery_pct: b.last.battery_pct, baseline_set: true, alerts: b.last.alerts,
        box_rh: b.last.box_rh, leak: false,
        class_label: b.last.class_label, class_kind: b.last.class_kind, class_p: b.last.class_p,
      }));
    },
    async cues() { return cues.filter((c) => new Date(c.expires_at) > Date.now()).map((c) => ({ ...c })); },
    async reports() { return reports.map((r) => ({ ...r })); },
    // same checks as submit_report() in the database
    async submitReport({ kind, lat, lon, note, lang }) {
      if (!["sheen", "dead_fish", "discoloured", "smell", "other"].includes(kind)) throw new Error("bad kind");
      if (!(lat >= 22 && lat <= 27 && lon >= 51 && lon <= 57)) throw new Error("outside UAE waters");
      let n = (note || "").slice(0, 280).trim() || null;
      if (n) n = n.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[removed]").replace(/\+?[0-9][0-9 ()-]{6,}[0-9]/g, "[removed]");
      const r = { id: reportId++, created_at: new Date().toISOString(), kind, lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000,
                  note: n, lang: lang === "ar" ? "ar" : "en" };
      reports.unshift(r);
      handlers.forEach((h) => h.onReport && h.onReport({ ...r }));
      return r.id;
    },
    async readings(id) { return (readings[id] || []).slice(-150); },
    async alerts() { return alerts.map((a) => ({ ...a })); },
    subscribe(h) {
      handlers.push(h);
      h.onStatus && h.onStatus("demo");
      if (!timer) timer = setInterval(() => step(Date.now(), true), STEP_MS);
    },
    runSpill() { spillAt = tick + 1; },
  };
};
