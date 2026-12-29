'use client';

import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { AdminSectionCard, AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';

export type AutoLoopStatus = 'healthy' | 'stale' | 'failed' | 'never';

export interface AutomationHealthPayload {
  dailyReconcile: {
    status: AutoLoopStatus;
    lastSuccessAt: string | null;
    lastAttemptedAt: string | null;
    consecutiveFailures: number;
    lastError: string | null;
    lastRun: {
      scanned: number;
      closed: number;
      refreshed: number;
      skipped: number;
      completedAt: string | null;
    } | null;
  };
  weeklyCompanySelfHeal: {
    status: AutoLoopStatus;
    lastSuccessAt: string | null;
    lastAttemptedAt: string | null;
    consecutiveFailures: number;
    lastError: string | null;
    lastRun: {
      processed: number;
      changes: number;
      errors: number;
      completedAt: string | null;
    } | null;
    liveGaps: {
      missingCompanyIdJobs: number;
      missingOwnLogoCompanies: number;
    };
  };
  upstreamOutages: {
    trueOutageCount: number;
    wafBlockedCount: number;
    workdayCooldownCount?: number;
    stale48hCount: number;
    affectedActiveJobs: number;
    bulkBoardFailing: number;
    bulkBoardOverdue: number;
    topOutages: Array<{
      companyName: string;
      sourceType: string;
      status: string;
      localActiveJobs: number;
      lastCrawlAt: string | null;
      staleHours: number | null;
      error: string | null;
      wafBlocked: boolean;
    }>;
  };
}

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined || n < 0 ? '—' : new Intl.NumberFormat('zh-CN').format(n);

const shortTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '尚未运行';

const LOOP_META: Record<AutoLoopStatus, { label: string; tone: StatusTone }> = {
  healthy: { label: '运行正常', tone: 'emerald' },
  stale: { label: '已逾期', tone: 'amber' },
  failed: { label: '最近失败', tone: 'rose' },
  never: { label: '待首次运行', tone: 'slate' },
};

export function OpsAutomationCard({
  automation,
  canWrite,
  refreshingSnapshots,
  onRefreshSnapshots,
}: {
  automation: AutomationHealthPayload;
  canWrite: boolean;
  refreshingSnapshots: boolean;
  onRefreshSnapshots: () => void;
}) {
  const [showOutages, setShowOutages] = useState(automation.upstreamOutages.trueOutageCount > 0);
  const rec = automation.dailyReconcile;
  const heal = automation.weeklyCompanySelfHeal;
  const out = automation.upstreamOutages;
  const recMeta = LOOP_META[rec.status] || LOOP_META.never;
  const healMeta = LOOP_META[heal.status] || LOOP_META.never;
  const outageTone: StatusTone = out.trueOutageCount >= 10 || out.affectedActiveJobs >= 15000
    ? 'rose'
    : out.trueOutageCount > 0
      ? 'amber'
      : 'emerald';

  return (
    <AdminSectionCard
      title="自动化自愈闭环与上游源断更预警（U8-4）"
      description="每日 03:35 上游权威下架对账 · 每周日 04:40 新企 Logo/建档/分级自愈 · 48h 大厂源断更自动探测"
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {out.topOutages.length > 0 ? (
            <button type="button" onClick={() => setShowOutages((v) => !v)} className="ops-btn ops-btn-sm">
              {showOutages ? '收起断更明细' : `查看断更/报错源 (${out.topOutages.length})`}
            </button>
          ) : null}
          {canWrite ? (
            <button type="button" disabled={refreshingSnapshots} onClick={onRefreshSnapshots} className="ops-btn ops-btn-sm">
              <RefreshCw className={`h-3 w-3 ${refreshingSnapshots ? 'animate-spin' : ''}`} />
              {refreshingSnapshots ? '拉取中…' : '刷新上游源快照'}
            </button>
          ) : null}
        </div>
      }
    >
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="ops-inset rounded-lg p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
              每日全量下架对账
            </span>
            <AdminStatusPill label={recMeta.label} tone={recMeta.tone} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            <span>最近成功：<strong style={{ color: 'var(--ops-fg)' }}>{shortTime(rec.lastSuccessAt)}</strong></span>
            {rec.lastRun ? (
              <span>核验 {fmt(rec.lastRun.scanned)} · 关停 {fmt(rec.lastRun.closed)} · 刷新 {fmt(rec.lastRun.refreshed)}</span>
            ) : null}
          </div>
          {rec.lastError ? (
            <div className="mt-1.5 truncate font-mono text-[11px] text-rose-600 dark:text-rose-300" title={rec.lastError}>
              {rec.lastError}
            </div>
          ) : null}
        </div>

        <div className="ops-inset rounded-lg p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Sparkles className="h-3.5 w-3.5 text-amber-500" />
              每周新企闭环自愈
            </span>
            <AdminStatusPill label={healMeta.label} tone={healMeta.tone} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            <span>最近成功：<strong style={{ color: 'var(--ops-fg)' }}>{shortTime(heal.lastSuccessAt)}</strong></span>
            <span>
              当前缺口：无 company_id <strong style={{ color: 'var(--ops-fg)' }}>{fmt(heal.liveGaps.missingCompanyIdJobs)}</strong> 岗 · 缺自有 Logo <strong style={{ color: 'var(--ops-fg)' }}>{fmt(heal.liveGaps.missingOwnLogoCompanies)}</strong> 家
            </span>
          </div>
          {heal.lastRun ? (
            <div className="mt-1 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
              上轮变更 {fmt(heal.lastRun.changes)} 项 · 异常 {fmt(heal.lastRun.errors)}
            </div>
          ) : null}
        </div>

        <div className="ops-inset rounded-lg p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              {out.trueOutageCount > 0 ? (
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              )}
              上游大厂源断更预警
            </span>
            <AdminStatusPill
              label={out.trueOutageCount > 0 ? `${out.trueOutageCount} 家异常` : '全部正常'}
              tone={outageTone}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            <span>受影响在招：<strong style={{ color: 'var(--ops-fg)' }}>{fmt(out.affectedActiveJobs)}</strong> 岗</span>
            <span>超 48h 未抓：<strong style={{ color: 'var(--ops-fg)' }}>{fmt(out.stale48hCount)}</strong> 家</span>
            <span>限流冷却：<strong style={{ color: 'var(--ops-fg)' }}>{fmt(out.workdayCooldownCount ?? 0)}</strong> 家</span>
            <span>预期 WAF 403：<strong style={{ color: 'var(--ops-fg)' }}>{fmt(out.wafBlockedCount)}</strong> 家</span>
          </div>
        </div>
      </div>

      {showOutages && out.topOutages.length > 0 ? (
        <div className="mt-3.5 overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--ops-border)' }}>
          <table className="ops-table">
            <thead>
              <tr>
                <th>企业</th>
                <th>连接器</th>
                <th>告警类型</th>
                <th className="text-right">受影响在招</th>
                <th className="text-right">断更时长</th>
                <th>最近报错 / 原因</th>
              </tr>
            </thead>
            <tbody>
              {out.topOutages.map((item) => (
                <tr key={item.companyName}>
                  <td className="font-semibold">{item.companyName}</td>
                  <td className="font-mono text-xs" style={{ color: 'var(--ops-muted)' }}>{item.sourceType}</td>
                  <td>
                    <AdminStatusPill
                      label={item.wafBlocked ? 'WAF 403（不绕过）' : item.status === 'failed' ? '采集报错' : '超 48h 断更'}
                      tone={item.wafBlocked ? 'slate' : item.status === 'failed' ? 'rose' : 'amber'}
                    />
                  </td>
                  <td className="text-right font-mono text-xs">{fmt(item.localActiveJobs)}</td>
                  <td className="text-right font-mono text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {item.staleHours !== null ? `${fmt(item.staleHours)}h` : '—'}
                    </span>
                  </td>
                  <td className="max-w-md truncate font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }} title={item.error || ''}>
                    {item.error || '超过 48h 未观测到上游新抓取'}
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
