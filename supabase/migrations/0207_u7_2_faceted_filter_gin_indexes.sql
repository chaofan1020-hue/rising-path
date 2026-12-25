-- 0207_u7_2_faceted_filter_gin_indexes.sql
--
-- Stage U7-2: Full-database server-side true filtering for Track (`direction_code`),
-- Skills (`skill_tags`), Perks (`perk_tags`), Spoken Languages (`language_tags`),
-- and Early-Career Cohorts (`cohort_tags`).
--
-- Design:
--   1. Four pure IMMUTABLE extractors over existing `jobs_v3` columns (zero table
--      rewrite, zero backfill required, automatically stays in sync on every write).
--   2. Append `skill_tags`, `perk_tags`, `language_tags`, and `cohort_tags` at the
--      end of `public.jobs_search_v1` (zero drop, zero reorder).
--   3. Lean partial functional GIN indexes (`WHERE is_active = true`) + a partial
--      covering btree index for non-unknown `direction_code` with quality-tier sort.
--      NOTE: In live production, apply the functions + view first, then build the
--      5 indexes with `CREATE INDEX CONCURRENTLY IF NOT EXISTS` outside a transaction
--      so live traffic and concurrent collectors are never blocked.
--   4. Extend `refresh_job_facets()` single-pass GROUPING SETS to include
--      `direction_code` counts (excluding `'unknown'`).
--
-- Rollback: `supabase/migrations/rollback_0207_u7_2_faceted_filter_gin_indexes.sql`

create or replace function public.job_facet_skills_lower(req jsonb)
returns text[]
language sql
immutable
as $$
  select coalesce(
    array(
      select distinct lower(trim(e))
      from jsonb_array_elements_text(
        case
          when req is not null
            and jsonb_typeof(req->'facets'->'skills') = 'array'
          then req->'facets'->'skills'
          else '[]'::jsonb
        end
      ) as e
      where trim(e) <> ''
    ),
    '{}'::text[]
  );
$$;

create or replace function public.job_facet_perks(req jsonb)
returns text[]
language sql
immutable
as $$
  select coalesce(
    array(
      select distinct lower(trim(e))
      from jsonb_array_elements_text(
        case
          when req is not null
            and jsonb_typeof(req->'facets'->'perks') = 'array'
          then req->'facets'->'perks'
          else '[]'::jsonb
        end
      ) as e
      where trim(e) <> ''
    ),
    '{}'::text[]
  );
$$;

create or replace function public.job_facet_lang_tags(req jsonb)
returns text[]
language sql
immutable
as $$
  select coalesce(
    array(
      select distinct tag
      from (
        select lower(trim(elem->>'code')) as tag
        from jsonb_array_elements(
          case
            when req is not null
              and jsonb_typeof(req->'facets'->'languages') = 'array'
            then req->'facets'->'languages'
            else '[]'::jsonb
          end
        ) as elem
        where coalesce(trim(elem->>'code'), '') <> ''
        union
        select 'english_only'::text as tag
        from jsonb_array_elements(
          case
            when req is not null
              and jsonb_typeof(req->'facets'->'languages') = 'array'
            then req->'facets'->'languages'
            else '[]'::jsonb
          end
        ) as elem
        where lower(coalesce(elem->>'level', '')) = 'english_only'
      ) t
      where tag is not null and tag <> ''
    ),
    '{}'::text[]
  );
$$;

create or replace function public.job_cohort_tags(p_title text, p_kind text)
returns text[]
language plpgsql
immutable
as $fn$
declare
  v_title text := coalesce(p_title, '');
  v_kind text := coalesce(p_kind, '');
  v_early boolean;
  v_year text;
  v_tags text[] := '{}'::text[];
  v_seasons text[] := '{}'::text[];
  v_season text;
begin
  if v_title = '' then
    return '{}'::text[];
  end if;

  v_early := v_kind in ('实习', '校招')
    or v_title ~* '\m(intern|internship|co-?op|new\s+grad|new\s+graduate|graduate\s+(program|scheme|role|analyst|engineer|trainee)|campus|early\s+career|off[- ]cycle|werkstudent|alternance|stage)\M';

  if v_title ~* '\mco-?op\M' then
    v_seasons := array_append(v_seasons, 'coop');
  end if;
  if v_title ~* '\moff[- ]cycle\M' then
    v_seasons := array_append(v_seasons, 'off_cycle');
  end if;

  if v_early or v_title ~* '\m(summer|fall|autumn|spring|winter)\s+(202[5-9]|intern|internship|analyst|associate|fellow|student|program)\M' then
    if v_title ~* '\msummer\M' then
      v_seasons := array_append(v_seasons, 'summer');
    end if;
    if v_title ~* '\m(fall|autumn)\M' then
      v_seasons := array_append(v_seasons, 'fall');
    end if;
    if v_title ~* '\mspring\M' then
      v_seasons := array_append(v_seasons, 'spring');
    end if;
    if v_title ~* '\mwinter\M' then
      v_seasons := array_append(v_seasons, 'winter');
    end if;
  end if;

  if v_early or cardinality(v_seasons) > 0 then
    v_year := substring(v_title from '\m(202[5-9])\M');
  end if;

  if v_year is not null then
    v_tags := array_append(v_tags, v_year);
  end if;

  foreach v_season in array v_seasons loop
    v_tags := array_append(v_tags, v_season);
    if v_year is not null then
      v_tags := array_append(v_tags, v_season || '_' || v_year);
    end if;
  end loop;

  return v_tags;
end;
$fn$;

grant execute on function public.job_facet_skills_lower(jsonb) to anon, authenticated, service_role;
grant execute on function public.job_facet_perks(jsonb) to anon, authenticated, service_role;
grant execute on function public.job_facet_lang_tags(jsonb) to anon, authenticated, service_role;
grant execute on function public.job_cohort_tags(text, text) to anon, authenticated, service_role;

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
  public.job_cohort_tags(v.title::text, coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text))) as cohort_tags
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

create index if not exists idx_jobs_v3_active_skill_tags_gin
  on public.jobs_v3 using gin (public.job_facet_skills_lower(requirements_structured))
  where is_active = true;

create index if not exists idx_jobs_v3_active_perk_tags_gin
  on public.jobs_v3 using gin (public.job_facet_perks(requirements_structured))
  where is_active = true;

create index if not exists idx_jobs_v3_active_lang_tags_gin
  on public.jobs_v3 using gin (public.job_facet_lang_tags(requirements_structured))
  where is_active = true;

create index if not exists idx_jobs_v3_active_cohort_tags_gin
  on public.jobs_v3 using gin (
    public.job_cohort_tags(title::text, coalesce(employment_kind, public.job_employment_kind(job_type::text)))
  )
  where is_active = true;

create index if not exists idx_jobs_v3_active_tier_direction_eff_posted
  on public.jobs_v3 (
    coalesce(direction_code, public.job_direction_code(direction::text)),
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false)
    and coalesce(direction_code, public.job_direction_code(direction::text)) <> 'unknown';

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
  delete from public.job_facet_counts;

  with base as (
    select
      employment_kind::text as employment_kind,
      workplace_mode::text as workplace_mode,
      experience_band::text as experience_band,
      coalesce(country_code::text, 'unknown') as country,
      has_salary::text as has_salary,
      coalesce(sponsorship::text, 'unknown') as sponsorship,
      job_function::text as job_function,
      direction_code::text as direction_code
    from public.jobs_search_v1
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
  )
  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select dimension, value, jobs, v_now
  from agg
  where dimension is not null
    and value is not null
    and not (dimension = 'job_function' and value = 'unknown')
    and not (dimension = 'direction_code' and value = 'unknown');
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

notify pgrst, 'reload schema';
