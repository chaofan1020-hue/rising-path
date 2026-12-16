/**
 * R-4 / R-4b unit tests:
 *  - Single-job v2 evaluation matches R-2b display_score 1:1 (no conflicting scores)
 *  - Blocked jobs return eligibility='blocked', score=0, honest gate_code & reason
 *  - Retired POST /api/ai/match and /api/ai/match/explain charge zero credits
 *
 * Run:
 *   pnpm exec tsx scripts/test-single-job-match-v2.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  rankRecommendationCandidates,
  type RecommendationCandidateRow,
} from '../src/lib/job-recommendations';
import { evaluateSingleJobMatchV2 } from '../src/lib/single-job-match-v2';
import type { ResumeProfile, UserSegmentation } from '../src/lib/resume-types';

const profiles = JSON.parse(
  readFileSync(join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json'), 'utf8'),
) as { profiles: Array<{ id: string; profile: ResumeProfile; segmentation: UserSegmentation }> };
const p1 = profiles.profiles[0];
const now = Date.parse('2026-12-16T00:00:00Z');

const goodJob: RecommendationCandidateRow = {
  id: 5001,
  title: 'Software Engineer, New Grad',
  company: 'Amazon',
  region: 'Seattle, WA, United States',
  job_type: '校招',
  experience_min_years: 0,
  sponsorship: 'yes',
  description: 'TypeScript React Node.js PostgreSQL AWS Docker',
  created_at: new Date(now - 2 * 86_400_000).toISOString(),
};

const blockedJob: RecommendationCandidateRow = {
  id: 5002,
  title: 'Staff Mechanical Engineer',
  company: 'HardwareCo',
  region: 'Austin, TX, United States',
  job_type: '社招',
  experience_min_years: 8,
  sponsorship: 'unknown',
  created_at: new Date(now).toISOString(),
};

const listResult = rankRecommendationCandidates(
  [goodJob, blockedJob],
  { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
  { limit: 30, showScore: true },
);
assert.equal(listResult.items.length, 1);

const singleGood = evaluateSingleJobMatchV2(
  goodJob,
  { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
  7,
);
assert.equal(singleGood.eligibility, 'eligible');
assert.equal(
  singleGood.match_score,
  listResult.items[0].display_score,
  'single-job score must equal list recommendation display_score 1:1',
);
assert.equal(singleGood.scoring_mode, 'deterministic_v2');
assert.equal(singleGood.resume_profile_version, 7);
assert.ok(singleGood.evidence.length >= 1 && singleGood.evidence.length <= 2);

const singleBlocked = evaluateSingleJobMatchV2(
  blockedJob,
  { profile: p1.profile, segmentation: p1.segmentation, jobTypes: ['校招'], now },
  7,
);
assert.equal(singleBlocked.eligibility, 'blocked');
assert.equal(singleBlocked.match_score, 0);
assert.ok(singleBlocked.gate_code !== null);
assert.ok(singleBlocked.match_reason.length > 0);

// R-4 check: match routes contain zero credit charges or teaser calls
const matchRouteSrc = readFileSync(join(process.cwd(), 'src/app/api/ai/match/route.ts'), 'utf8');
const explainRouteSrc = readFileSync(join(process.cwd(), 'src/app/api/ai/match/explain/route.ts'), 'utf8');
for (const src of [matchRouteSrc, explainRouteSrc]) {
  assert.ok(!src.includes('consumeCredits'), 'must not consume credits');
  assert.ok(!src.includes('assertCreditsAvailable'), 'must not assert credits');
  assert.ok(!src.includes('buildMatchTeaser'), 'teaser removed');
}

// Credits route excludes ai_match from user pricing while leaving ATS/interview intact
const creditsRouteSrc = readFileSync(join(process.cwd(), 'src/app/api/credits/route.ts'), 'utf8');
assert.ok(creditsRouteSrc.includes("metric !== 'ai_match'"));

console.log('single-job-match-v2 & R-4 cleanup tests passed');
