'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, HeartPulse, Radio } from 'lucide-react';
import { AdminSectionCard, AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';

export type ServiceHealthData = {
  overview: {
    callCount: number;
    successfulCalls: number;
    failedCalls: number;
    providersWithCalls: number;
    lastCallAt: string | null;
  };
  providers: Array<{
    provider: string;
    callCount: number;
    successfulCalls: number;
    failedCalls: number;
    successRate: number;
    averageDurationMs: number | null;
    lastCallAt: string | null;
    status: 'healthy' | 'warning' | 'degraded' | 'unknown';
  }>;
  jobSync: Array<{
    sourceSystem: string;
    lastIncrementalSuccessAt: string | null;
    consecutiveFailures: number;
    status: 'healthy' | 'running' | 'degraded' | 'stale' | 'unknown';
  }>;
};

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function healthTone(status: string): StatusTone {
  if (status === 'healthy') return 'emerald';
  if (status === 'running') return 'lime';
  if (status === 'warning' || status === 'stale') return 'amber';
  if (status === 'degraded') return 'rose';
  return 'slate';
}

const SYNC_STATUS_RANK: Record<string, number> = {
  degraded: 0,
  stale: 1,
  running: 2,
  healthy: 3,
  unknown: 4,
};

function healthLabel(status: string): string {
  return (
    {
      healthy: '正常',
      running: '运行中',
      warning: '告警',
      stale: '滞后',
      degraded: '异常',
      unknown: '未知',
    }[status] || status
  );
}

export function OverviewHealthPulse({
  health,
  loading,
  onOpenSync,
}: {
  health: ServiceHealthData | null;
  loading: boolean;
  onOpenSync?: () => void;
}) {
  const [syncExpanded, setSyncExpanded] = useState(false);
  const [syncFilter, setSyncFilter] = useState<'all' | 'issues' | 'healthy'>('all');

  const degradedProviders =
    health?.providers.filter((p) => p.status === 'degraded' || p.status === 'warning').length ?? 0;
  const staleSyncs =
    health?.jobSync.filter((s) => s.status === 'stale' || s.status === 'degraded').length ?? 0;
  const overallSuccessRate =
    health && health.overview.callCount > 0
      ? ((health.overview.successfulCalls / health.overview.callCount) * 100).toFixed(1)
      : '100.0';

  const syncStats = useMemo(() => {
    const list = [...(health?.jobSync ?? [])].sort(
      (a, b) =>
        (SYNC_STATUS_RANK[a.status] ?? 9) - (SYNC_STATUS_RANK[b.status] ?? 9) ||
        a.sourceSystem.localeCompare(b.sourceSystem),
    );
    let healthy = 0;
    let stale = 0;
    let degraded = 0;
    let running = 0;
    let unknown = 0;
    for (const s of list) {
      if (s.status === 'healthy') healthy += 1;
      else if (s.status === 'stale') stale += 1;
      else if (s.status === 'degraded') degraded += 1;
      else if (s.status === 'running') running += 1;
      else unknown += 1;
    }
    const issues = list.filter((s) => s.status === 'degraded' || s.status === 'stale');
    return { list, issues, healthy, stale, degraded, running, unknown };
  }, [health?.jobSync]);

  const visibleSyncs = useMemo(() => {
    if (syncFilter === 'issues') return syncStats.issues;
    if (syncFilter === 'healthy') return syncStats.list.filter((s) => s.status === 'healthy');
    return syncStats.list;
  }, [syncFilter, syncStats]);

  return (
    <AdminSectionCard
      title="近 24 小时底层服务与采集心跳"
      actions={
        <div className="flex items-center gap-1.5">
          {health ? (
            <AdminStatusPill
              label={degradedProviders + staleSyncs === 0 ? '全链路正常' : `${degradedProviders + staleSyncs} 项异常`}
              tone={degradedProviders + staleSyncs === 0 ? 'emerald' : 'amber'}
              pulse={degradedProviders + staleSyncs > 0}
            />
          ) : null}
          {onOpenSync ? (
            <button type="button" onClick={onOpenSync} className="ops-btn ops-btn-sm">
              <Radio className="h-3 w-3" />采集控制台
            </button>
          ) : null}
        </div>
      }
    >
      {loading && !health ? (
        <div className="grid gap-2.5 md:grid-cols-3">
          <div className="ops-skeleton h-14" />
          <div className="ops-skeleton h-14" />
          <div className="ops-skeleton h-14" />
        </div>
      ) : health ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="ops-inset p-4">
            <div className="flex items-center justify-between text-[13px]" style={{ color: 'var(--ops-muted)' }}>
              <span className="inline-flex items-center gap-2 font-medium">
                <HeartPulse className="h-4 w-4" />AI 接口可用率
              </span>
              <span className="font-display text-lg font-semibold tabular-nums" style={{ color: 'var(--ops-ink)' }}>
                {overallSuccessRate}%
              </span>
            </div>
            <p className="mt-2 text-xs tabular-nums" style={{ color: 'var(--ops-muted)' }}>
              24h 调用 {fmt(health.overview.callCount)} 次 · 失败 {fmt(health.overview.failedCalls)} 次
            </p>
          </div>

          <div className="ops-inset p-4">
            <div className="mb-2.5 text-xs font-semibold" style={{ color: 'var(--ops-muted)' }}>
              模型与语音网关
            </div>
            <div className="flex flex-wrap gap-1.5">
              {health.providers.length === 0 ? (
                <span className="text-xs" style={{ color: 'var(--ops-muted-2)' }}>近 24h 无调用</span>
              ) : (
                health.providers.map((p) => (
                  <AdminStatusPill
                    key={p.provider}
                    label={`${p.provider} ${p.successRate}%`}
                    tone={healthTone(p.status)}
                  />
                ))
              )}
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold" style={{ color: 'var(--ops-muted)' }}>
                采集器通道状态（{syncStats.list.length}）
              </span>
              {syncStats.list.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setSyncExpanded((prev) => !prev)}
                  className="ops-btn ops-btn-sm"
                  aria-expanded={syncExpanded}
                >
                  {syncExpanded ? (
                    <>收起 <ChevronUp className="h-3.5 w-3.5" /></>
                  ) : (
                    <>展开全部 <ChevronDown className="h-3.5 w-3.5" /></>
                  )}
                </button>
              ) : null}
            </div>
            {syncStats.list.length === 0 ? (
              <p className="mt-2.5 text-xs" style={{ color: 'var(--ops-muted-2)' }}>暂无心跳</p>
            ) : (
              <div className="mt-2.5 space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {syncStats.healthy > 0 ? <AdminStatusPill label={`正常 ${syncStats.healthy}`} tone="emerald" /> : null}
                  {syncStats.running > 0 ? <AdminStatusPill label={`运行中 ${syncStats.running}`} tone="lime" pulse /> : null}
                  {syncStats.stale > 0 ? <AdminStatusPill label={`滞后 ${syncStats.stale}`} tone="amber" /> : null}
                  {syncStats.degraded > 0 ? <AdminStatusPill label={`异常 ${syncStats.degraded}`} tone="rose" /> : null}
                  {syncStats.unknown > 0 ? <AdminStatusPill label={`未知 ${syncStats.unknown}`} tone="slate" /> : null}
                </div>
                {!syncExpanded && syncStats.issues.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {syncStats.issues.slice(0, 2).map((s) => (
                      <AdminStatusPill
                        key={s.sourceSystem}
                        label={`${s.sourceSystem} · ${healthLabel(s.status)}`}
                        tone={healthTone(s.status)}
                      />
                    ))}
                    {syncStats.issues.length > 2 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSyncFilter('issues');
                          setSyncExpanded(true);
                        }}
                        className="text-xs font-medium underline underline-offset-2"
                        style={{ color: 'var(--ops-muted)' }}
                      >
                        +{syncStats.issues.length - 2} 项异常
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {syncExpanded && syncStats.list.length > 0 ? (
            <div className="ops-inset space-y-3 p-4 lg:col-span-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSyncFilter('all')}
                    className={`ops-btn ops-btn-sm ${syncFilter === 'all' ? 'ops-btn-primary' : ''}`}
                  >
                    全部 ({syncStats.list.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncFilter('issues')}
                    className={`ops-btn ops-btn-sm ${syncFilter === 'issues' ? 'ops-btn-primary' : ''}`}
                  >
                    异常 / 滞后 ({syncStats.issues.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncFilter('healthy')}
                    className={`ops-btn ops-btn-sm ${syncFilter === 'healthy' ? 'ops-btn-primary' : ''}`}
                  >
                    正常 ({syncStats.healthy})
                  </button>
                </div>
                <button type="button" onClick={() => setSyncExpanded(false)} className="ops-btn ops-btn-sm">
                  收起通道列表 <ChevronUp className="h-3.5 w-3.5" />
                </button>
              </div>
              {visibleSyncs.length === 0 ? (
                <p className="py-3 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>该筛选下无通道记录</p>
              ) : (
                <div className="flex max-h-64 flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {visibleSyncs.map((s) => (
                    <AdminStatusPill
                      key={s.sourceSystem}
                      label={`${s.sourceSystem} · ${healthLabel(s.status)}`}
                      tone={healthTone(s.status)}
                      pulse={s.status === 'running'}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-xs" style={{ color: 'var(--ops-muted)' }}>未读取到健康遥测数据</p>
      )}
    </AdminSectionCard>
  );
}

export function CompactBarList({ items }: { items: [string, number][] }) {
  const max = Math.max(...items.map(([, count]) => count), 1);
  if (items.length === 0) {
    return <p className="py-4 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无统计数据</p>;
  }
  return (
    <div className="space-y-3">
      {items.map(([name, count]) => {
        const pct = Math.max(4, Math.round((count / max) * 100));
        return (
          <div key={name} className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px]">
              <span className="truncate font-medium" style={{ color: 'var(--ops-ink-2)' }}>{name}</span>
              <span className="font-medium tabular-nums" style={{ color: 'var(--ops-muted)' }}>{fmt(count)}</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
              <div
                className="h-full rounded-full"
                style={{ width: `${pct}%`, backgroundColor: 'var(--ops-accent)' }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function TrendBars({
  days,
}: {
  days: Array<{ date: string; resumes: number; applications: number; aiMatches: number }>;
}) {
  if (days.length === 0) {
    return <p className="py-8 text-center text-sm" style={{ color: 'var(--ops-muted)' }}>暂无趋势数据</p>;
  }
  const totals = days.map((d) => d.resumes + d.applications + d.aiMatches);
  const max = Math.max(...totals, 1);

  return (
    <div className="grid grid-cols-7 gap-3 pt-2">
      {days.map((d, idx) => {
        const sum = totals[idx];
        const heightPct = Math.max(8, Math.round((sum / max) * 100));
        return (
          <div key={d.date} className="flex flex-col items-center gap-2">
            <span className="text-xs font-semibold tabular-nums" style={{ color: 'var(--ops-ink)' }}>
              {fmt(sum)}
            </span>
            <div
              className="flex h-36 w-full max-w-[44px] items-end rounded-xl p-1"
              style={{ backgroundColor: 'var(--ops-subtle)' }}
              title={`${d.date}：简历 ${d.resumes} / 网申 ${d.applications}`}
            >
              <div
                className="w-full rounded-lg"
                style={{ height: `${heightPct}%`, backgroundColor: 'var(--ops-accent)' }}
              />
            </div>
            <span className="font-mono text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
              {d.date.slice(5)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
