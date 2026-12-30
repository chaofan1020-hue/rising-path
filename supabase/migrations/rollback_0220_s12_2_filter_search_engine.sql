-- rollback_0220_s12_2_filter_search_engine.sql
--
-- Reverts 0220_s12_2_filter_search_engine.sql cleanly without touching any raw
-- columns or job lifecycle columns.

drop trigger if exists zz_jobs_v3_sync_s12_filter_fields on public.jobs_v3;
drop function if exists public.jobs_v3_sync_s12_filter_fields();
drop function if exists public.backfill_jobs_s12_2_batch(bigint, bigint);
drop function if exists public.refresh_company_sponsorship_flags();

drop index if exists public.idx_jobs_v3_active_sponsor_supported_tier;
drop index if exists public.idx_jobs_v3_active_sponsor_country_tier;
drop index if exists public.idx_jobs_v3_active_sponsor_programs_gin;
drop index if exists public.idx_jobs_v3_active_salary_usd_max;
drop index if exists public.idx_jobs_v3_active_eff_salary_usd_max;
drop index if exists public.idx_jobs_v3_active_exp_band_v2;
drop index if exists public.idx_jobs_v3_active_workplace_mode_v2;

-- Restore 0219 jobs_search_v1 (90 columns)
drop view if exists public.jobs_search_v1;

create or replace function public.job_experience_band(years numeric)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when years is null then 'unknown'
    when years < 1 then '0-1'
    when years < 3 then '2'
    when years < 5 then '3-4'
    when years < 8 then '5-7'
    else '8+'
  end;
$fn$;

create or replace function public.job_workplace_mode(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when lower(raw) ~ 'remote|work from home|wfh|home[- ]based' then 'remote'
    when lower(raw) ~ 'hybrid' then 'hybrid'
    when lower(raw) ~ 'on[ -]?site|in[ -]?office|in office|office' then 'onsite'
    else 'unknown'
  end;
$fn$;

create or replace view public.jobs_search_v1 as
select
  v.id, v.title, v.company, v.company_config_id, v.region, v.direction, v.audience,
  v.job_type, v.description, v.overview, v.responsibilities, v.requirements, v.nice_to_have,
  v.salary_range, v.job_url, v.source_url, v.sponsorship, v.is_active, v.is_closed,
  v.last_verified_at, v.created_at, v.updated_at, v.source_system, v.external_job_id,
  v.valid_through, v.missing_from_feed_at, v.missing_feed_checks, v.last_link_checked_at,
  v.last_link_status, v.link_check_failures, v.ai_match_search, v.experience_requirement,
  v.employment_type, v.workplace_type, v.deadline_source, v.salary_source, v.location_source,
  v.field_evidence, v.employment_category, v.experience_min_years, v.experience_max_years,
  v.experience_text, v.deadline_time_zone, v.posted_at, v.matches_target_region, v.source_key,
  v.first_seen_at, v.last_seen_at, v.detail_fetched_at, v.display_status, v.source_tier,
  v.dedupe_group_id, v.apply_url, v.source_updated_at, v.snapshot_id, v.is_list_only,
  v.lane, v.closure_evidence, v.canonical_job_id, v.country_code, v.continent,
  v.requirements_structured, v.requirements_structured_at, v.requirements_parser_version,
  coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text)) as employment_kind,
  public.job_workplace_mode(v.workplace_type::text) as workplace_mode,
  public.job_experience_band(v.experience_min_years) as experience_band,
  public.job_has_salary(v.salary_range::text) as has_salary,
  v.job_function, v.job_function_confidence, v.salary_min, v.salary_max, v.salary_currency,
  v.salary_period, v.salary_annual_min, v.salary_annual_max, v.salary_period_guessed,
  v.salary_period_inferred, v.salary_currency_inferred,
  coalesce(v.direction_code, public.job_direction_code(v.direction::text)) as direction_code,
  coalesce(v.direction_origin,
    case when public.job_direction_code(v.direction::text) = 'unknown'::text then 'unknown'::text else 'rule'::text end) as direction_origin,
  v.direction_confidence, v.company_tier_rank, v.city,
  coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at,
  public.job_facet_skills_lower(v.requirements_structured) as skill_tags,
  public.job_facet_perks(v.requirements_structured) as perk_tags,
  public.job_facet_lang_tags(v.requirements_structured) as language_tags,
  public.job_cohort_tags(v.title::text, coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text))) as cohort_tags,
  v.specialty_domain,
  v.specialty_tags
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

drop function if exists public.job_experience_band(numeric, text);
drop function if exists public.job_workplace_mode(text, text);
drop function if exists public.job_salary_to_usd(numeric, text);
drop function if exists public.job_currency_is_local(text, text);

create or replace view public.company_job_volume as
select
  lower(btrim(company::text)) as name_key,
  min(btrim(company::text)) as name,
  count(*)::integer as active_jobs
from public.jobs_v3
where is_active
group by lower(btrim(company::text));

grant select on public.company_job_volume to anon, authenticated, service_role;

alter table public.jobs_v3
  drop column if exists salary_usd_min,
  drop column if exists salary_usd_max,
  drop column if exists est_salary_usd_min,
  drop column if exists est_salary_usd_max,
  drop column if exists eff_salary_usd_min,
  drop column if exists eff_salary_usd_max,
  drop column if exists sponsor_supported,
  drop column if exists sponsor_programs,
  drop column if exists country_codes;

alter table public.companies
  drop column if exists sponsor_countries,
  drop column if exists sponsor_programs;

notify pgrst, 'reload schema';
