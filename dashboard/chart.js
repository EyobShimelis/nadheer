// Small SVG line chart: one series, a dashed alert-level line,
// red dots on readings above it, and a hover crosshair + tooltip.
window.CS = window.CS || {};

CS.chart = function (el, opts) {
  const { points, threshold, title, noData, alertLabel, locale } = opts;
  const raw = !!opts.raw;          // (v0.6) health charts: real values (volts, °C, %), not "signal above clean water"
  const unit = opts.unit || "";
  el.innerHTML = "";
  if (opts.color) el.style.setProperty("--series", opts.color);
  el.setAttribute("dir", "ltr");
  const head = document.createElement("div");
  head.className = "chart-title";
  head.textContent = title;
  el.appendChild(head);

  // Readings are "signal above clean water". Small negatives are just noise
  // below the baseline, so they are drawn as 0.
  const pts = points.filter((p) => p.v !== null && p.v !== undefined && Number.isFinite(p.v))
    .map((p) => ({ t: p.t, v: raw ? p.v : Math.max(0, p.v) }));
  if (pts.length < 2) {
    const e = document.createElement("div");
    e.className = "chart-empty";
    e.textContent = noData;
    el.appendChild(e);
    return;
  }

  const W = Math.max(280, el.clientWidth || 600), H = opts.height || 150;
  const m = { l: 40, r: 14, t: 10, b: 22 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const vals = pts.map((p) => p.v);
  let yMax = Math.max(...vals, threshold ? threshold * 1.4 : 1);
  let yMin = Math.min(0, ...vals);
  if (raw) {                       // zoom to the data, keep the limit line in view only if it is close
    const lo = Math.min(...vals), hi = Math.max(...vals), pad = Math.max((hi - lo) * 0.15, opts.minSpan || 0.5);
    yMin = lo - pad; yMax = hi + pad;
    if (threshold && threshold > yMax && threshold < hi + 3 * (hi - lo + pad)) yMax = threshold + pad * 0.5;
    if (threshold && threshold < yMin && threshold > lo - 3 * (hi - lo + pad)) yMin = threshold - pad * 0.5;   // (v0.7) limits below the data, e.g. low battery
  }
  const step = niceStep((yMax - yMin) / 4);
  yMax = Math.ceil(yMax / step) * step;
  yMin = Math.floor(yMin / step) * step;
  const x = (t) => m.l + (t1 === t0 ? iw / 2 : ((t - t0) / (t1 - t0)) * iw);
  const y = (v) => m.t + ih - ((v - yMin) / (yMax - yMin)) * ih;

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", H);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", title);
  const add = (tag, attrs, parent = svg) => {
    const n = document.createElementNS(ns, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    parent.appendChild(n);
    return n;
  };

  // grid + y labels
  for (let v = yMin; v <= yMax + 1e-9; v += step) {
    add("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: "grid" });
    const tx = add("text", { x: m.l - 6, y: y(v) + 4, class: "axis", "text-anchor": "end" });
    tx.textContent = fmt(v);
  }
  // x labels (4 times)
  const tf = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  for (let i = 0; i <= 3; i++) {
    const t = t0 + ((t1 - t0) * i) / 3;
    const tx = add("text", { x: x(t), y: H - 6, class: "axis", "text-anchor": i === 0 ? "start" : i === 3 ? "end" : "middle" });
    tx.textContent = tf.format(new Date(t));
  }
  // alert level
  if (threshold && threshold <= yMax && threshold >= yMin) {
    add("line", { x1: m.l, x2: W - m.r, y1: y(threshold), y2: y(threshold), class: "thr" });
    const tl = add("text", { x: m.l + 4, y: y(threshold) - 4, class: "thr-label", "text-anchor": "start" });
    tl.textContent = alertLabel;
  }
  // series: smooth (monotone, never overshoots the real values) with a soft gradient under it
  const XY = pts.map((p) => [x(p.t), y(p.v)]);
  const d = monotonePath(XY);
  const gid = "g" + Math.random().toString(36).slice(2, 8);
  const defs = add("defs", {});
  const lg = add("linearGradient", { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  add("stop", { offset: "0%", class: "area-top" }, lg);
  add("stop", { offset: "100%", class: "area-bottom" }, lg);
  const base = y(raw ? yMin : Math.max(yMin, 0));
  add("path", { d: `${d}L${XY[XY.length - 1][0].toFixed(1)},${base.toFixed(1)}L${XY[0][0].toFixed(1)},${base.toFixed(1)}Z`, fill: `url(#${gid})`, class: "area" + (opts.animate ? " fade-in" : "") });
  const line = add("path", { d, class: "series" });
  if (opts.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    line.dataset.draw = "1";
  }
  // last value: a dot that marks "now"
  const last = XY[XY.length - 1];
  add("circle", { cx: last[0], cy: last[1], r: 3.5, class: "now-dot" });
  if (threshold) {
    // (v0.7) opts.below: the bad side is under the line (battery), otherwise above it
    for (const p of pts) if (opts.below ? p.v < threshold : p.v > threshold) add("circle", { cx: x(p.t), cy: y(p.v), r: 3.2, class: "over" });
  }

  // hover
  const cross = add("line", { y1: m.t, y2: m.t + ih, class: "cross", visibility: "hidden" });
  const dot = add("circle", { r: 4, class: "hover-dot", visibility: "hidden" });
  const hit = add("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" });
  el.appendChild(svg);
  if (line.dataset.draw) {
    const L = line.getTotalLength();
    line.style.strokeDasharray = L; line.style.strokeDashoffset = L;
    line.getBoundingClientRect();
    line.style.transition = "stroke-dashoffset 900ms cubic-bezier(.2,.7,.2,1)";
    line.style.strokeDashoffset = 0;
    setTimeout(() => { line.style.strokeDasharray = ""; line.style.transition = ""; }, 950);
  }
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  el.appendChild(tip);
  const tfl = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const move = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p.t) - px) < Math.abs(x(best.t) - px)) best = p;
    const bx = x(best.t), by = y(best.v);
    cross.setAttribute("x1", bx); cross.setAttribute("x2", bx); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", bx); dot.setAttribute("cy", by); dot.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${fmt(best.v)}${unit ? " " + unit : ""}</b> · ${tfl.format(new Date(best.t))}`;
    const left = (bx / W) * r.width;
    tip.style.left = Math.min(Math.max(left, 50), r.width - 50) + "px";
    tip.style.top = (by / H) * r.height - 34 + 26 + "px";
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; };
  hit.addEventListener("mousemove", (e) => move(e.clientX));
  hit.addEventListener("touchmove", (e) => { move(e.touches[0].clientX); e.preventDefault(); }, { passive: false });
  hit.addEventListener("mouseleave", hide);
  hit.addEventListener("touchend", hide);

  // Fritsch–Carlson monotone cubic: smooth, but never bends past the real readings
  function monotonePath(P) {
    const n = P.length;
    if (n < 3) return P.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    const dx = [], dy = [], m = [];
    for (let i = 0; i < n - 1; i++) { dx[i] = P[i + 1][0] - P[i][0] || 1e-6; dy[i] = P[i + 1][1] - P[i][1]; m[i] = dy[i] / dx[i]; }
    const t = [m[0]];
    for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
    t[n - 1] = m[n - 2];
    let out = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      out += `C${(P[i][0] + h).toFixed(1)},${(P[i][1] + h * t[i]).toFixed(1)} ${(P[i + 1][0] - h).toFixed(1)},${(P[i + 1][1] - h * t[i + 1]).toFixed(1)} ${P[i + 1][0].toFixed(1)},${P[i + 1][1].toFixed(1)}`;
    }
    return out;
  }
  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  function fmt(v) {
    if (raw && opts.decimals != null) return v.toFixed(opts.decimals);
    return Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString();
  }
};
