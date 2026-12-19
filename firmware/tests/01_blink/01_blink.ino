// Step 1 test: is the board alive and can I upload code?
// The RGB LED on the board cycles red -> green -> blue, and the
// Serial Monitor (115200) prints a counter.
// If the LED stays dark, change 48 to 38 (some boards use 38).
#include <Adafruit_NeoPixel.h>
#define PIN_ONBOARD_RGB 48

Adafruit_NeoPixel pix(1, PIN_ONBOARD_RGB, NEO_GRB + NEO_KHZ800);
uint32_t colors[] = {0xFF0000, 0x00FF00, 0x0000FF};
int n = 0;

void setup() {
  Serial.begin(115200);
  pix.begin();
  pix.setBrightness(30);
}

void loop() {
  pix.setPixelColor(0, colors[n % 3]);
  pix.show();
  Serial.printf("Hello from Coastal Sentinel! count = %d\n", n++);
  delay(700);
}
