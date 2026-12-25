-- rollback_0207_u7_2_faceted_filter_gin_indexes.sql
--
-- Reverts 0207 GIN & direction_code indexes. Appended columns on jobs_search_v1
-- are purely additive and harmless; if a full view revert is desired, drop the
-- view and re-run 0203_jobs_effective_posted_and_city_views.sql + 0197_refresh_job_facets_single_pass.sql.

drop index if exists public.idx_jobs_v3_active_skill_tags_gin;
drop index if exists public.idx_jobs_v3_active_perk_tags_gin;
drop index if exists public.idx_jobs_v3_active_lang_tags_gin;
drop index if exists public.idx_jobs_v3_active_cohort_tags_gin;
drop index if exists public.idx_jobs_v3_active_tier_direction_eff_posted;

notify pgrst, 'reload schema';
