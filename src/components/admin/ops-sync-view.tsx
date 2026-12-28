'use client';

import { useState } from 'react';
import { ExternalLink, Play, Radio, RefreshCw } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminPagination,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
  OpsDrawer,
  OpsSearchInput,
  type StatusTone,
} from '@/components/admin/ui-primitives';
import { OpsSubmissionsPanel, type SubmissionRow } from '@/components/admin/ops-submissions-panel';
import { OpsQualityPanel, type CompletenessMatrixPayload } from '@/components/admin/ops-quality-panel';
import {
  OpsBulkBoardsCard,
  OpsGlobalFeedBanner,
  type BulkBoardsPayload,
  type GlobalFeedSummary,
  type SyncStatus,
} from '@/components/admin/ops-sync-banners';
import { OpsAutomationCard, type AutomationHealthPayload } from '@/components/admin/ops-automation-card';
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

interface SyncCompany {
  companyName: string;
  status: SyncStatus;
  reasons: Array<{ code: string; label: string }>;
  source: { type: string; status: string; careersUrl: string | null; connector: string | null };
  counts: { localActiveJobs: number; officialActiveJobs: number | null; officialVsUpstreamDelta: number | null };
  feed: {
    status: SyncStatus;
    lastSuccessAt: string | null;
    lastPageAt?: string | null;
    lastAttemptedAt: string | null;
    lastError?: string | null;
  };
}

interface SyncSummaryPayload {
  activeCompanies?: number;
  healthyCompanies?: number;
  attentionCompanies?: number;
  failedCompanies?: number;
  stalledCompanies?: number;
  totalCompanies?: number;
  companies?: number;
  totalActiveJobs?: number;
  localActiveJobs?: number;
  healthy?: number;
  actionable?: number;
  attention?: number;
  failed?: number;
  byStatus?: { healthy?: number; failed?: number };
  feed?: GlobalFeedSummary | null;
}

const STATUS_META: Record<SyncStatus, { label: string; tone: StatusTone }> = {
  healthy: { label: '健康', tone: 'emerald' },
  running: { label: '同步中', tone: 'lime' },
  attention: { label: '需关注', tone: 'amber' },
  retrying: { label: '重试中', tone: 'amber' },
  stalled: { label: '已停滞', tone: 'rose' },
  failed: { label: '失败', tone: 'rose' },
  discovery_required: { label: '待配源', tone: 'slate' },
  unknown: { label: '未知', tone: 'slate' },
};

const fmt = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('zh-CN').format(n);
const shortTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export function OpsSyncView() {
  const { hasPermission } = useAdminPermissions();
  const { route, navigate } = useOpsRouter();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.jobsWrite) || hasPermission(ADMIN_PERMISSIONS.jobSyncWrite);
  const subView = route.sub === 'submissions' ? 'submissions' : route.sub === 'quality' ? 'quality' : 'channels';

  const [syncStatus, setSyncStatus] = useState('all');
  const [syncSearch, setSyncSearch] = useState('');
  const [syncPage, setSyncPage] = useState(1);
  const [actingCompany, setActingCompany] = useState<string | null>(null);
  const [refreshingSnapshots, setRefreshingSnapshots] = useState(false);
  const [inspectCompany, setInspectCompany] = useState<SyncCompany | null>(null);

  const [subStatus, setSubStatus] = useState('pending');
  const [subSearch, setSubSearch] = useState('');
  const [subPage, setSubPage] = useState(1);

  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const syncParams = new URLSearchParams({ status: syncStatus, sort: 'status', page: String(syncPage), pageSize: '30' });
  if (syncSearch) syncParams.set('search', syncSearch);

  const syncQ = useAdminQuery<{
    companies?: SyncCompany[];
    summary?: SyncSummaryPayload;
    bulkBoards?: BulkBoardsPayload | null;
    automation?: AutomationHealthPayload | null;
    meta?: { pagination?: { total?: number } };
  }>(subView === 'channels' ? `/api/admin/job-sync-dashboard?${syncParams.toString()}` : null);

  const subParams = new URLSearchParams({ page: String(subPage), pageSize: '20', status: subStatus });
  if (subSearch) subParams.set('search', subSearch);

  const subQ = useAdminQuery<{ data?: SubmissionRow[]; meta?: { total?: number } }>(
    subView === 'submissions' ? `/api/admin/job-submissions?${subParams.toString()}` : null,
  );
  const [matrixForceSeq, setMatrixForceSeq] = useState(0);
  const qualityQ = useAdminQuery<CompletenessMatrixPayload>(
    subView === 'quality'
      ? `/api/admin/job-field-quality?mode=matrix${matrixForceSeq > 0 ? `&refresh=1&seq=${matrixForceSeq}` : ''}`
      : null,
  );

  const rawSum = syncQ.data?.summary || {};
  const bulkBoards = syncQ.data?.bulkBoards ?? null;
  const automation = syncQ.data?.automation ?? null;
  const companies = syncQ.data?.companies || [];
  const syncTotal = Number(syncQ.data?.meta?.pagination?.total ?? companies.length);
  const submissions = subQ.data?.data || [];
  const subTotal = Number(subQ.data?.meta?.total || 0);

  const refreshUpstreamSnapshots = async () => {
    setRefreshingSnapshots(true);
    setErr('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/job-sync-dashboard/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'refresh_upstream_snapshots' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '刷新上游快照失败');
      const r = json.data?.result || {};
      setNotice(`已刷新上游企业源快照（更新 ${r.updated ?? 0} 家，新登记 ${r.inserted ?? 0} 家）`);
      invalidateAdminCache('/api/admin/job-sync-dashboard');
      await syncQ.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '刷新上游快照失败');
    } finally {
      setRefreshingSnapshots(false);
    }
  };

  const triggerSync = async (companyName: string) => {
    setActingCompany(companyName);
    setErr('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/job-sync-dashboard/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_company', companyName }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '触发同步失败');
      setNotice(`已触发「${companyName}」增量采集任务`);
      invalidateAdminCache('/api/admin/job-sync-dashboard');
      await syncQ.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '触发同步失败');
    } finally {
      setActingCompany(null);
    }
  };

  return (
    <AdminPageShell
      title="采集与投稿"
      permission={ADMIN_PERMISSIONS.jobsRead}
      refreshing={syncQ.refreshing || subQ.refreshing || qualityQ.refreshing}
      tabs={
        <AdminSegmentedTabs
          items={[
            { id: 'channels', label: '采集同步监控' },
            { id: 'quality', label: '字段完整度体检' },
            { id: 'submissions', label: '用户投稿审核', badge: subView === 'submissions' ? subTotal : undefined },
          ]}
          value={subView}
          onChange={(next) => navigate({ view: 'sync', sub: next }, true)}
        />
      }
      actions={
        subView === 'channels' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <OpsSearchInput value={syncSearch} onChange={(next) => { setSyncPage(1); setSyncSearch(next); }} placeholder="搜公司名或连接器…" className="w-52" />
            <button type="button" onClick={() => void syncQ.reload(true)} className="ops-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${syncQ.refreshing ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        ) : subView === 'quality' ? null : (
          <div className="flex flex-wrap items-center gap-1.5">
            <OpsSearchInput value={subSearch} onChange={(next) => { setSubPage(1); setSubSearch(next); }} placeholder="搜投稿岗位或公司…" className="w-52" />
            <button type="button" onClick={() => void subQ.reload(true)} className="ops-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${subQ.refreshing ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        )
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {err || syncQ.error || subQ.error ? (
          <AdminBanner tone="error" message={err || syncQ.error || subQ.error} onDismiss={() => setErr('')} />
        ) : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        {subView === 'channels' ? (
          <>
            <OpsGlobalFeedBanner feed={rawSum.feed} />

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <AdminKpiCard
                label="直采企业总数"
                value={fmt(rawSum.activeCompanies ?? rawSum.totalCompanies ?? rawSum.companies ?? 0)}
                sub={`本地在招 ${fmt(rawSum.localActiveJobs ?? rawSum.totalActiveJobs ?? 0)}${bulkBoards ? ` · 批量看板 ${fmt(bulkBoards.totals.active)}` : ''}`}
              />
              <AdminKpiCard label="健康通道" value={fmt(rawSum.healthyCompanies ?? rawSum.healthy ?? rawSum.byStatus?.healthy ?? 0)} tone="emerald" onClick={() => { setSyncStatus('healthy'); setSyncPage(1); }} />
              <AdminKpiCard label="需关注 / 差异告警" value={fmt(rawSum.attentionCompanies ?? rawSum.actionable ?? rawSum.attention ?? 0)} tone="amber" onClick={() => { setSyncStatus('attention'); setSyncPage(1); }} />
              <AdminKpiCard
                label="同步失败"
                value={fmt(rawSum.failedCompanies ?? rawSum.failed ?? rawSum.byStatus?.failed ?? 0)}
                sub={rawSum.stalledCompanies ? `独立游标停滞 ${fmt(rawSum.stalledCompanies)} 家` : undefined}
                tone="rose"
                onClick={() => { setSyncStatus('failed'); setSyncPage(1); }}
              />
            </div>

            {automation ? (
              <OpsAutomationCard
                automation={automation}
                canWrite={canWrite}
                refreshingSnapshots={refreshingSnapshots}
                onRefreshSnapshots={() => void refreshUpstreamSnapshots()}
              />
            ) : null}

            {bulkBoards ? <OpsBulkBoardsCard bulkBoards={bulkBoards} /> : null}

            <AdminSectionCard
              noPadding
              title={`采集通道列表（${fmt(syncTotal)}）`}
              actions={
                <AdminSegmentedTabs
                  items={[
                    { id: 'all', label: '全部' },
                    { id: 'attention', label: '需关注' },
                    { id: 'failed', label: '失败' },
                    { id: 'running', label: '同步中' },
                    { id: 'healthy', label: '健康' },
                  ]}
                  value={syncStatus}
                  onChange={(v) => { setSyncStatus(v); setSyncPage(1); }}
                />
              }
            >
              {syncQ.initialLoading ? (
                <AdminTableSkeleton rows={8} cols={6} />
              ) : companies.length === 0 ? (
                <AdminEmptyState icon={<Radio className="h-5 w-5" />} title="当前筛选下无企业通道" />
              ) : (
                <div className="overflow-x-auto">
                  <table className="ops-table">
                    <thead>
                      <tr>
                        <th>企业</th>
                        <th>状态</th>
                        <th>连接器</th>
                        <th className="text-right">在招数 / 官方数</th>
                        <th>最近成功</th>
                        <th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {companies.map((c) => {
                        const meta = STATUS_META[c.status] || STATUS_META.unknown;
                        return (
                          <tr key={c.companyName} onClick={() => setInspectCompany(c)} className="cursor-pointer">
                            <td>
                              <div className="font-semibold">{c.companyName}</div>
                              {c.reasons[0] ? <div className="max-w-xs truncate text-[11px]" style={{ color: 'var(--ops-warn)' }}>{c.reasons[0].label}</div> : null}
                            </td>
                            <td><AdminStatusPill label={meta.label} tone={meta.tone} pulse={c.status === 'running'} /></td>
                            <td className="font-mono text-xs" style={{ color: 'var(--ops-muted)' }}>{c.source.connector || c.source.type || '—'}</td>
                            <td className="text-right"><span className="font-semibold">{fmt(c.counts.localActiveJobs)}</span><span style={{ color: 'var(--ops-muted)' }}> / {fmt(c.counts.officialActiveJobs)}</span></td>
                            <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(c.feed.lastSuccessAt)}</td>
                            <td className="text-right" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-1">
                                {c.source.careersUrl ? (
                                  <a href={c.source.careersUrl} target="_blank" rel="noreferrer" className="ops-btn ops-btn-sm ops-btn-ghost"><ExternalLink className="h-3 w-3" /></a>
                                ) : null}
                                {canWrite ? (
                                  <button type="button" disabled={actingCompany === c.companyName} onClick={() => void triggerSync(c.companyName)} className="ops-btn ops-btn-sm">
                                    <Play className="h-3 w-3" />{actingCompany === c.companyName ? '触发中' : '同步'}
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <AdminPagination page={syncPage} totalPages={Math.max(1, Math.ceil(syncTotal / 30))} total={syncTotal} label="家企业" onPageChange={setSyncPage} />
            </AdminSectionCard>
          </>
        ) : subView === 'quality' ? (
          <OpsQualityPanel
            data={qualityQ.data ?? null}
            loading={qualityQ.initialLoading}
            refreshing={qualityQ.refreshing}
            error={qualityQ.error}
            onRefresh={() => {
              invalidateAdminCache('/api/admin/job-field-quality');
              setMatrixForceSeq((n) => n + 1);
            }}
          />
        ) : (
          <OpsSubmissionsPanel
            submissions={submissions}
            total={subTotal}
            page={subPage}
            status={subStatus}
            loading={subQ.initialLoading}
            canWrite={canWrite}
            onStatusChange={(v) => { setSubStatus(v); setSubPage(1); }}
            onPageChange={setSubPage}
            onReview={async (row, action) => {
              const res = await fetch('/api/admin/job-submissions', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: row.id, action, notes: '' }),
              });
              const json = await res.json();
              if (!res.ok) { setErr(json.error?.message || '操作失败'); return; }
              setNotice(action === 'approve' ? `已批准入库「${row.title}」` : `已驳回「${row.title}」`);
              invalidateAdminCache('/api/admin/job-submissions');
              await subQ.reload(true);
            }}
            onDelete={async (id) => {
              const res = await fetch(`/api/admin/job-submissions?id=${id}`, { method: 'DELETE' });
              const json = await res.json();
              if (!res.ok) { setErr(json.error?.message || '删除失败'); return; }
              setNotice(`已删除投稿 #${id}`);
              invalidateAdminCache('/api/admin/job-submissions');
              await subQ.reload(true);
            }}
          />
        )}
      </div>

      <OpsDrawer
        open={Boolean(inspectCompany)}
        onClose={() => setInspectCompany(null)}
        title={inspectCompany?.companyName || '通道诊断'}
        subtitle={`连接器：${inspectCompany?.source.connector || inspectCompany?.source.type || '未知'}`}
        actions={
          inspectCompany && canWrite ? (
            <button type="button" disabled={actingCompany === inspectCompany.companyName} onClick={() => void triggerSync(inspectCompany.companyName)} className="ops-btn ops-btn-primary">
              <Play className="h-3 w-3" />立即同步
            </button>
          ) : null
        }
      >
        {inspectCompany ? (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <div className="ops-inset p-2.5"><div style={{ color: 'var(--ops-muted)' }}>本地在招</div><div className="mt-1 text-base font-bold">{fmt(inspectCompany.counts.localActiveJobs)}</div></div>
              <div className="ops-inset p-2.5"><div style={{ color: 'var(--ops-muted)' }}>官方源数</div><div className="mt-1 text-base font-bold">{fmt(inspectCompany.counts.officialActiveJobs)}</div></div>
              <div className="ops-inset p-2.5"><div style={{ color: 'var(--ops-muted)' }}>差值 Delta</div><div className="mt-1 text-base font-bold">{fmt(inspectCompany.counts.officialVsUpstreamDelta)}</div></div>
            </div>
            {inspectCompany.feed.lastError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 font-mono text-[11px] text-rose-700 dark:text-rose-300">{inspectCompany.feed.lastError}</div>
            ) : null}
            {inspectCompany.reasons.length > 0 ? (
              <div className="ops-inset space-y-1 p-3">
                <div className="font-semibold">告警原因</div>
                {inspectCompany.reasons.map((r) => <div key={r.code} style={{ color: 'var(--ops-muted)' }}>• [{r.code}] {r.label}</div>)}
              </div>
            ) : null}
          </div>
        ) : null}
      </OpsDrawer>
    </AdminPageShell>
  );
}
