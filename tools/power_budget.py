#!/usr/bin/env python3
"""Coastal Sentinel power budget: battery life and solar balance for the demo (always on)
and deployment (deep sleep) modes. All assumptions are listed and editable."""
import json, sys

A = {  # assumptions
    "battery_wh": 2 * 1.8 * 3.7,          # 2 x 1800 mAh Francell in parallel (genuine 3000 mAh cells: 22.2 Wh)
    "boost_eff": 0.85,                    # MT3608 3.7 -> 5 V
    "ldo_ratio": 3.3 / 5.0,               # DevKit LDO 5 -> 3.3 V (linear: wastes the rest)
    "esp_active_ma": 85,                  # ESP32-S3, Wi-Fi connected, light traffic (3.3 V)
    "esp_wake_ma": 130,                   # average while connecting + sending (3.3 V)
    "wake_s": 8.0,                        # one deep-sleep cycle: Wi-Fi join + measure + send
    "board_sleep_ma_5v": 12,              # DevKit in deep sleep: LDO quiescent + USB-UART + power LED (5 V side)
    "boost_quiescent_ma": 2,
    "ring_avg_ma_5v": 45,                 # 24 LEDs, brightness 40/255, breathing
    "ring_idle_ma_5v": 15,                # WS2812B idle current, ~0.6 mA each, even when dark
    "gps_ma": 45,                         # NEO-6M tracking (3.3 V)
    "uv_led_w": 2.3, "ir_led_w": 0.15,    # while pulsing
    "led_on_s_per_cycle": 0.25,           # per LED per measurement (4 pulses + settle + integration)
    "solar_peak_w": 2.0, "sun_hours": 5.0,  # UAE December ~5 peak-sun-hours, panel flat on the lid
    "solar_derate": 0.65,                 # TP4056 linear charger, heat, flat panel, dirt
}


def demo_mode(a, interval_s=30):
    esp_w = a["esp_active_ma"] / 1000 * 3.3 / a["ldo_ratio"] / a["boost_eff"]
    ring_w = a["ring_avg_ma_5v"] / 1000 * 5 / a["boost_eff"]
    gps_w = a["gps_ma"] / 1000 * 3.3 / a["ldo_ratio"] / a["boost_eff"]
    led_w = (a["uv_led_w"] + a["ir_led_w"]) * a["led_on_s_per_cycle"] / interval_s / a["boost_eff"]
    tot = esp_w + ring_w + gps_w + led_w
    return {"esp32_w": esp_w, "ring_w": ring_w, "gps_w": gps_w, "leds_w": led_w, "total_w": tot}


def deploy_mode(a, interval_s=300, ring_switched=False, gps_minutes_per_hour=1.0):
    cycles = 86400 / interval_s
    wake_j = a["esp_wake_ma"] / 1000 * 3.3 / a["ldo_ratio"] / a["boost_eff"] * a["wake_s"] \
        + (a["uv_led_w"] + a["ir_led_w"]) * a["led_on_s_per_cycle"] / a["boost_eff"]
    sleep_w = (a["board_sleep_ma_5v"] / 1000 * 5 + (0 if ring_switched else a["ring_idle_ma_5v"] / 1000 * 5)) / a["boost_eff"] \
        + a["boost_quiescent_ma"] / 1000 * 3.7
    gps_wh = a["gps_ma"] / 1000 * 3.3 / a["ldo_ratio"] / a["boost_eff"] * gps_minutes_per_hour / 60 * 24
    wh_day = cycles * wake_j / 3600 + sleep_w * 24 + gps_wh
    return {"cycles_per_day": cycles, "wake_energy_j": wake_j, "sleep_w": sleep_w, "gps_wh_day": gps_wh, "wh_per_day": wh_day}


def main():
    a = dict(A)
    solar = a["solar_peak_w"] * a["sun_hours"] * a["solar_derate"]
    d = demo_mode(a)
    out = {"assumptions": a, "solar_wh_per_day": round(solar, 2)}
    out["demo_always_on_30s"] = {k: round(v, 3) for k, v in d.items()}
    out["demo_always_on_30s"]["battery_hours"] = round(a["battery_wh"] / d["total_w"], 1)
    out["demo_always_on_30s"]["battery_hours_genuine_3000mAh"] = round(2 * 3.0 * 3.7 / d["total_w"], 1)
    out["demo_always_on_30s"]["wh_per_day"] = round(d["total_w"] * 24, 1)
    for name, kw in (("deploy_5min_ring_powered", {}), ("deploy_5min_ring_switched", {"ring_switched": True}),
                     ("deploy_15min_ring_switched", {"interval_s": 900, "ring_switched": True})):
        r = deploy_mode(a, **kw)
        r = {k: round(v, 3) for k, v in r.items()}
        r["days_on_battery_no_sun"] = round(a["battery_wh"] / r["wh_per_day"], 1)
        r["solar_margin_x"] = round(solar / r["wh_per_day"], 2)
        r["energy_neutral"] = solar > r["wh_per_day"]
        out[name] = r
    json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "power_budget.json", "w"), indent=1)
    print(json.dumps({k: v for k, v in out.items() if k != "assumptions"}, indent=1))


if __name__ == "__main__":
    main()
