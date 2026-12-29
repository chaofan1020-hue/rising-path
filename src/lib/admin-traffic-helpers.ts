import {
  TRAFFIC_RANGES,
  type AdminTrafficDeepData,
  type TrafficHeatmapCell,
  type TrafficHourlyPoint,
  type TrafficRangeKey,
  type TrafficRetentionCohort,
  type TrafficRumCountryRow,
  type TrafficTimeSlotSummary,
} from '@/lib/admin-traffic-types';

export const CHANNEL_LABELS: Record<string, string> = {
  direct: '直接访问',
  organic_search: '搜索引擎',
  social: '社交媒体 / 社区',
  referral: '外部推荐',
  paid_campaign: '广告投放',
  email_community: '邮件 / 社群',
};

export function isTrafficRangeKey(raw: string | null | undefined): raw is TrafficRangeKey {
  return Boolean(raw && (TRAFFIC_RANGES as readonly string[]).includes(raw));
}

export function rangeToDays(range: TrafficRangeKey): number {
  switch (range) {
    case '1d': return 1;
    case '7d': return 7;
    case '14d': return 14;
    case '30d': return 30;
    case '90d': return 90;
    case '180d': return 180;
    case '365d': return 365;
    case 'all': return 0;
  }
}

export function shanghaiDateOffset(offsetDays = 0, nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const ms = Date.parse(`${dateKey}T00:00:00Z`);
  if (!Number.isFinite(ms)) return dateKey;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetweenInclusive(fromDate: string, toDate: string): number {
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 1;
  return Math.round((b - a) / 86_400_000) + 1;
}

export function pctDelta(current: number, previous: number): number | null {
  if (previous <= 0) return current > 0 ? 100 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function percentileInt(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return Math.round(sorted[idx]);
}

export function emptyHourly24(): TrafficHourlyPoint[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    sessionsStarted: 0,
    authedSessions: 0,
    newSessions: 0,
    returningSessions: 0,
    activeMinutes: 0,
    authedActiveMinutes: 0,
    pv: 0,
  }));
}

export function emptyHeatmap7x24(): TrafficHeatmapCell[] {
  const cells: TrafficHeatmapCell[] = [];
  for (let dow = 1; dow <= 7; dow += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      cells.push({ dow, hour, sessions: 0, activeMinutes: 0, pv: 0 });
    }
  }
  return cells;
}

const TIME_SLOTS_DEF: Array<{
  id: TrafficTimeSlotSummary['id'];
  label: string;
  hoursLabel: string;
  match: (h: number) => boolean;
}> = [
  { id: 'dawn', label: '凌晨', hoursLabel: '00:00–06:00', match: (h) => h >= 0 && h < 6 },
  { id: 'morning', label: '上午', hoursLabel: '06:00–12:00', match: (h) => h >= 6 && h < 12 },
  { id: 'afternoon', label: '下午', hoursLabel: '12:00–18:00', match: (h) => h >= 12 && h < 18 },
  { id: 'evening', label: '晚间黄金档', hoursLabel: '18:00–22:00', match: (h) => h >= 18 && h < 22 },
  { id: 'late_night', label: '深夜', hoursLabel: '22:00–24:00', match: (h) => h >= 22 && h <= 23 },
];

export function summarizeTimeSlots(hourly: TrafficHourlyPoint[]): TrafficTimeSlotSummary[] {
  const totalSessions = hourly.reduce((s, x) => s + x.sessionsStarted, 0);
  const totalMinutes = hourly.reduce((s, x) => s + x.activeMinutes, 0);
  return TIME_SLOTS_DEF.map((def) => {
    const matched = hourly.filter((x) => def.match(x.hour));
    const sessions = matched.reduce((s, x) => s + x.sessionsStarted, 0);
    const activeMinutes = Math.round(matched.reduce((s, x) => s + x.activeMinutes, 0) * 10) / 10;
    return {
      id: def.id,
      label: def.label,
      hoursLabel: def.hoursLabel,
      sessions,
      sessionPct: totalSessions > 0 ? Math.round((sessions / totalSessions) * 1000) / 10 : 0,
      activeMinutes,
      activePct: totalMinutes > 0 ? Math.round((activeMinutes / totalMinutes) * 1000) / 10 : 0,
    };
  });
}

export function findQuietestWindow(hourly: TrafficHourlyPoint[]): string | null {
  const total = hourly.reduce((s, x) => s + x.sessionsStarted + x.activeMinutes, 0);
  if (total <= 0) return null;
  let bestStart = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let start = 0; start < 24; start += 1) {
    const h1 = hourly[start];
    const h2 = hourly[(start + 1) % 24];
    const score = h1.sessionsStarted * 3 + h1.activeMinutes + h2.sessionsStarted * 3 + h2.activeMinutes;
    if (score < bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }
  const end = (bestStart + 2) % 24;
  return `${String(bestStart).padStart(2, '0')}:00–${String(end).padStart(2, '0')}:00`;
}

export function computeRetentionCohorts(
  visitors: Array<{ visitor_key: string; first_visit_date: string; last_visit_date: string }>,
  sessionDaysByVisitor: Map<string, Set<string>>,
  today: string,
): TrafficRetentionCohort[] {
  const defs: Array<{ key: 'd1' | 'd7' | 'd30'; label: string; minAge: number; maxDay: number }> = [
    { key: 'd1', label: '次日留存 (D1)', minAge: 1, maxDay: 1 },
    { key: 'd7', label: '7 日留存 (D7)', minAge: 7, maxDay: 7 },
    { key: 'd30', label: '30 日留存 (D30)', minAge: 30, maxDay: 30 },
  ];
  return defs.map((def) => {
    const cutoff = addDaysToDateKey(today, -def.minAge);
    let eligible = 0;
    let retained = 0;
    for (const v of visitors) {
      if (!v.first_visit_date || v.first_visit_date > cutoff) continue;
      eligible += 1;
      const targetStart = addDaysToDateKey(v.first_visit_date, 1);
      const targetEnd = addDaysToDateKey(v.first_visit_date, def.maxDay);
      const days = sessionDaysByVisitor.get(v.visitor_key);
      let hit = false;
      if (days) {
        for (const d of days) {
          if (d >= targetStart && d <= targetEnd) { hit = true; break; }
        }
      } else if (v.last_visit_date >= targetStart) {
        hit = true;
      }
      if (hit) retained += 1;
    }
    return {
      key: def.key,
      label: def.label,
      eligibleVisitors: eligible,
      retainedVisitors: retained,
      ratePct: eligible > 0 ? Math.round((retained / eligible) * 1000) / 10 : null,
    };
  });
}

export function aggregateRumRows(
  rows: Array<{
    country_code: string | null;
    country_name: string | null;
    ttfb_ms: number | null;
    fcp_ms: number | null;
    lcp_ms: number | null;
  }>,
): TrafficRumCountryRow[] {
  const map = new Map<
    string,
    { code: string; name: string; ttfb: number[]; fcp: number[]; lcp: number[]; count: number }
  >();
  for (const r of rows) {
    const code = (r.country_code || 'XX').toUpperCase();
    const name = r.country_name || (code === 'LOCAL' ? '内网 / 本机' : code === 'XX' ? '未知地区' : code);
    let bucket = map.get(code);
    if (!bucket) {
      bucket = { code, name, ttfb: [], fcp: [], lcp: [], count: 0 };
      map.set(code, bucket);
    }
    bucket.count += 1;
    if (typeof r.ttfb_ms === 'number' && r.ttfb_ms >= 0) bucket.ttfb.push(r.ttfb_ms);
    if (typeof r.fcp_ms === 'number' && r.fcp_ms >= 0) bucket.fcp.push(r.fcp_ms);
    if (typeof r.lcp_ms === 'number' && r.lcp_ms >= 0) bucket.lcp.push(r.lcp_ms);
  }
  return [...map.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 12)
    .map((b) => ({
      countryCode: b.code,
      countryName: b.name,
      samples: b.count,
      p50TtfbMs: percentileInt(b.ttfb, 0.5),
      p75TtfbMs: percentileInt(b.ttfb, 0.75),
      p50FcpMs: percentileInt(b.fcp, 0.5),
      p50LcpMs: percentileInt(b.lcp, 0.5),
      p75LcpMs: percentileInt(b.lcp, 0.75),
    }));
}

export function csvEscapeCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildTrafficCsv(
  data: AdminTrafficDeepData,
  kind: 'daily' | 'hourly' | 'sessions' | 'searches',
): string {
  const lines: string[] = [];
  if (kind === 'daily') {
    lines.push('日期,独立访客UV,独立IP,页面浏览PV,已登录UV,访问会话数,活跃总分钟数,新访客,回访老客');
    for (const r of data.dailySeries) {
      lines.push([r.date, r.uv, r.uniqueIps, r.pv, r.authedUv, r.sessions, r.activeMinutes, r.newVisitors, r.returningVisitors].map(csvEscapeCell).join(','));
    }
  } else if (kind === 'hourly') {
    lines.push('北京时间小时,进站会话数,已登录进站数,新客进站,老客回访进站,活跃总分钟数,已登录活跃分钟数,浏览量PV');
    for (const r of data.hourlyShanghai) {
      lines.push([`${String(r.hour).padStart(2, '0')}:00`, r.sessionsStarted, r.authedSessions, r.newSessions, r.returningSessions, r.activeMinutes, r.authedActiveMinutes, r.pv].map(csvEscapeCell).join(','));
    }
  } else if (kind === 'searches') {
    lines.push('搜索关键词,搜索次数,零结果次数');
    for (const r of data.behavior.topSearches) {
      lines.push([r.query, r.count, r.zeroCount].map(csvEscapeCell).join(','));
    }
  } else {
    lines.push('进站时间,停留秒数,浏览页数,是否跳出,新老客,渠道,来源,入口页,离站页,国家,城市,学生时区,设备,学员');
    for (const r of data.recentSessions) {
      lines.push([
        r.startedAt, r.activeSeconds, r.pageviews, r.isBounce ? '是' : '否',
        r.isReturning ? '老客' : '新客', CHANNEL_LABELS[r.channelGroup] || r.channelGroup,
        r.sourceLabel, r.entryPath, r.exitPath, r.countryName || '', r.cityName || '',
        r.clientTz || '', r.deviceType, r.studentName || r.studentCode || (r.isAuthenticated ? '已登录' : '访客'),
      ].map(csvEscapeCell).join(','));
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
