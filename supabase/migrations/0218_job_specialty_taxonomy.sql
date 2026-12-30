-- 0218_job_specialty_taxonomy.sql
--
-- Stage S9-1: High-precision two-level job specialty taxonomy (`tech` 14 tracks,
-- `finance` 9 tracks, `other` 6 collapsed lightweight business tracks).
--
-- Design:
--   1. Add nullable `specialty_domain text` and `specialty_tags text[]` to
--      `public.jobs_v3` (zero table rewrite, zero downtime, resumable backfill:
--      NULL = not yet classified, '{}' = classified as excluded/unclassified).
--   2. Append `specialty_domain` and `specialty_tags` at the end of
--      `public.jobs_search_v1` (zero drop, zero reorder).
--   3. Create lean partial GIN index on `specialty_tags` + btree index on
--      `specialty_domain` for active open rows.
--      NOTE: On live production, create the two indexes with
--      `CREATE INDEX CONCURRENTLY IF NOT EXISTS` outside a transaction so
--      live queries and collectors are never blocked.
--   4. Extend `public.refresh_job_facets()` to publish exact `specialty_domain`
--      and `specialty_track` counts into `public.job_facet_counts`.
--
-- Rollback: `supabase/migrations/rollback_0218_job_specialty_taxonomy.sql`

alter table public.jobs_v3
  add column if not exists specialty_domain text,
  add column if not exists specialty_tags text[];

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
  coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at,
  public.job_facet_skills_lower(v.requirements_structured) as skill_tags,
  public.job_facet_perks(v.requirements_structured) as perk_tags,
  public.job_facet_lang_tags(v.requirements_structured) as language_tags,
  public.job_cohort_tags(v.title::text, coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text))) as cohort_tags,
  v.specialty_domain,
  coalesce(v.specialty_tags, '{}'::text[]) as specialty_tags
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

create index if not exists idx_jobs_v3_active_specialty_tags_gin
  on public.jobs_v3 using gin (specialty_tags)
  where is_active = true
    and (is_closed is null or is_closed = false)
    and specialty_tags is not null
    and cardinality(specialty_tags) > 0;

create index if not exists idx_jobs_v3_active_tier_specialty_domain_eff_posted
  on public.jobs_v3 (
    specialty_domain,
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false)
    and specialty_domain is not null;

create or replace function public.refresh_job_facets()
returns void
language plpgsql
security definer
set search_path = public
set statement_timeout = '120s'
as $fn$
declare
  v_now timestamptz := now();
begin
  delete from public.job_facet_counts where true;

  with base as (
    select
      employment_kind::text as employment_kind,
      workplace_mode::text as workplace_mode,
      experience_band::text as experience_band,
      coalesce(country_code::text, 'unknown') as country,
      has_salary::text as has_salary,
      coalesce(sponsorship::text, 'unknown') as sponsorship,
      job_function::text as job_function,
      direction_code::text as direction_code,
      specialty_tags
    from public.jobs_search_v1
    where coalesce(is_closed, false) = false
  ),
  agg as (
    select
      case grouping(
        employment_kind,
        workplace_mode,
        experience_band,
        country,
        has_salary,
        sponsorship,
        job_function,
        direction_code
      )
        when 127 then 'employment_kind'
        when 191 then 'workplace_mode'
        when 223 then 'experience_band'
        when 239 then 'country'
        when 247 then 'has_salary'
        when 251 then 'sponsorship'
        when 253 then 'job_function'
        when 254 then 'direction_code'
      end as dimension,
      coalesce(
        employment_kind,
        workplace_mode,
        experience_band,
        country,
        has_salary,
        sponsorship,
        job_function,
        direction_code
      ) as value,
      count(*)::int as jobs
    from base
    group by grouping sets (
      (employment_kind),
      (workplace_mode),
      (experience_band),
      (country),
      (has_salary),
      (sponsorship),
      (job_function),
      (direction_code)
    )
  ),
  spec_tracks as (
    select
      'specialty_track'::text as dimension,
      tag as value,
      count(*)::int as jobs
    from base,
      unnest(base.specialty_tags) as tag
    where cardinality(base.specialty_tags) > 0
    group by tag
  ),
  spec_domains as (
    select 'specialty_domain'::text as dimension, 'tech'::text as value,
      count(*) filter (where specialty_tags && array[
        'cs_swe','cs_backend','cs_frontend','cs_fullstack','cs_mobile','cs_qa_sdet',
        'cs_ai_ml','cs_data_science','cs_data_eng','cs_data_analyst',
        'cs_infra_cloud','cs_security','cs_embedded_chip','cs_pm_design'
      ]::text[])::int as jobs
    from base
    union all
    select 'specialty_domain'::text, 'finance'::text,
      count(*) filter (where specialty_tags && array[
        'fin_ibd_cm','fin_pe_vc','fin_quant','fin_st_trading','fin_am_research',
        'fin_corp_fpa','fin_risk_actuary','fin_corp_banking','fin_acct_audit_tax'
      ]::text[])::int
    from base
    union all
    select 'specialty_domain'::text, 'other'::text,
      count(*) filter (where specialty_tags && array[
        'other_consulting','other_marketing','other_sales',
        'other_operations','other_legal','other_hr'
      ]::text[])::int
    from base
  )
  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select dimension, value, jobs, v_now
  from (
    select dimension, value, jobs from agg
    where dimension is not null
      and value is not null
      and not (dimension = 'job_function' and value = 'unknown')
      and not (dimension = 'direction_code' and value = 'unknown')
    union all
    select dimension, value, jobs from spec_tracks where jobs > 0
    union all
    select dimension, value, jobs from spec_domains where jobs > 0
  ) all_facets;
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

notify pgrst, 'reload schema';
