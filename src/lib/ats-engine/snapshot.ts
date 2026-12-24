// Compact, persistable snapshot of one optimisation run.
//
// Storing the whole diagnosis twice would bloat `resume_optimizations.diagnosis`; everything the
// re-score endpoint needs to rebuild both sides is here: the curated keyword list (the scale), the
// format report (a property of the uploaded file, not of the rewrite), the target, the career
// stage, and the two outcomes for display.

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { AtsScore, DimensionKey, FormatReport, JdKeyword } from './types';
import type { FlaggedChange } from './verify';
import { dimensionLabel, pickWeights } from './score';
import type { OptimizationScoreComparison } from '@/lib/optimization-score-contract';

export interface AtsSnapshot {
  engine: { name: string; version: string };
  jdKeywords: JdKeyword[];
  format: FormatReport;
  target: { position: string; company: string; region: string; jdContent: string };
  careerStage: string | null;
  before: AtsScore;
  after: AtsScore;
  beforeBulletCount?: number;
  verification: { flaggedCount: number; flagged: FlaggedChange[] };
}

export interface SnapshotInput {
  engine: { name: string; version: string };
  jdKeywords: JdKeyword[];
  format: FormatReport;
  target: { position: string; company: string; region: string; jdContent: string };
  careerStage: string | null;
  before: AtsScore;
  after: AtsScore;
  beforeBulletCount?: number;
  verification: { flaggedCount: number; flagged: FlaggedChange[] };
}

export function buildSnapshot(input: SnapshotInput): AtsSnapshot {
  return {
    engine: input.engine,
    jdKeywords: input.jdKeywords,
    format: input.format,
    target: input.target,
    careerStage: input.careerStage,
    before: input.before,
    after: input.after,
    ...(typeof input.beforeBulletCount === 'number' ? { beforeBulletCount: input.beforeBulletCount } : {}),
    verification: input.verification,
  };
}

export function isAtsSnapshot(value: unknown): value is AtsSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Boolean(record.engine)
    && Array.isArray(record.jdKeywords)
    && Boolean(record.format)
    && Boolean(record.before)
    && Boolean(record.after);
}

const BREAKDOWN_KEYS: readonly DimensionKey[] = ['ats', 'keywords', 'experience', 'evidence', 'region', 'profile_fit'];

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function scoreBreakdown(score: AtsScore): Record<string, number> {
  const breakdown: Record<string, number> = {};
  BREAKDOWN_KEYS.forEach((key) => {
    const dimension = score.dimensions.find((item) => item.key === key);
    breakdown[key] = dimension?.applied ? clampScore(dimension.score) : 0;
  });
  return breakdown;
}

interface DimensionDelta {
  key: DimensionKey;
  label: string;
  delta: number;
}

function alignedOverall(
  breakdown: Record<string, number>,
  activeKeys: readonly DimensionKey[],
  weights: Record<DimensionKey, number>,
): number {
  const weightSum = activeKeys.reduce((sum, key) => sum + (weights[key] || 0), 0);
  if (!activeKeys.length || weightSum <= 0) return 0;
  return clampScore(activeKeys.reduce(
    (sum, key) => sum + (breakdown[key] ?? 0) * ((weights[key] || 0) / weightSum),
    0,
  ));
}

/**
 * Turn the two engine scores into the exact shape `optimization-score-contract` already validates.
 *
 * Same-scale invariant (`同口径`): both sides MUST be weighted over the exact same set of active
 * dimensions (the union of dimensions applied on either side). Without this, dropping a missing
 * dimension on `before` while applying it on `after` can renormalise `before` upward and produce
 * Simpson's paradox (every sub-score increases or holds steady yet overall drops).
 */
export function comparisonFromScores(
  before: AtsScore,
  after: AtsScore,
  careerStage?: string | null,
  locale: AppLocale = 'en',
): OptimizationScoreComparison {
  const beforeBreakdown = scoreBreakdown(before);
  const afterBreakdown = scoreBreakdown(after);
  const weights = pickWeights(careerStage);

  const activeKeys = BREAKDOWN_KEYS.filter((key) => {
    const bDim = before.dimensions.find((item) => item.key === key);
    const aDim = after.dimensions.find((item) => item.key === key);
    return Boolean(bDim?.applied || aDim?.applied);
  });

  const beforeOverall = alignedOverall(beforeBreakdown, activeKeys, weights);
  const afterOverall = alignedOverall(afterBreakdown, activeKeys, weights);
  const delta = afterOverall - beforeOverall;
  const deltaText = `${delta >= 0 ? '+' : ''}${delta}`;

  const diffs: DimensionDelta[] = activeKeys.map((key) => ({
    key,
    label: dimensionLabel(key, locale),
    delta: (afterBreakdown[key] ?? 0) - (beforeBreakdown[key] ?? 0),
  }));
  const improved = diffs.filter((item) => item.delta > 0).sort((a, b) => b.delta - a.delta);
  const declined = diffs.filter((item) => item.delta < 0).sort((a, b) => a.delta - b.delta);

  const sep = locale === 'en' ? ', ' : '、';
  let summary: string;
  if (improved.length && declined.length) {
    const up = improved.slice(0, 2).map((item) => `${item.label} +${item.delta}`).join(sep);
    const down = declined.slice(0, 2).map((item) => `${item.label} ${item.delta}`).join(sep);
    summary = pickLocale(locale, {
      en: `ATS score ${beforeOverall} → ${afterOverall} (${deltaText}); gains in ${up}, declines in ${down}.`,
      'zh-TW': `ATS 總分 ${beforeOverall} → ${afterOverall}（${deltaText}），提升在${up}；下滑在${down}。`,
      'zh-CN': `ATS 总分 ${beforeOverall} → ${afterOverall}（${deltaText}），提升在${up}；下滑在${down}。`,
    });
  } else if (improved.length) {
    const up = improved.slice(0, 2).map((item) => `${item.label} +${item.delta}`).join(sep);
    summary = pickLocale(locale, {
      en: `ATS score ${beforeOverall} → ${afterOverall} (${deltaText}), driven primarily by ${up}.`,
      'zh-TW': `ATS 總分 ${beforeOverall} → ${afterOverall}（${deltaText}），主要提升在${up}。`,
      'zh-CN': `ATS 总分 ${beforeOverall} → ${afterOverall}（${deltaText}），主要提升在${up}。`,
    });
  } else if (declined.length) {
    const down = declined.slice(0, 2).map((item) => `${item.label} ${item.delta}`).join(sep);
    summary = pickLocale(locale, {
      en: `ATS score ${beforeOverall} → ${afterOverall} (${deltaText}), with declines in ${down}.`,
      'zh-TW': `ATS 總分 ${beforeOverall} → ${afterOverall}（${deltaText}），主要下滑在${down}。`,
      'zh-CN': `ATS 总分 ${beforeOverall} → ${afterOverall}（${deltaText}），主要下滑在${down}。`,
    });
  } else {
    summary = pickLocale(locale, {
      en: `ATS score ${beforeOverall} → ${afterOverall} (${deltaText}), with no verifiable change across dimensions.`,
      'zh-TW': `ATS 總分 ${beforeOverall} → ${afterOverall}（${deltaText}），各維度得分暫無可驗證變化。`,
      'zh-CN': `ATS 总分 ${beforeOverall} → ${afterOverall}（${deltaText}），各维度得分暂无可验证变化。`,
    });
  }

  const keyChanges = [...improved, ...declined]
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 6)
    .map((item) => `${item.label} ${item.delta > 0 ? `+${item.delta}` : item.delta}`);

  return {
    original: {
      match_score: beforeOverall,
      score_breakdown: beforeBreakdown as OptimizationScoreComparison['original']['score_breakdown'],
    },
    optimized: {
      match_score: afterOverall,
      score_breakdown: afterBreakdown as OptimizationScoreComparison['optimized']['score_breakdown'],
    },
    summary,
    key_changes: keyChanges,
  };
}
