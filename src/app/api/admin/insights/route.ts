import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { computePlatformUpgradeInsights } from '@/lib/admin-platform-insights';

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.dashboardRead);
  if (permissionError) return permissionError;

  try {
    const force = request.nextUrl.searchParams.get('refresh') === '1';
    const data = await computePlatformUpgradeInsights(force);
    return NextResponse.json({ data, error: null });
  } catch (error) {
    console.error('[Admin Insights] query failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_INSIGHTS_FAILED', message: '获取产品升级行为洞察失败' } },
      { status: 500 },
    );
  }
}
