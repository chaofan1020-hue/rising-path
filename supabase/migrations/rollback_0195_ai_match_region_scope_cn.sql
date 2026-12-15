-- ============================================================================
-- Rollback for 0195_ai_match_region_scope_cn.sql
--
-- Restores the 0194 search_ai_match_candidates_v8_light body (old scope
-- predicate), drops the two v2 expression indexes and then the helper function.
-- Order matters: the indexes depend on ai_match_region_scope_v2, and the old
-- function body does not. Run outside a transaction for the CONCURRENTLY drops.
-- ============================================================================

set statement_timeout = '60s';

begin;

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

commit;

drop index concurrently if exists public.jobs_v3_active_market_created_v2_idx;
drop index concurrently if exists public.jobs_v3_active_market_direction_v2_idx;

drop function if exists public.ai_match_region_scope_v2(text, text);

notify pgrst, 'reload schema';
