// Compact, persistable snapshot of one optimisation run.
//
// Storing the whole diagnosis twice would bloat `resume_optimizations.diagnosis`; everything the
// re-score endpoint needs to rebuild both sides is here: the curated keyword list (the scale), the
// format report (a property of the uploaded file, not of the rewrite), the target, the career
// stage, and the two outcomes for display.

import type { AtsScore, FormatReport, JdKeyword } from './types';
import type { FlaggedChange } from './verify';
import type { OptimizationScoreComparison } from '@/lib/optimization-score-contract';

export interface AtsSnapshot {
  engine: { name: string; version: string };
  jdKeywords: JdKeyword[];
  format: FormatReport;
  target: { position: string; company: string; region: string; jdContent: string };
  careerStage: string | null;
  before: AtsScore;
  after: AtsScore;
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

const BREAKDOWN_KEYS = ['ats', 'keywords', 'experience', 'evidence', 'region', 'profile_fit'] as const;

export function scoreBreakdown(score: AtsScore): Record<string, number> {
  const breakdown: Record<string, number> = {};
  BREAKDOWN_KEYS.forEach((key) => {
    const dimension = score.dimensions.find((item) => item.key === key);
    breakdown[key] = Math.max(0, Math.min(100, Math.round(dimension?.score ?? 0)));
  });
  return breakdown;
}

function improvedDimensions(before: AtsScore, after: AtsScore): Array<{ label: string; delta: number }> {
  return before.dimensions
    .map((dimension) => {
      const next = after.dimensions.find((item) => item.key === dimension.key);
      return { label: dimension.label, delta: Math.round((next?.score ?? dimension.score) - dimension.score) };
    })
    .filter((item) => item.delta > 0)
    .sort((left, right) => right.delta - left.delta);
}

/** Turn the two engine scores into the exact shape `optimization-score-contract` already validates. */
export function comparisonFromScores(before: AtsScore, after: AtsScore): OptimizationScoreComparison {
  const improved = improvedDimensions(before, after);
  const delta = after.overall - before.overall;
  const summary = improved.length
    ? `ATS 总分 ${before.overall} → ${after.overall}（${delta >= 0 ? '+' : ''}${delta}），主要提升在${improved.slice(0, 2).map((item) => `${item.label} +${item.delta}`).join('、')}。`
    : `ATS 总分 ${before.overall} → ${after.overall}（${delta >= 0 ? '+' : ''}${delta}），没有可验证的维度提升。`;
  return {
    original: { match_score: before.overall, score_breakdown: scoreBreakdown(before) as OptimizationScoreComparison['original']['score_breakdown'] },
    optimized: { match_score: after.overall, score_breakdown: scoreBreakdown(after) as OptimizationScoreComparison['optimized']['score_breakdown'] },
    summary,
    key_changes: improved.slice(0, 6).map((item) => `${item.label} +${item.delta}`),
  };
}
