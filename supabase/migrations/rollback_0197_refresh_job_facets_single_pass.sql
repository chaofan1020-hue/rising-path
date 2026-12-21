-- rollback_0197_refresh_job_facets_single_pass.sql
-- Restores the 0177 multi-pass definition of `public.refresh_job_facets()`.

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

  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'job_function', job_function, count(*)::int, now()
  from public.jobs_search_v1
  where job_function is not null and job_function <> 'unknown'
  group by 1, 2;

  update public.job_facet_counts set refreshed_at = now();
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

notify pgrst, 'reload schema';
