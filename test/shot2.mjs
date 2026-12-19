import puppeteer from "puppeteer-core";
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: true });
const errors = [];
async function run(vp, lang, wait, file) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.setViewport(vp);
  await page.evaluateOnNewDocument((l) => localStorage.setItem("cs-lang", l), lang);
  await page.goto("file:///home/claude/sw/dashboard/index.html", { waitUntil: "load" });
  await page.click("#spill");
  await new Promise((r) => setTimeout(r, wait));
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}
await run({ width: 1400, height: 1000 }, "en", 30000, "/home/claude/sw/test/dash-en-2.png");
await run({ width: 390, height: 900, isMobile: true, deviceScaleFactor: 1 }, "ar", 26000, "/home/claude/sw/test/dash-mobile-ar.png");
console.log("ERRORS:", errors.join("\n") || "none");
await browser.close();
