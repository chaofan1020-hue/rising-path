import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { adminMigrationUnavailable } from '@/lib/admin-dependency-status';
import { getAdminTrafficDeep } from '@/lib/admin-traffic-deep';
import { isTrafficRangeKey } from '@/lib/admin-traffic-helpers';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.dashboardRead);
  if (permissionError) return permissionError;

  const rawRange = (request.nextUrl.searchParams.get('range') || '30d').trim().toLowerCase();
  const range = isTrafficRangeKey(rawRange) ? rawRange : '30d';
  const force = request.nextUrl.searchParams.get('refresh') === '1';

  try {
    const data = await getAdminTrafficDeep(range, force);
    return NextResponse.json(
      { data, error: null },
      { headers: { 'Cache-Control': 'private, no-store, max-age=0, must-revalidate' } },
    );
  } catch (error) {
    console.error('[Admin Traffic Deep] query failed:', error);
    const migrationResponse = adminMigrationUnavailable(
      error,
      ['0216_site_traffic_sessions_and_hourly.sql', '0217_site_behavior_events_and_attribution.sql'],
      '深度流量分析依赖 0216 / 0217 数据库迁移，当前环境尚未部署',
    );
    if (migrationResponse) return migrationResponse;
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_TRAFFIC_DEEP_FAILED', message: '获取平台流量深度分析失败' } },
      { status: 500 },
    );
  }
}
