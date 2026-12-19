# Safety and risks

| Risk | What could happen | Mitigation |
|---|---|---|
| UV LED (365 nm) | eye damage | pulses capped at 150 ms (`LED_MAX_ON_MS`); LED sits in a light-tight tube aimed at the water; wear UV glasses when building and testing |
| Lithium 18650 cells | fire from a short, overcharging or crushing | TP4056 charger with protection; cells in parallel; firmware sleeps when the battery is low or critical; use genuine cells |
| Water in the box | electronics destroyed | IP67 box; windows bedded in silicone; DHT22 box-humidity leak alarm (cyan light, `leak` on the dashboard); desiccant |
| Capsize, drift or collision | buoy lost; hazard to boats | stable to about 85–90° heel; no capsize below 35 m/s wind (CAD v2 checks); bright collar; tether; GPS position |
| False alarms | people stop trusting alerts | clean-water baseline; 2 readings in a row before an alert; mud and cooking-oil tests; satellite cross-check; every alert says "confirm with a water sample" |
| Missed thin sheen | spill not noticed | sensor looks at the surface from a dark hood; ambient-light warning; readings every few minutes |
| Cyber security | fake or tampered data | each buoy has its own key (stored as a hash); RLS lets the public read only; ingest is service-role only; no secrets in the repo |
| Personal data | privacy breach | written consent; interviews anonymised before anything enters the repo |
| Marine litter | buoy pollutes | parts are recoverable and the buoy is tethered; ballast sealed in hot glue, with no loose lead |
