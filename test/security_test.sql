\set ON_ERROR_STOP 0
select public.register_buoy('sentinel-01','Sentinel 01','test-device-key-1234567890','Desk test',24.12,53.44);
\echo '--- anon tests (each should FAIL except selects) ---'
set role anon;
select count(*) as anon_can_read_buoys from buoys;
select * from device_keys;
insert into readings (buoy_id) values ('sentinel-01');
select ingest_reading('x','{}'::jsonb);
select register_buoy('evil','Evil','aaaaaaaaaaaaaaaaaaaa');
select id, lat, lon from buoy_status;
reset role;
\echo '--- service role ---'
set role service_role;
\echo 'wrong key (should FAIL unauthorized):'
select ingest_reading('deadbeef','{"device_id":"sentinel-01"}'::jsonb);
\set h `printf %s test-device-key-1234567890 | sha256sum | cut -d' ' -f1`
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":1,"oil_index":1.2,"alerts":[],"lat":24.1,"lon":53.4,"raw":{"uv":[1,2]}}'::jsonb) as clean1;
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":2,"oil_index":9.5,"alerts":["oil","bogus"]}'::jsonb) as oil1;
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":3,"oil_index":12.0,"alerts":["oil"]}'::jsonb) as oil2;
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":4,"oil_index":1.0,"alerts":[]}'::jsonb) as clean2;
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":5,"oil_index":1.0,"alerts":[]}'::jsonb) as clean3;
select ingest_reading(:'h','{"device_id":"sentinel-01","seq":6,"oil_index":1.0,"alerts":[]}'::jsonb) as clean4;
reset role;
select id, kind, value, readings_count, lat, lon, resolved_at is not null as resolved from alerts;
select id, seq, oil_index, alerts from readings order by id;
select id, last_seen is not null as seen, lat, lon, open_alerts from buoy_status;
\echo '--- part 4 checks ---'
select kind, value, severity from alerts order by id;
set role anon;
select * from alert_thresholds order by kind;
select alert_context(1);
select save_alert_summary(1,'x','y','ai');
reset role;
set role service_role;
select jsonb_pretty(alert_context(1)) as ctx;
select save_alert_summary(1,'Possible oil','زيت محتمل','template');
reset role;
select id, summary_en, summary_ar, summary_source, summarized_at is not null as has_time from alerts where id=1;
