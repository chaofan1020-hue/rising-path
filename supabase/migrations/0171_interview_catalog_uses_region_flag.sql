-- 0171: make the interview company catalog fast.
--
-- get_interview_company_catalog filtered `region ILIKE ANY(p_region_patterns)`
-- with the 87 TARGET_REGION_KEYWORDS patterns. Postgres cannot index a leading
-- wildcard, so every request walked the jobs_v3 active slice and evaluated ~87
-- ILIKEes per row: 10.2 s for the distinct company list (EXPLAIN ANALYZE,
-- 2026-12-02). A GIN trigram index on region was built and measured first: it
-- still took 11.5 s (the bitmap recheck kept 262k rows and the heap sweep
-- dominated), so it was dropped again. The route caches for five minutes, which
-- meant the first visitor after each expiry paid ~8-10 s.
--
-- public.jobs_v3.matches_target_region is maintained by the
-- jobs_sync_matches_target_region trigger through job_region_matches_target(),
-- which is the same 87-keyword ILIKE list **or** ai_match_region_scope(region).
-- Reading the precomputed flag runs in 0.67 s and is what the job listing
-- company filter (list_active_company_options) already uses, so the picker
-- becomes consistent with the rest of the product instead of following a
-- narrower, keyword-only subset.
--
-- Behaviour note: the catalog returns 4 722 companies instead of 1 942 — the
-- extra 2 780 are companies whose region only ai_match_region_scope() maps into
-- the target scope. Verified by set comparison before applying (added 2 780,
-- lost 0).
--
-- The parameter stays in the signature because the app still sends it through
-- PostgREST; it just no longer has to be re-evaluated per row. Keep
-- job_region_matches_target() in sync with TARGET_REGION_KEYWORDS when the
-- region list changes.

begin;

create or replace function public.get_interview_company_catalog(p_region_patterns text[])
 returns table(company text)
 language sql
 stable
 set search_path to 'public'
as $function$
  select distinct (btrim(j.company) collate "C") as company
  from public.jobs_v3 j
  where j.is_active = true
    and j.matches_target_region
    and nullif(btrim(j.company), '') is not null
  order by 1;
$function$;

notify pgrst, 'reload schema';

commit;
