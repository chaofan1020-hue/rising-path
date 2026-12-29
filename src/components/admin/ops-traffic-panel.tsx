'use client';

import { useEffect } from 'react';
import { ArrowUpRight, Clock, Globe, Network, TrendingUp, Users } from 'lucide-react';
import {
  AdminBanner,
  AdminSectionCard,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { TrafficTrendChart } from '@/components/admin/ops-traffic-widgets';
import { useOpsRouter } from '@/components/admin-shell';
import { useAdminQuery } from '@/lib/admin-client-cache';
import type { AdminSiteTrafficData } from '@/app/api/admin/traffic/route';

type RangeKey = '7d' | '30d' | '90d' | 'all';

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function formatDelta(today: number, yesterday: number): { text: string; color: string } {
  const diff = today - yesterday;
  if (diff > 0) return { text: `较昨日 +${fmt(diff)}`, color: '#10b981' };
  if (diff < 0) return { text: `较昨日 ${fmt(diff)}`, color: '#f59e0b' };
  return { text: '与昨日持平', color: 'var(--ops-muted)' };
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

export function OpsTrafficPanel({
  range,
  refreshSignal,
}: {
  range: RangeKey;
  refreshSignal: number;
}) {
  const { navigate } = useOpsRouter();
  const daysParam = range === '7d' ? '7' : range === '30d' ? '30' : range === '90d' ? '90' : 'all';

  const query = useAdminQuery<{ data?: AdminSiteTrafficData | null }>(
    `/api/admin/traffic?days=${daysParam}&recentLimit=10`,
    { staleMs: 30_000 },
  );

  useEffect(() => {
    if (refreshSignal > 0) {
      void query.reload(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const data = query.data?.data ?? null;

  if (!data && query.initialLoading) {
    return (
      <AdminSectionCard title="全站访问流量摘要">
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="ops-skeleton h-24 w-full" />
          ))}
        </div>
      </AdminSectionCard>
    );
  }

  if (query.error && !data) {
    return (
      <AdminSectionCard title="全站访问流量摘要">
        <AdminBanner tone="error" message={query.error} />
      </AdminSectionCard>
    );
  }

  if (!data) return null;

  const uvDelta = formatDelta(data.today.uv, data.yesterday.uv);
  const ipDelta = formatDelta(data.today.uniqueIps, data.yesterday.uniqueIps);
  const mobilePct = data.today.pv > 0 ? Math.round((data.today.mobilePv / data.today.pv) * 100) : 0;
  const sess = data.sessionMetrics;

  return (
    <AdminSectionCard
      title="全站访问流量摘要"
      description={`原始明细滚动保留 ${data.retentionDays} 天、小时与日级汇总永久保存 · 完整 7×24 双时区热力图、留存、渠道与搜索词请进入左侧「流量分析」`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <AdminStatusPill label={`今日 ${fmt(data.today.uv)} 访客`} tone="lime" pulse />
          <button
            type="button"
            className="ops-btn ops-btn-primary ops-btn-sm"
            onClick={() => navigate({ view: 'traffic' })}
          >
            进入深度流量与时段分析 <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="ops-inset p-4">
            <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <span className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" />今日独立访客 (UV)
              </span>
              <span className="font-mono text-[11px]">{data.today.date.slice(5)}</span>
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.today.uv)}</div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span style={{ color: uvDelta.color }}>{uvDelta.text}</span>
              <span style={{ color: 'var(--ops-muted)' }}>已登录 {fmt(data.today.authedUv)}</span>
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Network className="h-3.5 w-3.5" />今日独立 IP / PV
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {fmt(data.today.uniqueIps)} / {fmt(data.today.pv)}
            </div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span style={{ color: ipDelta.color }}>{ipDelta.text}</span>
              <span style={{ color: 'var(--ops-muted)' }}>移动端 {mobilePct}%</span>
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Clock className="h-3.5 w-3.5" />周期会话与平均停留
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {sess ? `${fmt(sess.sessions)} 次` : `${fmt(data.totals.uv)} UV`}
            </div>
            <div className="mt-1 flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
              <span>{sess ? `均停 ${formatSec(sess.avgSessionSeconds)}` : `累计 PV ${fmt(data.totals.pv)}`}</span>
              <span>{sess ? `跳出率 ${sess.bounceRate}%` : `${data.totals.days} 天`}</span>
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Globe className="h-3.5 w-3.5" />近 {data.totals.days} 天累计 UV
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.totals.uv)}</div>
            <div className="mt-1 flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
              <span className="inline-flex items-center gap-1"><TrendingUp className="h-3 w-3" />PV {fmt(data.totals.pv)}</span>
              <span>{sess ? `老客 ${fmt(sess.returningVisitors)} 人` : `覆盖 ${data.topCountries.length} 地区`}</span>
            </div>
          </div>
        </div>

        <TrafficTrendChart days={data.totals.days} series={data.dailySeries} />
      </div>
    </AdminSectionCard>
  );
}
