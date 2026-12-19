// =============================================================
//  Nadheer: "what is glowing?" classifier, running ON the buoy.
//
//  A small machine-learning model (softmax regression) trained on our own
//  jar tests by tools/train_classifier.py. It looks at the SHAPE of the
//  glow across the colour channels, how strong it is, and how muddy the
//  water is, and says e.g. "engine oil 0.91" or "sunscreen 0.77".
//  No internet, no AI service, a few hundred multiplications.
//
//  The numbers live in classifier_model.h, written by the training tool
//  (python3 tools/train_classifier.py logs/jar_*.csv --export).
//  Until a model is trained, NADHEER_HAS_MODEL is 0 and nothing is sent.
//  Pure C++ (no Arduino calls), so it is unit-tested on a laptop too.
// =============================================================
#pragma once
#include <math.h>
#ifdef NM_MODEL_PATH          // tests point this at a freshly trained model
#include NM_MODEL_PATH
#else
#include "classifier_model.h"
#endif

#ifndef NADHEER_HAS_MODEL
#define NADHEER_HAS_MODEL 0
#endif

// uv / ir: the LED-on minus LED-off spectra (Spectrum.ch, normalised to 1x gain).
// nCh: channels the sensor gave (10 = AS7341, 4 = TCS34725).
// Returns the class index (NM_LABELS[i]) or -1 if no model / wrong sensor; *pOut = probability 0..1.
inline int nadheer_classify(const float* uv, const float* ir, int nCh, float* pOut) {
#if NADHEER_HAS_MODEL
  if (nCh != NM_NCH) { if (pOut) *pOut = 0; return -1; }   // model trained for the other sensor
  float s[NM_NGLOW], T = 0;
  for (int i = 0; i < NM_NGLOW; i++) { float v = uv[NM_GLOW_IDX[i]] - NM_CLEAN[i]; s[i] = v > 0 ? v : 0; T += s[i]; }
  float f[NM_NF];
  for (int i = 0; i < NM_NGLOW; i++) f[i] = s[i] / (T + NM_NOISE);
  f[NM_NGLOW] = log1pf(T / NM_NOISE);
  float irv = ir[NM_IR_IDX] - NM_IR_CLEAN;
  f[NM_NGLOW + 1] = log1pf((irv > 0 ? irv : 0) / NM_IR_NOISE);
  float logit[NM_NCLASS], mx = -1e30f;
  for (int c = 0; c < NM_NCLASS; c++) {
    float z = NM_B[c];
    for (int j = 0; j < NM_NF; j++) z += ((f[j] - NM_MU[j]) / NM_SD[j]) * NM_W[j * NM_NCLASS + c];
    logit[c] = z;
    if (z > mx) mx = z;
  }
  float sum = 0; int best = 0;
  for (int c = 0; c < NM_NCLASS; c++) { logit[c] = expf(logit[c] - mx); sum += logit[c]; if (logit[c] > logit[best]) best = c; }
  if (pOut) *pOut = logit[best] / sum;
  return best;
#else
  (void)uv; (void)ir; (void)nCh;
  if (pOut) *pOut = 0;
  return -1;
#endif
}
