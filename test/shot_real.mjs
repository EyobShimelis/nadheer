import puppeteer from "puppeteer-core";
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket|realtime/i.test(m.text())) errors.push(m.text()); });
await page.setViewport({ width: 1400, height: 1000 });
// point the real (non-demo) code path at the local stand-in
await page.setRequestInterception(true);
page.on("request", (r) => {
  if (r.url().endsWith("/config.js")) {
    r.respond({ contentType: "application/javascript", body: `window.CS_CONFIG={SUPABASE_URL:"http://127.0.0.1:8799",SUPABASE_ANON_KEY:"test-anon-key",OFFLINE_AFTER_MIN:15,MAP_CENTER:[24.1,52.6],MAP_ZOOM:8};` });
  } else r.continue();
});
await page.evaluateOnNewDocument(() => localStorage.setItem("cs-lang", "en"));
await page.goto("file:///home/claude/sw/dashboard/index.html", { waitUntil: "load" });
await new Promise((r) => setTimeout(r, 2500));
await page.evaluate(() => { const b = document.querySelector(".buoy[data-id=\"sentinel-02\"]"); if (b) b.click(); });
await new Promise((r) => setTimeout(r, 1000));
await page.evaluate(() => { const t = document.getElementById("table-toggle"); if (t) t.click(); });
await new Promise((r) => setTimeout(r, 4000));
await page.screenshot({ path: "/home/claude/sw/test/dash-real.png", fullPage: true });
const st = await page.evaluate(() => ({ demoBanner: !document.getElementById("demo-banner").hidden, err: document.getElementById("err").textContent, buoys: window.__cs.buoys.length, alerts: window.__cs.alerts.map(a => [a.buoy_id, a.severity, (a.summary_en||"").slice(0,40)]), readings: window.__cs.readings.length, sel: window.__cs.selected }));
console.log(JSON.stringify(st, null, 1));
const seen = await (await fetch("http://127.0.0.1:8799/__seen")).json();
console.log("QUERIES:\n" + [...new Set(seen.filter(s => !s.startsWith("OPTIONS")))].join("\n"));
console.log("ERRORS:", errors.join("\n") || "none");
await browser.close();
