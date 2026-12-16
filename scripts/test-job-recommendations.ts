/**
 * R-2b unit tests & 6000-candidate ranking latency check.
 *
 * Run:
 *   pnpm exec tsx scripts/test-job-recommendations.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  RECOMMENDATION_CACHE_TTL_MS,
  RECOMMENDATION_DISCLAIMER,
  RECOMMENDATION_SCORE_VERSION,
  buildRecommendationCacheKey,
  computeRecommendationDisplayScore,
  filterActiveCachedEntries,
  isCacheFresh,
  isMarketAllowedForRecommendations,
  jobRecommendationsEnabled,
  rankRecommendationCandidates,
  shouldShowScoreForMarkets,
  type RecommendationCandidateRow,
} from '../src/lib/job-recommendations';
import type { ResumeProfile, UserSegmentation } from '../src/lib/resume-types';

function testFeatureFlagsAndMarketWhitelist(): void {
  // Default off for safe rollout
  assert.equal(jobRecommendationsEnabled({}), false);
  assert.equal(jobRecommendationsEnabled({ JOBS_RECOMMENDATIONS_ENABLED: '1' }), true);
  assert.equal(jobRecommendationsEnabled({ JOBS_RECOMMENDATIONS_ENABLED: 'true' }), true);
  assert.equal(jobRecommendationsEnabled({ JOBS_RECOMMENDATIONS_ENABLED: 'false' }), false);

  // Default whitelist excludes china until CN passes quality gate
  assert.equal(isMarketAllowedForRecommendations(['us'], {}), true);
  assert.equal(isMarketAllowedForRecommendations(['uk'], {}), true);
  assert.equal(isMarketAllowedForRecommendations(['sg'], {}), true);
  assert.equal(isMarketAllowedForRecommendations(['china'], {}), false);
  assert.equal(isMarketAllowedForRecommendations(['china'], { JOBS_RECOMMENDATIONS_MARKETS: 'us,china' }), true);
  assert.equal(isMarketAllowedForRecommendations(['china'], { JOBS_RECOMMENDATIONS_MARKETS: '*' }), true);

  // Score display whitelist can hide scores for a market while keeping recommendations on
  assert.equal(
    shouldShowScoreForMarkets(['china'], {
      JOBS_RECOMMENDATIONS_MARKETS: 'us,china',
      JOBS_RECOMMENDATIONS_SCORE_MARKETS: 'us,uk,sg',
    }),
    false,
  );
  assert.equal(
    shouldShowScoreForMarkets(['us'], {
      JOBS_RECOMMENDATIONS_MARKETS: 'us,china',
      JOBS_RECOMMENDATIONS_SCORE_MARKETS: 'us,uk,sg',
    }),
    true,
  );
}

function testCacheKeyInvalidationAndTtl(): void {
  const base = {
    resumeId: 12,
    profileVersion: 3,
    segmentation: { careerStage: 'senior', regions: ['us'], targetRole: 'Software Engineer', schoolTier: 1 },
    markets: ['us'],
  };
  const key1 = buildRecommendationCacheKey(base);
  const keySame = buildRecommendationCacheKey({
    ...base,
    segmentation: { targetRole: 'software engineer', regions: ['US'], careerStage: 'senior', schoolTier: 1 },
  });
  assert.equal(key1, keySame, 'cache key should be deterministic across ordering/case');

  // Version bump invalidates
  const keyVersion = buildRecommendationCacheKey({ ...base, profileVersion: 4 });
  assert.notEqual(key1, keyVersion);

  // Segmentation change invalidates
  const keySeg = buildRecommendationCacheKey({
    ...base,
    segmentation: { ...base.segmentation, careerStage: 'experienced' },
  });
  assert.notEqual(key1, keySeg);

  // Score version bump invalidates
  const keyScoreVer = buildRecommendationCacheKey({ ...base, scoreVersion: `${RECOMMENDATION_SCORE_VERSION}:next` });
  assert.notEqual(key1, keyScoreVer);

  // TTL freshness (6h)
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(isCacheFresh('2026-12-16T06:00:01Z', now, RECOMMENDATION_CACHE_TTL_MS), true);
  assert.equal(isCacheFresh('2026-12-16T06:00:00Z', now, RECOMMENDATION_CACHE_TTL_MS), false);
  assert.equal(isCacheFresh('2026-12-15T12:00:00Z', now, RECOMMENDATION_CACHE_TTL_MS), false);
}

function testDisplayScoreMonotonicityAndExplanation(): void {
  // Tier monotonicity: tier 0 > tier 1 > tier 2
  const t0Low = computeRecommendationDisplayScore({ tier: 0, rankScore: 400, gate: { blocked: false, code: null } });
  const t0High = computeRecommendationDisplayScore({ tier: 0, rankScore: 500.5, gate: { blocked: false, code: null } });
  const t1Low = computeRecommendationDisplayScore({ tier: 1, rankScore: 200, gate: { blocked: false, code: null } });
  const t1High = computeRecommendationDisplayScore({ tier: 1, rankScore: 300.5, gate: { blocked: false, code: null } });
  const t2High = computeRecommendationDisplayScore({ tier: 2, rankScore: 100.5, gate: { blocked: false, code: null } });
  assert.ok(t0High >= t0Low && t0Low > t1High && t1High >= t1Low && t1Low > t2High);

  const profiles = JSON.parse(
    readFileSync(join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json'), 'utf8'),
  ) as { profiles: Array<{ id: string; profile: ResumeProfile; segmentation: UserSegmentation }> };
  const p1 = profiles.profiles[0];

  const now = Date.parse('2026-12-16T00:00:00Z');
  // Create a mix including many jobs from one company so diversity cap & relaxation are exercised
  const candidates: RecommendationCandidateRow[] = [];
  for (let i = 1; i <= 50; i += 1) {
    candidates.push({
      id: 1000 + i,
      title: i % 5 === 0 ? `Backend Engineer New Grad #${i}` : `Software Engineer I #${i}`,
      company: i <= 10 ? 'Amazon' : `Company-${i % 12}`,
      region: 'Seattle, WA, United States',
      job_type: '校招',
      experience_min_years: i % 4 === 0 ? 1 : 0,
      sponsorship: i % 3 === 0 ? 'yes' : 'unknown',
      description: i % 2 === 0 ? 'TypeScript React Node.js PostgreSQL AWS Docker' : '',
      created_at: new Date(now - i * 3600 * 1000 * 6).toISOString(),
    });
  }
  // Add blocked non-software / senior / wrong-region jobs that must never enter Top30
  candidates.push(
    {
      id: 9001,
      title: 'Mechanical Engineer New Grad',
      company: 'HardwareCo',
      region: 'Austin, TX, United States',
      job_type: '校招',
      created_at: new Date(now).toISOString(),
    },
    {
      id: 9002,
      title: 'Staff Software Engineer',
      company: 'BigTech',
      region: 'Seattle, WA, United States',
      job_type: '社招',
      experience_min_years: 8,
      created_at: new Date(now).toISOString(),
    },
  );

  const ranked = rankRecommendationCandidates(
    candidates,
    { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
    { limit: 30, showScore: true },
  );

  assert.equal(ranked.items.length, 30);
  assert.ok(!ranked.items.some((item) => item.job_id === 9001 || item.job_id === 9002), 'blocked jobs excluded');

  // Strict monotonicity check: never an 88 after an 82
  for (let i = 1; i < ranked.items.length; i += 1) {
    const prev = ranked.items[i - 1];
    const curr = ranked.items[i];
    assert.equal(curr.rank, i + 1);
    assert.ok(
      (prev.display_score ?? 0) >= (curr.display_score ?? 0),
      `score inversion at rank ${i + 1}: ${prev.display_score} -> ${curr.display_score}`,
    );
    assert.ok(curr.reasons.length >= 1 && curr.reasons.length <= 2);
    for (const reason of curr.reasons) {
      assert.ok(!/AI\s*精准/i.test(reason), `copy must not claim AI 精准: ${reason}`);
    }
  }
  assert.ok(!/AI\s*精准/i.test(RECOMMENDATION_DISCLAIMER));

  // Hidden score mode (for markets without score approval)
  const hiddenScore = rankRecommendationCandidates(
    candidates,
    { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
    { limit: 10, showScore: false },
  );
  assert.equal(hiddenScore.items.every((item) => item.display_score === null), true);

  // Dead job filtering on cache hit
  const liveById = new Map<number, { id: number; is_active: boolean; is_closed: boolean }>();
  for (const item of ranked.items) {
    liveById.set(item.job_id, {
      id: item.job_id,
      is_active: item.rank !== 2,
      is_closed: item.rank === 5,
    });
  }
  // Remove rank 1 completely (deleted row)
  liveById.delete(ranked.items[0].job_id);
  const hydrated = filterActiveCachedEntries(ranked.items, liveById, true);
  assert.equal(hydrated.length, 27, '3 dead/inactive/closed jobs must be filtered out');
  for (let i = 0; i < hydrated.length; i += 1) {
    assert.equal(hydrated[i].entry.rank, i + 1);
    if (i > 0) {
      assert.ok((hydrated[i - 1].entry.display_score ?? 0) >= (hydrated[i].entry.display_score ?? 0));
    }
  }
}

function test6000CandidateLatencyAndNoCreditImport(): void {
  const routeSource = readFileSync(
    join(process.cwd(), 'src/app/api/jobs/recommendations/route.ts'),
    'utf8',
  );
  assert.ok(!routeSource.includes('consumeCredits'), 'recommendations route must not charge credits');
  assert.ok(!routeSource.includes('assertCreditsAvailable'), 'recommendations route must be free');
  assert.ok(!routeSource.includes('createTextProviderClient'), 'recommendations route must not call LLM');

  // Benchmark in-memory v2 scoring on 6000 synthetic candidates
  const profiles = JSON.parse(
    readFileSync(join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json'), 'utf8'),
  ) as { profiles: Array<{ id: string; profile: ResumeProfile; segmentation: UserSegmentation }> };
  const p1 = profiles.profiles[0];
  const now = Date.parse('2026-12-16T00:00:00Z');
  const pool: RecommendationCandidateRow[] = Array.from({ length: 6000 }, (_, i) => ({
    id: i + 1,
    title: i % 3 === 0 ? 'Software Engineer, New Grad' : i % 3 === 1 ? 'Mechanical Engineer' : 'Senior Staff Engineer',
    company: `Corp-${i % 180}`,
    region: i % 5 === 0 ? 'London, United Kingdom' : 'San Francisco, CA, United States',
    job_type: i % 3 === 0 ? '校招' : '社招',
    experience_min_years: i % 3 === 0 ? 0 : 6,
    sponsorship: 'unknown',
    created_at: new Date(now - i * 60_000).toISOString(),
  }));

  const t0 = performance.now();
  const res = rankRecommendationCandidates(
    pool,
    { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
    { limit: 30, showScore: true },
  );
  const elapsedMs = performance.now() - t0;
  assert.equal(res.items.length, 30);
  assert.ok(elapsedMs < 400, `in-memory 6000-row v2 ranking took ${elapsedMs.toFixed(1)}ms (expected < 400ms)`);
  console.log(`6000-row v2 ranking benchmark: ${elapsedMs.toFixed(1)}ms (retrieved=${res.retrievedCount}, suitable=${res.suitableCount}, top=${res.items.length})`);
}

testFeatureFlagsAndMarketWhitelist();
testCacheKeyInvalidationAndTtl();
testDisplayScoreMonotonicityAndExplanation();
test6000CandidateLatencyAndNoCreditImport();
console.log('job-recommendations tests passed');
