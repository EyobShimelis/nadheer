#pragma once
// =============================================================
//  Copy this file, name the copy  secrets.h  and fill it in.
//  secrets.h is listed in .gitignore, so it never goes to GitHub.
//  NEVER put real passwords or keys in this example file.
// =============================================================

#define WIFI_SSID     "your-wifi-or-phone-hotspot"
#define WIFI_PASSWORD "your-wifi-password"

// Where readings are sent. We set this up in the backend step.
// While it still says YOUR-PROJECT, the buoy only prints readings
// to the Serial Monitor and does not try to send them.
#define INGEST_URL    "https://YOUR-PROJECT.supabase.co/functions/v1/ingest"

// A long random password for this buoy. The backend checks it.
#define DEVICE_KEY    "change-me-to-a-long-random-string"
