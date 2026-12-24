-- 0203_jobs_effective_posted_and_city_views.sql
--
-- Stage U5-1 & U5-2:
--   1. Append `v.city` and `coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at`
--      to `public.jobs_listing_v3` and `public.jobs_search_v1` (zero drop, zero reorder).
--      Keeps `posted_at` 100% strictly official-only (no fabricated dates), while ensuring
--      S-tier employers whose official APIs omit `date_posted` (Google, TikTok, Goldman Sachs,
--      UBS, McKinsey, etc.) remain visible under recency sort & `?posted=` windows using their
--      real `first_seen_at` discovery timestamp.
--   2. Add covering partial indexes on `effective_posted_at` and `salary_annual_min` so
--      recency sorting, `?posted=24h|3d|7d|30d`, and `?salary_min=&salary_max=` execute via
--      fast Index Scan on 620k+ rows.
--
-- Rollback: `supabase/migrations/rollback_0203_jobs_effective_posted_and_city_views.sql`

create or replace view public.jobs_listing_v3 as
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
  public.ai_match_region_scope(v.region::text) as region_market,
  case
    when public.ai_match_region_scope(v.region::text) = any (array['us'::text, 'canada'::text])
      then 'north_america'::text
    else public.ai_match_region_scope(v.region::text)
  end as region_group,
  v.company_tier_rank,
  v.city,
  coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at
from public.jobs_v3 v;

create or replace view public.jobs_search_v1 as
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
  coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text)) as employment_kind,
  public.job_workplace_mode(v.workplace_type::text) as workplace_mode,
  public.job_experience_band(v.experience_min_years) as experience_band,
  public.job_has_salary(v.salary_range::text) as has_salary,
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
  v.salary_currency_inferred,
  coalesce(v.direction_code, public.job_direction_code(v.direction::text)) as direction_code,
  coalesce(v.direction_origin,
    case
      when public.job_direction_code(v.direction::text) = 'unknown'::text then 'unknown'::text
      else 'rule'::text
    end) as direction_origin,
  v.direction_confidence,
  v.company_tier_rank,
  v.city,
  coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_listing_v3 to anon, authenticated, service_role;
grant select on public.jobs_search_v1 to anon, authenticated, service_role;

create index if not exists idx_jobs_v3_active_tier_eff_posted
  on public.jobs_v3 (company_tier_rank desc, coalesce(posted_at, first_seen_at, created_at) desc, id desc)
  where is_active = true and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_active_tier_country_eff_posted
  on public.jobs_v3 (country_code, company_tier_rank desc, coalesce(posted_at, first_seen_at, created_at) desc, id desc)
  where is_active = true and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_active_eff_posted
  on public.jobs_v3 (coalesce(posted_at, first_seen_at, created_at) desc, id desc)
  where is_active = true and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_search_eff_posted
  on public.jobs_v3 (coalesce(posted_at, first_seen_at, created_at) desc, id desc)
  where is_active;

create index if not exists idx_jobs_v3_active_salary_annual_tier
  on public.jobs_v3 (salary_annual_min, company_tier_rank desc, id desc)
  where is_active = true and (is_closed is null or is_closed = false) and salary_annual_min is not null;

notify pgrst, 'reload schema';
