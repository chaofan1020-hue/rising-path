import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { listAdminInterviews } from '@/lib/admin-interviews';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PAGE_SIZE = 50;

function positiveInteger(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;

  const { id: userId } = await params;
  if (!UUID_PATTERN.test(userId)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_STUDENT_ID', message: '学生 ID 无效' } }, { status: 400 });
  }

  const page = positiveInteger(request.nextUrl.searchParams.get('page'), 1);
  const pageSize = Math.min(positiveInteger(request.nextUrl.searchParams.get('pageSize'), 20), MAX_PAGE_SIZE);

  try {
    const result = await listAdminInterviews({
      page,
      pageSize,
      userId,
    });

    return NextResponse.json({
      data: result.items,
      summary: result.summary,
      meta: { page, pageSize, total: result.meta.total },
      error: null,
    });
  } catch (error) {
    console.error('[Admin Student Interviews] query failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_STUDENT_INTERVIEWS_FAILED', message: '获取学员面试记录失败' } },
      { status: 500 },
    );
  }
}
