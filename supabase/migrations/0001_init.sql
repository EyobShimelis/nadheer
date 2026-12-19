-- =============================================================
--  Coastal Sentinel — database
--  Run once in Supabase: Dashboard -> SQL Editor -> paste -> Run
-- =============================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- buoys ----------
create table if not exists public.buoys (
  id          text primary key check (id ~ '^[a-z0-9-]{3,40}$'),
  name        text not null,
  name_ar     text,
  site        text,                       -- e.g. 'Mirfa', 'Ruwais', 'Desk test'
  home_lat    double precision,           -- where it is moored (used if GPS has no fix)
  home_lon    double precision,
  last_seen   timestamptz,
  last_lat    double precision,
  last_lon    double precision,
  created_at  timestamptz not null default now()
);

-- Device passwords are kept in their own table that the public can never read.
-- Only the SHA-256 hash is stored, never the password itself.
create table if not exists public.device_keys (
  buoy_id     text primary key references public.buoys(id) on delete cascade,
  key_hash    text not null,
  created_at  timestamptz not null default now()
);

-- ---------- readings ----------
create table if not exists public.readings (
  id               bigint generated always as identity primary key,
  buoy_id          text not null references public.buoys(id) on delete cascade,
  received_at      timestamptz not null default now(),
  seq              integer,
  uptime_s         integer,
  fw               text,
  sensor           text,
  baseline_set     boolean,
  oil_index        real,
  algae_index      real,
  turbidity_index  real,
  gain             real,
  saturated        boolean,
  alerts           text[] not null default '{}',
  lat              double precision,
  lon              double precision,
  gps_sats         smallint,
  water_temp_c     real,
  battery_v        real,
  battery_pct      smallint,
  rssi             smallint,
  raw              jsonb,
  simulated        boolean not null default false
);
create index if not exists readings_buoy_time on public.readings (buoy_id, received_at desc);

-- ---------- alerts ----------
create table if not exists public.alerts (
  id           bigint generated always as identity primary key,
  buoy_id      text not null references public.buoys(id) on delete cascade,
  reading_id   bigint references public.readings(id) on delete set null,
  kind         text not null check (kind in ('oil', 'algae', 'turbidity')),
  value        real,
  lat          double precision,
  lon          double precision,
  started_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  readings_count integer not null default 1,
  resolved_at  timestamptz,
  severity     text check (severity in ('low', 'medium', 'high')),
  summary_en   text,                      -- written by the ingest function (AI or template)
  summary_ar   text,
  summary_source text,                    -- 'ai' or 'template'
  summarized_at  timestamptz
);
create index if not exists alerts_open on public.alerts (buoy_id, kind) where resolved_at is null;
create index if not exists alerts_time on public.alerts (started_at desc);

-- Alert levels. Used for severity and for the threshold lines on the dashboard.
-- Keep in sync with firmware/coastal_sentinel/config.h and tools/simulator.mjs.
create table if not exists public.alert_thresholds (
  kind      text primary key check (kind in ('oil', 'algae', 'turbidity')),
  threshold real not null check (threshold > 0)
);
insert into public.alert_thresholds (kind, threshold) values ('oil', 5), ('algae', 3), ('turbidity', 8)
on conflict (kind) do nothing;

-- ---------- latest reading per buoy (for the dashboard map) ----------
create or replace view public.buoy_status
with (security_invoker = true) as
select b.id, b.name, b.name_ar, b.site,
       coalesce(b.last_lat, b.home_lat) as lat,
       coalesce(b.last_lon, b.home_lon) as lon,
       b.last_seen,
       r.oil_index, r.algae_index, r.turbidity_index,
       r.water_temp_c, r.battery_v, r.battery_pct, r.baseline_set, r.alerts,
       (select count(*) from public.alerts a where a.buoy_id = b.id and a.resolved_at is null) as open_alerts
from public.buoys b
left join lateral (
  select * from public.readings r where r.buoy_id = b.id order by received_at desc limit 1
) r on true;

-- =============================================================
--  Security (Row Level Security)
--  Anyone with the public key may READ buoys, readings and alerts
--  (the dashboard is public). Nobody may WRITE with the public key.
--  Writes only come from the ingest function, which uses the secret
--  service-role key on the server.
-- =============================================================
alter table public.buoys       enable row level security;
alter table public.device_keys enable row level security;   -- no policies = nobody reads it
alter table public.readings    enable row level security;
alter table public.alerts      enable row level security;
alter table public.alert_thresholds enable row level security;

drop policy if exists "public read buoys"    on public.buoys;
drop policy if exists "public read readings" on public.readings;
drop policy if exists "public read alerts"   on public.alerts;
create policy "public read buoys"    on public.buoys    for select to anon, authenticated using (true);
create policy "public read readings" on public.readings for select to anon, authenticated using (true);
create policy "public read alerts"   on public.alerts   for select to anon, authenticated using (true);
drop policy if exists "public read thresholds" on public.alert_thresholds;
create policy "public read thresholds" on public.alert_thresholds for select to anon, authenticated using (true);

revoke all on public.device_keys from anon, authenticated;
revoke insert, update, delete on public.buoys, public.readings, public.alerts, public.alert_thresholds from anon, authenticated;
grant select on public.buoys, public.readings, public.alerts, public.alert_thresholds, public.buoy_status to anon, authenticated;

-- =============================================================
--  Ingest: one function does everything for a new reading, in one
--  transaction. Called only by the ingest Edge Function.
-- =============================================================
-- low: up to 2x the alert level, medium: up to 4x, high: above 4x
create or replace function public.severity_for(p_value real, p_threshold real)
returns text language sql immutable as $$
  select case when p_value is null or p_threshold is null then 'low'
              when p_value < 2 * p_threshold then 'low'
              when p_value < 4 * p_threshold then 'medium'
              else 'high' end
$$;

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
  -- 1. check the device password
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

  -- 2. store the reading
  insert into readings (buoy_id, seq, uptime_s, fw, sensor, baseline_set,
                        oil_index, algae_index, turbidity_index, gain, saturated, alerts,
                        lat, lon, gps_sats, water_temp_c, battery_v, battery_pct, rssi, raw, simulated)
  values (v_buoy,
          (p->>'seq')::int, (p->>'uptime_s')::int, left(p->>'fw', 20), left(p->>'sensor', 20),
          (p->>'baseline_set')::boolean,
          (p->>'oil_index')::real, (p->>'algae_index')::real, (p->>'turbidity_index')::real,
          (p->>'gain')::real, (p->>'saturated')::boolean, v_alerts,
          v_lat, v_lon, (p->>'gps_sats')::smallint,
          (p->>'water_temp_c')::real, (p->>'battery_v')::real, (p->>'battery_pct')::smallint,
          (p->>'rssi')::smallint, p->'raw', p_simulated)
  returning id into v_id;

  -- 3. update the buoy's last-seen time and position
  update buoys set last_seen = now(),
                   last_lat = coalesce(v_lat, last_lat),
                   last_lon = coalesce(v_lon, last_lon)
  where id = v_buoy;

  -- 4. alerts: open a new one, or extend the one already open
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

-- =============================================================
--  Register a buoy (run in the SQL Editor only)
--  select public.register_buoy('sentinel-01', 'Sentinel 01', 'your-long-device-key', 'Mirfa', 24.12, 53.44, 'حارس 01');
-- =============================================================
drop function if exists public.register_buoy(text, text, text, text, double precision, double precision);
create or replace function public.register_buoy(
  p_id text, p_name text, p_device_key text,
  p_site text default null, p_lat double precision default null, p_lon double precision default null,
  p_name_ar text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if length(p_device_key) < 16 then
    raise exception 'device key must be at least 16 characters';
  end if;
  insert into buoys (id, name, name_ar, site, home_lat, home_lon)
  values (p_id, p_name, p_name_ar, p_site, p_lat, p_lon)
  on conflict (id) do update set name = excluded.name, name_ar = excluded.name_ar, site = excluded.site,
                                 home_lat = excluded.home_lat, home_lon = excluded.home_lon;
  insert into device_keys (buoy_id, key_hash)
  values (p_id, encode(extensions.digest(p_device_key, 'sha256'), 'hex'))
  on conflict (buoy_id) do update set key_hash = excluded.key_hash;
  return 'registered ' || p_id;
end $$;

revoke all on function public.register_buoy(text, text, text, text, double precision, double precision, text) from public, anon, authenticated;

-- =============================================================
--  Alert summaries (used by the ingest function, service role only)
-- =============================================================
create or replace function public.alert_context(p_alert_id bigint)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'alert', to_jsonb(a) - 'summary_en' - 'summary_ar',
    'threshold', t.threshold,
    'buoy', jsonb_build_object('id', b.id, 'name', b.name, 'name_ar', b.name_ar, 'site', b.site),
    'recent', coalesce((
       select jsonb_agg(x order by x.received_at) from (
         select r.received_at, r.oil_index, r.algae_index, r.turbidity_index, r.water_temp_c
         from readings r where r.buoy_id = a.buoy_id order by r.received_at desc limit 12) x), '[]'::jsonb),
    'others', coalesce((
       select jsonb_agg(jsonb_build_object('name', ob.name, 'name_ar', ob.name_ar, 'site', ob.site, 'started_at', oa.started_at))
       from alerts oa join buoys ob on ob.id = oa.buoy_id
       where oa.kind = a.kind and oa.resolved_at is null and oa.id <> a.id), '[]'::jsonb)
  )
  from alerts a
  join buoys b on b.id = a.buoy_id
  left join alert_thresholds t on t.kind = a.kind
  where a.id = p_alert_id
$$;

create or replace function public.save_alert_summary(p_alert_id bigint, p_en text, p_ar text, p_source text)
returns void
language sql
security definer
set search_path = public
as $$
  update alerts set summary_en = left(p_en, 1000), summary_ar = left(p_ar, 1000),
                    summary_source = p_source, summarized_at = now()
  where id = p_alert_id
$$;

revoke all on function public.alert_context(bigint) from public, anon, authenticated;
revoke all on function public.save_alert_summary(bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.alert_context(bigint) to service_role;
grant execute on function public.save_alert_summary(bigint, text, text, text) to service_role;

-- ---------- live updates for the dashboard ----------
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.readings; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.alerts;   exception when duplicate_object then null; end;
  end if;
end $$;
