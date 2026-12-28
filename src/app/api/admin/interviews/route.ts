import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { listAdminInterviews } from '@/lib/admin-interviews';
import type { AdminInterviewOutcomeFilter } from '@/lib/admin-interviews-core';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set(['all', 'completed', 'in_progress']);
const VALID_OUTCOMES = new Set<AdminInterviewOutcomeFilter>([
  'all',
  'substantive',
  'with_report',
  'zero_answer',
  'has_errors',
  'has_feedback',
]);
const VALID_MODES = new Set(['all', 'single', 'gauntlet']);
const VALID_LANGUAGES = new Set(['all', 'zh', 'en']);

function positiveInt(value: string | null, fallback: number, max: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;

  const params = request.nextUrl.searchParams;
  const page = positiveInt(params.get('page'), 1, 500);
  const pageSize = positiveInt(params.get('pageSize'), 25, 100);
  const search = params.get('search')?.trim().slice(0, 100) || null;
  const status = params.get('status')?.trim() || 'all';
  const outcome = (params.get('outcome')?.trim() || 'all') as AdminInterviewOutcomeFilter;
  const mode = params.get('mode')?.trim() || 'all';
  const language = params.get('language')?.trim() || 'all';
  const userId = params.get('userId')?.trim() || null;
  const daysRaw = params.get('days')?.trim() || 'all';

  if (!VALID_STATUSES.has(status)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_STATUS', message: '面试状态筛选参数无效' } }, { status: 400 });
  }
  if (!VALID_OUTCOMES.has(outcome)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_OUTCOME', message: '面试结果筛选参数无效' } }, { status: 400 });
  }
  if (!VALID_MODES.has(mode)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_MODE', message: '面试模式筛选参数无效' } }, { status: 400 });
  }
  if (!VALID_LANGUAGES.has(language)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_LANGUAGE', message: '面试语言筛选参数无效' } }, { status: 400 });
  }
  if (userId && !UUID_PATTERN.test(userId)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_USER_ID', message: '学员 ID 无效' } }, { status: 400 });
  }

  let days: number | null = null;
  if (daysRaw !== 'all') {
    const parsedDays = Number(daysRaw);
    if (!Number.isInteger(parsedDays) || parsedDays <= 0 || parsedDays > 365) {
      return NextResponse.json({ data: null, error: { code: 'INVALID_DAYS', message: '时间范围参数无效' } }, { status: 400 });
    }
    days = parsedDays;
  }

  try {
    const result = await listAdminInterviews({
      page,
      pageSize,
      search,
      status,
      outcome,
      mode,
      language,
      userId,
      days,
    });
    return NextResponse.json({
      data: result.items,
      summary: result.summary,
      meta: result.meta,
      error: null,
    });
  } catch (error) {
    console.error('[Admin Interviews] list query failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_INTERVIEWS_LIST_FAILED', message: '加载模拟面试观测记录失败' } },
      { status: 500 },
    );
  }
}
