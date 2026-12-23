'use client';

import { useEffect, useState } from 'react';
import { Clock, Download, FileSpreadsheet, Mail, RefreshCw, Send } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminKpiCard,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { OpsReportsConfigCard } from '@/components/admin/ops-reports-config-card';
import {
  OpsReportsRunsTable,
  type DailyReportRunItem,
} from '@/components/admin/ops-reports-runs-table';
import { useAdminPermissions } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

interface ReportConfig {
  enabled: boolean;
  recipients: string[];
  sendTimeBj: string;
  windowMode: 'rolling_24h' | 'prev_day_bj';
  continents: string[];
  employmentKinds: string[];
  maxAttachmentMb: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

interface ReportDashboardData {
  config: ReportConfig;
  smtp: {
    ready: boolean;
    host: string | null;
    port: number;
    fromEmail: string | null;
    fromName: string;
    missing: string[];
  };
  preview: {
    reportDateBj: string;
    windowStart: string;
    windowEnd: string;
    jobCount: number;
  };
  nextRunAt: string | null;
  alreadyRanToday: boolean;
  runs: DailyReportRunItem[];
  suggestedAdminEmails: string[];
}

const SHEET_COLUMNS = [
  '公司',
  '岗位名称',
  '岗位类型',
  '方向',
  '国家/地区',
  '城市',
  '工作模式',
  '经验要求',
  '薪资范围',
  'Sponsor',
  '截止日期',
  '发布时间',
  '入库时间',
  '直投链接',
];

function fmtBjFull(iso: string | null | undefined): string {
  if (!iso) return '未排程';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const bj = new Date(d.getTime() + 8 * 3600_000);
  const y = bj.getUTCFullYear();
  const mo = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const da = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${hh}:${mm}`;
}

export function OpsReportsView() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.configWrite);

  const q = useAdminQuery<{ data?: ReportDashboardData }>('/api/admin/daily-job-report');
  const dash = q.data?.data ?? null;

  const [enabled, setEnabled] = useState(false);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [emailInput, setEmailInput] = useState('');
  const [sendTimeBj, setSendTimeBj] = useState('09:30');
  const [windowMode, setWindowMode] = useState<'rolling_24h' | 'prev_day_bj'>('rolling_24h');
  const [continents, setContinents] = useState<string[]>([]);
  const [employmentKinds, setEmploymentKinds] = useState<string[]>([]);
  const [maxAttachmentMb, setMaxAttachmentMb] = useState(8);
  const [testEmail, setTestEmail] = useState('');

  const [saving, setSaving] = useState(false);
  const [sendingMode, setSendingMode] = useState<'manual' | 'test' | null>(null);
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!dash) return;
    setEnabled(dash.config.enabled);
    setRecipients(dash.config.recipients);
    setSendTimeBj(dash.config.sendTimeBj);
    setWindowMode(dash.config.windowMode);
    setContinents(dash.config.continents);
    setEmploymentKinds(dash.config.employmentKinds);
    setMaxAttachmentMb(dash.config.maxAttachmentMb);
  }, [dash]);

  const addRecipient = (raw?: string) => {
    const val = (raw ?? emailInput).trim().toLowerCase();
    if (!val) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
      setErr(`邮箱格式无效：${val}`);
      return;
    }
    setErr('');
    setRecipients((prev) => (prev.includes(val) ? prev : [...prev, val]));
    if (!raw) setEmailInput('');
  };

  const removeRecipient = (target: string) => {
    setRecipients((prev) => prev.filter((e) => e !== target));
  };

  const toggleItem = (list: string[], setter: (next: string[]) => void, code: string) => {
    setter(list.includes(code) ? list.filter((x) => x !== code) : [...list, code]);
  };

  const handleSave = async () => {
    setSaving(true);
    setErr('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/daily-job-report', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          recipients,
          sendTimeBj,
          windowMode,
          continents,
          employmentKinds,
          maxAttachmentMb: Number(maxAttachmentMb) || 8,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '保存配置失败');
      setNotice('配置已保存，精准定时闹钟已按新时间重新排程');
      invalidateAdminCache('/api/admin/daily-job-report');
      await q.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSend = async (mode: 'manual' | 'test') => {
    setSendingMode(mode);
    setErr('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/daily-job-report/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          testEmail: mode === 'test' && testEmail.trim() ? testEmail.trim() : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '发送失败');
      const run = json.data as DailyReportRunItem | null;
      setNotice(
        mode === 'test'
          ? `测试邮件已发送（含 ${run?.jobCount ?? 0} 条新增岗位）`
          : `报表已发送给 ${run?.recipients?.length ?? 0} 位管理员（含 ${run?.jobCount ?? 0} 条新增岗位）`,
      );
      invalidateAdminCache('/api/admin/daily-job-report');
      await q.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSendingMode(null);
    }
  };

  const lastRun = dash?.runs?.[0] ?? null;

  return (
    <AdminPageShell
      title="每日新增岗位报表"
      description="自动将新增在招岗位导出为单张总表 Excel（.xlsx）并发送至指定管理员邮箱；调度器采用零轮询精准定时，改时间立即生效。"
      permission={ADMIN_PERMISSIONS.jobsRead}
      refreshing={q.refreshing}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/admin/daily-job-report/download"
            className="ops-btn ops-btn-ghost inline-flex items-center gap-1.5"
          >
            <Download className="h-4 w-4" />
            下载当前总表 (.xlsx)
          </a>
          <button
            type="button"
            onClick={() => void q.reload(true)}
            className="ops-btn ops-btn-ghost inline-flex items-center gap-1.5"
          >
            <RefreshCw className="h-4 w-4" />
            刷新
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}
        {err ? <AdminBanner tone="error" message={err} onDismiss={() => setErr('')} /> : null}
        {dash && !dash.smtp.ready ? (
          <AdminBanner
            tone="info"
            message={`当前服务环境变量缺少 SMTP 配置（${dash.smtp.missing.join(', ')}），暂无法发邮件，但仍可随时下载 .xlsx 总表。部署时同步 SMTP_* 到 .env.local 即可启用。`}
          />
        ) : null}

        {q.initialLoading && !dash ? (
          <AdminTableSkeleton rows={5} />
        ) : dash ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <AdminKpiCard
                label="定时推送状态"
                value={dash.config.enabled ? `每日 ${dash.config.sendTimeBj}` : '已关闭'}
                sub={
                  dash.config.enabled
                    ? dash.nextRunAt
                      ? `下次触发：${fmtBjFull(dash.nextRunAt)}`
                      : '请先添加至少 1 位收件人'
                    : '开启后按北京时间精准唤醒'
                }
                tone={dash.config.enabled ? 'emerald' : 'default'}
                icon={<Clock className="h-4 w-4" />}
              />
              <AdminKpiCard
                label="当前窗口新增在招"
                value={dash.preview.jobCount.toLocaleString('en-US')}
                sub={`${fmtBjFull(dash.preview.windowStart).slice(5)} ~ ${fmtBjFull(dash.preview.windowEnd).slice(5)}`}
                tone="lime"
                icon={<FileSpreadsheet className="h-4 w-4" />}
              />
              <AdminKpiCard
                label="邮件发送通道"
                value={dash.smtp.ready ? 'SMTP 就绪' : '待配置'}
                sub={
                  dash.smtp.ready
                    ? `${dash.smtp.host}:${dash.smtp.port} · ${dash.smtp.fromEmail}`
                    : `缺少 ${dash.smtp.missing.join(', ')}`
                }
                tone={dash.smtp.ready ? 'emerald' : 'amber'}
                icon={<Mail className="h-4 w-4" />}
              />
              <AdminKpiCard
                label="最近一次发送"
                value={lastRun ? `${lastRun.jobCount.toLocaleString('en-US')} 条` : '暂无'}
                sub={lastRun ? `${lastRun.reportDateBj} · ${lastRun.status}` : '可点击下方发送测试邮件'}
                tone={lastRun?.status === 'failed' ? 'rose' : 'default'}
                icon={<Send className="h-4 w-4" />}
              />
            </div>

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
              <div className="xl:col-span-2">
                <OpsReportsConfigCard
                  canWrite={canWrite}
                  saving={saving}
                  enabled={enabled}
                  sendTimeBj={sendTimeBj}
                  windowMode={windowMode}
                  maxAttachmentMb={maxAttachmentMb}
                  recipients={recipients}
                  emailInput={emailInput}
                  suggestedAdminEmails={dash.suggestedAdminEmails}
                  continents={continents}
                  employmentKinds={employmentKinds}
                  onEnabledChange={setEnabled}
                  onSendTimeChange={setSendTimeBj}
                  onWindowModeChange={setWindowMode}
                  onMaxAttachmentMbChange={setMaxAttachmentMb}
                  onEmailInputChange={setEmailInput}
                  onAddRecipient={addRecipient}
                  onRemoveRecipient={removeRecipient}
                  onToggleContinent={(code) => toggleItem(continents, setContinents, code)}
                  onToggleKind={(kind) => toggleItem(employmentKinds, setEmploymentKinds, kind)}
                  onSave={() => void handleSave()}
                />
              </div>

              <div className="space-y-6">
                <AdminSectionCard
                  title="即时操作与测试"
                  description="不影响今日定时推送记录，可随时预览发信效果或补发。"
                >
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="block text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
                        测试收件邮箱（留空则发给已保存的收件人）
                      </label>
                      <input
                        type="email"
                        value={testEmail}
                        disabled={!canWrite}
                        onChange={(e) => setTestEmail(e.target.value)}
                        placeholder="your-name@domain.com"
                        className="ops-input w-full"
                      />
                      <button
                        type="button"
                        disabled={!canWrite || sendingMode !== null || !dash.smtp.ready}
                        onClick={() => void handleSend('test')}
                        className="ops-btn ops-btn-ghost flex w-full items-center justify-center gap-1.5"
                      >
                        <Send className="h-4 w-4" />
                        {sendingMode === 'test' ? '正在生成并发送...' : '发送测试邮件'}
                      </button>
                    </div>

                    <div className="border-t pt-4" style={{ borderColor: 'var(--ops-border)' }}>
                      <button
                        type="button"
                        disabled={
                          !canWrite ||
                          sendingMode !== null ||
                          !dash.smtp.ready ||
                          dash.config.recipients.length === 0
                        }
                        onClick={() => void handleSend('manual')}
                        className="ops-btn ops-btn-primary flex w-full items-center justify-center gap-1.5"
                      >
                        <Mail className="h-4 w-4" />
                        {sendingMode === 'manual' ? '正在生成并发送...' : '立即补发给全部管理员'}
                      </button>
                      <p className="mt-2 text-[11.5px] leading-relaxed" style={{ color: 'var(--ops-muted)' }}>
                        单张总表含 14 列核心字段（不含长文本 JD）；若某天大批量导入导致附件超过 {maxAttachmentMb} MB，将自动转为邮件摘要 + 后台鉴权下载链接。
                      </p>
                    </div>
                  </div>
                </AdminSectionCard>

                <AdminSectionCard title="表格包含字段（单张总表）">
                  <div className="flex flex-wrap gap-1.5">
                    {SHEET_COLUMNS.map((col) => (
                      <AdminStatusPill key={col} label={col} tone="slate" />
                    ))}
                  </div>
                </AdminSectionCard>
              </div>
            </div>

            <AdminSectionCard
              title="历史发送记录"
              description="最近 25 次定时、手动与测试发送日志，任意记录均可一键重导出该时间窗口的 .xlsx。"
            >
              <OpsReportsRunsTable runs={dash.runs} />
            </AdminSectionCard>
          </>
        ) : null}
      </div>
    </AdminPageShell>
  );
}
