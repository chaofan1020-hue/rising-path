-- ============================================================================
-- Rollback for 0189_ai_match_retrieval_v8.sql
--
-- What this file does, in order:
--   1. sanity-checks that v7 is still present (it is the live RPC and was never
--      touched by 0189 — if it is missing, stop and restore 0167 instead);
--   2. drops search_ai_match_candidates_v8;
--   3. drops the two indexes 0189 created (CONCURRENTLY, no write lock).
--
-- What this file deliberately does NOT do:
--   * it does not touch 0160 (the scope function is its own migration with its
--     own rollback, quoted at the bottom of 0160_job_region_scope_state_codes.sql);
--   * it does not touch public.jobs / jobs_v3 data;
--   * it does not re-add anything to the application. If
--     src/app/api/ai/match/route.ts was switched to v8, flip that string back
--     to 'search_ai_match_candidates_v7' and redeploy — the DB rollback alone
--     leaves the API calling a missing function.
--
-- Ordering: revert the application first, then run this file. Dropping an RPC
-- that the live API still calls returns a PostgREST 404 per request.
--
-- If 0160 is rolled back afterwards, every expression index on
-- ai_match_region_scope becomes stale in the other direction; rebuild them:
--   reindex index concurrently public.jobs_v3_active_market_created_idx;
--   reindex index concurrently public.jobs_v3_active_market_direction_idx;
--   (list them first:
--     select indexrelid::regclass from pg_index
--      where pg_get_indexdef(indexrelid) ilike '%ai_match_region_scope%';)
-- ============================================================================

set statement_timeout = '60s';

begin;

do $$
begin
  if to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null then
    raise exception 'rollback 0189: search_ai_match_candidates_v7 is missing — this database is not in the state 0189 was applied to (expected 0167). Restore 0167 before running this file.';
  end if;
  raise notice 'rollback 0189: v7 present, safe to drop v8';
end;
$$;

drop function if exists public.search_ai_match_candidates_v8(text[], text[], text[], integer);

commit;

-- Indexes last, outside the transaction: CONCURRENTLY cannot run inside one.
-- Keeping them is harmless (v7 does not use the direction column in its window,
-- but the planner may still use the leading scope column); dropping them is what
-- "back to the pre-0189 state" means.
set statement_timeout = 0;

drop index concurrently if exists public.jobs_v3_active_market_direction_idx;
drop index concurrently if exists public.jobs_v3_active_direction_created_idx;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Post-rollback verification (run manually; all read-only):
--
--   select to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null as v8_gone;
--   select to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is not null as v7_present;
--   select count(*) from pg_indexes
--    where schemaname = 'public' and indexname like '%market_direction%';  -- expect 0
--   -- and one live call through PostgREST:
--   curl -fsS -X POST "$SUPABASE_URL/rest/v1/rpc/search_ai_match_candidates_v7" \
--     -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
--     -H 'content-type: application/json' \
--     -d '{"p_terms":["software engineer"],"p_directions":["SDE"],"p_region_scopes":["us"],"p_limit":24}' \
--     | head -c 200
-- ---------------------------------------------------------------------------
