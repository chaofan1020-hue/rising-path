-- 0175_derived_columns.sql
--
-- STATUS: NOT APPLIED. Waiting for approval of plan A (S6) and the S7 rollout in
--         docs/job-filter-s6-direction-dryrun.md and
--         docs/job-filter-s7-salary-dryrun.md.
--
-- Why one migration for both tracks: `jobs_search_v1` is rebuilt in 0176 with an
-- explicit column list. Two separate view rebuilds would mean whichever runs last
-- silently drops the other's columns, so both sets of columns are declared here
-- and 0176 rebuilds the view exactly once.
--
-- Every column is nullable and additive; nothing existing is altered, so applying
-- this file is harmless even if only one of the two backfills is ever run.
--
-- Rollback:
--   drop function if exists public.apply_job_function(jsonb);
--   drop function if exists public.apply_salary_parse(jsonb);
--   drop view if exists public.job_function_counts;
--   alter table public.jobs_v3
--     drop column if exists job_function,
--     drop column if exists job_function_confidence,
--     drop column if exists job_function_reason,
--     drop column if exists salary_min,
--     drop column if exists salary_max,
--     drop column if exists salary_currency,
--     drop column if exists salary_period,
--     drop column if exists salary_annual_min,
--     drop column if exists salary_annual_max,
--     drop column if exists salary_period_guessed,
--     drop column if exists salary_period_inferred,
--     drop column if exists salary_currency_inferred;

-- ---------------------------------------------------------------- S6: function
alter table public.jobs_v3
  add column if not exists job_function text,
  add column if not exists job_function_confidence text,
  add column if not exists job_function_reason text;

comment on column public.jobs_v3.job_function is
  'Title-derived function: engineering|data|product_design|marketing|sales|operations|healthcare|education|finance|legal|hr|trades|admin|unknown. unknown is a real answer, not a failure.';
comment on column public.jobs_v3.job_function_confidence is
  'high|medium|none - none means the title matched no rule.';
comment on column public.jobs_v3.job_function_reason is
  'Which keyword rule fired; kept so a misclassification can be traced without re-running the classifier.';

-- ~40% of rows are `unknown` and are never used to filter, so they stay out.
create index if not exists jobs_v3_job_function_idx
  on public.jobs_v3 (job_function)
  where job_function is not null and job_function <> 'unknown';

-- ---------------------------------------------------------------- S7: salary
alter table public.jobs_v3
  add column if not exists salary_min numeric,
  add column if not exists salary_max numeric,
  add column if not exists salary_currency text,
  add column if not exists salary_period text,
  add column if not exists salary_annual_min numeric,
  add column if not exists salary_annual_max numeric,
  -- Provenance, so the UI can stay silent about numbers it did not actually read:
  -- period_guessed  - no unit in the string, year was assumed
  -- period_inferred - hour was inferred from magnitude ("$21.00 - $30.00")
  -- currency_inferred - bare "$" mapped from country_code
  add column if not exists salary_period_guessed boolean,
  add column if not exists salary_period_inferred boolean,
  add column if not exists salary_currency_inferred boolean;

comment on column public.jobs_v3.salary_annual_min is
  'Numbers from salary_range normalised to per-year (hour x2080, day x260, week x52, biweek x26, month x12).';
comment on column public.jobs_v3.salary_period_guessed is
  'True when the source string stated no period and year was assumed.';
comment on column public.jobs_v3.salary_period_inferred is
  'True when hour was inferred from a small range with no unit.';
comment on column public.jobs_v3.salary_currency_inferred is
  'True when a bare "$" was mapped from country_code.';

-- Partial: only the ~13% of rows with a parseable salary enter the index.
create index if not exists jobs_v3_salary_annual_idx
  on public.jobs_v3 (salary_annual_min, salary_annual_max)
  where salary_annual_min is not null;

-- ---------------------------------------------------------------- batch writers
-- Deliberately UPDATE, not upsert: a partial-row upsert must satisfy every NOT
-- NULL constraint on insert, which is both slower and a way to touch columns the
-- backfill has no business touching.
create or replace function public.apply_job_function(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer;
begin
  update public.jobs_v3 as j
  set job_function = r ->> 'job_function',
      job_function_confidence = r ->> 'job_function_confidence',
      job_function_reason = nullif(r ->> 'job_function_reason', '')
  from jsonb_array_elements(rows) as r
  where j.id = (r ->> 'id')::bigint;

  get diagnostics updated = row_count;
  return updated;
end;
$$;

create or replace function public.apply_salary_parse(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer;
begin
  update public.jobs_v3 as j
  set salary_min = nullif(r ->> 'salary_min', '')::numeric,
      salary_max = nullif(r ->> 'salary_max', '')::numeric,
      salary_currency = nullif(r ->> 'salary_currency', ''),
      salary_period = nullif(r ->> 'salary_period', ''),
      salary_annual_min = nullif(r ->> 'salary_annual_min', '')::numeric,
      salary_annual_max = nullif(r ->> 'salary_annual_max', '')::numeric,
      salary_period_guessed = (r ->> 'salary_period_guessed')::boolean,
      salary_period_inferred = (r ->> 'salary_period_inferred')::boolean,
      salary_currency_inferred = (r ->> 'salary_currency_inferred')::boolean
  from jsonb_array_elements(rows) as r
  where j.id = (r ->> 'id')::bigint;

  get diagnostics updated = row_count;
  return updated;
end;
$$;

revoke all on function public.apply_job_function(jsonb) from public, anon, authenticated;
revoke all on function public.apply_salary_parse(jsonb) from public, anon, authenticated;
grant execute on function public.apply_job_function(jsonb) to service_role;
grant execute on function public.apply_salary_parse(jsonb) to service_role;

-- ---------------------------------------------------------------- acceptance view
create or replace view public.job_function_counts as
select job_function, job_function_confidence, count(*)::bigint as jobs
from public.jobs_v3
where is_active and display_status in ('listed', 'enriched')
group by 1, 2;

comment on view public.job_function_counts is
  'Distribution check for the 0175 backfill; not materialised.';
