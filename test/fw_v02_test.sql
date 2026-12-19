-- Firmware v0.2 reading through ingest_reading: new fields stored, alerts unchanged, view shows them
\set ON_ERROR_STOP 1
select public.register_buoy('sentinel-02', 'Sentinel 02', 'test-device-key-0123456789', 'Mirfa', 24.12, 53.44, 'حارس 02');
set role service_role;
select public.ingest_reading(encode(extensions.digest('test-device-key-0123456789','sha256'),'hex'),
  '{"device_id":"sentinel-02","fw":"0.2.0","seq":7,"uptime_s":300,"sensor":"AS7341","baseline_set":true,
    "oil_index":7.5,"algae_index":0.4,"turbidity_index":1.1,"gain":256,"saturated":false,"ambient":0.031,
    "raw":{"uv":[0.1,2,3,2.5,0.2,0.1,0.1,0.4,1,0.3],"ir":[0,0,0,0,0,0,0,0,0.2,1.1]},
    "alerts":["oil"],"lat":24.11,"lon":53.45,"gps_sats":7,"water_temp_c":23.4,"battery_v":3.95,"battery_pct":75,
    "box_rh":48.5,"box_temp_c":33.1,"leak":false,"note":"jar test: 1 drop engine oil","rssi":-61}'::jsonb) as result;
reset role;
select oil_index, box_rh, box_temp_c, leak, ambient, note from readings where buoy_id = 'sentinel-02';
select id, oil_index, open_alerts, box_rh, leak, fw from buoy_status where id = 'sentinel-02';
select kind, severity, value from alerts where buoy_id = 'sentinel-02';
-- anon may read the view but not call ingest
set role anon;
select count(*) as anon_can_read_status from buoy_status;
do $$ begin
  perform public.ingest_reading('x', '{}'::jsonb);
  raise exception 'SECURITY FAIL: anon could call ingest_reading';
exception when insufficient_privilege then raise notice 'ok: anon cannot call ingest_reading';
end $$;
reset role;
