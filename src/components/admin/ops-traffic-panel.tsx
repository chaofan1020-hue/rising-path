'use client';

import { useEffect, useState } from 'react';
import { Eye, EyeOff, Globe, Network, TrendingUp, Users } from 'lucide-react';
import {
  AdminBanner,
  AdminSectionCard,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { CompactBarList } from '@/components/admin/overview-widgets';
import {
  formatPathLabel,
  TrafficRecentTable,
  TrafficTrendChart,
} from '@/components/admin/ops-traffic-widgets';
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

export function OpsTrafficPanel({
  range,
  refreshSignal,
}: {
  range: RangeKey;
  refreshSignal: number;
}) {
  const { openStudent } = useOpsRouter();
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const [geoMode, setGeoMode] = useState<'cities' | 'countries'>('cities');
  const [maskIps, setMaskIps] = useState(false);

  const query = useAdminQuery<{ data?: AdminSiteTrafficData | null }>(
    `/api/admin/traffic?days=${days}&recentLimit=60`,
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
      <AdminSectionCard title="全站访问流量与访客 IP 监控">
        <div className="space-y-4">
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="ops-skeleton h-24 w-full" />
            ))}
          </div>
          <div className="ops-skeleton h-56 w-full" />
        </div>
      </AdminSectionCard>
    );
  }

  if (query.error && !data) {
    return (
      <AdminSectionCard title="全站访问流量与访客 IP 监控">
        <AdminBanner tone="error" message={query.error} />
      </AdminSectionCard>
    );
  }

  if (!data) return null;

  const uvDelta = formatDelta(data.today.uv, data.yesterday.uv);
  const ipDelta = formatDelta(data.today.uniqueIps, data.yesterday.uniqueIps);
  const mobilePct = data.today.pv > 0 ? Math.round((data.today.mobilePv / data.today.pv) * 100) : 0;
  const avgDailyUv = data.totals.days > 0 ? Math.round(data.totals.uv / data.totals.days) : 0;

  const totalDevices = Math.max(
    1,
    data.devices.desktop + data.devices.mobile + data.devices.tablet,
  );
  const desktopPct = Math.round((data.devices.desktop / totalDevices) * 100);
  const mobileDevPct = Math.round((data.devices.mobile / totalDevices) * 100);
  const tabletPct = Math.max(0, 100 - desktopPct - mobileDevPct);

  const geoItems: [string, number][] =
    geoMode === 'cities'
      ? data.topCities.map((c) => [c.label, c.uv])
      : data.topCountries.map((c) => [c.label, c.uv]);
  const pathItems: [string, number][] = data.topPaths.map((p) => [formatPathLabel(p.label), p.pv]);
  const refItems: [string, number][] = data.topReferrers.map((r) => [r.label, r.uv]);

  return (
    <AdminSectionCard
      title="全站访问流量与访客 IP 监控"
      description={`实时统计官网与工作台每日 UV、独立 IP 与 PV 走势 · 原始 IP 明细滚动保留 ${data.retentionDays} 天并自动归档日统计`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <AdminStatusPill label={`今日 ${fmt(data.today.uv)} 访客`} tone="lime" pulse />
          <button
            type="button"
            className="ops-btn ops-btn-sm"
            onClick={() => setMaskIps((v) => !v)}
            title="投屏演示时可一键脱敏访客 IP 尾段"
          >
            {maskIps ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {maskIps ? '显示完整 IP' : '脱敏 IP'}
          </button>
        </div>
      }
    >
      <div className="space-y-6">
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
              <Network className="h-3.5 w-3.5" />今日独立 IP 数
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.today.uniqueIps)}</div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span style={{ color: ipDelta.color }}>{ipDelta.text}</span>
              <span style={{ color: 'var(--ops-muted)' }}>覆盖 {data.topCountries.length} 地区</span>
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <TrendingUp className="h-3.5 w-3.5" />今日页面访问 (PV)
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.today.pv)}</div>
            <div className="mt-1 flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
              <span>昨日 {fmt(data.yesterday.pv)}</span>
              <span>移动端 {mobilePct}%</span>
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Globe className="h-3.5 w-3.5" />近 {data.totals.days} 天累计 UV
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.totals.uv)}</div>
            <div className="mt-1 flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
              <span>累计 PV {fmt(data.totals.pv)}</span>
              <span>日均 {fmt(avgDailyUv)} UV</span>
            </div>
          </div>
        </div>

        <TrafficTrendChart days={data.totals.days} series={data.dailySeries} />

        <div className="grid gap-4 lg:grid-cols-3">
          <div className="ops-inset p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">访客归属地 Top 8（按 UV）</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setGeoMode('cities')}
                  className={`ops-btn ops-btn-sm ${geoMode === 'cities' ? 'ops-btn-primary' : ''}`}
                >
                  城市
                </button>
                <button
                  type="button"
                  onClick={() => setGeoMode('countries')}
                  className={`ops-btn ops-btn-sm ${geoMode === 'countries' ? 'ops-btn-primary' : ''}`}
                >
                  国家
                </button>
              </div>
            </div>
            <CompactBarList items={geoItems} />
          </div>

          <div className="ops-inset p-4">
            <div className="mb-3 text-xs font-semibold">热门访问页面 Top 8（按 PV）</div>
            <CompactBarList items={pathItems} />
          </div>

          <div className="ops-inset flex flex-col justify-between gap-4 p-4">
            <div>
              <div className="mb-3 text-xs font-semibold">流量来源渠道 Top 8（按 UV）</div>
              <CompactBarList items={refItems} />
            </div>
            <div className="border-t pt-3" style={{ borderColor: 'var(--ops-border)' }}>
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
                <span>终端占比</span>
                <span className="tabular-nums">
                  桌面 {desktopPct}% · 手机 {mobileDevPct}%{tabletPct > 0 ? ` · 平板 ${tabletPct}%` : ''}
                </span>
              </div>
              <div className="flex h-2 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                <div style={{ width: `${desktopPct}%`, backgroundColor: '#10b981' }} />
                <div style={{ width: `${mobileDevPct}%`, backgroundColor: '#f59e0b' }} />
                {tabletPct > 0 ? <div style={{ width: `${tabletPct}%`, backgroundColor: '#0ea5e9' }} /> : null}
              </div>
            </div>
          </div>
        </div>

        <TrafficRecentTable
          visits={data.recentVisits}
          maskIps={maskIps}
          onOpenStudent={(userId) => openStudent(userId, 'overview')}
        />
      </div>
    </AdminSectionCard>
  );
}
