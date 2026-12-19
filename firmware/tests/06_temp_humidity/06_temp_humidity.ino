// Step 6: water temperature (DS18B20 probe) + box humidity (DHT22).
//   DS18B20: red -> 3V3, black -> GND, yellow -> GPIO 15, plus 4.7 k from yellow to 3V3.
//   DHT22:   pin1 VCC -> 3V3, pin2 DATA -> GPIO 16 (10 k to 3V3 if it is a bare sensor), pin4 -> GND.
// Expect: water ~ room temperature (hold the probe: it rises), humidity 30-70 %.
// Breathe on the DHT22: humidity jumps up - that is how the leak warning works.
#include <OneWire.h>
#include <DallasTemperature.h>
#include <DHT.h>
OneWire ow(15); DallasTemperature ds(&ow); DHT dht(16, DHT22);
void setup() { Serial.begin(115200); ds.begin(); dht.begin(); delay(1000);
  Serial.printf("DS18B20 found: %d\n", ds.getDeviceCount()); }
void loop() {
  ds.requestTemperatures(); float w = ds.getTempCByIndex(0);
  float h = dht.readHumidity(), t = dht.readTemperature();
  Serial.printf("water %s C   box %s %%RH  %s C\n", w > -100 ? String(w, 2).c_str() : "not found",
                isnan(h) ? "--" : String(h, 0).c_str(), isnan(t) ? "--" : String(t, 1).c_str());
  delay(2500);
}
