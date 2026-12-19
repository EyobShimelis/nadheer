#!/usr/bin/env python3
"""Writes tools/example_jar_log.csv: a SYNTHETIC jar-test log in the exact firmware CSV format,
so tools/thresholds.py can be tried (and tested) before the real jar tests. NOT real measurements."""
import random
random.seed(7)
B = {"oil": 1.2, "algae": 0.3, "turb": 1.1}      # clean-water raw (lens glow / leakage)
samples = [("clean", 0, 0, 0)] + \
          [(f"oil {d} drop{'s' if d > 1 else ''}", 3.4 * d ** 0.8, 0, 0.3) for d in (1, 2, 4)] + \
          [("diesel 1 drop", 4.6, 0, 0.3), ("cooking oil 2 drops", 1.3, 0, 0.4), ("clean", 0, 0, 0)] + \
          [(f"spirulina {p} pinch{'es' if p > 1 else ''}", 0.15 * p, 2.6 * p, 0.6 * p) for p in (1, 2, 3)] + \
          [("clean", 0, 0, 0)] + [(f"mud {t} tsp", 0.12 * t, 0.05 * t, 6.5 * t) for t in (1, 2)] + \
          [("baby powder 1 tsp", 0.1, 0.02, 7.2)] + \
          [("sunscreen 1 drop", 2.0, 0, 0.4), ("foam piece", 0.8, 0.1, 0.5), ("clean", 0, 0, 0)]
# (v0.6) synthetic AS7341 spectra too (uv0..uv9, ir0..ir9 = 415 445 480 515 555 590 630 680 clear NIR),
# so tools/fingerprint.py can be tried. Shapes are rough textbook-like guesses, NOT measurements.
SHAPE = {  # relative glow per channel 415..680 under the UV LED
    "oil": [0.5, 1.0, 1.3, 1.1, 0.6, 0.3, 0.15, 0.1], "diesel": [1.5, 1.3, 0.8, 0.35, 0.15, 0.05, 0.02, 0.02],
    "cooking oil": [0.2, 0.4, 0.6, 0.7, 0.65, 0.45, 0.3, 0.45], "sunscreen": [1.9, 0.9, 0.25, 0.08, 0.04, 0.02, 0.01, 0.01],
    "foam": [0.9, 0.8, 0.5, 0.25, 0.12, 0.06, 0.03, 0.02], "spirulina": [0.03, 0.03, 0.04, 0.04, 0.04, 0.05, 0.25, 1.0],
}
LENS = [0.3, 0.4, 0.5, 0.3, 0.2, 0.1, 0.1, 0.2]          # clean-water glow (lens, window)
rs = random.Random(11)                                    # separate generator: the index columns stay as before


def spectra(note, oil, alg, turb):
    key = next((k for k in ("cooking oil", "diesel", "sunscreen", "foam", "spirulina", "oil") if k in note), None)
    sig = [0.0] * 8
    if key == "spirulina":
        sig = [v * alg for v in SHAPE[key]]
    elif key:
        sh = SHAPE[key]; k = oil / (sh[1] + sh[2] + sh[3]); sig = [v * k for v in sh]
    uv = [max(0.0, (LENS[i] + sig[i]) * rs.gauss(1, 0.05) + rs.gauss(0, 0.04)) for i in range(8)]
    uv += [sum(uv) * 1.1, 0.1 + rs.gauss(0, 0.02)]
    ir = [0.05 + rs.gauss(0, 0.01) for _ in range(8)] + [0.6 + 0.3 * turb, 1.0 + turb * rs.gauss(1, 0.06)]
    return uv + ir


lines = ["# SYNTHETIC EXAMPLE - made by tools/make_example_log.py, NOT real measurements",
         "CSV,ms,seq,note,oil,algae,turb,oil_raw,algae_raw,turb_raw,gain,ambient,saturated,water_c,"
         + ",".join(f"uv{i}" for i in range(10)) + "," + ",".join(f"ir{i}" for i in range(10))]
ms, seq = 0, 0
for note, oil, alg, turb in samples:
    for _ in range(6):
        ms += 30000; seq += 1
        o = oil * random.gauss(1, 0.08) + random.gauss(0, 0.3)
        a = alg * random.gauss(1, 0.08) + 0.06 * oil + random.gauss(0, 0.2)
        t = turb * random.gauss(1, 0.08) + random.gauss(0, 0.4)
        sp = ",".join(f"{v:.3f}" for v in spectra(note, oil, alg, turb))
        lines.append(f'CSV,{ms},{seq},"{note}",{o:.3f},{a:.3f},{t:.3f},{o + B["oil"]:.3f},{a + B["algae"]:.3f},{t + B["turb"]:.3f},256.0,0.012,0,24.30,{sp}')
open("example_jar_log.csv", "w").write("\n".join(lines) + "\n")
print(len(lines) - 2, "readings written")
