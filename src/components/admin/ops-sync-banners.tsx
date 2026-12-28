'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Radio } from 'lucide-react';
import { AdminSectionCard, AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';

export type SyncStatus =
  | 'healthy'
  | 'running'
  | 'attention'
  | 'failed'
  | 'retrying'
  | 'stalled'
  | 'discovery_required'
  | 'unknown';

export interface GlobalFeedSummary {
  status: SyncStatus;
  cursorPreview?: string | null;
  lastSuccessAt?: string | null;
  lastPageAt?: string | null;
  lastAttemptedAt?: string | null;
  leaseExpiresAt?: string | null;
  consecutiveFailures?: number;
  lastError?: string | null;
  liveRun?: {
    id: number;
    stage?: string | null;
    currentPage?: number;
    pages?: number;
    received?: number;
    upserted?: number;
    lastHeartbeatAt?: string | null;
  } | null;
}

export interface BulkBoardsPayload {
  generated_at: string;
  totals: {
    total_boards: number;
    active: number;
    disabled: number;
    paused: number;
    blocked: number;
    postings: number;
    overdue_10m: number;
    failing: number;
    stale_2h: number;
  };
  vendors: Array<{
    vendor: string;
    total: number;
    active: number;
    disabled: number;
    paused: number;
    blocked: number;
    postings: number;
    overdue_10m: number;
    failing: number;
    stale_2h: number;
  }>;
  issues: Array<{
    id: string;
    vendor: string;
    token: string;
    company_name: string | null;
    tier: string | null;
    status: string;
    posting_count: number;
    consecutive_failures: number;
    last_ok_at: string | null;
    last_error: string | null;
  }>;
}

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('zh-CN').format(n);

const shortTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

const FEED_META: Record<SyncStatus, { label: string; tone: StatusTone; title: string }> = {
  healthy: { label: '主 Feed 正常', tone: 'emerald', title: '全局增量同步运行正常' },
  running: { label: '增量同步中', tone: 'lime', title: '全局主 Feed 正在追赶上游更新' },
  stalled: { label: '游标停滞', tone: 'rose', title: '主 Feed 游标停滞（各企业独立通道状态不受污染）' },
  failed: { label: '同步失败', tone: 'rose', title: '主 Feed 同步失败（各企业独立通道状态不受污染）' },
  retrying: { label: '等待重试', tone: 'amber', title: '主 Feed 计划重试中' },
  attention: { label: '需关注', tone: 'amber', title: '主 Feed 状态需关注' },
  discovery_required: { label: '待配置', tone: 'slate', title: '主 Feed 尚未配置' },
  unknown: { label: '未知', tone: 'slate', title: '主 Feed 暂无成功记录' },
};

export function OpsGlobalFeedBanner({ feed }: { feed: GlobalFeedSummary | null | undefined }) {
  if (!feed) return null;
  const meta = FEED_META[feed.status] || FEED_META.unknown;
  const isAlert = feed.status === 'stalled' || feed.status === 'failed';
  const isRunning = feed.status === 'running';
  const borderColor = isAlert
    ? 'rgba(244,63,94,0.35)'
    : isRunning
      ? 'rgba(132,204,22,0.35)'
      : 'var(--ops-border)';
  const background = isAlert
    ? 'rgba(244,63,94,0.07)'
    : isRunning
      ? 'rgba(132,204,22,0.06)'
      : 'var(--ops-surface)';

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
      style={{ borderColor, background }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {isAlert ? (
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-500" />
        ) : isRunning ? (
          <Radio className="h-4 w-4 shrink-0 text-lime-500" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{meta.title}</span>
            <AdminStatusPill label={meta.label} tone={meta.tone} pulse={isRunning} />
          </div>
          {feed.lastError && isAlert ? (
            <div className="mt-1 truncate font-mono text-[11px] text-rose-600 dark:text-rose-300" title={feed.lastError}>
              {feed.lastError}
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
        <span>最近追平：<strong style={{ color: 'var(--ops-fg)' }}>{shortTime(feed.lastSuccessAt)}</strong></span>
        {feed.lastPageAt ? (
          <span>最近翻页：<strong style={{ color: 'var(--ops-fg)' }}>{shortTime(feed.lastPageAt)}</strong></span>
        ) : null}
        {feed.liveRun ? (
          <span>
            实时进度：<strong style={{ color: 'var(--ops-fg)' }}>第 {fmt(feed.liveRun.pages || feed.liveRun.currentPage || 1)} 页 · 更新 {fmt(feed.liveRun.upserted || 0)} 条</strong>
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function OpsBulkBoardsCard({ bulkBoards }: { bulkBoards: BulkBoardsPayload }) {
  const [showBulkIssues, setShowBulkIssues] = useState(false);

  return (
    <AdminSectionCard
      title={`批量 ATS 看板监控（活跃 ${fmt(bulkBoards.totals.active)} 家 · ${fmt(bulkBoards.totals.postings)} 岗）`}
      description={`覆盖 ${bulkBoards.vendors.length} 大 ATS 厂商全量看板 · 逾期 >10m：${fmt(bulkBoards.totals.overdue_10m)} · 连续失败：${fmt(bulkBoards.totals.failing)} · 自动停用(404)：${fmt(bulkBoards.totals.disabled)}`}
      actions={
        bulkBoards.issues.length > 0 ? (
          <button type="button" onClick={() => setShowBulkIssues((v) => !v)} className="ops-btn ops-btn-sm">
            {showBulkIssues ? '收起异常/停用明细' : `查看异常/停用看板 (${bulkBoards.issues.length})`}
          </button>
        ) : (
          <AdminStatusPill label="全量看板健康" tone="emerald" />
        )
      }
    >
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
        {bulkBoards.vendors.map((v) => {
          const hasActiveErr = v.failing > 0 || v.overdue_10m > 0 || v.stale_2h > 0;
          return (
            <div key={v.vendor} className="ops-inset rounded-lg p-3 text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold uppercase tracking-wide">{v.vendor}</span>
                <AdminStatusPill
                  label={hasActiveErr ? `异常 ${v.failing + v.overdue_10m}` : '正常'}
                  tone={hasActiveErr ? 'rose' : 'emerald'}
                />
              </div>
              <div className="mt-2 text-base font-bold">
                {fmt(v.active)} <span className="text-[11px] font-normal" style={{ color: 'var(--ops-muted)' }}>家</span>
              </div>
              <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                {fmt(v.postings)} 岗 · 停用 {fmt(v.disabled)}
              </div>
            </div>
          );
        })}
      </div>
      {showBulkIssues && bulkBoards.issues.length > 0 ? (
        <div className="mt-4 overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--ops-border)' }}>
          <table className="ops-table">
            <thead>
              <tr>
                <th>企业 / Token</th>
                <th>厂商</th>
                <th>状态</th>
                <th className="text-right">岗位数</th>
                <th className="text-right">连错</th>
                <th>最近成功</th>
                <th>错误原因</th>
              </tr>
            </thead>
            <tbody>
              {bulkBoards.issues.map((b) => (
                <tr key={b.id}>
                  <td>
                    <div className="font-semibold">{b.company_name || b.token}</div>
                    <div className="font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>{b.token}</div>
                  </td>
                  <td className="font-mono text-xs">{b.vendor}</td>
                  <td>
                    <AdminStatusPill
                      label={b.status === 'disabled' ? '已停用(404)' : b.status === 'paused' ? '已暂停' : '异常'}
                      tone={b.status === 'active' ? 'rose' : 'amber'}
                    />
                  </td>
                  <td className="text-right font-mono text-xs">{fmt(b.posting_count)}</td>
                  <td className="text-right font-mono text-xs">{fmt(b.consecutive_failures)}</td>
                  <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>{shortTime(b.last_ok_at)}</td>
                  <td className="max-w-xs truncate font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }} title={b.last_error || ''}>
                    {b.last_error || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </AdminSectionCard>
  );
}
