-- v0.9 checks: the classifier's answer is copied from raw.class into columns, cleaned, and shown per buoy.
\set ON_ERROR_STOP on
insert into buoys (id, name, home_lat, home_lon) values ('cls-test', 'Classifier test', 24.1, 53.4) on conflict do nothing;
insert into readings (buoy_id, oil_index, raw) values
  ('cls-test', 9.1, '{"uv":[1,2],"class":{"label":"engine oil","kind":"oil","p":0.91,"model":"AS7341-2026-12-19"}}');
do $$ declare r record; begin
  select class_label, class_kind, class_p, class_model into r from readings where buoy_id = 'cls-test' order by id desc limit 1;
  if r.class_label is distinct from 'engine oil' or r.class_kind is distinct from 'oil' or abs(r.class_p - 0.91) > 1e-6 then
    raise exception 'class not copied: %', r; end if;
  raise notice 'ok: class copied from raw (% % %)', r.class_label, r.class_kind, r.class_p;
end $$;
-- hostile input: odd characters stripped, unknown kind dropped, probability clamped
insert into readings (buoy_id, raw) values
  ('cls-test', '{"class":{"label":"<script>x</script>","kind":"rocket","p":7,"model":"m;drop table"}}');
do $$ declare r record; begin
  select class_label, class_kind, class_p, class_model into r from readings where buoy_id = 'cls-test' order by id desc limit 1;
  if r.class_label ~ '[<>/]' or r.class_kind is not null or r.class_p <> 1 or r.class_model ~ ';' then
    raise exception 'hostile class not cleaned: %', r; end if;
  raise notice 'ok: hostile class cleaned (label=%, kind=%, p=%)', r.class_label, r.class_kind, r.class_p;
end $$;
-- no class at all: columns stay empty
insert into readings (buoy_id, raw) values ('cls-test', '{"uv":[1]}');
do $$ begin
  if (select class_label from readings where buoy_id = 'cls-test' order by id desc limit 1) is not null then raise exception 'class appeared from nowhere'; end if;
  if not exists (select 1 from information_schema.columns where table_name = 'buoy_status' and column_name = 'class_label') then
    raise exception 'buoy_status has no class_label'; end if;
  raise notice 'ok: no class -> empty; buoy_status shows class columns';
end $$;
-- the public (anon) can read it through the view
set role anon;
select count(*) as visible from buoy_status where id = 'cls-test';
reset role;
