// Local stand-in for Supabase REST, answering from the local Postgres (port 5433). Test use only.
import http from "node:http";
import { execFileSync } from "node:child_process";
const q = (sql) => execFileSync("su", ["postgres", "-c", `psql -h /tmp -p 5433 -At -d sentinel_test`], { input: sql }).toString().trim().split("\n").filter((l) => l !== "SET").join("\n") || "[]";
const lit = (v) => (v === null || v === undefined ? "null" : `$v$${String(v).replace(/\$v\$/g, "")}$v$`);
const seen = [];
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  seen.push(decodeURIComponent(req.method + " " + u.pathname + u.search));
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") { res.end(); return; }
  if (u.pathname === "/__seen") { res.end(JSON.stringify(seen)); return; }
  let chunks = "";
  req.on("data", (c) => (chunks += c));
  req.on("end", () => {
    let body = "[]", status = 200;
    const p = u.pathname;
    try {
      if (p === "/rest/v1/alert_thresholds") body = q("select coalesce(json_agg(t),'[]') from (select kind, threshold from alert_thresholds) t");
      else if (p === "/rest/v1/buoy_status") body = q("select coalesce(json_agg(t order by id),'[]') from buoy_status t");
      else if (p === "/rest/v1/readings") {
        const id = (u.searchParams.get("buoy_id") || "").replace(/^eq\./, "").replace(/[^a-z0-9-]/g, "");
        const cols = (u.searchParams.get("select") || "*").replace(/[^a-z0-9_,]/g, "");
        body = q(`select coalesce(json_agg(t),'[]') from (select ${cols} from readings where buoy_id='${id}' order by received_at desc limit 150) t`);
      } else if (p === "/rest/v1/alerts") body = q("select coalesce(json_agg(t order by started_at desc),'[]') from (select a.*, json_build_object('name',b.name,'name_ar',b.name_ar,'site',b.site) as buoys from alerts a join buoys b on b.id=a.buoy_id) t");
      else if (p === "/rest/v1/buoy_cues") body = q("set role anon; select coalesce(json_agg(t),'[]') from (select * from buoy_cues where expires_at > now()) t");
      else if (p === "/rest/v1/sheen_reports") body = q("set role anon; select coalesce(json_agg(t order by created_at desc),'[]') from (select id,created_at,kind,lat,lon,note,lang from sheen_reports where created_at > now() - interval '7 days') t");
      else if (p === "/rest/v1/rpc/submit_report") {
        const a = JSON.parse(chunks || "{}");
        body = q(`set role anon; select to_json(submit_report(${lit(a.p_kind)}, ${Number(a.p_lat)}, ${Number(a.p_lon)}, ${lit(a.p_note)}, ${lit(a.p_lang)}))`);
      }
    } catch (e) { status = 400; body = JSON.stringify({ message: String(e.stderr || e.message).split("\n")[0].replace(/^ERROR:\s*/, "") }); }
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(body);
  });
}).listen(8799, () => console.log("fake REST on 8799"));
