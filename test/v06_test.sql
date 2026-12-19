-- Checks for migration 0003 (satellite cues + sheen reports). Run after 0001-0003 on the test database:
--   psql -U postgres -d sentinel_test -f test/v06_test.sql
-- Every check raises an error if it fails; "ok:" notices mean it passed.
\set ON_ERROR_STOP 1
insert into buoys (id, name, home_lat, home_lon) values ('cue-test', 'Cue test', 24.142, 53.445) on conflict do nothing;

-- 1. no cue yet -> null
do $$ begin
  if public.buoy_cue('cue-test') is not null then raise exception 'expected no cue'; end if;
  raise notice 'ok: no cue by default';
end $$;

-- 2. set a cue, read it back in the firmware's shape
select public.set_cue('cue-test', 60, 360, 'satellite slick 12 km away', '101', 12.0);
do $$ declare c jsonb := public.buoy_cue('cue-test'); begin
  if (c->>'interval_s')::int <> 60 or (c->>'minutes')::int not between 359 and 360 then raise exception 'bad cue %', c; end if;
  raise notice 'ok: cue reads back %', c;
end $$;

-- 3. a later, shorter cue never shortens the running one; a faster interval wins
select public.set_cue('cue-test', 120, 30, 'second detection', '102', 20.0);
do $$ declare c jsonb := public.buoy_cue('cue-test'); begin
  if (c->>'minutes')::int < 359 then raise exception 'cue was shortened %', c; end if;
  if (c->>'interval_s')::int <> 60 then raise exception 'interval got slower %', c; end if;
  raise notice 'ok: cue not shortened, interval kept at 60 s';
end $$;

-- 4. expired cue -> null
update buoy_cues set expires_at = now() - interval '1 minute' where buoy_id = 'cue-test';
do $$ begin
  if public.buoy_cue('cue-test') is not null then raise exception 'expired cue still active'; end if;
  raise notice 'ok: expired cue ignored';
end $$;

-- 5. anon: can read cues, cannot set them or read the buoy-only function
set role anon;
do $$ begin
  perform count(*) from public.buoy_cues;
  begin perform public.set_cue('cue-test', 30, 720, 'hack'); raise exception 'anon could set a cue';
  exception when insufficient_privilege then raise notice 'ok: anon cannot set cues'; end;
  begin perform public.buoy_cue('cue-test'); raise exception 'anon could call buoy_cue';
  exception when insufficient_privilege then raise notice 'ok: anon cannot call buoy_cue'; end;
  begin insert into public.buoy_cues (buoy_id, interval_s, expires_at, reason) values ('cue-test', 30, now(), 'x');
        raise exception 'anon could insert a cue';
  exception when insufficient_privilege then raise notice 'ok: anon cannot insert cues'; end;
end $$;

-- 6. reports: anon submits through the function only; personal data is stripped
do $$ declare i bigint; n text; begin
  i := public.submit_report('sheen', 24.15012, 53.44987, 'rainbow film near the jetty, call me 050 123 4567 or a.b@mail.com', 'en');
  select note into n from public.sheen_reports where id = i;
  if n ~ '[0-9]{3}' or n ~ '@' then raise exception 'personal data kept: %', n; end if;
  raise notice 'ok: report stored, note cleaned: %', n;
  begin perform public.submit_report('sheen', 24.15012, 53.44987, null, 'en'); raise exception 'duplicate accepted';
  exception when raise_exception then raise notice 'ok: duplicate rejected'; end;
  begin perform public.submit_report('sheen', 40.0, 10.0, null, 'en'); raise exception 'outside UAE accepted';
  exception when check_violation then raise notice 'ok: position outside UAE waters rejected'; end;
  begin perform public.submit_report('party', 24.2, 53.5, null, 'en'); raise exception 'bad kind accepted';
  exception when check_violation then raise notice 'ok: unknown kind rejected'; end;
  begin insert into public.sheen_reports (kind, lat, lon) values ('sheen', 24.2, 53.5); raise exception 'direct insert worked';
  exception when insufficient_privilege then raise notice 'ok: anon cannot insert directly'; end;
end $$;
reset role;

-- 7. position is rounded (about 100 m) so a report never pins someone's exact spot
do $$ declare r record; begin
  select lat, lon into r from public.sheen_reports order by id desc limit 1;
  if r.lat <> 24.15 or r.lon <> 53.45 then raise exception 'not rounded: % %', r.lat, r.lon; end if;
  raise notice 'ok: position rounded to % %', r.lat, r.lon;
end $$;

-- 8. hidden reports are not visible to the public
update public.sheen_reports set hidden = true;
set role anon;
do $$ begin
  if (select count(*) from public.sheen_reports) <> 0 then raise exception 'hidden report visible'; end if;
  raise notice 'ok: hidden reports are not shown';
end $$;
reset role;

-- 9. rate limit: at most 30 reports in 10 minutes for everyone together
do $$ declare k int; begin
  for k in 1..40 loop
    begin perform public.submit_report('other', 24.0 + k * 0.01, 53.0, null, 'en');
    exception when raise_exception then
      if k <= 29 then raise exception 'rate limit too early at %', k; end if;
      raise notice 'ok: rate limit kicked in at report %', k; exit;
    end;
  end loop;
end $$;
delete from public.sheen_reports; delete from public.buoy_cues; delete from public.buoys where id = 'cue-test';
