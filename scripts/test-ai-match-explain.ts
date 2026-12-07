import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SupabaseClient } from '@supabase/supabase-js';

import { parseRequestedJobIds } from '../src/lib/ai-match-batch';
import type { Match } from '../src/lib/ai-match-contract';
import type { TextProviderClient } from '../src/lib/ai/text-provider';
import type { UserSegmentation } from '../src/lib/resume-types';
import { requireConfirmedResume } from '../src/lib/resume-access';
import {
  MATCH_BATCH_CONCURRENCY,
  MATCH_EXPLAIN_MAX_JOB_IDS,
  MATCH_EXPLAIN_RATE_LIMIT,
  buildExplainPayload,
  cachedMatchExplanationMap,
  generateMatchExplanations,
  mergeExplainRows,
  pendingExplainIds,
  requestLocale,
  type ExplainCandidateJob,
  type ExplainText,
} from '../src/lib/ai-match-explain';

const EXPLAIN_ROUTE = join(process.cwd(), 'src/app/api/ai/match/explain/route.ts');
const MAIN_ROUTE = join(process.cwd(), 'src/app/api/ai/match/route.ts');
const EXPLAIN_LIB = join(process.cwd(), 'src/lib/ai-match-explain.ts');

function job(id: number): ExplainCandidateJob {
  return {
    id,
    title: 'Software Engineer Intern',
    company: `Company ${id}`,
    region: 'United States',
    direction: 'Engineering',
    job_type: '实习',
    sponsorship: 'yes',
    requirements: 'Python React intern',
    description: 'New grad friendly intern role using Python',
    valid_through: '2099-01-01',
  };
}

function text(reason: string): ExplainText {
  return {
    match_reason: reason,
    evidence: ['evidence'],
    key_gaps: ['gap'],
    suggestions: 'apply',
  };
}

/** Acceptance: 3 requested ids in, 3 explanation rows out (request order). */
function testThreeJobIdsReturnThreeRows() {
  const jobIds = [11, 12, 13];
  const fallback = new Map(jobIds.map((id) => [id, text(`fallback ${id}`)]));
  const pending = mergeExplainRows({
    jobIds,
    fallback,
    cached: new Map(),
    generated: new Map(),
    attempted: new Set(),
    blocked: new Set(),
  });
  assert.deepEqual(pending.map((row) => row.job_id), jobIds);
  assert.equal(pending.length, 3);
  assert.equal(pending.every((row) => row.explain_status === 'pending'), true);

  const generated = new Map(jobIds.map((id) => [id, text(`model ${id}`)]));
  const payload = buildExplainPayload({
    requestId: 'req-1',
    resumeProfileVersion: 4,
    requestedJobIds: jobIds,
    availableJobIds: jobIds,
    invalidJobIds: [],
    fallback,
    cached: new Map(),
    generated,
    attempted: new Set(jobIds),
    blocked: new Set(),
    batchCount: 1,
    failedBatchCount: 0,
    refresh: false,
  });
  const rows = payload.explanations as Array<{ job_id: number; match_reason: string; explain_status: string }>;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.job_id), jobIds);
  assert.equal(rows.every((row) => row.explain_status === 'ready'), true);
  assert.equal(rows[0].match_reason, 'model 11');
  assert.equal(payload.explanation_count, 3);
  assert.equal(payload.generated_count, 3);
  assert.equal(payload.cache_hit, false);
  assert.deepEqual(payload.skipped_job_ids, []);
}

/** Acceptance: stored explanations are served without any model/credit call. */
function testCachedExplanationsSkipModelCall() {
  const jobIds = [21, 22, 23];
  const cached = new Map<number, ExplainText>([[22, text('stored reason')]]);
  const pending = pendingExplainIds(jobIds, {
    blocked: new Set(),
    cached: new Set(cached.keys()),
    refresh: false,
  });
  assert.deepEqual(pending, [21, 23], 'a stored explanation must not be re-sent to the model');
  assert.deepEqual(
    pendingExplainIds(jobIds, { blocked: new Set(), cached: new Set(cached.keys()), refresh: true }),
    jobIds,
    'refresh must re-generate every requested id',
  );

  const payload = buildExplainPayload({
    requestId: 'req-2',
    resumeProfileVersion: 4,
    requestedJobIds: jobIds,
    availableJobIds: jobIds,
    invalidJobIds: [],
    fallback: new Map(jobIds.map((id) => [id, text(`fallback ${id}`)])),
    cached,
    generated: new Map(),
    attempted: new Set(),
    blocked: new Set(),
    batchCount: 0,
    failedBatchCount: 0,
    refresh: false,
  });
  const rows = payload.explanations as Array<{ job_id: number; explain_status: string }>;
  assert.equal(rows.length, 3);
  assert.equal(rows.find((row) => row.job_id === 22)?.explain_status, 'ready');
  assert.equal(payload.cached_count, 1);
  assert.equal(payload.generated_count, 0);

  // Cache parsing ignores a scored-but-never-explained row (empty reason).
  const parsed = cachedMatchExplanationMap([
    { job_id: 22, match_reason: 'stored reason', evidence: ['a'], key_gaps: [], suggestions: 'apply' },
    { job_id: 23, match_reason: '', evidence: [], key_gaps: [], suggestions: '' },
  ]);
  assert.deepEqual([...parsed.keys()], [22]);
}

/** Acceptance: invalid ids are filtered, not fatal. */
function testInvalidIdsAreFiltered() {
  const parsed = parseRequestedJobIds([31, '31', 'abc', 0, -4, 32.5, null, ''], MATCH_EXPLAIN_MAX_JOB_IDS);
  assert.deepEqual(parsed.jobIds, [31]);
  assert.deepEqual(parsed.invalidIds, ['abc', '0', '-4', '32.5']);

  const capped = parseRequestedJobIds(Array.from({ length: MATCH_EXPLAIN_MAX_JOB_IDS + 4 }, (_, index) => index + 1), MATCH_EXPLAIN_MAX_JOB_IDS);
  assert.equal(capped.jobIds.length, MATCH_EXPLAIN_MAX_JOB_IDS);
  assert.equal(capped.truncated, true);

  const payload = buildExplainPayload({
    requestId: 'req-3',
    resumeProfileVersion: 4,
    requestedJobIds: [31, 99],
    availableJobIds: [31],
    invalidJobIds: ['abc'],
    fallback: new Map([[31, text('ok')]]),
    cached: new Map(),
    generated: new Map(),
    attempted: new Set(),
    blocked: new Set(),
    batchCount: 0,
    failedBatchCount: 0,
    refresh: false,
    jobIdsTruncated: true,
  });
  assert.deepEqual(payload.skipped_job_ids, [99, 'abc']);
  assert.equal(payload.job_ids_truncated, true);
  assert.equal(payload.explanation_count, 1);
}

/** Acceptance: an unconfirmed profile is a 409 (and a missing resume a 404). */
async function testUnconfirmedProfileIs409() {
  const chain = (result: { data: unknown; error: unknown }) => {
    const builder = {
      from: () => builder,
      select: () => builder,
      eq: () => builder,
      single: async () => result,
    };
    return builder as unknown as SupabaseClient;
  };

  const unconfirmed = await requireConfirmedResume(
    chain({ data: { id: 5, processing_status: 'ready', segmentation_confirmed: false }, error: null }),
    5,
    'user-1',
  );
  assert.equal(unconfirmed.ok, false);
  if (!unconfirmed.ok) {
    assert.equal(unconfirmed.status, 409);
    assert.match(unconfirmed.error, /确认/);
  }

  const missing = await requireConfirmedResume(
    chain({ data: null, error: { message: 'not found' } }),
    404,
    'user-1',
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 404);

  const confirmed = await requireConfirmedResume(
    chain({
      data: {
        id: 5,
        processing_status: 'ready',
        segmentation_confirmed: true,
        profile: { skills: ['Python'] },
        segmentation: { careerStage: 'junior', regions: ['us'] },
        profile_version: 3,
      },
      error: null,
    }),
    5,
    'user-1',
  );
  assert.equal(confirmed.ok, true);

  const routeSource = readFileSync(EXPLAIN_ROUTE, 'utf8');
  assert.match(routeSource, /requireConfirmedResume\(auth\.client, resumeId, auth\.user\.id\)/);
  assert.match(routeSource, /return noStoreJson\(\{ error: resumeAccess\.error \}, resumeAccess\.status\)/);
}

type FakeRunnerCall = { items: unknown[]; concurrency: number; jobIds: number[] };

function fakeRunner(calls: FakeRunnerCall[], failingJobId?: number) {
  return async (
    _client: TextProviderClient,
    items: Array<{ context: { metadata?: Record<string, unknown> } }>,
    concurrency: number,
  ) => {
    calls.push({
      items,
      concurrency,
      jobIds: items.flatMap((item) => (item.context.metadata?.job_ids as number[] | undefined) || []),
    });
    return items.map((item) => {
      const ids = ((item.context.metadata?.job_ids as number[] | undefined) || [])
        .filter((id) => id !== failingJobId);
      if (ids.length === 0) return { ok: false as const, error: new Error('model failed') };
      return {
        ok: true as const,
        result: {
          content: JSON.stringify({
            matches: ids.map((id) => ({
              job_id: id,
              match_reason: `model reason ${id}`,
              evidence: ['e'],
              key_gaps: ['g'],
              suggestions: 'apply',
            })),
          }),
          usage: null,
          requestId: `fake-${ids[0]}`,
          ttfbMs: null,
          totalMs: 1,
        },
      };
    });
  };
}

function generationInput() {
  return {
    userId: 'user-1',
    resumeId: 5,
    jobId: null,
    phase: 'explain',
    locale: 'zh-CN' as const,
    resumeContent: 'resume text',
    profileContext: '{"version":3}',
    segmentation: { careerStage: 'junior', regions: ['us'] } as unknown as UserSegmentation,
    recommendationTypes: new Map<number, Match['recommendation_type']>(),
    metadata: { retrieval_scope: 'explicit_job_ids' },
  };
}

/**
 * Acceptance: billing only happens on a real model call. The credited call is
 * consumeTrackedTextBatch inside generateMatchExplanations, so the proof is:
 * an empty pending set never invokes the batch runner at all.
 */
async function testBillingOnlyOnRealGeneration() {
  const emptyCalls: FakeRunnerCall[] = [];
  const empty = await generateMatchExplanations(
    {} as TextProviderClient,
    [],
    generationInput(),
    { runBatch: fakeRunner(emptyCalls) },
  );
  assert.equal(emptyCalls.length, 0, 'nothing pending must not reach the provider (no credits)');
  assert.equal(empty.batchCount, 0);
  assert.equal(empty.explanations.size, 0);
  assert.deepEqual(empty.attemptedJobIds, []);

  const calls: FakeRunnerCall[] = [];
  const jobs = [41, 42, 43, 44, 45].map(job);
  const generated = await generateMatchExplanations(
    {} as TextProviderClient,
    jobs,
    generationInput(),
    { runBatch: fakeRunner(calls) },
  );
  assert.equal(calls.length, 1, 'the batch wrapper is invoked once per request, as before');
  assert.equal(calls[0].concurrency, MATCH_BATCH_CONCURRENCY);
  assert.equal(calls[0].items.length, 2, '5 jobs at batch size 4 = 2 model calls');
  assert.deepEqual(calls[0].jobIds, [41, 42, 43, 44, 45]);
  assert.equal(generated.explanations.size, 5);
  assert.equal(generated.batchCount, 2);
  assert.equal(generated.failedBatchCount, 0);
  assert.deepEqual(generated.attemptedJobIds, [41, 42, 43, 44, 45]);

  const routeSource = readFileSync(EXPLAIN_ROUTE, 'utf8');
  assert.match(routeSource, /if \(pendingJobs\.length > 0\) \{/);
  assert.doesNotMatch(routeSource, /reserveCredits\s*\(/);
  assert.doesNotMatch(routeSource, /settleCredits\s*\(/);
  assert.doesNotMatch(routeSource, /consumeTrackedTextBatch\s*\(/);

  const libSource = readFileSync(EXPLAIN_LIB, 'utf8');
  const earlyReturn = libSource.indexOf('if (jobs.length === 0 || options.abortSignal?.aborted)');
  const batchCall = libSource.indexOf('await runBatch(');
  assert.ok(earlyReturn > 0 && batchCall > earlyReturn, 'the batch runner must be unreachable with nothing pending');
  assert.match(libSource, /MATCH_BATCH_CONCURRENCY/);
  assert.match(libSource, /consumeTrackedTextBatch/);
}

/** A failed batch is reported per row, not as a silent empty string. */
async function testFailedBatchRows() {
  const calls: FakeRunnerCall[] = [];
  const jobs = [51, 52].map(job);
  const generated = await generateMatchExplanations(
    {} as TextProviderClient,
    jobs,
    generationInput(),
    { runBatch: fakeRunner(calls, 51) },
  );
  assert.equal(generated.explanations.size, 1);
  assert.equal(generated.failedBatchCount, 0, 'a partially answered batch still parses');

  const rows = mergeExplainRows({
    jobIds: [51, 52],
    fallback: new Map([51, 52].map((id) => [id, text(`fallback ${id}`)])),
    cached: new Map(),
    generated: generated.explanations,
    attempted: new Set(generated.attemptedJobIds),
    blocked: new Set(),
  });
  assert.equal(rows.find((row) => row.job_id === 51)?.explain_status, 'failed');
  assert.equal(rows.find((row) => row.job_id === 52)?.explain_status, 'ready');
  assert.equal(rows.find((row) => row.job_id === 51)?.match_reason, 'fallback 51');
}

/** Blocked rows are terminal: reported with reasons, never sent to the model. */
function testBlockedRowsAreNotExplained() {
  const jobIds = [61, 62];
  const pending = pendingExplainIds(jobIds, { blocked: new Set([62]), cached: new Set(), refresh: false });
  assert.deepEqual(pending, [61]);
  const rows = mergeExplainRows({
    jobIds,
    fallback: new Map(jobIds.map((id) => [id, text(`fallback ${id}`)])),
    cached: new Map(),
    generated: new Map(),
    attempted: new Set([61]),
    blocked: new Set([62]),
  });
  assert.equal(rows.find((row) => row.job_id === 62)?.explain_status, 'ready');
  assert.equal(rows.find((row) => row.job_id === 61)?.explain_status, 'failed');
}

/** Acceptance: the explain endpoint is throttled at 20 requests / 60 minutes. */
async function testExplainRateLimit() {
  const previous = process.env.AUTH_DEV_RATE_LIMITS;
  process.env.AUTH_DEV_RATE_LIMITS = 'true';
  try {
    const { consumeAuthRateLimit } = await import('../src/lib/auth-security');
    const key = `ai-match-explain:test-${Date.now()}-${Math.random()}`;
    let allowedCount = 0;
    let blockedAfter = 0;
    let retryAfterSeconds = 0;
    for (let index = 0; index < MATCH_EXPLAIN_RATE_LIMIT.limit + 3; index += 1) {
      const result = await consumeAuthRateLimit(
        key,
        MATCH_EXPLAIN_RATE_LIMIT.limit,
        MATCH_EXPLAIN_RATE_LIMIT.windowSeconds,
        MATCH_EXPLAIN_RATE_LIMIT.blockSeconds,
      );
      if (result.allowed) {
        allowedCount += 1;
        continue;
      }
      if (blockedAfter === 0) {
        blockedAfter = index + 1;
        retryAfterSeconds = result.retryAfterSeconds;
      }
    }
    assert.equal(MATCH_EXPLAIN_RATE_LIMIT.limit, 20);
    assert.equal(MATCH_EXPLAIN_RATE_LIMIT.windowSeconds, 3600);
    assert.equal(allowedCount, 20);
    assert.equal(blockedAfter, 21);
    assert.ok(retryAfterSeconds > 0 && retryAfterSeconds <= MATCH_EXPLAIN_RATE_LIMIT.blockSeconds);
  } finally {
    if (previous === undefined) delete process.env.AUTH_DEV_RATE_LIMITS;
    else process.env.AUTH_DEV_RATE_LIMITS = previous;
  }

  const routeSource = readFileSync(EXPLAIN_ROUTE, 'utf8');
  assert.match(routeSource, /`ai-match-explain:\$\{auth\.user\.id\}`/);
  assert.match(routeSource, /MATCH_EXPLAIN_RATE_LIMIT\.limit/);
  assert.match(routeSource, /status.*?429/s);
}

/** Contract/header checks that cannot be observed without a live server. */
function testEndpointContract() {
  const routeSource = readFileSync(EXPLAIN_ROUTE, 'utf8');
  assert.match(routeSource, /Cache-Control': 'no-store'/);
  assert.match(routeSource, /noStoreJson\(/);
  assert.match(routeSource, /noStoreJson\(creditBody, 402\)/);
  assert.match(routeSource, /504/);
  assert.match(routeSource, /explainRateLimitMessage\(locale\)[\s\S]*?429,/);
  assert.match(routeSource, /positiveInteger\(body\.resumeId\)/);
  assert.match(routeSource, /MATCH_EXPLAIN_MAX_JOB_IDS/);
  assert.match(routeSource, /\.from\('ai_matches'\)[\s\S]*?\.in\('job_id', jobIds\)/);
  assert.doesNotMatch(routeSource, /search_ai_match_candidates/, 'the explain endpoint must not re-run retrieval');

  const mainSource = readFileSync(MAIN_ROUTE, 'utf8');
  assert.match(mainSource, /generateMatchExplanations\(llmClient, pendingExplain/);
  assert.match(mainSource, /from '@\/lib\/ai-match-explain'/);
  // The prompt must live in exactly one place.
  assert.doesNotMatch(mainSource, /You are a career advisor for international students/);

  assert.equal(requestLocale('en-US'), 'en');
  assert.equal(requestLocale('zh-TW'), 'zh-TW');
  assert.equal(requestLocale(undefined), 'zh-CN');
}

async function main() {
  testThreeJobIdsReturnThreeRows();
  testCachedExplanationsSkipModelCall();
  testInvalidIdsAreFiltered();
  await testUnconfirmedProfileIs409();
  await testBillingOnlyOnRealGeneration();
  await testFailedBatchRows();
  testBlockedRowsAreNotExplained();
  await testExplainRateLimit();
  testEndpointContract();
  console.log('ai-match explain tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
