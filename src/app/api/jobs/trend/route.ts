import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { enforceGuestJobRateLimit, isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { jobReadTable } from '@/lib/job-read-source';
import { jobStatsRecentDayWindows, JOB_STATS_TIME_ZONE } from '@/lib/job-stats-day';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const DEFAULT_DAYS = 14;
const MIN_DAYS = 7;
const MAX_DAYS = 30;
const RESPONSE_CACHE_MS = 60 * 1000;
const HISTORICAL_DAY_CACHE_MS = 15 * 60 * 1000;

export type JobDailyTrendPoint = {
  date: string;
  label: string;
  count: number;
  isToday: boolean;
};

export type JobDailyTrendResponse = {
  days: number;
  date: string;
  timeZone: string;
  today: number;
  totalAdded: number;
  avgDaily: number;
  peak: { date: string; label: string; count: number } | null;
  series: JobDailyTrendPoint[];
  generated_at: string;
};

const responseCache = new Map<string, { expiresAt: number; value: JobDailyTrendResponse }>();
const historicalDayCache = new Map<string, { expiresAt: number; count: number }>();
const inflightRequests = new Map<string, Promise<JobDailyTrendResponse>>();

function parseDays(raw: string | null): number {
  if (!raw) return DEFAULT_DAYS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, parsed));
}

async function countJobsInWindow(
  client: ReturnType<typeof getSupabaseClient>,
  startUtc: string,
  endUtc: string,
): Promise<number> {
  // Exact index-backed count on jobs_v3_active_created_idx (is_active = true, created_at desc).
  const { count, error } = await client
    .from(jobReadTable())
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true)
    .gte('created_at', startUtc)
    .lt('created_at', endUtc);
  if (error) {
    throw new Error(error.message || '统计每日新增岗位失败');
  }
  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
}

async function computeDailyTrend(days: number): Promise<JobDailyTrendResponse> {
  const now = Date.now();
  const windows = jobStatsRecentDayWindows(days, new Date(now));
  const client = getSupabaseClient();

  // Prune expired historical entries opportunistically to keep cache bounded.
  if (historicalDayCache.size > 64) {
    for (const [k, entry] of historicalDayCache.entries()) {
      if (entry.expiresAt <= now) historicalDayCache.delete(k);
    }
  }

  const series: JobDailyTrendPoint[] = await Promise.all(
    windows.map(async (win) => {
      if (!win.isToday) {
        const cached = historicalDayCache.get(win.date);
        if (cached && cached.expiresAt > now) {
          return { date: win.date, label: win.label, count: cached.count, isToday: false };
        }
      }
      const count = await countJobsInWindow(client, win.startUtc, win.endUtc);
      if (!win.isToday) {
        historicalDayCache.set(win.date, {
          count,
          expiresAt: Date.now() + HISTORICAL_DAY_CACHE_MS,
        });
      }
      return {
        date: win.date,
        label: win.label,
        count,
        isToday: win.isToday,
      };
    }),
  );

  const todayPoint = series[series.length - 1];
  const totalAdded = series.reduce((sum, p) => sum + p.count, 0);
  const avgDaily = Math.round(totalAdded / Math.max(1, series.length));
  let peak: { date: string; label: string; count: number } | null = null;
  for (const point of series) {
    if (!peak || point.count > peak.count) {
      peak = { date: point.date, label: point.label, count: point.count };
    }
  }

  return {
    days: series.length,
    date: todayPoint?.date || '',
    timeZone: JOB_STATS_TIME_ZONE,
    today: todayPoint?.count ?? 0,
    totalAdded,
    avgDaily,
    peak,
    series,
    generated_at: new Date().toISOString(),
  };
}

export async function GET(request: NextRequest) {
  try {
    const denied = await requireJobAccess(request);
    if (denied) {
      if (!isGuestJobBrowseEnabled()) return denied;
      const limited = await enforceGuestJobRateLimit(request, 'facets');
      if (limited) return limited;
    }

    const days = parseDays(request.nextUrl.searchParams.get('days'));
    const todayDate = jobStatsRecentDayWindows(1)[0].date;
    const cacheKey = `${days}:${todayDate}`;

    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.value, {
        headers: { 'Cache-Control': 'private, max-age=60' },
      });
    }

    let pending = inflightRequests.get(cacheKey);
    if (!pending) {
      pending = computeDailyTrend(days).finally(() => {
        inflightRequests.delete(cacheKey);
      });
      inflightRequests.set(cacheKey, pending);
    }

    const value = await pending;
    // Evict stale day keys if date rolled over.
    if (responseCache.size > 16) responseCache.clear();
    responseCache.set(cacheKey, { expiresAt: Date.now() + RESPONSE_CACHE_MS, value });

    return NextResponse.json(value, {
      headers: { 'Cache-Control': 'private, max-age=60' },
    });
  } catch (error) {
    console.error('Error fetching daily job trend:', error);
    return NextResponse.json(
      { error: '获取每日岗位新增趋势失败' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    );
  }
}
