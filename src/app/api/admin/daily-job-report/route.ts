import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { resolveAdminSession } from '@/lib/admin-auth';
import { recordAdminAuditEvent } from '@/lib/admin-audit';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  getDailyJobReportConfig,
  getDailyJobReportDashboardState,
  saveDailyJobReportConfig,
} from '@/lib/daily-job-report';
import { rescheduleDailyJobReportWorker } from '@/lib/daily-job-report-worker';

async function listSuggestedAdminEmails(): Promise<string[]> {
  try {
    const listed = await getSupabaseClient().rpc('list_admin_accounts');
    if (listed.error || !Array.isArray(listed.data)) return [];
    const emails = new Set<string>();
    for (const row of listed.data as Array<{ email?: unknown; status?: unknown }>) {
      if (row.status === 'active' && typeof row.email === 'string' && row.email.includes('@')) {
        emails.add(row.email.trim().toLowerCase());
      }
    }
    return Array.from(emails);
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsRead);
  if (permissionError) return permissionError;

  try {
    const [dashboard, suggestedAdminEmails] = await Promise.all([
      getDailyJobReportDashboardState(),
      listSuggestedAdminEmails(),
    ]);
    return NextResponse.json({
      data: { ...dashboard, suggestedAdminEmails },
      error: null,
    });
  } catch (error) {
    console.error('[Admin DailyJobReport] GET failed:', error);
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'DAILY_JOB_REPORT_LOAD_FAILED',
          message: error instanceof Error ? error.message : '加载每日岗位报表配置失败',
        },
      },
      { status: 500 },
    );
  }
}

export async function PUT(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const body = (await request.json()) as {
      enabled?: boolean;
      recipients?: string[];
      sendTimeBj?: string;
      windowMode?: 'rolling_24h' | 'prev_day_bj';
      continents?: string[];
      employmentKinds?: string[];
      maxAttachmentMb?: number;
    };

    const session = await resolveAdminSession(request);
    const actor = session?.adminUserId || session?.role || 'admin';
    const before = await getDailyJobReportConfig();
    const saved = await saveDailyJobReportConfig(body, actor);

    // 立即重置零轮询精准定时闹钟，新时间即刻生效
    await rescheduleDailyJobReportWorker();

    await recordAdminAuditEvent({
      request,
      action: 'daily_job_report.config.update',
      resourceType: 'daily_job_report_config',
      resourceId: '1',
      beforeData: before as unknown as Record<string, unknown>,
      afterData: saved as unknown as Record<string, unknown>,
    });

    const dashboard = await getDailyJobReportDashboardState();
    const suggestedAdminEmails = await listSuggestedAdminEmails();
    return NextResponse.json({
      data: { ...dashboard, suggestedAdminEmails },
      error: null,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : '保存每日岗位报表配置失败';
    const isValidation = /格式无效|最多配置|无效/.test(msg);
    return NextResponse.json(
      { data: null, error: { code: 'DAILY_JOB_REPORT_SAVE_FAILED', message: msg } },
      { status: isValidation ? 400 : 500 },
    );
  }
}
