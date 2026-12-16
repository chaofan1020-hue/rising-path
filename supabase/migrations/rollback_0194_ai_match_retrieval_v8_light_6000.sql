-- ============================================================================
-- Rollback for 0194_ai_match_retrieval_v8_light_6000.sql
--
-- Restores the 0192 state exactly:
--   * search_ai_match_candidates_v8 gets its 0192 plpgsql body back (1200 cap,
--     its own four scope-branched RETURN QUERY blocks — copied verbatim below),
--     same signature / 9 output columns / grants (create or replace keeps the OID);
--   * search_ai_match_candidates_v8_light is dropped;
--   * nothing else (indexes, jobs_v3, v7, the application) is touched.
--
-- WHEN NOT TO USE THIS
--   Reverting removes the 6000 cap and the TOAST-free branch: a 6000 request is
--   silently capped back to 1200 rows, and v8 once again detoasts 1200 bodies.
--   If only the light function is unwanted, dropping it while keeping v8 would
--   leave a broken v8 wrapper — this file is the only consistent way back.
--
-- After running this file, re-run scripts/verify-ai-match-retrieval-v8-index.sql
-- §6-§8 to confirm the 0192 state (plans unchanged, 1200 cap back).
-- ============================================================================

set statement_timeout = '60s';

begin;

do $$
begin
  if to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null then
    raise exception 'rollback 0194: search_ai_match_candidates_v8 is missing — this database is not in the state 0194 was applied to. Nothing to restore onto; re-apply 0189 + 0192 instead.';
  end if;
  if to_regprocedure('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)') is null then
    raise exception 'rollback 0194: search_ai_match_candidates_v8_light is missing — 0194 does not look applied; refusing to replace v8 blindly.';
  end if;
  raise notice 'rollback 0194: restoring the 0192 v8 body and dropping the light function';
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. 0192 v8 body, verbatim.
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

-- ---------------------------------------------------------------------------
-- 2. Drop the lightweight function (no other object depends on it after step 1).
-- ---------------------------------------------------------------------------
drop function if exists public.search_ai_match_candidates_v8_light(text[], text[], text[], integer);

revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Post-rollback verification (read-only):
--
--   -- the light function is gone:
--   select to_regprocedure('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)');  -- null
--
--   -- the 1200 cap is back in the body:
--   select position('1200' in lower(pg_get_functiondef('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure))) > 0;
--
--   -- and v8 still answers: expect 240 rows for SDE/us on a dense catalogue
--   select count(*) from public.search_ai_match_candidates_v8(
--            '{}'::text[], '{SDE}'::text[], '{us}'::text[], 1200);
-- ---------------------------------------------------------------------------
