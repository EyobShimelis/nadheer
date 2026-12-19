// Step 5: UV and IR LEDs through the MOSFET modules.
//   UV module signal -> GPIO 4, IR module signal -> GPIO 6, module VIN/GND -> 5 V rail.
//   UV star + 4.7 ohm 1 W in series. 5 mm IR LED + 100 ohm (or 3 W IR + 4.7 ohm 1 W).
// !! SET THE MT3608 TO 5.0 V WITH THE MULTIMETER BEFORE CONNECTING ANY LED !!
// !! WEAR THE UV GLASSES. NEVER LOOK INTO THE UV LED. !!
// Expect: UV flashes 3 short pulses (violet, faint), IR flashes 3 (invisible: look with a
// phone camera - most phone front cameras show IR as purple/white).
// Each pulse is 100 ms, far below what heats the LEDs.
#define PIN_UV 4
#define PIN_IR 6
void pulse(int pin, const char* name) {
  Serial.printf("%s: 3 pulses\n", name);
  for (int i = 0; i < 3; i++) { digitalWrite(pin, HIGH); delay(100); digitalWrite(pin, LOW); delay(400); }
}
void setup() {
  pinMode(PIN_UV, OUTPUT); pinMode(PIN_IR, OUTPUT);
  digitalWrite(PIN_UV, LOW); digitalWrite(PIN_IR, LOW);
  Serial.begin(115200); delay(1000); Serial.println("LED test - glasses on");
}
void loop() { pulse(PIN_UV, "UV"); delay(1000); pulse(PIN_IR, "IR"); delay(3000); }
