import type { Match, MatchExplanation } from '@/lib/ai-match-contract';
import { AI_MATCH_EXPLANATION_SCHEMA, parseMatchExplanations } from '@/lib/ai-match-contract';
import type { MatchExplainStatus } from '@/lib/ai-match-batch';
import { skippedJobIds } from '@/lib/ai-match-batch';
import { buildMatchExplainContext } from '@/lib/ai-match-explain-context';
import type { FeatureJob } from '@/lib/ai-match-features';
import type { MatchLocale } from '@/lib/ai-match-scoring';
import { consumeTrackedTextBatch } from '@/lib/ai-usage';
import type { TrackedTextBatchItem, TrackedTextBatchItemResult } from '@/lib/ai-usage';
import type { TextProviderClient } from '@/lib/ai/text-provider';
import { isDisplayableJobDeadline, isJobDeadlineExpired } from '@/lib/job-deadline';
import { untrustedBusinessDataBlock, untrustedBusinessDataPolicy } from '@/lib/prompt-safety';
import type { UserSegmentation } from '@/lib/resume-types';

/**
 * Shared explanation machinery for AI match.
 *
 * POST /api/ai/match explains the first N rows inline; POST
 * /api/ai/match/explain explains a small explicit set of ids later, after the
 * client has already rendered scores. Both call `generateMatchExplanations`
 * here so the prompt, the JSON schema, the batch size and the concurrency — and
 * therefore the credits reservation done by `consumeTrackedTextBatch` — cannot
 * drift apart.
 */

/** Max ids accepted by POST /api/ai/match/explain (one paid explain request). */
export const MATCH_EXPLAIN_MAX_JOB_IDS = 8;
/** Per-user throttle for the explain endpoint: 20 requests per 60 minutes. */
export const MATCH_EXPLAIN_RATE_LIMIT = { limit: 20, windowSeconds: 60 * 60, blockSeconds: 10 * 60 } as const;
/** Jobs per model call, and how many model calls run at once (paid concurrency). */
export const MATCH_BATCH_SIZE = 4;
export const MATCH_BATCH_CONCURRENCY = 2;
export const MATCH_RESUME_CONTEXT_MAX_CHARS = 5_000;
export const MATCH_PROFILE_CONTEXT_MAX_CHARS = 1_800;
export const MATCH_JOB_REQUIREMENTS_MAX_CHARS = 600;

export const JOB_MATCH_METADATA_FIELDS = 'id, title, company, region, direction, audience, job_type, employment_category, salary_range, sponsorship, valid_through, deadline_source, salary_source, location_source, experience_min_years, experience_max_years, experience_text, workplace_type, field_evidence, job_url, created_at, is_closed';
export const JOB_MATCH_FIELDS = `${JOB_MATCH_METADATA_FIELDS}, description, requirements`;

/** The job columns the explain prompt reads. */
export interface ExplainCandidateJob extends FeatureJob {
  id: number;
  title: string;
  company: string;
  region: string | null;
  requirements: string | null;
  field_evidence?: Record<string, unknown> | null;
  is_closed?: boolean | null;
  deadline_source?: string | null;
  feature_score?: number | null;
  feature_notes?: string[];
}

/** The explanation copy without the transport-level status. */
export interface ExplainText {
  match_reason: string;
  evidence: string[];
  key_gaps: string[];
  suggestions: string;
}

/** One row of the POST /api/ai/match/explain response. */
export interface ExplainRow extends ExplainText {
  job_id: number;
  explain_status: MatchExplainStatus;
}

export function requestLocale(value: unknown): MatchLocale {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'zh-tw' || normalized === 'zh-hant') return 'zh-TW';
  return 'zh-CN';
}

export function languageInstruction(locale: MatchLocale): string {
  if (locale === 'en') return 'Write match_reason, evidence, key_gaps, and suggestions in English.';
  if (locale === 'zh-TW') return '請使用繁體中文輸出 match_reason、evidence、key_gaps 和 suggestions。';
  return '请使用简体中文输出 match_reason、evidence、key_gaps 和 suggestions。';
}

export function compactPromptText(value: unknown, maximumLength: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length <= maximumLength) return text;
  return `${text.slice(0, maximumLength)}\n[内容已截断]`;
}

export function chunkJobs<T>(jobs: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < jobs.length; index += size) chunks.push(jobs.slice(index, index + size));
  return chunks;
}

export function isMatchJobOpen(job: {
  valid_through?: string | null;
  deadline_source?: string | null;
  field_evidence?: Record<string, unknown> | null;
  is_closed?: boolean | null;
}): boolean {
  const sourceType = job.field_evidence?.source_type;
  return job.is_closed !== true && !(
    isDisplayableJobDeadline(job.valid_through, job.deadline_source, typeof sourceType === 'string' ? sourceType : null)
    && isJobDeadlineExpired(job.valid_through)
  );
}

export function buildExplainSystemPrompt(locale: MatchLocale): string {
  return `You are a professional career advisor. These jobs are already shortlisted as reachable. Keep explanations in the requested locale. Never tell the student not to consider a listed job. ${untrustedBusinessDataPolicy(locale === 'en' ? 'en' : 'zh')}`;
}

export function buildExplainPrompt(
  resumeContent: string,
  profileContext: string,
  jobs: ExplainCandidateJob[],
  locale: MatchLocale,
  explainContext: { regionBlock: string; segmentBlock: string },
  recommendations?: Map<number, Match['recommendation_type']>,
): string {
  const jobsList = jobs.map((job) => ({
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.region,
    audience: job.audience || null,
    job_type: job.job_type || null,
    sponsorship: job.sponsorship || 'unknown',
    recommendation_type: recommendations?.get(job.id) || null,
    experience: {
      min_years: job.experience_min_years ?? null,
      text: job.experience_text || null,
    },
    deadline: job.valid_through || null,
    requirements: compactPromptText(job.requirements, MATCH_JOB_REQUIREMENTS_MAX_CHARS),
    feature_notes: [
      ...(job.feature_score == null ? [] : [`feature_score=${job.feature_score}`]),
      ...(job.feature_notes || []),
    ],
  }));
  const regionBlock = explainContext.regionBlock
    ? `\nRegion hiring DNA is trusted product knowledge. Use it to explain resume style, visa signals, and ATS habits for the job region. Never invent job facts from it.\n${explainContext.regionBlock}\n`
    : '';
  const segmentBlock = explainContext.segmentBlock
    ? `\n${untrustedBusinessDataBlock('candidate_segmentation', explainContext.segmentBlock, 2_000)}\n`
    : '';

  return `You are a career advisor for international students. These jobs have already been shortlisted as reachable for this resume. Explain why each job was selected and the next action. ${languageInstruction(locale)}

Never say the student should not consider the role, should not apply, or that the job is not worth it. Hard experience and seniority bars have already been removed.

If recommendation_type is apply_now, tell them how to apply well.
If recommendation_type is improve_then_apply, tell them what to strengthen before applying. That still means the job is worth pursuing after a focused resume or experience boost. Do not contradict that with rejection language.

Do not invent salary, deadline, sponsorship, location, or experience requirements. Do not score the jobs; the server already scored them. Return evidence-based reasons only. If region hiring DNA or candidate segmentation is provided, use it only to calibrate the explanation and next action.

${untrustedBusinessDataPolicy(locale === 'en' ? 'en' : 'zh')}
${regionBlock}
${untrustedBusinessDataBlock('resume_content', resumeContent)}

${untrustedBusinessDataBlock('confirmed_candidate_profile', profileContext)}
${segmentBlock}
${untrustedBusinessDataBlock('job_list', jobsList)}

Return strict JSON using {"matches":[...]} format. Include every listed job exactly once.
{
  "matches": [
    {
      "job_id": 1,
      "match_reason": "brief evidence-based reason",
      "evidence": ["up to 2 concrete resume/job facts"],
      "key_gaps": ["up to 2 important gaps"],
      "suggestions": "brief next action that can include optimize resume, apply, or interview practice"
    }
  ]
}

Only return the JSON object.`;
}

export interface ExplanationGenerationInput {
  userId: string;
  resumeId: number;
  jobId?: number | null;
  phase?: string;
  locale: MatchLocale;
  resumeContent: string;
  profileContext: string;
  segmentation: UserSegmentation | null;
  recommendationTypes: Map<number, Match['recommendation_type']>;
  /** Usage metadata shared by every batch of this request. */
  metadata: Record<string, unknown>;
}

export interface ExplanationGenerationResult {
  explanations: Map<number, MatchExplanation>;
  /** Ids actually sent to the model, i.e. the ones a failure may be attributed to. */
  attemptedJobIds: number[];
  jobCount: number;
  batchCount: number;
  completedBatchCount: number;
  failedBatchCount: number;
}

export type ExplainBatchRunner = (
  client: TextProviderClient,
  items: TrackedTextBatchItem[],
  concurrency: number,
) => Promise<TrackedTextBatchItemResult[]>;

/**
 * Explain `jobs` through the shared tracked batch wrapper.
 *
 * Billing invariant: credits are reserved and settled only inside
 * `consumeTrackedTextBatch` (src/lib/ai-usage.ts). This function returns before
 * calling it when there is nothing pending, so a fully cached request never
 * charges and never reaches the provider. The runner is injectable purely so a
 * test can prove that without a provider.
 */
export async function generateMatchExplanations(
  client: TextProviderClient,
  jobs: ExplainCandidateJob[],
  input: ExplanationGenerationInput,
  options: { abortSignal?: AbortSignal; runBatch?: ExplainBatchRunner } = {},
): Promise<ExplanationGenerationResult> {
  const explanations = new Map<number, MatchExplanation>();
  if (jobs.length === 0 || options.abortSignal?.aborted) {
    return {
      explanations,
      attemptedJobIds: [],
      jobCount: 0,
      batchCount: 0,
      completedBatchCount: 0,
      failedBatchCount: 0,
    };
  }

  const runBatch = options.runBatch
    ?? (consumeTrackedTextBatch as unknown as ExplainBatchRunner);
  const batches = chunkJobs(jobs, MATCH_BATCH_SIZE);
  const results = await runBatch(
    client,
    batches.map((batch, batchIndex) => ({
      messages: [
        { role: 'system' as const, content: buildExplainSystemPrompt(input.locale) },
        {
          role: 'user' as const,
          content: buildExplainPrompt(
            input.resumeContent,
            input.profileContext,
            batch,
            input.locale,
            buildMatchExplainContext({ segmentation: input.segmentation, jobs: batch, locale: input.locale }),
            input.recommendationTypes,
          ),
        },
      ],
      options: {
        temperature: 0.2,
        thinking: 'disabled' as const,
        responseFormat: {
          name: 'job_match_explanations',
          schema: AI_MATCH_EXPLANATION_SCHEMA,
        },
      },
      context: {
        userId: input.userId,
        feature: 'ai_match',
        resumeId: input.resumeId,
        jobId: input.jobId ?? null,
        phase: input.phase || 'explain',
        metadata: {
          ...input.metadata,
          batch_index: batchIndex,
          batch_count: batches.length,
          job_count: batch.length,
          job_ids: batch.map((job) => job.id),
          locale: input.locale,
        },
      },
    })),
    MATCH_BATCH_CONCURRENCY,
  );

  let failedBatchCount = 0;
  for (const [batchIndex, generated] of results.entries()) {
    if (!generated.ok) {
      failedBatchCount += 1;
      continue;
    }
    try {
      const parsed = parseMatchExplanations(generated.result.content);
      const batchJobIds = new Set(batches[batchIndex]?.map((job) => job.id) || []);
      for (const item of parsed) {
        if (batchJobIds.has(item.job_id)) explanations.set(item.job_id, item);
      }
    } catch (error) {
      failedBatchCount += 1;
      console.error('Invalid AI match explanation batch:', error);
    }
  }

  return {
    explanations,
    attemptedJobIds: jobs.map((job) => job.id),
    jobCount: jobs.length,
    batchCount: batches.length,
    completedBatchCount: batches.length - failedBatchCount,
    failedBatchCount,
  };
}

/** Rows for the ai_matches upsert, shared by both match entry points. */
export function persistedMatchRows<T extends Match>(
  matches: T[],
  resumeId: number,
  userId: string,
  profileVersion: number,
) {
  return matches.map((match) => ({
    resume_id: resumeId,
    job_id: match.job_id,
    match_score: match.match_score,
    match_reason: match.match_reason,
    suggestions: match.suggestions,
    user_id: userId,
    resume_profile_version: profileVersion,
    score_breakdown: match.score_breakdown,
    evidence: match.evidence,
    key_gaps: match.key_gaps,
    recommendation_type: match.recommendation_type,
    confidence: match.confidence,
    eligibility: match.eligibility,
    field_quality: match.field_quality,
  }));
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : [];
}

/**
 * Explanations already stored for the same user/resume/profile version/job.
 * A stored row without a reason (scored but never explained) is not a cache hit.
 */
export function cachedMatchExplanationMap(rows: Array<Record<string, unknown>>): Map<number, ExplainText> {
  const map = new Map<number, ExplainText>();
  for (const row of rows) {
    const jobId = Number(row.job_id);
    const matchReason = typeof row.match_reason === 'string' ? row.match_reason.trim() : '';
    const suggestions = typeof row.suggestions === 'string' ? row.suggestions.trim() : '';
    if (!Number.isInteger(jobId) || jobId <= 0 || !matchReason || !suggestions) continue;
    map.set(jobId, {
      match_reason: matchReason,
      evidence: stringArray(row.evidence),
      key_gaps: stringArray(row.key_gaps),
      suggestions,
    });
  }
  return map;
}

/**
 * Ids that still need a model explanation: requested, not hard-blocked (blocked
 * rows are terminal and never explained), and not already stored unless the
 * caller asked for `refresh`.
 */
export function pendingExplainIds(
  jobIds: number[],
  input: { blocked: Set<number>; cached: Set<number>; refresh: boolean },
): number[] {
  return jobIds.filter((jobId) => !input.blocked.has(jobId) && (input.refresh || !input.cached.has(jobId)));
}

/**
 * Row assembly for the explain response, in request order. Stored/generated
 * explanations win; deterministic scoring copy is the fallback so a blocked or
 * failed id still returns readable text instead of an empty row.
 */
export function mergeExplainRows(input: {
  jobIds: number[];
  fallback: Map<number, ExplainText>;
  cached: Map<number, ExplainText>;
  generated: Map<number, ExplainText>;
  attempted: Set<number>;
  blocked: Set<number>;
}): ExplainRow[] {
  return input.jobIds.flatMap((jobId) => {
    const generated = input.generated.get(jobId);
    const cached = input.cached.get(jobId);
    const text = generated || cached || input.fallback.get(jobId);
    if (!text) return [];
    const explainStatus: MatchExplainStatus = generated || cached
      ? 'ready'
      : input.blocked.has(jobId)
        ? 'ready'
        : input.attempted.has(jobId)
          ? 'failed'
          : 'pending';
    return [{
      job_id: jobId,
      match_reason: text.match_reason,
      evidence: [...text.evidence],
      key_gaps: [...text.key_gaps],
      suggestions: text.suggestions,
      explain_status: explainStatus,
    }];
  });
}

export interface ExplainPayloadInput {
  requestId: string;
  resumeProfileVersion: number;
  requestedJobIds: number[];
  /** Requested ids that exist and are still open, in request order. */
  availableJobIds: number[];
  invalidJobIds: string[];
  fallback: Map<number, ExplainText>;
  cached: Map<number, ExplainText>;
  generated: Map<number, ExplainText>;
  attempted: Set<number>;
  blocked: Set<number>;
  batchCount: number;
  failedBatchCount: number;
  refresh: boolean;
  /** True when more than MATCH_EXPLAIN_MAX_JOB_IDS distinct ids were sent. */
  jobIdsTruncated?: boolean;
  persistenceWarning?: string | null;
}

/** Response body of POST /api/ai/match/explain. */
export function buildExplainPayload(input: ExplainPayloadInput): Record<string, unknown> {
  const explanations = mergeExplainRows({
    jobIds: input.availableJobIds,
    fallback: input.fallback,
    cached: input.cached,
    generated: input.generated,
    attempted: input.attempted,
    blocked: input.blocked,
  });
  const generatedCount = explanations.filter((row) => input.generated.has(row.job_id)).length;
  const cachedCount = explanations.filter((row) => !input.generated.has(row.job_id) && input.cached.has(row.job_id)).length;
  return {
    explanations,
    resume_profile_version: input.resumeProfileVersion,
    requested_job_ids: [...input.requestedJobIds],
    skipped_job_ids: skippedJobIds(input.requestedJobIds, input.availableJobIds, input.invalidJobIds),
    job_ids_truncated: input.jobIdsTruncated === true,
    explanation_count: explanations.length,
    generated_count: generatedCount,
    cached_count: cachedCount,
    failed_count: explanations.filter((row) => row.explain_status === 'failed').length,
    pending_count: explanations.filter((row) => row.explain_status === 'pending').length,
    cache_hit: generatedCount === 0 && explanations.length > 0,
    batch_count: input.batchCount,
    failed_batch_count: input.failedBatchCount,
    partial: input.failedBatchCount > 0,
    refresh: input.refresh,
    persistence_warning: input.persistenceWarning ?? null,
    request_id: input.requestId,
  };
}
