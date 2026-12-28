-- 0213_job_sync_counts_and_facets_where_fix.sql
--
-- Stage A1-3:
-- 1. Fix `public.get_admin_job_sync_company_counts()` being truncated at
--    PostgREST's 1,000-row cap because it aggregated all 7,300+ companies in
--    arbitrary hash order instead of restricting to active tracked companies in
--    `public.job_company_sources`. Now returns every active tracked company
--    (including 0-job rows) ordered deterministically by active_jobs desc.
-- 2. Fix `public.refresh_job_facets()` failing under `pg_safeupdate` with
--    `DELETE requires a WHERE clause` by replacing the bare `DELETE` with
--    `DELETE FROM public.job_facet_counts WHERE true;`.
--
-- Rollback: `supabase/migrations/rollback_0213_job_sync_counts_and_facets_where_fix.sql`.

create or replace function public.get_admin_job_sync_company_counts()
 returns table(company text, active_jobs bigint)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with tracked as (
    select distinct btrim(company_name) as company_name,
           lower(btrim(company_name)) as company_key
      from public.job_company_sources
     where is_active = true
       and nullif(btrim(company_name), '') is not null
  ),
  counts as (
    select lower(btrim(company)) as company_key,
           count(*)::bigint as active_jobs
      from public.jobs_v3
     where source_system = 'collector_feed'
       and is_active = true
       and nullif(btrim(company), '') is not null
     group by lower(btrim(company))
  )
  select t.company_name as company,
         coalesce(c.active_jobs, 0)::bigint as active_jobs
    from tracked t
    left join counts c on c.company_key = t.company_key
   order by active_jobs desc, t.company_name asc;
$function$;

revoke all on function public.get_admin_job_sync_company_counts() from public;
grant execute on function public.get_admin_job_sync_company_counts() to service_role;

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

select public.refresh_job_facets();

notify pgrst, 'reload schema';
