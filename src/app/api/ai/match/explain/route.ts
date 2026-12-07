import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { createTextProviderClient } from '@/lib/ai/text-provider';
import { betaEntitlementResponse } from '@/lib/beta-entitlements';
import { creditResponse } from '@/lib/credits';
import { requireConfirmedResume } from '@/lib/resume-access';
import { parseRequestedJobIds, planMatchReport } from '@/lib/ai-match-batch';
import type { MatchExplanation } from '@/lib/ai-match-contract';
import { scoreMatchFeatures } from '@/lib/ai-match-features';
import { buildScoredMatch } from '@/lib/ai-match-scoring';
import type { MatchLocale } from '@/lib/ai-match-scoring';
import { jobReadTable } from '@/lib/job-read-source';
import type { ResumeProfile, UserSegmentation } from '@/lib/resume-types';
import {
  JOB_MATCH_FIELDS,
  MATCH_EXPLAIN_MAX_JOB_IDS,
  MATCH_EXPLAIN_RATE_LIMIT,
  MATCH_PROFILE_CONTEXT_MAX_CHARS,
  MATCH_RESUME_CONTEXT_MAX_CHARS,
  buildExplainPayload,
  cachedMatchExplanationMap,
  compactPromptText,
  generateMatchExplanations,
  isMatchJobOpen,
  pendingExplainIds,
  persistedMatchRows,
  requestLocale,
  type ExplainCandidateJob,
  type ExplainText,
} from '@/lib/ai-match-explain';

export const runtime = 'nodejs';
export const maxDuration = 120;

const NO_STORE = { 'Cache-Control': 'no-store' };

function noStoreJson(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function explainRateLimitMessage(locale: MatchLocale): string {
  if (locale === 'en') return 'Too many explanation requests. Please retry later.';
  if (locale === 'zh-TW') return '解釋請求過於頻繁，請稍後再試。';
  return '解释请求过于频繁，请稍后再试。';
}

function persistenceWarning(locale: MatchLocale): string {
  if (locale === 'en') return 'The explanation was generated but could not be saved to match history.';
  if (locale === 'zh-TW') return '解釋已生成，但暫未保存到匹配歷史。';
  return '解释已生成，但暂未保存到匹配历史。';
}

/**
 * POST /api/ai/match/explain
 *
 * Explains an explicit, small set of already-scored job ids, reusing the prompt,
 * schema, batching and billing wrapper of POST /api/ai/match. No retrieval and
 * no scoring search happen here: only the requested ids are read, and stored
 * explanations are returned without any model call.
 */
export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID();
  let stage = 'auth';
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      const unauthorized = unauthorizedResponse();
      unauthorized.headers.set('Cache-Control', 'no-store');
      return unauthorized;
    }

    stage = 'body';
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      body = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      return noStoreJson({ error: '请求体必须是 JSON', code: 'INVALID_BODY' }, 400);
    }

    const locale = requestLocale(body.locale || request.headers.get('accept-language')?.split(',')[0]?.trim());
    const refresh = body.refresh === true;
    const resumeId = positiveInteger(body.resumeId);
    if (resumeId === null) {
      return noStoreJson({ error: '简历 ID 必须有效', code: 'INVALID_RESUME_ID' }, 400);
    }
    const rawJobIds = body.jobIds ?? body.job_ids;
    if (rawJobIds === undefined || rawJobIds === null) {
      return noStoreJson({ error: 'jobIds 不能为空', code: 'MISSING_JOB_IDS' }, 400);
    }
    const requested = parseRequestedJobIds(rawJobIds, MATCH_EXPLAIN_MAX_JOB_IDS);
    if (requested.jobIds.length === 0) {
      return noStoreJson({
        error: 'jobIds 中没有可用的岗位 ID',
        code: 'INVALID_JOB_IDS',
        skipped_job_ids: requested.invalidIds,
      }, 400);
    }

    stage = 'rate_limit';
    const rateLimit = await consumeAuthRateLimit(
      `ai-match-explain:${auth.user.id}`,
      MATCH_EXPLAIN_RATE_LIMIT.limit,
      MATCH_EXPLAIN_RATE_LIMIT.windowSeconds,
      MATCH_EXPLAIN_RATE_LIMIT.blockSeconds,
    );
    if (!rateLimit.allowed) {
      const retryAfter = Math.max(rateLimit.retryAfterSeconds, 1);
      return noStoreJson(
        { error: explainRateLimitMessage(locale), retry_after_seconds: retryAfter },
        429,
        { 'Retry-After': String(retryAfter) },
      );
    }

    stage = 'resume';
    const resumeAccess = await requireConfirmedResume(auth.client, resumeId, auth.user.id);
    if (!resumeAccess.ok) {
      return noStoreJson({ error: resumeAccess.error }, resumeAccess.status);
    }
    const resume = resumeAccess.resume;
    const profileVersion = Number(resume.profile_version);
    const profile = (resume.profile || null) as ResumeProfile | null;
    const segmentation = (resume.segmentation || null) as UserSegmentation | null;
    const matchContext = { profile, segmentation, locale };

    // Only the requested ids are read — no retrieval, no candidate search, no run.
    stage = 'jobs';
    const { data: jobRows, error: jobError } = await auth.client
      .from(jobReadTable())
      .select(JOB_MATCH_FIELDS)
      .eq('is_active', true)
      .in('display_status', ['listed', 'enriched'])
      .in('id', requested.jobIds);
    if (jobError) throw new Error(`查询岗位失败: ${jobError.message}`);

    const jobsById = new Map((jobRows || []).map((row) => {
      const job = row as unknown as ExplainCandidateJob;
      return [Number(job.id), job] as const;
    }));
    const jobs = requested.jobIds
      .map((jobId) => jobsById.get(jobId))
      .filter((job): job is ExplainCandidateJob => Boolean(job) && isMatchJobOpen(job as ExplainCandidateJob));
    const jobIds = jobs.map((job) => job.id);
    const availableById = new Map(jobs.map((job) => [job.id, job] as const));

    // The prompt explains features the deterministic scorer already produced.
    const jobsWithFeatures = jobs.map((job) => {
      const features = scoreMatchFeatures(job, { profile, segmentation, locale });
      return { ...job, feature_score: features.score, feature_notes: features.notes };
    });
    const jobsForPrompt = new Map(jobsWithFeatures.map((job) => [job.id, job] as const));
    const scoredById = new Map(jobsWithFeatures.map((job) => [job.id, buildScoredMatch(job, matchContext)] as const));

    // Blocked rows are terminal (never explained) — same rule as the main report.
    const plan = planMatchReport([...scoredById.values()], {
      reportLimit: MATCH_EXPLAIN_MAX_JOB_IDS,
      explainLimit: MATCH_EXPLAIN_MAX_JOB_IDS,
      reportableOnly: false,
    });
    const blocked = new Set(plan.blocked.map((match) => match.job_id));

    const fallback = new Map<number, ExplainText>();
    for (const jobId of jobIds) {
      const match = scoredById.get(jobId);
      if (!match) continue;
      fallback.set(jobId, {
        match_reason: match.match_reason,
        evidence: match.evidence,
        key_gaps: match.key_gaps,
        suggestions: match.suggestions,
      });
    }

    // Same user + resume + profile version + job is the cache key the main route
    // writes; a stored explanation is returned as-is and never re-billed.
    stage = 'cache';
    let cached = new Map<number, ExplainText>();
    if (!refresh && jobIds.length > 0) {
      const { data: cachedRows, error: cacheError } = await auth.client
        .from('ai_matches')
        .select('job_id, match_reason, evidence, key_gaps, suggestions')
        .eq('user_id', auth.user.id)
        .eq('resume_id', resume.id)
        .eq('resume_profile_version', profileVersion)
        .in('job_id', jobIds);
      if (cacheError) throw new Error(`读取匹配缓存失败: ${cacheError.message}`);
      cached = cachedMatchExplanationMap((cachedRows || []) as Array<Record<string, unknown>>);
    }

    const pendingIds = pendingExplainIds(jobIds, {
      blocked,
      cached: new Set(cached.keys()),
      refresh,
    });
    const pendingJobs = pendingIds.flatMap((jobId) => {
      const job = jobsForPrompt.get(jobId);
      return job ? [job] : [];
    });

    let generated = new Map<number, MatchExplanation>();
    const attempted = new Set<number>();
    let batchCount = 0;
    let failedBatchCount = 0;
    let warning: string | null = null;

    if (pendingJobs.length > 0) {
      stage = 'model';
      const llmClient = createTextProviderClient({ requestHeaders: request.headers });
      const resumeContent = compactPromptText(
        resume.parsed_content || JSON.stringify(resume.user_info),
        MATCH_RESUME_CONTEXT_MAX_CHARS,
      );
      const profileContext = compactPromptText(
        JSON.stringify({ version: profileVersion, profile: resume.profile, segmentation: resume.segmentation }),
        MATCH_PROFILE_CONTEXT_MAX_CHARS,
      );
      const generation = await generateMatchExplanations(llmClient, pendingJobs, {
        userId: auth.user.id,
        resumeId: resume.id,
        jobId: null,
        phase: 'explain',
        locale,
        resumeContent,
        profileContext,
        segmentation,
        recommendationTypes: new Map([...scoredById.values()].map((match) => [match.job_id, match.recommendation_type] as const)),
        metadata: {
          retrieval_scope: 'explicit_job_ids',
          explain_entry: 'explain_api',
          resume_profile_version: profileVersion,
          requested_job_ids: jobIds,
          refresh,
        },
      }, { abortSignal: request.signal });
      generated = generation.explanations;
      batchCount = generation.batchCount;
      failedBatchCount = generation.failedBatchCount;
      for (const jobId of generation.attemptedJobIds) attempted.add(jobId);

      if (generated.size > 0) {
        stage = 'persistence';
        const explainedMatches = [...generated.entries()].flatMap(([jobId, explanation]) => {
          const job = availableById.get(jobId);
          if (!job) return [];
          return [buildScoredMatch(jobsForPrompt.get(jobId) || job, matchContext, explanation)];
        });
        const { error: insertError } = await auth.client
          .from('ai_matches')
          .upsert(persistedMatchRows(explainedMatches, resume.id, auth.user.id, profileVersion), {
            onConflict: 'user_id,resume_id,job_id,resume_profile_version',
          });
        if (insertError) {
          console.error('[AI match explain persistence failed]', { requestId, message: insertError.message });
          warning = persistenceWarning(locale);
        }
      }
    }

    const payload = buildExplainPayload({
      requestId,
      resumeProfileVersion: profileVersion,
      requestedJobIds: requested.jobIds,
      availableJobIds: jobIds,
      invalidJobIds: requested.invalidIds,
      fallback,
      cached,
      generated,
      attempted,
      blocked,
      batchCount,
      failedBatchCount,
      refresh,
      jobIdsTruncated: requested.truncated,
      persistenceWarning: warning,
    });
    return noStoreJson(payload);
  } catch (error) {
    console.error('[AI match explain failed]', {
      requestId,
      stage,
      error: error instanceof Error ? error.message : String(error),
    });
    const beta = betaEntitlementResponse(error);
    if (beta) {
      beta.headers.set('Cache-Control', 'no-store');
      return beta;
    }
    const credits = creditResponse(error);
    if (credits) {
      // Credit exhaustion is a payment problem for this endpoint (402), not a throttle.
      const creditBody = await credits.json().catch(() => ({ error: '积分不足' }));
      return noStoreJson(creditBody, 402);
    }
    const message = error instanceof Error ? error.message : '';
    if (message.includes('timed out') || message.includes('statement timeout')) {
      return noStoreJson({ error: '解释生成超时，请稍后重试' }, 504);
    }
    if (message.includes('未配置') || message.includes('配置无效')) {
      return noStoreJson({ error: message }, 503);
    }
    return noStoreJson({ error: '解释生成失败' }, 500);
  }
}
