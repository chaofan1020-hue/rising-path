import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { loadJobSyncDashboard } from '@/lib/admin-job-sync-dashboard';
import { DASHBOARD_FIELDS, type DashboardField, type DashboardStatus } from '@/lib/job-sync-dashboard';
import { adminMigrationUnavailable } from '@/lib/admin-dependency-status';

export const dynamic = 'force-dynamic';

const STATUS_FILTERS = new Set(['all', 'healthy', 'attention', 'quality', 'failed', 'running', 'retrying', 'stalled', 'discovery_required', 'unknown']);
const SORTS = new Set(['status', 'jobs', 'last_success']);

let dashboardCache: { expiresAt: number; data: Awaited<ReturnType<typeof loadJobSyncDashboard>> } | null = null;
const DASHBOARD_CACHE_MS = 30_000;

async function getCachedDashboard(forceRefresh: boolean) {
  if (!forceRefresh && dashboardCache && dashboardCache.expiresAt > Date.now()) {
    return dashboardCache.data;
  }
  const data = await loadJobSyncDashboard();
  dashboardCache = { expiresAt: Date.now() + DASHBOARD_CACHE_MS, data };
  return data;
}

function sortRank(status: DashboardStatus): number {
  return { failed: 0, stalled: 1, attention: 2, discovery_required: 3, retrying: 4, unknown: 5, running: 6, healthy: 7 }[status];
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsRead);
  if (permissionError) return permissionError;
  try {
    const params = request.nextUrl.searchParams;
    const forceRefresh = params.get('refresh') === '1';
    const dashboard = await getCachedDashboard(forceRefresh);
    const status = params.get('status') || 'all';
    const sourceType = params.get('source_type')?.trim().toLowerCase() || '';
    const field = params.get('field')?.trim() as DashboardField | null;
    const search = params.get('search')?.trim().toLowerCase() || '';
    const sort = params.get('sort') || 'status';
    if (!STATUS_FILTERS.has(status)) return NextResponse.json({ error: '状态筛选无效' }, { status: 400 });
    if (sort && !SORTS.has(sort)) return NextResponse.json({ error: '排序方式无效' }, { status: 400 });
    if (field && !DASHBOARD_FIELDS.includes(field)) return NextResponse.json({ error: '字段筛选无效' }, { status: 400 });

    let companies = dashboard.companies.filter((company) => {
      if (status === 'attention') {
        if (!company.actionable) return false;
      } else if (status === 'quality') {
        if (company.actionable || company.qualityNotes.length === 0) return false;
      } else if (status !== 'all' && company.status !== status) return false;
      if (sourceType && company.source.type.toLowerCase() !== sourceType) return false;
      if (field && company.official.fields[field]) {
        const value = company.official.fields[field];
        if (value.pending_recheck === 0 && value.rejected_legacy === 0) return false;
      } else if (field) return false;
      if (search) {
        const nameMatch = company.companyName.toLowerCase().includes(search);
        const typeMatch = (company.source.type || '').toLowerCase().includes(search);
        const connectorMatch = (company.source.connector || '').toLowerCase().includes(search);
        if (!nameMatch && !typeMatch && !connectorMatch) return false;
      }
      return true;
    });
    companies = [...companies].sort((left, right) => {
      if (sort === 'jobs') return right.counts.localActiveJobs - left.counts.localActiveJobs || left.companyName.localeCompare(right.companyName);
      if (sort === 'last_success') return (Date.parse(right.feed.lastSuccessAt || '') || 0) - (Date.parse(left.feed.lastSuccessAt || '') || 0);
      return Number(right.actionable) - Number(left.actionable) || sortRank(left.status) - sortRank(right.status) || right.counts.localActiveJobs - left.counts.localActiveJobs;
    });

    const totalFiltered = companies.length;
    const pageParam = params.get('page');
    const pageSizeParam = params.get('pageSize');
    let page = 1;
    let pageSize = totalFiltered;
    if (pageParam || pageSizeParam) {
      page = Math.max(1, Number.parseInt(pageParam || '1', 10) || 1);
      pageSize = Math.min(100, Math.max(1, Number.parseInt(pageSizeParam || '30', 10) || 30));
      const start = (page - 1) * pageSize;
      companies = companies.slice(start, start + pageSize);
    }

    return NextResponse.json(
      {
        ...dashboard,
        companies,
        meta: {
          filters: { status, sourceType: sourceType || null, field: field || null, search: search || null, sort },
          pagination: {
            page,
            pageSize,
            total: totalFiltered,
            totalPages: Math.max(1, Math.ceil(totalFiltered / Math.max(1, pageSize))),
          },
        },
      },
      { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    );
  } catch (error) {
    console.error('[Admin Job Sync Dashboard] query failed:', error);
    const migrationResponse = adminMigrationUnavailable(error, ['0099_job_sync_dashboard_telemetry.sql'], '岗位同步大屏依赖数据库迁移，当前环境尚未部署');
    if (migrationResponse) return migrationResponse;
    return NextResponse.json({ error: error instanceof Error ? error.message : '读取岗位同步大屏失败' }, { status: 500 });
  }
}
