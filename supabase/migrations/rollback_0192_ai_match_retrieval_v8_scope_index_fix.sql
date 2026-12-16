-- ============================================================================
-- Rollback for 0192_ai_match_retrieval_v8_scope_index_fix.sql
--
-- Restores the 0189 function body verbatim: the OR-guard form
--   `(ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)`
-- so the database goes back to exactly the state 0189 left behind.
--
-- This is a *body* rollback: signatures, output columns, grants, STABLE
-- SECURITY DEFINER and the 1200 cap are identical in both versions, so
-- `create or replace` keeps the same function OID and the existing grants.
-- Nothing else (indexes, jobs_v3, v7, the application) is touched.
--
-- WHEN NOT TO USE THIS
--   Only revert to the 0189 body if 0192 itself caused a regression. The 0189
--   body is 19–700x slower on the scope paths (62.7 ms / 308.8 ms vs 0.16 ms /
--   0.15 ms locally — see 0192 header); reverting a *performance* complaint with
--   this file makes the complaint true. If v8 must come out of service, use
--   rollback_0189_ai_match_retrieval_v8.sql instead (drops v8 + the two indexes)
--   and flip the application back to v7 first.
--
-- After running this file, re-run scripts/verify-ai-match-retrieval-v8-index.sql
-- §6: it is expected to FAIL on the 0189 body. That failure is the proof the
-- rollback worked, not a problem.
-- ============================================================================

set statement_timeout = '60s';

begin;

do $$
begin
  if to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null then
    raise exception 'rollback 0191: search_ai_match_candidates_v8 is missing — this database is not in the state 0191 was applied to (expected 0189). Nothing to restore onto; re-apply 0189 instead.';
  end if;
  if to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null then
    raise exception 'rollback 0191: search_ai_match_candidates_v7 is missing — expected 0167/0139 as the live RPC. Investigate before touching v8.';
  end if;
  raise notice 'rollback 0191: v7 and v8 present, restoring the 0189 body';
end;
$$;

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
  scope_list text[] := coalesce(p_region_scopes, array[]::text[]);
  direction_list text[] := coalesce(p_directions, array[]::text[]);
  query_value tsquery := websearch_to_tsquery('simple', array_to_string(term_list, ' OR '));
  -- v7 capped this at 300. The per-direction window equals the per-branch quota
  -- (see below), so the cap is also the widest window v8 can open. 1200 is the
  -- size that reproduces the best R-0.5 counterfactual row.
  result_limit integer := greatest(1, least(coalesce(p_limit, 200), 1200));
  scope_count integer := greatest(cardinality(scope_list), 1);
  direction_count integer := greatest(cardinality(direction_list), 1);
  per_scope_quota integer;
  per_branch_quota integer;
  scope_scan integer;
  branch_scan integer;
begin
  -- Quota arithmetic: split the requested size across scopes, then across
  -- directions, so a multi-market / multi-direction request stays bounded by
  -- p_limit instead of multiplying the TOAST reads (0139 made the same trade).
  -- Floor division can leave a few slots unused; the fill rule below spends them
  -- on whatever column is still short (e.g. Legal has only 3.5k rows in total).
  per_scope_quota := greatest(1, result_limit / scope_count);
  per_branch_quota := greatest(1, per_scope_quota / direction_count);
  -- Read at most twice the quota per branch: the first quota is kept (recency),
  -- the second half only supplies the fill for a branch that could not fill its
  -- own quota. With a single branch there is nothing to fill from, so the scan
  -- is exactly the quota and the LIMIT stops the index scan immediately.
  scope_scan := case when scope_count = 1 then per_scope_quota
                     else least(per_scope_quota * 2, 2400) end;
  branch_scan := case when scope_count * direction_count = 1 then per_branch_quota
                      else least(per_branch_quota * 2, 2400) end;

  if cardinality(direction_list) = 0 then
    ------------------------------------------------------------------------
    -- A. No direction requested: one index-ordered window per market.
    --    v7 semantics are kept on purpose (a global recency window); the only
    --    change is that the pool is capped by quota instead of by "1200 rows
    --    shared across scopes".
    ------------------------------------------------------------------------
    return query
    with scope_source as (
      -- One row per requested scope; a single NULL row when the caller passed no
      -- scope (that path filters on direction only, see the index note in §2.3
      -- of the fix plan).
      select s.scope as scope
      from unnest(case when cardinality(scope_list) = 0
                       then array[null::text]
                       else scope_list
                  end) as s(scope)
    ),
    pool as materialized (
      select j.id, ss.scope, j.direction, j.created_at
      from scope_source ss
      cross join lateral (
        select v.id, v.direction, v.created_at
        from public.jobs_v3 v
        where v.is_active = true
          and v.is_closed is not true
          and v.display_status in ('listed', 'enriched')
          and (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)
        -- jobs_v3_active_market_created_idx / jobs_v3_active_created_idx order.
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
  end if;

  --------------------------------------------------------------------------
  -- B. Directions requested: one index-ordered window per (scope, direction).
  --    The direction list is expanded into a relation and the LATERAL branch
  --    compares against a single value (`v.direction = ds.dir`). That is what
  --    keeps the branch index-ordered; see the header note about ANY(array).
  --------------------------------------------------------------------------
  return query
  with scope_source as (
    select s.scope as scope
    from unnest(case when cardinality(scope_list) = 0
                     then array[null::text]
                     else scope_list
                end) as s(scope)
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
        -- THE change #1: the window is per direction, not "all directions,
        -- newest N". Strict equality against the outer direction relation.
        and v.direction = ds.dir
        and (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)
      -- Matches jobs_v3_active_market_direction_idx (scope + direction) and
      -- jobs_v3_active_direction_created_idx (direction only), so this is an
      -- index-ordered scan with no Sort node.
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
    -- Membership is decided here and only here: recency inside the direction
    -- window. `fill_rank` keeps every branch's top quota first, then uses older
    -- rows of any branch to spend leftover slots. No score is involved (#3).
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
  -- Score only ranks the rows that already made the pool (#3).
  order by lexical_score desc, v.created_at desc, v.id desc;
end;
$$;

comment on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) is
  'AI-match candidate retrieval v8 (0189 body restored by rollback_0192): per-(scope,direction) recency window, score is pool-internal ordering only. NOTE: scope predicate is an OR guard, so it lands in Filter and the branch sorts — see 0192 header.';

revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to service_role;

commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Post-rollback verification (read-only):
--
--   -- the OR guard is back (position > 0 means the 0189 body is in place):
--   select position('is null or public.ai_match_region_scope' in
--                  lower(pg_get_functiondef('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure))) as or_guard_pos;
--
--   -- and v8 still calls: expect 240 rows for MKT/us
--   select count(*) from public.search_ai_match_candidates_v8(
--            '{}'::text[], '{MKT}'::text[], '{us}'::text[], 240);
-- ---------------------------------------------------------------------------
