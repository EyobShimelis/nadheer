# Novelty: what is new in Nadheer

**What exists today**

- Professional data buoys with oil and chlorophyll fluorometers. A platform alone costs about USD 7,000, and each sensor costs extra, so a region has only a few of them.
- Satellite radar slick detection, for example SkyTruth Cerulean. It is free and covers a wide area, but a satellite passes only every few days, and the detections are unconfirmed.
- Low-cost DIY water-quality buoys (about USD 1,000). They measure pH, conductivity and temperature, but not oil.

**What Nadheer adds**

1. **An oil node for about AED 600.** It is cheap enough to place at every desalination intake, port and beach in Al Dhafra, not only at a few research sites.
2. **It looks at the surface film from above.** A fresh spill floats, and submerged probes miss a thin sheen. Our dark hood keeps the sensor 45 mm above the water, and the reading is taken with the LED off and on, so sunlight is subtracted.
3. **One UV LED, three answers.** A 365 nm LED excites oil (445–515 nm) and chlorophyll (680 nm) at the same time, and the 11-channel AS7341 reads both. An 850 nm IR channel measures turbidity, so mud is not mistaken for oil.
4. **Satellite plus buoy on one map.** Cerulean slicks from the last 30 days are drawn next to live buoy readings. A satellite detection near a buoy can be confirmed within minutes.
5. **It recognises what is glowing, on the buoy.** A small machine-learning model, to be trained on our own jar tests, reads the shape of the glow across 8 colours and says "engine oil", "diesel", "algae", "sunscreen" or "mud", with a confidence. It runs on the ESP32: no internet, no AI fees. Low-confidence answers are shown as "unsure". The training tool and the on-buoy code are built and tested (the C++ code matches Python on 18 test cases); the current example model uses synthetic data until the jar tests are done.
6. **Alerts people can act on, in Arabic and English.** Every alert gets a short English and Arabic message on the dashboard and by Telegram, with a drift estimate to the nearest intake or beach, and says "confirm with a water sample".
7. **Open and locally buildable.** The design is MIT-licensed and uses printed parts and off-the-shelf modules, so it can be assembled and serviced in Al Dhafra.

**Evidence to add before submission**

- [ ] Jar-test curves from real measurements, replacing the synthetic example. The curves should cover:
  - the oil detection limit
  - mud and cooking-oil false alarms
- [ ] Tank or sea demo recording
- [ ] Feedback from 2 users, anonymised
- [ ] Partnership letter
