// Step 3: the 24-LED ring.  DIN -> GPIO 7, 5V -> MT3608 5 V output, GND -> GND.
// Expect: a green dot running round, then all LEDs red, green, blue, white (dim).
// If only the first LED lights or colours are wrong: check DIN wire and the 5 V.
#include <Adafruit_NeoPixel.h>
#define PIN_RING 7
#define N 24
Adafruit_NeoPixel ring(N, PIN_RING, NEO_GRB + NEO_KHZ800);
void setup() { Serial.begin(115200); ring.begin(); ring.setBrightness(30); ring.clear(); ring.show(); Serial.println("ring test"); }
void loop() {
  for (int i = 0; i < N; i++) { ring.clear(); ring.setPixelColor(i, 0x00FF00); ring.show(); delay(40); }
  const uint32_t cols[] = {0xFF0000, 0x00FF00, 0x0000FF, 0xFFFFFF};
  for (uint32_t c : cols) { for (int i = 0; i < N; i++) ring.setPixelColor(i, c); ring.show(); delay(500); }
  Serial.println("cycle done - all 24 lit in red, green, blue, white?");
}
