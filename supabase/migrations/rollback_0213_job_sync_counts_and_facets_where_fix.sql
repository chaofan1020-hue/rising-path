-- rollback_0213_job_sync_counts_and_facets_where_fix.sql
--
-- Restores the 0169 definition of `get_admin_job_sync_company_counts()` and
-- the 0207 definition of `refresh_job_facets()`.

create or replace function public.get_admin_job_sync_company_counts()
 returns table(company text, active_jobs bigint)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(nullif(btrim(company), ''), '未注明公司') as company,
         count(*)::bigint as active_jobs
    from public.jobs_v3
   where source_system = 'collector_feed'
     and is_active = true
   group by coalesce(nullif(btrim(company), ''), '未注明公司');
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
