-- 0169: repoint the remaining public.jobs readers at jobs_v3.
--
-- 0164/0165 archived and dropped public.jobs, but three aggregates still read
-- it, so they now raise 42P01 at call time:
--
--   * get_interview_company_catalog  -> /api/interview/jobs returns 500, the
--     mock-interview company picker is empty
--   * get_admin_job_sync_company_counts -> admin 同步 tab throws
--     "读取岗位公司数量失败"
--   * list_active_company_options    -> /api/jobs/companies silently falls back
--     to a 10k-row scan, so the company filter shows undercounted job numbers
--
-- jobs_v3 exposes the same columns these queries use (company, job_url, region,
-- is_active, matches_target_region, source_system), so only the source table
-- changes. The function bodies and signatures are otherwise untouched.

begin;

create or replace function public.get_interview_company_catalog(p_region_patterns text[])
 returns table(company text)
 language sql
 stable
 set search_path to 'public'
as $function$
  select distinct (btrim(j.company) collate "C") as company
  from public.jobs_v3 j
  where j.is_active = true
    and nullif(btrim(j.company), '') is not null
    and j.region ilike any(p_region_patterns)
  order by 1;
$function$;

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

create or replace function public.list_active_company_options()
 returns table(company_name text, job_url text, job_count bigint, logo_url text)
 language sql
 stable
 set search_path to 'public'
as $function$
  select
    jobs.company::text as company_name,
    max(jobs.job_url)::text as job_url,
    count(*)::bigint as job_count,
    coalesce(max(logos.logo_url), max(config.logo_url))::text as logo_url
  from public.jobs_v3 as jobs
  left join public.company_logos as logos
    on logos.company_name = jobs.company
  left join public.company_config as config
    on config.company_name = jobs.company
   and config.is_active = true
  where jobs.is_active = true
    and jobs.matches_target_region
    and nullif(trim(jobs.company), '') is not null
  group by jobs.company
  order by count(*) desc, jobs.company asc;
$function$;

notify pgrst, 'reload schema';

commit;
