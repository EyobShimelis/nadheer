// Answers the dashboard's REST queries from the local Postgres, logging each URL.
import http from "node:http";
import { execFileSync } from "node:child_process";
const q = (sql) => execFileSync("su", ["postgres", "-c", `psql -h /tmp -p 5433 -At -d sentinel_test -c "${sql.replace(/"/g, '\\"')}"`]).toString().trim() || "[]";
const seen = [];
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  seen.push(decodeURIComponent(req.method + " " + u.pathname + u.search));
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") { res.end(); return; }
  if (u.pathname === "/__seen") { res.end(JSON.stringify(seen)); return; }
  let body = "[]";
  const p = u.pathname;
  if (p === "/rest/v1/alert_thresholds") body = q("select coalesce(json_agg(t),'[]') from (select kind, threshold from alert_thresholds) t");
  else if (p === "/rest/v1/buoy_status") body = q("select coalesce(json_agg(t order by id),'[]') from buoy_status t");
  else if (p === "/rest/v1/readings") {
    const id = (u.searchParams.get("buoy_id") || "").replace(/^eq\./, "").replace(/[^a-z0-9-]/g, "");
    body = q(`select coalesce(json_agg(t),'[]') from (select id,buoy_id,received_at,oil_index,algae_index,turbidity_index,water_temp_c,battery_v,alerts,simulated,box_rh,leak,note from readings where buoy_id='${id}' order by received_at desc limit 150) t`);
  } else if (p === "/rest/v1/alerts") body = q("select coalesce(json_agg(t order by started_at desc),'[]') from (select a.*, json_build_object('name',b.name,'name_ar',b.name_ar,'site',b.site) as buoys from alerts a join buoys b on b.id=a.buoy_id) t");
  res.setHeader("Content-Type", "application/json");
  res.end(body);
}).listen(8799, () => console.log("fake REST on 8799"));
