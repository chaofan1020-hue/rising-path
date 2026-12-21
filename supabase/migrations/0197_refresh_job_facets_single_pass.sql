-- 0197_refresh_job_facets_single_pass.sql
--
-- Unfreezes `public.job_facet_counts` (Q1-4 / E5).
--
-- Root cause of the 2026-12-04 freeze:
--   `0177_facets_job_function.sql` scanned `public.jobs_search_v1` (580k+ rows)
--   SEVEN separate times inside one `refresh_job_facets()` RPC call without
--   raising `statement_timeout`. Once the active catalogue grew past ~520k rows,
--   PostgREST's role timeout killed the 7-pass RPC on every sync/maintenance
--   cycle, leaving 5 of 6 filter dimensions stuck at 2026-12-04 (517,732).
--
-- Fix:
--   1. Set function-level `statement_timeout = '120s'` so PostgREST's short
--      default timeout cannot abort the background refresh.
--   2. Aggregate all 7 dimensions in ONE SINGLE SCAN of `public.jobs_search_v1`
--      using `GROUP BY GROUPING SETS (...)` (~6-7x faster, atomic within one
--      transaction so readers never observe an empty table).
--
-- Rollback: `supabase/migrations/rollback_0197_refresh_job_facets_single_pass.sql`.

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
      job_function::text as job_function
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
        job_function
      )
        when 63  then 'employment_kind'
        when 95  then 'workplace_mode'
        when 111 then 'experience_band'
        when 119 then 'country'
        when 123 then 'has_salary'
        when 125 then 'sponsorship'
        when 126 then 'job_function'
      end as dimension,
      coalesce(
        employment_kind,
        workplace_mode,
        experience_band,
        country,
        has_salary,
        sponsorship,
        job_function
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
      (job_function)
    )
  )
  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select dimension, value, jobs, v_now
  from agg
  where dimension is not null
    and value is not null
    and not (dimension = 'job_function' and value = 'unknown');
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

-- Refresh immediately on migration apply so all 7 dimensions unfreeze at once.
select public.refresh_job_facets();

notify pgrst, 'reload schema';
