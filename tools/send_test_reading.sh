#!/usr/bin/env bash
# Sends one fake reading to your ingest function, like the buoy would.
# Use it to check the backend works before the hardware is ready.
#
#   ./tools/send_test_reading.sh          -> a clean-water reading
#   ./tools/send_test_reading.sh oil      -> a reading with an oil alert
#
# Needs a .env file (copy .env.example) with INGEST_URL, DEVICE_ID, DEVICE_KEY.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env — copy .env.example to .env and fill it in."; exit 1; }
set -a; . ./.env; set +a

if [ "${1:-}" = "oil" ]; then OIL=9.5; ALERTS='["oil"]'; else OIL=0.8; ALERTS='[]'; fi

BODY=$(cat <<EOF
{"device_id":"$DEVICE_ID","fw":"test","seq":$RANDOM,"uptime_s":60,"sensor":"TCS34725",
 "baseline_set":true,"oil_index":$OIL,"algae_index":0.3,"turbidity_index":0.2,"gain":16,
 "saturated":false,"alerts":$ALERTS,"lat":24.123,"lon":53.441,"water_temp_c":24.6,
 "battery_v":3.95,"battery_pct":72,"rssi":-60}
EOF
)

echo "Sending to $INGEST_URL ..."
curl -sS -w "\nHTTP %{http_code}\n" -X POST "$INGEST_URL" \
  -H "Content-Type: application/json" \
  -H "x-device-key: $DEVICE_KEY" \
  -H "x-simulated: 1" \
  -d "$BODY"
