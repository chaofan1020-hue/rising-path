import type {
  StudentDailyActivityPoint,
  StudentDailyTrackedRow,
  StudentDurationSource,
  StudentFunnelStage,
  StudentPresenceStatus,
  StudentPresenceSummaryRow,
  StudentTelemetry,
} from '@/lib/admin-student-telemetry-types';

export * from '@/lib/admin-student-telemetry-types';

const SESSION_GAP_MS = 20 * 60 * 1000;
const SINGLE_EVENT_MINUTES = 2;
const MAX_SESSION_MINUTES = 180;
const UTC8_OFFSET_MS = 8 * 3600 * 1000;
export const ONLINE_WINDOW_MS = 5 * 60 * 1000;
const RECENT_TODAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_7D_MS = 7 * 24 * 60 * 60 * 1000;

export function toUtc8DateKey(ms: number): string {
  return new Date(ms + UTC8_OFFSET_MS).toISOString().slice(0, 10);
}

export function toUtc8Hour(ms: number): number {
  return new Date(ms + UTC8_OFFSET_MS).getUTCHours();
}

export function parseMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function maxIso(...values: Array<string | null | undefined>): string | null {
  let bestMs = Number.NEGATIVE_INFINITY;
  let bestIso: string | null = null;
  for (const value of values) {
    const ms = parseMs(value);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      bestIso = new Date(ms).toISOString();
    }
  }
  return bestIso;
}

export function formatGeoLocation(input: {
  countryCode?: string | null;
  countryName?: string | null;
  regionName?: string | null;
  cityName?: string | null;
}): string | null {
  const country = (input.countryName || '').trim();
  const city = (input.cityName || '').trim();
  const region = (input.regionName || '').trim();
  if (country && (city || region)) return `${country} · ${city || region}`;
  if (country) return country;
  if (city || region) return city || region;
  if (input.countryCode === 'LOCAL') return '内网 / 本机';
  return null;
}

export function computeSessionMetrics(timestamps: number[]): {
  sessionMinutes: number;
  sessionCount: number;
  activeDays: number;
  peakHour: number | null;
  retentionDays: number;
  firstMs: number | null;
  lastMs: number | null;
} {
  if (timestamps.length === 0) {
    return {
      sessionMinutes: 0,
      sessionCount: 0,
      activeDays: 0,
      peakHour: null,
      retentionDays: 0,
      firstMs: null,
      lastMs: null,
    };
  }
  const sorted = [...timestamps].sort((a, b) => a - b);
  const daySet = new Set<string>();
  const hourCounts = new Array<number>(24).fill(0);

  let sessionStart = sorted[0];
  let sessionEnd = sorted[0];
  let sessionCount = 1;
  let totalMinutes = 0;

  for (let i = 0; i < sorted.length; i += 1) {
    const t = sorted[i];
    daySet.add(toUtc8DateKey(t));
    hourCounts[toUtc8Hour(t)] += 1;
    if (i === 0) continue;
    if (t - sessionEnd > SESSION_GAP_MS) {
      totalMinutes += Math.min(
        MAX_SESSION_MINUTES,
        Math.max(SINGLE_EVENT_MINUTES, (sessionEnd - sessionStart) / 60_000 + SINGLE_EVENT_MINUTES),
      );
      sessionStart = t;
      sessionEnd = t;
      sessionCount += 1;
    } else {
      sessionEnd = t;
    }
  }
  totalMinutes += Math.min(
    MAX_SESSION_MINUTES,
    Math.max(SINGLE_EVENT_MINUTES, (sessionEnd - sessionStart) / 60_000 + SINGLE_EVENT_MINUTES),
  );

  let peakHour: number | null = null;
  let peakVal = 0;
  for (let h = 0; h < 24; h += 1) {
    if (hourCounts[h] > peakVal) {
      peakVal = hourCounts[h];
      peakHour = h;
    }
  }

  const firstMs = sorted[0];
  const lastMs = sorted[sorted.length - 1];
  const retentionDays = Math.max(0, Math.round((lastMs - firstMs) / 86_400_000));
  return { sessionMinutes: totalMinutes, sessionCount, activeDays: daySet.size, peakHour, retentionDays, firstMs, lastMs };
}

export function resolveFunnelStage(steps: StudentTelemetry['funnelSteps']): StudentFunnelStage {
  if (steps.paid) return 'paid';
  if (steps.mockInterviewed) return 'mock_interviewed';
  if (steps.atsOptimized) return 'ats_optimized';
  if (steps.favorited) return 'favorited';
  if (steps.segmented) return 'segmented';
  if (steps.resumeUploaded) return 'resume_uploaded';
  return 'registered';
}

export function resolvePresenceStatus(
  lastSeenMs: number | null,
  lastActivityMs: number | null,
  nowMs = Date.now(),
): { isOnlineNow: boolean; presenceStatus: StudentPresenceStatus } {
  const effectiveMs =
    lastSeenMs !== null && lastActivityMs !== null
      ? Math.max(lastSeenMs, lastActivityMs)
      : lastSeenMs ?? lastActivityMs;
  if (effectiveMs === null) {
    return { isOnlineNow: false, presenceStatus: 'never_seen' };
  }
  const delta = Math.max(0, nowMs - effectiveMs);
  if (delta <= ONLINE_WINDOW_MS) {
    return { isOnlineNow: true, presenceStatus: 'online' };
  }
  if (delta <= RECENT_TODAY_MS) {
    return { isOnlineNow: false, presenceStatus: 'recent_today' };
  }
  if (delta <= ACTIVE_7D_MS) {
    return { isOnlineNow: false, presenceStatus: 'active_7d' };
  }
  return { isOnlineNow: false, presenceStatus: 'inactive' };
}

/**
 * Fuses real foreground active seconds (`student_activity_daily` / `student_presence`)
 * with visit timestamps, business-event sessions, and voice interview minutes without
 * double-counting overlapping days or splitting continuous heartbeat sessions.
 */
export function combineDurationSignals(input: {
  businessTimestamps: number[];
  visitTimestamps: number[];
  dailyTracked: StudentDailyTrackedRow[];
  presence?: StudentPresenceSummaryRow | null;
  voiceSeconds: number;
  nowMs?: number;
  includeDailySeries?: boolean;
}): {
  estimatedMinutes: number;
  trackedMinutes: number;
  businessEstimatedMinutes: number;
  durationSource: StudentDurationSource;
  activeDays: number;
  sessionCount: number;
  voiceMinutes: number;
  peakHour: number | null;
  retentionDays: number;
  firstMs: number | null;
  lastMs: number | null;
  dailyActivity?: StudentDailyActivityPoint[];
} {
  const { businessTimestamps, visitTimestamps, dailyTracked, presence, voiceSeconds } = input;
  const businessSm = computeSessionMetrics(businessTimestamps);
  const eventTs: number[] = [...businessTimestamps, ...visitTimestamps];
  const eventSm = computeSessionMetrics(eventTs);

  let firstMs = eventSm.firstMs;
  let lastMs = eventSm.lastMs;
  const considerBound = (iso: string | null | undefined) => {
    const m = parseMs(iso);
    if (m === null) return;
    if (firstMs === null || m < firstMs) firstMs = m;
    if (lastMs === null || m > lastMs) lastMs = m;
  };
  considerBound(presence?.first_seen_at);
  considerBound(presence?.last_seen_at);
  considerBound(presence?.last_login_at);
  for (const d of dailyTracked) {
    considerBound(d.first_seen_at);
    considerBound(d.last_seen_at);
  }

  const tsByDay = new Map<string, number[]>();
  const bizTsByDay = new Map<string, number[]>();
  for (const t of eventTs) {
    const key = toUtc8DateKey(t);
    const list = tsByDay.get(key) ?? [];
    list.push(t);
    tsByDay.set(key, list);
  }
  for (const t of businessTimestamps) {
    const key = toUtc8DateKey(t);
    const list = bizTsByDay.get(key) ?? [];
    list.push(t);
    bizTsByDay.set(key, list);
  }

  const daySessionMin = new Map<string, number>();
  const dayEventSessions = new Map<string, number>();
  for (const [day, list] of tsByDay.entries()) {
    const sm = computeSessionMetrics(list);
    daySessionMin.set(day, sm.sessionMinutes);
    dayEventSessions.set(day, sm.sessionCount);
  }

  const dayTrackedMap = new Map<string, StudentDailyTrackedRow>();
  let sumDailyTrackedMin = 0;
  for (const row of dailyTracked) {
    if (!row.stat_date) continue;
    dayTrackedMap.set(row.stat_date, row);
    sumDailyTrackedMin += Math.max(0, Number(row.active_seconds || 0)) / 60;
  }

  const allDates = new Set<string>([...daySessionMin.keys(), ...dayTrackedMap.keys()]);
  let fusedDayMinutes = 0;
  let fusedDaySessions = 0;
  for (const day of allDates) {
    const trackedRow = dayTrackedMap.get(day);
    const tracked = Math.max(0, Number(trackedRow?.active_seconds || 0)) / 60;
    const session = daySessionMin.get(day) ?? 0;
    fusedDayMinutes += Math.max(tracked, session);

    if (trackedRow && Number(trackedRow.sessions || 0) > 0) {
      const bizDayCount = bizTsByDay.has(day) ? computeSessionMetrics(bizTsByDay.get(day)!).sessionCount : 0;
      fusedDaySessions += Math.max(Number(trackedRow.sessions || 0), bizDayCount);
    } else {
      fusedDaySessions += dayEventSessions.get(day) ?? 0;
    }
  }

  const presenceTrackedMin = Math.max(0, Number(presence?.total_active_seconds || 0)) / 60;
  const rawTrackedMin = Math.max(presenceTrackedMin, sumDailyTrackedMin);
  const trackedMinutes = Math.round(rawTrackedMin * 10) / 10;
  const voiceMinutes = Math.round((Math.max(0, voiceSeconds) / 60) * 10) / 10;
  const businessEstimatedMinutes = Math.round(Math.max(businessSm.sessionMinutes, voiceMinutes));
  const estimatedMinutes = Math.round(
    Math.max(fusedDayMinutes, presenceTrackedMin, eventSm.sessionMinutes, voiceMinutes),
  );

  const activeDays = Math.max(allDates.size, Number(presence?.active_days_count || 0), eventSm.activeDays);
  const sessionCount = Math.max(fusedDaySessions, Number(presence?.total_sessions || 0), eventSm.sessionCount);
  const peakHour = eventSm.peakHour !== null ? eventSm.peakHour : lastMs !== null ? toUtc8Hour(lastMs) : null;
  const retentionDays =
    firstMs !== null && lastMs !== null ? Math.max(0, Math.round((lastMs - firstMs) / 86_400_000)) : 0;

  let durationSource: StudentDurationSource = 'none';
  if (rawTrackedMin >= 0.5 && presence?.last_login_method !== 'backfill_visit') {
    durationSource = 'heartbeat';
  } else if (visitTimestamps.length > 0 || rawTrackedMin >= 0.5) {
    durationSource = 'visits';
  } else if (businessEstimatedMinutes > 0) {
    durationSource = 'business';
  }

  let dailyActivity: StudentDailyActivityPoint[] | undefined;
  if (input.includeDailySeries) {
    const nowMs = input.nowMs ?? Date.now();
    const visitCountsByDay = new Map<string, number>();
    for (const vt of visitTimestamps) {
      const k = toUtc8DateKey(vt);
      visitCountsByDay.set(k, (visitCountsByDay.get(k) || 0) + 1);
    }
    dailyActivity = [];
    for (let offset = 13; offset >= 0; offset -= 1) {
      const key = toUtc8DateKey(nowMs - offset * 86_400_000);
      const tracked = dayTrackedMap.get(key);
      const trackedMin = Math.max(0, Number(tracked?.active_seconds || 0)) / 60;
      const fallbackMin = daySessionMin.get(key) ?? 0;
      dailyActivity.push({
        date: key,
        activeMinutes: Math.round(Math.max(trackedMin, fallbackMin)),
        pageviews: Math.max(Number(tracked?.pageviews || 0), visitCountsByDay.get(key) || 0),
        sessions: Math.max(Number(tracked?.sessions || 0), fallbackMin > 0 ? 1 : 0),
        logins: Number(tracked?.logins || 0),
      });
    }
  }

  return {
    estimatedMinutes,
    trackedMinutes,
    businessEstimatedMinutes,
    durationSource,
    activeDays,
    sessionCount,
    voiceMinutes,
    peakHour,
    retentionDays,
    firstMs,
    lastMs,
    dailyActivity,
  };
}
