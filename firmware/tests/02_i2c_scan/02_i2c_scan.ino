// Step 2 test: is the light sensor wired correctly?
// Wiring: sensor VIN -> 3V3, GND -> GND, SDA -> GPIO 8, SCL -> GPIO 9
// Expected in the Serial Monitor (115200):
//   0x29  = TCS34725      0x39 = AS7341
#include <Wire.h>

void setup() {
  Serial.begin(115200);
  delay(1500);
  Wire.begin(8, 9);
}

void loop() {
  int found = 0;
  Serial.println("Scanning I2C...");
  for (uint8_t a = 1; a < 127; a++) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      Serial.printf("  found device at 0x%02X", a);
      if (a == 0x29) Serial.print("  <- TCS34725");
      if (a == 0x39) Serial.print("  <- AS7341");
      Serial.println();
      found++;
    }
  }
  if (!found) Serial.println("  nothing found: check 3V3, GND, SDA=8, SCL=9");
  Serial.println();
  delay(3000);
}
