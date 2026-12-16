'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowUpRight, BriefcaseBusiness, FileText, Globe, RefreshCw, Send, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import {
  CompactBarList,
  OverviewHealthPulse,
  TrendBars,
  type ServiceHealthData,
} from '@/components/admin/overview-widgets';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { studentDisplayName } from '@/lib/admin-student-identity';
import type { AdminAnalyticsData as AnalyticsData } from '@/lib/admin-analytics';

type RangeKey = '7d' | '30d' | '90d' | 'all';

const RANGE_TABS: Array<{ id: RangeKey; label: string }> = [
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: '90d', label: '近 90 天' },
  { id: 'all', label: '全部' },
];

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

export function AdminOverviewPanel({ initialAnalytics }: { initialAnalytics: AnalyticsData | null }) {
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(initialAnalytics);
  const [loading, setLoading] = useState(initialAnalytics === null);
  const [error, setError] = useState('');
  const [range, setRange] = useState<RangeKey>('7d');
  const [health, setHealth] = useState<ServiceHealthData | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const skipInitialFetch = useRef(initialAnalytics !== null);

  const fetchAnalytics = useCallback(async (targetRange: RangeKey) => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`/api/admin/analytics?range=${targetRange}`, { cache: 'no-store' });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error?.message || '分析数据加载失败');
      setAnalytics(json.data || null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '分析数据加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchHealth = useCallback(async (force = false) => {
    setHealthLoading(true);
    try {
      const response = await fetch(`/api/admin/service-health?range=24h${force ? '&refresh=1' : ''}`, {
        cache: 'no-store',
      });
      const json = await response.json();
      if (response.ok) setHealth(json.data || null);
    } catch {
      // Non-fatal
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    if (skipInitialFetch.current && range === '7d') {
      skipInitialFetch.current = false;
      return;
    }
    void fetchAnalytics(range);
  }, [fetchAnalytics, range]);

  useEffect(() => {
    void fetchHealth(false);
  }, [fetchHealth]);

  return (
    <AdminPageShell
      title="运营总览"
      description="核心业务脉搏、7 日增长趋势与底层服务运行状态"
      permission={ADMIN_PERMISSIONS.dashboardRead}
      tabs={<AdminSegmentedTabs items={RANGE_TABS} value={range} onChange={setRange} />}
      actions={
        <Button
          variant="outline"
          size="sm"
          className="h-8 text-xs"
          disabled={loading && healthLoading}
          onClick={() => {
            void fetchAnalytics(range);
            void fetchHealth(true);
          }}
        >
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新数据
        </Button>
      }
    >
      <div className="space-y-5">
        {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}

        {loading && !analytics ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="admin-surface p-5">
                <div className="admin-skeleton h-3.5 w-24" />
                <div className="admin-skeleton mt-4 h-7 w-28" />
                <div className="admin-skeleton mt-3 h-3 w-36" />
              </div>
            ))}
          </div>
        ) : analytics ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <AdminKpiCard
              label="注册学员"
              value={fmt(analytics.overview.totalUsers)}
              sub={`当前窗口新增 +${fmt(analytics.overview.recentUsers)} · 活跃 ${fmt(analytics.overview.activeUsers)}`}
              icon={<Users className="h-3.5 w-3.5" />}
              tone="lime"
            />
            <AdminKpiCard
              label="在招岗位库"
              value={fmt(analytics.overview.totalJobs)}
              sub={`当前窗口新增 +${fmt(analytics.overview.recentJobs)}`}
              icon={<BriefcaseBusiness className="h-3.5 w-3.5" />}
              tone="emerald"
            />
            <AdminKpiCard
              label="累计简历解析"
              value={fmt(analytics.overview.totalResumes)}
              sub={`当前窗口新增 +${fmt(analytics.overview.recentResumes)}`}
              icon={<FileText className="h-3.5 w-3.5" />}
            />
            <AdminKpiCard
              label="投递追踪记录"
              value={fmt(analytics.overview.totalApplications)}
              sub={`当前窗口新增 +${fmt(analytics.overview.recentApplications)}`}
              icon={<Send className="h-3.5 w-3.5" />}
            />
          </div>
        ) : null}

        <OverviewHealthPulse health={health} loading={healthLoading} />

        <div className="grid gap-4 lg:grid-cols-5">
          <AdminSectionCard
            className="lg:col-span-3"
            title="近 7 天核心行为趋势"
            description="简历上传与岗位投递日度分布"
            actions={<Activity className="h-4 w-4" style={{ color: 'var(--admin-muted-2)' }} />}
          >
            {loading && !analytics ? (
              <div className="admin-skeleton h-44 w-full" />
            ) : (
              <TrendBars days={analytics?.charts.dailyStats || []} />
            )}
          </AdminSectionCard>

          <AdminSectionCard
            className="lg:col-span-2"
            title="热门地区分布"
            description="按在招岗位数排序（Top 6）"
            actions={<Globe className="h-4 w-4" style={{ color: 'var(--admin-muted-2)' }} />}
          >
            {loading && !analytics ? (
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="admin-skeleton h-6 w-full" />
                ))}
              </div>
            ) : (
              <CompactBarList
                items={Object.entries(analytics?.charts.jobsByRegion || {})
                  .sort(([, a], [, b]) => b - a)
                  .slice(0, 6)}
              />
            )}
          </AdminSectionCard>
        </div>

        <AdminSectionCard
          title="近期活跃学员"
          description="点击学员姓名进入个人工作台查看简历、面试与积分明细"
          noPadding
          actions={
            <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
              <Link href="/admin/students">
                全部学员
                <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
              </Link>
            </Button>
          }
        >
          {loading && !analytics ? (
            <AdminTableSkeleton rows={5} cols={4} />
          ) : !analytics || analytics.userActivity.length === 0 ? (
            <AdminEmptyState icon={<Users className="h-5 w-5" />} title="当前时间窗口暂无活跃学员" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="px-5 py-2.5">学员</th>
                    <th className="px-5 py-2.5 text-right">简历</th>
                    <th className="px-5 py-2.5 text-right">投递</th>
                    <th className="px-5 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.userActivity.slice(0, 8).map((user) => (
                    <tr key={user.userId}>
                      <td className="px-5 py-3 font-medium">
                        <Link
                          href={`/admin/students/${encodeURIComponent(user.userId)}`}
                          className="hover:underline"
                          style={{ color: 'var(--admin-ink)' }}
                        >
                          {studentDisplayName(user.userName)}
                        </Link>
                      </td>
                      <td className="px-5 py-3 text-right tabular-nums">{fmt(user.resumes)}</td>
                      <td className="px-5 py-3 text-right tabular-nums">{fmt(user.applications)}</td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          href={`/admin/students/${encodeURIComponent(user.userId)}`}
                          className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                          style={{ color: 'var(--admin-muted)' }}
                        >
                          查看详情
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminSectionCard>
      </div>
    </AdminPageShell>
  );
}
