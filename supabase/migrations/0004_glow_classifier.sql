-- =============================================================
--  Nadheer - migration 4 (software v0.9). Optional, safe to run more than once.
--  Stores what the on-buoy classifier says the glow looks like
--  ("engine oil", "sunscreen", "clean"...) with every reading, and shows the
--  latest one per buoy on the dashboard. Without this migration everything
--  works as before; the dashboard just doesn't show "Looks like ...".
-- =============================================================
alter table public.readings add column if not exists class_label text;
alter table public.readings add column if not exists class_kind  text;
alter table public.readings add column if not exists class_p     real;
alter table public.readings add column if not exists class_model text;

-- The ingest function puts the buoy's answer in raw.class = {label, kind, p, model}.
-- This copies it into the columns, checking every value (the buoy is not trusted blindly).
create or replace function public.readings_class_from_raw()
returns trigger
language plpgsql
set search_path = public
as $$
declare c jsonb := new.raw -> 'class';
begin
  if c is not null and jsonb_typeof(c) = 'object' then
    new.class_label := nullif(left(regexp_replace(coalesce(c ->> 'label', ''), '[^A-Za-z0-9 _-]', '', 'g'), 40), '');
    new.class_kind  := case when c ->> 'kind' in ('clean', 'oil', 'algae', 'mud', 'false_alarm') then c ->> 'kind' end;
    new.class_p     := case when jsonb_typeof(c -> 'p') = 'number' then greatest(0, least(1, (c ->> 'p')::real)) end;
    new.class_model := nullif(left(regexp_replace(coalesce(c ->> 'model', ''), '[^A-Za-z0-9 ._-]', '', 'g'), 40), '');
  end if;
  return new;
end $$;
drop trigger if exists readings_class on public.readings;
create trigger readings_class before insert on public.readings
  for each row execute function public.readings_class_from_raw();

-- buoy_status: same columns as before, the classifier's latest answer added at the end
create or replace view public.buoy_status
with (security_invoker = true) as
select b.id, b.name, b.name_ar, b.site,
       coalesce(b.last_lat, b.home_lat) as lat,
       coalesce(b.last_lon, b.home_lon) as lon,
       b.last_seen,
       r.oil_index, r.algae_index, r.turbidity_index,
       r.water_temp_c, r.battery_v, r.battery_pct, r.baseline_set, r.alerts,
       (select count(*) from public.alerts a where a.buoy_id = b.id and a.resolved_at is null) as open_alerts,
       r.box_rh, r.leak, r.ambient, r.fw,
       r.class_label, r.class_kind, r.class_p, r.class_model
from public.buoys b
left join lateral (
  select * from public.readings r where r.buoy_id = b.id order by received_at desc limit 1
) r on true;
grant select on public.buoy_status to anon, authenticated;
