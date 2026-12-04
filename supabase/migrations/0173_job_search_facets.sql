-- 0173: canonical filter facets for the job catalogue.
--
-- Why: `job_type`, `workplace_type` and `employment_type` still carry raw
-- upstream strings ("FULL_TIME", "part-time", "OnSite", "in-office", …), so
-- `jobs?job_type=实习` silently hides 27% of the catalogue and
-- `workplace_type=remote` matches only one spelling. Measurements and the
-- design rationale live in docs/job-filter-logic.md (2026-12-04).
--
-- Nothing here rewrites job rows. The canonical values are computed from the raw
-- columns by immutable functions, so the sync pipeline keeps writing exactly
-- what it writes today and the read path gains a stable vocabulary.

-- ---------------------------------------------------------------- vocabulary

create or replace function public.job_employment_kind(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when raw in ('实习', '校招', '社招') then raw
    when lower(raw) ~ 'intern|trainee|apprentice|working student' then '实习'
    when lower(raw) ~ 'part[ -]?time|teilzeit' then '兼职'
    when lower(raw) ~ 'contract|temporar|locum|freelance|1099|prn|seasonal|fixed[ -]?term' then '合同'
    when lower(raw) in ('ft', 'fte', 'regular', 'permanent', 'full time', 'fulltime', 'full-time', 'employee', 'regular employee')
      then '社招'
    when lower(raw) ~ 'full[ -]?time' then '社招'
    else 'unknown'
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

-- Bands are display-oriented, not analytic: they line up with what a student
-- actually narrows on (no experience / junior / mid / senior / staff+).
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

create or replace function public.job_has_salary(raw text)
returns boolean
language sql
immutable
parallel safe
as $fn$
  select raw is not null
     and btrim(raw) <> ''
     and raw !~* '^(competitive|negotiable|n/?a|tbd|doe|not (listed|specified|disclosed))$';
$fn$;

-- --------------------------------------------------------------- read model

create or replace view public.jobs_search_v1 as
select
  v.id,
  v.title,
  v.company,
  v.region,
  v.country_code,
  v.continent,
  v.direction,
  v.posted_at,
  v.first_seen_at,
  v.created_at,
  v.updated_at,
  v.salary_range,
  v.sponsorship,
  v.experience_min_years,
  v.experience_max_years,
  v.employment_type,
  v.workplace_type,
  v.is_active,
  v.display_status,
  v.matches_target_region,
  public.job_employment_kind(v.job_type) as employment_kind,
  public.job_workplace_mode(v.workplace_type) as workplace_mode,
  public.job_experience_band(v.experience_min_years) as experience_band,
  public.job_has_salary(v.salary_range) as has_salary
from public.jobs_v3 v
where v.is_active
  and v.display_status in ('listed', 'enriched');

grant select on public.jobs_search_v1 to anon, authenticated;

-- ------------------------------------------------------------ facet storage

-- Counts must not be recomputed per request: one GROUP BY over the active
-- catalogue costs ~200ms / 178k buffers (measured 2026-12-04). They are
-- refreshed on a schedule instead, and the list endpoint only ever reads them.
create table if not exists public.job_facet_counts (
  dimension text not null,
  value text not null,
  jobs integer not null,
  refreshed_at timestamptz not null default now(),
  primary key (dimension, value)
);

create or replace function public.refresh_job_facets()
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  delete from public.job_facet_counts;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'employment_kind', employment_kind, count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'workplace_mode', workplace_mode, count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'experience_band', experience_band, count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'country', coalesce(country_code::text, 'unknown'), count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'has_salary', has_salary::text, count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'sponsorship', coalesce(sponsorship, 'unknown'), count(*)::int, now()
  from public.jobs_search_v1 group by 1, 2;

  update public.job_facet_counts set refreshed_at = now();
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

-- --------------------------------------------------------------- indexes

-- Predicates are now equality on a stable vocabulary, so the planner can use
-- these instead of scanning 516k rows for `ilike '%remote%'`.
create index if not exists jobs_v3_active_kind_posted_idx
  on public.jobs_v3 (public.job_employment_kind(job_type), posted_at desc nulls last, id desc)
  where is_active;

create index if not exists jobs_v3_active_mode_posted_idx
  on public.jobs_v3 (public.job_workplace_mode(workplace_type), posted_at desc nulls last, id desc)
  where is_active;

create index if not exists jobs_v3_active_country_kind_posted_idx
  on public.jobs_v3 (country_code, public.job_employment_kind(job_type), posted_at desc nulls last, id desc)
  where is_active;

create index if not exists jobs_v3_active_band_posted_idx
  on public.jobs_v3 (public.job_experience_band(experience_min_years), posted_at desc nulls last, id desc)
  where is_active;

comment on table public.job_facet_counts is
  'Precomputed filter counts for the job list. Refresh with select refresh_job_facets() after a sync; never compute these inline per request.';
comment on view public.jobs_search_v1 is
  'Canonical filter vocabulary over jobs_v3 (see docs/job-filter-logic.md). Read-only projection; does not change the source rows.';
