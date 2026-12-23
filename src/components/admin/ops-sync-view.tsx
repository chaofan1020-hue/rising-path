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
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type SyncStatus = 'healthy' | 'running' | 'attention' | 'failed' | 'retrying' | 'stalled' | 'discovery_required' | 'unknown';

interface SyncCompany {
  companyName: string;
  status: SyncStatus;
  reasons: Array<{ code: string; label: string }>;
  source: { type: string; status: string; careersUrl: string | null; connector: string | null };
  counts: { localActiveJobs: number; officialActiveJobs: number | null; officialVsUpstreamDelta: number | null };
  feed: { status: SyncStatus; lastSuccessAt: string | null; lastAttemptedAt: string | null; lastError?: string | null };
}

interface SyncSummaryPayload {
  activeCompanies?: number;
  healthyCompanies?: number;
  attentionCompanies?: number;
  failedCompanies?: number;
  totalCompanies?: number;
  companies?: number;
  totalActiveJobs?: number;
  localActiveJobs?: number;
  healthy?: number;
  actionable?: number;
  attention?: number;
  failed?: number;
  byStatus?: { healthy?: number; failed?: number };
}

interface BulkBoardsPayload {
  generated_at: string;
  totals: {
    total_boards: number;
    active: number;
    disabled: number;
    paused: number;
    blocked: number;
    postings: number;
    overdue_10m: number;
    failing: number;
    stale_2h: number;
  };
  vendors: Array<{
    vendor: string;
    total: number;
    active: number;
    disabled: number;
    paused: number;
    blocked: number;
    postings: number;
    overdue_10m: number;
    failing: number;
    stale_2h: number;
  }>;
  issues: Array<{
    id: string;
    vendor: string;
    token: string;
    company_name: string | null;
    tier: string | null;
    status: string;
    posting_count: number;
    consecutive_failures: number;
    last_ok_at: string | null;
    last_error: string | null;
  }>;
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
  const [inspectCompany, setInspectCompany] = useState<SyncCompany | null>(null);
  const [showBulkIssues, setShowBulkIssues] = useState(false);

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
  const companies = syncQ.data?.companies || [];
  const syncTotal = Number(syncQ.data?.meta?.pagination?.total ?? companies.length);
  const submissions = subQ.data?.data || [];
  const subTotal = Number(subQ.data?.meta?.total || 0);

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
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <AdminKpiCard
                label="直采企业总数"
                value={fmt(rawSum.activeCompanies ?? rawSum.totalCompanies ?? rawSum.companies ?? 0)}
                sub={`本地在招 ${fmt(rawSum.localActiveJobs ?? rawSum.totalActiveJobs ?? 0)}${bulkBoards ? ` · 批量看板 ${fmt(bulkBoards.totals.active)}` : ''}`}
              />
              <AdminKpiCard label="健康通道" value={fmt(rawSum.healthyCompanies ?? rawSum.healthy ?? rawSum.byStatus?.healthy ?? 0)} tone="emerald" onClick={() => { setSyncStatus('healthy'); setSyncPage(1); }} />
              <AdminKpiCard label="需关注 / 差异告警" value={fmt(rawSum.attentionCompanies ?? rawSum.actionable ?? rawSum.attention ?? 0)} tone="amber" onClick={() => { setSyncStatus('attention'); setSyncPage(1); }} />
              <AdminKpiCard label="同步失败" value={fmt(rawSum.failedCompanies ?? rawSum.failed ?? rawSum.byStatus?.failed ?? 0)} tone="rose" onClick={() => { setSyncStatus('failed'); setSyncPage(1); }} />
            </div>

            {bulkBoards ? (
              <AdminSectionCard
                title={`批量 ATS 看板监控（活跃 ${fmt(bulkBoards.totals.active)} 家 · ${fmt(bulkBoards.totals.postings)} 岗）`}
                description={`覆盖 6 大 ATS 厂商全量看板 · 逾期 >10m：${fmt(bulkBoards.totals.overdue_10m)} · 连续失败：${fmt(bulkBoards.totals.failing)} · 自动停用(404)：${fmt(bulkBoards.totals.disabled)}`}
                actions={
                  bulkBoards.issues.length > 0 ? (
                    <button type="button" onClick={() => setShowBulkIssues((v) => !v)} className="ops-btn ops-btn-sm">
                      {showBulkIssues ? '收起异常/停用明细' : `查看异常/停用看板 (${bulkBoards.issues.length})`}
                    </button>
                  ) : (
                    <AdminStatusPill label="全量看板健康" tone="emerald" />
                  )
                }
              >
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
                  {bulkBoards.vendors.map((v) => {
                    const hasActiveErr = v.failing > 0 || v.overdue_10m > 0 || v.stale_2h > 0;
                    return (
                      <div key={v.vendor} className="ops-inset rounded-lg p-3 text-xs">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-semibold uppercase tracking-wide">{v.vendor}</span>
                          <AdminStatusPill
                            label={hasActiveErr ? `异常 ${v.failing + v.overdue_10m}` : '正常'}
                            tone={hasActiveErr ? 'rose' : 'emerald'}
                          />
                        </div>
                        <div className="mt-2 text-base font-bold">{fmt(v.active)} <span className="text-[11px] font-normal" style={{ color: 'var(--ops-muted)' }}>家</span></div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                          {fmt(v.postings)} 岗 · 停用 {fmt(v.disabled)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {showBulkIssues && bulkBoards.issues.length > 0 ? (
                  <div className="mt-4 overflow-x-auto rounded-lg border" style={{ borderColor: 'var(--ops-border)' }}>
                    <table className="ops-table">
                      <thead>
                        <tr>
                          <th>企业 / Token</th>
                          <th>厂商</th>
                          <th>状态</th>
                          <th className="text-right">岗位数</th>
                          <th className="text-right">连错</th>
                          <th>最近成功</th>
                          <th>错误原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkBoards.issues.map((b) => (
                          <tr key={b.id}>
                            <td>
                              <div className="font-semibold">{b.company_name || b.token}</div>
                              <div className="font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>{b.token}</div>
                            </td>
                            <td className="font-mono text-xs">{b.vendor}</td>
                            <td>
                              <AdminStatusPill
                                label={b.status === 'disabled' ? '已停用(404)' : b.status === 'paused' ? '已暂停' : '异常'}
                                tone={b.status === 'active' ? 'rose' : 'amber'}
                              />
                            </td>
                            <td className="text-right font-mono text-xs">{fmt(b.posting_count)}</td>
                            <td className="text-right font-mono text-xs">{fmt(b.consecutive_failures)}</td>
                            <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>{shortTime(b.last_ok_at)}</td>
                            <td className="max-w-xs truncate font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }} title={b.last_error || ''}>{b.last_error || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </AdminSectionCard>
            ) : null}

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
