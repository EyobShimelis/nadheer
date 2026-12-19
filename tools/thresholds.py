#!/usr/bin/env python3
"""
Coastal Sentinel - jar-test analysis: turns your logged readings into alert levels.

1. On the buoy (Serial Monitor, 115200, "Newline"): type  v  (CSV on), then label each sample
   with  n <label>  before measuring, e.g.
       n clean            (clean seawater, do this first and between samples)
       n oil 1 drop       n oil 3 drops      n diesel 1 drop     n cooking oil 2 drops
       n spirulina 1 pinch   n spirulina 3 pinches
       n mud 1 tsp        n baby powder 1 tsp
   take 5+ readings per sample (type  m  or wait for the timer).
2. Copy everything from the Serial Monitor into a text file, e.g. logs/jar_2026-12-11.csv
   (other lines are ignored, only lines containing "CSV," are used).
3. python3 tools/thresholds.py logs/jar_2026-12-11.csv
   -> prints the recommended alert levels and the exact commands to type into the buoy,
      writes a report (markdown) and two charts (PNG) into logs/thresholds/.

Rules used (simple and explainable):
  * detection limit = clean mean + 3 x clean standard deviation
  * a level must sit ABOVE every non-target sample (false-alarm protection: mud must not trigger oil)
    and above the detection limit, with a 20 % margin, and BELOW the weakest target sample if possible.
  * algae "crosstalk": with one UV LED, oil glows a little at 680 nm. We fit red = k x oilband on the
    oil-only samples and recommend ALGAE_OIL_CROSSTALK = k.
"""
import sys, csv, io, re, os, json, math, argparse, statistics as st

CATS = [  # (category, regex on the note)  first match wins
    ("clean", r"\b(clean|blank|sea ?water|tap)\b"),
    ("oil", r"\b(oil|diesel|petrol|crude|engine)\b"),
    ("algae", r"\b(spirulina|algae|chlorella|chl)\b"),
    ("mud", r"\b(mud|kaolin|powder|flour|clay|sand|soil|talc|corn ?starch)\b"),
]
COOKING = r"\bcooking|olive|vegetable|sunflower\b"   # cooking oil = an "oil" that a real spill test treats as a false alarm check


def category(note):
    n = note.lower()
    if re.search(COOKING, n):
        return "cooking_oil"
    for c, rx in CATS:
        if re.search(rx, n):
            return c
    return "other"


SYNTH = False


def parse(path):
    global SYNTH
    rows = []
    text = open(path, encoding="utf-8", errors="replace").read()
    if "SYNTHETIC" in text[:400]:
        SYNTH = True
    for line in text.splitlines():
        i = line.find("CSV,")
        if i < 0:
            continue
        body = line[i + 4:].strip()
        if body.startswith("ms,"):
            continue
        cells = next(csv.reader(io.StringIO(body)))
        try:
            r = {"ms": float(cells[0]), "seq": int(float(cells[1])), "note": cells[2].strip(),
                 "oil": float(cells[3]), "algae": float(cells[4]), "turb": float(cells[5]),
                 "oil_raw": float(cells[6]), "algae_raw": float(cells[7]), "turb_raw": float(cells[8]),
                 "gain": float(cells[9]), "ambient": float(cells[10]), "saturated": cells[11].strip() == "1"}
        except (ValueError, IndexError):
            continue
        r["cat"] = category(r["note"])
        rows.append(r)
    return rows


def stats(vals):
    if not vals:
        return None
    return {"n": len(vals), "mean": st.fmean(vals), "sd": st.pstdev(vals) if len(vals) > 1 else 0.0,
            "min": min(vals), "max": max(vals)}


def recommend(rows, field, target_cat, margin=1.2):
    clean = [r[field] for r in rows if r["cat"] == "clean"]
    tgt = [r[field] for r in rows if r["cat"] == target_cat]
    others = [r[field] for r in rows if r["cat"] not in ("clean", target_cat)]
    cs = stats(clean)
    lod = (cs["mean"] + 3 * cs["sd"]) if cs else 0.0
    floor_others = max(others) if others else -math.inf
    lo = max(lod, floor_others) * margin if max(lod, floor_others) > 0 else max(lod, floor_others) + 0.5
    # weakest target SAMPLE (per note), using its median, so one odd reading doesn't decide
    per_note = {}
    for r in rows:
        if r["cat"] == target_cat:
            per_note.setdefault(r["note"], []).append(r[field])
    weakest = min((st.median(v) for v in per_note.values()), default=None)
    ok = weakest is not None and lo < weakest
    level = lo if ok or weakest is None else lo
    return {"level": round(level, 2), "detection_limit": round(lod, 2), "highest_non_target": None if not others else round(floor_others, 2),
            "weakest_target_median": None if weakest is None else round(weakest, 2), "separates": bool(ok),
            "clean": cs}


def crosstalk(rows):
    pts = [(r["oil_raw"], r["algae_raw"]) for r in rows if r["cat"] in ("oil",)]
    base = [(r["oil_raw"], r["algae_raw"]) for r in rows if r["cat"] == "clean"]
    if len(pts) < 3 or not base:
        return None
    bo = st.fmean(p[0] for p in base); ba = st.fmean(p[1] for p in base)
    xs = [p[0] - bo for p in pts]; ys = [p[1] - ba for p in pts]
    sxx = sum(x * x for x in xs)
    if sxx <= 0:
        return None
    k = sum(x * y for x, y in zip(xs, ys)) / sxx
    return round(max(0.0, k), 3)


def charts(rows, rec, outdir):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    order = [c for c in ("clean", "oil", "cooking_oil", "algae", "mud", "other") if any(r["cat"] == c for r in rows)]
    notes = []
    for c in order:
        for n in dict.fromkeys(r["note"] for r in rows if r["cat"] == c):
            notes.append((c, n))
    colors = {"clean": "#8a96a0", "oil": "#B4610E", "cooking_oil": "#d9a441", "algae": "#2e8b57", "mud": "#7a5c3e", "other": "#555"}
    fig, axes = plt.subplots(3, 1, figsize=(10, 9), dpi=140, sharex=True)
    for ax, (field, title, key) in zip(axes, (("oil", "Oil index (UV, 445-515 nm)", "oil"), ("algae", "Algae index (UV, 680 nm)", "algae"),
                                               ("turb", "Turbidity index (IR back-scatter)", "turbidity"))):
        for i, (c, n) in enumerate(notes):
            v = [r[field] for r in rows if r["note"] == n]
            ax.scatter([i + (j - len(v) / 2) * 0.04 for j in range(len(v))], v, s=14, color=colors[c], alpha=0.8, zorder=3)
            ax.plot([i - 0.3, i + 0.3], [st.median(v)] * 2, color=colors[c], lw=2.5, zorder=4)
        lv = rec[key]["level"]
        ax.axhline(lv, color="#c62828", ls="--", lw=1.4, zorder=2)
        ax.text(len(notes) - 0.5, lv, f" alert level {lv}", color="#c62828", va="bottom", ha="right", fontsize=8)
        ax.set_title(title, fontsize=10, loc="left")
        ax.grid(axis="y", alpha=0.25)
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)
    axes[-1].set_xticks(range(len(notes)))
    axes[-1].set_xticklabels([n for _, n in notes], rotation=35, ha="right", fontsize=8)
    fig.suptitle(("SYNTHETIC EXAMPLE (not real data) - " if SYNTH else "") + "Jar tests: each sample only crosses its own alert level (no false alarms)", fontsize=11, color="#c62828" if SYNTH else "black")
    fig.tight_layout()
    p1 = os.path.join(outdir, "jar_tests.png")
    fig.savefig(p1); plt.close(fig)
    # dose-response for oil
    oil_notes = [(n, [r["oil"] for r in rows if r["note"] == n]) for c, n in notes if c == "oil"]
    p2 = None
    dose = []
    for n, v in oil_notes:
        m = re.search(r"(\d+(?:\.\d+)?)\s*drop", n)
        if m:
            dose.append((float(m.group(1)), st.median(v), n))
    if len(dose) >= 2:
        dose.sort()
        fig, ax = plt.subplots(figsize=(6, 3.6), dpi=140)
        ax.plot([d for d, _, _ in dose], [m for _, m, _ in dose], marker="o", color="#B4610E", lw=2)
        ax.axhline(rec["oil"]["level"], color="#c62828", ls="--", lw=1.2)
        ax.set_xlabel("drops of oil in the jar"); ax.set_ylabel("oil index")
        ax.set_title("Oil signal grows with the amount of oil", fontsize=10)
        ax.grid(alpha=0.25)
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)
        fig.tight_layout()
        p2 = os.path.join(outdir, "oil_dose_response.png")
        fig.savefig(p2); plt.close(fig)
    return p1, p2


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("logs", nargs="+", help="Serial Monitor logs (lines with CSV,)")
    ap.add_argument("--out", default=None, help="output folder (default: <log folder>/thresholds)")
    ap.add_argument("--margin", type=float, default=1.2)
    a = ap.parse_args()
    rows = []
    for p in a.logs:
        rows += parse(p)
    if not rows:
        print("No CSV lines found. In the Serial Monitor type  v  first, then copy everything into the file.")
        sys.exit(1)
    out = a.out or os.path.join(os.path.dirname(os.path.abspath(a.logs[0])), "thresholds")
    os.makedirs(out, exist_ok=True)
    cats = {}
    for r in rows:
        cats.setdefault(r["cat"], 0); cats[r["cat"]] += 1
    warn = []
    if "clean" not in cats:
        warn.append("No 'clean' samples: measure clean water first (n clean).")
    sat = sum(r["saturated"] for r in rows)
    if sat:
        warn.append(f"{sat} readings were saturated (too bright): use less oil/spirulina, or lower the gain.")
    amb = [r["ambient"] for r in rows if r["ambient"] > 0.5]
    if amb:
        warn.append(f"{len(amb)} readings had a lot of outside light: cover the jar / close the hood.")
    rec = {"oil": recommend(rows, "oil", "oil", a.margin), "algae": recommend(rows, "algae", "algae", a.margin),
           "turbidity": recommend(rows, "turb", "mud", a.margin)}
    k = crosstalk(rows)
    p1, p2 = charts(rows, rec, out)
    per_note = {}
    for r in rows:
        per_note.setdefault(r["note"], {"cat": r["cat"], "oil": [], "algae": [], "turb": []})
        for f in ("oil", "algae", "turb"):
            per_note[r["note"]][f].append(r[f])
    lines = ["# Jar-test results" + (" - SYNTHETIC EXAMPLE, NOT REAL DATA" if SYNTH else ""), "", f"{len(rows)} readings, samples: " + ", ".join(f"{c} {n}" for c, n in cats.items()), ""]
    lines += ["| sample | type | n | oil (median) | algae (median) | turbidity (median) |", "|---|---|---|---|---|---|"]
    for n, d in per_note.items():
        lines.append(f"| {n} | {d['cat']} | {len(d['oil'])} | {st.median(d['oil']):.2f} | {st.median(d['algae']):.2f} | {st.median(d['turb']):.2f} |")
    lines += ["", "## Recommended alert levels", ""]
    for key, r in rec.items():
        sep = "yes" if r["separates"] else "NO - see note"
        lines.append(f"- **{key}: {r['level']}**  (detection limit {r['detection_limit']}, highest other sample {r['highest_non_target']}, "
                     f"weakest {key} sample {r['weakest_target_median']}, clean separation: {sep})")
    if k is not None:
        lines.append(f"- algae crosstalk from oil: **{k}** (set ALGAE_OIL_CROSSTALK in config.h)")
    lines += ["", "Type these into the buoy (Serial Monitor):", "```",
              f"t oil {rec['oil']['level']}", f"t algae {rec['algae']['level']}", f"t turb {rec['turbidity']['level']}", "```",
              "Then also update: firmware config.h, supabase alert_thresholds, tools/simulator.mjs, dashboard/demo.js",
              "(run node tools/check_sync.mjs to confirm they match).", ""]
    if warn:
        lines += ["## Warnings", ""] + [f"- {w}" for w in warn]
    lines += ["", f"![jar tests]({os.path.basename(p1)})"] + ([f"![dose]({os.path.basename(p2)})"] if p2 else [])
    open(os.path.join(out, "report.md"), "w").write("\n".join(lines))
    json.dump({"recommended": {k2: v["level"] for k2, v in rec.items()}, "crosstalk": k, "details": rec, "warnings": warn},
              open(os.path.join(out, "thresholds.json"), "w"), indent=1)
    print("\n".join(lines[:4 + len(per_note) + 2]))
    print("\nRecommended:  " + "   ".join(f"t {('turb' if k2 == 'turbidity' else k2)} {v['level']}" for k2, v in rec.items()))
    if k is not None:
        print(f"ALGAE_OIL_CROSSTALK = {k}")
    for key, r in rec.items():
        if not r["separates"] and r["weakest_target_median"] is not None:
            print(f"NOTE: {key}: the weakest {key} sample is not clearly above the other samples. Use more of it, or accept "
                  f"that the smallest amount is below what the buoy can tell apart.")
    for w in warn:
        print("WARNING:", w)
    print(f"\nReport + charts: {out}")


if __name__ == "__main__":
    main()
