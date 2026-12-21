import { getSupabaseClient } from '@/storage/database/supabase-client';

export type StudentFunnelStage =
  | 'paid'
  | 'mock_interviewed'
  | 'ats_optimized'
  | 'favorited'
  | 'segmented'
  | 'resume_uploaded'
  | 'registered';

export interface StudentTelemetry {
  estimatedMinutes: number;
  activeDays: number;
  sessionCount: number;
  voiceMinutes: number;
  peakHour: number | null;
  retentionDays: number;
  favoritesCount: number;
  atsOptCount: number;
  atsAvgLift: number | null;
  completedInterviews: number;
  avgInterviewScore: number | null;
  paidOrders: number;
  paidAmountMinor: number;
  topFeatures: Array<{ feature: string; count: number }>;
  topCompanies: string[];
  funnelStage: StudentFunnelStage;
  funnelSteps: {
    registered: boolean;
    resumeUploaded: boolean;
    segmented: boolean;
    favorited: boolean;
    atsOptimized: boolean;
    mockInterviewed: boolean;
    paid: boolean;
  };
  firstActivityAt: string | null;
  lastActivityAt: string | null;
}

const SESSION_GAP_MS = 20 * 60 * 1000;
const SINGLE_EVENT_MINUTES = 2;
const MAX_SESSION_MINUTES = 180;
const UTC8_OFFSET_MS = 8 * 3600 * 1000;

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
    return { sessionMinutes: 0, sessionCount: 0, activeDays: 0, peakHour: null, retentionDays: 0, firstMs: null, lastMs: null };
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
      totalMinutes += Math.min(MAX_SESSION_MINUTES, Math.max(SINGLE_EVENT_MINUTES, (sessionEnd - sessionStart) / 60_000 + SINGLE_EVENT_MINUTES));
      sessionStart = t;
      sessionEnd = t;
      sessionCount += 1;
    } else {
      sessionEnd = t;
    }
  }
  totalMinutes += Math.min(MAX_SESSION_MINUTES, Math.max(SINGLE_EVENT_MINUTES, (sessionEnd - sessionStart) / 60_000 + SINGLE_EVENT_MINUTES));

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

function resolveFunnelStage(steps: StudentTelemetry['funnelSteps']): StudentFunnelStage {
  if (steps.paid) return 'paid';
  if (steps.mockInterviewed) return 'mock_interviewed';
  if (steps.atsOptimized) return 'ats_optimized';
  if (steps.favorited) return 'favorited';
  if (steps.segmented) return 'segmented';
  if (steps.resumeUploaded) return 'resume_uploaded';
  return 'registered';
}

export async function safeSelect<T>(promise: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  try {
    const res = await promise;
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}

export async function computeStudentTelemetryMap(userIds: string[]): Promise<Map<string, StudentTelemetry>> {
  const result = new Map<string, StudentTelemetry>();
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return result;

  const client = getSupabaseClient();
  const [aiRows, interviewRows, atsRows, resumeRows, favRows, appRows, fbRows, orderRows] = await Promise.all([
    safeSelect<{ user_id: string; feature: string | null; input_audio_seconds: number | null; output_audio_seconds: number | null; created_at: string }>(
      client.from('ai_usage_events').select('user_id,feature,input_audio_seconds,output_audio_seconds,created_at').in('user_id', uniqueIds).limit(8000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; status: string | null; overall_score: number | null; created_at: string; updated_at: string | null; completed_at: string | null }>(
      client.from('interview_sessions').select('user_id,target_company,status,overall_score,created_at,updated_at,completed_at').in('user_id', uniqueIds).limit(2000),
    ),
    safeSelect<{ user_id: string; target_company: string | null; original_score: number | null; optimized_score: number | null; created_at: string; updated_at: string | null }>(
      client.from('resume_optimizations').select('user_id,target_company,original_score,optimized_score,created_at,updated_at').in('user_id', uniqueIds).limit(2000),
    ),
    safeSelect<{ user_id: string; segmentation_confirmed: boolean | null; created_at: string; updated_at: string | null }>(
      client.from('resumes').select('user_id,segmentation_confirmed,created_at,updated_at').in('user_id', uniqueIds).limit(1000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('favorites').select('user_id,created_at').in('user_id', uniqueIds).limit(3000),
    ),
    safeSelect<{ user_id: string; created_at: string }>(
      client.from('applications').select('user_id,created_at').in('user_id', uniqueIds).limit(3000),
    ),
    safeSelect<{ user_id: string; company: string | null; created_at: string }>(
      client.from('interview_feedback').select('user_id,company,created_at').in('user_id', uniqueIds).limit(1000),
    ),
    safeSelect<{ user_id: string; status: string | null; amount_minor: number | null; created_at: string }>(
      client.from('billing_orders').select('user_id,status,amount_minor,created_at').in('user_id', uniqueIds).limit(1000),
    ),
  ]);

  const bucket = new Map<string, {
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
  }>();

  const getB = (uid: string) => {
    let b = bucket.get(uid);
    if (!b) {
      b = {
        ts: [], voiceSec: 0, features: new Map(), companies: new Map(),
        hasResume: false, hasSegmented: false, favoritesCount: 0, atsOptCount: 0,
        atsLifts: [], interviewCount: 0, completedInterviews: 0, interviewScores: [],
        paidOrders: 0, paidAmountMinor: 0,
      };
      bucket.set(uid, b);
    }
    return b;
  };
  const pushTs = (b: { ts: number[] }, v: unknown) => { const m = parseMs(v); if (m !== null) b.ts.push(m); };
  const addCompany = (b: { companies: Map<string, number> }, c: string | null) => {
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

  for (const uid of uniqueIds) {
    const b = getB(uid);
    const sm = computeSessionMetrics(b.ts);
    const voiceMinutes = Math.round((b.voiceSec / 60) * 10) / 10;
    const estimatedMinutes = Math.round(Math.max(sm.sessionMinutes, voiceMinutes));
    const funnelSteps = {
      registered: true,
      resumeUploaded: b.hasResume,
      segmented: b.hasSegmented,
      favorited: b.favoritesCount > 0,
      atsOptimized: b.atsOptCount > 0,
      mockInterviewed: b.interviewCount > 0,
      paid: b.paidOrders > 0,
    };
    const topFeatures = [...b.features.entries()]
      .sort((a, x) => x[1] - a[1])
      .slice(0, 5)
      .map(([feature, count]) => ({ feature, count }));
    const topCompanies = [...b.companies.entries()]
      .sort((a, x) => x[1] - a[1])
      .slice(0, 4)
      .map(([company]) => company);

    result.set(uid, {
      estimatedMinutes,
      activeDays: sm.activeDays,
      sessionCount: sm.sessionCount,
      voiceMinutes,
      peakHour: sm.peakHour,
      retentionDays: sm.retentionDays,
      favoritesCount: b.favoritesCount,
      atsOptCount: b.atsOptCount,
      atsAvgLift: b.atsLifts.length > 0 ? Math.round((b.atsLifts.reduce((s, v) => s + v, 0) / b.atsLifts.length) * 10) / 10 : null,
      completedInterviews: b.completedInterviews,
      avgInterviewScore: b.interviewScores.length > 0 ? Math.round((b.interviewScores.reduce((s, v) => s + v, 0) / b.interviewScores.length) * 10) / 10 : null,
      paidOrders: b.paidOrders,
      paidAmountMinor: b.paidAmountMinor,
      topFeatures,
      topCompanies,
      funnelStage: resolveFunnelStage(funnelSteps),
      funnelSteps,
      firstActivityAt: sm.firstMs ? new Date(sm.firstMs).toISOString() : null,
      lastActivityAt: sm.lastMs ? new Date(sm.lastMs).toISOString() : null,
    });
  }
  return result;
}
