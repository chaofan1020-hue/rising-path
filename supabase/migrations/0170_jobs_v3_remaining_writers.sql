-- 0170: repoint the last public.jobs writers at jobs_v3.
--
-- After 0164/0165 archived and dropped public.jobs, four functions still
-- referenced it at runtime:
--
--   * finalize_job_feed_reconcile / _batch -> admin "完整对账" aborts with
--     "完成岗位全量对账失败: relation ""public.jobs"" does not exist", so the
--     full-pass reconcile never closes stale jobs
--   * review_job_submission -> approving a job submission inserts into the
--     dropped table and raises 42P01
--   * get_admin_overview -> dead code (nothing calls it) but rewritten here so
--     no function references the dropped table anymore
--
-- jobs_v3 carries every column these statements touch, including the NOT NULL
-- title/company/region/direction/audience that review_job_submission supplies,
-- and its triggers (search vector, country code, target-region flags) fill the
-- derived columns on insert exactly as they did for public.jobs.

begin;
CREATE OR REPLACE FUNCTION public.finalize_job_feed_reconcile(p_source_system text, p_started_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  missing_count integer := 0;
  closed_count integer := 0;
begin
  update public.job_sync_records as records
     set missing_from_feed_at = coalesce(records.missing_from_feed_at, now()),
         missing_feed_checks = records.missing_feed_checks + 1,
         updated_at = now()
    from public.jobs_v3 as jobs
   where jobs.id = records.job_id
     and records.source_system = p_source_system
     and jobs.is_active = true
     and (records.last_verified_at is null or records.last_verified_at < p_started_at);
  get diagnostics missing_count = row_count;

  update public.jobs_v3 as jobs
     set is_active = false,
         is_closed = true,
         updated_at = now()
    from public.job_sync_records as records
   where records.job_id = jobs.id
     and records.source_system = p_source_system
     and jobs.is_active = true
     and records.missing_feed_checks >= 2;
  get diagnostics closed_count = row_count;

  return jsonb_build_object('missing', missing_count, 'closed', closed_count);
end;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_job_feed_reconcile_batch(p_source_system text, p_started_at timestamp with time zone, p_batch_size integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  missing_count integer := 0;
  batch_size integer := greatest(1, least(coalesce(p_batch_size, 1000), 5000));
  remaining boolean := false;
begin
  with candidates as (
    select records.job_id
      from public.job_sync_records as records
      join public.jobs_v3 as jobs on jobs.id = records.job_id
     where records.source_system = p_source_system
       and jobs.is_active = true
       and (records.last_verified_at is null or records.last_verified_at < p_started_at)
       and (records.missing_from_feed_at is null or records.missing_from_feed_at < p_started_at)
     order by records.job_id
     limit batch_size
  )
  update public.job_sync_records as records
     set missing_from_feed_at = now(),
         missing_feed_checks = records.missing_feed_checks + 1,
         updated_at = now()
    from candidates
   where records.job_id = candidates.job_id;
  get diagnostics missing_count = row_count;

  select exists (
    select 1
      from public.job_sync_records as records
      join public.jobs_v3 as jobs on jobs.id = records.job_id
     where records.source_system = p_source_system
       and jobs.is_active = true
       and (records.last_verified_at is null or records.last_verified_at < p_started_at)
       and (records.missing_from_feed_at is null or records.missing_from_feed_at < p_started_at)
  ) into remaining;

  return jsonb_build_object('missing', missing_count, 'closed', 0, 'done', not remaining);
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_job_submission(p_submission_id integer, p_action text, p_notes text DEFAULT NULL::text)
 RETURNS TABLE(submission_id integer, submission_status text, job_id integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  submission public.job_submissions%rowtype;
  created_job_id integer := null;
  normalized_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if p_submission_id is null or p_submission_id <= 0 then
    raise exception '投稿 ID 无效' using errcode = '22023';
  end if;
  if p_action not in ('approve', 'reject') then
    raise exception '审核动作无效' using errcode = '22023';
  end if;

  select * into submission
  from public.job_submissions
  where id = p_submission_id
  for update;

  if not found then
    raise exception '岗位投稿不存在' using errcode = 'P0002';
  end if;
  if submission.status <> 'pending' then
    raise exception '该岗位投稿已处理，不能重复审核' using errcode = 'P0001';
  end if;

  if p_action = 'approve' then
    insert into public.jobs_v3 (
      title, company, region, direction, job_type, job_url,
      description, salary_range, experience_requirement, audience, is_active
    ) values (
      submission.title, submission.company,
      coalesce(nullif(btrim(submission.region), ''), '未标注'),
      coalesce(nullif(btrim(submission.direction), ''), '未标注'),
      submission.job_type, submission.job_url, submission.description,
      submission.salary_range, submission.experience_requirement, '留学生', true
    )
    returning id into created_job_id;
  end if;

  update public.job_submissions
  set status = case when p_action = 'approve' then 'approved' else 'rejected' end,
      reviewed_at = now(),
      notes = normalized_notes,
      updated_at = now()
  where id = submission.id;

  return query
  select
    submission.id,
    case when p_action = 'approve' then 'approved' else 'rejected' end,
    created_job_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_admin_overview(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with active_jobs as materialized (
    select region, direction, audience
    from public.jobs_v3
    where is_active = true
  ),
  app_status as materialized (
    select
      count(*) filter (where status = 'pending')::bigint as pending,
      count(*) filter (where status = 'filling')::bigint as filling,
      count(*) filter (where status in ('submitted', 'interview'))::bigint as submitted,
      count(*) filter (where status is null or status not in ('pending', 'filling', 'submitted', 'interview'))::bigint as closed
    from public.applications
  ),
  actions as (
    select 'job_submissions'::text as key, '待审核岗位投稿'::text as label,
      count(*)::bigint as count, 'warning'::text as severity,
      '/admin?tab=job-submissions'::text as href
    from public.job_submissions where status = 'pending'
    union all
    select 'resume_failures', '简历处理失败', count(*)::bigint, 'critical', '/admin?tab=resumes'
    from public.resumes where processing_status = 'failed'
    union all
    select 'feed_health', '岗位同步异常',
      case when exists (
        select 1 from public.job_sync_state
        where consecutive_failures > 0 or nullif(trim(coalesce(last_error, '')), '') is not null
      ) then 1 else 0 end::bigint,
      'critical', '/admin/job-rotation'
  )
  select jsonb_build_object(
    'generatedAt', now(),
    'metrics', jsonb_build_object(
      'activeJobs', (select count(*)::bigint from active_jobs),
      'totalUsers', (select count(*)::bigint from public.profiles),
      'totalResumes', (select count(*)::bigint from public.resumes),
      'totalApplications', (select count(*)::bigint from public.applications),
      'pendingApplications', (select pending from app_status),
      'fillingApplications', (select filling from app_status),
      'submittedApplications', (select submitted from app_status),
      'closedApplications', (select closed from app_status),
      'recentUsers', (select count(*)::bigint from public.profiles where created_at >= p_from and created_at < p_to),
      'recentResumes', (select count(*)::bigint from public.resumes where created_at >= p_from and created_at < p_to),
      'recentApplications', (select count(*)::bigint from public.applications where created_at >= p_from and created_at < p_to),
      'recentAiMatches', (select count(*)::bigint from public.ai_matches where created_at >= p_from and created_at < p_to)
    ),
    'distributions', jsonb_build_object(
      'jobsByRegion', coalesce((select jsonb_object_agg(value, total order by total desc, value) from (
        select coalesce(nullif(trim(region), ''), '未标注') as value, count(*)::bigint as total
        from active_jobs group by 1 order by total desc, value limit 12
      ) grouped), '{}'::jsonb),
      'jobsByDirection', coalesce((select jsonb_object_agg(value, total order by total desc, value) from (
        select coalesce(nullif(trim(direction), ''), '未标注') as value, count(*)::bigint as total
        from active_jobs group by 1 order by total desc, value limit 12
      ) grouped), '{}'::jsonb),
      'jobsByAudience', coalesce((select jsonb_object_agg(value, total order by total desc, value) from (
        select coalesce(nullif(trim(audience), ''), '未标注') as value, count(*)::bigint as total
        from active_jobs group by 1 order by total desc, value limit 12
      ) grouped), '{}'::jsonb)
    ),
    'actions', coalesce((select jsonb_agg(jsonb_build_object(
      'key', key, 'label', label, 'count', count, 'severity', severity, 'href', href
    ) order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end, key) from actions where count > 0), '[]'::jsonb)
  );
$function$;
notify pgrst, 'reload schema';

commit;
