// =============================================================
//  Drift estimate: "this oil may reach the Mirfa intake in about X hours".
//
//  A ROUGH, first-guess estimate, shown as one. It uses the common
//  rule of thumb for oil on the sea surface:
//
//      oil drift  =  surface current  +  3 % of the wind speed (downwind)
//
//  Wind comes from the free Open-Meteo forecast API, surface current from
//  the free Open-Meteo marine API (both no key, non-commercial use). If they
//  can't be reached, typical December values for the Al Dhafra coast are
//  used and the estimate says so.
//
//  It is NOT a drift model (no tides, no coastline, no spreading). For real
//  response planning use OpenDrift / GNOME with proper current data.
//  Pure functions on top, browser fetch at the bottom; works in Node for tests.
// =============================================================
(function (root) {
  const R_EARTH = 6371000;
  const WIND_FACTOR = 0.03;          // oil moves at ~3 % of the wind speed
  const REACH_KM = 3;                // "may reach" if the path passes within this distance
  const MAX_HOURS = 48;              // ignore anything further out than this
  const MIN_SPEED = 0.02;            // m/s; slower than this = "staying put"

  // Places to protect. Coordinates for the two plants are from the Global Energy
  // Monitor plant tracker; the others are approximate. Edit or add in config.js
  // (window.CS_CONFIG.DRIFT_SITES = [{ name, name_ar, kind, lat, lon }, ...]).
  const DEFAULT_SITES = [
    { name: "Mirfa water and power plant intake", name_ar: "مأخذ محطة المرفأ للمياه والكهرباء", kind: "intake", lat: 24.121, lon: 53.447 },
    { name: "Shuweihat water and power plant intake", name_ar: "مأخذ مجمع الشويهات للمياه والكهرباء", kind: "intake", lat: 24.165, lon: 52.569 },
    { name: "Jebel Dhanna beach", name_ar: "شاطئ جبل الظنة", kind: "beach", lat: 24.185, lon: 52.612 },
    { name: "Al Mirfa beach and port", name_ar: "شاطئ وميناء المرفأ", kind: "beach", lat: 24.104, lon: 53.462 },
    { name: "Marawah marine reserve", name_ar: "محمية مروح البحرية", kind: "reserve", lat: 24.30, lon: 53.30 },
    { name: "Sir Bani Yas Island", name_ar: "جزيرة صير بني ياس", kind: "beach", lat: 24.31, lon: 52.60 },
    { name: "Delma Island", name_ar: "جزيرة دلما", kind: "beach", lat: 24.50, lon: 52.31 },
    { name: "Al Sila beach", name_ar: "شاطئ السلع", kind: "beach", lat: 24.05, lon: 51.75 },
  ];

  // Typical December conditions (used only when live data can't be fetched):
  // Shamal wind from the north-west, weak tidal-residual current along the coast.
  const TYPICAL = { windMs: 6, windFromDeg: 315, currentMs: 0.10, currentToDeg: 90, source: "typical" };

  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => ((r * 180) / Math.PI + 360) % 360;

  function distanceKm(a, b) {
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return (2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)))) / 1000;
  }
  // bearing from a to b, degrees clockwise from north
  function bearingDeg(a, b) {
    const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
    return deg(Math.atan2(y, x));
  }
  // vector (east, north) in m/s for a speed going TOWARDS a compass direction
  const vecTo = (speed, toDeg) => ({ e: speed * Math.sin(rad(toDeg)), n: speed * Math.cos(rad(toDeg)) });

  // oil drift velocity from wind (meteorological: direction it blows FROM) and current (direction it flows TO)
  function driftVelocity(c) {
    const w = vecTo(c.windMs * WIND_FACTOR, (c.windFromDeg + 180) % 360);
    const cur = vecTo(c.currentMs || 0, c.currentToDeg || 0);
    const e = w.e + cur.e, n = w.n + cur.n;
    return { e, n, speed: Math.hypot(e, n), toDeg: deg(Math.atan2(e, n)) };
  }

  // where the oil would be after `hours` on a straight path (for drawing the arrow)
  function project(origin, v, hours) {
    const d = v.speed * hours * 3600;
    const dLat = (v.n * hours * 3600) / R_EARTH;
    const dLon = (v.e * hours * 3600) / (R_EARTH * Math.cos(rad(origin.lat)));
    return { lat: origin.lat + deg(dLat) - (deg(dLat) > 180 ? 360 : 0), lon: origin.lon + deg(dLon) - (deg(dLon) > 180 ? 360 : 0), km: d / 1000 };
  }

  // For each site: does the straight drift path pass within REACH_KM, and when?
  function estimate(origin, conditions, sites) {
    const v = driftVelocity(conditions);
    const list = sites || DEFAULT_SITES;
    const hits = [];
    if (v.speed >= MIN_SPEED) {
      for (const s of list) {
        const dKm = distanceKm(origin, s);
        const off = rad(((bearingDeg(origin, s) - v.toDeg + 540) % 360) - 180);   // angle between path and site
        const along = dKm * Math.cos(off), across = Math.abs(dKm * Math.sin(off));
        if (dKm <= REACH_KM) { hits.push({ site: s, km: dKm, hours: 0, closestKm: dKm, already: true }); continue; }
        if (along <= 0 || across > REACH_KM) continue;
        const hours = ((along - Math.sqrt(Math.max(0, REACH_KM ** 2 - across ** 2))) * 1000) / v.speed / 3600;
        if (hours <= MAX_HOURS) hits.push({ site: s, km: dKm, hours: Math.max(0, hours), closestKm: across, already: false });
      }
    }
    hits.sort((a, b) => a.hours - b.hours);
    return { velocity: v, conditions, hits, path: [origin, project(origin, v, 6), project(origin, v, 12), project(origin, v, 24)] };
  }

  // "about 6 h", "about 40 min", with a rough range (the inputs are rough)
  function fmtHours(h, lang) {
    const ar = lang === "ar";
    if (h < 1) { const m = Math.max(5, Math.round((h * 60) / 5) * 5); return ar ? `نحو ${m} دقيقة` : `about ${m} min`; }
    const v = h < 10 ? Math.round(h * 2) / 2 : Math.round(h);
    return ar ? `نحو ${v} ساعة` : `about ${v} h`;
  }
  const COMPASS_EN = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const COMPASS_AR = ["الشمال", "الشمال الشرقي", "الشرق", "الجنوب الشرقي", "الجنوب", "الجنوب الغربي", "الغرب", "الشمال الغربي"];
  const compass = (d, lang) => (lang === "ar" ? COMPASS_AR : COMPASS_EN)[Math.round(d / 45) % 8];

  // ---------- live conditions (browser) ----------
  const cache = new Map();   // "lat,lon" rounded -> { at, value }
  const toMs = (v, unit) => {
    if (v == null || !Number.isFinite(v)) return null;
    const u = String(unit || "").toLowerCase();
    if (u.includes("km")) return v / 3.6;
    if (u.includes("kn")) return v * 0.514444;
    if (u.includes("mp")) return v * 0.44704;
    return v;                                  // m/s
  };
  function nearestHour(times) {
    const now = Date.now();
    let best = 0, bd = Infinity;
    (times || []).forEach((t, i) => { const d = Math.abs(new Date(t + "Z") - now); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  async function getJson(url, ms) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), ms || 6000) : null;
    try { const r = await fetch(url, ctl ? { signal: ctl.signal } : {}); return r.ok ? await r.json() : null; }
    catch { return null; } finally { if (timer) clearTimeout(timer); }
  }
  async function conditions(lat, lon) {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const c = cache.get(key);
    if (c && Date.now() - c.at < 30 * 60000) return c.value;
    const q = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&timezone=GMT&forecast_days=1`;
    const [wx, sea] = await Promise.all([
      getJson(`https://api.open-meteo.com/v1/forecast?${q}&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms`),
      getJson(`https://marine-api.open-meteo.com/v1/marine?${q}&hourly=ocean_current_velocity,ocean_current_direction`),
    ]);
    let value = { ...TYPICAL };
    if (wx && wx.hourly && wx.hourly.time) {
      const i = nearestHour(wx.hourly.time);
      const ws = toMs(wx.hourly.wind_speed_10m?.[i], wx.hourly_units?.wind_speed_10m);
      const wd = wx.hourly.wind_direction_10m?.[i];
      if (ws != null && Number.isFinite(wd)) value = { ...value, windMs: ws, windFromDeg: wd, source: "live" };
    }
    if (sea && sea.hourly && sea.hourly.time) {
      const i = nearestHour(sea.hourly.time);
      const cs = toMs(sea.hourly.ocean_current_velocity?.[i], sea.hourly_units?.ocean_current_velocity);
      const cd = sea.hourly.ocean_current_direction?.[i];          // Open-Meteo: direction the current flows TO
      if (cs != null && Number.isFinite(cd)) value = { ...value, currentMs: cs, currentToDeg: cd, currentLive: true };
    }
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  const api = { DEFAULT_SITES, TYPICAL, WIND_FACTOR, REACH_KM, MAX_HOURS, distanceKm, bearingDeg, driftVelocity, project, estimate, fmtHours, compass, conditions, toMs };
  root.CS = root.CS || {};
  root.CS.drift = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
