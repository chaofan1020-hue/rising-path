import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { APPLICATION_STATUSES, isApplicationStatus } from '@/lib/application-status';

const MAX_PAGE_SIZE = 100;

type CountResult = {
  count: number | null;
  error: { message: string } | null;
};

type CountQuery = {
  eq(column: string, value: unknown): CountQuery;
  or(filters: string): CountQuery;
  then<TResult1 = CountResult, TResult2 = never>(
    onfulfilled?: ((value: CountResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

type CountClient = {
  from(table: string): {
    select(columns: string, options: { count: 'exact'; head: true }): CountQuery;
  };
};

function positiveInteger(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function cleanSearch(value: string | null): string | null {
  const cleaned = value?.trim().replace(/[,*()\\]/g, ' ').slice(0, 100).trim();
  return cleaned || null;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function applyApplicationFilters<T extends {
  eq(column: string, value: unknown): T;
  or(filters: string): T;
}>(query: T, status: string | null, search: string | null): T {
  if (status) query = query.eq('status', status);
  if (!search) return query;

  const clauses = [`notes.ilike.*${search}*`];
  if (/^\d+$/.test(search)) {
    clauses.push(`id.eq.${search}`, `job_id.eq.${search}`, `resume_id.eq.${search}`);
  }
  if (isUuid(search)) clauses.push(`user_id.eq.${search}`);
  return query.or(clauses.join(','));
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;

  const params = request.nextUrl.searchParams;
  const page = positiveInteger(params.get('page'), 1);
  const pageSize = Math.min(positiveInteger(params.get('pageSize'), 20), MAX_PAGE_SIZE);
  const status = params.get('status')?.trim() || null;
  const search = cleanSearch(params.get('search'));
  const userId = params.get('userId')?.trim() || null;
  if (userId && !isUuid(userId)) {
    return NextResponse.json(
      { data: null, error: { code: 'INVALID_USER_ID', message: '学生 ID 无效' } },
      { status: 400 },
    );
  }

  if (status && !isApplicationStatus(status)) {
    return NextResponse.json(
      { data: null, error: { code: 'INVALID_STATUS', message: '网申状态无效' } },
      { status: 400 },
    );
  }

  try {
    const client = getSupabaseClient();
    let query = client
      .from('applications')
      .select(
        'id, job_id, resume_id, user_id, status, notes, submitted_at, created_at, updated_at, jobs:jobs_v3(title, company, region, direction), resumes(file_name)',
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1);
    query = applyApplicationFilters(query, status, search);
    if (userId) query = query.eq('user_id', userId);

    const listResult = await query;
    const countClient = client as unknown as CountClient;
    const totalQuery = applyApplicationFilters(
      countClient.from('applications').select('id', { count: 'exact', head: true }),
      status,
      search,
    );
    const totalQueryScoped = userId ? totalQuery.eq('user_id', userId) : totalQuery;
    const statusQueries = APPLICATION_STATUSES.map((item) => {
      const itemQuery = applyApplicationFilters(
        countClient.from('applications').select('id', { count: 'exact', head: true }),
        item,
        search,
      );
      return userId ? itemQuery.eq('user_id', userId) : itemQuery;
    });
    const [totalResult, ...statusResults] = await Promise.all([totalQueryScoped, ...statusQueries]);
    const { data, error, count } = listResult;
    if (error) throw new Error(error.message);
    if (totalResult.error) throw new Error(totalResult.error.message);
    const failedStatusQuery = statusResults.find((item) => item.error);
    if (failedStatusQuery?.error) throw new Error(failedStatusQuery.error.message);

    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((item) => [item, 0]));
    APPLICATION_STATUSES.forEach((item, index) => {
      byStatus[item] = statusResults[index]?.count || 0;
    });

    const safeData = (data || []).map((row) => ({
      ...row,
      notes: typeof row.notes === 'string' ? row.notes.slice(0, 500) : row.notes,
    }));

    return NextResponse.json({
      data: safeData,
      meta: { page, pageSize, total: count || 0 },
      summary: { total: totalResult.count || 0, byStatus },
      error: null,
    });
  } catch (error) {
    console.error('[Admin Applications] query failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_APPLICATIONS_QUERY_FAILED', message: '获取管理员网申列表失败' } },
      { status: 500 },
    );
  }
}
