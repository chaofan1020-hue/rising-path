import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { getAdminTrafficDeep } from '@/lib/admin-traffic-deep';
import { buildTrafficCsv, isTrafficRangeKey } from '@/lib/admin-traffic-helpers';

export const dynamic = 'force-dynamic';

const VALID_KINDS = new Set(['daily', 'hourly', 'sessions', 'searches']);

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.dashboardRead);
  if (permissionError) return permissionError;

  const rawRange = (request.nextUrl.searchParams.get('range') || '30d').trim().toLowerCase();
  const range = isTrafficRangeKey(rawRange) ? rawRange : '30d';
  const rawKind = (request.nextUrl.searchParams.get('kind') || 'daily').trim().toLowerCase();
  const kind = (VALID_KINDS.has(rawKind) ? rawKind : 'daily') as 'daily' | 'hourly' | 'sessions' | 'searches';

  try {
    const data = await getAdminTrafficDeep(range);
    const csv = buildTrafficCsv(data, kind);
    const filename = `liorvix-traffic-${kind}-${range}-${data.toDate}.csv`;
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
      },
    });
  } catch (error) {
    console.error('[Admin Traffic Export] failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_TRAFFIC_EXPORT_FAILED', message: '导出流量报表失败' } },
      { status: 500 },
    );
  }
}
