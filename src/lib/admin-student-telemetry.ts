import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  combineDurationSignals,
  formatGeoLocation,
  maxIso,
  parseMs,
  resolveFunnelStage,
  resolvePresenceStatus,
  type StudentDailyTrackedRow,
  type StudentPresenceRow,
  type StudentRecentVisit,
  type StudentTelemetry,
} from '@/lib/admin-student-telemetry-core';

export * from '@/lib/admin-student-telemetry-core';

export interface ComputeStudentTelemetryOptions {
  includeRecentVisits?: boolean;
  includeDailySeries?: boolean;
}

export async function safeSelect<T>(promise: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  try {
    const res = await promise;
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}

interface VisitEventRow {
  user_id: string;
  visited_at: string;
  path: string;
  ip_address: string;
  ip_masked: string;
  country_code: string | null;
  country_name: string | null;
  region_name: string | null;
  city_name: string | null;
  device_type: string;
  user_agent_family: string | null;
}

interface StudentBucket {
  ts: number[];
  voiceSec: number;
  features: Map<string, number>;
  companies: Map<string, number>;
  hasResume: boolean;
  hasSegmented: boolean;
  favoritesCount: number;
  atsOptCount: number;
  atsLifts: number[];
  interviewCount: number;
  completedInterviews: number;
  interviewScores: number[];
  paidOrders: number;
  paidAmountMinor: number;
}

function emptyBucket(): StudentBucket {
  return {
    ts: [],
    voiceSec: 0,
    features: new Map(),
    companies: new Map(),
    hasResume: false,
    hasSegmented: false,
    favoritesCount: 0,
    atsOptCount: 0,
    atsLifts: [],
    interviewCount: 0,
    completedInterviews: 0,
    interviewScores: [],
    paidOrders: 0,
    paidAmountMinor: 0,
  };
}

function groupByUserId<T extends { user_id: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.user_id) continue;
    const list = map.get(row.user_id) ?? [];
    list.push(row);
    map.set(row.user_id, list);
  }
  return map;
}

function cleanIp(value: string | null | undefined): string | null {
  return value && value !== 'unknown' ? value : null;
}

export async function computeStudentTelemetryMap(
  userIds: string[],
  options: ComputeStudentTelemetryOptions = {},
): Promise<Map<string, StudentTelemetry>> {
  const result = new Map<string, StudentTelemetry>();
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;

  const client = getSupabaseClient();
  const dailyLimit = Math.min(5000, Math.max(400, uniqueIds.length * 60));
  const visitLimit = Math.min(5000, Math.max(500, uniqueIds.length * 80));

  const [
    aiRows, interviewRows, atsRows, resumeRows, favRows, appRows,
    matchRows, fbRows, orderRows, presenceRows, dailyRows, visitRows,
    hourlyRows, attrRows, sessionRows,
  ] = await Promise.all([
    safeSelect<{ user_id: string; feature: string | null; input_audio_seconds: number | null; output_audio_seconds: number | null; created_at: string }>(
      client.from('ai_usage_events').select('user_id,feature,input_audio_seconds,output_audio_seconds,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(8000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; status: string | null; overall_score: number | null; created_at: string; updated_at: string | null; completed_at: string | null }>(
      client.from('interview_sessions').select('user_id,target_company,status,overall_score,created_at,updated_at,completed_at').in('user_id', uniqueIds).order('updated_at', { ascending: false }).limit(2000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; original_score: number | null; optimized_score: number | null; created_at: string; updated_at: string | null }>(
      client.from('resume_optimizations').select('user_id,target_company,original_score,optimized_score,created_at,updated_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(2000),
    ),
    safeSelect<{ user_id: string; segmentation_confirmed: boolean | null; created_at: string; updated_at: string | null }>(
      client.from('resumes').select('user_id,segmentation_confirmed,created_at,updated_at').in('user_id', uniqueIds).order('updated_at', { ascending: false }).limit(1000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('favorites').select('user_id,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(3000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('applications').select('user_id,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(3000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('ai_matches').select('user_id,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(2000),
    ),
    safeSelect<{ user_id: string; company: string | null; created_at: string }>(
      client.from('interview_feedback').select('user_id,company,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(1000),
    ),
    safeSelect<{ user_id: string; status: string | null; amount_minor: number | null; created_at: string }>(
      client.from('billing_orders').select('user_id,status,amount_minor,created_at').in('user_id', uniqueIds).order('created_at', { ascending: false }).limit(1000),
    ),
    safeSelect<StudentPresenceRow>(
      client.from('student_presence').select('user_id,first_seen_at,last_seen_at,last_login_at,last_login_method,last_ip,last_ip_masked,last_country_code,last_country_name,last_region_name,last_city_name,last_path,last_device_type,last_user_agent_family,last_client_tz,last_ui_lang,total_active_seconds,total_pageviews,total_sessions,total_logins,active_days_count').in('user_id', uniqueIds),
    ),
    safeSelect<StudentDailyTrackedRow & { user_id: string }>(
      client.from('student_activity_daily').select('user_id,stat_date,active_seconds,pageviews,sessions,logins,first_seen_at,last_seen_at').in('user_id', uniqueIds).order('stat_date', { ascending: false }).limit(dailyLimit),
    ),
    safeSelect<VisitEventRow>(
      client.from('site_visit_events').select('user_id,visited_at,path,ip_address,ip_masked,country_code,country_name,region_name,city_name,device_type,user_agent_family').in('user_id', uniqueIds).order('visited_at', { ascending: false }).limit(visitLimit),
    ),
    options.includeDailySeries
      ? safeSelect<{ user_id: string; hour_shanghai: number; sessions_started: number; active_seconds: number; pageviews: number }>(
          client.from('student_activity_hourly').select('user_id,hour_shanghai,sessions_started,active_seconds,pageviews').in('user_id', uniqueIds).limit(uniqueIds.length * 24),
        )
      : Promise.resolve([]),
    options.includeDailySeries
      ? safeSelect<{ user_id: string; first_channel_group: string | null; first_utm_source: string | null; first_referrer_host: string | null; first_client_tz: string | null }>(
          client.from('student_acquisition_attribution').select('user_id,first_channel_group,first_utm_source,first_referrer_host,first_client_tz').in('user_id', uniqueIds),
        )
      : Promise.resolve([]),
    options.includeRecentVisits
      ? safeSelect<{ user_id: string; started_at: string; active_seconds: number; pageviews: number; entry_path: string; exit_path: string; client_tz: string | null; local_hour: number | null; channel_group: string | null; utm_source: string | null; referrer_host: string | null }>(
          client.from('site_sessions').select('user_id,started_at,active_seconds,pageviews,entry_path,exit_path,client_tz,local_hour,channel_group,utm_source,referrer_host').in('user_id', uniqueIds).order('started_at', { ascending: false }).limit(Math.min(500, uniqueIds.length * 12)),
        )
      : Promise.resolve([]),
  ]);

  const presenceByUser = new Map(presenceRows.filter((r) => r.user_id).map((r) => [r.user_id, r]));
  const dailyByUser = groupByUserId(dailyRows);
  const visitsByUser = groupByUserId(visitRows);
  const hourlyByUser = groupByUserId(hourlyRows);
  const attrByUser = new Map(attrRows.filter((r) => r.user_id).map((r) => [r.user_id, r]));
  const sessionsByUser = groupByUserId(sessionRows);
  const bucket = new Map<string, StudentBucket>();

  const getB = (uid: string) => {
    let b = bucket.get(uid);
    if (!b) {
      b = emptyBucket();
      bucket.set(uid, b);
    }
    return b;
  };
  const pushTs = (b: StudentBucket, v: unknown) => {
    const m = parseMs(v);
    if (m !== null) b.ts.push(m);
  };
  const addCompany = (b: StudentBucket, c: string | null) => {
    const clean = (c || '').trim();
    if (clean) b.companies.set(clean, (b.companies.get(clean) || 0) + 1);
  };

  for (const r of aiRows) {
    const b = getB(r.user_id);
    pushTs(b, r.created_at);
    b.voiceSec += Number(r.input_audio_seconds || 0) + Number(r.output_audio_seconds || 0);
    if (r.feature) b.features.set(r.feature, (b.features.get(r.feature) || 0) + 1);
  }
  for (const r of interviewRows) {
    const b = getB(r.user_id);
    b.interviewCount += 1;
    pushTs(b, r.created_at);
    pushTs(b, r.updated_at);
    pushTs(b, r.completed_at);
    addCompany(b, r.target_company);
    if (r.status === 'completed' || r.completed_at) b.completedInterviews += 1;
    if (typeof r.overall_score === 'number' && Number.isFinite(r.overall_score)) b.interviewScores.push(r.overall_score);
  }
  for (const r of atsRows) {
    const b = getB(r.user_id);
    b.atsOptCount += 1;
    pushTs(b, r.created_at);
    pushTs(b, r.updated_at);
    addCompany(b, r.target_company);
    if (typeof r.original_score === 'number' && typeof r.optimized_score === 'number') {
      b.atsLifts.push(r.optimized_score - r.original_score);
    }
  }
  for (const r of resumeRows) {
    const b = getB(r.user_id);
    b.hasResume = true;
    if (r.segmentation_confirmed) b.hasSegmented = true;
    pushTs(b, r.created_at);
    pushTs(b, r.updated_at);
  }
  for (const r of favRows) {
    const b = getB(r.user_id);
    b.favoritesCount += 1;
    pushTs(b, r.created_at);
  }
  for (const r of appRows) pushTs(getB(r.user_id), r.created_at);
  for (const r of matchRows) pushTs(getB(r.user_id), r.created_at);
  for (const r of fbRows) {
    const b = getB(r.user_id);
    pushTs(b, r.created_at);
    addCompany(b, r.company);
  }
  for (const r of orderRows) {
    const b = getB(r.user_id);
    pushTs(b, r.created_at);
    if (r.status === 'paid') {
      b.paidOrders += 1;
      b.paidAmountMinor += Number(r.amount_minor || 0);
    }
  }

  const nowMs = Date.now();
  for (const uid of uniqueIds) {
    const b = getB(uid);
    const presence = presenceByUser.get(uid) ?? null;
    const dailyTracked = dailyByUser.get(uid) ?? [];
    const userVisits = visitsByUser.get(uid) ?? [];
    const latestVisit = userVisits[0] ?? null;

    const visitTs: number[] = [];
    for (const v of userVisits) {
      const m = parseMs(v.visited_at);
      if (m !== null) visitTs.push(m);
    }

    const duration = combineDurationSignals({
      businessTimestamps: b.ts,
      visitTimestamps: visitTs,
      dailyTracked,
      presence,
      voiceSeconds: b.voiceSec,
      nowMs,
      includeDailySeries: options.includeDailySeries,
    });

    const lastSeenAt = maxIso(presence?.last_seen_at, latestVisit?.visited_at);
    const lastLoginAt = maxIso(presence?.last_login_at);
    const lastActivityAt = maxIso(
      duration.lastMs ? new Date(duration.lastMs).toISOString() : null,
      lastSeenAt,
      lastLoginAt,
    );
    const { isOnlineNow, presenceStatus } = resolvePresenceStatus(
      parseMs(lastSeenAt),
      parseMs(lastActivityAt),
      nowMs,
    );

    const lastLocation =
      formatGeoLocation({
        countryCode: presence?.last_country_code,
        countryName: presence?.last_country_name,
        regionName: presence?.last_region_name,
        cityName: presence?.last_city_name,
      }) ||
      (latestVisit
        ? formatGeoLocation({
            countryCode: latestVisit.country_code,
            countryName: latestVisit.country_name,
            regionName: latestVisit.region_name,
            cityName: latestVisit.city_name,
          })
        : null);

    const funnelSteps = {
      registered: true,
      resumeUploaded: b.hasResume,
      segmented: b.hasSegmented,
      favorited: b.favoritesCount > 0,
      atsOptimized: b.atsOptCount > 0,
      mockInterviewed: b.interviewCount > 0,
      paid: b.paidOrders > 0,
    };

    const recentVisits: StudentRecentVisit[] | undefined = options.includeRecentVisits
      ? userVisits.slice(0, 15).map((v) => ({
          visitedAt: v.visited_at,
          path: v.path,
          ipAddress: v.ip_address,
          ipMasked: v.ip_masked,
          location: formatGeoLocation({
            countryCode: v.country_code,
            countryName: v.country_name,
            regionName: v.region_name,
            cityName: v.city_name,
          }),
          deviceType: v.device_type,
          userAgentFamily: v.user_agent_family,
        }))
      : undefined;

    result.set(uid, {
      estimatedMinutes: duration.estimatedMinutes,
      trackedMinutes: duration.trackedMinutes,
      businessEstimatedMinutes: duration.businessEstimatedMinutes,
      durationSource: duration.durationSource,
      activeDays: duration.activeDays,
      sessionCount: duration.sessionCount,
      voiceMinutes: duration.voiceMinutes,
      peakHour: duration.peakHour,
      retentionDays: duration.retentionDays,
      favoritesCount: b.favoritesCount,
      atsOptCount: b.atsOptCount,
      atsAvgLift: b.atsLifts.length > 0 ? Math.round((b.atsLifts.reduce((s, v) => s + v, 0) / b.atsLifts.length) * 10) / 10 : null,
      completedInterviews: b.completedInterviews,
      avgInterviewScore: b.interviewScores.length > 0 ? Math.round((b.interviewScores.reduce((s, v) => s + v, 0) / b.interviewScores.length) * 10) / 10 : null,
      paidOrders: b.paidOrders,
      paidAmountMinor: b.paidAmountMinor,
      topFeatures: [...b.features.entries()].sort((a, x) => x[1] - a[1]).slice(0, 5).map(([feature, count]) => ({ feature, count })),
      topCompanies: [...b.companies.entries()].sort((a, x) => x[1] - a[1]).slice(0, 4).map(([company]) => company),
      funnelStage: resolveFunnelStage(funnelSteps),
      funnelSteps,
      firstActivityAt: duration.firstMs ? new Date(duration.firstMs).toISOString() : null,
      lastActivityAt,
      isOnlineNow,
      presenceStatus,
      lastSeenAt,
      lastLoginAt,
      lastLoginMethod: presence?.last_login_method ?? null,
      lastIp: cleanIp(presence?.last_ip) || cleanIp(latestVisit?.ip_address),
      lastIpMasked: cleanIp(presence?.last_ip_masked) || cleanIp(latestVisit?.ip_masked),
      lastLocation,
      lastPath: presence?.last_path || latestVisit?.path || null,
      lastDeviceType: presence?.last_device_type || latestVisit?.device_type || null,
      lastUserAgentFamily: presence?.last_user_agent_family || latestVisit?.user_agent_family || null,
      visitCount30d: Math.max(userVisits.length, Number(presence?.total_pageviews || 0)),
      clientTz: presence?.last_client_tz || attrByUser.get(uid)?.first_client_tz || null,
      uiLang: presence?.last_ui_lang || null,
      acquisitionChannel: attrByUser.get(uid)?.first_channel_group || null,
      acquisitionSource: attrByUser.get(uid)?.first_utm_source || attrByUser.get(uid)?.first_referrer_host || null,
      hourlyProfile: options.includeDailySeries
        ? Array.from({ length: 24 }, (_, hour) => {
            const match = (hourlyByUser.get(uid) ?? []).find((x) => x.hour_shanghai === hour);
            return {
              hour,
              sessions: match ? Number(match.sessions_started || 0) : 0,
              activeMinutes: match ? Math.round((Number(match.active_seconds || 0) / 60) * 10) / 10 : 0,
              pageviews: match ? Number(match.pageviews || 0) : 0,
            };
          })
        : undefined,
      recentSessions: options.includeRecentVisits
        ? (sessionsByUser.get(uid) ?? []).slice(0, 10).map((s) => ({
            startedAt: s.started_at,
            activeSeconds: s.active_seconds,
            pageviews: s.pageviews,
            entryPath: s.entry_path,
            exitPath: s.exit_path,
            clientTz: s.client_tz,
            localHour: s.local_hour,
            channelGroup: s.channel_group,
            sourceLabel: s.utm_source || s.referrer_host || null,
          }))
        : undefined,
      recentVisits,
      dailyActivity: duration.dailyActivity,
    });
  }

  return result;
}
