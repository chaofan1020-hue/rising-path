/**
 * R-4b · Deterministic single-job evaluation aligned 1:1 with R-2b recommendations.
 *
 * Ensures the score shown in the job detail drawer (`GET /api/ai/match?jobId=...`)
 * uses the exact same v2 gate, signal, display-score and explanation formula as
 * `GET /api/jobs/recommendations` — zero LLM, zero credits, zero conflicting scores.
 */
import {
  deriveTargetProfile,
  evaluateMatchV2,
  projectLegacyBreakdown,
  type MatchGateCode,
  type ScoreV2Context,
} from '@/lib/ai-match-scoring-v2';
import { isTargetCompany } from '@/lib/ai-match-features';
import {
  RECOMMENDATION_SCORE_VERSION,
  buildRecommendationExplanation,
  computeRecommendationDisplayScore,
  recommendationDisclaimer,
  type RecommendationCandidateRow,
} from '@/lib/job-recommendations';
import { pickLocale, type AppLocale } from '@/lib/request-locale';

export interface SingleJobMatchV2Result {
  job_id: number;
  job_title: string;
  company: string;
  match_score: number;
  score_breakdown: {
    ats: number;
    keywords: number;
    experience: number;
    evidence: number;
    region: number;
    profile_fit: number;
  };
  match_reason: string;
  evidence: string[];
  key_gaps: string[];
  suggestions: string;
  recommendation_type: 'apply_now' | 'improve_then_apply' | 'low_priority';
  eligibility: 'eligible' | 'blocked';
  gate_code: MatchGateCode | null;
  confidence: number;
  score_version: string;
  scoring_mode: 'deterministic_v2';
  disclaimer: string;
  resume_profile_version: number;
}

const GATE_BLOCK_REASONS: Record<MatchGateCode, { en: string; 'zh-TW': string; 'zh-CN': string }> = {
  region: {
    en: 'The job location does not match your target regions',
    'zh-TW': '職位所在地區與履歷目標地區不一致',
    'zh-CN': '岗位所在地区与简历目标地区不一致',
  },
  internship: {
    en: 'This is an internship role and does not match your current career stage',
    'zh-TW': '此職位為實習職位，與目前求職階段不符',
    'zh-CN': '该岗位为实习岗位，与当前求职阶段不符',
  },
  seniority: {
    en: 'The seniority level (e.g. Senior / Staff / Manager) is above your current stage',
    'zh-TW': '職位職級（如 Senior / Staff / Manager）高於目前求職階段',
    'zh-CN': '岗位职级（如 Senior / Staff / Manager）高于当前求职阶段',
  },
  experience: {
    en: 'The minimum years of experience required exceeds your current background',
    'zh-TW': '職位明確要求的最低工作年限超出目前經歷上限',
    'zh-CN': '岗位明确要求的最低工作年限超出当前经历上限',
  },
  sponsorship: {
    en: 'The posting explicitly states it does not offer visa sponsorship',
    'zh-TW': '職位明示不支援簽證贊助（Sponsorship）',
    'zh-CN': '岗位明示不支持签证赞助（Sponsorship）',
  },
  job_type: {
    en: 'The employment type does not match your current career stage',
    'zh-TW': '職位用工類型（實習/校招/社招）與目前求職階段不匹配',
    'zh-CN': '岗位用工类型（实习/校招/社招）与当前求职阶段不匹配',
  },
  role: {
    en: 'The role function does not fall within your target role family',
    'zh-TW': '職位職能方向與你的目標職位不屬於同一核心詞族',
    'zh-CN': '岗位职能方向与你的目标岗位不属于同一核心词族',
  },
  stage: {
    en: 'The posting lacks level signals matching your current career stage',
    'zh-TW': '職位缺少與你目前求職階段匹配的職級證據',
    'zh-CN': '岗位缺少与你当前求职阶段匹配的职级证据',
  },
};

export function evaluateSingleJobMatchV2(
  job: RecommendationCandidateRow,
  context: ScoreV2Context,
  profileVersion: number,
  locale: AppLocale = 'en',
): SingleJobMatchV2Result {
  const target = deriveTargetProfile(context);
  const evaluation = evaluateMatchV2(job, context);
  const breakdown = projectLegacyBreakdown(job, evaluation);
  const disclaimer = recommendationDisclaimer(locale);
  const unknownTitle = pickLocale(locale, { en: 'Unknown role', 'zh-TW': '未知職位', 'zh-CN': '未知岗位' });
  const unknownCompany = pickLocale(locale, { en: 'Unknown company', 'zh-TW': '未知公司', 'zh-CN': '未知公司' });

  if (evaluation.gate.blocked && evaluation.gate.code) {
    const reason = pickLocale(locale, GATE_BLOCK_REASONS[evaluation.gate.code]);
    return {
      job_id: job.id,
      job_title: job.title || unknownTitle,
      company: job.company || unknownCompany,
      match_score: 0,
      score_breakdown: breakdown,
      match_reason: reason,
      evidence: [],
      key_gaps: [reason],
      suggestions: pickLocale(locale, {
        en: 'Focus first on openings that match your target region, level, and role direction.',
        'zh-TW': '建議優先關注符合地區、職級與方向硬條件的職位。',
        'zh-CN': '建议优先关注符合地区、职级与方向硬条件的岗位。',
      }),
      recommendation_type: 'low_priority',
      eligibility: 'blocked',
      gate_code: evaluation.gate.code,
      confidence: evaluation.confidence,
      score_version: RECOMMENDATION_SCORE_VERSION,
      scoring_mode: 'deterministic_v2',
      disclaimer,
      resume_profile_version: profileVersion,
    };
  }

  const displayScore = computeRecommendationDisplayScore(evaluation);
  const targetCompany = isTargetCompany({ company: job.company }, target.targetCompanies);
  const { reasons, gap } = buildRecommendationExplanation(job, evaluation, {
    targetCompany,
    needsSponsorship: target.needsSponsorship,
    locale,
  });

  const recommendationType: SingleJobMatchV2Result['recommendation_type'] =
    displayScore >= 82 ? 'apply_now' : displayScore >= 60 ? 'improve_then_apply' : 'low_priority';

  return {
    job_id: job.id,
    job_title: job.title || unknownTitle,
    company: job.company || unknownCompany,
    match_score: displayScore,
    score_breakdown: breakdown,
    match_reason: reasons.join(locale === 'en' ? '; ' : '；'),
    evidence: reasons,
    key_gaps: gap ? [gap] : [],
    suggestions: gap || pickLocale(locale, {
      en: 'Core criteria align with your resume. Run an ATS diagnosis to fine-tune keywords before applying.',
      'zh-TW': '核心硬條件與履歷方向一致，可結合 ATS 診斷微調關鍵詞後投遞。',
      'zh-CN': '核心硬条件与简历方向一致，可结合 ATS 诊断微调关键词后投递。',
    }),
    recommendation_type: recommendationType,
    eligibility: 'eligible',
    gate_code: null,
    confidence: evaluation.confidence,
    score_version: RECOMMENDATION_SCORE_VERSION,
    scoring_mode: 'deterministic_v2',
    disclaimer,
    resume_profile_version: profileVersion,
  };
}
