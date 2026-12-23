'use client';

import { Download, Mail } from 'lucide-react';
import { AdminEmptyState, AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';

export interface DailyReportRunItem {
  id: number;
  reportDateBj: string;
  triggerType: 'scheduled' | 'manual' | 'test';
  status: 'running' | 'sent' | 'sent_link_only' | 'skipped_empty' | 'failed';
  windowStart: string;
  windowEnd: string;
  windowMode: 'rolling_24h' | 'prev_day_bj';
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

const STATUS_META: Record<DailyReportRunItem['status'], { label: string; tone: StatusTone }> = {
  running: { label: '生成中', tone: 'amber' },
  sent: { label: '已发附件', tone: 'emerald' },
  sent_link_only: { label: '超限发链接', tone: 'sky' },
  skipped_empty: { label: '无新增跳过', tone: 'slate' },
  failed: { label: '发送失败', tone: 'rose' },
};

const TRIGGER_LABEL: Record<DailyReportRunItem['triggerType'], string> = {
  scheduled: '每日定时',
  manual: '手动补发',
  test: '测试发信',
};

function fmtBj(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const bj = new Date(d.getTime() + 8 * 3600_000);
  const mo = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const da = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

function fmtSize(bytes: number | null): string {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function OpsReportsRunsTable({ runs }: { runs: DailyReportRunItem[] }) {
  if (runs.length === 0) {
    return (
      <AdminEmptyState
        icon={<Mail className="h-5 w-5" />}
        title="尚无发送记录"
        description="保存配置并点击右侧「发送测试邮件」或等待定时触发后，这里会记录每次报表的条数、文件体积与发送结果。"
      />
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>
          <tr
            className="border-b text-[12px]"
            style={{ borderColor: 'var(--ops-border)', color: 'var(--ops-muted)' }}
          >
            <th className="py-2.5 pr-4 font-medium">日期 / 触发</th>
            <th className="py-2.5 pr-4 font-medium">状态</th>
            <th className="py-2.5 pr-4 font-medium">统计区间（北京时间）</th>
            <th className="py-2.5 pr-4 font-medium">新增数 / 体积</th>
            <th className="py-2.5 pr-4 font-medium">收件人</th>
            <th className="py-2.5 text-right font-medium">表格</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const st = STATUS_META[run.status] || { label: run.status, tone: 'slate' as StatusTone };
            return (
              <tr
                key={run.id}
                className="border-b last:border-b-0"
                style={{ borderColor: 'var(--ops-border)' }}
              >
                <td className="py-3 pr-4 align-top">
                  <div className="font-medium" style={{ color: 'var(--ops-ink)' }}>
                    {run.reportDateBj}
                  </div>
                  <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
                    {TRIGGER_LABEL[run.triggerType]} · {fmtBj(run.startedAt)}
                  </div>
                </td>
                <td className="py-3 pr-4 align-top">
                  <AdminStatusPill label={st.label} tone={st.tone} pulse={run.status === 'running'} />
                  {run.errorMessage ? (
                    <div
                      className="mt-1 max-w-[240px] truncate text-[11.5px] text-rose-600 dark:text-rose-400"
                      title={run.errorMessage}
                    >
                      {run.errorMessage}
                    </div>
                  ) : null}
                </td>
                <td className="py-3 pr-4 align-top whitespace-nowrap" style={{ color: 'var(--ops-ink-2)' }}>
                  {fmtBj(run.windowStart)} ~ {fmtBj(run.windowEnd)}
                </td>
                <td className="py-3 pr-4 align-top whitespace-nowrap">
                  <div className="font-semibold" style={{ color: 'var(--ops-ink)' }}>
                    {run.jobCount.toLocaleString('en-US')} 条
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
                    {fmtSize(run.fileSizeBytes)}
                  </div>
                </td>
                <td className="py-3 pr-4 align-top">
                  <div
                    className="max-w-[220px] truncate text-[12px]"
                    style={{ color: 'var(--ops-ink-2)' }}
                    title={run.recipients.join(', ')}
                  >
                    {run.recipients.length > 0 ? run.recipients.join(', ') : '—'}
                  </div>
                </td>
                <td className="py-3 text-right align-top">
                  <a
                    href={`/api/admin/daily-job-report/download?runId=${run.id}`}
                    className="ops-btn ops-btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载 .xlsx
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
