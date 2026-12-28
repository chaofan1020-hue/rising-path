import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { adminMigrationUnavailable } from '@/lib/admin-dependency-status';
import { isValidEmail } from '@/lib/auth-shared';
import { normalizeEmail } from '@/lib/auth-security';
import { studentPublicCode } from '@/lib/admin-student-identity';
import { computeStudentTelemetryMap, maxIso } from '@/lib/admin-student-telemetry';

const MAX_PAGE_SIZE = 100;
const SORT_OPTIONS = ['recent_activity', 'usage_duration', 'ai_usage', 'resumes', 'interviews'] as const;

function positiveInteger(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function cleanSearch(value: string | null): string | null {
  const cleaned = value?.trim().replace(/[%_]/g, ' ').slice(0, 100).trim();
  return cleaned || null;
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;

  const params = request.nextUrl.searchParams;
  const page = positiveInteger(params.get('page'), 1);
  const pageSize = Math.min(positiveInteger(params.get('pageSize'), 25), MAX_PAGE_SIZE);
  const rawSearch = cleanSearch(params.get('search'));
  const sort = params.get('sort') || 'recent_activity';
  if (!SORT_OPTIONS.includes(sort as (typeof SORT_OPTIONS)[number])) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_SORT', message: '排序方式无效' } }, { status: 400 });
  }

  try {
    const client = getSupabaseClient();
    let emailUserId: string | null = null;
    let search = rawSearch;
    if (rawSearch && isValidEmail(normalizeEmail(rawSearch))) {
      const { data, error } = await client.rpc('find_auth_user_id_by_email', { p_email: normalizeEmail(rawSearch) });
      if (error) {
        const migrationResponse = adminMigrationUnavailable(error, ['0121_admin_sessions.sql'], '按邮箱搜索依赖数据库迁移，当前环境尚未部署');
        if (migrationResponse) return migrationResponse;
        throw new Error(error.message);
      }
      emailUserId = typeof data === 'string' ? data : null;
      search = null;
      if (!emailUserId) {
        return NextResponse.json({ data: [], meta: { page, pageSize, total: 0 }, error: null });
      }
    }

    const directoryArgs = {
      p_search: search,
      p_sort: sort,
      p_page: page,
      p_page_size: pageSize,
      p_email_user_id: emailUserId,
    };
    const legacySort = sort === 'usage_duration' ? 'recent_activity' : sort;

    let [directoryResult, countResult] = await Promise.all([
      client.rpc('get_admin_student_directory_v4', directoryArgs),
      client.rpc('get_admin_student_directory_v4_count', {
        p_search: search,
        p_email_user_id: emailUserId,
      }),
    ]);

    if (directoryResult.error || countResult.error) {
      [directoryResult, countResult] = await Promise.all([
        client.rpc('get_admin_student_directory_v3', { ...directoryArgs, p_sort: legacySort }),
        client.rpc('get_admin_student_directory_v3_count', {
          p_search: search,
          p_email_user_id: emailUserId,
        }),
      ]);
    }

    if (directoryResult.error || countResult.error) {
      [directoryResult, countResult] = await Promise.all([
        client.rpc('get_admin_student_directory_v2', { ...directoryArgs, p_sort: legacySort }),
        client.rpc('get_admin_student_directory_v2_count', {
          p_search: search,
          p_email_user_id: emailUserId,
        }),
      ]);
    }

    if (directoryResult.error || countResult.error) {
      [directoryResult, countResult] = await Promise.all([
        client.rpc('get_admin_student_directory', {
          p_search: search || (emailUserId || null),
          p_sort: legacySort,
          p_page: page,
          p_page_size: pageSize,
        }),
        client.rpc('get_admin_student_directory_count', { p_search: search || (emailUserId || null) }),
      ]);
    }

    if (directoryResult.error || countResult.error) {
      throw new Error(directoryResult.error?.message || countResult.error?.message);
    }

    const rawRows = (directoryResult.data || []) as Array<Record<string, unknown>>;
    const pageUserIds = rawRows
      .map((r) => (typeof r.user_id === 'string' ? r.user_id : ''))
      .filter(Boolean);
    const telemetryMap = await computeStudentTelemetryMap(pageUserIds);

    const rows = rawRows.map((row) => {
      const uid = typeof row.user_id === 'string' ? row.user_id : '';
      const t = uid ? telemetryMap.get(uid) : undefined;
      const rowLastActivity = typeof row.last_activity_at === 'string' ? row.last_activity_at : null;
      const rowLastSignIn = typeof row.last_sign_in_at === 'string' ? row.last_sign_in_at : null;
      const rowLastSeen = typeof row.last_seen_at === 'string' ? row.last_seen_at : null;
      const mergedLastActivity =
        maxIso(rowLastActivity, rowLastSignIn, rowLastSeen, t?.lastActivityAt, t?.lastSeenAt, t?.lastLoginAt) ||
        rowLastActivity;
      const mergedLastLogin = maxIso(rowLastSignIn, t?.lastLoginAt);
      const mergedLastSeen = maxIso(rowLastSeen, t?.lastSeenAt);

      return {
        ...row,
        last_activity_at: mergedLastActivity,
        last_sign_in_at: mergedLastLogin,
        last_seen_at: mergedLastSeen,
        public_code: row.public_code || (uid ? studentPublicCode(uid) : null),
        display_name: row.display_name === '未命名用户' ? '未设置姓名' : row.display_name,
        telemetry: t
          ? {
              estimated_minutes: t.estimatedMinutes,
              tracked_minutes: t.trackedMinutes,
              duration_source: t.durationSource,
              active_days: t.activeDays,
              session_count: t.sessionCount,
              voice_minutes: t.voiceMinutes,
              favorites_count: t.favoritesCount,
              ats_opt_count: t.atsOptCount,
              paid_amount_minor: t.paidAmountMinor,
              funnel_stage: t.funnelStage,
              top_feature: t.topFeatures[0]?.feature ?? null,
              is_online_now: t.isOnlineNow,
              presence_status: t.presenceStatus,
              last_seen_at: mergedLastSeen,
              last_login_at: mergedLastLogin,
              last_ip: t.lastIp || (typeof row.last_ip === 'string' ? row.last_ip : null),
              last_ip_masked: t.lastIpMasked || (typeof row.last_ip_masked === 'string' ? row.last_ip_masked : null),
              last_location: t.lastLocation || (typeof row.last_location === 'string' ? row.last_location : null),
              last_path: t.lastPath || (typeof row.last_path === 'string' ? row.last_path : null),
              last_device_type: t.lastDeviceType || (typeof row.last_device_type === 'string' ? row.last_device_type : null),
              visit_count_30d: t.visitCount30d,
            }
          : null,
      };
    });

    return NextResponse.json({
      data: rows,
      meta: { page, pageSize, total: Number(countResult.data || 0) },
      error: null,
    });
  } catch (error) {
    console.error('[Admin Students] directory query failed:', error);
    const migrationResponse = adminMigrationUnavailable(
      error,
      ['0034_admin_student_directory.sql', '0122_admin_student_identity.sql', '0123_admin_student_email_identity.sql'],
      '学生目录依赖数据库迁移，当前环境尚未部署',
    );
    if (migrationResponse) return migrationResponse;
    return NextResponse.json({ data: null, error: { code: 'ADMIN_STUDENT_DIRECTORY_FAILED', message: '获取学生目录失败' } }, { status: 500 });
  }
}
