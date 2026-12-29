import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { adminMigrationUnavailable } from '@/lib/admin-dependency-status';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const dynamic = 'force-dynamic';

const ALLOWED_DAYS = new Set([0, 1, 7, 14, 30, 90, 180, 365]);

export interface AdminSiteTrafficData {
  retentionDays: number;
  today: {
    date: string;
    pv: number;
    uv: number;
    uniqueIps: number;
    authedUv: number;
    mobilePv: number;
  };
  yesterday: {
    date: string;
    pv: number;
    uv: number;
    uniqueIps: number;
  };
  totals: {
    days: number;
    pv: number;
    uv: number;
    uniqueIps: number;
    authedUv: number;
    mobilePv: number;
    sessions?: number;
    activeMinutes?: number;
  };
  sessionMetrics?: {
    sessions: number;
    authedSessions: number;
    newVisitors: number;
    returningVisitors: number;
    bounceRate: number;
    avgSessionSeconds: number;
    pagesPerSession: number;
  };
  dailySeries: Array<{
    date: string;
    pv: number;
    uv: number;
    uniqueIps: number;
    authedUv: number;
    mobilePv: number;
    sessions?: number;
    activeMinutes?: number;
  }>;
  topPaths: Array<{ label: string; pv: number; uv: number }>;
  topCountries: Array<{ code: string; label: string; uv: number; pv: number }>;
  topCities: Array<{ label: string; uv: number; pv: number }>;
  topReferrers: Array<{ label: string; uv: number; pv: number }>;
  devices: { desktop: number; mobile: number; tablet: number };
  recentVisits: Array<{
    id: number;
    visitedAt: string;
    visitDate: string;
    ipAddress: string;
    ipMasked: string;
    countryCode: string | null;
    countryName: string | null;
    regionName: string | null;
    cityName: string | null;
    path: string;
    referrerHost: string | null;
    utmSource: string | null;
    channelGroup?: string | null;
    clientTz?: string | null;
    deviceType: 'desktop' | 'mobile' | 'tablet';
    userAgentFamily: string | null;
    isAuthenticated: boolean;
    userId?: string | null;
    studentCode?: string | null;
    studentName?: string | null;
  }>;
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.dashboardRead);
  if (permissionError) return permissionError;

  const daysParam = (request.nextUrl.searchParams.get('days') || '14').trim().toLowerCase();
  const parsedDays = daysParam === 'all' ? 0 : Number(daysParam);
  const days = ALLOWED_DAYS.has(parsedDays) ? parsedDays : 14;
  const rawLimit = Number(request.nextUrl.searchParams.get('recentLimit') || '60');
  const recentLimit = Number.isInteger(rawLimit) ? Math.max(10, Math.min(rawLimit, 100)) : 60;

  try {
    const { data, error } = await getSupabaseClient().rpc('get_admin_site_traffic', {
      p_days: days,
      p_recent_limit: recentLimit,
    });
    if (error) throw new Error(error.message);

    return NextResponse.json(
      { data: data as AdminSiteTrafficData, error: null },
      { headers: { 'Cache-Control': 'private, no-store, max-age=0, must-revalidate' } },
    );
  } catch (error) {
    console.error('[Admin Traffic] query failed:', error);
    const migrationResponse = adminMigrationUnavailable(
      error,
      ['0205_site_traffic_analytics.sql'],
      '网站访问流量监控依赖 0205 数据库迁移，当前环境尚未执行',
    );
    if (migrationResponse) return migrationResponse;
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_TRAFFIC_QUERY_FAILED', message: '获取网站访问流量失败' } },
      { status: 500 },
    );
  }
}
