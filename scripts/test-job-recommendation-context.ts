/**
 * R-2a unit tests & 5-profile prefill mapping verification.
 *
 * Run:
 *   pnpm exec tsx scripts/test-job-recommendation-context.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildRecommendationContext,
  type ResumeContextInput,
} from '../src/lib/job-recommendation-context';
import type { ResumeProfile, UserSegmentation } from '../src/lib/resume-types';

interface ProfileFixture {
  id: string;
  label: string;
  profile: ResumeProfile;
  segmentation: UserSegmentation;
}

function testEdgeStates(): void {
  // 1. No resume
  const noResume = buildRecommendationContext(null);
  assert.equal(noResume.status, 'no_resume');
  assert.equal(noResume.resumeId, null);
  assert.deepEqual(noResume.filters, { country: [], kind: [], band: [], function: [], direction: [] });

  // 2. Parsing in progress
  const parsing = buildRecommendationContext({
    id: 42,
    processing_status: 'processing',
    segmentation_confirmed: false,
    profile_version: 1,
  });
  assert.equal(parsing.status, 'parsing');
  assert.equal(parsing.resumeId, 42);
  assert.deepEqual(parsing.filters.country, []);

  // 3. Unknown region & unmapped role -> empty_mapping, never mis-filters
  const unknownAll = buildRecommendationContext({
    id: 43,
    processing_status: 'ready',
    segmentation_confirmed: false,
    profile_version: 2,
    profile: {
      intention: {
        locations: ['Mars Colony', 'Atlantis'],
        roles: ['Management Consultant', 'Unicorn Wrangler'],
      },
    },
    segmentation: {
      regions: ['mars'] as unknown as UserSegmentation['regions'],
      targetRole: 'Management Consultant',
    },
  });
  assert.equal(unknownAll.status, 'empty_mapping');
  assert.deepEqual(unknownAll.filters, { country: [], kind: [], band: [], function: [], direction: [] });
  assert.equal(unknownAll.unmapped.some((u) => u.dimension === 'country' && u.reason === 'unknown_region'), true);
  assert.equal(unknownAll.unmapped.some((u) => u.dimension === 'function' && u.reason === 'unmapped_role'), true);
  // Consulting still maps to internal retrievalDirections for R-2b even though UI `function` doesn't guess
  assert.deepEqual(unknownAll.retrievalDirections, ['Consulting']);

  // 4. Experienced without tenure -> omits `band` rather than guessing
  const expNoTenure = buildRecommendationContext({
    id: 44,
    processing_status: 'ready',
    segmentation_confirmed: true,
    profile_version: 3,
    profile: {
      intention: { locations: ['美国'], roles: ['Software Engineer'] },
      internships: [],
      workExperience: [],
    },
    segmentation: {
      careerStage: 'experienced',
      regions: ['us'],
      targetRole: 'Software Engineer',
    },
  });
  assert.equal(expNoTenure.status, 'ready');
  assert.deepEqual(expNoTenure.filters.country, ['US']);
  assert.deepEqual(expNoTenure.filters.kind, ['社招']);
  assert.deepEqual(expNoTenure.filters.band, []);
  assert.deepEqual(expNoTenure.filters.function, ['engineering']);
  assert.deepEqual(expNoTenure.filters.direction, []);

  // 5. Canonical direction flag exposes direction only when enabled
  const withDirFlag = buildRecommendationContext(
    {
      id: 45,
      processing_status: 'ready',
      segmentation_confirmed: true,
      profile_version: 4,
      profile: { intention: { locations: ['美国'], roles: ['Software Engineer'] } },
      segmentation: { careerStage: 'senior', regions: ['us'], targetRole: 'Software Engineer' },
    },
    { JOBS_CANONICAL_DIRECTION: '1' },
  );
  assert.deepEqual(withDirFlag.filters.direction, ['SDE']);
}

function testFiveEvalProfiles(): void {
  const filePath = join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json');
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { profiles: ProfileFixture[] };
  assert.equal(parsed.profiles.length, 5);

  const expected: Record<string, {
    country: string[];
    kind: string[];
    band: string[];
    function: string[];
    markets: string[];
    retrievalDirections: string[];
  }> = {
    'p1-us-swe-newgrad': {
      country: ['US'],
      kind: ['校招'],
      band: ['0-1'],
      function: ['engineering'],
      markets: ['us'],
      retrievalDirections: ['SDE'],
    },
    'p2-uk-finance-newgrad': {
      country: ['GB'],
      kind: ['校招'],
      band: ['0-1'],
      function: ['finance'],
      markets: ['uk'],
      retrievalDirections: ['Finance', 'IBD/S&T', 'Quant', 'Risk'],
    },
    'p3-cn-product-newgrad': {
      country: ['CN'],
      kind: ['校招'],
      band: ['0-1'],
      function: ['product_design'],
      markets: ['china'],
      retrievalDirections: ['PM'],
    },
    'p4-sg-data-1to3y': {
      country: ['SG'],
      kind: ['社招'],
      band: ['0-1', '2', '3-4'],
      function: ['data'],
      markets: ['sg'],
      retrievalDirections: ['Data', 'ML/AI'],
    },
    'p5-us-marketing-1to3y': {
      country: ['US'],
      kind: ['社招'],
      band: ['0-1', '2', '3-4'],
      function: ['marketing'],
      markets: ['us'],
      retrievalDirections: ['MKT'],
    },
  };

  console.log('R-2a 5 画像预填映射核对：');
  for (let i = 0; i < parsed.profiles.length; i += 1) {
    const item = parsed.profiles[i];
    const resume: ResumeContextInput = {
      id: 100 + i,
      processing_status: 'ready',
      segmentation_confirmed: true,
      profile_version: 1,
      profile: item.profile,
      segmentation: item.segmentation,
    };
    const ctx = buildRecommendationContext(resume);
    const exp = expected[item.id];
    assert.ok(exp, `missing expectation for ${item.id}`);
    assert.equal(ctx.status, 'ready');
    assert.deepEqual(ctx.filters.country, exp.country, `${item.id} country`);
    assert.deepEqual(ctx.filters.kind, exp.kind, `${item.id} kind`);
    assert.deepEqual(ctx.filters.band, exp.band, `${item.id} band`);
    assert.deepEqual(ctx.filters.function, exp.function, `${item.id} function`);
    assert.deepEqual(ctx.filters.direction, [], `${item.id} direction stays hidden under D3`);
    assert.deepEqual(ctx.markets, exp.markets, `${item.id} markets`);
    assert.deepEqual(ctx.retrievalDirections, exp.retrievalDirections, `${item.id} retrievalDirections`);
    console.log(
      `  ${item.id.padEnd(24)} country=${ctx.filters.country.join(',')} kind=${ctx.filters.kind.join(',')} band=${ctx.filters.band.join(',')} function=${ctx.filters.function.join(',')} retrievalDirs=${ctx.retrievalDirections.join(',')}`,
    );
  }
}

testEdgeStates();
testFiveEvalProfiles();
console.log('job-recommendation-context tests passed');
