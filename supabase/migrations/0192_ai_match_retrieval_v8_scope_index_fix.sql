-- ============================================================================
-- 0192 · AI-match retrieval v8 — scope predicate must reach the index
--        (service-pack release on top of 0189; 0189 itself is NOT edited)
--
-- Task: R-1b-0191. Version note: 0190 is taken by
--   `0190_job_country_code_parenthetical_and_trailing_country.sql` and 0191 by
--   `0191_jobs_v3_city.sql` (already applied in the production ledger), hence 0192.
--   Renamed from 0191_… during R-1b-rename; no SQL statement changed.
--
-- WHY (root cause, measured — not a guess)
-- ---------------------------------------
-- 0189 writes the scope condition as an OR guard:
--
--     and (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)
--
-- That guard exists so one statement can serve both "scope given" and "no scope"
-- callers, but a disjunction is not indexable. Measured consequences:
--
--   * production, `EXPLAIN` only (see docs/ai-match-retrieval-fix-plan.md §5.5):
--       Index Scan using jobs_v3_direction_active_idx
--         Index Cond: (direction = d.dir)
--         Filter: (... (s.scope IS NULL) OR (ai_match_region_scope(...) = s.scope))
--       -> Sort (created_at DESC, id DESC)
--     i.e. every row of that direction is read, sorted, and only then cut to
--     p_limit rows — LIMIT can no longer stop the index scan early.
--
--   * local `liorvix-dev` (14,856 real production rows, 0189 applied),
--     EXPLAIN (ANALYZE, BUFFERS) of the exact function shape:
--       path B (directions + scope, SDE/us/240)   62.7 ms   Sort + scope in Filter
--       path A (no directions, scope us/240)     308.8 ms   Seq Scan + Sort
--       same shape with strict equality           0.16 ms   scope+direction in
--                                                           Index Cond, no Sort
--       path A with strict equality               0.15 ms   scope in Index Cond,
--                                                           no Sort
--     The 0189 indexes are fine — the predicate was the problem. No new index,
--     no data write, no change to jobs_v3.
--
-- WHAT CHANGES (v8 only — v7 is untouched)
-- ----------------------------------------
-- The function body is split by `cardinality(scope_list)` into two *shapes*, and
-- each shape gets its own static statement (static SQL is what keeps plans
-- cached; dynamic SQL would re-plan on every call):
--
--   A1. no directions + scope      -> strict `= ss.scope`
--   A2. no directions + no scope   -> direction-less recency window, no scope pred
--   B1. directions + scope         -> strict `= ss.scope` + `v.direction = ds.dir`
--   B2. directions + no scope      -> `v.direction = ds.dir` only
--
-- Everything else is carried over from 0189 unchanged on purpose, so the recall
-- numbers stay put: same 4 parameters, same 9 output columns, same quota
-- arithmetic (per_scope per_branch, 2x read window, fill_rank), same
-- `STABLE SECURITY DEFINER`, same grants, same 1200 cap on p_limit, same
-- ordering contract (`order by lexical_score desc, created_at desc, id desc`).
--
-- Semantics are identical, not merely similar: when no scope is passed, 0189's
-- guard evaluates `ss.scope is null` to TRUE for every row, so removing the
-- predicate for that branch returns exactly the same set. No caller behaviour
-- changes; only the plan does.
--
-- One deliberate hardening: NULL elements in p_region_scopes / p_directions are
-- dropped before the branch decision. In 0189 a NULL scope element hit the
-- "pass everything" side of the OR, and a NULL direction element silently ate a
-- share of the quota arithmetic. Neither can happen now: a NULL scope element
-- means "no scope requested", and a NULL direction can never match a row.
-- Scope values are also de-duplicated (`select distinct`) before they are
-- turned into LATERAL branches; 0189 fed the raw array into scope_source, so a
-- repeated scope value opened the same window twice, halved the per-scope quota
-- and could spend two result slots on one job. Real callers pass distinct
-- scopes (route.ts -> configuredRegionScopeKeys), so this also only affects
-- degenerate input.
--
-- DEPENDENCY ORDER
--   * 0189 must already be applied (this file only replaces the function body;
--     it relies on the two indexes 0189 §2 creates). Missing indexes raise a
--     WARNING, not an error, so this file also applies to scratch databases.
--   * 0160 + region backfill + REINDEX still come before 0189's index build —
--     unchanged, see 0189 header. 0192 does not care which classifier is live,
--     it only makes the predicate indexable either way.
--
-- Rollback: supabase/migrations/rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql
--           (restores the 0189 OR-guard body verbatim)
-- Verify:   scripts/verify-ai-match-retrieval-v8-index.sql §6–§8
-- ============================================================================

set statement_timeout = '60s';

begin;

-- ---------------------------------------------------------------------------
-- 0. Preconditions — fail loudly on what v8 is written against, warn about the
--    things that are "wrong but still runnable" (missing 0189 index, pre-0160
--    classifier) so a scratch database can still apply this file.
-- ---------------------------------------------------------------------------
do $$
declare
  scope_def text;
  v8_oid    oid := to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)');
begin
  if to_regclass('public.jobs_v3') is null then
    raise exception '0191: public.jobs_v3 is missing — this migration targets the v3 catalogue, not public.jobs';
  end if;
  if to_regprocedure('public.ai_match_region_scope(text)') is null then
    raise exception '0191: public.ai_match_region_scope(text) is missing — apply 0041/0160 first';
  end if;
  if to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null then
    raise exception '0191: search_ai_match_candidates_v7 is missing — apply 0139/0167 first (v7 is the live RPC and the fallback path)';
  end if;

  if (select p.provolatile
        from pg_proc p
       where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) <> 'i' then
    raise exception '0191: ai_match_region_scope is not IMMUTABLE — the scope prefix of jobs_v3_active_market_direction_idx cannot be used; see docs/ai-match-retrieval-fix-plan.md §2.3';
  end if;

  if to_regclass('public.jobs_v3_active_market_direction_idx') is null then
    raise warning '0191: jobs_v3_active_market_direction_idx is missing — apply 0189 section 2 first, otherwise the scope branch still cannot be index-ordered.';
  end if;
  if to_regclass('public.jobs_v3_active_direction_created_idx') is null then
    raise warning '0191: jobs_v3_active_direction_created_idx is missing — apply 0189 section 2 first, otherwise the no-scope branch cannot be index-ordered.';
  end if;

  scope_def := lower(pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure));
  if position('ak|ct|dc' in scope_def) = 0 then
    raise warning '0191: ai_match_region_scope looks like the pre-0160 classifier (no US state codes). 0191 is still correct, but every scope expression index is a snapshot of the OLD classifier and must be REINDEXed after 0160 lands.';
  end if;

  if v8_oid is null then
    raise notice '0191: search_ai_match_candidates_v8 did not exist; creating it (expected only in a scratch database).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The v8 retrieval function, scope-branched.
--
-- Structural map (read this before editing): the four RETURN QUERY blocks are
-- the same pipeline repeated — pool -> recency rank -> quota/fill -> project —
-- and differ ONLY in the pool's WHERE clause (scope predicate present/absent)
-- and in the PARTITION BY of `ranked` (scope column exists or not). If you change
-- the quota arithmetic or the fill rule, change all four; if you only change the
-- scope handling, keep them in step. The duplicated tails are deliberate: a
-- static statement per branch is what lets PostgreSQL cache a plan that has the
-- scope equality in Index Cond. Do NOT "simplify" this back into one statement
-- with `(ss.scope is null or ...)` — that is exactly the 62–309 ms regression
-- this migration removes.
-- ---------------------------------------------------------------------------
create or replace function public.search_ai_match_candidates_v8(
  p_terms text[] default array[]::text[],
  p_directions text[] default array[]::text[],
  p_region_scopes text[] default array[]::text[],
  p_limit integer default 200
)
returns table (
  id integer,
  title text,
  company text,
  region text,
  direction text,
  description text,
  requirements text,
  lexical_score real,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path to public
as $$
declare
  term_list text[] := coalesce(p_terms, array[]::text[]);
  -- NULL elements dropped on purpose: a NULL scope element means "no scope
  -- requested" (0189's OR guard did the same thing, but by accident and without
  -- an indexable predicate), and a NULL direction can never equal a row.
  scope_list text[] := array(
    select s.scope from unnest(coalesce(p_region_scopes, array[]::text[])) as s(scope)
     where s.scope is not null
  );
  direction_list text[] := array(
    select d.dir from unnest(coalesce(p_directions, array[]::text[])) as d(dir)
     where d.dir is not null
  );
  query_value tsquery := websearch_to_tsquery('simple', array_to_string(term_list, ' OR '));
  -- 0189 raised this cap from v7's 300 to 1200. Unchanged here.
  result_limit integer := greatest(1, least(coalesce(p_limit, 200), 1200));
  scope_count integer := greatest(cardinality(scope_list), 1);
  direction_count integer := greatest(cardinality(direction_list), 1);
  per_scope_quota integer;
  per_branch_quota integer;
  scope_scan integer;
  branch_scan integer;
begin
  -- Quota arithmetic carried over from 0189 verbatim (see 0189 header for the
  -- reasoning): split p_limit across scopes, then across directions; read at most
  -- twice the quota per branch so a narrow direction (Legal: 3.5k rows in the
  -- whole catalogue) cannot starve the request, and spend leftovers via fill_rank.
  per_scope_quota := greatest(1, result_limit / scope_count);
  per_branch_quota := greatest(1, per_scope_quota / direction_count);
  scope_scan := case when scope_count = 1 then per_scope_quota
                     else least(per_scope_quota * 2, 2400) end;
  branch_scan := case when scope_count * direction_count = 1 then per_branch_quota
                      else least(per_branch_quota * 2, 2400) end;

  --------------------------------------------------------------------------
  -- A. No direction requested (v7 semantics: a recency window per market).
  --------------------------------------------------------------------------
  if cardinality(direction_list) = 0 then

    if cardinality(scope_list) > 0 then
      ----------------------------------------------------------------------
      -- A1. Scope given: strict equality, served by
      --     jobs_v3_active_market_created_idx (scope, created_at desc, id desc).
      --     Measured: 0.15 ms / no Sort, versus 308.8 ms / Seq Scan + Sort with
      --     the OR guard.
      ----------------------------------------------------------------------
      return query
      with scope_source as (
        select distinct s.scope as scope
        from unnest(scope_list) as s(scope)
      ),
      pool as materialized (
        select j.id, ss.scope, j.created_at
        from scope_source ss
        cross join lateral (
          select v.id, v.created_at
          from public.jobs_v3 v
          where v.is_active = true
            and v.is_closed is not true
            and v.display_status in ('listed', 'enriched')
            -- THE fix: equality against the outer value, no OR guard.
            and public.ai_match_region_scope(v.region::text) = ss.scope
          order by v.created_at desc, v.id desc
          limit scope_scan
        ) as j
      ),
      ranked as (
        select p.id,
               p.created_at,
               row_number() over (
                 partition by p.scope
                 order by p.created_at desc, p.id desc
               ) as recency_rank
        from pool p
      ),
      windowed as (
        select r.id,
               r.created_at,
               case when r.recency_rank <= per_scope_quota then 0 else 1 end as fill_rank
        from ranked r
      ),
      chosen as (
        select w.id, w.created_at
        from windowed w
        order by w.fill_rank, w.created_at desc, w.id desc
        limit result_limit
      )
      select v.id, v.title::text, v.company::text, v.region::text, v.direction::text,
             v.description, v.requirements,
             case when numnode(query_value) = 0 then 0::real
                  else ts_rank_cd(v.ai_match_search, query_value)::real
             end as lexical_score,
             v.created_at
      from chosen c
      join public.jobs_v3 v on v.id = c.id
      order by lexical_score desc, v.created_at desc, v.id desc;
      return;

    else
      ----------------------------------------------------------------------
      -- A2. No scope: one recency window over the whole market. Equivalent to
      --     A1 with `ss.scope is null` (0189's guard passed every row there), so
      --     dropping the predicate loses nothing and lets
      --     jobs_v3_active_created_idx stop the scan at the LIMIT.
      ----------------------------------------------------------------------
      return query
      with pool as materialized (
        select v.id, v.created_at
        from public.jobs_v3 v
        where v.is_active = true
          and v.is_closed is not true
          and v.display_status in ('listed', 'enriched')
        order by v.created_at desc, v.id desc
        limit scope_scan
      )
      select v.id, v.title::text, v.company::text, v.region::text, v.direction::text,
             v.description, v.requirements,
             case when numnode(query_value) = 0 then 0::real
                  else ts_rank_cd(v.ai_match_search, query_value)::real
             end as lexical_score,
             v.created_at
      from pool c
      join public.jobs_v3 v on v.id = c.id
      order by lexical_score desc, v.created_at desc, v.id desc;
      return;
    end if;
  end if;

  --------------------------------------------------------------------------
  -- B. Directions requested: one index-ordered window per (scope, direction).
  --------------------------------------------------------------------------
  if cardinality(scope_list) > 0 then
    ------------------------------------------------------------------------
    -- B1. Scope + directions: `ai_match_region_scope(region) = ss.scope` and
    --     `direction = ds.dir` are both equality, so both land in Index Cond of
    --     jobs_v3_active_market_direction_idx and the ORDER BY is index-ordered.
    --     Measured: 0.16 ms / no Sort, versus 62.7 ms / Sort + Filter with the
    --     OR guard (local dev; production reads far more rows).
    ------------------------------------------------------------------------
    return query
    with scope_source as (
      select distinct s.scope as scope
      from unnest(scope_list) as s(scope)
    ),
    direction_source as (
      select distinct d.dir as dir
      from unnest(direction_list) as d(dir)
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
          -- THE fix: strict equality instead of `(ss.scope is null or ...)`.
          and public.ai_match_region_scope(v.region::text) = ss.scope
        order by v.created_at desc, v.id desc
        limit branch_scan
      ) as j
    ),
    ranked as (
      select p.id,
             p.created_at,
             row_number() over (
               partition by p.scope, p.direction
               order by p.created_at desc, p.id desc
             ) as recency_rank
      from pool p
    ),
    windowed as (
      select r.id,
             r.created_at,
             case when r.recency_rank <= per_branch_quota then 0 else 1 end as fill_rank
      from ranked r
    ),
    chosen as (
      select w.id, w.created_at
      from windowed w
      order by w.fill_rank, w.created_at desc, w.id desc
      limit result_limit
    )
    select v.id, v.title::text, v.company::text, v.region::text, v.direction::text,
           v.description, v.requirements,
           case when numnode(query_value) = 0 then 0::real
                else ts_rank_cd(v.ai_match_search, query_value)::real
           end as lexical_score,
           v.created_at
    from chosen c
    join public.jobs_v3 v on v.id = c.id
    order by lexical_score desc, v.created_at desc, v.id desc;
    return;

  else
    ------------------------------------------------------------------------
    -- B2. Directions without a scope (the state a resume is in before it has a
    --     target region). No scope predicate at all; the window is per direction
    --     via jobs_v3_active_direction_created_idx.
    ------------------------------------------------------------------------
    return query
    with direction_source as (
      select distinct d.dir as dir
      from unnest(direction_list) as d(dir)
    ),
    pool as materialized (
      select j.id, ds.dir as direction, j.created_at
      from direction_source ds
      cross join lateral (
        select v.id, v.created_at
        from public.jobs_v3 v
        where v.is_active = true
          and v.is_closed is not true
          and v.display_status in ('listed', 'enriched')
          and v.direction = ds.dir
        order by v.created_at desc, v.id desc
        limit branch_scan
      ) as j
    ),
    ranked as (
      select p.id,
             p.created_at,
             row_number() over (
               partition by p.direction
               order by p.created_at desc, p.id desc
             ) as recency_rank
      from pool p
    ),
    windowed as (
      select r.id,
             r.created_at,
             case when r.recency_rank <= per_branch_quota then 0 else 1 end as fill_rank
      from ranked r
    ),
    chosen as (
      select w.id, w.created_at
      from windowed w
      order by w.fill_rank, w.created_at desc, w.id desc
      limit result_limit
    )
    select v.id, v.title::text, v.company::text, v.region::text, v.direction::text,
           v.description, v.requirements,
           case when numnode(query_value) = 0 then 0::real
                else ts_rank_cd(v.ai_match_search, query_value)::real
           end as lexical_score,
           v.created_at
    from chosen c
    join public.jobs_v3 v on v.id = c.id
    order by lexical_score desc, v.created_at desc, v.id desc;
    return;
  end if;
end;
$$;

comment on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) is
  'AI-match candidate retrieval v8 (0192): per-(scope,direction) recency window with the scope predicate pushed into Index Cond; score is pool-internal ordering only. Rollback: rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql restores the 0189 body; v7 remains the live path.';

revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- 2. Post-apply verification (all read-only; run manually, or use
--    scripts/verify-ai-match-retrieval-v8-index.sql §6–§8 which asserts these):
--
--   -- the OR guard must be gone from the body:
--   select position('is null or public.ai_match_region_scope' in
--                  lower(pg_get_functiondef('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure))) as or_guard_pos;  -- expect 0
--
--   -- the plan must put scope in Index Cond and must not Sort:
--   explain (analyze, buffers, costs off)
--   with scope_source as (select s.scope as scope from unnest(array['us']::text[]) as s(scope)),
--        direction_source as (select distinct d.dir as dir from unnest(array['SDE']::text[]) as d(dir))
--   select j.id, ss.scope, ds.dir, j.created_at
--     from scope_source ss
--     cross join direction_source ds
--     cross join lateral (
--       select v.id, v.created_at from public.jobs_v3 v
--        where v.is_active = true and v.is_closed is not true
--          and v.display_status in ('listed','enriched')
--          and v.direction = ds.dir
--          and public.ai_match_region_scope(v.region::text) = ss.scope
--        order by v.created_at desc, v.id desc limit 240) as j;   -- expect Index Cond (scope + direction), no Sort
-- ---------------------------------------------------------------------------
