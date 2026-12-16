-- ============================================================================
-- scripts/compare-ai-match-v7-v8.sql
--
-- Real-data v7 vs v8 comparison on the local `liorvix-dev` copy of jobs_v3.
-- Read-only: creates only temp tables. Run it against the dev instance:
--
--   psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--        -f scripts/compare-ai-match-v7-v8.sql
--
-- Gold provenance: scripts/fixtures/ai-match-eval/gold-set.json
--   version=2, annotation=rule-seeded-v2,
--   sha256=648cb781fd875cd3fff5cfa10f34fbb048a7ac995fdcb7ea31a79d4c79a608d9
--   (R-1a was still editing this fixture while R-1b-local ran; an earlier snapshot
--    8bd46ed8… differed only by p1 swapping 689915 -> 713416, with the same hit
--    counts. Numbers are bound to the sha above.)
--   Only the `gold` arrays are used (disputed / uncertain stay out of Recall).
--   p5 covers MKT/us, p1 covers SDE/us.
--
-- Metrics per (function, param group):
--   rows_returned      rows the function actually returned
--   rows_in_direction  how many of them are the requested direction (the
--                      "MKT can only see 21" number from R-0.5)
--   gold_hits/gold     gold ids present in the returned set
--   median_ms          median of 3 runs after one warm-up run
--
-- p_terms is the empty array on purpose: it does not change pool membership in
-- either function (v7: ORDER BY direction_rank, score; v8: score only orders the
-- already-chosen pool), so both functions see the same recency pool and the
-- comparison isolates the three 0189 changes.
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '300s';

drop table if exists pg_temp.ai_match_gold;
create temp table ai_match_gold (profile text, job_id integer primary key);

insert into ai_match_gold (profile, job_id) values
  ('p1-us-swe-newgrad', 714608), ('p1-us-swe-newgrad', 714002), ('p1-us-swe-newgrad', 713416),
  ('p1-us-swe-newgrad', 712755),
  ('p1-us-swe-newgrad', 712056), ('p1-us-swe-newgrad', 711990), ('p1-us-swe-newgrad', 710386),
  ('p1-us-swe-newgrad', 708862), ('p1-us-swe-newgrad', 708861), ('p1-us-swe-newgrad', 705236),
  ('p1-us-swe-newgrad', 704725), ('p1-us-swe-newgrad', 704724), ('p1-us-swe-newgrad', 704310),
  ('p1-us-swe-newgrad', 703920), ('p1-us-swe-newgrad', 703743), ('p1-us-swe-newgrad', 703477),
  ('p1-us-swe-newgrad', 702166), ('p1-us-swe-newgrad', 702071), ('p1-us-swe-newgrad', 700804),
  ('p1-us-swe-newgrad', 694632), ('p1-us-swe-newgrad', 694560), ('p1-us-swe-newgrad', 694190),
  ('p1-us-swe-newgrad', 694189), ('p1-us-swe-newgrad', 692621), ('p1-us-swe-newgrad', 692576),
  ('p1-us-swe-newgrad', 692555), ('p1-us-swe-newgrad', 691403), ('p1-us-swe-newgrad', 691338),
  ('p1-us-swe-newgrad', 690851), ('p1-us-swe-newgrad', 690850),
  ('p5-us-marketing-1to3y', 713986), ('p5-us-marketing-1to3y', 713486), ('p5-us-marketing-1to3y', 712793),
  ('p5-us-marketing-1to3y', 711514), ('p5-us-marketing-1to3y', 711332), ('p5-us-marketing-1to3y', 711167),
  ('p5-us-marketing-1to3y', 709359), ('p5-us-marketing-1to3y', 709096), ('p5-us-marketing-1to3y', 709014),
  ('p5-us-marketing-1to3y', 708189), ('p5-us-marketing-1to3y', 705284), ('p5-us-marketing-1to3y', 704475),
  ('p5-us-marketing-1to3y', 704218),
  ('p5-us-marketing-1to3y', 703233), ('p5-us-marketing-1to3y', 702950), ('p5-us-marketing-1to3y', 702718),
  ('p5-us-marketing-1to3y', 702678), ('p5-us-marketing-1to3y', 702152), ('p5-us-marketing-1to3y', 702151),
  ('p5-us-marketing-1to3y', 701900), ('p5-us-marketing-1to3y', 701354), ('p5-us-marketing-1to3y', 700797),
  ('p5-us-marketing-1to3y', 699983), ('p5-us-marketing-1to3y', 699626), ('p5-us-marketing-1to3y', 699607),
  ('p5-us-marketing-1to3y', 699587), ('p5-us-marketing-1to3y', 696507), ('p5-us-marketing-1to3y', 695292),
  ('p5-us-marketing-1to3y', 694842), ('p5-us-marketing-1to3y', 693650);

drop table if exists pg_temp.ai_match_cmp;
create temp table ai_match_cmp (
  param_group        text,
  fn                 text,
  p_limit            integer,
  direction          text,
  scope              text,
  rows_returned      integer,
  rows_in_direction  integer,
  distinct_directions integer,
  gold_total         integer,
  gold_hits          integer,
  oldest_created_at  timestamptz,
  newest_created_at  timestamptz,
  median_ms          numeric
);

do $compare$
declare
  g          record;
  fn         text;
  run_i      integer;
  t0         timestamptz;
  t1         timestamptz;
  n          integer;
  nd         integer;
  dd         integer;
  gh         integer;
  gt         integer;
  mn         timestamptz;
  mx         timestamptz;
  samples    numeric[];
  med        numeric;
  gold_ids   integer[];
begin
  for g in
    select * from (values
      ('① MKT/us limit=240',  'MKT', 'us',  240, 'p5-us-marketing-1to3y'),
      ('② SDE/us limit=240',  'SDE', 'us',  240, 'p1-us-swe-newgrad'),
      ('③ MKT/us limit=1200', 'MKT', 'us', 1200, 'p5-us-marketing-1to3y'),
      ('④ SDE/us limit=1200', 'SDE', 'us', 1200, 'p1-us-swe-newgrad')
    ) v(label, dir, scope, lim, prof)
  loop
    select coalesce(array_agg(job_id), '{}'::integer[]) into gold_ids
      from ai_match_gold where profile = g.prof;
    select count(*) into gt from ai_match_gold where profile = g.prof;

    foreach fn in array array['search_ai_match_candidates_v7', 'search_ai_match_candidates_v8']
    loop
      -- warm-up: populate plan cache / shared buffers, do not measure
      execute format(
        'select count(*), count(*) filter (where direction = %L), count(distinct direction),
                count(*) filter (where id = any(%L::integer[])), min(created_at), max(created_at)
           from public.%I(%L::text[], %L::text[], %L::text[], %s)',
        g.dir, gold_ids, fn, array[]::text[], array[g.dir], array[g.scope], g.lim)
      into n, nd, dd, gh, mn, mx;

      samples := array[]::numeric[];
      for run_i in 1..3 loop
        t0 := clock_timestamp();
        execute format(
          'select count(*), count(*) filter (where direction = %L), count(distinct direction),
                  count(*) filter (where id = any(%L::integer[])), min(created_at), max(created_at)
             from public.%I(%L::text[], %L::text[], %L::text[], %s)',
          g.dir, gold_ids, fn, array[]::text[], array[g.dir], array[g.scope], g.lim)
        into n, nd, dd, gh, mn, mx;
        t1 := clock_timestamp();
        samples := samples || (extract(epoch from (t1 - t0)) * 1000)::numeric;
      end loop;
      select percentile_cont(0.5) within group (order by x) into med from unnest(samples) x;

      insert into ai_match_cmp values
        (g.label, fn, g.lim, g.dir, g.scope, n, nd, dd, gt, gh, mn, mx, round(med, 2));
    end loop;
  end loop;
end
$compare$;

\pset pager off
\echo '== real-data v7 vs v8 (gold: rule-seeded-v2) =='
select param_group, fn, p_limit, rows_returned, rows_in_direction, distinct_directions,
       gold_hits || '/' || gold_total as gold_hit,
       median_ms,
       oldest_created_at::date as oldest_returned, newest_created_at::date as newest_returned
  from ai_match_cmp
 order by param_group, fn;

\echo '== direction mix of the returned set (top 6) =='
-- one quick re-run at limit=240 shows why v7 "sees" few MKT rows: the pool is
-- recency-ordered across all directions.
with v7_mkt as (
  select direction from public.search_ai_match_candidates_v7('{}'::text[], '{MKT}'::text[], '{us}'::text[], 240)
), v8_mkt as (
  select direction from public.search_ai_match_candidates_v8('{}'::text[], '{MKT}'::text[], '{us}'::text[], 240)
)
select 'v7' as fn, direction, count(*) as n from v7_mkt group by direction
union all
select 'v8', direction, count(*) from v8_mkt group by direction
order by fn, n desc;
