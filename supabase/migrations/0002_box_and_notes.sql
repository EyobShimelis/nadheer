-- =============================================================
--  Coastal Sentinel — migration 2 (firmware v0.2)
--  New reading fields: box humidity/temperature (leak warning),
--  ambient light fraction (sun / light-leak check) and a short note
--  (labels the jar-test samples, e.g. "spirulina 2 pinches").
--  Safe to run more than once.
-- =============================================================
alter table public.readings add column if not exists box_rh     real;
alter table public.readings add column if not exists box_temp_c real;
alter table public.readings add column if not exists leak       boolean;
alter table public.readings add column if not exists ambient    real;
alter table public.readings add column if not exists note       text;

-- buoy_status: same columns as before, new ones added at the end (allowed by create or replace)
create or replace view public.buoy_status
with (security_invoker = true) as
select b.id, b.name, b.name_ar, b.site,
       coalesce(b.last_lat, b.home_lat) as lat,
       coalesce(b.last_lon, b.home_lon) as lon,
       b.last_seen,
       r.oil_index, r.algae_index, r.turbidity_index,
       r.water_temp_c, r.battery_v, r.battery_pct, r.baseline_set, r.alerts,
       (select count(*) from public.alerts a where a.buoy_id = b.id and a.resolved_at is null) as open_alerts,
       r.box_rh, r.leak, r.ambient, r.fw
from public.buoys b
left join lateral (
  select * from public.readings r where r.buoy_id = b.id order by received_at desc limit 1
) r on true;
grant select on public.buoy_status to anon, authenticated;

create or replace function public.ingest_reading(p_key_hash text, p jsonb, p_simulated boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_buoy   text := p->>'device_id';
  v_id     bigint;
  v_lat    double precision;
  v_lon    double precision;
  v_kind   text;
  v_value  real;
  v_alerts text[];
  v_opened int := 0;
  v_resolved int := 0;
  v_opened_ids bigint[] := '{}';
  v_new_id bigint;
  v_thr    real;
begin
  if not exists (select 1 from device_keys where buoy_id = v_buoy and key_hash = p_key_hash) then
    raise exception 'unauthorized' using errcode = '28000';
  end if;

  select coalesce(array_agg(x), '{}') into v_alerts
  from jsonb_array_elements_text(coalesce(p->'alerts', '[]'::jsonb)) x
  where x in ('oil', 'algae', 'turbidity');

  v_lat := (p->>'lat')::double precision;
  v_lon := (p->>'lon')::double precision;
  if v_lat is not null and (v_lat < -90 or v_lat > 90 or v_lon < -180 or v_lon > 180) then
    v_lat := null; v_lon := null;
  end if;

  insert into readings (buoy_id, seq, uptime_s, fw, sensor, baseline_set,
                        oil_index, algae_index, turbidity_index, gain, saturated, alerts,
                        lat, lon, gps_sats, water_temp_c, battery_v, battery_pct, rssi, raw, simulated,
                        box_rh, box_temp_c, leak, ambient, note)
  values (v_buoy,
          (p->>'seq')::int, (p->>'uptime_s')::int, left(p->>'fw', 20), left(p->>'sensor', 20),
          (p->>'baseline_set')::boolean,
          (p->>'oil_index')::real, (p->>'algae_index')::real, (p->>'turbidity_index')::real,
          (p->>'gain')::real, (p->>'saturated')::boolean, v_alerts,
          v_lat, v_lon, (p->>'gps_sats')::smallint,
          (p->>'water_temp_c')::real, (p->>'battery_v')::real, (p->>'battery_pct')::smallint,
          (p->>'rssi')::smallint, p->'raw', p_simulated,
          (p->>'box_rh')::real, (p->>'box_temp_c')::real, (p->>'leak')::boolean,
          (p->>'ambient')::real, left(p->>'note', 80))
  returning id into v_id;

  update buoys set last_seen = now(),
                   last_lat = coalesce(v_lat, last_lat),
                   last_lon = coalesce(v_lon, last_lon)
  where id = v_buoy;

  foreach v_kind in array v_alerts loop
    v_value := case v_kind when 'oil' then (p->>'oil_index')::real
                           when 'algae' then (p->>'algae_index')::real
                           else (p->>'turbidity_index')::real end;
    select threshold into v_thr from alert_thresholds where kind = v_kind;
    update alerts set last_seen_at = now(), readings_count = readings_count + 1,
                      value = greatest(coalesce(value, v_value), v_value),
                      severity = severity_for(greatest(coalesce(value, v_value), v_value), v_thr)
    where buoy_id = v_buoy and kind = v_kind and resolved_at is null;
    if not found then
      insert into alerts (buoy_id, reading_id, kind, value, lat, lon, severity)
      select v_buoy, v_id, v_kind, v_value, coalesce(v_lat, b.last_lat, b.home_lat), coalesce(v_lon, b.last_lon, b.home_lon),
             severity_for(v_value, v_thr)
      from buoys b where b.id = v_buoy
      returning id into v_new_id;
      v_opened := v_opened + 1;
      v_opened_ids := v_opened_ids || v_new_id;
    end if;
  end loop;
  -- 5. close alerts that have cleared for 3 readings in a row
  with closing as (
    select a.id from alerts a
    where a.buoy_id = v_buoy and a.resolved_at is null and not (a.kind = any(v_alerts))
      and (select count(*) from (
             select r.alerts from readings r where r.buoy_id = v_buoy
             order by r.received_at desc, r.id desc limit 3) last3
           where not (a.kind = any(last3.alerts))) = 3
  )
  update alerts set resolved_at = now() where id in (select id from closing);
  get diagnostics v_resolved = row_count;

  return jsonb_build_object('reading_id', v_id, 'alerts_opened', v_opened, 'alerts_resolved', v_resolved,
                            'opened_alert_ids', to_jsonb(v_opened_ids));
end $$;

revoke all on function public.ingest_reading(text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.ingest_reading(text, jsonb, boolean) to service_role;
