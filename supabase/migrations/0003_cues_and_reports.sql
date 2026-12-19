-- =============================================================
--  Coastal Sentinel — migration 3 (software v0.6). Optional, and
--  safe to run more than once. Nothing that worked before changes:
--  without this migration the buoy gets "cue": null and the
--  dashboard simply hides the report button and the cue badges.
--
--  1. buoy_cues      satellite tip-and-cue: "measure faster for a while"
--  2. sheen_reports  "I saw a sheen" reports from fishermen and the public
--                    (no names, no phone numbers, no accounts)
-- =============================================================

-- ---------- 1. satellite cues ----------
create table if not exists public.buoy_cues (
  buoy_id     text primary key references public.buoys(id) on delete cascade,
  interval_s  int  not null check (interval_s between 30 and 3600),
  expires_at  timestamptz not null,
  reason      text not null check (length(reason) <= 120),
  slick_id    text,
  distance_km real,
  updated_at  timestamptz not null default now()
);
alter table public.buoy_cues enable row level security;
drop policy if exists "cues are public" on public.buoy_cues;
create policy "cues are public" on public.buoy_cues for select to anon, authenticated using (true);
grant select on public.buoy_cues to anon, authenticated;
revoke insert, update, delete on public.buoy_cues from anon, authenticated;

-- the cue a buoy should follow right now (null if none), in the shape the firmware reads
create or replace function public.buoy_cue(p_buoy text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'interval_s', interval_s,
           'minutes', greatest(1, ceil(extract(epoch from (expires_at - now())) / 60))::int,
           'reason', left(reason, 60))
  from buoy_cues
  where buoy_id = p_buoy and expires_at > now()
$$;
revoke all on function public.buoy_cue(text) from public, anon, authenticated;
grant execute on function public.buoy_cue(text) to service_role;

-- set or extend a cue (never shortens one that is already running)
create or replace function public.set_cue(p_buoy text, p_interval_s int, p_minutes int, p_reason text,
                                          p_slick_id text default null, p_distance_km real default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_minutes < 1 or p_minutes > 720 then raise exception 'minutes must be 1-720'; end if;
  insert into buoy_cues (buoy_id, interval_s, expires_at, reason, slick_id, distance_km, updated_at)
  values (p_buoy, greatest(30, least(3600, p_interval_s)), now() + make_interval(mins => p_minutes),
          left(p_reason, 120), p_slick_id, p_distance_km, now())
  on conflict (buoy_id) do update
    set interval_s  = least(buoy_cues.interval_s, excluded.interval_s),
        expires_at  = greatest(buoy_cues.expires_at, excluded.expires_at),
        reason      = excluded.reason,
        slick_id    = excluded.slick_id,
        distance_km = excluded.distance_km,
        updated_at  = now();
end $$;
revoke all on function public.set_cue(text, int, int, text, text, real) from public, anon, authenticated;
grant execute on function public.set_cue(text, int, int, text, text, real) to service_role;

-- ---------- 2. sheen reports ----------
create table if not exists public.sheen_reports (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  kind        text not null check (kind in ('sheen', 'dead_fish', 'discoloured', 'smell', 'other')),
  lat         double precision not null check (lat between 22 and 27),     -- UAE waters only
  lon         double precision not null check (lon between 51 and 57),
  note        text check (note is null or length(note) <= 280),
  lang        text not null default 'en' check (lang in ('en', 'ar')),
  hidden      boolean not null default false                               -- set true to hide spam
);
create index if not exists sheen_reports_time on public.sheen_reports (created_at desc);
alter table public.sheen_reports enable row level security;
drop policy if exists "visible reports are public" on public.sheen_reports;
create policy "visible reports are public" on public.sheen_reports for select to anon, authenticated using (not hidden);
grant select on public.sheen_reports to anon, authenticated;
revoke insert, update, delete on public.sheen_reports from anon, authenticated;

-- The only way in. Strips anything that looks like a phone number or e-mail from the note
-- (hackathon rule: no personal data), caps the rate for everyone, and drops exact repeats.
create or replace function public.submit_report(p_kind text, p_lat double precision, p_lon double precision,
                                                p_note text default null, p_lang text default 'en')
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_note text;
  v_id   bigint;
begin
  if (select count(*) from sheen_reports where created_at > now() - interval '10 minutes') >= 30 then
    raise exception 'too many reports right now, please try again in a few minutes' using errcode = 'P0001';
  end if;
  if exists (select 1 from sheen_reports
             where created_at > now() - interval '2 minutes'
               and kind = p_kind and abs(lat - p_lat) < 0.002 and abs(lon - p_lon) < 0.002) then
    raise exception 'this report was already received' using errcode = 'P0001';
  end if;
  v_note := nullif(btrim(left(coalesce(p_note, ''), 280)), '');
  if v_note is not null then
    v_note := regexp_replace(v_note, '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[removed]', 'g');
    v_note := regexp_replace(v_note, '\+?[0-9][0-9 ()-]{6,}[0-9]', '[removed]', 'g');
  end if;
  insert into sheen_reports (kind, lat, lon, note, lang)
  values (p_kind, round(p_lat::numeric, 3)::double precision, round(p_lon::numeric, 3)::double precision,
          v_note, case when p_lang = 'ar' then 'ar' else 'en' end)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.submit_report(text, double precision, double precision, text, text) from public;
grant execute on function public.submit_report(text, double precision, double precision, text, text) to anon, authenticated;

-- live updates for the dashboard map
do $$ begin
  begin alter publication supabase_realtime add table public.sheen_reports; exception when others then null; end;
  begin alter publication supabase_realtime add table public.buoy_cues; exception when others then null; end;
end $$;
