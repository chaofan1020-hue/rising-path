import { getSupabaseClient } from '@/storage/database/supabase-client';
import { getSmtpReadiness, sendSmtpMail } from '@/lib/smtp-mailer';
import {
  buildDailyJobsWorkbook,
  computeNextScheduledRun,
  computeReportWindow,
  DAILY_REPORT_CONTINENT_OPTIONS,
  DEFAULT_DAILY_JOB_REPORT_CONFIG,
  formatBeijingDateTime,
  normalizeDailyJobReportConfig,
  type DailyJobReportConfig,
  type DailyReportJobRow,
  type DailyReportWindowMode,
} from '@/lib/daily-job-report-excel';

export type DailyReportTriggerType = 'scheduled' | 'manual' | 'test';
export type DailyReportRunStatus = 'running' | 'sent' | 'sent_link_only' | 'skipped_empty' | 'failed';

export interface DailyJobReportRunRecord {
  id: number;
  reportDateBj: string;
  triggerType: DailyReportTriggerType;
  status: DailyReportRunStatus;
  windowStart: string;
  windowEnd: string;
  windowMode: DailyReportWindowMode;
  filtersSnapshot: { continents?: string[]; employmentKinds?: string[] };
  recipients: string[];
  jobCount: number;
  fileName: string | null;
  fileSizeBytes: number | null;
  deliveryMode: 'attachment' | 'download_link' | 'none' | null;
  errorMessage: string | null;
  triggeredBy: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const MAX_EXPORT_ROWS = 50_000;
const QUERY_BATCH_SIZE = 1_000;

const JOB_SELECT_COLUMNS = [
  'id',
  'company',
  'title',
  'employment_kind',
  'job_type',
  'direction',
  'job_function',
  'region',
  'country_code',
  'continent',
  'city',
  'workplace_type',
  'experience_text',
  'experience_requirement',
  'experience_min_years',
  'experience_max_years',
  'salary_range',
  'salary_min',
  'salary_max',
  'salary_currency',
  'salary_period',
  'sponsorship',
  'valid_through',
  'posted_at',
  'created_at',
  'apply_url',
  'job_url',
  'source_url',
].join(',');

function mapConfigRow(row: Record<string, unknown> | null): DailyJobReportConfig {
  if (!row) return { ...DEFAULT_DAILY_JOB_REPORT_CONFIG };
  return {
    enabled: Boolean(row.enabled),
    recipients: Array.isArray(row.recipients)
      ? row.recipients.filter((x): x is string => typeof x === 'string')
      : [],
    sendTimeBj: typeof row.send_time_bj === 'string' ? row.send_time_bj : '09:30',
    windowMode: row.window_mode === 'prev_day_bj' ? 'prev_day_bj' : 'rolling_24h',
    continents: Array.isArray(row.continents)
      ? row.continents.filter((x): x is string => typeof x === 'string')
      : [],
    employmentKinds: Array.isArray(row.employment_kinds)
      ? row.employment_kinds.filter((x): x is string => typeof x === 'string')
      : [],
    maxAttachmentMb: Number(row.max_attachment_mb) || 8,
    updatedBy: typeof row.updated_by === 'string' ? row.updated_by : null,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

function mapRunRow(row: Record<string, unknown>): DailyJobReportRunRecord {
  const filters = (row.filters_snapshot && typeof row.filters_snapshot === 'object'
    ? row.filters_snapshot
    : {}) as { continents?: string[]; employmentKinds?: string[] };
  return {
    id: Number(row.id),
    reportDateBj: String(row.report_date_bj),
    triggerType: row.trigger_type as DailyReportTriggerType,
    status: row.status as DailyReportRunStatus,
    windowStart: String(row.window_start),
    windowEnd: String(row.window_end),
    windowMode: row.window_mode === 'prev_day_bj' ? 'prev_day_bj' : 'rolling_24h',
    filtersSnapshot: filters,
    recipients: Array.isArray(row.recipients)
      ? row.recipients.filter((x): x is string => typeof x === 'string')
      : [],
    jobCount: Number(row.job_count) || 0,
    fileName: typeof row.file_name === 'string' ? row.file_name : null,
    fileSizeBytes: row.file_size_bytes == null ? null : Number(row.file_size_bytes),
    deliveryMode: (row.delivery_mode as 'attachment' | 'download_link' | 'none' | null) ?? null,
    errorMessage: typeof row.error_message === 'string' ? row.error_message : null,
    triggeredBy: typeof row.triggered_by === 'string' ? row.triggered_by : null,
    startedAt: String(row.started_at),
    finishedAt: typeof row.finished_at === 'string' ? row.finished_at : null,
  };
}

export async function getDailyJobReportConfig(): Promise<DailyJobReportConfig> {
  const { data, error } = await getSupabaseClient()
    .from('admin_daily_job_report_config')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw new Error(`读取每日岗位报表配置失败：${error.message}`);
  return mapConfigRow(data as Record<string, unknown> | null);
}

export async function saveDailyJobReportConfig(
  input: Partial<DailyJobReportConfig>,
  updatedBy: string | null,
): Promise<DailyJobReportConfig> {
  const current = await getDailyJobReportConfig();
  const normalized = normalizeDailyJobReportConfig(input, current);
  const { data, error } = await getSupabaseClient()
    .from('admin_daily_job_report_config')
    .upsert(
      {
        id: 1,
        enabled: normalized.enabled,
        recipients: normalized.recipients,
        send_time_bj: normalized.sendTimeBj,
        window_mode: normalized.windowMode,
        continents: normalized.continents,
        employment_kinds: normalized.employmentKinds,
        max_attachment_mb: normalized.maxAttachmentMb,
        updated_by: updatedBy,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    )
    .select('*')
    .single();
  if (error) throw new Error(`保存每日岗位报表配置失败：${error.message}`);
  return mapConfigRow(data as Record<string, unknown>);
}

export async function listDailyJobReportRuns(limit = 30): Promise<DailyJobReportRunRecord[]> {
  const { data, error } = await getSupabaseClient()
    .from('admin_daily_job_report_runs')
    .select('*')
    .order('started_at', { ascending: false })
    .limit(Math.min(100, Math.max(1, limit)));
  if (error) throw new Error(`查询发送记录失败：${error.message}`);
  return (data || []).map((row) => mapRunRow(row as Record<string, unknown>));
}

export async function getDailyJobReportRunById(runId: number): Promise<DailyJobReportRunRecord | null> {
  const { data, error } = await getSupabaseClient()
    .from('admin_daily_job_report_runs')
    .select('*')
    .eq('id', runId)
    .maybeSingle();
  if (error) throw new Error(`查询发送记录失败：${error.message}`);
  return data ? mapRunRow(data as Record<string, unknown>) : null;
}

export async function hasScheduledRunForDate(reportDateBj: string): Promise<boolean> {
  const { data, error } = await getSupabaseClient()
    .from('admin_daily_job_report_runs')
    .select('id')
    .eq('report_date_bj', reportDateBj)
    .eq('trigger_type', 'scheduled')
    .in('status', ['running', 'sent', 'sent_link_only', 'skipped_empty'])
    .limit(1);
  if (error) throw new Error(`检查定时发送记录失败：${error.message}`);
  return (data?.length || 0) > 0;
}

export async function countDailyNewJobs(
  windowStart: Date,
  windowEnd: Date,
  filters: { continents?: string[]; employmentKinds?: string[] },
): Promise<number> {
  let query = getSupabaseClient()
    .from('jobs_v3')
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true)
    .neq('is_closed', true)
    .gte('created_at', windowStart.toISOString())
    .lt('created_at', windowEnd.toISOString());

  if (filters.continents && filters.continents.length > 0) {
    query = query.in('continent', filters.continents);
  }
  if (filters.employmentKinds && filters.employmentKinds.length > 0) {
    query = query.in('employment_kind', filters.employmentKinds);
  }
  const { count, error } = await query;
  if (error) throw new Error(`统计新增岗位数失败：${error.message}`);
  return count || 0;
}

export async function queryDailyNewJobs(
  windowStart: Date,
  windowEnd: Date,
  filters: { continents?: string[]; employmentKinds?: string[] },
): Promise<{ rows: DailyReportJobRow[]; truncated: boolean }> {
  const client = getSupabaseClient();
  const rows: DailyReportJobRow[] = [];
  let lastId: number | null = null;
  let truncated = false;

  while (rows.length < MAX_EXPORT_ROWS) {
    let query = client
      .from('jobs_v3')
      .select(JOB_SELECT_COLUMNS)
      .eq('is_active', true)
      .neq('is_closed', true)
      .gte('created_at', windowStart.toISOString())
      .lt('created_at', windowEnd.toISOString())
      .order('id', { ascending: false })
      .limit(QUERY_BATCH_SIZE);

    if (lastId !== null) {
      query = query.lt('id', lastId);
    }
    if (filters.continents && filters.continents.length > 0) {
      query = query.in('continent', filters.continents);
    }
    if (filters.employmentKinds && filters.employmentKinds.length > 0) {
      query = query.in('employment_kind', filters.employmentKinds);
    }

    const { data, error } = await query;
    if (error) throw new Error(`拉取新增岗位失败：${error.message}`);
    const batch = (data || []) as unknown as DailyReportJobRow[];
    if (batch.length === 0) break;

    rows.push(...batch);
    lastId = batch[batch.length - 1].id;

    if (batch.length < QUERY_BATCH_SIZE) break;
    if (rows.length >= MAX_EXPORT_ROWS) {
      truncated = true;
      break;
    }
  }

  return { rows, truncated };
}

function summarizeRows(rows: DailyReportJobRow[]) {
  const continentLabel = new Map<string, string>(
    DAILY_REPORT_CONTINENT_OPTIONS.map((o) => [o.code, o.label]),
  );
  const byContinent = new Map<string, number>();
  const byCompany = new Map<string, number>();

  for (const row of rows) {
    const c = (row.continent && continentLabel.get(row.continent)) || row.continent || '其他/未分类';
    byContinent.set(c, (byContinent.get(c) || 0) + 1);
    const comp = (row.company || '').trim() || '未知公司';
    byCompany.set(comp, (byCompany.get(comp) || 0) + 1);
  }

  const topContinents = Array.from(byContinent.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const topCompanies = Array.from(byCompany.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  return { topContinents, topCompanies };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildEmailContent(params: {
  reportDateBj: string;
  windowStart: Date;
  windowEnd: Date;
  triggerType: DailyReportTriggerType;
  rows: DailyReportJobRow[];
  truncated: boolean;
  fileName: string;
  fileSizeBytes: number;
  attached: boolean;
  downloadUrl: string;
  maxAttachmentMb: number;
}): { subject: string; text: string; html: string } {
  const { topContinents, topCompanies } = summarizeRows(params.rows);
  const tag = params.triggerType === 'test' ? '[测试] ' : '';
  const subject = `[Liorvix] ${tag}每日新增岗位总表 ${params.reportDateBj}（共 ${params.rows.length.toLocaleString('en-US')} 条）`;
  const rangeStr = `${formatBeijingDateTime(params.windowStart)} ~ ${formatBeijingDateTime(params.windowEnd)}（北京时间）`;

  const continentLines = topContinents.map(([name, cnt]) => `- ${name}：${cnt.toLocaleString('en-US')} 条`);
  const companyLines = topCompanies.map(([name, cnt]) => `- ${name}：${cnt.toLocaleString('en-US')} 条`);

  const deliveryNoteText = params.attached
    ? `附件：${params.fileName}（${formatBytes(params.fileSizeBytes)}，单张总表）`
    : `由于本次文件体积（${formatBytes(params.fileSizeBytes)}）超过邮件附件上限（${params.maxAttachmentMb} MB），系统已转为后台鉴权直链下载：\n${params.downloadUrl}`;

  const text = [
    `Liorvix 每日新增岗位报表（${params.reportDateBj}）`,
    `统计时间段：${rangeStr}`,
    `新增在招岗位：${params.rows.length.toLocaleString('en-US')} 条${params.truncated ? `（已按单次上限 ${MAX_EXPORT_ROWS.toLocaleString('en-US')} 条截断）` : ''}`,
    '',
    deliveryNoteText,
    '',
    '地区分布：',
    ...(continentLines.length ? continentLines : ['- 暂无数据']),
    '',
    '新增最多公司 Top 10：',
    ...(companyLines.length ? companyLines : ['- 暂无数据']),
  ].join('\n');

  const deliveryHtml = params.attached
    ? `<p style="margin:12px 0;color:#1f2937;">完整单表 Excel 已随邮件附上：<strong>${escapeHtml(params.fileName)}</strong>（${formatBytes(params.fileSizeBytes)}）。</p>`
    : `<div style="margin:14px 0;padding:12px 14px;background:#fef3c7;border:1px solid #f59e0b;border-radius:8px;color:#92400e;">
         本次报表体积（<strong>${formatBytes(params.fileSizeBytes)}</strong>）超过邮件附件上限（${params.maxAttachmentMb} MB），请登录管理后台直接下载完整表格：<br/>
         <a href="${escapeHtml(params.downloadUrl)}" style="color:#1d4ed8;font-weight:600;">点击下载 ${escapeHtml(params.fileName)}</a>
       </div>`;

  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;max-width:640px;margin:0 auto;color:#111827;line-height:1.6;">
  <div style="background:#0c181a;color:#ffffff;padding:18px 22px;border-radius:12px 12px 0 0;">
    <div style="font-size:12px;color:#e6fc5c;letter-spacing:0.06em;">LIORVIX · DAILY JOBS REPORT</div>
    <h2 style="margin:6px 0 0;font-size:19px;">每日新增岗位总表（${escapeHtml(params.reportDateBj)}）</h2>
  </div>
  <div style="border:1px solid #e5e7eb;border-top:none;padding:20px 22px;border-radius:0 0 12px 12px;background:#ffffff;">
    <p style="margin:0 0 8px;"><strong>统计区间：</strong>${escapeHtml(rangeStr)}</p>
    <p style="margin:0 0 12px;"><strong>新增在招岗位：</strong><span style="font-size:18px;font-weight:700;color:#0c181a;">${params.rows.length.toLocaleString('en-US')}</span> 条${params.truncated ? ` <span style="color:#b45309;font-size:12px;">（达到单次导出上限 ${MAX_EXPORT_ROWS.toLocaleString('en-US')} 条）</span>` : ''}</p>
    ${deliveryHtml}
    <h3 style="margin:18px 0 8px;font-size:14px;color:#374151;">地区分布</h3>
    <ul style="margin:0;padding-left:18px;color:#374151;">
      ${topContinents.map(([name, cnt]) => `<li>${escapeHtml(name)}：<strong>${cnt.toLocaleString('en-US')}</strong> 条</li>`).join('') || '<li>暂无数据</li>'}
    </ul>
    <h3 style="margin:16px 0 8px;font-size:14px;color:#374151;">新增最多公司 Top 10</h3>
    <ul style="margin:0;padding-left:18px;color:#374151;">
      ${topCompanies.map(([name, cnt]) => `<li>${escapeHtml(name)}：<strong>${cnt.toLocaleString('en-US')}</strong> 条</li>`).join('') || '<li>暂无数据</li>'}
    </ul>
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0 12px;"/>
    <p style="margin:0;font-size:12px;color:#6b7280;">此邮件由 Liorvix 管理后台自动生成，可前往 <a href="${escapeHtml(params.downloadUrl.replace(/\/api\/.*/, '/admin/reports'))}" style="color:#2563eb;">/admin/reports</a> 调整推送时间与接收邮箱。</p>
  </div>
</div>`.trim();

  return { subject, text, html };
}

export function resolvePublicOrigin(): string {
  const candidates = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.SITE_URL,
    process.env.PUBLIC_APP_URL,
    'https://liorvix.com',
  ];
  for (const c of candidates) {
    if (c && /^https?:\/\//i.test(c.trim())) {
      return c.trim().replace(/\/+$/, '');
    }
  }
  return 'https://liorvix.com';
}

export async function executeDailyJobReportRun(options: {
  triggerType: DailyReportTriggerType;
  triggeredBy: string | null;
  overrideRecipients?: string[];
  now?: Date;
}): Promise<{ run: DailyJobReportRunRecord | null; skippedDuplicate?: boolean }> {
  const config = await getDailyJobReportConfig();
  const recipients =
    options.overrideRecipients && options.overrideRecipients.length > 0
      ? Array.from(new Set(options.overrideRecipients.map((e) => e.trim().toLowerCase()).filter(Boolean)))
      : config.recipients;

  if (recipients.length === 0) {
    throw new Error('尚未配置接收管理员邮箱，请先添加收件人');
  }

  const readiness = getSmtpReadiness();
  if (!readiness.ready) {
    throw new Error(`SMTP 通道未配置完整（缺少：${readiness.missing.join(', ')}）`);
  }

  const now = options.now || new Date();
  const window = computeReportWindow(
    now,
    config.sendTimeBj,
    config.windowMode,
    options.triggerType === 'scheduled',
  );
  const filtersSnapshot = {
    continents: config.continents,
    employmentKinds: config.employmentKinds,
  };

  const client = getSupabaseClient();
  const { data: inserted, error: insertError } = await client
    .from('admin_daily_job_report_runs')
    .insert({
      report_date_bj: window.reportDateBj,
      trigger_type: options.triggerType,
      status: 'running',
      window_start: window.windowStart.toISOString(),
      window_end: window.windowEnd.toISOString(),
      window_mode: window.windowMode,
      filters_snapshot: filtersSnapshot,
      recipients,
      triggered_by: options.triggeredBy,
      started_at: now.toISOString(),
    })
    .select('*')
    .single();

  if (insertError) {
    if (options.triggerType === 'scheduled' && insertError.code === '23505') {
      return { run: null, skippedDuplicate: true };
    }
    throw new Error(`创建报表任务记录失败：${insertError.message}`);
  }

  const runId = Number((inserted as Record<string, unknown>).id);

  try {
    const { rows, truncated } = await queryDailyNewJobs(window.windowStart, window.windowEnd, filtersSnapshot);

    if (rows.length === 0 && options.triggerType === 'scheduled') {
      const { data: updated } = await client
        .from('admin_daily_job_report_runs')
        .update({
          status: 'skipped_empty',
          job_count: 0,
          delivery_mode: 'none',
          finished_at: new Date().toISOString(),
        })
        .eq('id', runId)
        .select('*')
        .single();
      return { run: mapRunRow((updated || inserted) as Record<string, unknown>) };
    }

    const { buffer, fileName, jobCount } = await buildDailyJobsWorkbook(rows, window.reportDateBj);
    const maxBytes = Math.round(config.maxAttachmentMb * 1024 * 1024);
    const shouldAttach = buffer.length <= maxBytes;
    const downloadUrl = `${resolvePublicOrigin()}/api/admin/daily-job-report/download?runId=${runId}`;

    const mail = buildEmailContent({
      reportDateBj: window.reportDateBj,
      windowStart: window.windowStart,
      windowEnd: window.windowEnd,
      triggerType: options.triggerType,
      rows,
      truncated,
      fileName,
      fileSizeBytes: buffer.length,
      attached: shouldAttach,
      downloadUrl,
      maxAttachmentMb: config.maxAttachmentMb,
    });

    await sendSmtpMail({
      to: recipients,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      attachments: shouldAttach
        ? [
            {
              filename: fileName,
              contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              content: buffer,
            },
          ]
        : [],
    });

    const finalStatus: DailyReportRunStatus = shouldAttach ? 'sent' : 'sent_link_only';
    const { data: updated } = await client
      .from('admin_daily_job_report_runs')
      .update({
        status: finalStatus,
        job_count: jobCount,
        file_name: fileName,
        file_size_bytes: buffer.length,
        delivery_mode: shouldAttach ? 'attachment' : 'download_link',
        finished_at: new Date().toISOString(),
      })
      .eq('id', runId)
      .select('*')
      .single();

    return { run: mapRunRow((updated || inserted) as Record<string, unknown>) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await client
      .from('admin_daily_job_report_runs')
      .update({
        status: 'failed',
        error_message: message.slice(0, 1000),
        finished_at: new Date().toISOString(),
      })
      .eq('id', runId);
    throw error;
  }
}

export async function getDailyJobReportDashboardState() {
  const [config, runs] = await Promise.all([
    getDailyJobReportConfig(),
    listDailyJobReportRuns(25),
  ]);
  const now = new Date();
  const previewWindow = computeReportWindow(now, config.sendTimeBj, config.windowMode, false);
  const [currentWindowCount, alreadyRanToday] = await Promise.all([
    countDailyNewJobs(previewWindow.windowStart, previewWindow.windowEnd, {
      continents: config.continents,
      employmentKinds: config.employmentKinds,
    }),
    hasScheduledRunForDate(previewWindow.reportDateBj),
  ]);

  const schedule = config.enabled && config.recipients.length > 0
    ? computeNextScheduledRun(now, config.sendTimeBj, alreadyRanToday)
    : null;

  return {
    config,
    smtp: getSmtpReadiness(),
    preview: {
      reportDateBj: previewWindow.reportDateBj,
      windowStart: previewWindow.windowStart.toISOString(),
      windowEnd: previewWindow.windowEnd.toISOString(),
      jobCount: currentWindowCount,
    },
    nextRunAt: schedule ? schedule.nextRunAt.toISOString() : null,
    alreadyRanToday,
    runs,
  };
}
