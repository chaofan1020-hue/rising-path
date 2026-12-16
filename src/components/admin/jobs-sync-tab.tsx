'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, Play, Radio, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
  type StatusTone,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type SyncStatus = 'healthy' | 'running' | 'attention' | 'failed' | 'retrying' | 'stalled' | 'discovery_required' | 'unknown';

interface SyncCompany {
  companyName: string;
  status: SyncStatus;
  actionable: boolean;
  reasons: Array<{ code: string; label: string }>;
  source: { type: string; status: string; careersUrl: string | null; connector: string | null };
  counts: { localActiveJobs: number; officialActiveJobs: number | null; officialVsUpstreamDelta: number | null };
  feed: { status: SyncStatus; lastSuccessAt: string | null; lastAttemptedAt: string | null; lastError?: string | null };
}

interface SyncSummary {
  totalCompanies?: number;
  healthy?: number;
  actionable?: number;
  failed?: number;
  running?: number;
  totalActiveJobs?: number;
}

const PAGE_SIZE = 30;
const STATUS_META: Record<SyncStatus, { label: string; tone: StatusTone }> = {
  healthy: { label: '健康', tone: 'emerald' },
  running: { label: '同步中', tone: 'sky' },
  attention: { label: '需关注', tone: 'amber' },
  retrying: { label: '重试中', tone: 'amber' },
  stalled: { label: '已停滞', tone: 'rose' },
  failed: { label: '失败', tone: 'rose' },
  discovery_required: { label: '待配置源', tone: 'slate' },
  unknown: { label: '未知', tone: 'slate' },
};

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('zh-CN').format(n);

function shortTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function JobsSyncTab() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.jobsWrite);

  const [companies, setCompanies] = useState<SyncCompany[]>([]);
  const [summary, setSummary] = useState<SyncSummary>({});
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState('status');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [actingCompany, setActingCompany] = useState<string | null>(null);
  const [selected, setSelected] = useState<SyncCompany | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearch(searchInput.trim());
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({
          status,
          sort,
          page: String(page),
          pageSize: String(PAGE_SIZE),
        });
        if (search) params.set('search', search);
        if (forceRefresh) params.set('refresh', '1');
        const res = await fetch(`/api/admin/job-sync-dashboard?${params.toString()}`, { cache: 'no-store' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error?.message || json.error || '加载采集同步数据失败');
        setCompanies(Array.isArray(json.companies) ? json.companies : []);
        const rawSummary = json.summary || {};
        setSummary({
          totalCompanies: rawSummary.totalCompanies ?? rawSummary.companies ?? 0,
          healthy: rawSummary.healthy ?? rawSummary.byStatus?.healthy ?? 0,
          actionable: rawSummary.actionable ?? rawSummary.attention ?? 0,
          failed: rawSummary.failed ?? rawSummary.byStatus?.failed ?? 0,
          running: rawSummary.running ?? rawSummary.byStatus?.running ?? 0,
          totalActiveJobs: rawSummary.totalActiveJobs ?? rawSummary.localActiveJobs ?? 0,
        });
        setTotal(Number(json.meta?.pagination?.total ?? json.companies?.length ?? 0));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '加载采集同步数据失败');
      } finally {
        setLoading(false);
      }
    },
    [page, search, sort, status],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const triggerSync = async (companyName: string) => {
    setActingCompany(companyName);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/job-sync-dashboard/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_company', companyName }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '触发同步失败');
      setNotice(`已为「${companyName}」排入同步队列`);
      void load(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '触发同步失败');
    } finally {
      setActingCompany(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <AdminKpiCard label="纳管公司源" value={fmt(summary.totalCompanies)} sub="支持 30 条分页极速检索" tone="default" />
        <AdminKpiCard label="健康通道" value={fmt(summary.healthy)} sub="增量与官方计数正常" tone="emerald" />
        <AdminKpiCard label="需处理异常" value={fmt(summary.actionable)} sub={`其中失败 ${fmt(summary.failed)}`} tone={summary.actionable ? 'amber' : 'emerald'} />
        <AdminKpiCard label="运行中任务" value={fmt(summary.running)} sub="采集同步器实时状态" tone="lime" />
      </div>

      <AdminSectionCard
        noPadding
        title="公司采集状态"
        description="按异常优先级排序，点击任意公司查看来源与错误详情"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48 sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜公司名…"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="attention">需处理</SelectItem>
                <SelectItem value="failed">失败</SelectItem>
                <SelectItem value="stalled">已停滞</SelectItem>
                <SelectItem value="running">同步中</SelectItem>
                <SelectItem value="healthy">健康</SelectItem>
              </SelectContent>
            </Select>
            <Select value={sort} onValueChange={(v) => { setSort(v); setPage(1); }}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="status">按异常优先</SelectItem>
                <SelectItem value="jobs">按在招岗位数</SelectItem>
                <SelectItem value="last_success">按最近成功</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load(true)} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={8} cols={6} />
        ) : companies.length === 0 ? (
          <AdminEmptyState icon={<Radio className="h-5 w-5" />} title="当前筛选条件下暂无公司记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">公司与采集源</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5 text-right">本地在招</th>
                  <th className="px-4 py-2.5 text-right">官方数</th>
                  <th className="px-4 py-2.5">最近成功</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {companies.map((c) => {
                  const meta = STATUS_META[c.status] || STATUS_META.unknown;
                  return (
                    <tr key={c.companyName} className="cursor-pointer" onClick={() => setSelected(c)}>
                      <td className="px-5 py-3">
                        <div className="font-medium" style={{ color: 'var(--admin-ink)' }}>{c.companyName}</div>
                        <div className="mt-0.5 text-xs" style={{ color: 'var(--admin-muted-2)' }}>
                          {c.source.connector || c.source.type || '未配置'}
                          {c.reasons[0] ? ` · ${c.reasons[0].label}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <AdminStatusPill label={meta.label} tone={meta.tone} pulse={c.status === 'running'} />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">{fmt(c.counts.localActiveJobs)}</td>
                      <td className="px-4 py-3 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                        {fmt(c.counts.officialActiveJobs)}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                        {shortTime(c.feed.lastSuccessAt)}
                      </td>
                      <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        {canWrite && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            disabled={actingCompany === c.companyName}
                            onClick={() => void triggerSync(c.companyName)}
                          >
                            {actingCompany === c.companyName ? (
                              <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                            ) : (
                              <Play className="mr-1 h-3 w-3" />
                            )}
                            重试
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <AdminPagination
          page={page}
          totalPages={totalPages}
          total={total}
          label="家公司"
          onPageChange={setPage}
          disabled={loading}
        />
      </AdminSectionCard>

      <Sheet open={Boolean(selected)} onOpenChange={(o) => { if (!o) setSelected(null); }}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{selected.companyName}</SheetTitle>
                <SheetDescription>采集通道健康与最近同步摘要</SheetDescription>
              </SheetHeader>
              <div className="mt-5 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--admin-muted)' }}>当前状态</span>
                  <AdminStatusPill
                    label={(STATUS_META[selected.status] || STATUS_META.unknown).label}
                    tone={(STATUS_META[selected.status] || STATUS_META.unknown).tone}
                  />
                </div>
                <div className="admin-inset space-y-2 p-3.5">
                  <div className="flex justify-between"><span>本地在招</span><strong className="tabular-nums">{fmt(selected.counts.localActiveJobs)}</strong></div>
                  <div className="flex justify-between"><span>官方预期</span><strong className="tabular-nums">{fmt(selected.counts.officialActiveJobs)}</strong></div>
                  <div className="flex justify-between"><span>连接器</span><span className="font-mono">{selected.source.connector || selected.source.type}</span></div>
                  <div className="flex justify-between"><span>最近成功</span><span className="tabular-nums">{shortTime(selected.feed.lastSuccessAt)}</span></div>
                  <div className="flex justify-between"><span>最近尝试</span><span className="tabular-nums">{shortTime(selected.feed.lastAttemptedAt)}</span></div>
                </div>
                {selected.reasons.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="font-semibold">诊断原因</p>
                    {selected.reasons.map((r) => (
                      <div key={r.code} className="rounded-lg border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-amber-800 dark:text-amber-300">
                        {r.label}
                      </div>
                    ))}
                  </div>
                )}
                {selected.source.careersUrl && (
                  <Button variant="outline" size="sm" className="w-full text-xs" asChild>
                    <a href={selected.source.careersUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />访问官方招聘页
                    </a>
                  </Button>
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
