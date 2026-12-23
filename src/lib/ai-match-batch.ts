import type { Match } from '@/lib/ai-match-contract';
import { parseJobIdList } from '@/lib/ai-match-filters';
import type { MatchLocale } from '@/lib/ai-match-scoring';
import { MATCH_SCORE_VERSION } from '@/lib/ai-match-scoring';
import { MATCH_REPORT_LIMIT } from '@/lib/ai-match-teaser';

/**
 * Batch (shortlist) matching contract for POST /api/ai/match.
 *
 * The batch entry point lets a caller name up to 24 job ids explicitly, ask for
 * up to 24 report rows, and only pay for the first N model explanations. All
 * helpers here are pure so the request contract can be tested without a
 * database or a model.
 */

export const MATCH_BATCH_MAX_JOB_IDS = 24;
export const MATCH_REPORT_LIMIT_MAX = 24;
export const MATCH_EXPLAIN_LIMIT_DEFAULT = MATCH_REPORT_LIMIT;
/** Repeating the same shortlist request inside this window returns the previous run. */
export const MATCH_BATCH_IDEMPOTENCY_WINDOW_MS = 60 * 1000;
/** Basic per-user request throttle: 10 requests per 60s, 60s cooldown when exceeded. */
export const MATCH_USER_RATE_LIMIT = { limit: 10, windowSeconds: 60, blockSeconds: 60 } as const;

export type MatchExplainStatus = 'ready' | 'pending' | 'failed';
export type MatchBreakdownKey = keyof Match['score_breakdown'];
export type MatchBreakdownLabels = Record<MatchBreakdownKey, string>;

export interface MatchOutputFields {
  score_version: string;
  explain_status: MatchExplainStatus;
  breakdown_labels: MatchBreakdownLabels;
}

const BREAKDOWN_LABELS: Record<MatchLocale, MatchBreakdownLabels> = {
  'zh-CN': {
    ats: 'ATS 命中度',
    keywords: '关键词匹配',
    experience: '经验匹配',
    evidence: '证据充分度',
    region: '地区匹配',
    profile_fit: '岗位方向契合',
  },
  'zh-TW': {
    ats: 'ATS 命中度',
    keywords: '關鍵詞匹配',
    experience: '經驗匹配',
    evidence: '證據充分度',
    region: '地區匹配',
    profile_fit: '職位方向契合',
  },
  en: {
    ats: 'ATS coverage',
    keywords: 'Keyword match',
    experience: 'Experience match',
    evidence: 'Evidence strength',
    region: 'Region fit',
    profile_fit: 'Role direction fit',
  },
};

export function buildBreakdownLabels(locale: MatchLocale = 'en'): MatchBreakdownLabels {
  return { ...(BREAKDOWN_LABELS[locale] || BREAKDOWN_LABELS.en) };
}

function requestInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isInteger(parsed) ? parsed : null;
}

export interface RequestedJobIds {
  /** Valid, de-duplicated, request-ordered job ids (capped at MATCH_BATCH_MAX_JOB_IDS). */
  jobIds: number[];
  /** Raw values that could not be parsed as a positive integer id. */
  invalidIds: string[];
  /** True when more distinct ids were sent than the cap allows. */
  truncated: boolean;
}

export function parseRequestedJobIds(value: unknown, limit = MATCH_BATCH_MAX_JOB_IDS): RequestedJobIds {
  if (value === undefined || value === null) return { jobIds: [], invalidIds: [], truncated: false };
  const raw = Array.isArray(value) ? value : [value];
  const invalidIds: string[] = [];
  for (const item of raw) {
    if (item === undefined || item === null || item === '') continue;
    const parsed = typeof item === 'number' ? item : Number(String(item).trim());
    if (Number.isInteger(parsed) && parsed > 0) continue;
    const text = String(item).trim();
    if (text) invalidIds.push(text.slice(0, 32));
  }
  const jobIds = parseJobIdList(raw, limit);
  const distinctCount = parseJobIdList(raw, Number.MAX_SAFE_INTEGER).length;
  return { jobIds, invalidIds, truncated: distinctCount > jobIds.length };
}

/** reportLimit defaults to 8 (the historical report size) and is capped at 24. */
export function normalizeReportLimit(value: unknown, fallback = MATCH_REPORT_LIMIT): number {
  const parsed = requestInteger(value);
  if (parsed === null || parsed <= 0) return Math.min(fallback, MATCH_REPORT_LIMIT_MAX);
  return Math.min(parsed, MATCH_REPORT_LIMIT_MAX);
}

/**
 * explainLimit is how many rows get a model explanation. It defaults to 8,
 * never exceeds reportLimit, and never exceeds the batch cap.
 */
export function normalizeExplainLimit(value: unknown, reportLimit: number, fallback = MATCH_EXPLAIN_LIMIT_DEFAULT): number {
  const ceiling = Math.max(1, Math.min(MATCH_REPORT_LIMIT_MAX, reportLimit));
  const parsed = requestInteger(value);
  if (parsed === null || parsed <= 0) return Math.max(1, Math.min(fallback, ceiling));
  return Math.max(1, Math.min(parsed, ceiling));
}

export function isWithinBatchIdempotencyWindow(createdAt: string | null | undefined, now = Date.now()): boolean {
  if (!createdAt) return false;
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) return false;
  // created_at is written by the database, so compare on absolute distance to
  // stay tolerant of a few seconds of app/database clock skew.
  return Math.abs(now - timestamp) <= MATCH_BATCH_IDEMPOTENCY_WINDOW_MS;
}

export function sameJobIdSet(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

/**
 * Job ids that were requested but cannot be reported: unknown, closed, inactive,
 * or unparseable. Numeric ids keep their number type; unparseable values are
 * returned as their raw string so the caller can surface them.
 */
export function skippedJobIds(requested: number[], unavailable: number[], invalid: string[] = []): Array<number | string> {
  const available = new Set(unavailable);
  const skipped: Array<number | string> = requested.filter((id) => !available.has(id));
  for (const item of invalid) {
    if (!skipped.includes(item)) skipped.push(item);
  }
  return skipped;
}

/**
 * ready   — the final copy is there: model explanation applied, or the row is
 *           hard-blocked (blocked rows are terminal and never explained).
 * pending — scored, explanation not attempted yet (beyond explainLimit).
 * failed  — was sent to the model but no usable explanation came back.
 */
export function resolveExplainStatus(input: {
  analysisSource?: 'features' | 'model';
  eligibilityStatus?: 'eligible' | 'uncertain' | 'blocked';
  attempted: boolean;
}): MatchExplainStatus {
  if (input.analysisSource === 'model') return 'ready';
  if (input.eligibilityStatus === 'blocked') return 'ready';
  return input.attempted ? 'failed' : 'pending';
}

export function decorateMatchOutput<T extends Match>(
  match: T,
  options: { locale: MatchLocale; explainStatus: MatchExplainStatus },
): T & MatchOutputFields {
  return {
    ...match,
    score_version: MATCH_SCORE_VERSION,
    explain_status: options.explainStatus,
    breakdown_labels: buildBreakdownLabels(options.locale),
  };
}

/**
 * Adds the backward-compatible output fields to a whole report. `attemptedJobIds`
 * is the set of ids that were sent to the model, which is what distinguishes a
 * failed explanation from one that was never requested.
 */
export function decorateReportMatches<T extends Match>(
  matches: T[],
  options: { locale: MatchLocale; attemptedJobIds: Set<number> },
): Array<T & MatchOutputFields> {
  return matches.map((match) => decorateMatchOutput(match, {
    locale: options.locale,
    explainStatus: resolveExplainStatus({
      analysisSource: (match as { analysis_source?: 'features' | 'model' }).analysis_source,
      eligibilityStatus: match.eligibility.status,
      attempted: options.attemptedJobIds.has(match.job_id),
    }),
  }));
}

export interface MatchReportPlan<T extends Match> {
  /** Rows returned to the caller, highest score first. */
  reported: T[];
  /** Rows that should get a model explanation (highest score first). */
  explain: T[];
  /** Blocked rows, reported with their reasons but never explained. */
  blocked: T[];
}

/**
 * The single decision point for "what goes in the report, what gets explained".
 *
 * - `reportableOnly` (full-library discovery) drops low-priority/blocked rows,
 *   which is the historical behaviour.
 * - Batch calls pass `reportableOnly: false`: every scored requested job is
 *   reported, blocked ones included, so `jobIds.length` rows come back.
 * - Explanations only cover the first `explainLimit` non-blocked rows.
 */
export function planMatchReport<T extends Match>(
  matches: T[],
  options: { reportLimit: number; explainLimit: number; reportableOnly: boolean },
): MatchReportPlan<T> {
  const reportLimit = Math.max(1, Math.min(options.reportLimit, MATCH_REPORT_LIMIT_MAX));
  const explainLimit = Math.max(1, Math.min(options.explainLimit, reportLimit));
  const pool = options.reportableOnly
    ? matches.filter((match) => match.recommendation_type !== 'low_priority' && match.eligibility.status !== 'blocked')
    : matches;
  const reported = [...pool].sort((left, right) => right.match_score - left.match_score).slice(0, reportLimit);
  const explainable = reported.filter((match) => match.eligibility.status !== 'blocked');
  const blocked = reported.filter((match) => match.eligibility.status === 'blocked');
  return {
    reported,
    explain: explainable.slice(0, explainLimit),
    blocked,
  };
}
