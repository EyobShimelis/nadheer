#!/usr/bin/env python3
"""
Nadheer - train the "what is glowing?" classifier from your own jar tests.

The alert levels only ask HOW MUCH the water glows under the UV flash. This small machine-learning
model looks at the SHAPE of the glow across the sensor's colour channels (plus how bright it is and
how muddy the water is) and learns to say: clean water, engine oil, diesel, algae, sunscreen,
cooking oil, mud... It is small enough to run ON THE BUOY (no internet, no AI subscription).

  python3 tools/train_classifier.py logs/jar_*.csv --out logs/model
      -> model.json, report.md, confusion.png
         and an honest accuracy test (5-fold cross-validation, repeated: every reading is predicted
         by a model that never saw it), compared with the plain alert-level rule.
  add  --export  to also write firmware/coastal_sentinel/classifier_model.h (the buoy then sends
      "class", "class_kind" and "class_p" with every reading).

Input: the buoy's Serial Monitor CSV (type  v  to log, label each sample with  n <label>, e.g.
"n clean", "n oil 2 drops", "n sunscreen 1 drop", "n spirulina 1 pinch", "n mud 1 tsp").
Measure 5+ clean-water readings, and ideally 8-15 readings of each substance.

The model: multinomial logistic regression (softmax) on 10 features (AS7341) or 5 (TCS34725):
  - the glow shape: each colour channel above clean water, divided by the total glow
  - log of the total glow (how strong)
  - log of the infrared scatter (how muddy)
It is deliberately simple: it trains in a second on a laptop, is easy to check, and runs on the
ESP32 in microseconds. Honest limits are printed in the report.

Needs: numpy (pip install numpy). matplotlib is optional (for confusion.png).
"""
import sys, os, re, io, csv, json, math, argparse, datetime
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fingerprint import label_of, kind_of   # same label rules as the fingerprint tool

AS_GLOW = list(range(8))          # 415 445 480 515 555 590 630 680 nm
AS_IR = 9                         # NIR channel during the IR flash
TCS_GLOW = [0, 1, 2]              # red, green, blue
TCS_IR = 3                        # clear channel (the TCS blocks most IR, so this is weak)
CHANNEL_NAMES = {"AS7341": ["415", "445", "480", "515", "555", "590", "630", "680"], "TCS34725": ["red", "green", "blue"]}
UNSURE_BELOW = 0.6                # below this probability the dashboard says "unsure"
ALERT_LEVEL_OIL = 5.0             # the plain rule we compare against (config.h OIL threshold)


def kind5(label):
    """clean / oil / algae / mud / false_alarm (what the alert system cares about)."""
    k = kind_of(label)
    if k == "clean":
        return "clean"
    if k == "target_oil":
        return "oil"
    if k == "target_algae":
        return "algae"
    if "mud" in label or "kaolin" in label or "clay" in label or "sand" in label:
        return "mud"
    return "false_alarm"


def parse(paths):
    rows, synthetic = [], False
    for path in paths:
        text = open(path, encoding="utf-8", errors="replace").read()
        synthetic |= "SYNTHETIC" in text[:400]
        for line in text.splitlines():
            i = line.find("CSV,")
            if i < 0 or line[i + 4:].startswith("ms,"):
                continue
            try:
                c = next(csv.reader(io.StringIO(line[i + 4:].strip())))
                extra = c[13:]
                if len(extra) < 8 or len(extra) % 2:
                    continue
                n = len(extra) // 2
                rows.append({"label": label_of(c[2]), "oil_index": float(c[3]),
                             "uv": [float(x) for x in extra[:n]], "ir": [float(x) for x in extra[n:]],
                             "sensor": "AS7341" if n >= 10 else "TCS34725"})
            except (ValueError, IndexError, StopIteration):
                continue
    if not rows:
        sys.exit("No readings with spectra found. Use firmware v0.2+ and type  v  on the buoy to log CSV.")
    sensors = {r["sensor"] for r in rows}
    if len(sensors) > 1:
        sys.exit("These logs mix AS7341 and TCS34725 readings. Train one model per sensor.")
    for r in rows:
        r["kind"] = kind5(r["label"])
    return rows, synthetic


class Featurizer:
    """Exactly the same maths as classifier.h on the buoy."""

    def __init__(self, rows):
        self.sensor = rows[0]["sensor"]
        self.glow = AS_GLOW if self.sensor == "AS7341" else TCS_GLOW
        self.ir_idx = AS_IR if self.sensor == "AS7341" else TCS_IR
        self.n_ch = len(rows[0]["uv"])
        clean = [r for r in rows if r["kind"] == "clean"]
        if len(clean) < 3:
            sys.exit("Need at least 3 clean-water readings (label them  n clean).")
        G = np.array([[r["uv"][i] for i in self.glow] for r in clean])
        I = np.array([r["ir"][self.ir_idx] for r in clean])
        self.clean = G.mean(0)
        self.ir_clean = float(I.mean())
        tot = np.clip(G - self.clean, 0, None).sum(1)
        self.noise = float(3 * tot.std() + 0.05)            # glow smaller than this is "nothing"
        self.ir_noise = float(3 * I.std() + 0.02)

    def __call__(self, r):
        g = np.array([r["uv"][i] for i in self.glow])
        s = np.clip(g - self.clean, 0, None)
        T = s.sum()
        shape = s / (T + self.noise)
        irv = max(0.0, r["ir"][self.ir_idx] - self.ir_clean)
        return np.concatenate([shape, [math.log1p(T / self.noise), math.log1p(irv / self.ir_noise)]])

    def names(self):
        return [f"shape_{c}" for c in CHANNEL_NAMES[self.sensor]] + ["log_glow", "log_ir_scatter"]


class Softmax:
    """Multinomial logistic regression with L2, balanced class weights, full-batch gradient descent."""

    def __init__(self, l2=0.02, steps=3000, lr=0.5):
        self.l2, self.steps, self.lr = l2, steps, lr

    def fit(self, X, y, n_classes):
        self.mu = X.mean(0)
        self.sd = X.std(0) + 1e-6
        Z = (X - self.mu) / self.sd
        n, d = Z.shape
        Y = np.eye(n_classes)[y]
        counts = np.bincount(y, minlength=n_classes).astype(float)
        w_s = (n / (n_classes * np.maximum(counts, 1)))[y][:, None]   # balanced weights
        self.W = np.zeros((d, n_classes))
        self.b = np.zeros(n_classes)
        for _ in range(self.steps):
            P = self.proba_z(Z)
            G = w_s * (P - Y) / n
            self.W -= self.lr * (Z.T @ G + self.l2 * self.W)
            self.b -= self.lr * G.sum(0)
        return self

    def proba_z(self, Z):
        L = Z @ self.W + self.b
        L -= L.max(1, keepdims=True)
        E = np.exp(L)
        return E / E.sum(1, keepdims=True)

    def proba(self, X):
        return self.proba_z((X - self.mu) / self.sd)


def cross_validate(X, y, n_classes, folds=5, repeats=5, seed=1):
    """Each reading is predicted by models that never saw it. Stratified folds, repeated."""
    rng = np.random.default_rng(seed)
    votes = np.zeros((len(y), n_classes))
    for _ in range(repeats):
        fold_of = np.empty(len(y), dtype=int)
        for c in range(n_classes):
            idx = np.where(y == c)[0]
            rng.shuffle(idx)
            fold_of[idx] = np.arange(len(idx)) % folds
        for f in range(folds):
            tr, te = fold_of != f, fold_of == f
            if te.sum() == 0 or len(np.unique(y[tr])) < 2:
                continue
            m = Softmax().fit(X[tr], y[tr], n_classes)
            votes[te] += m.proba(X[te])
    return votes / repeats


def plot_confusion(cm, labels, path, title):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    norm = cm / np.maximum(cm.sum(1, keepdims=True), 1)
    fig, ax = plt.subplots(figsize=(1.0 + 0.62 * len(labels), 0.8 + 0.55 * len(labels)), facecolor="#061a2b")
    ax.set_facecolor("#061a2b")
    ax.imshow(norm, cmap="GnBu", vmin=0, vmax=1)
    for i in range(len(labels)):
        for j in range(len(labels)):
            if cm[i, j]:
                ax.text(j, i, int(cm[i, j]), ha="center", va="center", fontsize=8, color="#e6eef5" if norm[i, j] > 0.6 else "#061a2b")
    ax.set_xticks(range(len(labels)), labels, rotation=45, ha="right", fontsize=8, color="#b4c6d6")
    ax.set_yticks(range(len(labels)), labels, fontsize=8, color="#b4c6d6")
    ax.set_xlabel("the model said", color="#7d97ad", fontsize=8)
    ax.set_ylabel("what was really in the jar", color="#7d97ad", fontsize=8)
    for s in ax.spines.values():
        s.set_visible(False)
    ax.set_title(title, color="#e6eef5", fontsize=9)
    fig.tight_layout()
    fig.savefig(path, dpi=160, facecolor=fig.get_facecolor())
    plt.close(fig)


def cf(v):
    """A C float literal that always has a decimal point (1 -> 1.0f, never the invalid 1f)."""
    t = f"{float(v):.7g}"
    if not any(ch in t for ch in ".eEn"):
        t += ".0"
    return t + "f"


def c_array(name, vals, ctype="float", fmt=None):
    body = ", ".join((fmt.format(v) if fmt else cf(v)) for v in vals)
    return f"static const {ctype} {name}[] = {{ {body} }};"


def export_header(path, fz, model, labels, kinds, meta, vectors):
    d, k = model.W.shape
    lines = [
        "// AUTO-GENERATED by tools/train_classifier.py - do not edit by hand.",
        f"// Trained {meta['trained']} on {meta['n_readings']} readings from: {', '.join(meta['logs'])}",
        f"// Cross-validated accuracy: {meta['cv_accuracy'] * 100:.1f}% (substance), {meta['cv_kind_accuracy'] * 100:.1f}% (oil / algae / mud / false alarm / clean)",
        "// SYNTHETIC EXAMPLE DATA - not real measurements. Retrain on your own jar tests." if meta["synthetic"] else "// Trained on real jar-test measurements.",
        "#pragma once",
        "#define NADHEER_HAS_MODEL 1",
        f"#define NM_SYNTHETIC {1 if meta['synthetic'] else 0}",
        f"#define NM_SENSOR_AS7341 {1 if fz.sensor == 'AS7341' else 0}",
        f"#define NM_NCH {fz.n_ch}",
        f"#define NM_NGLOW {len(fz.glow)}",
        f"#define NM_NF {d}",
        f"#define NM_NCLASS {k}",
        f"#define NM_IR_IDX {fz.ir_idx}",
        f'#define NM_MODEL_NAME "{meta["name"]}"',
        f"static const float NM_NOISE = {cf(fz.noise)};",
        f"static const float NM_IR_CLEAN = {cf(fz.ir_clean)};",
        f"static const float NM_IR_NOISE = {cf(fz.ir_noise)};",
        f"static const float NM_UNSURE_BELOW = {cf(UNSURE_BELOW)};",
        c_array("NM_GLOW_IDX", fz.glow, "int", "{}"),
        c_array("NM_CLEAN", fz.clean),
        c_array("NM_MU", model.mu),
        c_array("NM_SD", model.sd),
        "// weights: NM_W[feature * NM_NCLASS + class]",
        c_array("NM_W", model.W.reshape(-1)),
        c_array("NM_B", model.b),
        "static const char* const NM_LABELS[] = { " + ", ".join(f'"{l}"' for l in labels) + " };",
        "static const char* const NM_KINDS[] = { " + ", ".join(f'"{x}"' for x in kinds) + " };",
        "",
        "// Test vectors for the host unit test (uv, ir, expected class, expected probability).",
        f"#define NM_NVEC {len(vectors)}",
        c_array("NM_VEC_UV", [v for vec in vectors for v in vec[0]]),
        c_array("NM_VEC_IR", [v for vec in vectors for v in vec[1]]),
        c_array("NM_VEC_CLASS", [vec[2] for vec in vectors], "int", "{}"),
        c_array("NM_VEC_P", [vec[3] for vec in vectors]),
        "",
    ]
    open(path, "w").write("\n".join(lines))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("logs", nargs="+")
    ap.add_argument("--out", default="logs/model")
    ap.add_argument("--export", action="store_true", help="write firmware/coastal_sentinel/classifier_model.h")
    ap.add_argument("--header", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "firmware", "coastal_sentinel", "classifier_model.h"))
    ap.add_argument("--min-per-class", type=int, default=3)
    a = ap.parse_args()

    rows, synthetic = parse(a.logs)
    fz = Featurizer(rows)
    counts = {}
    for r in rows:
        counts[r["label"]] = counts.get(r["label"], 0) + 1
    dropped = sorted(l for l, n in counts.items() if n < a.min_per_class)
    rows = [r for r in rows if r["label"] not in dropped]
    labels = sorted({r["label"] for r in rows}, key=lambda l: (l != "clean", l))
    kinds = [kind5(l) for l in labels]
    X = np.array([fz(r) for r in rows])
    y = np.array([labels.index(r["label"]) for r in rows])
    K = len(labels)
    if K < 2:
        sys.exit("Need at least two different labels (for example clean + oil).")

    # honest test: predicted by models that never saw the reading
    P = cross_validate(X, y, K)
    pred = P.argmax(1)
    acc = float((pred == y).mean())
    kind_true = np.array([kinds[i] for i in y]); kind_pred = np.array([kinds[i] for i in pred])
    kind_acc = float((kind_true == kind_pred).mean())
    cm = np.zeros((K, K), dtype=int)
    for t, p in zip(y, pred):
        cm[t, p] += 1
    confident = P.max(1) >= UNSURE_BELOW
    conf_acc = float((pred[confident] == y[confident]).mean()) if confident.any() else 0.0

    # the plain rule vs the model, on things that are NOT oil
    not_oil = kind_true != "oil"
    is_oil = ~not_oil
    oil_idx = np.array([r["oil_index"] for r in rows])
    rule_false = int(((oil_idx > ALERT_LEVEL_OIL) & not_oil).sum())
    model_false = int(((kind_pred == "oil") & not_oil).sum())
    rule_hit = int(((oil_idx > ALERT_LEVEL_OIL) & is_oil).sum())
    model_hit = int(((kind_pred == "oil") & is_oil).sum())

    model = Softmax().fit(X, y, K)
    os.makedirs(a.out, exist_ok=True)
    name = f"{fz.sensor}-{datetime.date.today().isoformat()}" + ("-SYNTHETIC" if synthetic else "")
    meta = {"name": name, "trained": datetime.datetime.now().isoformat(timespec="minutes"), "logs": [os.path.basename(p) for p in a.logs],
            "n_readings": len(rows), "synthetic": synthetic, "cv_accuracy": acc, "cv_kind_accuracy": kind_acc}
    json.dump({**meta, "sensor": fz.sensor, "labels": labels, "kinds": kinds, "features": fz.names(),
               "clean": fz.clean.tolist(), "noise": fz.noise, "ir_clean": fz.ir_clean, "ir_noise": fz.ir_noise,
               "mu": model.mu.tolist(), "sd": model.sd.tolist(), "W": model.W.tolist(), "b": model.b.tolist(),
               "unsure_below": UNSURE_BELOW, "confusion": cm.tolist(), "counts": {l: counts[l] for l in labels}},
              open(os.path.join(a.out, "model.json"), "w"), indent=1)

    title = f"Cross-validated: {acc * 100:.0f}% right" + (" (SYNTHETIC DATA)" if synthetic else "")
    try:
        plot_confusion(cm, labels, os.path.join(a.out, "confusion.png"), title)
    except Exception as e:
        print("(no chart:", e, ")")

    md = ["# Nadheer glow classifier", ""]
    if synthetic:
        md += ["> **SYNTHETIC EXAMPLE DATA - these are not measurements.** Run this on your real jar logs before quoting any number.", ""]
    md += [f"Sensor: **{fz.sensor}**. {len(rows)} readings, {K} labels. Model: softmax regression on {X.shape[1]} features "
           f"(glow shape per colour, total glow, infrared scatter). Runs on the buoy.", "",
           "## How well it works (honest test)", "",
           "Every reading is predicted by a model that **never saw it** (5-fold cross-validation, repeated 5 times).", "",
           f"- **Right substance: {acc * 100:.0f}%**",
           f"- **Right kind** (clean / oil / algae / mud / false alarm): **{kind_acc * 100:.0f}%**",
           f"- When it is confident (probability at least {UNSURE_BELOW:.0%}, {confident.mean() * 100:.0f}% of readings): {conf_acc * 100:.0f}% right",
           "", "## Compared with the plain alert level", "",
           f"| | Plain rule (oil index > {ALERT_LEVEL_OIL:g}) | Classifier |", "|---|---|---|",
           f"| Oil samples called oil | {rule_hit} of {int(is_oil.sum())} | {model_hit} of {int(is_oil.sum())} |",
           f"| Non-oil samples wrongly called oil (false alarms) | {rule_false} of {int(not_oil.sum())} | {model_false} of {int(not_oil.sum())} |",
           "", "## Confusion table (rows = what was in the jar, columns = what the model said)", "",
           "| | " + " | ".join(labels) + " |", "|---|" + "---|" * K]
    md += [f"| {labels[i]} | " + " | ".join(str(cm[i, j]) for j in range(K)) + " |" for i in range(K)]
    md += ["", "| label | kind | readings |", "|---|---|---|"] + [f"| {l} | {kinds[i]} | {counts[l]} |" for i, l in enumerate(labels)]
    if dropped:
        md += ["", f"Left out (fewer than {a.min_per_class} readings): " + ", ".join(dropped)]
    md += ["", "## Honest limits", "",
           "- It only knows the substances you measured. Anything new gets the nearest label, often with low probability: the dashboard shows those as *unsure*.",
           "- Jars are not the sea. Sun, waves, weathered oil and other water change the glow. Re-test at the pier and retrain.",
           "- Few readings per label means the accuracy above is a first estimate, not a guarantee.",
           "- The model uses this buoy's clean-water glow. Retrain if you change the sensor, LEDs or windows.",
           "- With the TCS34725 (3 colours) expect more confusion than with the AS7341 (8 colours)."]
    open(os.path.join(a.out, "report.md"), "w").write("\n".join(md) + "\n")
    print("\n".join(md[:md.index("## Confusion table (rows = what was in the jar, columns = what the model said)")]))

    if a.export:
        # test vectors: a few real readings with the final model's answers, so the C code can be checked
        pick = []
        for c in range(K):
            pick += [i for i in np.where(y == c)[0][:2]]
        Pf = model.proba(X[pick])
        vectors = [(rows[i]["uv"], rows[i]["ir"], int(Pf[j].argmax()), float(Pf[j].max())) for j, i in enumerate(pick)]
        export_header(os.path.abspath(a.header), fz, model, labels, kinds, meta, vectors)
        print(f"\nFirmware model written: {os.path.abspath(a.header)}  (re-upload the firmware to use it)")
        if synthetic:
            print("WARNING: trained on SYNTHETIC example data. The buoy will report it as a synthetic model.")
    print(f"Model + report: {a.out}")


if __name__ == "__main__":
    main()
