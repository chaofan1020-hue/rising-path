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
  RECOMMENDATION_DISCLAIMER,
  RECOMMENDATION_SCORE_VERSION,
  buildRecommendationExplanation,
  computeRecommendationDisplayScore,
  type RecommendationCandidateRow,
} from '@/lib/job-recommendations';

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

const GATE_BLOCK_REASONS: Record<MatchGateCode, string> = {
  region: '岗位所在地区与简历目标地区不一致',
  internship: '该岗位为实习岗位，与当前求职阶段不符',
  seniority: '岗位职级（如 Senior / Staff / Manager）高于当前求职阶段',
  experience: '岗位明确要求的最低工作年限超出当前经历上限',
  sponsorship: '岗位明示不支持签证赞助（Sponsorship）',
  job_type: '岗位用工类型（实习/校招/社招）与当前求职阶段不匹配',
  role: '岗位职能方向与你的目标岗位不属于同一核心词族',
  stage: '岗位缺少与你当前求职阶段匹配的职级证据',
};

export function evaluateSingleJobMatchV2(
  job: RecommendationCandidateRow,
  context: ScoreV2Context,
  profileVersion: number,
): SingleJobMatchV2Result {
  const target = deriveTargetProfile(context);
  const evaluation = evaluateMatchV2(job, context);
  const breakdown = projectLegacyBreakdown(job, evaluation);

  if (evaluation.gate.blocked && evaluation.gate.code) {
    const reason = GATE_BLOCK_REASONS[evaluation.gate.code];
    return {
      job_id: job.id,
      job_title: job.title || '未知岗位',
      company: job.company || '未知公司',
      match_score: 0,
      score_breakdown: breakdown,
      match_reason: reason,
      evidence: [],
      key_gaps: [reason],
      suggestions: '建议优先关注符合地区、职级与方向硬条件的岗位。',
      recommendation_type: 'low_priority',
      eligibility: 'blocked',
      gate_code: evaluation.gate.code,
      confidence: evaluation.confidence,
      score_version: RECOMMENDATION_SCORE_VERSION,
      scoring_mode: 'deterministic_v2',
      disclaimer: RECOMMENDATION_DISCLAIMER,
      resume_profile_version: profileVersion,
    };
  }

  const displayScore = computeRecommendationDisplayScore(evaluation);
  const targetCompany = isTargetCompany({ company: job.company }, target.targetCompanies);
  const { reasons, gap } = buildRecommendationExplanation(job, evaluation, {
    targetCompany,
    needsSponsorship: target.needsSponsorship,
  });

  const recommendationType: SingleJobMatchV2Result['recommendation_type'] =
    displayScore >= 82 ? 'apply_now' : displayScore >= 60 ? 'improve_then_apply' : 'low_priority';

  return {
    job_id: job.id,
    job_title: job.title || '未知岗位',
    company: job.company || '未知公司',
    match_score: displayScore,
    score_breakdown: breakdown,
    match_reason: reasons.join('；'),
    evidence: reasons,
    key_gaps: gap ? [gap] : [],
    suggestions: gap || '核心硬条件与简历方向一致，可结合 ATS 诊断微调关键词后投递。',
    recommendation_type: recommendationType,
    eligibility: 'eligible',
    gate_code: null,
    confidence: evaluation.confidence,
    score_version: RECOMMENDATION_SCORE_VERSION,
    scoring_mode: 'deterministic_v2',
    disclaimer: RECOMMENDATION_DISCLAIMER,
    resume_profile_version: profileVersion,
  };
}
