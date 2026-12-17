import { NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { targetRegionPostgrestClauses } from '@/lib/job-region-scope';
import { requireJobAccess } from '@/lib/job-access';
import { jobReadTable } from '@/lib/job-read-source';
import { jobStatsPeriodStarts, JOB_STATS_TIME_ZONE } from '@/lib/job-stats-day';

// GET /api/jobs/stats - 获取岗位统计数据
//
// The aggregate counters stay planner-estimated: exact COUNT(*) over the whole
// active catalogue OR-ed with region clauses exceeded Supabase's statement
// timeout. `today` is the exception: it is an exact, index-backed global count
// over the current Asia/Shanghai calendar day and is the single source for the
// workbench's "今日新增" label. It must never be narrowed by list filters.

const STATS_CACHE_MS = 60 * 1000;
type JobStats = {
  today: number;
  thisWeek: number;
  thisMonth: number;
  total: number;
  regionBreakdown: Record<string, number>;
  date: string;
  timeZone: string;
  todayExact: boolean;
  estimated: boolean;
};
let statsCache: { expiresAt: number; value: JobStats } | null = null;

async function countJobs(
  client: ReturnType<typeof getSupabaseClient>,
  options: { targetIndex: boolean; since?: string },
): Promise<number> {
  let query = client
    .from(jobReadTable())
    .select('id', { count: 'planned', head: true })
    .eq('is_active', true);
  query = options.targetIndex
    ? query.eq('matches_target_region', true)
    : query.or(targetRegionPostgrestClauses().join(','));
  if (options.since) query = query.gte('created_at', options.since);
  const { count, error } = await query;
  if (error) throw new Error(error.message || '统计岗位失败');
  return count ?? 0;
}

async function countTodayJobs(
  client: ReturnType<typeof getSupabaseClient>,
  startUtc: string,
  endUtc: string,
): Promise<number> {
  // Exact count on the partial index jobs_v3_active_created_idx: bounded to one
  // calendar day, no region OR clauses, no target-region subset.
  const { count, error } = await client
    .from(jobReadTable())
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true)
    .gte('created_at', startUtc)
    .lt('created_at', endUtc);
  if (error) throw new Error(error.message || '统计今日新增岗位失败');
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    throw new Error('统计今日新增岗位未返回精确计数');
  }
  return count;
}

export async function GET(request: Request) {
  // 岗位总量/新增量也是岗位库信息，未登录访客不应拿到；管理员会话仍然放行。
  const denied = await requireJobAccess(request);
  if (denied) return denied;

  try {
    const periods = jobStatsPeriodStarts();
    // Never serve a value whose business date has just rolled over in Shanghai.
    // The TTL is short, but a cache entry created at 23:59 can still be alive
    // after 00:00 and would leave the workbench showing "—" for the new day.
    if (statsCache && statsCache.expiresAt > Date.now() && statsCache.value.date === periods.date) {
      return NextResponse.json(statsCache.value, {
        headers: { 'Cache-Control': 'private, no-store, max-age=0' },
      });
    }

    const client = getSupabaseClient();

    // Probe once: with migration 0127 applied this is an indexed boolean; the
    // fallback keeps older deployments working during a rolling release.
    let targetIndex = true;
    const totalPromise = countJobs(client, { targetIndex }).catch(async () => {
      targetIndex = false;
      return countJobs(client, { targetIndex });
    });
    const [total, todayCount] = await Promise.all([
      totalPromise,
      countTodayJobs(client, periods.startUtc, periods.endUtc),
    ]);
    const [weekCount, monthCount] = await Promise.all([
      countJobs(client, { targetIndex, since: periods.weekStartUtc }),
      countJobs(client, { targetIndex, since: periods.monthStartUtc }),
    ]);

    const value: JobStats = {
      today: todayCount,
      thisWeek: weekCount,
      thisMonth: monthCount,
      total,
      regionBreakdown: {},
      date: periods.date,
      timeZone: JOB_STATS_TIME_ZONE,
      todayExact: true,
      estimated: true,
    };
    statsCache = { expiresAt: Date.now() + STATS_CACHE_MS, value };

    return NextResponse.json(value, {
      headers: { 'Cache-Control': 'private, no-store, max-age=0' },
    });
  } catch (error) {
    console.error('Error fetching job stats:', error);
    return NextResponse.json(
      { error: '获取岗位统计数据失败', today: 0, thisWeek: 0, thisMonth: 0, total: 0 },
      { status: 503 }
    );
  }
}
