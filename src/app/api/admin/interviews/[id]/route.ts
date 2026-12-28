import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { getAdminInterviewDetail } from '@/lib/admin-interviews';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;

  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json(
      { data: null, error: { code: 'INVALID_SESSION_ID', message: '面试场次 ID 无效' } },
      { status: 400 },
    );
  }

  const sessionId = Number(id);
  try {
    const detail = await getAdminInterviewDetail(sessionId);
    if (!detail) {
      return NextResponse.json(
        { data: null, error: { code: 'INTERVIEW_NOT_FOUND', message: '面试记录不存在' } },
        { status: 404 },
      );
    }
    return NextResponse.json({ data: detail, error: null });
  } catch (error) {
    console.error('[Admin Interview Detail] query failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_INTERVIEW_DETAIL_FAILED', message: '获取面试复盘详情失败' } },
      { status: 500 },
    );
  }
}
