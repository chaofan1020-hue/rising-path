import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import { enforcePublicJobRateLimit } from '@/lib/public-job-rate-limit';
import { jobReadTable } from '@/lib/job-read-source';
import { verifyJobLink, type JobLinkVerifyTarget, type VerifyJobLinkResult } from '@/lib/job-link-verify';

/**
 * 链接健康检查从 `GET /api/jobs/[id]` 拆出来后的唯一写入口。
 *
 * POST /api/jobs/[id]/verify
 *   ?dryRun=1   只抓官网、给出结论，不写 jobs / job_sync_records
 *   ?queue=1    用户浏览轻量复核：疑似 404/410 只写 job_sync_records 入后台复核队列，不直接下架
 *   ?force=1    跳过 30s 防抖，立刻重查
 *   无参数      距上次检查 ≥30s 才真的打外网，否则复用已有结论（cached=true）
 *
 * 有效链接：200 `{ verify: { availability: 'valid', httpStatus: 200, ... } }`
 * 失效链接：上游 410 / 下架页 → HTTP 410 + availability='closed'、jobClosed=true（本次已下架）
 *           上游 404 首次 → 200 + availability='unknown'、failures=1（第二次 404 才下架）
 *           被反爬拦截 → 200 + availability='blocked'，不判定岗位状态
 * dryRun：不写库，只给结论；本来会被关掉的返回 200 + wouldClose=true。
 */
export const dynamic = 'force-dynamic';

const VERIFY_COLUMNS = [
  'id',
  'job_url',
  'company',
  'description',
  'requirements',
  'responsibilities',
  'experience_min_years',
  'experience_max_years',
  'experience_text',
  'region',
  'posted_at',
  'source_system',
  'sponsorship',
  'field_evidence',
  'is_active',
].join(',');

const CACHE_HEADERS = { 'Cache-Control': 'no-store' };

function publicVerify(result: VerifyJobLinkResult) {
  return {
    jobId: result.jobId,
    dryRun: result.dryRun,
    queueOnly: result.queueOnly,
    cached: result.cached,
    verify: {
      httpStatus: result.httpStatus,
      availability: result.availability,
      health: result.health,
      checkedAt: result.checkedAt,
      stale: result.stale,
      failures: result.failures,
      closed: result.closed,
      jobClosed: result.jobClosed,
      wouldClose: result.wouldClose,
      refreshedFields: result.refreshedFields,
      persisted: result.persisted,
      writeError: result.writeError,
      error: result.error,
    },
  };
}

function readBooleanFlag(value: unknown): boolean {
  return value === true || value === '1' || value === 'true';
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireJobAccess(request);
  if (denied) {
    if (!isPublicJobDetailEnabled()) return denied;
    const limited = await enforcePublicJobRateLimit(request);
    if (limited) return limited;
  }

  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400, headers: CACHE_HEADERS });
  }

  // 空 body 是合法调用：默认「按需检查」。
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const dryRun = readBooleanFlag(body.dryRun) || readBooleanFlag(request.nextUrl.searchParams.get('dryRun'));
  const queueOnly = !dryRun && (readBooleanFlag(body.queue) || readBooleanFlag(request.nextUrl.searchParams.get('queue')));
  const force = readBooleanFlag(body.force) || readBooleanFlag(request.nextUrl.searchParams.get('force'));

  try {
    const client = getSupabaseClient();
    const { data, error } = await client
      .from(jobReadTable())
      .select(VERIFY_COLUMNS)
      .eq('id', id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: '读取岗位失败' }, { status: 500, headers: CACHE_HEADERS });
    }
    if (!data) {
      return NextResponse.json({ error: '岗位不存在' }, { status: 404, headers: CACHE_HEADERS });
    }

    // select 列串是运行时拼的，supabase 解析不到行类型，这里显式收窄。
    const row = data as unknown as JobLinkVerifyTarget;
    const result = await verifyJobLink(client, row, {
      dryRun,
      queueOnly,
      force,
      // 同一个岗位 30s 内重复调用复用已有结论，避免被刷新页面刷成对官网的压测。
      minIntervalMs: 30_000,
      refreshWhenContentInvalid: false,
    });
    const payload = publicVerify(result);

    if (!row.job_url) {
      return NextResponse.json({ ...payload, error: '该岗位没有可用官网链接' }, { status: 422, headers: CACHE_HEADERS });
    }

    if (result.jobClosed) {
      return NextResponse.json(
        { ...payload, error: '该岗位已下架或官网链接已失效' },
        { status: 410, headers: CACHE_HEADERS },
      );
    }

    // 判定已关闭但岗位还没下架：不能对外说「已下架」，也不能假装检查成功（dryRun/queueOnly 除外）。
    if (result.closed && !result.jobClosed && !result.dryRun && !result.queueOnly) {
      return NextResponse.json(
        {
          ...payload,
          error: result.writeError
            || (result.cached ? '已有检查结论为关闭，但岗位仍在架上' : '链接检查已判定岗位关闭，但写入失败'),
        },
        { status: 502, headers: CACHE_HEADERS },
      );
    }

    return NextResponse.json(
      result.writeError ? { ...payload, warning: result.writeError } : payload,
      { status: 200, headers: CACHE_HEADERS },
    );
  } catch (error) {
    console.error('Error verifying job link:', error);
    return NextResponse.json({ error: '链接检查失败' }, { status: 500, headers: CACHE_HEADERS });
  }
}
