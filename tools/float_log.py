#!/usr/bin/env python3
"""
Coastal Sentinel - float-test report: "does it keep itself alive?"

Leave the buoy floating (tank, pool or a calm pier) for 2-3 days with the solar panel in the sun,
then run this on its readings. It answers the sustainability questions judges ask with real numbers:
  * did the battery end the test as full as it started?  (solar covers the use)
  * how fast does it drain at night, so how many days could it run with no sun at all?
  * how hot did the box get (Li-ion should not be charged above about 45 C)?
  * did the humidity inside the box creep up (a slow leak)?
  * were readings missed (gaps)?

Input, either:
  a CSV exported from Supabase (Table editor -> readings -> filter your buoy -> Export to CSV), or
  --url https://YOUR-PROJECT.supabase.co --anon <anon key> --buoy sentinel-01 --hours 72  (read-only key)

  python3 tools/float_log.py readings.csv --out logs/float
  -> report.md (numbers for the slide) and float.png (battery, box temperature, box humidity)
"""
import sys, os, csv, json, argparse, statistics as st, urllib.request, urllib.parse
from datetime import datetime, timedelta, timezone

HOT_C = 45.0          # same as BOX_HOT_C in the firmware
LEAK_RH = 85.0        # same as LEAK_RH in the firmware


def ts(s):
    s = s.strip().replace("Z", "+00:00")
    if "+" not in s[10:] and "-" not in s[10:]:
        s += "+00:00"
    return datetime.fromisoformat(s.replace(" ", "T"))


def num(r, k):
    try:
        v = r.get(k)
        return float(v) if v not in (None, "", "null", "NULL") else None
    except ValueError:
        return None


def load_csv(path):
    lines = [l for l in open(path, encoding="utf-8") if not l.startswith("#")]
    return list(csv.DictReader(lines)), any("SYNTHETIC" in l for l in open(path, encoding="utf-8").readlines()[:3])


def load_api(url, key, buoy, hours):
    since = (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()
    q = urllib.parse.urlencode({"select": "received_at,battery_v,battery_pct,box_temp_c,box_rh,water_temp_c,simulated",
                                "buoy_id": f"eq.{buoy}", "received_at": f"gte.{since}", "order": "received_at.asc", "limit": "5000"})
    req = urllib.request.Request(f"{url.rstrip('/')}/rest/v1/readings?{q}", headers={"apikey": key, "Authorization": f"Bearer {key}"})
    return json.load(urllib.request.urlopen(req, timeout=30)), False


def analyse(rows):
    pts = []
    for r in rows:
        if str(r.get("simulated", "")).lower() in ("true", "t", "1"):
            continue
        try:
            t = ts(str(r["received_at"]))
        except (KeyError, ValueError):
            continue
        pts.append({"t": t, "v": num(r, "battery_v"), "box_c": num(r, "box_temp_c"), "rh": num(r, "box_rh"),
                    "water_c": num(r, "water_temp_c")})
    pts.sort(key=lambda p: p["t"])
    if len(pts) < 10:
        sys.exit("Fewer than 10 real readings: let the float test run longer.")
    hrs = (pts[-1]["t"] - pts[0]["t"]).total_seconds() / 3600
    gaps = [(a["t"], (b["t"] - a["t"]).total_seconds() / 60) for a, b in zip(pts, pts[1:])]
    step = st.median(g for _, g in gaps)
    big = [(t, m) for t, m in gaps if m > max(3 * step, 15)]
    R = {"hours": round(hrs, 1), "readings": len(pts), "typical_interval_min": round(step, 1),
         "gaps_over_3x_interval": [(t.isoformat(timespec="minutes"), round(m)) for t, m in big[:10]]}
    V = [p for p in pts if p["v"] is not None]
    if V:
        R["battery_start_v"], R["battery_end_v"] = V[0]["v"], V[-1]["v"]
        R["battery_min_v"] = min(p["v"] for p in V)
        R["battery_net_change_v_per_day"] = round((V[-1]["v"] - V[0]["v"]) / max(hrs / 24, 0.01), 3)
        # night drain: slope of battery voltage between 20:00 and 05:00 local (UAE, UTC+4)
        slopes = []
        for a, b in zip(V, V[1:]):
            h = (a["t"] + timedelta(hours=4)).hour
            dt = (b["t"] - a["t"]).total_seconds() / 3600
            if (h >= 20 or h < 5) and 0 < dt < 1:
                slopes.append((b["v"] - a["v"]) / dt)
        if slopes:
            drain = -st.fmean(slopes)          # V per hour, positive = draining
            R["night_drain_v_per_h"] = round(drain, 4)
            # No "days without sun" from voltage: a Li-ion cell's voltage is nearly flat over most of its
            # charge, so it would wildly overstate it. Use tools/power_budget.py with a measured current.
        R["kept_itself_charged"] = V[-1]["v"] >= V[0]["v"] - 0.03
    B = [p["box_c"] for p in pts if p["box_c"] is not None]
    if B:
        R["box_max_c"] = max(B); R["box_hot_readings"] = sum(b > HOT_C for b in B)
    H = [p["rh"] for p in pts if p["rh"] is not None]
    if H:
        n = max(1, len(H) // 10)
        R["box_rh_first_tenth"] = round(st.fmean(H[:n]), 1); R["box_rh_last_tenth"] = round(st.fmean(H[-n:]), 1)
        R["box_rh_max"] = max(H); R["leak_suspected"] = max(H) > LEAK_RH or (st.fmean(H[-n:]) - st.fmean(H[:n])) > 15
    W = [p["water_c"] for p in pts if p["water_c"] is not None]
    if W:
        R["water_c_range"] = [min(W), max(W)]
    return R, pts


def report(R, synth):
    yes = lambda b: "yes" if b else "no"
    md = ["# Float test", ""]
    if synth:
        md += ["> **SYNTHETIC EXAMPLE DATA. These are not measurements.** Run this on your real float test.", ""]
    md += [f"{R['hours']} h, {R['readings']} readings, one every {R['typical_interval_min']} min.", ""]
    if "battery_start_v" in R:
        md += [f"* **Kept itself charged:** {yes(R['kept_itself_charged'])} "
               f"(battery {R['battery_start_v']:.2f} V at the start, {R['battery_end_v']:.2f} V at the end, "
               f"lowest {R['battery_min_v']:.2f} V)."]
        if "night_drain_v_per_h" in R:
            md += [f"* **Night drain:** about {R['night_drain_v_per_h'] * 1000 * 10:.0f} mV over a 10-hour night. "
                   "(For days with no sun, use tools/power_budget.py with a measured current: voltage alone can't tell.)"]
    if "box_max_c" in R:
        md += [f"* **Hottest box air:** {R['box_max_c']:.1f} °C; readings above {HOT_C:.0f} °C: {R['box_hot_readings']}."]
    if "box_rh_max" in R:
        md += [f"* **Box humidity:** {R['box_rh_first_tenth']} % at the start, {R['box_rh_last_tenth']} % at the end "
               f"(max {R['box_rh_max']} %). Leak suspected: {yes(R['leak_suspected'])}."]
    if "water_c_range" in R:
        md += [f"* **Water temperature:** {R['water_c_range'][0]:.1f} to {R['water_c_range'][1]:.1f} °C."]
    md += [f"* **Missed readings:** {len(R['gaps_over_3x_interval'])} gaps longer than 3 intervals."]
    return "\n".join(md) + "\n"


def plot(pts, path, synth):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import matplotlib.dates as mdates
    panels = [("v", "Battery (V)", "#2a6fb0", None), ("box_c", "Box air (°C)", "#c0582b", HOT_C), ("rh", "Box humidity (%)", "#5b6770", LEAK_RH)]
    panels = [p for p in panels if any(q[p[0]] is not None for q in pts)]
    fig, axes = plt.subplots(len(panels), 1, figsize=(8, 2.1 * len(panels)), sharex=True)
    axes = axes if len(panels) > 1 else [axes]
    for ax, (k, lab, col, lim) in zip(axes, panels):
        xs = [p["t"] + timedelta(hours=4) for p in pts if p[k] is not None]
        ys = [p[k] for p in pts if p[k] is not None]
        ax.plot(xs, ys, color=col, lw=1.1)
        if lim is not None:
            ax.axhline(lim, color="#8a8f98", lw=1, ls="--")
            ax.text(xs[0], lim, f" limit {lim:g}", va="bottom", fontsize=7, color="#5b6770")
        ax.set_ylabel(lab, fontsize=8)
        ax.grid(axis="y", color="#e5e7eb", lw=0.6)
        ax.spines[["top", "right"]].set_visible(False)
    axes[-1].xaxis.set_major_formatter(mdates.DateFormatter("%a %H:%M"))
    axes[-1].set_xlabel("UAE time", fontsize=8)
    fig.suptitle("Float test" + (" (SYNTHETIC EXAMPLE)" if synth else ""), fontsize=10)
    fig.tight_layout()
    fig.savefig(path, dpi=150)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv", nargs="?"); ap.add_argument("--out", default="logs/float")
    ap.add_argument("--url"); ap.add_argument("--anon"); ap.add_argument("--buoy", default="sentinel-01")
    ap.add_argument("--hours", type=float, default=72)
    a = ap.parse_args()
    if a.csv:
        rows, synth = load_csv(a.csv)
    elif a.url and a.anon:
        rows, synth = load_api(a.url, a.anon, a.buoy, a.hours)
    else:
        sys.exit("Give a CSV file, or --url and --anon (see the top of this file).")
    R, pts = analyse(rows)
    os.makedirs(a.out, exist_ok=True)
    md = report(R, synth)
    open(os.path.join(a.out, "report.md"), "w").write(md)
    json.dump(R, open(os.path.join(a.out, "float.json"), "w"), indent=1, default=str)
    try:
        plot(pts, os.path.join(a.out, "float.png"), synth)
    except Exception as e:
        print("(no chart:", e, ")")
    print(md)
    print("Report + chart:", a.out)
