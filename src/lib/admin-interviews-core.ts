import { isSkippedCandidateMessage } from '@/lib/interview-round-flow';
import type {
  AdminInterviewDiagnosticTag,
  AdminInterviewOutcomeFilter,
  AdminInterviewSessionListItem,
  AdminInterviewsSummary,
  RawMessageLike,
} from '@/lib/admin-interviews-types';

export * from '@/lib/admin-interviews-types';

const RADAR_CANONICAL_MAP: Array<[RegExp, string]> = [
  [/技术|技術|technical|professional/i, '技术/专业硬实力'],
  [/逻辑|邏輯|结构|結構|logical|structured/i, '逻辑与结构化表达'],
  [/抗压|抗壓|情绪|情緒|stress|emotional/i, '抗压与情绪控制'],
  [/沟通|溝通|共情|communication|empathy/i, '沟通与共情'],
  [/文化|价值|價值|culture|values/i, '文化/价值观匹配'],
  [/岗位|職位|准备|準備|role\s*readiness/i, '岗位准备度'],
];

export const ENDED_REASON_LABELS: Record<string, string> = {
  in_progress: '进行中 / 未结算',
  manual: '学员手动结束',
  round_end: '正常完成轮次',
  timeout: '超时自动结束',
  wrap_up: '自然收尾结束',
  eliminated: '提前终止淘汰',
  error: '系统异常中断',
  unknown: '其他结束',
};

export function canonicalRadarDimension(raw: string): string {
  const trimmed = raw.trim();
  for (const [pattern, label] of RADAR_CANONICAL_MAP) {
    if (pattern.test(trimmed)) return label;
  }
  return trimmed || '综合表现';
}

export function analyzeSessionMessages(rawMessages: unknown): {
  totalMessages: number;
  interviewerTurns: number;
  candidateTurns: number;
  skippedTurns: number;
  candidateChars: number;
  msgSpanSec: number;
} {
  const list = Array.isArray(rawMessages) ? (rawMessages as RawMessageLike[]) : [];
  let interviewerTurns = 0;
  let candidateTurns = 0;
  let skippedTurns = 0;
  let candidateChars = 0;
  const timestamps: number[] = [];

  for (const msg of list) {
    if (!msg || typeof msg !== 'object') continue;
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (typeof msg.ts === 'number' && Number.isFinite(msg.ts) && msg.ts > 0) timestamps.push(msg.ts);
    if (msg.role === 'interviewer') {
      if (content) interviewerTurns += 1;
    } else if (msg.role === 'candidate') {
      if (!content || isSkippedCandidateMessage(content)) {
        skippedTurns += 1;
      } else {
        candidateTurns += 1;
        candidateChars += content.length;
      }
    }
  }

  const msgSpanSec =
    timestamps.length >= 2
      ? Math.max(0, Math.round((Math.max(...timestamps) - Math.min(...timestamps)) / 1000))
      : 0;

  return { totalMessages: list.length, interviewerTurns, candidateTurns, skippedTurns, candidateChars, msgSpanSec };
}

export function computeSessionDurationSec(input: {
  activeSeconds?: number | null;
  turnSpanSec?: number;
  msgSpanSec?: number;
  createdAt?: string | null;
  updatedAt?: string | null;
  completedAt?: string | null;
  status?: string | null;
}): number {
  if (typeof input.activeSeconds === 'number' && Number.isFinite(input.activeSeconds) && input.activeSeconds > 0) {
    return Math.round(input.activeSeconds);
  }
  if (typeof input.turnSpanSec === 'number' && input.turnSpanSec > 0) return Math.min(7200, Math.round(input.turnSpanSec));
  if (typeof input.msgSpanSec === 'number' && input.msgSpanSec > 0) return Math.min(7200, Math.round(input.msgSpanSec));
  const start = input.createdAt ? Date.parse(input.createdAt) : NaN;
  const endIso = input.completedAt || input.updatedAt;
  const end = endIso ? Date.parse(endIso) : NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    const cap = input.status === 'completed' ? 7200 : 3600;
    return Math.min(cap, Math.round((end - start) / 1000));
  }
  return 0;
}

export function extractHireLevel(report: unknown): string | null {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
  const verdict = (report as Record<string, unknown>).verdict;
  if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict)) return null;
  const hire = (verdict as Record<string, unknown>).hireLevel;
  return typeof hire === 'string' && hire.trim() ? hire.trim() : null;
}

export function extractRadarItems(report: unknown): Array<{ dimension: string; score: number }> {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return [];
  const raw = (report as Record<string, unknown>).radar;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ dimension: string; score: number }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const score = typeof rec.score === 'number' ? rec.score : Number(rec.score);
    const dim = typeof rec.dimension === 'string' ? rec.dimension : '';
    if (Number.isFinite(score) && dim) {
      out.push({ dimension: canonicalRadarDimension(dim), score: Math.max(0, Math.min(100, Math.round(score))) });
    }
  }
  return out;
}

export function buildDiagnosticTags(input: {
  candidateTurns: number;
  errorCount: number;
  status: string;
  endedReason: string | null;
  hasReport: boolean;
  overallScore: number | null;
  feedbackRealismScore: number | null;
}): AdminInterviewDiagnosticTag[] {
  const tags: AdminInterviewDiagnosticTag[] = [];
  if (input.candidateTurns === 0) tags.push('zero_answer');
  if (input.errorCount > 0) tags.push('tech_error');
  if (input.feedbackRealismScore !== null && input.feedbackRealismScore < 6) tags.push('low_realism');
  if (
    input.candidateTurns > 0
    && input.candidateTurns <= 2
    && (input.endedReason === 'manual' || input.endedReason === 'timeout' || input.status !== 'completed')
  ) {
    tags.push('early_quit');
  }
  if (input.candidateTurns > 0 && input.status === 'completed' && !input.hasReport) tags.push('report_missing');
  if (input.overallScore !== null && input.overallScore < 70) tags.push('low_score');
  if (input.overallScore !== null && input.overallScore >= 85) tags.push('high_score');
  return tags;
}

export function matchesOutcomeFilter(
  item: Pick<AdminInterviewSessionListItem, 'candidate_turns' | 'has_report' | 'error_count' | 'feedback'>,
  outcome: AdminInterviewOutcomeFilter,
): boolean {
  switch (outcome) {
    case 'substantive':
      return item.candidate_turns > 0;
    case 'with_report':
      return item.has_report;
    case 'zero_answer':
      return item.candidate_turns === 0;
    case 'has_errors':
      return item.error_count > 0;
    case 'has_feedback':
      return item.feedback !== null;
    default:
      return true;
  }
}

export function computeAdminInterviewsSummary(
  items: AdminInterviewSessionListItem[],
  radarBySession: Map<number, Array<{ dimension: string; score: number }>>,
  errorCountsByFeature: { asrErrors: number; ttsErrors: number; chatErrors: number; summaryErrors: number },
): AdminInterviewsSummary {
  const uniqueUsers = new Set<string>();
  let completedSessions = 0;
  let inProgressSessions = 0;
  let reportedSessions = 0;
  let substantiveSessions = 0;
  let zeroAnswerSessions = 0;
  let sessionsWithTechErrors = 0;
  let feedbackCount = 0;
  let lowRealismCount = 0;
  let scoreSum = 0;
  let scoreCount = 0;
  let turnsSum = 0;
  let durationSum = 0;
  let durationCount = 0;

  const reasonCounts = new Map<string, number>();
  const companyStats = new Map<string, { sessions: number; zeroAnswer: number; scoreSum: number; scoreCount: number }>();
  const radarTotals = new Map<string, { sum: number; count: number }>();

  for (const item of items) {
    uniqueUsers.add(item.user_id);
    if (item.status === 'completed') completedSessions += 1;
    else inProgressSessions += 1;
    if (item.has_report) reportedSessions += 1;
    if (item.candidate_turns > 0) {
      substantiveSessions += 1;
      turnsSum += item.candidate_turns;
    } else {
      zeroAnswerSessions += 1;
    }
    if (item.error_count > 0) sessionsWithTechErrors += 1;
    if (item.feedback) {
      feedbackCount += 1;
      if (item.feedback.realism_score < 6) lowRealismCount += 1;
    }
    if (typeof item.overall_score === 'number' && Number.isFinite(item.overall_score)) {
      scoreSum += item.overall_score;
      scoreCount += 1;
    }
    if (item.duration_sec > 0) {
      durationSum += item.duration_sec;
      durationCount += 1;
    }

    const reasonKey = item.status !== 'completed' ? 'in_progress' : item.ended_reason || 'unknown';
    reasonCounts.set(reasonKey, (reasonCounts.get(reasonKey) || 0) + 1);

    const co = (item.target_company || '').trim();
    if (co) {
      const entry = companyStats.get(co) || { sessions: 0, zeroAnswer: 0, scoreSum: 0, scoreCount: 0 };
      entry.sessions += 1;
      if (item.candidate_turns === 0) entry.zeroAnswer += 1;
      if (typeof item.overall_score === 'number' && Number.isFinite(item.overall_score)) {
        entry.scoreSum += item.overall_score;
        entry.scoreCount += 1;
      }
      companyStats.set(co, entry);
    }

    for (const r of radarBySession.get(item.id) || []) {
      const agg = radarTotals.get(r.dimension) || { sum: 0, count: 0 };
      agg.sum += r.score;
      agg.count += 1;
      radarTotals.set(r.dimension, agg);
    }
  }

  return {
    totalSessions: items.length,
    uniqueStudents: uniqueUsers.size,
    completedSessions,
    inProgressSessions,
    reportedSessions,
    substantiveSessions,
    zeroAnswerSessions,
    sessionsWithTechErrors,
    feedbackCount,
    lowRealismCount,
    avgOverallScore: scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 10) / 10 : null,
    avgCandidateTurns: substantiveSessions > 0 ? Math.round((turnsSum / substantiveSessions) * 10) / 10 : null,
    avgDurationSec: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
    radarAverages: Array.from(radarTotals.entries())
      .map(([dimension, v]) => ({ dimension, avgScore: Math.round((v.sum / v.count) * 10) / 10, count: v.count }))
      .sort((a, b) => a.avgScore - b.avgScore),
    endedReasonBreakdown: Array.from(reasonCounts.entries())
      .map(([key, count]) => ({ key, label: ENDED_REASON_LABELS[key] || key, count }))
      .sort((a, b) => b.count - a.count),
    topCompanies: Array.from(companyStats.entries())
      .map(([company, v]) => ({
        company,
        sessions: v.sessions,
        zeroAnswer: v.zeroAnswer,
        avgScore: v.scoreCount > 0 ? Math.round((v.scoreSum / v.scoreCount) * 10) / 10 : null,
      }))
      .sort((a, b) => b.sessions - a.sessions)
      .slice(0, 8),
    techErrorBreakdown: errorCountsByFeature,
  };
}
