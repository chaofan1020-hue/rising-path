-- 0177_facets_job_function.sql
--
-- STATUS: NOT APPLIED (written 2026-12-04, ready to run after the job_function
--         backfill finishes).
--
-- Adds the `job_function` dimension to the precomputed facet counts, so the rail
-- can show "工程 366 / 运营 129 / …" without counting 517k rows per request.
--
-- Why a separate migration instead of editing 0173: 0173 is already applied, and a
-- migration that has run once should not be rewritten — otherwise two databases at
-- the same "version" have different function bodies.
--
-- `unknown` rows are excluded: it is ~38% of the catalogue, it is not a user
-- intent, and showing it in the rail would invite filtering into it by accident.
--
-- Rollback:
--   delete from public.job_facet_counts where dimension = 'job_function';
--   then re-apply the body from 0173 (without the last insert).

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

  -- New in 0177.
  insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
  select 'job_function', job_function, count(*)::int, now()
  from public.jobs_search_v1
  where job_function is not null and job_function <> 'unknown'
  group by 1, 2;

  update public.job_facet_counts set refreshed_at = now();
end;
$fn$;

grant execute on function public.refresh_job_facets() to service_role;

-- Populate immediately; on 517k rows this is a single pass per dimension.
select public.refresh_job_facets();

notify pgrst, 'reload schema';
