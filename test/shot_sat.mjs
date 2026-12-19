import puppeteer from "puppeteer-core";
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
await page.setViewport({ width: 1400, height: 950 });
// fake Cerulean answer (the sandbox has no internet); same shape as the real API
await page.setRequestInterception(true);
page.on("request", (r) => {
  if (r.url().includes("api.cerulean.skytruth.org")) {
    const poly = (x, y) => ({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[x, y], [x + 0.12, y + 0.02], [x + 0.14, y + 0.07], [x + 0.02, y + 0.06], [x, y]]] },
      properties: { slick_timestamp: "2026-12-01T02:23:04", machine_confidence: 0.96, slick_url: "https://cerulean.skytruth.org/slicks/5744015" } });
    r.respond({ contentType: "application/geo+json", headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ numberMatched: 3, features: [poly(52.9, 24.6), poly(53.3, 24.9), poly(52.2, 24.45)] }) });
  } else r.continue();
});
await page.evaluateOnNewDocument(() => localStorage.setItem("cs-lang", "en"));
await page.goto("file:///home/claude/sw/dashboard/index.html?demo=1", { waitUntil: "load" });
await new Promise((r) => setTimeout(r, 2500));
await page.click("#slick-toggle");
await new Promise((r) => setTimeout(r, 2500));
const note = await page.$eval("#slick-note", (e) => e.textContent);
const paths = await page.$$eval("path.leaflet-interactive", (els) => els.length);
await page.screenshot({ path: "/home/claude/sw/test/dash-sat.png" });
// Arabic too
await page.evaluate(() => { localStorage.setItem("cs-lang", "ar"); });
await page.reload({ waitUntil: "load" }); await new Promise((r) => setTimeout(r, 2000));
const lab = await page.$eval("#l-slicks", (e) => e.textContent);
console.log(JSON.stringify({ note, paths, arabicLabel: lab, errors }));
await browser.close();
