-- 0176_jobs_search_view_derived.sql
--
-- STATUS: NOT APPLIED. Depends on 0175_derived_columns.sql.
--
-- jobs_search_v1 was created in 0174 with an explicit 68-column projection, so a
-- new column on jobs_v3 does NOT appear in it automatically. Without this rebuild
-- the backfilled values are invisible to PostgREST and the UI cannot use them.
--
-- Rebuilt once, not once per track: two rebuilds would mean whichever ran last
-- dropped the other's columns.
--
-- On production the 11 new columns are appended at the end and the first 68 are
-- byte-identical to 0174, so CREATE OR REPLACE would be legal. On a from-scratch
-- replay it is NOT: 0148 adds the production-only jobs columns (experience_requirement,
-- requirements_structured*) after the migration-created ones, so 0174's positional
-- projection and this one disagree in the middle and PostgreSQL raises
-- `cannot change name of view column "employment_type" to "experience_requirement"`.
-- Dropping first makes the rebuild order-independent, same approach as 0161
-- (`CREATE OR REPLACE VIEW cannot reorder: drop and re-create`).
--
-- Rollback: re-apply 0174's projection (the view without the 11 trailing columns).

drop view if exists public.jobs_search_v1;
create view public.jobs_search_v1 as
select
  v.id,
  v.title,
  v.company,
  v.company_config_id,
  v.region,
  v.direction,
  v.audience,
  v.job_type,
  v.description,
  v.overview,
  v.responsibilities,
  v.requirements,
  v.nice_to_have,
  v.salary_range,
  v.job_url,
  v.source_url,
  v.sponsorship,
  v.is_active,
  v.is_closed,
  v.last_verified_at,
  v.created_at,
  v.updated_at,
  v.source_system,
  v.external_job_id,
  v.valid_through,
  v.missing_from_feed_at,
  v.missing_feed_checks,
  v.last_link_checked_at,
  v.last_link_status,
  v.link_check_failures,
  v.ai_match_search,
  v.experience_requirement,
  v.employment_type,
  v.workplace_type,
  v.deadline_source,
  v.salary_source,
  v.location_source,
  v.field_evidence,
  v.employment_category,
  v.experience_min_years,
  v.experience_max_years,
  v.experience_text,
  v.deadline_time_zone,
  v.posted_at,
  v.matches_target_region,
  v.source_key,
  v.first_seen_at,
  v.last_seen_at,
  v.detail_fetched_at,
  v.display_status,
  v.source_tier,
  v.dedupe_group_id,
  v.apply_url,
  v.source_updated_at,
  v.snapshot_id,
  v.is_list_only,
  v.lane,
  v.closure_evidence,
  v.canonical_job_id,
  v.country_code,
  v.continent,
  v.requirements_structured,
  v.requirements_structured_at,
  v.requirements_parser_version,
  job_employment_kind(job_type::text) AS employment_kind,
  job_workplace_mode(workplace_type::text) AS workplace_mode,
  job_experience_band(experience_min_years) AS experience_band,
  job_has_salary(salary_range::text) AS has_salary,
  v.job_function,
  v.job_function_confidence,
  v.salary_min,
  v.salary_max,
  v.salary_currency,
  v.salary_period,
  v.salary_annual_min,
  v.salary_annual_max,
  v.salary_period_guessed,
  v.salary_period_inferred,
  v.salary_currency_inferred
from public.jobs_v3 v
where v.is_active
  and v.display_status::text = any (array['listed'::character varying, 'enriched'::character varying]::text[]);

-- CREATE OR REPLACE keeps existing grants; restating them is a no-op and makes
-- the intent explicit.
grant select on public.jobs_search_v1 to anon, authenticated, service_role;

notify pgrst, 'reload schema';
