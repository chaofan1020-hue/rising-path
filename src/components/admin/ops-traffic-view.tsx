'use client';

import { useState } from 'react';
import {
  Clock,
  Download,
  RefreshCw,
  Repeat,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import { TrafficTrendChart } from '@/components/admin/ops-traffic-widgets';
import { OpsTrafficHeatmapSection } from '@/components/admin/ops-traffic-heatmap';
import { OpsTrafficChannelsSection } from '@/components/admin/ops-traffic-channels';
import {
  OpsTrafficBehaviorSection,
  OpsTrafficSpeedAndSessionsSection,
} from '@/components/admin/ops-traffic-behavior';
import { useOpsRouter } from '@/components/admin-shell';
import { useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import type { AdminTrafficDeepData, TrafficRangeKey } from '@/lib/admin-traffic-types';

type SubTab = 'time' | 'channels' | 'behavior' | 'sessions';

const RANGE_TABS: Array<{ id: TrafficRangeKey; label: string }> = [
  { id: '1d', label: '今日' },
  { id: '7d', label: '7天' },
  { id: '30d', label: '30天' },
  { id: '90d', label: '90天' },
  { id: '180d', label: '180天' },
  { id: '365d', label: '1年' },
  { id: 'all', label: '全部累计' },
];

const SUB_TABS: Array<{ id: SubTab; label: string }> = [
  { id: 'time', label: '进站与时段热力图' },
  { id: 'channels', label: '渠道归因与留存' },
  { id: 'behavior', label: '搜索与官网投递' },
  { id: 'sessions', label: '访问速度与会话明细' },
];

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m} 分钟` : `${m}分${rem}秒`;
}

function DeltaBadge({ pct, invert = false }: { pct: number | null; invert?: boolean }) {
  if (pct === null) return <span className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>无上期对比</span>;
  const up = pct >= 0;
  const good = invert ? !up : up;
  return (
    <span
      className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold tabular-nums"
      style={{ color: good ? '#10b981' : '#f59e0b' }}
    >
      {up ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
      环比 {up ? '+' : ''}{pct}%
    </span>
  );
}

export function OpsTrafficView() {
  const { openStudent } = useOpsRouter();
  const [range, setRange] = useState<TrafficRangeKey>('30d');
  const [subTab, setSubTab] = useState<SubTab>('time');
  const [exportKind, setExportKind] = useState<'daily' | 'hourly' | 'sessions' | 'searches'>('daily');

  const query = useAdminQuery<{ data?: AdminTrafficDeepData | null }>(
    `/api/admin/traffic/deep?range=${range}`,
    { staleMs: 40_000 },
  );
  const data = query.data?.data ?? null;

  const triggerExport = () => {
    window.open(`/api/admin/traffic/export?range=${encodeURIComponent(range)}&kind=${exportKind}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <AdminPageShell
      title="流量与时段分析"
      permission={ADMIN_PERMISSIONS.dashboardRead}
      refreshing={query.refreshing}
      tabs={<AdminSegmentedTabs items={RANGE_TABS} value={range} onChange={setRange} />}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={exportKind}
            onChange={(e) => setExportKind(e.target.value as typeof exportKind)}
            className="ops-input h-8 w-28 text-xs"
            aria-label="选择导出报表类型"
          >
            <option value="daily">日趋势 CSV</option>
            <option value="hourly">24h时段 CSV</option>
            <option value="sessions">会话明细 CSV</option>
            <option value="searches">搜索词 CSV</option>
          </select>
          <button type="button" onClick={triggerExport} className="ops-btn">
            <Download className="h-3.5 w-3.5" />导出
          </button>
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-6">
        {query.error ? <AdminBanner tone="error" message={query.error} /> : null}

        {!data && query.initialLoading ? (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => <div key={i} className="ops-skeleton h-28 w-full" />)}
            </div>
            <div className="ops-skeleton h-72 w-full" />
          </div>
        ) : data ? (
          <>
            {/* Top 4 Hero KPIs */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="ops-panel p-5">
                <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
                  <span className="inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5" />周期独立访客 (UV)</span>
                  <AdminStatusPill label={`${data.days} 天`} tone="lime" />
                </div>
                <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.summary.uv)}</div>
                <div className="mt-1.5 flex items-center justify-between text-xs">
                  <DeltaBadge pct={data.summary.prevPeriod.uvDeltaPct} />
                  <span style={{ color: 'var(--ops-muted)' }}>已登录 {fmt(data.summary.authedUv)}</span>
                </div>
              </div>

              <div className="ops-panel p-5">
                <div className="flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
                  <span>进站总会话 (Sessions)</span>
                  <span className="font-mono text-[11px]">PV {fmt(data.summary.pv)}</span>
                </div>
                <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(data.summary.sessions)}</div>
                <div className="mt-1.5 flex items-center justify-between text-xs">
                  <DeltaBadge pct={data.summary.prevPeriod.sessionsDeltaPct} />
                  <span style={{ color: 'var(--ops-muted)' }}>人均 {data.summary.pagesPerSession} 页/次</span>
                </div>
              </div>

              <div className="ops-panel p-5">
                <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
                  <Clock className="h-3.5 w-3.5" />平均单次停留时长
                </div>
                <div className="font-display mt-2 text-2xl font-bold tabular-nums">
                  {formatDuration(data.summary.avgSessionSeconds)}
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs">
                  <DeltaBadge pct={data.summary.prevPeriod.activeMinutesDeltaPct} />
                  <span style={{ color: 'var(--ops-muted)' }}>累计 {fmt(Math.round(data.summary.totalActiveMinutes))} 分钟</span>
                </div>
              </div>

              <div className="ops-panel p-5">
                <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
                  <Repeat className="h-3.5 w-3.5" />跳出率 & 回访占比
                </div>
                <div className="font-display mt-2 text-2xl font-bold tabular-nums">
                  {data.summary.bounceRatePct}%
                </div>
                <div className="mt-1.5 flex items-center justify-between text-xs" style={{ color: 'var(--ops-muted)' }}>
                  <span>新客 {fmt(data.summary.newVisitors)} / 老客 {fmt(data.summary.returningVisitors)}</span>
                  <strong style={{ color: 'var(--ops-ink)' }}>回访 {data.summary.returningRatePct}%</strong>
                </div>
              </div>
            </div>

            {/* Daily Trend */}
            <AdminSectionCard
              title={`每日流量趋势（${data.fromDate} ~ ${data.toDate}）`}
              description={`原始访问/会话/行为明细滚动保留 ${data.retentionDays} 天，小时级与日级汇总表永久保存不丢失`}
            >
              <TrafficTrendChart
                days={data.days}
                series={data.dailySeries.map((d) => ({
                  date: d.date,
                  pv: d.pv,
                  uv: d.uv,
                  uniqueIps: d.uniqueIps,
                  authedUv: d.authedUv,
                  mobilePv: 0,
                }))}
              />
            </AdminSectionCard>

            {/* Sub-Tab Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <AdminSegmentedTabs items={SUB_TABS} value={subTab} onChange={setSubTab} />
              <span className="font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                更新时间 {new Date(data.generatedAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} (UTC+8)
              </span>
            </div>

            {subTab === 'time' ? <OpsTrafficHeatmapSection data={data} /> : null}
            {subTab === 'channels' ? <OpsTrafficChannelsSection data={data} /> : null}
            {subTab === 'behavior' ? <OpsTrafficBehaviorSection data={data} /> : null}
            {subTab === 'sessions' ? (
              <OpsTrafficSpeedAndSessionsSection data={data} onOpenStudent={(uid) => openStudent(uid, 'overview')} />
            ) : null}
          </>
        ) : null}
      </div>
    </AdminPageShell>
  );
}
