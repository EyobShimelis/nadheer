import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const p = await b.newPage(); const errs = [];
p.on("pageerror", (e) => errs.push("PAGEERROR " + e.message));
p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_|net::/.test(m.text())) errs.push(m.text()); });
await p.setViewport({ width: 1400, height: 1700 });
await p.evaluateOnNewDocument(() => localStorage.setItem("cs-lang", "en"));
await p.goto(new URL("../dashboard/index.html?demo=1", import.meta.url).href, { waitUntil: "load" });
await new Promise((r) => setTimeout(r, 36000));          // spill starts ~25 s after load
await p.screenshot({ path: "/tmp/v07_spill.png", fullPage: true });
// report a sheen
await p.click("#report-open"); await new Promise((r) => setTimeout(r, 400));
const m = await p.$("#map"); const box = await m.boundingBox();
await p.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.6); await new Promise((r) => setTimeout(r, 300));
await p.select("#rep-kind", "dead_fish");
await p.type("#rep-note", "Dead fish on the shore, call 050 123 4567");
await p.click("#rep-send"); await new Promise((r) => setTimeout(r, 600));
const msg = await p.$eval("#rep-msg", (e) => e.textContent);
const nReports = await p.evaluate(() => window.__cs.reports.length);
const lastNote = await p.evaluate(() => window.__cs.reports[0].note);
await p.screenshot({ path: "/tmp/v07_report.png", fullPage: true });
// Arabic
await p.click("#lang"); await new Promise((r) => setTimeout(r, 800));
await p.screenshot({ path: "/tmp/v07_ar.png", fullPage: true });
// phone
await p.click("#lang"); await p.setViewport({ width: 390, height: 2400 }); await new Promise((r) => setTimeout(r, 800));
await p.screenshot({ path: "/tmp/v07_phone.png", fullPage: true });
const drift = await p.evaluate(() => Object.values(window.__cs.drift).map((d) => ({ src: d.conditions.source, hits: d.hits.map((h) => h.site.name + " " + h.hours.toFixed(1)) })));
console.log(JSON.stringify({ errs, msg, nReports, lastNote, drift }, null, 1));
await b.close();
