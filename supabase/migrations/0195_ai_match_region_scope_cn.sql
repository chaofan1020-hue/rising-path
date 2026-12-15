-- ============================================================================
-- 0195 · AI-match retrieval: mainland-China region scope for v8_light
--
-- WHY
-- ---
-- R-1e audit: a mainland-China profile (国内一线) could not retrieve Chinese
-- postings through v8_light. configuredRegionScopeKeys() had no label for it and
-- ai_match_region_scope() deliberately returns NULL for China (the six-market
-- contract behind jobs_listing / region_market). Passing the CN label through
-- the old classifier therefore returned zero rows and left p3 with no candidate
-- pool; the gate fix alone could not give p3 a Top30.
--
-- WHAT CHANGES
-- ------------
-- 1. NEW immutable helper public.ai_match_region_scope_v2(region text,
--    country_code text): country_code = 'CN' (0161) -> 'china'; every other row
--    delegates to the unchanged ai_match_region_scope(region). The existing
--    classifier is NOT modified, so its four expression indexes and the
--    jobs_listing / region_market contract stay valid.
-- 2. NEW expression indexes for the v8_light pool branches:
--      jobs_v3_active_market_created_v2_idx
--      jobs_v3_active_market_direction_v2_idx
--    on the v2 scope expression, built CONCURRENTLY outside a transaction.
-- 3. search_ai_match_candidates_v8_light: the SAME 0194 body, only the A1/B1
--    scope equality reads ai_match_region_scope_v2(region, country_code).
--    v7, v8 (9-column wrapper) and their scopes are unchanged. v8's wrapper
--    delegates to v8_light, so it inherits the CN support automatically.
--
-- CALLERS
-- -------
-- The JS side must send the literal scope 'china' (for 国内一线 / 国内二三线).
-- scripts/build-ai-match-eval-fixtures.ts and the future R-2b recommendations
-- route use configuredAiMatchRegionScopeKeys() from src/lib/job-region-scope.ts.
-- The legacy /api/ai/match route still calls v7 with the old scope list.
--
-- NOT CHANGED
-- -----------
--   * no data mutation, no table change, no drop, no embedding/vector search;
--   * the six existing scopes keep byte-identical classifier output;
--   * ordering, quota math, 6000 cap and output columns unchanged.
--
-- VERIFY (local liorvix-dev, DB 55434; do NOT run production DDL from this
-- file without the main session's approval):
--   * scripts/verify-ai-match-region-scope-cn.sql asserts the CN/other scope
--     matrix, the row count, and index usage of the two new indexes.
--
-- Rollback: supabase/migrations/rollback_0195_ai_match_region_scope_cn.sql
-- ============================================================================

set statement_timeout = '60s';

-- ---------------------------------------------------------------------------
-- 0. Preconditions
-- ---------------------------------------------------------------------------
do $$
declare
  light_oid oid := to_regprocedure('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)');
begin
  if to_regclass('public.jobs_v3') is null then
    raise exception '0195: public.jobs_v3 is missing — this migration targets the v3 catalogue';
  end if;
  if to_regprocedure('public.ai_match_region_scope(text)') is null then
    raise exception '0195: public.ai_match_region_scope(text) is missing — apply 0041/0160 first';
  end if;
  if (select p.provolatile from pg_proc p where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) <> 'i' then
    raise exception '0195: ai_match_region_scope is not IMMUTABLE; its expression indexes cannot be mirrored';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'jobs_v3' and column_name = 'country_code'
  ) then
    raise exception '0195: public.jobs_v3.country_code is missing — apply 0161 first';
  end if;
  if light_oid is null then
    raise exception '0195: search_ai_match_candidates_v8_light is missing — apply 0194 first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. AI-match-only scope classifier (see file header).
-- ---------------------------------------------------------------------------
create or replace function public.ai_match_region_scope_v2(
  p_region text,
  p_country_code text
)
returns text
language sql
immutable
parallel safe
as $$
  select case
    when upper(coalesce(p_country_code, '')) = 'CN' then 'china'
    else public.ai_match_region_scope(p_region)
  end
$$;

comment on function public.ai_match_region_scope_v2(text, text) is
  'AI-match-only region scope (0195): CN country_code -> china, otherwise delegates to ai_match_region_scope(region). Immutable; used by v8_light and its expression indexes.';

revoke all on function public.ai_match_region_scope_v2(text, text) from public;
revoke all on function public.ai_match_region_scope_v2(text, text) from anon;
grant execute on function public.ai_match_region_scope_v2(text, text) to authenticated;
grant execute on function public.ai_match_region_scope_v2(text, text) to service_role;

-- CONCURRENTLY on purpose (jobs_v3 is large and continuously written); these
-- statements must stay outside a transaction.
create index concurrently if not exists jobs_v3_active_market_created_v2_idx
  on public.jobs_v3 (
    public.ai_match_region_scope_v2(region::text, country_code::text),
    created_at desc,
    id desc
  )
  where is_active;

create index concurrently if not exists jobs_v3_active_market_direction_v2_idx
  on public.jobs_v3 (
    public.ai_match_region_scope_v2(region::text, country_code::text),
    direction,
    created_at desc,
    id desc
  )
  where is_active;

begin;

-- ---------------------------------------------------------------------------
-- 2. v8_light: identical 0194 body; A1/B1 scope predicate uses the v2 helper.
--    Static SQL only (no EXECUTE) so each branch keeps its cached plan.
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
            and public.ai_match_region_scope_v2(v.region::text, v.country_code::text) = ss.scope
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
          and public.ai_match_region_scope_v2(v.region::text, v.country_code::text) = ss.scope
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
  'AI-match candidate retrieval v8 light (0194/0195): same 6000-cap pool as v8 but NO description/requirements projection (TOAST-free); returns id/title/company/region/direction/job_type/experience_min_years/lexical_score/created_at/description_length. Caller hydrates bodies for Top-N separately. 0195: region scope via ai_match_region_scope_v2, so country_code=CN rows resolve to scope china.';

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
