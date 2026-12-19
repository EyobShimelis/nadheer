#!/usr/bin/env python3
"""
Coastal Sentinel - false-alarm library ("fingerprints") from your own jar tests.

The alert levels (tools/thresholds.py) only look at HOW MUCH the water glows. Some harmless things
glow too: sunscreen, cooking oil, foam crumbs, plant oils. This tool looks at the SHAPE of the glow
across the sensor's colour channels (AS7341: 415-680 nm), which is different for each substance, and
builds a small local library: "this reading looks most like engine oil / diesel / sunscreen / ...".

  build:     python3 tools/fingerprint.py build logs/jar_*.csv --out logs/fingerprint
             -> library.json, report.md and shapes.png. Prints how often each sample is recognised
                when it is left out of the library (leave-one-out test), so you know how far to trust it.
  classify:  python3 tools/fingerprint.py classify logs/fingerprint/library.json logs/beach_test.csv

Input: the same Serial Monitor CSV as thresholds.py (type  v  on the buoy, label samples with  n <label>).
Firmware v0.2+ adds the per-channel spectra (uv0.., ir0..) at the end of each CSV line.

Honest limits (say these in the pitch):
  * It only knows what you have measured: a substance that is not in the library gets the nearest
    label anyway, so the report also gives a distance. Far from everything = "unknown".
  * Lab jars are not the sea: sun, waves and weathered oil change the shape. Re-measure on site.
  * With the TCS34725 stand-in there are only 3 colours, so expect much more confusion.
"""
import sys, os, re, io, csv, json, math, argparse, statistics as st

AS_CH = ["415", "445", "480", "515", "555", "590", "630", "680"]   # the UV-glow channels used
TCS_CH = ["red", "green", "blue"]
TARGET = {"oil", "diesel", "crude", "engine oil", "used engine oil", "fuel", "petrol"}
ALGAE = {"spirulina", "algae", "chlorella"}


def label_of(note):
    """'oil 2 drops' -> 'oil', 'spirulina 3 pinches' -> 'spirulina', 'cooking oil 2 drops' -> 'cooking oil'."""
    n = note.lower()
    n = re.sub(r"[\d.,/]+", " ", n)
    n = re.sub(r"\b(drops?|pinch(es)?|tsps?|tbsp|ml|g|grams?|pieces?|bits?|spoons?|x|of|a|an|small|big|large)\b", " ", n)
    return re.sub(r"\s+", " ", n).strip() or "unlabelled"


def kind_of(label):
    if label in ("clean", "blank", "seawater", "sea water", "tap"):
        return "clean"
    if label in TARGET or ("oil" in label and "cooking" not in label and "olive" not in label):
        return "target_oil"
    if any(a in label for a in ALGAE):
        return "target_algae"
    return "false_alarm"


def parse(path):
    rows = []
    synth = False
    text = open(path, encoding="utf-8", errors="replace").read()
    synth = "SYNTHETIC" in text[:400]
    for line in text.splitlines():
        i = line.find("CSV,")
        if i < 0 or line[i + 4:].startswith("ms,"):
            continue
        cells = next(csv.reader(io.StringIO(line[i + 4:].strip())))
        extra = cells[13:]
        if len(extra) < 8 or len(extra) % 2:
            continue                       # firmware older than v0.2, or a broken line
        try:
            n = len(extra) // 2
            uv = [float(x) for x in extra[:n]]
            ir = [float(x) for x in extra[n:]]
            rows.append({"note": cells[2].strip(), "uv": uv, "ir": ir, "sensor": "AS7341" if n >= 10 else "TCS34725"})
        except ValueError:
            continue
    return rows, synth


def glow_channels(r):
    return r["uv"][:8] if r["sensor"] == "AS7341" else r["uv"][:3]


def features(rows):
    """Subtract the clean-water glow, then turn each reading into a unit-sum shape."""
    clean = [glow_channels(r) for r in rows if kind_of(label_of(r["note"])) == "clean"]
    if not clean:
        sys.exit("No clean-water readings found. Label them  n clean  and measure 5+ of them first.")
    k = len(clean[0])
    base = [st.fmean(c[i] for c in clean) for i in range(k)]
    tot_clean = [sum(c) - sum(base) for c in clean]
    noise = 3 * (st.pstdev(tot_clean) if len(tot_clean) > 1 else 0.1) + 0.05
    out = []
    for r in rows:
        lab = label_of(r["note"])
        if kind_of(lab) == "clean":
            continue
        sig = [max(0.0, v - b) for v, b in zip(glow_channels(r), base)]
        tot = sum(sig)
        out.append({"label": lab, "kind": kind_of(lab), "total": tot,
                    "shape": [v / tot for v in sig] if tot > noise else None})
    return out, base, noise


def dist(a, b):
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def centroids(feats):
    lib = {}
    for f in feats:
        if f["shape"] is None:
            continue
        lib.setdefault(f["label"], []).append(f["shape"])
    return {lab: {"kind": kind_of(lab), "n": len(v), "shape": [st.fmean(c) for c in zip(*v)],
                  "spread": st.fmean(dist(s, [st.fmean(c) for c in zip(*v)]) for s in v)} for lab, v in lib.items()}


def nearest(shape, lib, skip=None):
    best = None
    for lab, c in lib.items():
        if lab == skip and c["n"] <= 1:
            continue
        d = dist(shape, c["shape"])
        if best is None or d < best[1]:
            best = (lab, d)
    return best


def leave_one_out(feats):
    usable = [f for f in feats if f["shape"] is not None]
    conf, right = {}, 0
    for i, f in enumerate(usable):
        rest = centroids([g for j, g in enumerate(usable) if j != i])
        if f["label"] not in rest:
            continue
        lab, _ = nearest(f["shape"], rest)
        conf.setdefault(f["label"], {}).setdefault(lab, 0)
        conf[f["label"]][lab] += 1
        right += lab == f["label"]
    total = sum(sum(v.values()) for v in conf.values())
    return conf, (right / total if total else 0.0), total


def build(args):
    rows, synth = [], False
    for p in args.logs:
        r, s = parse(p)
        rows += r; synth |= s
    if not rows:
        sys.exit("No readings with spectra found (firmware v0.2+ CSV, type  v  on the buoy).")
    sensor = rows[0]["sensor"]
    feats, base, noise = features(rows)
    lib = centroids(feats)
    conf, acc, total = leave_one_out(feats)
    weak = sorted({f["label"] for f in feats if f["shape"] is None})
    # "unknown" if further than this from every library entry: twice the worst spread seen
    unknown_at = round(2.5 * max([c["spread"] for c in lib.values()] + [0.02]), 4)
    os.makedirs(args.out, exist_ok=True)
    out = {"sensor": sensor, "channels": AS_CH if sensor == "AS7341" else TCS_CH, "clean_glow": base,
           "noise_total": noise, "unknown_distance": unknown_at, "synthetic": synth, "library": lib,
           "leave_one_out_accuracy": round(acc, 3), "tested_readings": total}
    json.dump(out, open(os.path.join(args.out, "library.json"), "w"), indent=1)

    labels = sorted(conf)
    md = ["# False-alarm library (fingerprints)", ""]
    if synth:
        md += ["> **SYNTHETIC EXAMPLE DATA. These are not measurements.** Run your real jar logs through this tool.", ""]
    md += [f"Sensor: {sensor}. {len(lib)} substances, {total} readings tested.", "",
           f"**Recognised when left out of the library: {acc * 100:.0f}%** (each reading is hidden from the library "
           "and matched against what is left).", "", "| measured \\ recognised as | " + " | ".join(labels) + " |",
           "|---|" + "---|" * len(labels)]
    for a in labels:
        md.append(f"| {a} | " + " | ".join(str(conf[a].get(b, 0)) for b in labels) + " |")
    md += ["", "| substance | kind | readings | spread |", "|---|---|---|---|"]
    md += [f"| {lab} | {c['kind']} | {c['n']} | {c['spread']:.3f} |" for lab, c in sorted(lib.items())]
    if weak:
        md += ["", "Too faint to fingerprint (no glow above clean water): " + ", ".join(weak) +
               ". That is expected for mud and powder: the IR channel handles those."]
    md += ["", f"A reading further than {unknown_at} from every substance is reported as **unknown**.", ""]
    open(os.path.join(args.out, "report.md"), "w").write("\n".join(md))
    try:
        plot(lib, out["channels"], os.path.join(args.out, "shapes.png"), synth)
    except Exception as e:   # matplotlib missing is fine
        print("(no chart:", e, ")")
    print("\n".join(md[:md.index("| substance | kind | readings | spread |") - 1]))
    print(f"\nLibrary + report: {args.out}")


def plot(lib, chans, path, synth):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    labs = sorted(lib)
    fig, axes = plt.subplots(1, len(labs), figsize=(2.3 * len(labs), 2.6), sharey=True)
    if len(labs) == 1:
        axes = [axes]
    for ax, lab in zip(axes, labs):
        c = lib[lab]
        col = {"target_oil": "#2a6fb0", "target_algae": "#2f8f5b"}.get(c["kind"], "#8a8f98")
        ax.bar(range(len(chans)), c["shape"], color=col, width=0.7)
        ax.set_title(f"{lab}\n({c['kind'].replace('_', ' ')})", fontsize=8)
        ax.set_xticks(range(len(chans)), chans, rotation=90, fontsize=6)
        ax.spines[["top", "right"]].set_visible(False)
    axes[0].set_ylabel("share of the glow", fontsize=8)
    fig.suptitle("Glow shape under the UV LED, by substance" + (" (SYNTHETIC EXAMPLE)" if synth else ""), fontsize=9)
    fig.tight_layout()
    fig.savefig(path, dpi=150)


def classify(args):
    L = json.load(open(args.library))
    lib, base, noise = L["library"], L["clean_glow"], L["noise_total"]
    rows, _ = parse(args.log)
    print("note | total glow | looks most like | distance | verdict")
    for r in rows:
        g = glow_channels(r)
        if len(g) != len(base):
            continue
        sig = [max(0.0, v - b) for v, b in zip(g, base)]
        tot = sum(sig)
        if tot <= noise:
            print(f"{r['note']} | {tot:.2f} | - | - | no glow above clean water")
            continue
        lab, d = nearest([v / tot for v in sig], lib)
        verdict = "unknown (not like anything in the library)" if d > L["unknown_distance"] else \
            {"target_oil": "OIL-LIKE", "target_algae": "ALGAE-LIKE"}.get(lib[lab]["kind"], "probably a false alarm")
        print(f"{r['note']} | {tot:.2f} | {lab} | {d:.3f} | {verdict}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build"); b.add_argument("logs", nargs="+"); b.add_argument("--out", default="logs/fingerprint")
    c = sub.add_parser("classify"); c.add_argument("library"); c.add_argument("log")
    a = ap.parse_args()
    build(a) if a.cmd == "build" else classify(a)
