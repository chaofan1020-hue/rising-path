-- ============================================================================
-- 0194 · AI-match retrieval v8 — 6000 window + lightweight (no-TOAST) branch
--
-- Task: R-1c-window. Version note: 0193 is taken by
--   `0193_ai_optimize_engine_snapshot.sql` (other task), hence 0194.
--
-- WHY (measured, not guessed)
-- ---------------------------
-- The eval window moves from 1200 to 6000 (Recall@30, 100 effective gold).
-- 0189/0192 cap p_limit at 1200 and always project `description` + `requirements`.
-- Those two columns are TOASTed in production (`jobs_v3` ~15 GB, ~11 GB TOAST):
--   * v8, p_limit=1200, SDE/us : ~359 ms   (projection of 1200 TOASTed bodies)
--   * same conditions, bare SQL: ~8.2 ms   (no body projection)
-- 6000 rows would scale that TOAST cost linearly. Fix = split retrieval in two
-- phases:
--   phase 1 (this file): a lightweight function that NEVER selects
--            `description`/`requirements`, returning
--            id / title / company / region / direction / job_type /
--            experience_min_years / lexical_score / created_at /
--            description_length; the caller then hydrates the bodies for the
--            Top-N (<=30) by id.
--   phase 2 (caller): `select ... from jobs_v3 where id in (<=30 ids)`.
--
-- WHAT CHANGES
-- ------------
-- 1. NEW `public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)`
--    returns the 10 lightweight columns above. It carries over 0192's four
--    static return-query branches verbatim (A1/A2 no direction, B1/B2 with
--    directions, scope predicate as strict equality so it stays in Index Cond),
--    with:
--      * p_limit cap 1200 -> 6000;
--      * scan caps scaled: the 2400 scan cap was 2 x the old 1200 ceiling; it
--        becomes `greatest(2400, result_limit * 2)` so multi-scope / multi-
--        direction 6000 requests can still fill every branch while every
--        request with p_limit <= 1200 keeps the exact 0192 quota arithmetic;
--      * NO `description` / `requirements` in any RETURN QUERY projection.
--
-- 2. `search_ai_match_candidates_v8` keeps its signature, 9 output columns and
--    grants (the compatibility path for callers that have not switched), and
--    its cap rises to 6000. Its body becomes a thin wrapper around the light
--    function + a PK join to `jobs_v3` for `description` / `requirements`.
--    Row selection, ordering contract (`lexical_score desc, created_at desc,
--    id desc`) and quota semantics are therefore identical between the two
--    functions by construction (one pool implementation, not two copies).
--
-- 3. `description_length` — jobs_v3 has NO stored `description_length` column.
--    Exact `length(description)` detoasts the body (measured locally: 6000
--    rows = 22 ms vs 3 ms TOAST-free), which would re-introduce the cost this
--    migration removes. The light branch therefore returns:
--        description is null                         -> 0
--        pg_column_size(description) <= 2048         -> length(description)   -- body is inline, detoast is free; exact
--        otherwise                                   -> pg_column_size(description) -- stored bytes, NO detoast; >= char length
--    It is exact for every body short enough to matter for the `< 500 sparse`
--    check (a body whose stored size is <= 2 KB cannot be TOASTed away) and a
--    safe upper bound (stored >= chars) for large bodies. Callers that need
--    the exact char count must read the body in phase 2.
--
-- 4. Static SQL only — no EXECUTE, no dynamic SQL — so each branch keeps its
--    plpgsql plan cache. `(ss.scope is null or ...)` is NOT used anywhere (that
--    is the 0189 regression 0192 removed); see 0192 §2 for the measurements.
--
-- NOT CHANGED
-- -----------
--   * no table / index / data change; no change to jobs_v3 or to v7;
--   * no scope predicate semantics change; NULL scope/direction elements are
--     still dropped (0192 hardening);
--   * ordering contract, quota arithmetic and fill_rank rule are unchanged for
--     p_limit <= 1200 (so the 240/1200 snapshots and every live caller behave
--     exactly as before).
--
-- VERIFY (local `liorvix-dev`, DB 55434 — do NOT run production DDL from this
-- file without the main session's approval):
--   * scripts/verify-ai-match-retrieval-v8-light.sql  (created with this task)
--     asserts the column contract, the plans (no Sort / Seq Scan on the pool
--     branch for SDE/us 6000), and P95 < 500 ms for 6000 row light calls.
--   * Before 0194 is on production: scripts/export-ai-match-pool-v8.ps1
--     -Limit 6000 -LightPool exports the 6000 snapshot read-only through the
--     inline equivalent SQL; scripts/verify-ai-match-light-export-sql.mjs
--     proves that inline SQL selects the same rows/order/scores as this
--     function on local liorvix-dev (1200 and 6000).
--
-- Rollback: supabase/migrations/rollback_0194_ai_match_retrieval_v8_light_6000.sql
-- ============================================================================

set statement_timeout = '60s';

begin;

-- ---------------------------------------------------------------------------
-- 0. Preconditions
-- ---------------------------------------------------------------------------
do $$
declare
  v8_oid      oid := to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)');
  light_oid   oid := to_regprocedure('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)');
  v8_def      text;
begin
  if to_regclass('public.jobs_v3') is null then
    raise exception '0194: public.jobs_v3 is missing — this migration targets the v3 catalogue, not public.jobs';
  end if;
  if to_regprocedure('public.ai_match_region_scope(text)') is null then
    raise exception '0194: public.ai_match_region_scope(text) is missing — apply 0041/0160 first';
  end if;
  if to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null then
    raise exception '0194: search_ai_match_candidates_v7 is missing — expected 0167/0139 as the live fallback RPC';
  end if;
  if v8_oid is null then
    raise exception '0194: search_ai_match_candidates_v8 is missing — apply 0189/0192 first (this file replaces its body)';
  end if;

  if (select p.provolatile from pg_proc p where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) <> 'i' then
    raise exception '0194: ai_match_region_scope is not IMMUTABLE — the scope prefix of jobs_v3_active_market_direction_idx cannot be used; see docs/ai-match-retrieval-fix-plan.md §2.3';
  end if;

  if to_regclass('public.jobs_v3_active_market_direction_idx') is null then
    raise warning '0194: jobs_v3_active_market_direction_idx is missing — apply 0189 section 2 first, otherwise the scope+direction branch cannot be index-ordered.';
  end if;
  if to_regclass('public.jobs_v3_active_direction_created_idx') is null then
    raise warning '0194: jobs_v3_active_direction_created_idx is missing — apply 0189 section 2 first, otherwise the no-scope branch cannot be index-ordered.';
  end if;

  v8_def := lower(pg_get_functiondef(v8_oid));
  if position('is null or public.ai_match_region_scope' in v8_def) > 0 then
    raise warning '0194: v8 still has the 0189 OR-guard body; 0192 was not applied. 0194 replaces the body anyway, but the 0192 measurements/documented state assume 0192 was applied first.';
  end if;
  if position('1200' in v8_def) = 0 then
    raise notice '0194: v8 body does not contain the 1200 cap marker; proceeding (body will be replaced).';
  end if;
  if light_oid is null then
    raise notice '0194: search_ai_match_candidates_v8_light did not exist; creating it.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Lightweight retrieval: no description / requirements projection.
--
-- Structural map: the four RETURN QUERY blocks are the same pipeline
-- (pool -> recency rank -> quota/fill -> project) as 0192 v8, differing only
-- in the pool's WHERE clause and the PARTITION BY of `ranked`. The wrapper
-- (section 2) joins the bodies back for the 9-column contract. If the quota
-- arithmetic or the fill rule changes, keep the branches in step.
-- Do NOT turn this into dynamic SQL: a static statement per branch is what
-- lets PostgreSQL cache a plan with the scope equality in Index Cond.
-- ---------------------------------------------------------------------------
create or replace function public.search_ai_match_candidates_v8_light(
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
  job_type text,
  experience_min_years numeric,
  lexical_score real,
  created_at timestamptz,
  description_length integer
)
language plpgsql
stable
security definer
set search_path to public
as $$
declare
  term_list text[] := coalesce(p_terms, array[]::text[]);
  -- NULL elements dropped on purpose (0192 hardening): a NULL scope element
  -- means "no scope requested"; a NULL direction can never equal a row.
  scope_list text[] := array(
    select s.scope from unnest(coalesce(p_region_scopes, array[]::text[])) as s(scope)
     where s.scope is not null
  );
  direction_list text[] := array(
    select d.dir from unnest(coalesce(p_directions, array[]::text[])) as d(dir)
     where d.dir is not null
  );
  query_value tsquery := websearch_to_tsquery('simple', array_to_string(term_list, ' OR '));
  -- 0192 capped p_limit at 1200; 0194 raises it to 6000 (the eval window).
  result_limit integer := greatest(1, least(coalesce(p_limit, 200), 6000));
  scope_count integer := greatest(cardinality(scope_list), 1);
  direction_count integer := greatest(cardinality(direction_list), 1);
  per_scope_quota integer;
  per_branch_quota integer;
  -- 0192 capped the 2x scan multiplier at 2400 (= 2 x the old 1200 ceiling).
  -- Keep that exact value for every p_limit <= 1200 and scale it above 1200 so
  -- a multi-scope 6000 request can still fill every branch.
  scan_cap integer := greatest(2400, result_limit * 2);
  scope_scan integer;
  branch_scan integer;
begin
  -- Pure quota arithmetic — no TOAST I/O and no body columns anywhere below.
  per_scope_quota := greatest(1, result_limit / scope_count);
  per_branch_quota := greatest(1, per_scope_quota / direction_count);
  scope_scan := case when scope_count = 1 then per_scope_quota
                     else least(per_scope_quota * 2, scan_cap) end;
  branch_scan := case when scope_count * direction_count = 1 then per_branch_quota
                      else least(per_branch_quota * 2, scan_cap) end;

  --------------------------------------------------------------------------
  -- A. No direction requested (v7 semantics: a recency window per market).
  --------------------------------------------------------------------------
  if cardinality(direction_list) = 0 then

    if cardinality(scope_list) > 0 then
      ----------------------------------------------------------------------
      -- A1. Scope given: strict equality, served by
      --     jobs_v3_active_market_created_idx (scope, created_at desc, id desc).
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
             v.job_type::text, v.experience_min_years,
             case when numnode(query_value) = 0 then 0::real
                  else ts_rank_cd(v.ai_match_search, query_value)::real
             end as lexical_score,
             v.created_at,
             case when v.description is null then 0
                  when pg_column_size(v.description) <= 2048 then length(v.description)
                  else pg_column_size(v.description) end as description_length
      from chosen c
      join public.jobs_v3 v on v.id = c.id
      order by lexical_score desc, v.created_at desc, v.id desc;
      return;

    else
      ----------------------------------------------------------------------
      -- A2. No scope: one recency window over the whole market.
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
             v.job_type::text, v.experience_min_years,
             case when numnode(query_value) = 0 then 0::real
                  else ts_rank_cd(v.ai_match_search, query_value)::real
             end as lexical_score,
             v.created_at,
             case when v.description is null then 0
                  when pg_column_size(v.description) <= 2048 then length(v.description)
                  else pg_column_size(v.description) end as description_length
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
    -- B1. Scope + directions: scope equality + direction equality, both in
    --     Index Cond of jobs_v3_active_market_direction_idx, no Sort.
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
           v.job_type::text, v.experience_min_years,
           case when numnode(query_value) = 0 then 0::real
                else ts_rank_cd(v.ai_match_search, query_value)::real
           end as lexical_score,
           v.created_at,
           case when v.description is null then 0
                when pg_column_size(v.description) <= 2048 then length(v.description)
                else pg_column_size(v.description) end as description_length
    from chosen c
    join public.jobs_v3 v on v.id = c.id
    order by lexical_score desc, v.created_at desc, v.id desc;
    return;

  else
    ------------------------------------------------------------------------
    -- B2. Directions without a scope (a resume before it has a target region).
    --     jobs_v3_active_direction_created_idx (direction, created_at, id).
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
           v.job_type::text, v.experience_min_years,
           case when numnode(query_value) = 0 then 0::real
                else ts_rank_cd(v.ai_match_search, query_value)::real
           end as lexical_score,
           v.created_at,
           case when v.description is null then 0
                when pg_column_size(v.description) <= 2048 then length(v.description)
                else pg_column_size(v.description) end as description_length
    from chosen c
    join public.jobs_v3 v on v.id = c.id
    order by lexical_score desc, v.created_at desc, v.id desc;
    return;
  end if;
end;
$$;

comment on function public.search_ai_match_candidates_v8_light(text[], text[], text[], integer) is
  'AI-match candidate retrieval v8 light (0194): same 6000-cap pool as v8 but NO description/requirements projection (TOAST-free); returns id/title/company/region/direction/job_type/experience_min_years/lexical_score/created_at/description_length. Caller hydrates bodies for Top-N separately.';

revoke all on function public.search_ai_match_candidates_v8_light(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8_light(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8_light(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8_light(text[], text[], text[], integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. 9-column compatibility path: same signature/columns/grants, body now
--    delegates the pool to the light function and joins the bodies back.
--    Selection and ordering are identical to the light function; only the
--    p_limit cap changed (1200 -> 6000).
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
language sql
stable
security definer
set search_path to public
as $$
  select l.id,
         l.title,
         l.company,
         l.region,
         l.direction,
         v.description,
         v.requirements,
         l.lexical_score,
         l.created_at
  from public.search_ai_match_candidates_v8_light(
         p_terms, p_directions, p_region_scopes, p_limit
       ) as l
  join public.jobs_v3 as v on v.id = l.id
  order by l.lexical_score desc, l.created_at desc, l.id desc
$$;

comment on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) is
  'AI-match candidate retrieval v8 (0194): 9-column compatibility path. Pool/6000 cap lives in search_ai_match_candidates_v8_light; this wrapper joins description/requirements back for callers that still expect the 9-column contract.';

revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Post-apply verification (all read-only; scripts/verify-ai-match-retrieval-v8-light.sql
-- asserts these). Local `liorvix-dev`, DB 55434:
--
--   -- column contract of the light function (10 columns, no body columns):
--   select * from public.search_ai_match_candidates_v8_light('{}'::text[], '{SDE}'::text[], '{us}'::text[], 6000) limit 1;
--   -- the pool must not contain description/requirements references:
--   select position('description' in lower(pg_get_functiondef('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)'::regprocedure))) > 0;
--   -- expect the ONLY matches to be the description_length expression, never `v.description` in a select list
--
--   -- 6000-dense plan: SDE/us, p_limit=6000 -> Index Scan, no Sort / Seq Scan
--   explain (analyze, buffers, costs off)
--   select v.id, v.title, v.company, v.region, v.direction, v.job_type,
--          v.experience_min_years, v.created_at
--     from public.jobs_v3 v
--    where v.is_active = true and v.is_closed is not true
--      and v.display_status in ('listed','enriched')
--      and v.direction = 'SDE'
--      and public.ai_match_region_scope(v.region::text) = 'us'
--    order by v.created_at desc, v.id desc
--    limit 6000;
--
--   -- 9-column compatibility path still returns the old shape:
--   select * from public.search_ai_match_candidates_v8('{}'::text[], '{SDE}'::text[], '{us}'::text[], 240) limit 1;
-- ---------------------------------------------------------------------------
