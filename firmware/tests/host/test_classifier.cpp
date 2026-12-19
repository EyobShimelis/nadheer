// Host test: the C classifier gives the same answers as the Python training tool.
//   python3 tools/train_classifier.py tools/example_jar_log.csv --out /tmp/m --export --header /tmp/m/classifier_model.h
//   g++ -std=c++17 -Wall -Wextra -Werror -DNM_MODEL_PATH='"/tmp/m/classifier_model.h"' -Ifirmware/coastal_sentinel firmware/tests/host/test_classifier.cpp -o tc && ./tc
#include <cstdio>
#include <cmath>
#include "classifier.h"

int main() {
#if !NADHEER_HAS_MODEL
  std::printf("no model header on the include path\n");
  return 1;
#else
  int fails = 0;
  for (int v = 0; v < NM_NVEC; v++) {
    float p = 0;
    int c = nadheer_classify(&NM_VEC_UV[v * NM_NCH], &NM_VEC_IR[v * NM_NCH], NM_NCH, &p);
    if (c != NM_VEC_CLASS[v] || std::fabs(p - NM_VEC_P[v]) > 2e-3f) {
      std::printf("FAIL vector %d: got %s %.4f, expected %s %.4f\n", v, c >= 0 ? NM_LABELS[c] : "-", p, NM_LABELS[NM_VEC_CLASS[v]], NM_VEC_P[v]);
      fails++;
    }
  }
  float p; float z[16] = {0};
  if (nadheer_classify(z, z, NM_NCH + 1, &p) != -1) { std::printf("FAIL: wrong sensor must give -1\n"); fails++; }
  std::printf("%d of %d vectors match the Python model%s\n", NM_NVEC - fails, NM_NVEC, fails ? "" : " - OK");
  return fails ? 1 : 0;
#endif
}
