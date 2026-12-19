// =============================================================
//  Dashboard settings.
//  Supabase -> Project Settings -> API: copy the Project URL and the
//  anon / publishable key. That key is meant to be public: the database
//  rules only let it READ. Never put the service_role / secret key here.
//
//  While these still say YOUR-PROJECT, the dashboard runs in DEMO MODE
//  with simulated buoys (no backend needed). Add ?demo=1 to the address
//  to force demo mode at any time.
// =============================================================
window.CS_CONFIG = {
  SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
  SUPABASE_ANON_KEY: "your-anon-or-publishable-key",
  OFFLINE_AFTER_MIN: 15,   // a buoy silent this long is shown as offline
  MAP_CENTER: [24.1, 52.6], // Al Dhafra coast
  MAP_ZOOM: 8,
};
// Optional: where the satellite oil-slick layer gets its data. Leave unset to use your
// Supabase "slicks" function (deploy it: npx supabase functions deploy slicks --no-verify-jwt).
// window.CS_CONFIG.SLICKS_URL = "https://YOUR-PROJECT.supabase.co/functions/v1/slicks";
// Optional: your own map tiles, e.g. window.CS_CONFIG.TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

// Optional (v0.7): places the drift estimate warns about. Leave unset to use the built-in
// Al Dhafra list in drift.js (Mirfa and Shuweihat intakes, Jebel Dhanna, Al Mirfa, Marawah,
// Sir Bani Yas, Delma, Al Sila). kind: "intake", "beach" or "reserve".
// window.CS_CONFIG.DRIFT_SITES = [
//   { name: "Mirfa water and power plant intake", name_ar: "مأخذ محطة المرفأ", kind: "intake", lat: 24.121, lon: 53.447 },
// ];
