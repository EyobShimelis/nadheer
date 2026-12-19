// Step 4: GPS NEO-6M.  GPS TX -> GPIO 18, GPS RX -> GPIO 17, VCC -> 3V3, GND -> GND.
// Do this OUTDOORS or at an open window. First fix can take 1-5 minutes (cold start).
// Expect: "chars" rising every second (wiring OK), then sats > 3 and a position.
// The small red LED on the GPS blinks once a second when it has a fix.
#include <TinyGPSPlus.h>
TinyGPSPlus gps;
HardwareSerial G(1);
void setup() { Serial.begin(115200); G.begin(9600, SERIAL_8N1, 18, 17); Serial.println("GPS test"); }
void loop() {
  while (G.available()) gps.encode(G.read());
  static uint32_t t = 0;
  if (millis() - t > 1000) {
    t = millis();
    Serial.printf("chars %lu  sats %d  fix %s", (unsigned long)gps.charsProcessed(), gps.satellites.isValid() ? (int)gps.satellites.value() : 0,
                  gps.location.isValid() ? "YES" : "no");
    if (gps.location.isValid()) Serial.printf("  %.6f, %.6f", gps.location.lat(), gps.location.lng());
    if (gps.charsProcessed() < 10) Serial.print("   <- no data: swap the TX/RX wires?");
    Serial.println();
  }
}
