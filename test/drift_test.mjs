// Tests for dashboard/drift.js (run: node test/drift_test.mjs)
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const D = require("../dashboard/drift.js");

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log("ok -", name); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

ok("distance: 1 degree of latitude is about 111 km", () => near(D.distanceKm({ lat: 24, lon: 53 }, { lat: 25, lon: 53 }), 111.2, 0.3, "km"));
ok("bearing: due east is 90", () => near(D.bearingDeg({ lat: 24, lon: 53 }, { lat: 24, lon: 53.1 }), 90, 0.1, "deg"));
ok("bearing: due north is 0", () => near(D.bearingDeg({ lat: 24, lon: 53 }, { lat: 24.1, lon: 53 }) % 360, 0, 0.1, "deg"));

ok("wind from the west, no current: oil goes east at 3 % of the wind", () => {
  const v = D.driftVelocity({ windMs: 10, windFromDeg: 270, currentMs: 0, currentToDeg: 0 });
  near(v.speed, 0.3, 1e-9, "speed"); near(v.toDeg, 90, 1e-6, "direction");
});
ok("current flowing north adds to it", () => {
  const v = D.driftVelocity({ windMs: 0, windFromDeg: 0, currentMs: 0.2, currentToDeg: 0 });
  near(v.speed, 0.2, 1e-9, "speed"); near(v.toDeg % 360, 0, 1e-6, "direction");
});

ok("a site straight downwind gets an ETA; distance/speed minus the reach radius", () => {
  const origin = { lat: 24.0, lon: 53.0 };
  const site = { name: "East intake", lat: 24.0, lon: 53.0 + 20 / (111.32 * Math.cos(24 * Math.PI / 180)) };   // ~20 km east
  const r = D.estimate(origin, { windMs: 10, windFromDeg: 270, currentMs: 0, currentToDeg: 0 }, [site]);
  assert.equal(r.hits.length, 1);
  // (20 km - 3 km) / 0.3 m/s = 15.7 h
  near(r.hits[0].hours, (17000 / 0.3) / 3600, 0.15, "hours");
});
ok("a site upwind is never reached", () => {
  const origin = { lat: 24.0, lon: 53.0 };
  const r = D.estimate(origin, { windMs: 10, windFromDeg: 270, currentMs: 0, currentToDeg: 0 }, [{ name: "W", lat: 24.0, lon: 52.8 }]);
  assert.equal(r.hits.length, 0);
});
ok("a site far off to the side of the path is not reached", () => {
  const origin = { lat: 24.0, lon: 53.0 };
  const r = D.estimate(origin, { windMs: 10, windFromDeg: 270, currentMs: 0, currentToDeg: 0 }, [{ name: "NE", lat: 24.2, lon: 53.2 }]);
  assert.equal(r.hits.length, 0);
});
ok("a site already within the reach radius is flagged as 'already'", () => {
  const r = D.estimate({ lat: 24.142, lon: 53.445 }, D.TYPICAL);
  const mirfa = r.hits.find((h) => h.site.name.startsWith("Mirfa"));
  assert.ok(mirfa && mirfa.already, "Mirfa intake is ~2.3 km from the Mirfa demo buoy");
});
ok("dead calm: no hits, no crash", () => {
  const r = D.estimate({ lat: 24, lon: 53 }, { windMs: 0, windFromDeg: 0, currentMs: 0, currentToDeg: 0 });
  assert.equal(r.hits.length, 0);
});
ok("beyond 48 h is ignored", () => {
  const origin = { lat: 24.0, lon: 52.0 };
  const r = D.estimate(origin, { windMs: 1, windFromDeg: 270, currentMs: 0, currentToDeg: 0 }, [{ name: "far", lat: 24.0, lon: 53.5 }]);
  assert.equal(r.hits.length, 0);
});
ok("unit conversion", () => {
  near(D.toMs(36, "km/h"), 10, 1e-9, "km/h"); near(D.toMs(10, "m/s"), 10, 1e-9, "m/s"); near(D.toMs(10, "kn"), 5.14444, 1e-4, "kn");
});
ok("time wording", () => {
  assert.equal(D.fmtHours(0.3, "en"), "about 20 min");
  assert.equal(D.fmtHours(6.2, "en"), "about 6 h");
  assert.equal(D.fmtHours(6.3, "en"), "about 6.5 h");
  assert.equal(D.fmtHours(14.4, "en"), "about 14 h");
  assert.equal(D.fmtHours(3, "ar"), "نحو 3 ساعة");
});
ok("path points move downwind", () => {
  const r = D.estimate({ lat: 24, lon: 53 }, { windMs: 10, windFromDeg: 270, currentMs: 0, currentToDeg: 0 }, []);
  assert.ok(r.path[3].lon > r.path[1].lon && Math.abs(r.path[3].lat - 24) < 1e-9);
  near(r.path[3].km, 0.3 * 24 * 3.6, 0.01, "24 h distance");
});
console.log(`\n${n} drift tests passed`);
