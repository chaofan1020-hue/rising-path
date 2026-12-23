/**
 * R-2b · Deterministic Top-30 job recommendations engine (zero LLM, zero credits).
 *
 * Pure helpers for:
 *  - feature flag & market whitelist gating (safe rollout);
 *  - deterministic 6h cache key over resumeId / profileVersion / segmentation / scoreVersion;
 *  - v2 gate + signal evaluation + diversity selection + strict monotonic 0–100 display score;
 *  - honest reasons (<=2), gap (<=1) and disclaimer;
 *  - cache hydration & dead-job filtering.
 */
import { createHash } from 'node:crypto';
import {
  V2_DIVERSITY_POLICY,
  MATCH_SCORE_VERSION_V2,
  RANK_TIER_STEP,
  deriveTargetProfile,
  evaluateMatchV2,
  familyCapFor,
  roleFamilyOfTitle,
  type MatchV2Evaluation,
  type ScoreV2Context,
  type ScoreV2Job,
} from '@/lib/ai-match-scoring-v2';
import type { MatchExclusionCounts, MatchExclusionReason } from '@/lib/ai-match-candidate-ranking';
import { emptyMatchExclusionCounts } from '@/lib/ai-match-candidate-ranking';
import { isTargetCompany } from '@/lib/ai-match-features';
import { normalizeRoleText } from '@/lib/ai-match-role-aliases';
import { pickLocale, type AppLocale } from '@/lib/request-locale';

export const RECOMMENDATION_TOP_LIMIT = 30;
export const RECOMMENDATION_RETRIEVAL_LIMIT = 6000;
export const RECOMMENDATION_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const RECOMMENDATION_SCORE_VERSION = `${MATCH_SCORE_VERSION_V2}:rec-1.0`;
export function recommendationDisclaimer(locale: AppLocale = 'en'): string {
  return pickLocale(locale, {
    en: 'Estimated from resume hard criteria; not an offer probability',
    'zh-TW': '按履歷硬條件估算，非錄用機率',
    'zh-CN': '按简历硬条件估算，非录用概率',
  });
}
export function recommendationScopeNote(locale: AppLocale = 'en'): string {
  return pickLocale(locale, {
    en: 'Top 30 estimated across your target markets based on your resume, independent of current list filters',
    'zh-TW': '按履歷全市場估算 Top30，不受目前列表篩選條件影響',
    'zh-CN': '按简历全市场估算 Top30，不受当前列表筛选条件影响',
  });
}
export const RECOMMENDATION_DISCLAIMER = recommendationDisclaimer('en');
export const RECOMMENDATION_RATE_LIMIT = { limit: 20, windowSeconds: 60, blockSeconds: 60 } as const;

export type RecommendationStatus =
  | 'ready'
  | 'disabled'
  | 'no_resume'
  | 'parsing'
  | 'needs_confirmation'
  | 'market_unavailable'
  | 'no_candidates';

export interface CachedRecommendationEntry {
  job_id: number;
  rank: number;
  display_score: number | null;
  tier: number;
  rank_score: number;
  reasons: string[];
  gap: string | null;
}

export interface CachedRecommendationPayload {
  score_version: string;
  show_score: boolean;
  disclaimer: string;
  markets: string[];
  retrieved_count: number;
  suitable_count: number;
  exclusion_counts: MatchExclusionCounts;
  items: CachedRecommendationEntry[];
}

export interface RecommendationCandidateRow extends ScoreV2Job {
  id: number;
  title: string;
  company?: string | null;
  region?: string | null;
  direction?: string | null;
  lexical_score?: number | null;
  created_at?: string | null;
  description_length?: number | null;
}

export interface RankedRecommendationResult {
  items: CachedRecommendationEntry[];
  retrievedCount: number;
  suitableCount: number;
  exclusionCounts: MatchExclusionCounts;
}

const DEFAULT_ALLOWED_MARKETS = ['us', 'uk', 'sg', 'ca', 'au', 'hk'];

function parseFlagBool(raw: string | undefined): boolean {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

export function jobRecommendationsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return parseFlagBool(env.JOBS_RECOMMENDATIONS_ENABLED);
}

function parseMarketSet(raw: string | undefined, fallback: string[]): Set<string> | '*' {
  if (raw === undefined || raw.trim() === '') return new Set(fallback);
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '*' || trimmed === 'all') return '*';
  const items = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return new Set(items);
}

export function allowedRecommendationMarkets(
  env: Record<string, string | undefined> = process.env,
): Set<string> | '*' {
  return parseMarketSet(env.JOBS_RECOMMENDATIONS_MARKETS, DEFAULT_ALLOWED_MARKETS);
}

export function scoreDisplayMarkets(
  env: Record<string, string | undefined> = process.env,
): Set<string> | '*' {
  if (env.JOBS_RECOMMENDATIONS_SCORE_MARKETS === undefined || env.JOBS_RECOMMENDATIONS_SCORE_MARKETS.trim() === '') {
    return allowedRecommendationMarkets(env);
  }
  return parseMarketSet(env.JOBS_RECOMMENDATIONS_SCORE_MARKETS, DEFAULT_ALLOWED_MARKETS);
}

export function isMarketAllowedForRecommendations(
  markets: string[],
  env: Record<string, string | undefined> = process.env,
): boolean {
  const allowed = allowedRecommendationMarkets(env);
  if (allowed === '*') return true;
  if (markets.length === 0) return allowed.size > 0;
  return markets.some((market) => allowed.has(market.toLowerCase()));
}

export function shouldShowScoreForMarkets(
  markets: string[],
  env: Record<string, string | undefined> = process.env,
): boolean {
  const allowed = scoreDisplayMarkets(env);
  if (allowed === '*') return true;
  if (markets.length === 0) return false;
  return markets.every((market) => allowed.has(market.toLowerCase()));
}

/**
 * Deterministic signature over the segmentation fields that affect gating & ranking.
 */
export function buildSegmentationSignature(
  segmentation: Record<string, unknown> | null | undefined,
): string {
  const seg = segmentation || {};
  const regions = Array.isArray(seg.regions)
    ? [...new Set(seg.regions.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean))].sort()
    : [];
  const normalized = {
    careerStage: typeof seg.careerStage === 'string' ? seg.careerStage.trim() : null,
    targetRole: typeof seg.targetRole === 'string' ? seg.targetRole.trim().toLowerCase() : null,
    regions,
    schoolTier: typeof seg.schoolTier === 'number' ? seg.schoolTier : null,
    majorMatch: typeof seg.majorMatch === 'string' ? seg.majorMatch.trim() : null,
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 16);
}

export function buildRecommendationCacheKey(input: {
  resumeId: number;
  profileVersion: number;
  segmentation: Record<string, unknown> | null | undefined;
  scoreVersion?: string;
  markets?: string[];
  showScore?: boolean;
  locale?: AppLocale;
}): string {
  const segSig = buildSegmentationSignature(input.segmentation);
  const marketSig = [...new Set((input.markets || []).map((m) => m.toLowerCase()))].sort().join(',');
  const payload = [
    `r:${input.resumeId}`,
    `pv:${input.profileVersion}`,
    `seg:${segSig}`,
    `sv:${input.scoreVersion || RECOMMENDATION_SCORE_VERSION}`,
    `mk:${marketSig}`,
    `sc:${input.showScore === false ? '0' : '1'}`,
    `loc:${input.locale || 'en'}`,
  ].join('|');
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

export function isCacheFresh(createdAt: string | null | undefined, nowMs = Date.now(), ttlMs = RECOMMENDATION_CACHE_TTL_MS): boolean {
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed >= 0 && nowMs - parsed < ttlMs;
}

/**
 * Monotone tier + within-tier rankScore -> 0..100 display score.
 *
 * Tier 0 (rankScore 400..500.5) -> 75..98
 * Tier 1 (rankScore 200..300.5) -> 52..74
 * Tier 2 (rankScore   0..100.5) -> 35..51
 */
export function computeRecommendationDisplayScore(evaluation: Pick<MatchV2Evaluation, 'tier' | 'rankScore' | 'gate'>): number {
  if (evaluation.gate.blocked || evaluation.rankScore <= 0) return 0;
  const tierBase = (2 - evaluation.tier) * RANK_TIER_STEP;
  const within = Math.max(0, Math.min(100.5, evaluation.rankScore - tierBase));
  const ratio = within / 100.5;
  if (evaluation.tier <= 0) {
    return Math.min(98, Math.max(75, Math.round(75 + ratio * 23)));
  }
  if (evaluation.tier === 1) {
    return Math.min(74, Math.max(52, Math.round(52 + ratio * 22)));
  }
  return Math.min(51, Math.max(35, Math.round(35 + ratio * 16)));
}

/**
 * Deterministic, honest reasons (<=2) and gap (<=1) without LLM or hype wording.
 */
export function buildRecommendationExplanation(
  job: RecommendationCandidateRow,
  evaluation: MatchV2Evaluation,
  options: { targetCompany: boolean; needsSponsorship: boolean; locale?: AppLocale },
): { reasons: string[]; gap: string | null } {
  const locale: AppLocale = options.locale ?? 'en';
  const reasons: string[] = [];

  if (evaluation.roleRelation === 'alias') {
    reasons.push(pickLocale(locale, {
      en: 'Role directly matches your target position',
      'zh-TW': '職位方向與目標職位直接匹配',
      'zh-CN': '岗位方向与目标职位直接匹配',
    }));
  } else if (evaluation.roleRelation === 'family') {
    reasons.push(pickLocale(locale, {
      en: 'Within your target job function',
      'zh-TW': '屬於你的目標職能大類',
      'zh-CN': '属于你的目标职能大类',
    }));
  }

  if (evaluation.skillHits.length > 0 && reasons.length < 2) {
    const shown = evaluation.skillHits.slice(0, 3).join(locale === 'en' ? ', ' : '、');
    reasons.push(pickLocale(locale, {
      en: `Matches resume skills: ${shown}`,
      'zh-TW': `命中履歷技能：${shown}`,
      'zh-CN': `命中简历技能：${shown}`,
    }));
  }

  if (reasons.length < 2) {
    if (evaluation.track === 'campus') {
      reasons.push(pickLocale(locale, {
        en: 'Open to new grads / campus hires',
        'zh-TW': '明確面向校招 / 應屆生',
        'zh-CN': '明确面向校招 / 应届生',
      }));
    } else if (evaluation.track === 'internship') {
      reasons.push(pickLocale(locale, {
        en: 'Open to interns',
        'zh-TW': '明確面向實習生',
        'zh-CN': '明确面向实习生',
      }));
    } else if (evaluation.experienceBand === 'in' || evaluation.experienceBand === 'below') {
      reasons.push(pickLocale(locale, {
        en: 'Experience requirement fits your resume stage',
        'zh-TW': '經驗年限與履歷階段一致',
        'zh-CN': '经验年限与简历阶段一致',
      }));
    }
  }

  if (reasons.length < 2 && options.targetCompany) {
    reasons.push(pickLocale(locale, {
      en: 'On your target company list',
      'zh-TW': '屬於你的目標公司',
      'zh-CN': '属于你的目标公司',
    }));
  }

  if (reasons.length < 2 && evaluation.ageDays !== null && evaluation.ageDays <= 7) {
    reasons.push(pickLocale(locale, {
      en: 'Posted within the last 7 days',
      'zh-TW': '近 7 天新發布',
      'zh-CN': '近 7 天新发布',
    }));
  }

  if (reasons.length === 0) {
    reasons.push(pickLocale(locale, {
      en: 'Meets location and level criteria',
      'zh-TW': '滿足地區與職級硬條件',
      'zh-CN': '满足地区与职级硬条件',
    }));
  }

  let gap: string | null = null;
  if (evaluation.experienceBand === 'above') {
    gap = pickLocale(locale, {
      en: 'Experience requirement is slightly above your background — highlight relevant projects',
      'zh-TW': '經驗年限要求略高於目前經歷，投遞建議突出相關專案',
      'zh-CN': '经验年限要求略高于当前经历，投递建议突出相关项目',
    });
  } else if (options.needsSponsorship && (job.sponsorship === 'unknown' || !job.sponsorship)) {
    gap = pickLocale(locale, {
      en: 'Visa sponsorship is not explicitly stated — verify employer history',
      'zh-TW': '職位未明示簽證支持，建議核對雇主歷史紀錄',
      'zh-CN': '岗位未明示签证支持，建议核对雇主历史记录',
    });
  } else if (evaluation.tier > 0 && evaluation.roleRelation !== 'alias' && evaluation.roleRelation !== 'family') {
    gap = pickLocale(locale, {
      en: 'Adjacent role direction — check core responsibilities before applying',
      'zh-TW': '職位方向偏相鄰領域，投遞前請核對核心職責',
      'zh-CN': '岗位方向偏相邻领域，投递前请核对核心职责',
    });
  } else if (evaluation.signals.skill === null) {
    gap = pickLocale(locale, {
      en: 'Posting does not list detailed skills — estimated from title and hard criteria',
      'zh-TW': '正文未列出具體技能細項，按標題與硬條件估算',
      'zh-CN': '正文未列出具体技能细项，按标题与硬条件估算',
    });
  }

  return { reasons: reasons.slice(0, 2), gap };
}

const GATE_TO_EXCLUSION: Record<NonNullable<MatchV2Evaluation['gate']['code']>, MatchExclusionReason> = {
  region: 'region',
  internship: 'internship',
  seniority: 'senior_title',
  experience: 'experience',
  sponsorship: 'sponsorship',
  job_type: 'job_type',
  role: 'role',
  stage: 'stage',
};

function normalizedKeyPart(value: unknown): string {
  return normalizeRoleText(value);
}

/**
 * Runs deterministic v2 scoring + diversity selection over candidate rows and
 * returns a Top-N list whose `display_score` is strictly non-increasing.
 */
export function rankRecommendationCandidates(
  candidates: RecommendationCandidateRow[],
  context: ScoreV2Context,
  options: { limit?: number; showScore?: boolean; locale?: AppLocale } = {},
): RankedRecommendationResult {
  const limit = Math.max(1, Math.min(RECOMMENDATION_TOP_LIMIT, options.limit ?? RECOMMENDATION_TOP_LIMIT));
  const showScore = options.showScore !== false;
  const locale: AppLocale = options.locale ?? 'en';
  const target = deriveTargetProfile(context);
  const exclusionCounts = emptyMatchExclusionCounts();

  interface EvaluatedCandidate {
    job: RecommendationCandidateRow;
    evaluation: MatchV2Evaluation;
    targetCompany: boolean;
  }

  const suitable: EvaluatedCandidate[] = [];
  for (const job of candidates) {
    const evaluation = evaluateMatchV2(job, context);
    if (evaluation.gate.blocked && evaluation.gate.code) {
      const reason = GATE_TO_EXCLUSION[evaluation.gate.code];
      exclusionCounts[reason] = (exclusionCounts[reason] || 0) + 1;
      continue;
    }
    const targetCompany = isTargetCompany(
      { company: job.company },
      target.targetCompanies,
    );
    suitable.push({ job, evaluation, targetCompany });
  }

  const byRankDesc = (left: EvaluatedCandidate, right: EvaluatedCandidate) => {
    const diff = right.evaluation.rankScore - left.evaluation.rankScore;
    if (diff !== 0) return diff;
    const createdDiff = String(right.job.created_at || '').localeCompare(String(left.job.created_at || ''));
    if (createdDiff !== 0) return createdDiff;
    return right.job.id - left.job.id;
  };
  suitable.sort(byRankDesc);

  // V2 diversity selection (companyCap=3 / target=4, non-target family cap, dedupe posting)
  const companyCounts = new Map<string, number>();
  const familyCounts = new Map<string, number>();
  const selectedPostings = new Set<string>();
  const selected: EvaluatedCandidate[] = [];
  const otherFamilyCap = familyCapFor(V2_DIVERSITY_POLICY, limit);

  const postingKey = (item: EvaluatedCandidate) =>
    `${normalizedKeyPart(item.job.company) || 'unknown'}|${normalizedKeyPart(item.job.title)}`;
  const companyKey = (item: EvaluatedCandidate) => normalizedKeyPart(item.job.company) || 'unknown';
  const companyCapOf = (item: EvaluatedCandidate) =>
    item.targetCompany ? V2_DIVERSITY_POLICY.targetCompanyCap : V2_DIVERSITY_POLICY.companyCap;
  const familyCapOf = (item: EvaluatedCandidate) => {
    const fam = roleFamilyOfTitle(item.job.title || '');
    return target.targetFamilies.has(fam) ? Number.POSITIVE_INFINITY : otherFamilyCap;
  };

  const tryAdd = (item: EvaluatedCandidate, enforceCompany: boolean, enforceFamily: boolean): boolean => {
    if (selected.length >= limit) return false;
    const pKey = postingKey(item);
    if (selectedPostings.has(pKey)) return false;
    const cKey = companyKey(item);
    const fam = roleFamilyOfTitle(item.job.title || '');
    if (enforceCompany && (companyCounts.get(cKey) || 0) >= companyCapOf(item)) return false;
    if (enforceFamily && (familyCounts.get(fam) || 0) >= familyCapOf(item)) return false;
    selected.push(item);
    selectedPostings.add(pKey);
    companyCounts.set(cKey, (companyCounts.get(cKey) || 0) + 1);
    familyCounts.set(fam, (familyCounts.get(fam) || 0) + 1);
    return true;
  };

  for (const item of suitable) {
    if (selected.length >= limit) break;
    tryAdd(item, true, true);
  }
  if (selected.length < limit) {
    for (const item of suitable) {
      if (selected.length >= limit) break;
      tryAdd(item, true, false);
    }
  }
  if (selected.length < limit) {
    for (const item of suitable) {
      if (selected.length >= limit) break;
      tryAdd(item, false, false);
    }
  }

  // Re-sort the diverse Top-N strictly by rankScore so display_score can NEVER invert order.
  selected.sort(byRankDesc);

  let prevScore = 100;
  const items: CachedRecommendationEntry[] = selected.map((item, idx) => {
    const rawScore = computeRecommendationDisplayScore(item.evaluation);
    const monotoneScore = Math.min(prevScore, rawScore);
    prevScore = monotoneScore;
    const { reasons, gap } = buildRecommendationExplanation(item.job, item.evaluation, {
      targetCompany: item.targetCompany,
      needsSponsorship: target.needsSponsorship,
      locale,
    });
    return {
      job_id: item.job.id,
      rank: idx + 1,
      display_score: showScore ? monotoneScore : null,
      tier: item.evaluation.tier,
      rank_score: Math.round(item.evaluation.rankScore * 100) / 100,
      reasons,
      gap,
    };
  });

  return {
    items,
    retrievedCount: candidates.length,
    suitableCount: suitable.length,
    exclusionCounts,
  };
}

/**
 * Filter cached recommendation entries against live active jobs and preserve
 * exact rank order with re-numbered 1..k display ranks (zero dead jobs).
 */
export function filterActiveCachedEntries<T extends { id: number; is_active?: boolean | null; is_closed?: boolean | null }>(
  entries: CachedRecommendationEntry[],
  liveJobsById: Map<number, T>,
  showScore: boolean,
): Array<{ entry: CachedRecommendationEntry; job: T }> {
  const result: Array<{ entry: CachedRecommendationEntry; job: T }> = [];
  let prevScore = 100;
  for (const entry of entries) {
    const live = liveJobsById.get(entry.job_id);
    if (!live) continue;
    if (live.is_active === false || live.is_closed === true) continue;
    let displayScore: number | null = null;
    if (showScore && typeof entry.display_score === 'number') {
      displayScore = Math.min(prevScore, entry.display_score);
      prevScore = displayScore;
    }
    result.push({
      entry: {
        ...entry,
        rank: result.length + 1,
        display_score: displayScore,
      },
      job: live,
    });
  }
  return result;
}
