-- 0200_admin_daily_job_reports.sql
-- 每日新增岗位单表 Excel 自动邮件推送：配置表 + 推送运行日志（含定时任务单日幂等唯一约束）

BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_daily_job_report_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
  send_time_bj TEXT NOT NULL DEFAULT '09:30' CHECK (send_time_bj ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  window_mode TEXT NOT NULL DEFAULT 'rolling_24h' CHECK (window_mode IN ('rolling_24h', 'prev_day_bj')),
  continents JSONB NOT NULL DEFAULT '[]'::jsonb,
  employment_kinds JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_attachment_mb NUMERIC(5,2) NOT NULL DEFAULT 8.00 CHECK (max_attachment_mb >= 1 AND max_attachment_mb <= 25),
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.admin_daily_job_report_config (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.admin_daily_job_report_runs (
  id BIGSERIAL PRIMARY KEY,
  report_date_bj DATE NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual', 'test')),
  status TEXT NOT NULL CHECK (status IN ('running', 'sent', 'sent_link_only', 'skipped_empty', 'failed')),
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  window_mode TEXT NOT NULL CHECK (window_mode IN ('rolling_24h', 'prev_day_bj')),
  filters_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
  job_count INTEGER NOT NULL DEFAULT 0,
  file_name TEXT,
  file_size_bytes INTEGER,
  delivery_mode TEXT CHECK (delivery_mode IN ('attachment', 'download_link', 'none')),
  error_message TEXT,
  triggered_by TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_admin_daily_job_report_runs_started_at
  ON public.admin_daily_job_report_runs (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_daily_job_report_runs_date_status
  ON public.admin_daily_job_report_runs (report_date_bj DESC, trigger_type, status);

-- 同一北京时间自然日仅允许一条进行中或已完成的定时任务，防止重启/并发导致重复发送
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_daily_job_report_runs_scheduled_day_uniq
  ON public.admin_daily_job_report_runs (report_date_bj)
  WHERE trigger_type = 'scheduled'
    AND status IN ('running', 'sent', 'sent_link_only', 'skipped_empty');

ALTER TABLE public.admin_daily_job_report_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_daily_job_report_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_daily_job_report_config FROM anon, authenticated;
REVOKE ALL ON TABLE public.admin_daily_job_report_runs FROM anon, authenticated;

GRANT ALL ON TABLE public.admin_daily_job_report_config TO service_role;
GRANT ALL ON TABLE public.admin_daily_job_report_runs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.admin_daily_job_report_runs_id_seq TO service_role;

COMMIT;
