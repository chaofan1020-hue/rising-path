import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { resolveAdminSession } from '@/lib/admin-auth';
import { recordAdminAuditEvent } from '@/lib/admin-audit';
import { executeDailyJobReportRun } from '@/lib/daily-job-report';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const body = (await request.json().catch(() => ({}))) as {
      mode?: 'manual' | 'test';
      testEmail?: string;
    };
    const triggerType = body.mode === 'test' ? 'test' : 'manual';
    let overrideRecipients: string[] | undefined;

    if (typeof body.testEmail === 'string' && body.testEmail.trim()) {
      const clean = body.testEmail.trim().toLowerCase();
      if (!EMAIL_RE.test(clean)) {
        return NextResponse.json(
          { data: null, error: { code: 'INVALID_EMAIL', message: '测试收件邮箱格式无效' } },
          { status: 400 },
        );
      }
      overrideRecipients = [clean];
    }

    const session = await resolveAdminSession(request);
    const actor = session?.adminUserId || session?.role || 'admin';

    const result = await executeDailyJobReportRun({
      triggerType,
      triggeredBy: actor,
      overrideRecipients,
    });

    await recordAdminAuditEvent({
      request,
      action: triggerType === 'test' ? 'daily_job_report.send_test' : 'daily_job_report.send_manual',
      resourceType: 'daily_job_report_run',
      resourceId: result.run?.id ?? null,
      metadata: {
        triggerType,
        status: result.run?.status ?? null,
        jobCount: result.run?.jobCount ?? 0,
        recipientCount: result.run?.recipients.length ?? 0,
      },
    });

    return NextResponse.json({ data: result.run, error: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : '发送报表邮件失败';
    console.error('[Admin DailyJobReport] send failed:', error);
    return NextResponse.json(
      { data: null, error: { code: 'DAILY_JOB_REPORT_SEND_FAILED', message } },
      { status: 500 },
    );
  }
}
