import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import {
  getDailyJobReportConfig,
  getDailyJobReportRunById,
  queryDailyNewJobs,
} from '@/lib/daily-job-report';
import { buildDailyJobsWorkbook, computeReportWindow } from '@/lib/daily-job-report-excel';

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsRead);
  if (permissionError) return permissionError;

  try {
    const runIdParam = request.nextUrl.searchParams.get('runId');
    let windowStart: Date;
    let windowEnd: Date;
    let reportDateBj: string;
    let filters: { continents?: string[]; employmentKinds?: string[] };

    if (runIdParam) {
      const runId = Number(runIdParam);
      if (!Number.isInteger(runId) || runId <= 0) {
        return NextResponse.json(
          { data: null, error: { code: 'INVALID_RUN_ID', message: '无效的报表记录 ID' } },
          { status: 400 },
        );
      }
      const run = await getDailyJobReportRunById(runId);
      if (!run) {
        return NextResponse.json(
          { data: null, error: { code: 'RUN_NOT_FOUND', message: '未找到对应的报表记录' } },
          { status: 404 },
        );
      }
      windowStart = new Date(run.windowStart);
      windowEnd = new Date(run.windowEnd);
      reportDateBj = run.reportDateBj;
      filters = run.filtersSnapshot || {};
    } else {
      const config = await getDailyJobReportConfig();
      const win = computeReportWindow(new Date(), config.sendTimeBj, config.windowMode, false);
      windowStart = win.windowStart;
      windowEnd = win.windowEnd;
      reportDateBj = win.reportDateBj;
      filters = { continents: config.continents, employmentKinds: config.employmentKinds };
    }

    const { rows } = await queryDailyNewJobs(windowStart, windowEnd, filters);
    const { buffer, fileName } = await buildDailyJobsWorkbook(rows, reportDateBj);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[Admin DailyJobReport] download failed:', error);
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'DAILY_JOB_REPORT_DOWNLOAD_FAILED',
          message: error instanceof Error ? error.message : '导出每日岗位 Excel 失败',
        },
      },
      { status: 500 },
    );
  }
}
