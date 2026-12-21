import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  computeSessionMetrics,
  parseMs,
  safeSelect,
  toUtc8Hour,
} from '@/lib/admin-student-telemetry';

export interface PlatformUpgradeInsights {
  generatedAt: string;
  totalRegistered: number;
  activeUserCount: number;
  avgActiveMinutes: number;
  totalPlatformMinutes: number;
  totalVoiceMinutes: number;
  avgActiveDays: number;
  atsAvgLift: number | null;
  avgInterviewScore: number | null;
  paidUserCount: number;
  paidRevenueMinor: number;
  funnel: Array<{
    key: string;
    label: string;
    users: number;
    rateFromRegistered: number;
    dropOffFromPrev: number | null;
  }>;
  featureAdoption: Array<{
    feature: string;
    uniqueUsers: number;
    calls: number;
    adoptionRate: number;
  }>;
  topTargetCompanies: Array<{ company: string; count: number }>;
  peakHours: Array<{ hour: number; events: number }>;
  methodNote: string;
}

let insightsCache: { data: PlatformUpgradeInsights; expiresAt: number } | null = null;

export async function computePlatformUpgradeInsights(force = false): Promise<PlatformUpgradeInsights> {
  if (!force && insightsCache && Date.now() < insightsCache.expiresAt) {
    return insightsCache.data;
  }

  const client = getSupabaseClient();
  const [profileCountRes, resumeRows, favRows, atsRows, interviewRows, orderRows, aiRows] = await Promise.all([
    client.from('profiles').select('id', { count: 'exact', head: true }),
    safeSelect<{ user_id: string; segmentation_confirmed: boolean | null; created_at: string }>(
      client.from('resumes').select('user_id,segmentation_confirmed,created_at').limit(10000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('favorites').select('user_id,created_at').limit(10000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; original_score: number | null; optimized_score: number | null; created_at: string }>(
      client.from('resume_optimizations').select('user_id,target_company,original_score,optimized_score,created_at').limit(10000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; overall_score: number | null; created_at: string; updated_at: string | null }>(
      client.from('interview_sessions').select('user_id,target_company,overall_score,created_at,updated_at').limit(10000),
    ),
    safeSelect<{ user_id: string; amount_minor: number | null }>(
      client.from('billing_orders').select('user_id,amount_minor').eq('status', 'paid').limit(5000),
    ),
    safeSelect<{ user_id: string | null; feature: string | null; input_audio_seconds: number | null; output_audio_seconds: number | null; created_at: string }>(
      client.from('ai_usage_events').select('user_id,feature,input_audio_seconds,output_audio_seconds,created_at').order('created_at', { ascending: false }).limit(15000),
    ),
  ]);

  const resumeUsers = new Set<string>();
  const segmentedUsers = new Set<string>();
  const favUsers = new Set<string>();
  const atsUsers = new Set<string>();
  const interviewUsers = new Set<string>();
  const paidUsers = new Set<string>();
  const userTimestamps = new Map<string, number[]>();
  const hourEvents = new Array<number>(24).fill(0);
  const companies = new Map<string, number>();
  const atsLifts: number[] = [];
  const interviewScores: number[] = [];
  let paidRevenueMinor = 0;
  let totalVoiceSec = 0;

  const pushUserTs = (uid: string | null | undefined, iso: string | null | undefined) => {
    if (!uid) return;
    const ms = parseMs(iso);
    if (ms === null) return;
    hourEvents[toUtc8Hour(ms)] += 1;
    let list = userTimestamps.get(uid);
    if (!list) { list = []; userTimestamps.set(uid, list); }
    list.push(ms);
  };

  for (const r of resumeRows) {
    resumeUsers.add(r.user_id);
    if (r.segmentation_confirmed) segmentedUsers.add(r.user_id);
    pushUserTs(r.user_id, r.created_at);
  }
  for (const r of favRows) {
    favUsers.add(r.user_id);
    pushUserTs(r.user_id, r.created_at);
  }
  for (const r of atsRows) {
    atsUsers.add(r.user_id);
    pushUserTs(r.user_id, r.created_at);
    const c = (r.target_company || '').trim();
    if (c) companies.set(c, (companies.get(c) || 0) + 1);
    if (typeof r.original_score === 'number' && typeof r.optimized_score === 'number') {
      atsLifts.push(r.optimized_score - r.original_score);
    }
  }
  for (const r of interviewRows) {
    interviewUsers.add(r.user_id);
    pushUserTs(r.user_id, r.created_at);
    pushUserTs(r.user_id, r.updated_at);
    const c = (r.target_company || '').trim();
    if (c) companies.set(c, (companies.get(c) || 0) + 1);
    if (typeof r.overall_score === 'number' && Number.isFinite(r.overall_score)) interviewScores.push(r.overall_score);
  }
  for (const r of orderRows) {
    paidUsers.add(r.user_id);
    paidRevenueMinor += Number(r.amount_minor || 0);
  }

  const featureStats = new Map<string, { users: Set<string>; calls: number }>();
  for (const r of aiRows) {
    totalVoiceSec += Number(r.input_audio_seconds || 0) + Number(r.output_audio_seconds || 0);
    pushUserTs(r.user_id, r.created_at);
    if (r.feature) {
      let f = featureStats.get(r.feature);
      if (!f) { f = { users: new Set(), calls: 0 }; featureStats.set(r.feature, f); }
      f.calls += 1;
      if (r.user_id) f.users.add(r.user_id);
    }
  }

  let totalPlatformMinutes = 0;
  let totalActiveDays = 0;
  for (const ts of userTimestamps.values()) {
    const sm = computeSessionMetrics(ts);
    totalPlatformMinutes += sm.sessionMinutes;
    totalActiveDays += sm.activeDays;
  }

  const totalRegistered = Math.max(Number(profileCountRes.count || 0), userTimestamps.size);
  const activeUserCount = userTimestamps.size;
  const denom = Math.max(1, totalRegistered);

  const rawFunnel = [
    { key: 'registered', label: '注册建档', users: totalRegistered },
    { key: 'resume_uploaded', label: '上传简历', users: resumeUsers.size },
    { key: 'segmented', label: '确认分层画像', users: segmentedUsers.size },
    { key: 'favorited', label: '收藏目标岗位', users: favUsers.size },
    { key: 'ats_optimized', label: '使用 ATS 优化', users: atsUsers.size },
    { key: 'mock_interviewed', label: '参与 AI 模拟面试', users: interviewUsers.size },
    { key: 'paid', label: '完成付费转化', users: paidUsers.size },
  ];

  const funnel = rawFunnel.map((step, idx) => {
    const prevUsers = idx > 0 ? rawFunnel[idx - 1].users : 0;
    const dropOffFromPrev = idx > 0 && prevUsers > 0
      ? Math.max(0, Math.round(((prevUsers - step.users) / prevUsers) * 1000) / 10)
      : null;
    return {
      ...step,
      rateFromRegistered: Math.round((step.users / denom) * 1000) / 10,
      dropOffFromPrev,
    };
  });

  const featureAdoption = [...featureStats.entries()]
    .map(([feature, st]) => ({
      feature,
      uniqueUsers: st.users.size,
      calls: st.calls,
      adoptionRate: Math.round((st.users.size / denom) * 1000) / 10,
    }))
    .sort((a, b) => b.uniqueUsers - a.uniqueUsers || b.calls - a.calls)
    .slice(0, 8);

  const topTargetCompanies = [...companies.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([company, count]) => ({ company, count }));

  const data: PlatformUpgradeInsights = {
    generatedAt: new Date().toISOString(),
    totalRegistered,
    activeUserCount,
    avgActiveMinutes: activeUserCount > 0 ? Math.round((totalPlatformMinutes / activeUserCount) * 10) / 10 : 0,
    totalPlatformMinutes: Math.round(totalPlatformMinutes),
    totalVoiceMinutes: Math.round((totalVoiceSec / 60) * 10) / 10,
    avgActiveDays: activeUserCount > 0 ? Math.round((totalActiveDays / activeUserCount) * 10) / 10 : 0,
    atsAvgLift: atsLifts.length > 0 ? Math.round((atsLifts.reduce((s, v) => s + v, 0) / atsLifts.length) * 10) / 10 : null,
    avgInterviewScore: interviewScores.length > 0 ? Math.round((interviewScores.reduce((s, v) => s + v, 0) / interviewScores.length) * 10) / 10 : null,
    paidUserCount: paidUsers.size,
    paidRevenueMinor,
    funnel,
    featureAdoption,
    topTargetCompanies,
    peakHours: hourEvents.map((events, hour) => ({ hour, events })),
    methodNote: '预估活跃时长基于真实业务事件（AI调用、模拟面试、ATS优化、简历、收藏与投递）按 20 分钟会话切分，并结合真实语音通话时长聚合，非前端埋点心跳。',
  };

  insightsCache = { data, expiresAt: Date.now() + 60_000 };
  return data;
}
