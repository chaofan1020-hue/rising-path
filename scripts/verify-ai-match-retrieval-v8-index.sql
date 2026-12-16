-- ============================================================================
-- scripts/verify-ai-match-retrieval-v8-index.sql
--
-- Read-only verification for 0189 (search_ai_match_candidates_v8 + its indexes).
-- Safe on production: every statement is SELECT / EXPLAIN; the only EXPLAIN
-- ANALYZE block runs inside a transaction that is rolled back. No DDL, no DML.
--
--   psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/verify-ai-match-retrieval-v8-index.sql
--
-- On the VPS:
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/verify-ai-match-retrieval-v8-index.sql
--
-- Sections:
--   1. objects exist and the indexes are valid (catches an interrupted CONCURRENTLY build)
--   2. scope function is IMMUTABLE and every expression index that depends on it is listed
--   3. plan-shape assertion: the per-direction window must be an index-ordered scan (PASS/FAIL)
--   4. EXPLAIN (ANALYZE, BUFFERS) of the window query (the evidence humans read)
--   5. v7 vs v8 pool composition + wall time (the R-0.5 §8 P0-3 acceptance number)
--   6. function-shape assertion: the v8 body must not carry the OR scope guard (0192)
--   7. plan assertion on the REAL v8 shape (scope value is an outer parameter, exactly
--      as in the function) — scope must land in Index Cond, and the branch must not Sort
--   8. EXPLAIN (ANALYZE, BUFFERS) evidence for the same two real shapes
--
-- Why 6–8 exist (do not delete them as "duplicates" of 3): §3 asserts a query that
-- has the scope predicate inlined as a constant and NO OR guard. 0189 shipped PASS
-- on §3 while the function body itself carried
--     (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)
-- so every real call put the scope predicate in Filter and sorted the whole
-- direction: 62.7 ms (B1) and 308.8 ms with a Seq Scan (A1) locally, versus 0.16 /
-- 0.15 ms with strict equality. §3 cannot catch that, because the regression lives
-- in the function source, not in the plan of an idealised query. §6 reads the
-- source, §7 plans the exact shape with the scope value coming from an outer
-- relation (a parameter — constant folding cannot rescue a bad predicate there).
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '60s';

\echo '========================================================================'
\echo '1. objects'
\echo '========================================================================'

select 'function' as check,
       to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is not null as ok;

select p.oid::regprocedure::text as function,
       p.provolatile as volatility,          -- i = immutable
       p.prosecdef as security_definer,
       pg_get_userbyid(p.proowner) as owner
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('ai_match_region_scope', 'search_ai_match_candidates_v7', 'search_ai_match_candidates_v8')
order by 1;

select c.relname as index_name,
       i.indisvalid as is_valid,
       i.indisready as is_ready,
       pg_size_pretty(pg_relation_size(c.oid)) as size
from pg_index i
join pg_class c on c.oid = i.indexrelid
where c.relname in ('jobs_v3_active_market_direction_idx', 'jobs_v3_active_direction_created_idx')
order by 1;

-- An interrupted CREATE INDEX CONCURRENTLY leaves an INVALID index behind and
-- `if not exists` then silently keeps it. This is the check for that state:
select 'invalid_index_gate' as check,
       count(*) = 0 as ok
from pg_index i
join pg_class c on c.oid = i.indexrelid
where c.relname in ('jobs_v3_active_market_direction_idx', 'jobs_v3_active_direction_created_idx')
  and not i.indisvalid;

\echo '========================================================================'
\echo '2. expression-index dependencies on ai_match_region_scope'
\echo '========================================================================'

-- If 0160 is applied (or the classifier is ever edited again) every index listed
-- here holds a snapshot of the OLD function output until it is REINDEXed.
select (select p.provolatile from pg_proc p
         where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) = 'i' as scope_is_immutable,
       (position('ak|ct|dc' in
         lower(pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure))) > 0) as scope_has_state_codes_0160;

-- No ::regclass casts on the table names: public.jobs may already be gone on a
-- fully cut-over database, and a bare cast would abort the whole script.
select i.indexrelid::regclass as dependent_index,
       pg_get_indexdef(i.indexrelid) as definition
from pg_index i
join pg_class t on t.oid = i.indrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
order by i.indexrelid::regclass::text;

\echo '========================================================================'
\echo '3. plan-shape assertion (per-direction window)'
\echo '========================================================================'
\echo 'The v8 LATERAL branch compares direction against ONE value taken from the array,'
\echo 'so this is the exact shape the planner sees per branch. With'
\echo 'direction = any(array[...]) PostgreSQL 17 adds a Sort and reads every'
\echo 'matching row - that is the regression this assertion catches.'

do $$
declare
  plan_text text;
  plan_json json;
  approx_rows real;
begin
  select c.reltuples into approx_rows from pg_class c where c.oid = 'public.jobs_v3'::regclass;

  execute $q$
    explain (format json)
    select v.id
    from public.jobs_v3 v
    where v.is_active = true
      and v.is_closed is not true
      and v.display_status in ('listed', 'enriched')
      and public.ai_match_region_scope(v.region::text) = 'us'
      and v.direction = 'SDE'::text
    order by v.created_at desc, v.id desc
    limit 480
  $q$ into plan_json;
  plan_text := plan_json::text;

  if coalesce(approx_rows, 0) < 5000 then
    raise notice 'SKIP: jobs_v3 has only % estimated rows; the planner cannot be expected to pick the index yet. Shape check is meaningful only on a populated copy.', round(coalesce(approx_rows, 0));
    return;
  end if;

  if plan_text like '%"Node Type": "Seq Scan"%' then
    raise exception 'FAIL: the per-direction window still Seq Scans jobs_v3. Check that 0189 section 2 ran and ANALYZE completed. Plan: %', plan_text;
  end if;

  if plan_text not like '%jobs_v3_active_market_direction_idx%' then
    raise exception 'FAIL: expected jobs_v3_active_market_direction_idx, plan chose something else. Plan: %', plan_text;
  end if;

  if plan_text like '%"Node Type": "Sort"%' then
    raise exception 'FAIL: the index is used but the plan still sorts — the ORDER BY (created_at desc, id desc) does not match the index order. Plan: %', plan_text;
  end if;

  raise notice 'PASS: per-direction window is index-ordered via jobs_v3_active_market_direction_idx, no Seq Scan, no Sort.';
end;
$$;

\echo '========================================================================'
\echo '4. EXPLAIN (ANALYZE, BUFFERS) — window query'
\echo '========================================================================'

explain (analyze, buffers, costs off)
select v.id
from public.jobs_v3 v
where v.is_active = true
  and v.is_closed is not true
  and v.display_status in ('listed', 'enriched')
  and public.ai_match_region_scope(v.region::text) = 'us'
  and v.direction = 'SDE'::text
order by v.created_at desc, v.id desc
limit 480;

\echo '--- same window without a scope (uses jobs_v3_active_direction_created_idx)'
explain (analyze, buffers, costs off)
select v.id
from public.jobs_v3 v
where v.is_active = true
  and v.is_closed is not true
  and v.display_status in ('listed', 'enriched')
  and v.direction = 'MKT'::text
order by v.created_at desc, v.id desc
limit 480;

\echo '--- the full v8 window machinery for one (scope, direction), replicated:'
\echo '    pool (index-ordered) -> recency quota -> fill -> final projection'
explain (analyze, buffers, costs off)
with scope_source as (
  select s.scope as scope from unnest(array['us']::text[]) as s(scope)
),
direction_source as (
  select distinct d.dir as dir from unnest(array['SDE']::text[]) as d(dir)
),
pool as materialized (
  select j.id, ss.scope, ds.dir as direction, j.created_at
  from scope_source ss
  cross join direction_source ds
  cross join lateral (
    select v.id, v.created_at
    from public.jobs_v3 v
    where v.is_active = true
      and v.is_closed is not true
      and v.display_status in ('listed', 'enriched')
      and v.direction = ds.dir
      and public.ai_match_region_scope(v.region::text) = ss.scope
    order by v.created_at desc, v.id desc
    limit 240
  ) as j
),
ranked as (
  select p.id, p.created_at,
         row_number() over (partition by p.scope, p.direction
                            order by p.created_at desc, p.id desc) as recency_rank
  from pool p
),
chosen as (
  select r.id, r.created_at
  from ranked r
  order by r.recency_rank, r.created_at desc, r.id desc
  limit 240
)
select c.id, c.created_at
from chosen c
order by c.created_at desc, c.id desc;

\echo '========================================================================'
\echo '5. v7 vs v8 pool composition (R-0.5 §8 P0-3 acceptance)'
\echo '========================================================================'
\echo 'v7 asks for MKT and fills the remaining slots with other directions;'
\echo 'v8 must return 240 rows that are all MKT (or all that exist).'

begin;
set local statement_timeout = '60s';

\timing on

select 'v7' as rpc,
       count(*) as rows_returned,
       count(*) filter (where direction = 'MKT') as rows_in_direction
from public.search_ai_match_candidates_v7(
       array['marketing', 'brand', 'demand generation'],
       array['MKT'], array['us'], 240);

select 'v8' as rpc,
       count(*) as rows_returned,
       count(*) filter (where direction = 'MKT') as rows_in_direction
from public.search_ai_match_candidates_v8(
       array['marketing', 'brand', 'demand generation'],
       array['MKT'], array['us'], 240);

select 'v8-1200' as rpc,
       count(*) as rows_returned,
       count(*) filter (where direction = 'MKT') as rows_in_direction
from public.search_ai_match_candidates_v8(
       array['marketing', 'brand', 'demand generation'],
       array['MKT'], array['us'], 1200);

select 'v8-sde' as rpc,
       count(*) as rows_returned,
       count(*) filter (where direction = 'SDE') as rows_in_direction
from public.search_ai_match_candidates_v8(
       array['software engineer', 'new grad'],
       array['SDE'], array['us'], 240);

\timing off

rollback;

\echo '========================================================================'
\echo '6. function-shape assertion — the OR scope guard must not be in the body'
\echo '========================================================================'
\echo '0189 shipped this guard (and passed section 3 while doing it):'
\echo '    (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)'
\echo '0192 replaced it with strict equality in the two scope branches and dropped'
\echo 'the predicate entirely in the two no-scope branches. This section reads'
\echo 'pg_get_functiondef, so it fails on the 0189 body and on any hand edit that'
\echo 'reintroduces the guard. It also pins the contract 0192 promised not to change.'

do $$
declare
  -- Comments are stripped before the text assertions on purpose: pg_get_functiondef
  -- keeps the body's `-- ...` comments, and 0192's comments legitimately *talk*
  -- about the removed guard ("Equivalent to A1 with `ss.scope is null` ..."). The
  -- assertion must judge executable text only, otherwise good documentation fails
  -- the check and the temptation is to delete the explanation instead.
  def text := regexp_replace(
    lower(pg_get_functiondef(
      'public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure)),
    '--[^\n]*', '', 'g');
  needle text := 'ai_match_region_scope(v.region::text) = ss.scope';
  scope_refs integer;
  proc record;
begin
  -- 1) the guard itself (both spellings 0189 used / a reviewer might reintroduce)
  if position('is null or public.ai_match_region_scope' in def) > 0
     or position('ss.scope is null' in def) > 0
     or position('scope is null or' in def) > 0 then
    raise exception 'FAIL: the OR scope guard is back in search_ai_match_candidates_v8. Every scope-branch call will put the scope predicate in Filter and sort the whole direction (measured 62.7 ms instead of 0.16 ms). Apply 0192 (or restore its body).';
  end if;

  -- 2) exactly two references, both strict equality: A1 (no direction) + B1 (direction).
  --    Any third reference would mean a no-scope branch started filtering on scope again;
  --    fewer than two means a scope branch lost its predicate (it would then return the
  --    whole market, which is a silent recall bug, not an error).
  scope_refs := (length(def) - length(replace(def, needle, ''))) / length(needle);
  if scope_refs <> 2 then
    raise exception 'FAIL: expected exactly 2 strict scope equalities (A1 no-direction + B1 direction), found %. The no-scope branches (A2/B2) must not reference ai_match_region_scope at all.', scope_refs;
  end if;

  -- 3) contract 0192 promised to keep: 4 args, 9 output columns, STABLE, SECURITY DEFINER,
  --    p_limit capped at 1200 (the cap is written in the body as least(..., 1200)).
  select p.pronargs, p.provolatile, p.prosecdef,
         (select count(*) from unnest(p.proargmodes) m where m = 't') as out_cols
    into proc
    from pg_proc p
   where p.oid = 'public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure;

  if proc.pronargs <> 4 then
    raise exception 'FAIL: expected 4 input arguments, found %.', proc.pronargs;
  end if;
  if proc.out_cols <> 9 then
    raise exception 'FAIL: expected 9 OUT columns (returns table ...), found %.', proc.out_cols;
  end if;
  if proc.provolatile <> 's' or not proc.prosecdef then
    raise exception 'FAIL: expected STABLE (provolatile=s) + SECURITY DEFINER, found % / %.', proc.provolatile, proc.prosecdef;
  end if;
  if position('1200' in def) = 0 then
    raise exception 'FAIL: the p_limit cap of 1200 is gone from the body — v8 was allowed up to 1200 rows (that is what turns "newest 240 per direction" into the 1200 window the P1 target needs).';
  end if;

  raise notice 'PASS: no OR scope guard, 2 strict scope equalities (A1 + B1), 4 args / 9 OUT columns / STABLE+SECURITY DEFINER / cap 1200 intact.';
end;
$$;

\echo '========================================================================'
\echo '7. plan assertion on the REAL v8 shape (scope is an outer parameter)'
\echo '========================================================================'
\echo 'Each case below is the pool subquery of one 0192 branch, with the scope and'
\echo 'direction values taken from an unnested array — the same parameterised shape'
\echo 'the planner sees inside the function. A constant like = ''us'' can be folded'
\echo 'away and hide a bad predicate; an outer value cannot. Assertions per case:'
\echo '  * no Seq Scan on jobs_v3'
\echo '  * ai_match_region_scope must appear in Index Cond and must NOT appear in Filter'
\echo '  * no Sort node in the branch (A2 is the one documented exception: the'
\echo '    no-scope/no-direction path uses (created_at desc) only, so PostgreSQL adds'
\echo '    an Incremental Sort to break ties on id — a top-N sort of the rows already'
\echo '    read, not a sort of the whole table)'
\echo '  * the expected index is the one chosen'
\echo 'Limitation, stated honestly: the plan of a plpgsql function body cannot be'
\echo 'EXPLAINed directly. §7 plans an exact copy of the branch text; §6 proves the'
\echo 'body still contains that text and not the guard. Together they cover the 0189'
\echo 'regression, which neither could catch alone.'

do $$
declare
  c record;
  plan json;
  has_seq boolean;
  plain_sort boolean;
  incr_sort boolean;
  scope_in_index boolean;
  scope_in_filter boolean;
  index_names text;
  approx_rows real;
begin
  select reltuples into approx_rows from pg_class where oid = 'public.jobs_v3'::regclass;
  if coalesce(approx_rows, 0) < 5000 then
    raise notice 'SKIP: jobs_v3 has only % estimated rows; plan-shape assertions are meaningful only on a populated copy.', round(coalesce(approx_rows, 0));
    return;
  end if;

  for c in
    select * from (values
      -- label, query, scope_expected, plain_sort_allowed, expected_index
      ('B1 directions + scope (the v8 hot path)',
       $q$with scope_source as (select distinct s.scope as scope from unnest(array['us']::text[]) as s(scope)),
              direction_source as (select distinct d.dir as dir from unnest(array['SDE']::text[]) as d(dir))
          select j.id, ss.scope, ds.dir, j.created_at
            from scope_source ss
            cross join direction_source ds
            cross join lateral (
              select v.id, v.created_at
                from public.jobs_v3 v
               where v.is_active = true
                 and v.is_closed is not true
                 and v.display_status in ('listed','enriched')
                 and v.direction = ds.dir
                 and public.ai_match_region_scope(v.region::text) = ss.scope
               order by v.created_at desc, v.id desc
               limit 240) as j$q$,
       true, false, 'jobs_v3_active_market_direction_idx'),

      ('A1 no direction + scope',
       $q$with scope_source as (select distinct s.scope as scope from unnest(array['us']::text[]) as s(scope))
          select j.id, ss.scope, j.created_at
            from scope_source ss
            cross join lateral (
              select v.id, v.created_at
                from public.jobs_v3 v
               where v.is_active = true
                 and v.is_closed is not true
                 and v.display_status in ('listed','enriched')
                 and public.ai_match_region_scope(v.region::text) = ss.scope
               order by v.created_at desc, v.id desc
               limit 240) as j$q$,
       true, false, 'jobs_v3_active_market_created_idx'),

      ('B2 directions, no scope',
       $q$with direction_source as (select distinct d.dir as dir from unnest(array['MKT']::text[]) as d(dir))
          select j.id, ds.dir, j.created_at
            from direction_source ds
            cross join lateral (
              select v.id, v.created_at
                from public.jobs_v3 v
               where v.is_active = true
                 and v.is_closed is not true
                 and v.display_status in ('listed','enriched')
                 and v.direction = ds.dir
               order by v.created_at desc, v.id desc
               limit 240) as j$q$,
       false, false, 'jobs_v3_active_direction_created_idx'),

      ('A2 no direction, no scope (Incremental Sort tolerated)',
       $q$select v.id, v.created_at
            from public.jobs_v3 v
           where v.is_active = true
             and v.is_closed is not true
             and v.display_status in ('listed','enriched')
           order by v.created_at desc, v.id desc
           limit 240$q$,
       false, true, 'jobs_v3_active_created_idx')
    ) as v(label, query, scope_expected, plain_sort_allowed, expected_index)
  loop
    execute 'explain (format json) ' || c.query into plan;

    with recursive nodes(node) as (
      select (plan::jsonb) -> 0 -> 'Plan'
      union all
      select child
        from nodes
        cross join lateral jsonb_array_elements(coalesce(nodes.node -> 'Plans', '[]'::jsonb)) as child
    )
    select coalesce(bool_or(node ->> 'Node Type' = 'Seq Scan'), false),
           coalesce(bool_or(node ->> 'Node Type' = 'Sort'), false),
           coalesce(bool_or(node ->> 'Node Type' = 'Incremental Sort'), false),
           coalesce(bool_or(coalesce(node ->> 'Index Cond', '') like '%ai_match_region_scope%'), false),
           coalesce(bool_or(coalesce(node ->> 'Filter', '') like '%ai_match_region_scope%'), false),
           coalesce(string_agg(distinct node ->> 'Index Name', ', '), '')
      into has_seq, plain_sort, incr_sort, scope_in_index, scope_in_filter, index_names
      from nodes;

    if has_seq then
      raise exception 'FAIL [%]: Seq Scan on jobs_v3 (index used: %).', c.label, coalesce(index_names, '-');
    end if;
    if scope_in_filter then
      raise exception 'FAIL [%]: ai_match_region_scope is in Filter, not Index Cond — the OR guard (or an equivalent disjunction) is back (index used: %).', c.label, coalesce(index_names, '-');
    end if;
    if c.scope_expected and not scope_in_index then
      raise exception 'FAIL [%]: the scope predicate never reaches Index Cond (index used: %).', c.label, coalesce(index_names, '-');
    end if;
    if plain_sort then
      raise exception 'FAIL [%]: a Sort node is in the branch, so LIMIT cannot stop the index scan early (index used: %).', c.label, coalesce(index_names, '-');
    end if;
    if incr_sort and not c.plain_sort_allowed then
      raise exception 'FAIL [%]: unexpected Incremental Sort in the branch (index used: %).', c.label, coalesce(index_names, '-');
    end if;
    if coalesce(index_names, '') not like '%' || c.expected_index || '%' then
      raise exception 'FAIL [%]: expected %, planner chose %.', c.label, c.expected_index, coalesce(index_names, '-');
    end if;

    raise notice 'PASS [%]: index %, scope_in_index=%, plain_sort=%, incremental_sort=%.',
      c.label, index_names, scope_in_index, plain_sort, incr_sort;
  end loop;
end;
$$;

\echo '========================================================================'
\echo '8. EXPLAIN (ANALYZE, BUFFERS) — the real v8 shapes, costs off'
\echo '========================================================================'
\echo 'What §7 asserted, with wall time attached. Read together with §5: on the'
\echo '14,856-row local copy the fixed function returns 240 MKT rows in ~1 ms and'
\echo '1,200 in ~3 ms; the pre-0192 body took 30–64 ms for the same calls.'

\echo '--- B1: directions + scope (scope from an outer relation, as in the function)'
explain (analyze, buffers, costs off)
with scope_source as (
  select distinct s.scope as scope from unnest(array['us']::text[]) as s(scope)
),
direction_source as (
  select distinct d.dir as dir from unnest(array['SDE']::text[]) as d(dir)
)
select j.id, ss.scope, ds.dir, j.created_at
from scope_source ss
cross join direction_source ds
cross join lateral (
  select v.id, v.created_at
  from public.jobs_v3 v
  where v.is_active = true
    and v.is_closed is not true
    and v.display_status in ('listed', 'enriched')
    and v.direction = ds.dir
    and public.ai_match_region_scope(v.region::text) = ss.scope
  order by v.created_at desc, v.id desc
  limit 240
) as j;

\echo '--- A1: no direction + scope'
explain (analyze, buffers, costs off)
with scope_source as (
  select distinct s.scope as scope from unnest(array['us']::text[]) as s(scope)
)
select j.id, ss.scope, j.created_at
from scope_source ss
cross join lateral (
  select v.id, v.created_at
  from public.jobs_v3 v
  where v.is_active = true
    and v.is_closed is not true
    and v.display_status in ('listed', 'enriched')
    and public.ai_match_region_scope(v.region::text) = ss.scope
  order by v.created_at desc, v.id desc
  limit 240
) as j;

\echo '========================================================================'
\echo 'done. Expected: §1 ok, §3 PASS, §5 v8 rows_in_direction = rows_returned,'
\echo '               §6 PASS (no OR guard), §7 PASS for all four branch shapes.'
\echo '========================================================================'
