-- ============================================================================
-- 0189 · AI-match retrieval v8 — per-direction windowing, score no longer
--        decides pool membership, and the index that keeps it index-ordered.
--
-- Fixes R-0.5 §8 P0 items 1 and 3 (docs/ai-match-retrieval-gap.md), re-verified
-- against the live self-hosted catalogue (public.jobs_v3) on 2026-12-14:
--
--   jobs_v3              711,129 rows / 567,646 active+open (listed|enriched)
--   US active            288,109      (uk 25,267 / canada 14,157 / sg 7,124)
--   newest 1200 US rows  2026-12-11 23:08Z → 2026-12-14 05:17Z  (= 2.6 days)
--   their direction mix  Finance 667 | SDE 305 | Consulting 50 | ML/AI 45 |
--                        PM 38 | Data 38 | Risk 27 | MKT 21 | Legal 5 ...
--   jobs_v3 size         15 GB total (heap 1.58 GB, TOAST ≈ 11 GB, GIN 1.2 GB)
--
-- So the mechanism R-0.5 measured on the retired cloud DB reproduces here:
-- a 1200-row *all-direction* recency window is 55 % Finance, and a Marketing
-- profile can only ever see 21 of its own postings, no matter what it asks for.
--
-- What v8 changes (three things, one each):
--
--   1. The window unit is (scope, direction), not (scope, all directions).
--      The direction list is expanded into its own relation and each LATERAL
--      branch carries a single `direction = <that value>` equality, so it walks
--      jobs_v3_active_market_direction_idx in created_at DESC order and the
--      LIMIT is satisfied by an index-ordered scan instead of by sorting or by
--      walking 34k rows. 0139 removed the direction filter because a narrow
--      direction could not fill LIMIT from a plain index; the fix is the index,
--      not dropping the filter.
--      (Do not "simplify" this back to `direction = any(p_directions)`:
--      PostgreSQL 17 does not derive pathkeys from a ScalarArrayOpExpr, so the
--      planner adds a top-N Sort on top of the index scan and reads every
--      matching row — measured locally: 30,000 rows read instead of 480.)
--   2. Score no longer decides who is in the pool. Rows enter the pool by
--      recency only; ts_rank_cd is evaluated *after* the pool is chosen and
--      only orders the rows that already made it. (On the retired DB, 125/240
--      P1 rows and 226/240 P5 rows had lexical score 0 — the pool boundary was
--      a recency cut inside the zero-score group, i.e. keyword coverage was
--      silently gating membership.)
--   3. p_limit may now go up to 1200 (v7 capped at 300). The per-direction
--      window size *is* the per-branch quota; asking for 1200 is what turns
--      "newest 240 in direction" (R-0.5 counterfactual: P1 10/30, P5 29/30)
--      into "newest 1200 in direction" (P1 24/30, P5 30/30). Raising it is an
--      application decision (MATCH_RETRIEVAL_LIMIT) because the downstream
--      scorer then sees more candidates; v8 only makes it possible.
--
-- Ordering contract (unchanged): returns the same 9 columns, same argument
-- list, STABLE SECURITY DEFINER, grants to authenticated + service_role. The
-- function is a *new* name (…_v8) so v7 stays deployed and untouched: the
-- application flips by changing one string in src/app/api/ai/match/route.ts,
-- and the rollback is simply "flip back / drop v8".
--
-- DEPENDENCY ORDER (read before applying):
--   a. 0160 (state-code scope function) must be applied *before* this index is
--      built, or the expression index is built with the pre-0160 classifier and
--      becomes stale the moment 0160 lands. PostgreSQL does NOT rebuild an
--      expression index when the function body changes — see the long note at
--      the index section below.
--   b. Production migration ledger stops at 0167 (verified 2026-12-14), so
--      0168–0188 are unapplied. Apply this file directly with psql (or
--      `pnpm db:migrate:admin --only=0189…`), do not run the whole backlog.
--
-- Rollback: supabase/migrations/rollback_0189_ai_match_retrieval_v8.sql
-- Verification: scripts/verify-ai-match-retrieval-v8-index.sql
-- ============================================================================

set statement_timeout = '60s';

begin;

-- ---------------------------------------------------------------------------
-- 0. Preconditions. Fail loudly on the objects v8 is written against; warn
--    (do not fail) when the 0160 scope function has not landed yet, because the
--    migration is also applied to scratch databases that only need 0189.
-- ---------------------------------------------------------------------------
do $$
declare
  scope_def text;
begin
  if to_regclass('public.jobs_v3') is null then
    raise exception '0189: public.jobs_v3 is missing — this migration targets the v3 catalogue, not public.jobs';
  end if;
  if to_regprocedure('public.ai_match_region_scope(text)') is null then
    raise exception '0189: public.ai_match_region_scope(text) is missing — apply 0041/0160 first';
  end if;
  if to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null then
    raise exception '0189: search_ai_match_candidates_v7 is missing — apply 0139/0167 first';
  end if;

  if (select p.provolatile
        from pg_proc p
       where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) <> 'i' then
    raise exception '0189: ai_match_region_scope is not IMMUTABLE — expression indexes cannot be created on it; use the materialised-column fallback documented in docs/ai-match-retrieval-fix-plan.md §2.3';
  end if;

  scope_def := lower(pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure));
  if position('ak|ct|dc' in scope_def) = 0 then
    raise warning '0189: ai_match_region_scope looks like the pre-0160 classifier (no US state codes). Build the index only after 0160 is applied and the region backfill has run; otherwise the index stores old scope values and must be REINDEXed.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The v8 retrieval function.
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
  'AI-match candidate retrieval v8: per-(scope,direction) recency window, score is pool-internal ordering only. Apply after 0160 + region backfill + index rebuild. Rollback: drop function; v7 remains the live path.';

revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from public;
revoke all on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) from anon;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to authenticated;
grant execute on function public.search_ai_match_candidates_v8(text[], text[], text[], integer) to service_role;

commit;

-- ---------------------------------------------------------------------------
-- 2. Indexes.
--
-- Expression-index judgement for ai_match_region_scope: it IS declared
-- IMMUTABLE (0041 line 20, 0160 line 33: `language sql immutable parallel safe`),
-- and production already carries six expression indexes on it
-- (jobs_v3_active_market_created_idx and friends, 0157) plus the older
-- jobs_active_ai_match_scope_direction_idx on public.jobs (0041). So this is a
-- proven pattern here, not a new bet. The real hazard is different: an
-- expression index is a *snapshot* of the function's output, and PostgreSQL
-- never invalidates it when the body changes. 0160 rewrites that body — every
-- index on ai_match_region_scope built before 0160 keeps the old scope values
-- and must be REINDEXed in the same change window. Query the dependants with:
--   select indexrelid::regclass, pg_get_indexdef(indexrelid)
--     from pg_index where pg_get_indexdef(indexrelid) ilike '%ai_match_region_scope%';
-- Fallback if the team will not accept that discipline: a stored column plus
-- trigger (or a generated column, which has the same immutability requirement)
-- and plain-column indexes — see docs/ai-match-retrieval-fix-plan.md §2.3.
--
-- CONCURRENTLY on purpose: jobs_v3 is 711k rows / 15 GB and the feed writes into
-- it continuously; a plain CREATE INDEX would hold a write-blocking SHARE lock
-- for the whole build. These statements are deliberately outside a transaction
-- (CREATE INDEX CONCURRENTLY cannot run inside one); both psql -f and
-- scripts/migrate-supabase.ts apply statements one by one, so that holds.
-- On a fresh restore from scratch the plain form would be faster; `if not
-- exists` makes either order a no-op.
-- ---------------------------------------------------------------------------

set statement_timeout = 0;

-- The index 0139 was missing. Leading scope, then direction, then the exact
-- ORDER BY of the LATERAL branch, so each direction stays index-ordered.
create index concurrently if not exists jobs_v3_active_market_direction_idx
  on public.jobs_v3 (
    public.ai_match_region_scope(region::text),
    direction,
    created_at desc,
    id desc
  )
  where is_active;

-- Path where the caller sends directions but no region scope (regionScopes is
-- empty until the resume has a region). Without this, that branch would use
-- jobs_v3_direction_active_idx (direction only) and sort.
create index concurrently if not exists jobs_v3_active_direction_created_idx
  on public.jobs_v3 (direction, created_at desc, id desc)
  where is_active;

-- Planner stats for the new index expressions; without this the first requests
-- after the build can fall back to the seq scan.
analyze public.jobs_v3;

notify pgrst, 'reload schema';
