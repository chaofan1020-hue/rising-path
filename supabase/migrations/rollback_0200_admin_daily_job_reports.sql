-- rollback_0200_admin_daily_job_reports.sql
BEGIN;

DROP INDEX IF EXISTS public.idx_admin_daily_job_report_runs_scheduled_day_uniq;
DROP INDEX IF EXISTS public.idx_admin_daily_job_report_runs_date_status;
DROP INDEX IF EXISTS public.idx_admin_daily_job_report_runs_started_at;
DROP TABLE IF EXISTS public.admin_daily_job_report_runs;
DROP TABLE IF EXISTS public.admin_daily_job_report_config;

COMMIT;
