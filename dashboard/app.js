// =============================================================
//  Nadheer dashboard
// =============================================================
(function () {
  const cfg = Object.assign({ OFFLINE_AFTER_MIN: 15, MAP_CENTER: [24.1, 52.6], MAP_ZOOM: 8 }, window.CS_CONFIG || {});
  const params = new URLSearchParams(location.search);
  const DEMO = params.has("demo") || !cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR-PROJECT");
  const FIELD = { oil: "oil_index", algae: "algae_index", turbidity: "turbidity_index" };

  const S = {
    lang: safeGet("cs-lang") || ((navigator.language || "").startsWith("ar") ? "ar" : "en"),
    showSim: safeGet("cs-sim") !== "0",
    thresholds: { oil: 5, algae: 3, turbidity: 8 },
    buoys: [], alerts: [], readings: [], selected: null,
    conn: "connecting", error: null, showTable: false,
    // (v0.7) satellite cues, public sheen reports, drift estimates
    cues: [], reports: [], hasCues: false, hasReports: false, showReports: safeGet("cs-reports") !== "0",
    drift: {}, reporting: false, pick: null, reportMsg: null,
  };
  const t = (k) => (CS.T[S.lang] && CS.T[S.lang][k]) || CS.T.en[k] || k;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

  // ---------- data sources ----------
  function supabaseSource() {
    const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
    return {
      demo: false,
      async thresholds() {
        const rows = must(await sb.from("alert_thresholds").select("kind,threshold"));
        return Object.fromEntries(rows.map((r) => [r.kind, r.threshold]));
      },
      async buoys() { return must(await sb.from("buoy_status").select("*").order("id")); },
      async readings(id) {
        const rows = must(await sb.from("readings")
          .select("*")
          .eq("buoy_id", id).order("received_at", { ascending: false }).limit(150));
        return rows.reverse();
      },
      async alerts() {
        const since = new Date(Date.now() - 7 * 864e5).toISOString();
        return must(await sb.from("alerts").select("*, buoys(name,name_ar,site)")
          .gte("started_at", since).order("started_at", { ascending: false }).limit(100));
      },
      // (v0.7) these need migration 0003; if it wasn't run they throw and the dashboard hides the features
      async cues() { return must(await sb.from("buoy_cues").select("*").gt("expires_at", new Date().toISOString())); },
      async reports() {
        const since = new Date(Date.now() - 7 * 864e5).toISOString();
        return must(await sb.from("sheen_reports").select("id,created_at,kind,lat,lon,note,lang")
          .gte("created_at", since).order("created_at", { ascending: false }).limit(200));
      },
      async submitReport({ kind, lat, lon, note, lang }) {
        const { data, error } = await sb.rpc("submit_report", { p_kind: kind, p_lat: lat, p_lon: lon, p_note: note || null, p_lang: lang });
        if (error) throw new Error(error.message);
        return data;
      },
      subscribe(h) {
        // separate channel, so a missing table (migration 0003 not run) can't break the main live feed
        sb.channel("extras")
          .on("postgres_changes", { event: "*", schema: "public", table: "buoy_cues" }, (p) => h.onCue && h.onCue(p.new && p.new.buoy_id ? p.new : null, p.old))
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "sheen_reports" }, (p) => h.onReport && h.onReport(p.new))
          .subscribe();
        sb.channel("live")
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "readings" }, (p) => h.onReading(p.new))
          .on("postgres_changes", { event: "*", schema: "public", table: "alerts" }, (p) => h.onAlert(p.new))
          .subscribe((status) => h.onStatus(status === "SUBSCRIBED" ? "live" : status === "CLOSED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT" ? "offline" : "connecting"));
      },
    };
  }
  const src = DEMO ? CS.demoSource() : supabaseSource();

  // ---------- helpers ----------
  const isSim = (id) => /^sim-/.test(id || "");
  const visibleBuoys = () => S.buoys.filter((b) => S.showSim || !isSim(b.id));
  const visibleAlerts = () => S.alerts.filter((a) => S.showSim || !isSim(a.buoy_id));
  const openAlertsFor = (id) => S.alerts.filter((a) => a.buoy_id === id && !a.resolved_at);
  const buoyName = (b) => (S.lang === "ar" && b?.name_ar) || b?.name || "?";
  const cueFor = (id) => S.cues.find((c) => c.buoy_id === id && new Date(c.expires_at) > Date.now());
  function everyText(sec) {
    if (S.lang === "ar") return sec < 60 ? `كل ${sec} ثانية` : `كل ${Math.round(sec / 60)} دقيقة`;
    return sec < 60 ? `every ${sec} s` : `every ${Math.round(sec / 60)} min`;
  }
  function leftText(ts) {
    const m = Math.max(1, Math.round((new Date(ts) - Date.now()) / 60000));
    if (S.lang === "ar") return m < 60 ? `متبقٍ ${m} دقيقة` : `متبقٍ ${Math.round(m / 6) / 10} ساعة`;
    return m < 60 ? `${m} min left` : `${Math.round(m / 6) / 10} h left`;
  }
  function buoyStatus(b) {
    if (openAlertsFor(b.id).length) return "alert";
    if (!b.last_seen || Date.now() - new Date(b.last_seen) > cfg.OFFLINE_AFTER_MIN * 60000) return "offline";
    if (b.baseline_set === false) return "nobaseline";
    return "ok";
  }
  const locale = () => (S.lang === "ar" ? "ar-AE-u-nu-latn" : "en-GB");
  function ago(ts) {
    if (!ts) return t("never");
    const s = Math.round((new Date(ts) - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(S.lang, { numeric: "auto" });
    if (Math.abs(s) < 60) return rtf.format(s, "second");
    if (Math.abs(s) < 3600) return rtf.format(Math.round(s / 60), "minute");
    if (Math.abs(s) < 86400) return rtf.format(Math.round(s / 3600), "hour");
    return rtf.format(Math.round(s / 86400), "day");
  }
  function duration(a, b) {
    const m = Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));
    if (m < 1) return S.lang === "ar" ? "أقل من دقيقة" : "< 1 min";
    if (m < 60) return S.lang === "ar" ? `${m} دقيقة` : `${m} min`;
    return S.lang === "ar" ? `${Math.floor(m / 60)} س ${m % 60} د` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }
  function countReadings(n) {
    if (S.lang === "ar") return n === 1 ? "قراءة واحدة" : n === 2 ? "قراءتان" : n <= 10 ? `${n} قراءات` : `${n} قراءة`;
    return n === 1 ? "1 reading" : `${n} readings`;
  }
  const num = (v, d = 1) => (v === null || v === undefined ? "–" : Number(v).toFixed(d));
  // indices are signal above clean water; noise below the baseline shows as 0
  const idx = (v, d = 1) => (v === null || v === undefined ? "–" : Math.max(0, Number(v)).toFixed(d));
  const ICON = {
    ok: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    alert: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l7 13H1z" fill="currentColor"/><path d="M8 6v4M8 11.6v1" stroke="#fff" stroke-width="1.6"/></svg>',
    offline: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4 12L12 4" stroke="currentColor" stroke-width="2"/></svg>',
    sat: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="5" height="5" rx="1" transform="rotate(45 8 8)" fill="currentColor"/><path d="M2 6l3-3M11 14l3-3M1.5 1.5l3 3M11.5 11.5l3 3" stroke="currentColor" stroke-width="1.6"/></svg>',
    drift: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12c2-1 3-5 6-6s4 0 6-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.5 2"/><path d="M14 4l-3.5-.3L13 7z" fill="currentColor"/></svg>',
    report: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 15V2M3 2.5h9l-2 3 2 3H3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    nobaseline: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="currentColor"/><path d="M8 4.5v4.5M8 10.8v1" stroke="#fff" stroke-width="1.6"/></svg>',
  };
  const pill = (status) => `<span class="pill s-${status}">${ICON[status]}${esc(t("status_" + status))}</span>`;

  // ---------- map ----------
  let map = null;
  const markers = {};
  function initMap() {
    map = L.map("map", { zoomControl: true, attributionControl: true }).setView(cfg.MAP_CENTER, cfg.MAP_ZOOM);
    // OpenStreetMap (and CARTO) refuse pages opened from disk (file://, no Referer header), so a
    // double-clicked index.html would show "Access blocked" / "API key required" tiles. Use Esri's
    // keyless World Topo tiles there; when served over http(s) (GitHub Pages, local server) use OSM.
    const osmAttr = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
    const esriAttr = "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; OpenStreetMap contributors";
    const fromDisk = location.protocol === "file:";
    const tileUrl = cfg.TILE_URL ||
      (fromDisk ? "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"
                : "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    L.tileLayer(tileUrl, {
      maxZoom: 18,
      attribution: cfg.TILE_ATTRIBUTION || (fromDisk && !cfg.TILE_URL ? esriAttr : osmAttr),
    }).addTo(map);
    initSlicks();
  }

  // ---------- satellite oil-slick layer (SkyTruth Cerulean, optional) ----------
  let slickLayer = null;
  function slicksUrl() {
    if (cfg.SLICKS_URL) return cfg.SLICKS_URL;
    if (!DEMO) return `${cfg.SUPABASE_URL}/functions/v1/slicks`;
    return null;   // demo: try Cerulean directly
  }
  async function loadSlicks() {
    const b = map.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(3));
    // keep the box reasonable for the API
    if (bbox[2] - bbox[0] > 9 || bbox[3] - bbox[1] > 9) { bbox.splice(0, 4, "51.5", "23.8", "54.6", "25.6"); }
    let fc = null;
    const proxy = slicksUrl();
    try {
      if (proxy) {
        const r = await fetch(`${proxy}?bbox=${bbox.join(",")}&days=30&minconf=0.9`);
        if (r.ok) fc = await r.json();
      }
      if (!fc) {
        const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 19) + "Z";
        const u = `https://api.cerulean.skytruth.org/collections/public.slick_plus/items?bbox=${bbox.join(",")}&limit=200&sortby=-slick_timestamp&datetime=${from}/..&filter=machine_confidence>0.9`;
        const r = await fetch(u);
        if (r.ok) {
          const raw = await r.json();
          fc = { type: "FeatureCollection", total: raw.numberMatched, features: (raw.features || []).map((f) => ({ type: "Feature", geometry: f.geometry,
            properties: { time: f.properties.slick_timestamp, confidence: Math.round(f.properties.machine_confidence * 100) / 100, url: f.properties.slick_url } })) };
        }
      }
    } catch { fc = null; }
    if (slickLayer) { slickLayer.remove(); slickLayer = null; }
    const note = $("slick-note");
    if (!fc) { note.textContent = t("slicksUnavailable"); return; }
    const df = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" });
    slickLayer = L.geoJSON(fc, {
      style: { color: "#7b1fa2", weight: 1.5, dashArray: "4 3", fillColor: "#ab47bc", fillOpacity: 0.25 },
      onEachFeature: (f, l) => l.bindPopup(`<b>${esc(t("satSlick"))}</b><br>${esc(df.format(new Date(f.properties.time + "Z")))}<br>${esc(t("confidence"))} ${Math.round(f.properties.confidence * 100)} %` +
        (f.properties.url ? `<br><a href="${esc(f.properties.url)}" target="_blank" rel="noopener">Cerulean ↗</a>` : "")),
    }).addTo(map);
    note.textContent = `${fc.features.length} ${t("slicksFound")} · SkyTruth Cerulean`;
  }
  function initSlicks() {
    const box = $("slick-toggle");
    if (!box) return;
    box.addEventListener("change", () => {
      if (box.checked) loadSlicks();
      else { if (slickLayer) { slickLayer.remove(); slickLayer = null; } $("slick-note").textContent = ""; }
    });
  }
  function renderMap() {
    const vis = new Set(visibleBuoys().map((b) => b.id));
    for (const id in markers) if (!vis.has(id)) { markers[id].remove(); delete markers[id]; }
    const pts = [];
    for (const b of visibleBuoys()) {
      if (b.lat == null || b.lon == null) continue;
      const st = buoyStatus(b);
      const icon = L.divIcon({
        className: "",
        html: `<div class="mk mk-${st}${b.id === S.selected ? " mk-sel" : ""}${cueFor(b.id) ? " mk-cue" : ""}"><span></span></div>`,
        iconSize: [26, 26], iconAnchor: [13, 13],
      });
      const cue = cueFor(b.id);
      const tip = `<b>${esc(buoyName(b))}</b><br>${esc(t("status_" + st))} · ${esc(t("oil"))} ${idx(b.oil_index)}` +
        (cue ? `<br>${esc(t("cueShort"))} · ${esc(everyText(cue.interval_s))}` : "");
      if (!markers[b.id]) {
        markers[b.id] = L.marker([b.lat, b.lon], { icon, keyboard: true, title: buoyName(b) }).addTo(map)
          .on("click", (e) => { if (S.reporting) setPick(e.latlng.lat, e.latlng.lng); else select(b.id); });
        markers[b.id].bindTooltip(tip, { direction: "top", offset: [0, -12] });
      } else {
        markers[b.id].setLatLng([b.lat, b.lon]).setIcon(icon).setTooltipContent(tip);
      }
      pts.push([b.lat, b.lon]);
    }
    if (!renderMap.fitted && pts.length) {
      if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 11 });
      else map.setView(pts[0], 11);
      renderMap.fitted = true;
    }
    renderReportsLayer();
    renderDriftLayer();
  }

  // ---------- (v0.7) public sheen reports on the map ----------
  let reportLayer = null, pickMarker = null;
  const KIND_ICON = { sheen: "🛢", dead_fish: "🐟", discoloured: "🟤", smell: "👃", other: "❕" };
  function renderReportsLayer() {
    if (!map) return;
    if (!reportLayer) reportLayer = L.layerGroup().addTo(map);
    reportLayer.clearLayers();
    if (!S.hasReports || !S.showReports) return;
    const df = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" });
    for (const r of S.reports) {
      const icon = L.divIcon({ className: "", html: `<div class="rp rp-${esc(r.kind)}" aria-hidden="true"><span>${KIND_ICON[r.kind] || "❕"}</span></div>`, iconSize: [24, 24], iconAnchor: [12, 22] });
      L.marker([r.lat, r.lon], { icon, keyboard: false, zIndexOffset: -100, interactive: !S.reporting }).addTo(reportLayer)
        .bindPopup(`<b>${esc(t("rep_" + r.kind))}</b><br>${esc(t("reportedBy"))} · ${esc(df.format(new Date(r.created_at)))}` +
          (r.note ? `<br><span dir="auto">${esc(r.note)}</span>` : "") + `<br><small>${esc(t("unverified"))}</small>`);
    }
  }

  // ---------- (v0.7) drift estimate ----------
  let driftLayer = null;
  function driftOrigin(a) {
    if (a.lat != null && a.lon != null) return { lat: a.lat, lon: a.lon };
    const b = S.buoys.find((x) => x.id === a.buoy_id);
    return b && b.lat != null && b.lon != null ? { lat: b.lat, lon: b.lon } : null;
  }
  const driftAlerts = () => visibleAlerts().filter((a) => !a.resolved_at && a.kind === "oil");
  let driftBusy = false;
  async function updateDrift() {
    if (driftBusy || !window.CS.drift) return;
    driftBusy = true;
    try {
      const open = driftAlerts();
      const keep = new Set(open.map((a) => String(a.id)));
      for (const k of Object.keys(S.drift)) if (!keep.has(k)) delete S.drift[k];
      for (const a of open) {
        const prev = S.drift[a.id];
        if (prev && Date.now() - prev.at < 30 * 60000) continue;
        const o = driftOrigin(a);
        if (!o) continue;
        const cond = await CS.drift.conditions(o.lat, o.lon);
        S.drift[a.id] = { at: Date.now(), ...CS.drift.estimate(o, cond, cfg.DRIFT_SITES) };
      }
    } finally { driftBusy = false; }
    scheduleLive();
  }
  function renderDriftLayer() {
    if (!map) return;
    if (!driftLayer) driftLayer = L.layerGroup().addTo(map);
    driftLayer.clearLayers();
    for (const a of driftAlerts()) {
      const d = S.drift[a.id];
      if (!d || !d.path || d.velocity.speed < 0.02) continue;
      const pts = d.path.map((p) => [p.lat, p.lon]);
      L.polyline(pts, { color: "#c0392b", weight: 2.5, dashArray: "6 6", opacity: 0.9 }).addTo(driftLayer)
        .bindTooltip(t("driftLine"), { sticky: true });
      ["6 h", "12 h", "24 h"].forEach((lab, i) => {
        L.circleMarker(pts[i + 1], { radius: 3.5, color: "#c0392b", fillColor: "#fff", fillOpacity: 1, weight: 2 }).addTo(driftLayer)
          .bindTooltip(S.lang === "ar" ? lab.replace("h", "س") : lab, { permanent: true, direction: "right", className: "drift-lab", offset: [6, 0] });
      });
      for (const h of d.hits) {
        L.circleMarker([h.site.lat, h.site.lon], { radius: 7, color: "#c0392b", weight: 2, fillColor: "#c0392b", fillOpacity: 0.25 }).addTo(driftLayer)
          .bindTooltip(`${esc((S.lang === "ar" && h.site.name_ar) || h.site.name)}: ${esc(h.already ? t("driftNear") : CS.drift.fmtHours(h.hours, S.lang))}`);
      }
    }
  }
  function driftBlock(a) {
    if (a.resolved_at || a.kind !== "oil") return "";
    const d = S.drift[a.id];
    if (!d || !d.velocity) return `<div class="drift">${ICON.drift}<span>${esc(t("driftLoading"))}</span></div>`;
    const c = d.conditions, v = d.velocity, ar = S.lang === "ar";
    const head = v.speed < 0.02 ? t("driftStill")
      : (ar ? `يتجه نحو ${CS.drift.compass(v.toDeg, "ar")} بسرعة ${(v.speed * 3.6).toFixed(1)} كم/س تقريباً`
            : `Heading ${CS.drift.compass(v.toDeg, "en")} at about ${(v.speed * 3.6).toFixed(1)} km/h`);
    const hits = d.hits.slice(0, 3).map((h) => {
      const name = (ar && h.site.name_ar) || h.site.name;
      return `<li><b>${esc(name)}</b>: ${esc(h.already ? t("driftNear") : CS.drift.fmtHours(h.hours, S.lang))}</li>`;
    }).join("");
    const wind = ar ? `الرياح ${c.windMs.toFixed(0)} م/ث من ${CS.drift.compass(c.windFromDeg, "ar")}، التيار ${(c.currentMs || 0).toFixed(2)} م/ث`
                    : `wind ${c.windMs.toFixed(0)} m/s from ${CS.drift.compass(c.windFromDeg, "en")}, current ${(c.currentMs || 0).toFixed(2)} m/s`;
    return `<div class="drift">${ICON.drift}<div>
      <div class="drift-h">${esc(t("driftTitle"))}: ${esc(head)}</div>
      ${hits ? `<div>${esc(t("driftMayReach"))}</div><ul>${hits}</ul>` : `<div>${esc(v.speed < 0.02 ? "" : t("driftNone"))}</div>`}
      <div class="drift-src">${esc(wind)} · ${esc(c.source === "live" ? t("driftLive") : t("driftTypical"))} · ${esc(t("driftRough"))}</div>
    </div></div>`;
  }

  // ---------- render ----------
  function renderHeader() {
    document.documentElement.lang = S.lang;
    document.documentElement.dir = S.lang === "ar" ? "rtl" : "ltr";
    document.title = `${t("title")} · ${t("subtitle")}`;
    $("t-title").textContent = t("title");
    $("t-sub").textContent = t("subtitle");
    $("lang").textContent = t("switchLang");
    const c = DEMO ? "demo" : S.conn;
    $("conn").className = `conn conn-${c}`;
    $("conn").innerHTML = `<span class="dot"></span>${esc(t(c === "demo" ? "demo" : c === "live" ? "live" : c === "offline" ? "offline" : "connecting"))}`;
    $("demo-banner").hidden = !DEMO;
    $("demo-text").textContent = t("demoBanner");
    $("spill").textContent = t("runSpill");
    $("sim-label").textContent = t("showSim");
    $("sim").checked = S.showSim;
    $("err").hidden = !S.error;
    $("err").textContent = S.error ? `${t("errorDb")} ${S.error}` : "";
    $("h-map").textContent = t("map");
    if ($("l-slicks")) $("l-slicks").textContent = t("slicks");
    $("h-buoys").textContent = t("buoys");
    $("h-health").textContent = t("health");
    $("l-reports").textContent = t("reportsLayer");
    $("report-open").innerHTML = `${ICON.report}${esc(t("reportBtn"))}`;
    $("rep-toggle").hidden = !S.hasReports;
    $("report-open").hidden = !S.hasReports;
    $("rep-layer").checked = S.showReports;
    renderReportForm();
    $("h-alerts").textContent = t("alerts");
    $("footer").textContent = t("footer");
  }

  let lastKpi = null;
  function renderKpis() {
    const vb = visibleBuoys();
    const online = vb.filter((b) => buoyStatus(b) !== "offline").length;
    const open = visibleAlerts().filter((a) => !a.resolved_at).length;
    const bumpOpen = lastKpi && lastKpi.open !== open, bumpOnline = lastKpi && lastKpi.online !== online;
    lastKpi = { online, open };
    const last = vb.map((b) => b.last_seen).filter(Boolean).sort().pop();
    $("kpis").innerHTML = `
      <div class="kpi"><div class="kpi-v${bumpOnline ? " bump" : ""}">${online}<small>/${vb.length}</small></div><div class="kpi-l">${esc(t("buoysOnline"))}</div></div>
      <div class="kpi ${open ? "kpi-alert" : ""}"><div class="kpi-v${bumpOpen ? " bump" : ""}">${open ? ICON.alert : ""}${open}</div><div class="kpi-l">${esc(t("openAlerts"))}</div></div>
      <div class="kpi"><div class="kpi-v kpi-small">${esc(ago(last))}</div><div class="kpi-l">${esc(t("lastReading"))}</div></div>`;
  }

  function renderBuoys() {
    const list = visibleBuoys();
    $("buoy-list").innerHTML = list.map((b) => {
      const st = buoyStatus(b);
      return `<button class="buoy ${b.id === S.selected ? "sel" : ""}" data-id="${esc(b.id)}">
        <div class="buoy-top"><span class="buoy-name">${esc(buoyName(b))}</span>${pill(st)}</div>
        <div class="buoy-vals">
          <span><i>${esc(t("oil"))}</i>${idx(b.oil_index)}</span>
          <span><i>${esc(t("algae"))}</i>${idx(b.algae_index)}</span>
          <span><i>${esc(t("turbidity"))}</i>${idx(b.turbidity_index)}</span>
        </div>
        ${classChip(b)}
        <div class="buoy-meta">${esc(t("water"))} ${num(b.water_temp_c)} °C · ${esc(t("battery"))} ${b.battery_pct != null ? b.battery_pct + "%" : "–"} · ${esc(t("seen"))} ${esc(ago(b.last_seen))}</div>
        ${cueFor(b.id) ? `<div class="buoy-cue">${ICON.sat}<span>${esc(t("cueBadge"))} · ${esc(everyText(cueFor(b.id).interval_s))} · ${esc(leftText(cueFor(b.id).expires_at))}${cueFor(b.id).reason ? `<small>${esc(cueReason(cueFor(b.id)))}</small>` : ""}</span></div>` : ""}
        ${b.leak ? `<div class="buoy-leak">${ICON.alert}${esc(t("leak"))}${b.box_rh != null ? ` (${Math.round(b.box_rh)} %RH)` : ""}</div>` : ""}
      </button>`;
    }).join("");
    $("buoy-list").querySelectorAll(".buoy").forEach((el) => el.addEventListener("click", () => select(el.dataset.id)));
  }

  // (v0.9) what the on-buoy classifier says the glow looks like
  const KIND_CLASS = { clean: "c-clean", oil: "c-oil", algae: "c-algae", mud: "c-mud", false_alarm: "c-false" };
  function classLabel(lab) {
    const key = "cl_" + String(lab || "").toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const tr = t(key);
    return tr !== key ? tr : lab;
  }
  function classChip(b, long) {
    if (!b || !b.class_label || b.class_p == null) return "";
    const unsure = b.class_p < 0.6;
    const pct = Math.round(b.class_p * 100);
    const what = unsure ? `${t("clUnsure")} (${classLabel(b.class_label)}?)` : classLabel(b.class_label);
    return `<div class="cls ${unsure ? "c-unsure" : KIND_CLASS[b.class_kind] || ""}${long ? " cls-long" : ""}" title="${esc(t("clHelp"))}">
      <span class="cls-dot"></span><span>${esc(t("clLooks"))} <b>${esc(what)}</b></span><span class="cls-p">${pct}%</span></div>`;
  }
  function cueReason(c) {
    if (c.distance_km != null) return S.lang === "ar" ? `بقعة رصدها القمر الصناعي على بُعد ${Number(c.distance_km).toFixed(1)} كم` : `satellite slick ${Number(c.distance_km).toFixed(1)} km away`;
    return c.reason || "";
  }
  const seenAlerts = new Set();
  let alertsPrimed = false;
  function alertCard(a) {
    const fresh = alertsPrimed && !seenAlerts.has(a.id);
    seenAlerts.add(a.id);
    const b = S.buoys.find((x) => x.id === a.buoy_id) || a.buoys || {};
    const name = (S.lang === "ar" && (b.name_ar || a.buoys?.name_ar)) || b.name || a.buoys?.name || a.buoy_id;
    const thr = S.thresholds[a.kind];
    const ratio = thr && a.value != null ? (a.value / thr).toFixed(1) : null;
    const text = S.lang === "ar" ? a.summary_ar : a.summary_en;
    const open = !a.resolved_at;
    return `<article class="alert ${open ? "open" : "closed"}${fresh ? " fresh" : ""} sev-${esc(a.severity || "low")}" data-buoy="${esc(a.buoy_id)}">
      <header>
        <span class="kind k-${esc(a.kind)}">${esc(t(a.kind))}</span>
        <span class="sev">${open ? ICON.alert : ""}${esc(t("sev_" + (a.severity || "low")))}</span>
        <span class="alert-buoy">${esc(name)}</span>
      </header>
      ${text ? `<p class="summary">${esc(text)}</p><div class="src">${esc(t("src_" + (a.summary_source || "template")))}</div>` : ""}
      ${open ? classChip(S.buoys.find((x) => x.id === a.buoy_id), true) : ""}
      ${driftBlock(a)}
      <footer>
        <span>${esc(t("started"))} ${esc(ago(a.started_at))}</span>
        ${open ? "" : `<span>${esc(t("lasted"))} ${esc(duration(a.started_at, a.resolved_at))}</span>`}
        ${ratio ? `<span>${esc(t("peak"))} ${ratio} ${esc(t("xLevel"))}</span>` : ""}
        <span>${esc(countReadings(a.readings_count || 1))}</span>
      </footer>
    </article>`;
  }

  function renderAlerts() {
    const all = visibleAlerts();
    const open = all.filter((a) => !a.resolved_at);
    const closed = all.filter((a) => a.resolved_at).slice(0, 15);
    $("alerts-open").innerHTML = open.length ? open.map(alertCard).join("") : `<p class="empty">${ICON.ok}${esc(t("noAlerts"))}</p>`;
    $("h-resolved").textContent = `${t("resolved")} (${closed.length})`;
    $("alerts-closed").innerHTML = closed.length ? closed.map(alertCard).join("") : `<p class="empty">${esc(t("noResolved"))}</p>`;
    document.querySelectorAll(".alert").forEach((el) => el.addEventListener("click", () => select(el.dataset.buoy)));
    alertsPrimed = true;
  }

  let chartFor = null;
  function renderCharts() {
    const b = S.buoys.find((x) => x.id === S.selected);
    const animate = chartFor !== S.selected && S.readings.length > 1;
    if (animate) chartFor = S.selected;
    $("h-charts").textContent = b ? `${t("readingsFor")} · ${buoyName(b)}` : t("readingsFor");
    const rows = S.readings;
    const series = (f) => rows.map((r) => ({ t: new Date(r.received_at).getTime(), v: r[f] }));
    const common = { noData: t("noData"), alertLabel: t("alertLevel"), locale: locale(), animate };
    CS.chart($("c-oil"), { ...common, title: t("oilGlow"), points: series("oil_index"), threshold: S.thresholds.oil, color: "#5fc8ff" });
    CS.chart($("c-algae"), { ...common, title: t("algaeGlow"), points: series("algae_index"), threshold: S.thresholds.algae, color: "#6fe39a" });
    CS.chart($("c-turb"), { ...common, title: t("turbidityLong"), points: series("turbidity_index"), threshold: S.thresholds.turbidity, color: "#f2c77a" });
    // (v0.7) buoy health: battery, box humidity (leak), box temperature (too hot to charge)
    const hc = { noData: t("noData"), locale: locale(), raw: true, height: 110, animate, color: "#a9b8c8" };
    CS.chart($("c-batt"), { ...hc, title: t("hBattery"), points: series("battery_v"), threshold: 3.45, below: true, alertLabel: t("lowBattery"), unit: "V", decimals: 2, minSpan: 0.05 });
    CS.chart($("c-rh"), { ...hc, title: t("hHumidity"), points: series("box_rh"), threshold: 85, alertLabel: t("leakLevel"), unit: "%", decimals: 0, minSpan: 3 });
    CS.chart($("c-boxt"), { ...hc, title: t("hBoxTemp"), points: series("box_temp_c"), threshold: 45, alertLabel: t("tooHot"), unit: "°C", decimals: 0, minSpan: 2 });
    $("table-toggle").textContent = S.showTable ? t("hideTable") : t("showTable");
    $("table-wrap").hidden = !S.showTable;
    if (S.showTable) {
      const tf = new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      $("table-wrap").innerHTML = `<table><thead><tr><th>${esc(t("time"))}</th><th>${esc(t("oil"))}</th><th>${esc(t("algae"))}</th><th>${esc(t("turbidity"))}</th><th>${esc(t("water"))} °C</th><th>${esc(t("note"))}</th></tr></thead><tbody>${
        rows.slice(-20).reverse().map((r) => `<tr><td>${tf.format(new Date(r.received_at))}</td><td>${idx(r.oil_index, 2)}</td><td>${idx(r.algae_index, 2)}</td><td>${idx(r.turbidity_index, 2)}</td><td>${num(r.water_temp_c)}</td><td>${esc(r.note || "")}</td></tr>`).join("")
      }</tbody></table>`;
    }
  }

  function renderAll() { renderHeader(); renderKpis(); renderMap(); renderBuoys(); renderAlerts(); renderCharts(); }
  function renderLive() { renderKpis(); renderMap(); renderBuoys(); renderAlerts(); renderCharts(); }

  // ---------- actions ----------
  async function select(id) {
    if (!id) return;
    S.selected = id;
    try { S.readings = await src.readings(id); S.error = null; } catch (e) { S.error = e.message; }
    renderAll();
  }

  async function loadAll() {
    try {
      S.thresholds = Object.assign(S.thresholds, await src.thresholds());
      S.buoys = await src.buoys();
      S.alerts = await src.alerts();
      S.error = null;
      if (src.cues) { try { S.cues = await src.cues(); S.hasCues = true; } catch { S.cues = []; S.hasCues = false; } }
      if (src.reports) { try { S.reports = await src.reports(); S.hasReports = true; } catch { S.reports = []; S.hasReports = false; } }
      const vis = visibleBuoys();
      if (!S.selected || !vis.find((b) => b.id === S.selected)) {
        const withAlert = vis.find((b) => openAlertsFor(b.id).length);
        S.selected = (withAlert || vis[0] || {}).id || null;
      }
      if (S.selected) S.readings = await src.readings(S.selected);
    } catch (e) {
      S.error = e.message;
    }
    renderAll();
    document.body.classList.remove("loading");
    updateDrift();
  }

  // ---------- live updates ----------
  function onReading(r) {
    if (!r) return;
    const b = S.buoys.find((x) => x.id === r.buoy_id);
    if (b) {
      Object.assign(b, {
        last_seen: r.received_at, oil_index: r.oil_index, algae_index: r.algae_index, turbidity_index: r.turbidity_index,
        water_temp_c: r.water_temp_c ?? b.water_temp_c, battery_v: r.battery_v ?? b.battery_v,
        battery_pct: r.battery_pct ?? b.battery_pct, alerts: r.alerts,
        box_rh: r.box_rh ?? b.box_rh, leak: r.leak ?? b.leak,
        class_label: r.class_label ?? b.class_label, class_kind: r.class_kind ?? b.class_kind, class_p: r.class_p ?? b.class_p,
      });
      if (r.lat != null && r.lon != null) { b.lat = r.lat; b.lon = r.lon; }
    } else {
      loadAll();   // a new buoy appeared
      return;
    }
    if (r.buoy_id === S.selected) {
      S.readings.push(r);
      if (S.readings.length > 150) S.readings.shift();
    }
    scheduleLive();
  }
  function onAlert(a) {
    if (!a || a.id == null) return;
    const i = S.alerts.findIndex((x) => x.id === a.id);
    if (i >= 0) S.alerts[i] = { ...S.alerts[i], ...a };
    else S.alerts.unshift(a);
    scheduleLive();
    if (a.kind === "oil") updateDrift();
  }
  function onCue(c, old) {
    if (c && c.buoy_id) { S.cues = S.cues.filter((x) => x.buoy_id !== c.buoy_id).concat([c]); S.hasCues = true; }
    else if (old && old.buoy_id) S.cues = S.cues.filter((x) => x.buoy_id !== old.buoy_id);
    scheduleLive();
  }
  function onReport(r) {
    if (!r || r.id == null || S.reports.some((x) => x.id === r.id)) return;
    S.reports.unshift(r);
    scheduleLive();
  }

  // ---------- (v0.7) report-a-sheen form ----------
  function inWaters(lat, lon) { return lat >= 22 && lat <= 27 && lon >= 51 && lon <= 57; }
  function setPick(lat, lon) {
    S.pick = { lat, lon };
    if (pickMarker) pickMarker.setLatLng([lat, lon]);
    else pickMarker = L.marker([lat, lon], { draggable: true, title: t("repLocation") }).addTo(map)
      .on("dragend", (e) => { const p = e.target.getLatLng(); S.pick = { lat: p.lat, lon: p.lng }; renderReportForm(); });
    renderReportForm();
  }
  function closeReport() {
    S.reporting = false; S.pick = null; S.reportMsg = null;
    if (pickMarker) { pickMarker.remove(); pickMarker = null; }
    renderReportForm();
  }
  function renderReportForm() {
    const f = $("report-panel");
    f.hidden = !S.reporting;
    $("map").classList.toggle("picking", S.reporting);
    if (!S.reporting) return;
    $("rep-h").textContent = t("reportTitle");
    $("rep-help").textContent = t("reportHelp");
    $("rep-l-kind").textContent = t("repKind");
    const sel = $("rep-kind"), cur = sel.value || "sheen";
    sel.innerHTML = ["sheen", "dead_fish", "discoloured", "smell", "other"].map((k) => `<option value="${k}">${esc(t("rep_" + k))}</option>`).join("");
    sel.value = cur;
    $("rep-l-where").textContent = t("repLocation");
    $("rep-where").textContent = S.pick ? `${S.pick.lat.toFixed(3)}, ${S.pick.lon.toFixed(3)}` : t("repPickHint");
    $("rep-gps").textContent = t("repUseGps");
    $("rep-l-note").textContent = t("repNote");
    $("rep-note").placeholder = t("repNotePh");
    $("rep-privacy").textContent = t("repPrivacy");
    $("rep-send").textContent = t("repSend");
    $("rep-cancel").textContent = t("repCancel");
    $("rep-send").disabled = !S.pick;
    const m = $("rep-msg");
    m.hidden = !S.reportMsg;
    m.className = `rep-msg ${S.reportMsg && S.reportMsg.ok ? "ok" : "bad"}`;
    m.textContent = S.reportMsg ? t(S.reportMsg.key) + (S.reportMsg.extra ? " " + S.reportMsg.extra : "") : "";
  }
  async function sendReport(e) {
    e.preventDefault();
    if (!S.pick) return;
    if (!inWaters(S.pick.lat, S.pick.lon)) { S.reportMsg = { ok: false, key: "repOutside" }; renderReportForm(); return; }
    $("rep-send").disabled = true;
    try {
      await src.submitReport({ kind: $("rep-kind").value, lat: S.pick.lat, lon: S.pick.lon, note: $("rep-note").value.trim(), lang: S.lang });
      $("rep-note").value = "";
      if (pickMarker) { pickMarker.remove(); pickMarker = null; }
      S.pick = null;
      S.reportMsg = { ok: true, key: "repThanks" };
      if (!DEMO && src.reports) { try { S.reports = await src.reports(); } catch { /* realtime will bring it */ } }
    } catch (err) {
      S.reportMsg = { ok: false, key: "repFailed", extra: err.message };
    }
    renderReportForm();
    renderReportsLayer();
  }
  let pending = false;
  function scheduleLive() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; renderLive(); });
  }

  // ---------- start ----------
  document.addEventListener("DOMContentLoaded", async () => {
    $("lang").addEventListener("click", () => { S.lang = S.lang === "en" ? "ar" : "en"; safeSet("cs-lang", S.lang); renderAll(); });
    $("sim").addEventListener("change", (e) => { S.showSim = e.target.checked; safeSet("cs-sim", S.showSim ? "1" : "0"); renderMap.fitted = false; loadAll(); });
    $("spill").addEventListener("click", () => src.runSpill && src.runSpill());
    $("table-toggle").addEventListener("click", () => { S.showTable = !S.showTable; renderCharts(); });
    $("report-open").addEventListener("click", () => { S.reporting = true; S.reportMsg = null; renderReportForm(); $("report-panel").scrollIntoView({ block: "nearest", behavior: "smooth" }); });
    $("rep-cancel").addEventListener("click", closeReport);
    $("report-panel").addEventListener("submit", sendReport);
    $("rep-layer").addEventListener("change", (e) => { S.showReports = e.target.checked; safeSet("cs-reports", S.showReports ? "1" : "0"); renderReportsLayer(); });
    $("rep-gps").addEventListener("click", () => {
      if (!navigator.geolocation) { S.reportMsg = { ok: false, key: "repNoGps" }; renderReportForm(); return; }
      navigator.geolocation.getCurrentPosition(
        (p) => { setPick(p.coords.latitude, p.coords.longitude); map.setView([p.coords.latitude, p.coords.longitude], Math.max(map.getZoom(), 12)); },
        () => { S.reportMsg = { ok: false, key: "repNoGps" }; renderReportForm(); },
        { enableHighAccuracy: true, timeout: 10000 });
    });
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(renderCharts, 150); });

    initMap();
    map.on("click", (e) => { if (S.reporting) setPick(e.latlng.lat, e.latlng.lng); });
    renderHeader();
    await loadAll();
    src.subscribe({ onReading, onAlert, onCue, onReport, onStatus: (s) => { S.conn = s; renderHeader(); } });
    if (!DEMO) setInterval(loadAll, 30000);          // safety net if live updates drop
    setInterval(() => { renderKpis(); renderBuoys(); renderAlerts(); }, 10000);   // refresh "x min ago"
    setInterval(updateDrift, 5 * 60000);              // re-check drift (each estimate is cached for 30 min)
    window.__cs = S;                                   // for debugging in the browser console
  });
})();
