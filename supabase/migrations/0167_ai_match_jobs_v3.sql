begin;

-- Restore the bounded AI-match RPC after the catalogue cutover. Keep the
-- deployed PostgREST signature and the per-market index-ordered candidate cap.
create or replace function public.search_ai_match_candidates_v7(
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
  scope_list text[] := coalesce(p_region_scopes, array[]::text[]);
  direction_list text[] := coalesce(p_directions, array[]::text[]);
  query_value tsquery := websearch_to_tsquery('simple', array_to_string(term_list, ' OR '));
  result_limit integer := greatest(1, least(coalesce(p_limit, 200), 300));
  pool_limit integer := greatest(result_limit * 5, 1200);
  -- Keep the total pool ≈ pool_limit regardless of how many scopes were requested:
  -- each LATERAL branch must still be able to fill result_limit on its own, but the
  -- union of branches must not multiply the TOAST reads by the scope count.
  per_scope_limit integer := greatest(result_limit, pool_limit / greatest(cardinality(scope_list), 1));
begin
  if cardinality(scope_list) = 0 then
    return query
    with pool as materialized (
      select j.id, j.ai_match_search, j.direction, j.created_at
      from public.jobs_v3 j
      where j.is_active = true
        and j.is_closed is not true
        and j.display_status in ('listed', 'enriched')
      order by j.created_at desc
      limit pool_limit
    ),
    scored as (
      select p.id,
             p.created_at,
             case when cardinality(direction_list) = 0 or p.direction = any(direction_list)
                  then 0 else 1 end as direction_rank,
             case when numnode(query_value) = 0 then 0::real
                  else ts_rank_cd(p.ai_match_search, query_value)::real
             end as score
      from pool p
    ),
    chosen as (
      select s.id, s.score, s.created_at
      from scored s
      order by s.direction_rank, s.score desc, s.created_at desc
      limit result_limit
    )
    select jobs.id, jobs.title::text, jobs.company::text, jobs.region::text,
           jobs.direction::text, jobs.description, jobs.requirements,
           c.score, jobs.created_at
    from chosen c
    join public.jobs_v3 jobs on jobs.id = c.id
    order by c.score desc, c.created_at desc;
    return;
  end if;

  return query
  with pool as materialized (
    select j.id, j.ai_match_search, j.direction, j.created_at
    from unnest(scope_list) as sc(scope)
    cross join lateral (
      select jobs.id, jobs.ai_match_search, jobs.direction, jobs.created_at
      from public.jobs_v3 as jobs
      where jobs.is_active = true
        and jobs.is_closed is not true
        and jobs.display_status in ('listed', 'enriched')
        and public.ai_match_region_scope(jobs.region::text) = sc.scope
      order by jobs.created_at desc
      limit per_scope_limit
    ) as j
  ),
  scored as (
    select p.id,
           p.created_at,
           case when cardinality(direction_list) = 0 or p.direction = any(direction_list)
                then 0 else 1 end as direction_rank,
           case when numnode(query_value) = 0 then 0::real
                else ts_rank_cd(p.ai_match_search, query_value)::real
           end as score
    from pool p
  ),
  chosen as (
    select s.id, s.score, s.created_at
    from scored s
    order by s.direction_rank, s.score desc, s.created_at desc
    limit result_limit
  )
  select jobs.id, jobs.title::text, jobs.company::text, jobs.region::text,
         jobs.direction::text, jobs.description, jobs.requirements,
         c.score, jobs.created_at
  from chosen c
  join public.jobs_v3 jobs on jobs.id = c.id
  order by c.score desc, c.created_at desc;
end;
$$;

revoke all on function public.search_ai_match_candidates_v7(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v7(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v7(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v7(text[], text[], text[], integer) to service_role;

notify pgrst, 'reload schema';

commit;
