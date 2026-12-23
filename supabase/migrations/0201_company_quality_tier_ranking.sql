-- 0201_company_quality_tier_ranking.sql
--
-- Stage U3-1 & U3-2: Zero-AI Objective Employer Quality Tiering (S/A/B/C) +
-- Quality-Weighted Fresh Default Browse Ranking.
--
-- Changes (100% additive & idempotent):
--   1. `public.companies`: add nullable `quality_tier` ('S'|'A'|'B'|'C'),
--      `quality_score` (0..100), `quality_signals` (jsonb), `quality_updated_at`.
--   2. `public.jobs_v3`: add `company_tier_rank` (smallint NOT NULL DEFAULT 1;
--      3=S, 2=A, 1=B, 0=C) synced automatically by `set_job_company_id()`.
--   3. Append `v.company_tier_rank` to `public.jobs_listing_v3` and
--      `public.jobs_search_v1` via CREATE OR REPLACE VIEW (zero drop).
--   4. Add partial covering indexes so default browse & country-filtered
--      S/A-first queries execute via fast Index Scan without full-table sort.
--
-- Rollback: `supabase/migrations/rollback_0201_company_quality_tier_ranking.sql`

alter table public.companies
  add column if not exists quality_tier text,
  add column if not exists quality_score smallint,
  add column if not exists quality_signals jsonb,
  add column if not exists quality_updated_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.companies'::regclass
      and conname = 'companies_quality_tier_check'
  ) then
    alter table public.companies
      add constraint companies_quality_tier_check
      check (quality_tier is null or quality_tier in ('S', 'A', 'B', 'C'));
  end if;
end $$;

alter table public.jobs_v3
  add column if not exists company_tier_rank smallint not null default 1;

create or replace function public.company_quality_tier_to_rank(tier text)
returns smallint
language sql
immutable
parallel safe
as $$
  select case upper(coalesce(btrim(tier), ''))
    when 'S' then 3::smallint
    when 'A' then 2::smallint
    when 'B' then 1::smallint
    when 'C' then 0::smallint
    else 1::smallint
  end;
$$;

create or replace function public.set_job_company_id()
returns trigger
language plpgsql
as $$
declare
  v_company_id bigint;
  v_tier text;
begin
  if new.company is null then
    new.company_id := null;
    new.company_tier_rank := 1;
    return new;
  end if;
  select c.id, c.quality_tier into v_company_id, v_tier
  from public.companies c
  where lower(btrim(c.name)) = lower(btrim(new.company))
  limit 1;
  new.company_id := v_company_id;
  new.company_tier_rank := public.company_quality_tier_to_rank(v_tier);
  return new;
end;
$$;

-- Append `v.company_tier_rank` to `public.jobs_listing_v3` (no reorder, safe replace)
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
  v.company_tier_rank
from public.jobs_v3 v;

-- Append `v.company_tier_rank` to `public.jobs_search_v1` (no reorder, safe replace)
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
  v.company_tier_rank
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_listing_v3 to anon, authenticated;
grant select on public.jobs_search_v1 to anon, authenticated;

create index if not exists idx_jobs_v3_active_tier_posted
  on public.jobs_v3 (company_tier_rank desc, posted_at desc nulls last, updated_at desc nulls last, id desc)
  where is_active = true and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_active_tier_country_posted
  on public.jobs_v3 (country_code, company_tier_rank desc, posted_at desc nulls last, id desc)
  where is_active = true and (is_closed is null or is_closed = false);

create index if not exists idx_companies_quality_tier
  on public.companies (quality_tier, quality_score desc nulls last);

notify pgrst, 'reload schema';
