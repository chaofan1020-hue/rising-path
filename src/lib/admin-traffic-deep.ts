import { getSupabaseClient } from '@/storage/database/supabase-client';
import { studentPublicCode } from '@/lib/admin-student-identity';
import { safeSelect } from '@/lib/admin-student-telemetry';
import {
  aggregateBehaviorRows,
  aggregateHourlyAndHeatmaps,
  aggregatePathsAndGeo,
  aggregateSessionBreakdowns,
  type BehaviorRawRow,
  type HourlyRawRow,
  type LocalHourlyRawRow,
  type SessionRawRow,
  type VisitPathRawRow,
} from '@/lib/admin-traffic-aggregate';
import {
  addDaysToDateKey,
  computeRetentionCohorts,
  daysBetweenInclusive,
  findQuietestWindow,
  pctDelta,
  rangeToDays,
  shanghaiDateOffset,
  summarizeTimeSlots,
} from '@/lib/admin-traffic-helpers';
import type {
  AdminTrafficDeepData,
  TrafficDailyPoint,
  TrafficRangeKey,
  TrafficRecentSessionRow,
} from '@/lib/admin-traffic-types';

const deepCache = new Map<TrafficRangeKey, { data: AdminTrafficDeepData; expiresAt: number }>();

interface DailyRollupRow {
  stat_date: string;
  pv: number;
  uv: number;
  unique_ips: number;
  authed_uv: number;
  sessions: number;
  authed_sessions: number;
  new_visitors: number;
  returning_visitors: number;
  bounced_sessions: number;
  total_active_seconds: number;
}

interface VisitorRow {
  visitor_key: string;
  first_visit_date: string;
  last_visit_date: string;
}

export async function getAdminTrafficDeep(
  range: TrafficRangeKey = '30d',
  force = false,
): Promise<AdminTrafficDeepData> {
  if (!force) {
    const hit = deepCache.get(range);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
  }

  const client = getSupabaseClient();
  const today = shanghaiDateOffset(0);
  const reqDays = rangeToDays(range);

  let fromDate = reqDays > 0 ? shanghaiDateOffset(-(reqDays - 1)) : today;
  if (reqDays === 0) {
    const [minD1, minD2] = await Promise.all([
      safeSelect<{ stat_date: string }>(client.from('site_traffic_daily').select('stat_date').order('stat_date', { ascending: true }).limit(1)),
      safeSelect<{ visit_date: string }>(client.from('site_visit_events').select('visit_date').order('visit_date', { ascending: true }).limit(1)),
    ]);
    const candidates = [minD1[0]?.stat_date, minD2[0]?.visit_date].filter((x): x is string => Boolean(x));
    if (candidates.length > 0) fromDate = candidates.sort()[0];
  }

  const days = daysBetweenInclusive(fromDate, today);
  const prevTo = addDaysToDateKey(fromDate, -1);
  const prevFrom = addDaysToDateKey(prevTo, -(days - 1));

  const [
    dailyRows,
    prevDailyRows,
    hourlyRows,
    localHourlyRows,
    sessionRows,
    visitPathRows,
    behaviorRows,
    attributionRows,
    visitorRows,
  ] = await Promise.all([
    safeSelect<DailyRollupRow>(
      client.from('site_traffic_daily').select('stat_date,pv,uv,unique_ips,authed_uv,sessions,authed_sessions,new_visitors,returning_visitors,bounced_sessions,total_active_seconds').gte('stat_date', fromDate).lte('stat_date', today).order('stat_date', { ascending: true }).limit(2000),
    ),
    reqDays > 0
      ? safeSelect<DailyRollupRow>(
          client.from('site_traffic_daily').select('stat_date,pv,uv,unique_ips,authed_uv,sessions,authed_sessions,new_visitors,returning_visitors,bounced_sessions,total_active_seconds').gte('stat_date', prevFrom).lte('stat_date', prevTo).limit(2000),
        )
      : Promise.resolve([] as DailyRollupRow[]),
    safeSelect<HourlyRawRow>(
      client.from('site_traffic_hourly').select('stat_date,hour_shanghai,dow_shanghai,sessions_started,authed_sessions_started,new_visitor_sessions,returning_visitor_sessions,active_seconds,authed_active_seconds,pv').gte('stat_date', fromDate).lte('stat_date', today).limit(20000),
    ),
    safeSelect<LocalHourlyRawRow>(
      client.from('site_traffic_local_hourly').select('stat_date,local_dow,local_hour,sessions_started,authed_sessions_started,active_seconds,authed_active_seconds,pv').gte('stat_date', fromDate).lte('stat_date', today).limit(20000),
    ),
    safeSelect<SessionRawRow>(
      client.from('site_sessions').select('session_id,visitor_key,user_id,is_authenticated,is_returning,started_date,started_at,ended_at,local_hour,client_tz,entry_path,exit_path,pageviews,active_seconds,is_bounce,channel_group,referrer_host,utm_source,ip_address,ip_masked,country_code,country_name,city_name,device_type,ui_lang,ui_theme').gte('started_date', fromDate).lte('started_date', today).order('started_at', { ascending: false }).limit(12000),
    ),
    safeSelect<VisitPathRawRow>(
      client.from('site_visit_events').select('visit_date,path,visitor_key,visitor_hash,ip_hash,is_authenticated,device_type,country_code,country_name,city_name,region_name').gte('visit_date', fromDate).lte('visit_date', today).order('visited_at', { ascending: false }).limit(15000),
    ),
    safeSelect<BehaviorRawRow>(
      client.from('site_behavior_events').select('event_name,search_query,result_count,company_name,country_code,country_name,ttfb_ms,fcp_ms,lcp_ms').gte('event_date', fromDate).lte('event_date', today).order('occurred_at', { ascending: false }).limit(12000),
    ),
    safeSelect<{ user_id: string; first_channel_group: string | null }>(
      client.from('student_acquisition_attribution').select('user_id,first_channel_group').limit(10000),
    ),
    safeSelect<VisitorRow>(
      client.from('site_visitors').select('visitor_key,first_visit_date,last_visit_date').order('first_visit_date', { ascending: false }).limit(10000),
    ),
  ]);

  const dailyMap = new Map<string, TrafficDailyPoint>();
  for (let i = 0; i < days; i += 1) {
    const d = addDaysToDateKey(fromDate, i);
    dailyMap.set(d, { date: d, pv: 0, uv: 0, uniqueIps: 0, authedUv: 0, sessions: 0, activeMinutes: 0, newVisitors: 0, returningVisitors: 0 });
  }
  for (const r of dailyRows) {
    const slot = dailyMap.get(r.stat_date);
    if (!slot) continue;
    slot.pv = r.pv; slot.uv = r.uv; slot.uniqueIps = r.unique_ips; slot.authedUv = r.authed_uv;
    slot.sessions = r.sessions;
    slot.activeMinutes = Math.round((Number(r.total_active_seconds || 0) / 60) * 10) / 10;
    slot.newVisitors = r.new_visitors; slot.returningVisitors = r.returning_visitors;
  }

  const rawVisitByDate = new Map<string, { pv: number; uvs: Set<string>; ips: Set<string>; authed: Set<string> }>();
  for (const v of visitPathRows) {
    let b = rawVisitByDate.get(v.visit_date);
    if (!b) { b = { pv: 0, uvs: new Set(), ips: new Set(), authed: new Set() }; rawVisitByDate.set(v.visit_date, b); }
    b.pv += 1;
    const vk = v.visitor_key || v.visitor_hash;
    b.uvs.add(vk); b.ips.add(v.ip_hash);
    if (v.is_authenticated) b.authed.add(vk);
  }
  const rawSessByDate = new Map<string, { sessions: number; sec: number; newV: Set<string>; retV: Set<string> }>();
  const sessionDaysByVisitor = new Map<string, Set<string>>();
  for (const s of sessionRows) {
    let b = rawSessByDate.get(s.started_date);
    if (!b) { b = { sessions: 0, sec: 0, newV: new Set(), retV: new Set() }; rawSessByDate.set(s.started_date, b); }
    b.sessions += 1; b.sec += Number(s.active_seconds || 0);
    if (s.is_returning) b.retV.add(s.visitor_key); else b.newV.add(s.visitor_key);
    let vDays = sessionDaysByVisitor.get(s.visitor_key);
    if (!vDays) { vDays = new Set(); sessionDaysByVisitor.set(s.visitor_key, vDays); }
    vDays.add(s.started_date);
  }
  for (const [d, slot] of dailyMap.entries()) {
    const rv = rawVisitByDate.get(d);
    if (rv && rv.pv >= slot.pv) { slot.pv = rv.pv; slot.uv = rv.uvs.size; slot.uniqueIps = rv.ips.size; slot.authedUv = rv.authed.size; }
    const rs = rawSessByDate.get(d);
    if (rs && rs.sessions >= slot.sessions) {
      slot.sessions = rs.sessions;
      slot.activeMinutes = Math.round((rs.sec / 60) * 10) / 10;
      slot.newVisitors = rs.newV.size; slot.returningVisitors = rs.retV.size;
    }
  }
  const dailySeries = [...dailyMap.values()];

  const hourlyAgg = aggregateHourlyAndHeatmaps(hourlyRows, localHourlyRows);
  const sessAgg = aggregateSessionBreakdowns(sessionRows, attributionRows);
  const geoAgg = aggregatePathsAndGeo(visitPathRows);
  const behaviorAgg = aggregateBehaviorRows(behaviorRows);

  const recentRaw = sessionRows.slice(0, 60);
  const recentUids = [...new Set(recentRaw.map((r) => r.user_id).filter((x): x is string => Boolean(x)))];
  const profileRows = recentUids.length > 0
    ? await safeSelect<{ id: string; display_name: string | null }>(client.from('profiles').select('id,display_name').in('id', recentUids))
    : [];
  const nameByUid = new Map(profileRows.map((p) => [p.id, p.display_name?.trim() || null]));

  const recentSessions: TrafficRecentSessionRow[] = recentRaw.map((s) => ({
    sessionId: s.session_id, startedAt: s.started_at, endedAt: s.ended_at,
    activeSeconds: s.active_seconds, pageviews: s.pageviews, isBounce: s.is_bounce,
    isReturning: s.is_returning, isAuthenticated: s.is_authenticated,
    entryPath: s.entry_path, exitPath: s.exit_path, channelGroup: s.channel_group,
    sourceLabel: s.utm_source || s.referrer_host || '直接访问',
    countryName: s.country_name, cityName: s.city_name, clientTz: s.client_tz,
    localHour: s.local_hour, deviceType: s.device_type, uiLang: s.ui_lang,
    ipAddress: s.ip_address, ipMasked: s.ip_masked, userId: s.user_id,
    studentCode: s.user_id ? studentPublicCode(s.user_id) : null,
    studentName: s.user_id ? nameByUid.get(s.user_id) || null : null,
  }));

  const sumPv = dailySeries.reduce((a, x) => a + x.pv, 0);
  const sumUv = dailySeries.reduce((a, x) => a + x.uv, 0);
  const sumIps = dailySeries.reduce((a, x) => a + x.uniqueIps, 0);
  const sumAuthedUv = dailySeries.reduce((a, x) => a + x.authedUv, 0);
  const sumSessions = Math.max(sessionRows.length, dailySeries.reduce((a, x) => a + x.sessions, 0));
  const sumActiveMinutes = Math.round(dailySeries.reduce((a, x) => a + x.activeMinutes, 0) * 10) / 10;

  const prevPv = prevDailyRows.reduce((a, x) => a + x.pv, 0);
  const prevUv = prevDailyRows.reduce((a, x) => a + x.uv, 0);
  const prevSess = prevDailyRows.reduce((a, x) => a + x.sessions, 0);
  const prevMin = Math.round((prevDailyRows.reduce((a, x) => a + Number(x.total_active_seconds || 0), 0) / 60) * 10) / 10;

  const peakEntrySh = hourlyAgg.hourlyShanghai.reduce((b, c) => (c.sessionsStarted > b.sessionsStarted ? c : b), hourlyAgg.hourlyShanghai[0]);
  const peakUsageSh = hourlyAgg.hourlyShanghai.reduce((b, c) => (c.activeMinutes > b.activeMinutes ? c : b), hourlyAgg.hourlyShanghai[0]);
  const peakEntryLoc = hourlyAgg.hourlyLocal.reduce((b, c) => (c.sessionsStarted > b.sessionsStarted ? c : b), hourlyAgg.hourlyLocal[0]);

  const data: AdminTrafficDeepData = {
    range, fromDate, toDate: today, days, retentionDays: 180,
    generatedAt: new Date().toISOString(),
    summary: {
      pv: sumPv, uv: sumUv, uniqueIps: sumIps, authedUv: sumAuthedUv,
      sessions: sumSessions, authedSessions: sessAgg.totalAuthedSess,
      newVisitors: sessAgg.newVisitors, returningVisitors: sessAgg.returningVisitors,
      returningRatePct: sessAgg.newVisitors + sessAgg.returningVisitors > 0
        ? Math.round((sessAgg.returningVisitors / (sessAgg.newVisitors + sessAgg.returningVisitors)) * 1000) / 10
        : 0,
      bounceRatePct: sessionRows.length > 0 ? Math.round((sessAgg.totalBounces / sessionRows.length) * 1000) / 10 : 0,
      avgSessionSeconds: sessionRows.length > 0 ? Math.round(sessAgg.totalSessionSec / sessionRows.length) : 0,
      totalActiveMinutes: sumActiveMinutes,
      pagesPerSession: sessionRows.length > 0 ? Math.round((sessAgg.totalSessionPvs / sessionRows.length) * 100) / 100 : 0,
      prevPeriod: {
        pvDeltaPct: reqDays > 0 ? pctDelta(sumPv, prevPv) : null,
        uvDeltaPct: reqDays > 0 ? pctDelta(sumUv, prevUv) : null,
        sessionsDeltaPct: reqDays > 0 ? pctDelta(sumSessions, prevSess) : null,
        activeMinutesDeltaPct: reqDays > 0 ? pctDelta(sumActiveMinutes, prevMin) : null,
      },
    },
    insights: {
      peakEntryHourShanghai: peakEntrySh.sessionsStarted > 0 ? peakEntrySh.hour : null,
      peakUsageHourShanghai: peakUsageSh.activeMinutes > 0 ? peakUsageSh.hour : null,
      peakEntryHourLocal: peakEntryLoc.sessionsStarted > 0 ? peakEntryLoc.hour : null,
      quietestWindowShanghai: findQuietestWindow(hourlyAgg.hourlyShanghai),
      weekdayAvgSessions: hourlyAgg.weekdayAvgSessions,
      weekendAvgSessions: hourlyAgg.weekendAvgSessions,
      localTimezoneCoveragePct: sumSessions > 0 ? Math.min(100, Math.round((hourlyAgg.localSessTotal / sumSessions) * 1000) / 10) : 0,
    },
    dailySeries,
    hourlyShanghai: hourlyAgg.hourlyShanghai,
    hourlyLocal: hourlyAgg.hourlyLocal,
    heatmapShanghai: hourlyAgg.heatmapShanghai,
    heatmapLocal: hourlyAgg.heatmapLocal,
    slotsShanghai: summarizeTimeSlots(hourlyAgg.hourlyShanghai),
    slotsLocal: summarizeTimeSlots(hourlyAgg.hourlyLocal),
    retention: computeRetentionCohorts(visitorRows, sessionDaysByVisitor, today),
    channels: sessAgg.channels,
    topReferrers: sessAgg.topReferrers,
    topLandingPaths: sessAgg.topLandingPaths,
    topExitPaths: sessAgg.topExitPaths,
    topPaths: geoAgg.topPaths,
    topCountries: geoAgg.topCountries,
    topCities: geoAgg.topCities,
    topTimezones: sessAgg.topTimezones,
    devices: geoAgg.devices,
    languages: sessAgg.languages,
    themes: sessAgg.themes,
    behavior: behaviorAgg,
    recentSessions,
  };

  deepCache.set(range, { data, expiresAt: Date.now() + 45_000 });
  return data;
}
