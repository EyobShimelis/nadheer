// Step 7: battery voltage through the 100k/100k divider on GPIO 1.
//   battery + -> 100k -> GPIO 1 -> 100k -> GND.
// Expect: the same voltage as your multimeter on the cells, within 0.05 V.
// If it is off by a constant factor, adjust BATT_DIVIDER in config.h.
void setup() { Serial.begin(115200); delay(1000); }
void loop() {
  uint32_t mv = 0; for (int i = 0; i < 16; i++) mv += analogReadMilliVolts(1);
  float v = mv / 16.0f * 2.0f / 1000.0f;
  Serial.printf("battery %.3f V %s\n", v, v < 2.5f ? "(no battery? running from USB)" : "");
  delay(1000);
}
