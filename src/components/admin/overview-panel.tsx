'use client';

import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BriefcaseBusiness,
  Dna,
  FileText,
  Inbox,
  Mic2,
  RefreshCw,
  Send,
  Users,
} from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
} from '@/components/admin/ui-primitives';
import {
  CompactBarList,
  OverviewHealthPulse,
  TrendBars,
  type ServiceHealthData,
} from '@/components/admin/overview-widgets';
import { OpsUpgradeInsights } from '@/components/admin/ops-upgrade-insights';
import { OpsTrafficPanel } from '@/components/admin/ops-traffic-panel';
import { useOpsRouter } from '@/components/admin-shell';
import { useAdminQuery, writeAdminCache } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { studentDisplayName, studentPublicCode } from '@/lib/admin-student-identity';
import type { AdminAnalyticsData as AnalyticsData } from '@/lib/admin-analytics';

type RangeKey = '7d' | '30d' | '90d' | 'all';

const RANGE_TABS: Array<{ id: RangeKey; label: string }> = [
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: '90d', label: '近 90 天' },
  { id: 'all', label: '全部累计' },
];

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

export function AdminOverviewPanel({ initialAnalytics }: { initialAnalytics: AnalyticsData | null }) {
  const { navigate, openStudent } = useOpsRouter();
  const [range, setRange] = useState<RangeKey>('7d');
  const [insightsRefresh, setInsightsRefresh] = useState(0);

  useEffect(() => {
    if (initialAnalytics) {
      writeAdminCache('/api/admin/analytics?range=7d', { data: initialAnalytics });
    }
  }, [initialAnalytics]);

  const analyticsQuery = useAdminQuery<{ data: AnalyticsData | null }>(
    `/api/admin/analytics?range=${range}`,
    { staleMs: 60_000 },
  );
  const healthQuery = useAdminQuery<{ data: ServiceHealthData | null }>(
    '/api/admin/service-health?range=24h',
    { staleMs: 45_000 },
  );
  const pendingSubQuery = useAdminQuery<{ meta?: { total?: number } }>(
    '/api/admin/job-submissions?page=1&pageSize=1&status=pending',
    { staleMs: 45_000 },
  );
  const pendingDnaQuery = useAdminQuery<{ items?: unknown[] }>(
    '/api/admin/dna-feedback?status=pending_review',
    { staleMs: 45_000 },
  );

  const analytics = analyticsQuery.data?.data ?? (range === '7d' ? initialAnalytics : null);
  const pendingSubmissions = Number(pendingSubQuery.data?.meta?.total || 0);
  const pendingDnaCount = Array.isArray(pendingDnaQuery.data?.items)
    ? pendingDnaQuery.data.items.length
    : 0;

  const topRegions = Object.entries(analytics?.charts.jobsByRegion || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const topDirections = Object.entries(analytics?.charts.jobsByDirection || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  return (
    <AdminPageShell
      title="全局监控"
      permission={ADMIN_PERMISSIONS.dashboardRead}
      refreshing={analyticsQuery.refreshing || healthQuery.refreshing}
      tabs={<AdminSegmentedTabs items={RANGE_TABS} value={range} onChange={setRange} />}
      actions={
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="ops-btn"
            onClick={() => navigate({ view: 'voices' })}
          >
            <Mic2 className="h-3.5 w-3.5" />豆包音色台
          </button>
          <button
            type="button"
            className="ops-btn"
            onClick={() => {
              void analyticsQuery.reload(true);
              void healthQuery.reload(true);
              void pendingSubQuery.reload(true);
              void pendingDnaQuery.reload(true);
              setInsightsRefresh((n) => n + 1);
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${analyticsQuery.refreshing ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-6">
        {analyticsQuery.error ? (
          <AdminBanner tone="error" message={analyticsQuery.error} />
        ) : null}

        {/* 待办与快捷行动条 */}
        <div className="grid gap-4 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => navigate({ view: 'sync', sub: 'submissions' })}
            className="ops-panel flex items-center justify-between px-5 py-4 text-left hover:border-[var(--ops-border-strong)]"
          >
            <div className="flex items-center gap-3.5">
              <span
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--ops-subtle)' }}
              >
                <Inbox className="h-5 w-5" style={{ color: pendingSubmissions > 0 ? 'var(--ops-warn)' : 'var(--ops-ink-2)' }} />
              </span>
              <div>
                <div className="text-sm font-semibold">待审岗位投稿</div>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--ops-muted)' }}>点击一键审批入库</div>
              </div>
            </div>
            <span className="font-display text-2xl font-bold tabular-nums" style={{ color: pendingSubmissions > 0 ? 'var(--ops-warn)' : 'var(--ops-ink)' }}>
              {fmt(pendingSubmissions)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => navigate({ view: 'dna' })}
            className="ops-panel flex items-center justify-between px-5 py-4 text-left hover:border-[var(--ops-border-strong)]"
          >
            <div className="flex items-center gap-3.5">
              <span
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--ops-subtle)' }}
              >
                <Dna className="h-5 w-5" style={{ color: pendingDnaCount > 0 ? 'var(--ops-danger)' : 'var(--ops-ink-2)' }} />
              </span>
              <div>
                <div className="text-sm font-semibold">低分面试反馈待审查</div>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--ops-muted)' }}>回放对话并校准企业 DNA</div>
              </div>
            </div>
            <span className="font-display text-2xl font-bold tabular-nums" style={{ color: pendingDnaCount > 0 ? 'var(--ops-danger)' : 'var(--ops-ink)' }}>
              {fmt(pendingDnaCount)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => navigate({ view: 'credits' })}
            className="ops-panel flex items-center justify-between px-5 py-4 text-left hover:border-[var(--ops-border-strong)]"
          >
            <div className="flex items-center gap-3.5">
              <span
                className="flex h-10 w-10 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--ops-lime)', color: '#0b1315' }}
              >
                <Users className="h-5 w-5" />
              </span>
              <div>
                <div className="text-sm font-semibold">快捷发放学员积分</div>
                <div className="mt-0.5 text-xs" style={{ color: 'var(--ops-muted)' }}>按姓名或邮箱 3 秒直发</div>
              </div>
            </div>
            <ArrowUpRight className="h-5 w-5" style={{ color: 'var(--ops-muted)' }} />
          </button>
        </div>

        {/* 核心业务 KPI（支持点击直达对应工作区） */}
        {!analytics && analyticsQuery.initialLoading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="ops-panel p-6">
                <div className="ops-skeleton h-4 w-24" />
                <div className="ops-skeleton mt-4 h-8 w-28" />
                <div className="ops-skeleton mt-3 h-3.5 w-36" />
              </div>
            ))}
          </div>
        ) : analytics ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <AdminKpiCard
              label="注册学员总数"
              value={fmt(analytics.overview.totalUsers)}
              sub={`周期新增 +${fmt(analytics.overview.recentUsers)} · 活跃 ${fmt(analytics.overview.activeUsers)}`}
              icon={<Users className="h-4 w-4" />}
              tone="lime"
              onClick={() => navigate({ view: 'students' })}
            />
            <AdminKpiCard
              label="在招有效岗位"
              value={fmt(analytics.overview.totalJobs)}
              sub={`周期新入库 +${fmt(analytics.overview.recentJobs)}`}
              icon={<BriefcaseBusiness className="h-4 w-4" />}
              tone="emerald"
              onClick={() => navigate({ view: 'jobs' })}
            />
            <AdminKpiCard
              label="累计解析简历"
              value={fmt(analytics.overview.totalResumes)}
              sub={`周期新增 +${fmt(analytics.overview.recentResumes)}`}
              icon={<FileText className="h-4 w-4" />}
              onClick={() => navigate({ view: 'students' })}
            />
            <AdminKpiCard
              label="投递与互动行为"
              value={fmt(analytics.overview.totalApplications)}
              sub={`周期新增 +${fmt(analytics.overview.recentApplications)} · 人均 ${analytics.overview.averageActivityPerActiveUser}`}
              icon={<Send className="h-4 w-4" />}
            />
          </div>
        ) : null}

        <OpsTrafficPanel range={range} refreshSignal={insightsRefresh} />

        <OverviewHealthPulse
          health={healthQuery.data?.data ?? null}
          loading={healthQuery.initialLoading}
          onOpenSync={() => navigate({ view: 'sync', sub: 'channels' })}
        />

        <OpsUpgradeInsights refreshSignal={insightsRefresh} />

        {analytics ? (
          <div className="grid gap-5 lg:grid-cols-12">
            <AdminSectionCard title="近 7 日业务活跃量（简历 + 投递 + AI）" className="lg:col-span-5">
              <TrendBars days={analytics.charts.dailyStats || []} />
            </AdminSectionCard>

            <AdminSectionCard title="在招岗位地区 Top 6" className="lg:col-span-3">
              <CompactBarList items={topRegions} />
            </AdminSectionCard>

            <AdminSectionCard title="岗位职能分布 Top 6" className="lg:col-span-4">
              <CompactBarList items={topDirections} />
            </AdminSectionCard>
          </div>
        ) : null}

        {analytics && analytics.userActivity.length > 0 ? (
          <AdminSectionCard
            noPadding
            title="周期内高活跃学员（点击行直接打开 360° 档案抽屉）"
            actions={
              <button type="button" onClick={() => navigate({ view: 'students' })} className="ops-btn ops-btn-sm">
                全部学员 <ArrowUpRight className="h-3 w-3" />
              </button>
            }
          >
            <div className="overflow-x-auto">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>学员标识</th>
                    <th className="text-right">简历数</th>
                    <th className="text-right">投递数</th>
                    <th className="text-right">AI 调用</th>
                    <th className="text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.userActivity.slice(0, 8).map((u) => (
                    <tr
                      key={u.userId}
                      onClick={() => openStudent(u.userId)}
                      className="cursor-pointer"
                    >
                      <td className="font-medium">
                        {studentDisplayName(u.userName)}
                        <span className="ml-2 font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                          {studentPublicCode(u.userId)}
                        </span>
                      </td>
                      <td className="text-right">{fmt(u.resumes)}</td>
                      <td className="text-right">{fmt(u.applications)}</td>
                      <td className="text-right">{fmt(u.aiMatches)}</td>
                      <td className="text-right">
                        <span className="text-[13px] font-semibold" style={{ color: 'var(--ops-ink)' }}>
                          查看档案 →
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </AdminSectionCard>
        ) : null}
      </div>
    </AdminPageShell>
  );
}
