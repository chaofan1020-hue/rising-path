'use client';

import Link from 'next/link';
import { HeartPulse, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
  if (status === 'running') return 'sky';
  if (status === 'warning' || status === 'stale') return 'amber';
  if (status === 'degraded') return 'rose';
  return 'slate';
}

function healthLabel(status: string): string {
  return (
    {
      healthy: '正常',
      running: '同步中',
      warning: '有告警',
      stale: '已滞后',
      degraded: '异常',
      unknown: '未知',
    }[status] || status
  );
}

export function OverviewHealthPulse({
  health,
  loading,
}: {
  health: ServiceHealthData | null;
  loading: boolean;
}) {
  const degradedProviders = health?.providers.filter((p) => p.status === 'degraded' || p.status === 'warning').length ?? 0;
  const staleSyncs = health?.jobSync.filter((s) => s.status === 'stale' || s.status === 'degraded').length ?? 0;
  const overallSuccessRate =
    health && health.overview.callCount > 0
      ? ((health.overview.successfulCalls / health.overview.callCount) * 100).toFixed(1)
      : '100.0';

  return (
    <AdminSectionCard
      title="系统与采集健康脉搏（近 24 小时）"
      description="聚合已记录的 AI 调用日志与岗位增量同步心跳，不触发外部探测"
      actions={
        <div className="flex items-center gap-2">
          {health ? (
            <AdminStatusPill
              label={degradedProviders + staleSyncs === 0 ? '全链路健康' : `${degradedProviders + staleSyncs} 项需关注`}
              tone={degradedProviders + staleSyncs === 0 ? 'emerald' : 'amber'}
              pulse={degradedProviders + staleSyncs > 0}
            />
          ) : null}
          <Button variant="outline" size="sm" className="h-7 text-xs" asChild>
            <Link href="/admin/jobs?tab=sync">
              <Radio className="mr-1 h-3 w-3" />
              采集监控
            </Link>
          </Button>
        </div>
      }
    >
      {loading && !health ? (
        <div className="grid gap-3 md:grid-cols-3">
          <div className="admin-skeleton h-16" />
          <div className="admin-skeleton h-16" />
          <div className="admin-skeleton h-16" />
        </div>
      ) : health ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="admin-inset p-3.5">
            <div className="flex items-center justify-between text-xs" style={{ color: 'var(--admin-muted)' }}>
              <span className="inline-flex items-center gap-1.5">
                <HeartPulse className="h-3.5 w-3.5" />
                AI 服务成功率
              </span>
              <span className="tabular-nums font-semibold" style={{ color: 'var(--admin-ink)' }}>
                {overallSuccessRate}%
              </span>
            </div>
            <p className="mt-2 text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
              24h 调用 {fmt(health.overview.callCount)} 次 · 失败 {fmt(health.overview.failedCalls)} 次
            </p>
          </div>

          <div className="admin-inset p-3.5">
            <div className="mb-2 text-xs font-medium" style={{ color: 'var(--admin-muted)' }}>
              模型供应商
            </div>
            <div className="flex flex-wrap gap-1.5">
              {health.providers.length === 0 ? (
                <span className="text-xs" style={{ color: 'var(--admin-muted-2)' }}>暂无调用记录</span>
              ) : (
                health.providers.map((p) => (
                  <AdminStatusPill key={p.provider} label={`${p.provider} · ${p.successRate}%`} tone={healthTone(p.status)} />
                ))
              )}
            </div>
          </div>

          <div className="admin-inset p-3.5">
            <div className="mb-2 text-xs font-medium" style={{ color: 'var(--admin-muted)' }}>
              岗位同步通道
            </div>
            <div className="flex flex-wrap gap-1.5">
              {health.jobSync.length === 0 ? (
                <span className="text-xs" style={{ color: 'var(--admin-muted-2)' }}>暂无同步记录</span>
              ) : (
                health.jobSync.map((s) => (
                  <AdminStatusPill
                    key={s.sourceSystem}
                    label={`${s.sourceSystem} · ${healthLabel(s.status)}`}
                    tone={healthTone(s.status)}
                    pulse={s.status === 'running'}
                  />
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        <p className="text-xs" style={{ color: 'var(--admin-muted)' }}>当前环境未返回健康数据</p>
      )}
    </AdminSectionCard>
  );
}

export function CompactBarList({ items }: { items: [string, number][] }) {
  const max = Math.max(...items.map(([, count]) => count), 1);
  if (items.length === 0) {
    return <p className="py-8 text-center text-xs" style={{ color: 'var(--admin-muted)' }}>暂无分布数据</p>;
  }
  return (
    <div className="space-y-3">
      {items.map(([label, count]) => {
        const pct = Math.max(4, Math.round((count / max) * 100));
        return (
          <div key={label} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="truncate pr-3 font-medium" style={{ color: 'var(--admin-ink)' }}>
                {label}
              </span>
              <span className="shrink-0 tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                {fmt(count)}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--admin-sur-2)' }}>
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${pct}%`, backgroundColor: 'var(--admin-ink)' }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function TrendBars({ days }: { days: Array<{ date: string; resumes: number; applications: number }> }) {
  const max = Math.max(...days.map((d) => Math.max(d.resumes, d.applications)), 1);
  if (days.length === 0) {
    return <p className="py-10 text-center text-xs" style={{ color: 'var(--admin-muted)' }}>暂无趋势数据</p>;
  }
  return (
    <div>
      <div className="flex h-40 items-end gap-2 sm:gap-3">
        {days.map((day) => {
          const rHeight = day.resumes ? Math.max(8, Math.round((day.resumes / max) * 100)) : 3;
          const aHeight = day.applications ? Math.max(8, Math.round((day.applications / max) * 100)) : 3;
          const shortDate = new Date(day.date).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
          return (
            <div key={day.date} className="group flex h-full flex-1 flex-col items-center justify-end gap-2">
              <div className="flex h-32 w-full items-end justify-center gap-1">
                <div
                  className="w-3 rounded-t-md bg-emerald-500/85 transition-opacity group-hover:opacity-100"
                  style={{ height: `${rHeight}%`, opacity: day.resumes ? 0.9 : 0.2 }}
                  title={`${shortDate} 简历 ${day.resumes}`}
                />
                <div
                  className="w-3 rounded-t-md transition-opacity group-hover:opacity-100"
                  style={{ height: `${aHeight}%`, backgroundColor: 'var(--admin-ink)', opacity: day.applications ? 0.78 : 0.16 }}
                  title={`${shortDate} 投递 ${day.applications}`}
                />
              </div>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                {shortDate}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-end gap-4 text-[11px]" style={{ color: 'var(--admin-muted)' }}>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-xs bg-emerald-500" />
          简历上传
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-xs" style={{ backgroundColor: 'var(--admin-ink)' }} />
          投递记录
        </span>
      </div>
    </div>
  );
}
