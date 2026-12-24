-- rollback_0203_jobs_effective_posted_and_city_views.sql
--
-- Reverts 0203 indexes. Views retain appended columns safely (additive) or can
-- be dropped and recreated from 0201_company_quality_tier_ranking.sql if needed.

drop index if exists public.idx_jobs_v3_active_tier_eff_posted;
drop index if exists public.idx_jobs_v3_active_tier_country_eff_posted;
drop index if exists public.idx_jobs_v3_active_eff_posted;
drop index if exists public.idx_jobs_v3_search_eff_posted;
drop index if exists public.idx_jobs_v3_active_salary_annual_tier;

notify pgrst, 'reload schema';
