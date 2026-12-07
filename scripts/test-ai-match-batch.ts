import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  MATCH_BATCH_IDEMPOTENCY_WINDOW_MS,
  MATCH_BATCH_MAX_JOB_IDS,
  MATCH_EXPLAIN_LIMIT_DEFAULT,
  MATCH_REPORT_LIMIT_MAX,
  MATCH_USER_RATE_LIMIT,
  buildBreakdownLabels,
  decorateReportMatches,
  isWithinBatchIdempotencyWindow,
  normalizeExplainLimit,
  normalizeReportLimit,
  parseRequestedJobIds,
  planMatchReport,
  resolveExplainStatus,
  sameJobIdSet,
  skippedJobIds,
} from '../src/lib/ai-match-batch';
import { MATCH_REPORT_LIMIT, normalizeMatchRunFilters, sameMatchRunFilters } from '../src/lib/ai-match-teaser';
import { MATCH_SCORE_VERSION, buildScoredMatch } from '../src/lib/ai-match-scoring';

const juniorProfile = {
  skills: ['Python', 'React'],
  internships: [{ company: 'Startup', role: 'Software Engineer Intern', months: 6 }],
  workExperience: [],
  education: [],
  projects: [],
  certificates: [],
  intention: { roles: ['Software Engineer'], locations: ['美国'], visaStatus: 'us_f1_opt' },
};

const context = {
  profile: juniorProfile,
  segmentation: { careerStage: 'junior' as const, regions: ['us' as const], majorMatch: 'aligned' as const },
  locale: 'zh-CN' as const,
};

function internJob(id: number) {
  return {
    id,
    title: 'Software Engineer Intern',
    company: `Company ${id}`,
    region: 'United States',
    direction: 'Engineering',
    job_type: '实习',
    sponsorship: 'yes' as const,
    requirements: 'Python React intern',
    description: 'New grad friendly intern role using Python',
  };
}

function seniorJob(id: number) {
  return {
    id,
    title: 'Staff Software Engineer',
    company: `Company ${id}`,
    region: 'United States',
    direction: 'Engineering',
    job_type: '社招',
    sponsorship: 'no' as const,
    experience_min_years: 6,
    requirements: 'Minimum 6 years of professional experience',
    description: 'Senior role owning platform services',
  };
}

function testBatchJobIdParsing() {
  const mixed = parseRequestedJobIds([12, '12', '7', 0, -3, 'abc', null, 9.5, '']);
  assert.deepEqual(mixed.jobIds, [12, 7]);
  assert.deepEqual(mixed.invalidIds, ['0', '-3', 'abc', '9.5']);
  assert.equal(mixed.truncated, false);

  const capped = parseRequestedJobIds(Array.from({ length: MATCH_BATCH_MAX_JOB_IDS + 6 }, (_, index) => index + 1));
  assert.equal(capped.jobIds.length, MATCH_BATCH_MAX_JOB_IDS);
  assert.equal(capped.truncated, true);

  assert.deepEqual(parseRequestedJobIds(undefined).jobIds, []);
  assert.deepEqual(parseRequestedJobIds([]).jobIds, []);
  assert.deepEqual(parseRequestedJobIds(15).jobIds, [15]);
}

function testBatchLimits() {
  assert.equal(normalizeReportLimit(undefined), MATCH_REPORT_LIMIT);
  assert.equal(normalizeReportLimit(undefined), 8);
  assert.equal(normalizeReportLimit(10), 10);
  assert.equal(normalizeReportLimit(999), MATCH_REPORT_LIMIT_MAX);
  assert.equal(normalizeReportLimit(0), 8);
  assert.equal(normalizeReportLimit('abc'), 8);

  assert.equal(normalizeExplainLimit(undefined, 8), MATCH_EXPLAIN_LIMIT_DEFAULT);
  assert.equal(normalizeExplainLimit(3, 10), 3);
  assert.equal(normalizeExplainLimit(undefined, 24), 8);
  assert.equal(normalizeExplainLimit(24, 4), 4);
  assert.equal(normalizeExplainLimit(-1, 10), 8);
}

function testSkippedJobIds() {
  assert.deepEqual(skippedJobIds([1, 2, 3], [1, 3]), [2]);
  assert.deepEqual(skippedJobIds([1], [1], ['abc']), ['abc']);
  assert.deepEqual(skippedJobIds([], [], []), []);
  assert.equal(sameJobIdSet([3, 1, 2], [1, 2, 3]), true);
  assert.equal(sameJobIdSet([1, 2], [1, 2, 3]), false);
}

function testIdempotencyWindow() {
  const now = Date.parse('2026-12-07T10:00:00.000Z');
  assert.equal(isWithinBatchIdempotencyWindow('2026-12-07T09:59:30.000Z', now), true);
  assert.equal(isWithinBatchIdempotencyWindow('2026-12-07T09:58:00.000Z', now), false);
  // A few seconds of app/database clock skew must not break idempotency.
  assert.equal(isWithinBatchIdempotencyWindow('2026-12-07T10:00:05.000Z', now), true);
  assert.equal(isWithinBatchIdempotencyWindow(null, now), false);
  assert.equal(MATCH_BATCH_IDEMPOTENCY_WINDOW_MS, 60_000);
}

function testExplainStatusSemantics() {
  assert.equal(resolveExplainStatus({ analysisSource: 'model', eligibilityStatus: 'eligible', attempted: false }), 'ready');
  assert.equal(resolveExplainStatus({ analysisSource: 'features', eligibilityStatus: 'blocked', attempted: true }), 'ready');
  assert.equal(resolveExplainStatus({ analysisSource: 'features', eligibilityStatus: 'eligible', attempted: false }), 'pending');
  assert.equal(resolveExplainStatus({ analysisSource: 'features', eligibilityStatus: 'eligible', attempted: true }), 'failed');
}

function testBreakdownLabels() {
  const zh = buildBreakdownLabels('zh-CN');
  assert.equal(zh.keywords, '关键词匹配');
  assert.equal(Object.keys(zh).length, 6);
  assert.equal(buildBreakdownLabels('en').keywords, 'Keyword match');
  assert.equal(buildBreakdownLabels('zh-TW').experience, '經驗匹配');
}

/** Acceptance: 10 requested ids in, 10 report rows out, blocked rows keep their reasons. */
function testTenJobIdsReturnTenRows() {
  const jobs = [
    internJob(101), internJob(102), internJob(103), internJob(104), internJob(105),
    internJob(106), internJob(107), internJob(108), internJob(109),
    seniorJob(110),
  ];
  const scored = jobs.map((job) => buildScoredMatch(job, context));
  assert.equal(scored.length, 10);

  const plan = planMatchReport(scored, { reportLimit: 10, explainLimit: 8, reportableOnly: false });
  assert.equal(plan.reported.length, 10);
  assert.equal(plan.explain.length, 8);
  assert.equal(plan.blocked.length, 1);
  assert.equal(plan.blocked[0]?.job_id, 110);
  assert.equal(plan.blocked[0]?.eligibility.status, 'blocked');
  assert.ok((plan.blocked[0]?.eligibility.reasons.length || 0) > 0, 'blocked rows must carry a reason');

  const explainedIds = new Set(plan.explain.map((match) => match.job_id));
  // Simulate the route applying model explanations to the first N rows.
  const simulated = plan.reported.map((match) => (
    explainedIds.has(match.job_id) ? { ...match, analysis_source: 'model' as const } : match
  ));
  const decorated = decorateReportMatches(simulated, {
    locale: 'zh-CN',
    attemptedJobIds: explainedIds,
  });
  assert.equal(decorated.length, 10);
  assert.equal(decorated.every((match) => match.score_version === MATCH_SCORE_VERSION), true);
  assert.equal(decorated.every((match) => match.breakdown_labels.keywords === '关键词匹配'), true);
  const blockedRow = decorated.find((match) => match.job_id === 110);
  assert.equal(blockedRow?.explain_status, 'ready');
  for (const match of decorated) {
    if (match.job_id === 110) continue;
    assert.equal(match.explain_status, explainedIds.has(match.job_id) ? 'ready' : 'pending');
  }
}

function testFailedExplanationIsReportedAsFailed() {
  const scored = [internJob(201), internJob(202)].map((job) => buildScoredMatch(job, context));
  const plan = planMatchReport(scored, { reportLimit: 8, explainLimit: 2, reportableOnly: false });
  const decorated = decorateReportMatches(plan.reported, {
    locale: 'zh-CN',
    attemptedJobIds: new Set(plan.explain.map((match) => match.job_id)),
  });
  assert.equal(decorated.every((match) => match.explain_status === 'failed'), true);
}

/** Acceptance: full-library discovery keeps dropping blocked/low-priority rows. */
function testLegacyFullLibraryBehaviourUnchanged() {
  const scored = [
    internJob(301),
    seniorJob(302),
  ].map((job) => buildScoredMatch(job, context));
  const plan = planMatchReport(scored, { reportLimit: 8, explainLimit: 8, reportableOnly: true });
  assert.deepEqual(plan.reported.map((match) => match.job_id), [301]);
  assert.equal(plan.reported.length, 1);
  assert.equal(plan.blocked.length, 0);
}

function testRunFiltersCarryJobIds() {
  const batchFilters = normalizeMatchRunFilters({
    regions: ['美国'],
    directions: [],
    job_types: ['实习'],
    sponsorship: 'any',
    job_ids: [9, 3, 9, 0, '7' as unknown as number],
  });
  assert.deepEqual(batchFilters.job_ids, [3, 7, 9]);
  assert.equal(sameMatchRunFilters(batchFilters, { ...batchFilters, job_ids: [3, 7, 9] }), true);
  assert.equal(sameMatchRunFilters(batchFilters, { ...batchFilters, job_ids: [3, 7] }), false);
  // A pre-batch run row (no job_ids field) still matches a full-library request.
  const legacyFilters = { regions: ['美国'], directions: [], job_types: ['实习' as const], sponsorship: 'any' as const };
  assert.equal(sameMatchRunFilters(legacyFilters, legacyFilters), true);
  assert.equal(normalizeMatchRunFilters(legacyFilters).job_ids?.length, 0);
}

/** Acceptance: the per-user throttle blocks the 11th request inside 60s. */
async function testUserRateLimit() {
  const previous = process.env.AUTH_DEV_RATE_LIMITS;
  process.env.AUTH_DEV_RATE_LIMITS = 'true';
  try {
    const { consumeAuthRateLimit } = await import('../src/lib/auth-security');
    const key = `ai-match:test-${Date.now()}-${Math.random()}`;
    let blocked = false;
    let retryAfterSeconds = 0;
    let allowedCount = 0;
    for (let index = 0; index < MATCH_USER_RATE_LIMIT.limit + 2; index += 1) {
      const result = await consumeAuthRateLimit(
        key,
        MATCH_USER_RATE_LIMIT.limit,
        MATCH_USER_RATE_LIMIT.windowSeconds,
        MATCH_USER_RATE_LIMIT.blockSeconds,
      );
      if (result.allowed) {
        allowedCount += 1;
        continue;
      }
      blocked = true;
      retryAfterSeconds = result.retryAfterSeconds;
      break;
    }
    assert.equal(allowedCount, MATCH_USER_RATE_LIMIT.limit);
    assert.equal(blocked, true);
    assert.ok(retryAfterSeconds > 0 && retryAfterSeconds <= MATCH_USER_RATE_LIMIT.blockSeconds);
  } finally {
    if (previous === undefined) delete process.env.AUTH_DEV_RATE_LIMITS;
    else process.env.AUTH_DEV_RATE_LIMITS = previous;
  }
}

testBatchJobIdParsing();
testBatchLimits();
testSkippedJobIds();
testIdempotencyWindow();
testExplainStatusSemantics();
testBreakdownLabels();
testTenJobIdsReturnTenRows();
testFailedExplanationIsReportedAsFailed();
testLegacyFullLibraryBehaviourUnchanged();
testRunFiltersCarryJobIds();
/**
 * Charging invariant: a repeated batch request is answered from the stored run
 * before any model call, and the route never reserves credits by itself.
 * Credits are only reserved inside consumeTrackedTextBatch (src/lib/ai-usage.ts),
 * so reaching that call is the only way this endpoint can charge.
 */
function testRestoreShortCircuitsBeforeAnyModelCall() {
  const source = readFileSync(join(process.cwd(), 'src/app/api/ai/match/route.ts'), 'utf8');
  const restoreBlock = source.lastIndexOf('if (matchedRun) {');
  // The model + credits seam moved into src/lib/ai-match-explain.ts, which is
  // also used by POST /api/ai/match/explain; the invariant is unchanged.
  const modelCall = source.indexOf('generateMatchExplanations(');
  assert.ok(restoreBlock > 0, 'POST restore short-circuit must exist');
  assert.ok(modelCall > restoreBlock, 'restore must be reached before any model/credit call');
  assert.doesNotMatch(source, /reserveCredits\s*\(/);
  assert.doesNotMatch(source, /settleCredits\s*\(/);
  assert.match(source, /restoreWindowCheck\(summary\.created_at\)/);
  assert.match(source, /isBatchRequest \? isWithinBatchIdempotencyWindow : isWithinRestoreWindow/);
  assert.match(source, /`ai-match:\$\{auth\.user\.id\}`/);
  assert.match(source, /cached: true,\s*restored: true/);
}

void testUserRateLimit()
  .then(() => {
    testRestoreShortCircuitsBeforeAnyModelCall();
    console.log('ai-match batch tests passed');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
