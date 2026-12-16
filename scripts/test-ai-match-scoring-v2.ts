/**
 * R-1c — scoring engine v2 unit tests.
 *
 *   pnpm tsx scripts/test-ai-match-scoring-v2.ts
 *
 * Covers the three invariants the rewrite is judged on, plus the flag and the
 * gate set:
 *   - a posting without a description is *not* scored as a miss
 *   - region is a binary gate, never a ranking deduction
 *   - the same company cannot take over the shortlist
 */
import assert from 'node:assert/strict';

import { scoreMatchFeatures } from '../src/lib/ai-match-features';
import type { FeatureJob } from '../src/lib/ai-match-features';
import { selectMatchCandidates } from '../src/lib/ai-match-candidate-ranking';
import type { CandidateRankProfile } from '../src/lib/ai-match-candidate-ranking';
import {
  MATCH_RANK_WEIGHTS,
  MATCH_SCORE_VERSION_V2,
  RANK_TARGET_COMPANY_BONUS,
  RANK_TIER_STEP,
  activeScoringEngine,
  evaluateGatesWith,
  evaluateMatchV2,
  familyCapFor,
  matchScoringV2Enabled,
  roleFamilyOfTitle,
  trackOf,
  V2_DIVERSITY_POLICY,
} from '../src/lib/ai-match-scoring-v2';
import { matchScoreVersion } from '../src/lib/ai-match-scoring';
import type { ResumeProfile, UserSegmentation } from '../src/lib/resume-types';
import {
  dataSubfamilyOfTitle,
  engineeringSubfamilyOfTitle,
  financeSubfamilyOfTitle,
  goldRoleFamilyOfTitle,
  jdMinimumYears,
  profileHasPhd,
  requiresSecurityClearance,
  roleFamilyGap,
  stageGap,
  stageMinimumYears,
} from '../src/lib/ai-match-rule-gaps';
import {
  aiMatchTargetRegionScopeKeys,
  configuredAiMatchRegionScopeKeys,
  configuredRegionScopeKeys,
} from '../src/lib/job-region-scope';

const NOW = Date.parse('2026-12-14T12:00:00Z');

function daysAgo(days: number): string {
  return new Date(NOW - days * 86_400_000).toISOString();
}

const profile = {
  education: [{ school: 'Cornell University', degree: 'MEng', major: 'Computer Science', startYear: 2024, endYear: 2026 }],
  internships: [
    { company: 'Amazon', role: 'Software Development Engineer Intern', months: 6, highlights: ['Cut P95 latency by 32%'] },
  ],
  workExperience: [],
  projects: [{ name: 'Queue', role: 'Lead', techStack: ['TypeScript', 'Redis', 'PostgreSQL'] }],
  skills: ['TypeScript', 'Python', 'React', 'PostgreSQL', 'Redis', 'AWS'],
  intention: {
    roles: ['Software Engineer'],
    locations: ['美国'],
    targetCompanies: ['Amazon'],
    visaStatus: 'us_f1_opt',
  },
  meta: { pages: 1, wordDensity: 'normal', resumeLanguage: 'en' },
} as unknown as ResumeProfile;

const segmentation = {
  careerStage: 'senior',
  schoolTier: 1,
  majorMatch: 'aligned',
  targetRole: 'Software Engineer',
  regions: ['us'],
} as unknown as UserSegmentation;

const context = { profile, segmentation, now: NOW };

function baseJob(overrides: Record<string, unknown> = {}): FeatureJob & { id: number; title: string } {
  const job = {
    id: 1,
    title: 'Software Engineer',
    company: 'Globex',
    region: 'Seattle, WA, United States',
    job_type: '校招',
    audience: '2026 grads',
    description: 'We build backend services in TypeScript, Python and Redis on AWS.',
    requirements: 'TypeScript, PostgreSQL',
    sponsorship: 'yes',
    experience_min_years: 0,
    experience_max_years: 2,
    created_at: daysAgo(2),
    salary_range: null,
    ...overrides,
  };
  return job as unknown as FeatureJob & { id: number; title: string };
}

function testFlagDefaultsToV1() {
  assert.equal(matchScoringV2Enabled({}), false);
  assert.equal(matchScoringV2Enabled({ AI_MATCH_SCORING_V2: '1' }), true);
  assert.equal(matchScoringV2Enabled({ AI_MATCH_SCORING_V2: 'v2' }), true);
  assert.equal(matchScoringV2Enabled({ AI_MATCH_SCORING_V2: '0' }), false);
  assert.equal(activeScoringEngine({ AI_MATCH_SCORING_V2: 'on' }), 'v2');
  assert.equal(activeScoringEngine({}), 'v1');
  // The evaluator prints whichever version is active.
  assert.equal(matchScoreVersion({ AI_MATCH_SCORING_V2: '1' }), MATCH_SCORE_VERSION_V2);
  assert.notEqual(matchScoreVersion({}), MATCH_SCORE_VERSION_V2);
}

/** A posting with no description must not be scored as if it matched nothing. */
function testMissingDescriptionIsNotZero() {
  const withTextNoSkillHits = baseJob({
    id: 2,
    title: 'Software Engineer',
    description: 'We look for people who enjoy distributed systems and on-call ownership.',
    requirements: 'Communication, ownership',
  });
  const withoutAnyText = baseJob({ id: 3, title: 'Software Engineer', description: null, requirements: null });
  const withTextAndSkillHits = baseJob({ id: 4, title: 'Software Engineer', company: 'Initech' });

  const noText = evaluateMatchV2(withoutAnyText, context);
  const noHits = evaluateMatchV2(withTextNoSkillHits, context);
  const hits = evaluateMatchV2(withTextAndSkillHits, context);

  assert.equal(noText.signals.skill, null, 'missing posting text must make the skill signal unavailable');
  assert.ok(noText.notes.includes('skills:no_posting_text'));
  assert.equal(noHits.signals.skill, 0, 'posting text without a single skill hit is a real zero');
  assert.ok((hits.signals.skill ?? 0) > 0);

  assert.ok(
    noText.score > noHits.score,
    `a posting without text must not fall below one that clearly does not match (${noText.score} vs ${noHits.score})`,
  );
  // The unavailable signal is removed from the denominator instead of counted as 0.
  assert.ok(noText.weightsUsed < noHits.weightsUsed);
  assert.ok((noText.weightsUsed / 1) < 1);
  // v1's bug produced ~36 here; v2 must stay near the other two signals.
  assert.ok(noText.score >= 70, `expected a healthy score without posting text, got ${noText.score}`);
}

/** Region is pass/fail: it must not shave points off an otherwise identical job. */
function testRegionIsABinaryGate() {
  const inRegion = evaluateMatchV2(baseJob({ id: 10 }), context);
  const outOfRegion = evaluateMatchV2(baseJob({ id: 11, region: 'London, United Kingdom' }), context);

  assert.equal(inRegion.gate.blocked, false);
  assert.equal(outOfRegion.gate.blocked, true);
  assert.equal(outOfRegion.gate.code, 'region');
  assert.equal(outOfRegion.score, 0);
  // Ranking never turns the region into a deduction: the four signals are the
  // same object, only the gate differs.
  assert.deepEqual(outOfRegion.signals, inRegion.signals);
  assert.equal(outOfRegion.rankScore, 0);

  // An unparseable region is "unknown", never a failure.
  const unknownRegion = evaluateMatchV2(baseJob({ id: 12, region: 'Fully remote' }), context);
  assert.equal(unknownRegion.gate.blocked, false);

  // A job in another market is never ranked into the list, even when fresh.
  const selection = selectMatchCandidates(
    [
      { ...baseJob({ id: 20 }), rank_score: 300, feature_score: 90, feature_notes: [] },
      { ...baseJob({ id: 21, region: 'Berlin, Germany' }), rank_score: 300, feature_score: 90, feature_notes: [] },
    ],
    {
      experienceYears: 0.5,
      careerStage: 'senior',
      targetRoles: ['Software Engineer'],
      targetCompanies: [],
      regions: ['us'],
      needsSponsorship: true,
      sponsorshipFilter: 'exclude_no',
      jobTypes: ['校招'],
    },
    24,
  );
  assert.deepEqual(selection.jobs.map((job) => job.id), [20]);
}

function testCompanyAndFamilyConverge() {
  const sameCompany = Array.from({ length: 6 }, (_, index) => ({
    ...baseJob({ id: 30 + index, title: `Software Engineer ${index}` }),
    rank_score: 300 - index,
    feature_score: 90,
    feature_notes: [],
  }));
  const otherCompanies = Array.from({ length: 6 }, (_, index) => ({
    ...baseJob({ id: 36 + index, title: `Software Engineer Role ${index}`, company: `Company ${index}` }),
    rank_score: 290 - index,
    feature_score: 88,
    feature_notes: [],
  }));
  const rankProfile: CandidateRankProfile = {
    experienceYears: 0.5,
    careerStage: 'senior',
    targetRoles: ['Software Engineer'],
    targetCompanies: [],
    regions: ['us'],
    needsSponsorship: true,
    sponsorshipFilter: 'exclude_no',
    jobTypes: ['校招'],
  };
  const selection = selectMatchCandidates([...sameCompany, ...otherCompanies], rankProfile, 6);
  const fromOneCompany = selection.jobs.filter((job) => job.company === 'Globex').length;
  assert.equal(selection.jobs.length, 6);
  assert.equal(fromOneCompany, V2_DIVERSITY_POLICY.companyCap, 'one company may not exceed the cap');

  // Exact re-publications of the same posting are collapsed as well.
  const duplicates = [
    { ...baseJob({ id: 40, title: 'Software Engineer, Payments' }), rank_score: 300, feature_score: 90, feature_notes: [] },
    { ...baseJob({ id: 41, title: 'Software Engineer, Payments' }), rank_score: 299, feature_score: 90, feature_notes: [] },
    { ...baseJob({ id: 42, title: 'Backend Engineer', company: 'Umbrella' }), rank_score: 298, feature_score: 90, feature_notes: [] },
  ];
  const deduped = selectMatchCandidates(duplicates, rankProfile, 6);
  assert.deepEqual(deduped.jobs.map((job) => job.id), [40, 42]);

  // The target family is not capped; a different family is.
  assert.equal(familyCapFor(V2_DIVERSITY_POLICY, 24), Math.max(
    V2_DIVERSITY_POLICY.familyFloor,
    Math.ceil(24 * V2_DIVERSITY_POLICY.familyShare),
  ));
  const mixed = Array.from({ length: 10 }, (_, index) => ({
    ...baseJob({
      id: 50 + index,
      title: `Account Executive ${index}`,
      company: `Company${index}`,
    }),
    rank_score: 300 - index,
    feature_score: 80,
    feature_notes: [],
  }));
  const capped = selectMatchCandidates(mixed, rankProfile, 24);
  assert.ok(
    capped.jobs.length <= Math.ceil(24 * V2_DIVERSITY_POLICY.familyShare),
    `a non-target family must stay under its cap, got ${capped.jobs.length}`,
  );
}

function testGateSet() {
  const target = {
    careerStage: 'senior' as const,
    experienceYears: 0.5,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['校招' as const],
  };
  assert.equal(evaluateGatesWith(baseJob({ title: 'Software Engineering Intern' }), target).code, 'internship');
  assert.equal(evaluateGatesWith(baseJob({ title: 'Senior Software Engineer' }), target).code, 'seniority');
  assert.equal(evaluateGatesWith(baseJob({ experience_min_years: 6 }), target).code, 'experience');
  assert.equal(evaluateGatesWith(baseJob({ sponsorship: 'no' }), target).code, 'sponsorship');
  assert.equal(evaluateGatesWith(baseJob({ job_type: '社招', title: 'Account Executive' }), target).code, 'job_type');
  assert.equal(evaluateGatesWith(baseJob({}), target).blocked, false);

  // "Junior" is an entry signal, so the seniority gate must let it through.
  assert.equal(evaluateGatesWith(baseJob({ title: 'Junior Software Engineer' }), target).blocked, false);
}

function testRankingPolicy() {
  const fresh = evaluateMatchV2(baseJob({ id: 60, created_at: daysAgo(1) }), context);
  const stale = evaluateMatchV2(baseJob({ id: 61, created_at: daysAgo(45) }), context);
  assert.equal(fresh.tier, stale.tier);
  assert.ok(fresh.rankScore > stale.rankScore, 'inside a tier, the more current posting wins');

  // A different function is a worse tier even when it is much fresher.
  const unrelated = evaluateMatchV2(
    baseJob({ id: 62, title: 'Account Executive', created_at: daysAgo(0) }),
    context,
  );
  assert.ok(unrelated.tier > fresh.tier);
  assert.ok(unrelated.rankScore < stale.rankScore, 'a fresh mismatch cannot outrank a stale match');

  // Tier spacing must dominate any within-tier difference.
  assert.ok(RANK_TIER_STEP > 100 + RANK_TARGET_COMPANY_BONUS);

  // `direction` is not read anywhere: it cannot change a score.
  const withDirection = evaluateMatchV2({ ...baseJob({ id: 63 }), direction: 'SDE' } as never, context);
  const withoutDirection = evaluateMatchV2(baseJob({ id: 63 }), context);
  assert.equal(withDirection.score, withoutDirection.score);
  assert.equal(withDirection.rankScore, withoutDirection.rankScore);
}

function testTrackAndFamilyTables() {
  assert.equal(trackOf({ title: 'Software Engineering Intern', job_type: '实习' }), 'internship');
  assert.equal(trackOf({ title: 'Software Engineer, New Grad', job_type: null }), 'campus');
  assert.equal(trackOf({ title: 'Data Analyst', job_type: '社招' }), 'experienced');
  assert.equal(trackOf({ title: 'Data Analyst', job_type: null }), 'unknown');
  assert.equal(roleFamilyOfTitle('Full Stack Engineer, Product Risk'), 'engineering');
  assert.equal(roleFamilyOfTitle('Growth Data Analyst'), 'marketing');
  assert.equal(roleFamilyOfTitle('Investment Banking Analyst'), 'finance');
}

function testV2AdapterAndConfidence() {
  const features = scoreMatchFeatures(baseJob({ id: 70 }), context);
  assert.equal(features.engine, 'v2');
  assert.ok(features.v2);
  assert.equal(features.rankScore, features.v2.rankScore);
  // The legacy six-key breakdown stays populated for the API shape.
  assert.ok(features.breakdown.keywords >= 0 && features.breakdown.profile_fit >= 0);

  // Confidence describes the profile, not the posting: an empty profile is less
  // certain than a complete one, for the same job.
  const thin = evaluateMatchV2(baseJob({ id: 71 }), { profile: {} as ResumeProfile, segmentation: null, now: NOW });
  const complete = evaluateMatchV2(baseJob({ id: 71 }), context);
  assert.ok(complete.confidence > thin.confidence, `${complete.confidence} should exceed ${thin.confidence}`);
  assert.ok(complete.confidence <= 95 && thin.confidence >= 20);
}

function testWeightsAreNormalised() {
  const total = MATCH_RANK_WEIGHTS.role + MATCH_RANK_WEIGHTS.stage + MATCH_RANK_WEIGHTS.skill + MATCH_RANK_WEIGHTS.freshness;
  assert.ok(Math.abs(total - 1) < 1e-9, `rank weights must sum to 1, got ${total}`);
}

function testRoleFamilyGate() {
  const target = {
    careerStage: 'senior' as const,
    experienceYears: 0.5,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['校招' as const],
    targetRoles: ['Software Engineer', 'Backend Engineer'],
  };
  // A genuine software posting passes.
  assert.equal(evaluateGatesWith(baseJob({ title: 'Software Engineer' }), target).blocked, false);
  assert.equal(evaluateGatesWith(baseJob({ title: 'Backend Engineer, Payments' }), target).blocked, false);
  // Hardware / electrical / mechanical engineering is not software engineering.
  for (const title of [
    'Electrical Engineer, Facilities Infrastructure',
    'Mechanical Commissioning Engineer',
    'Test Engineer I, Structures Test',
    'Controls Engineer',
  ]) {
    assert.equal(evaluateGatesWith(baseJob({ title }), target).code, 'role', title);
  }
  // The frozen sub-family order lets hardware words win over "software".
  assert.equal(engineeringSubfamilyOfTitle('CAD Software Engineer, Silicon Design Infrastructure'), 'hardware');
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'CAD Software Engineer, Silicon Design Infrastructure' }),
    target,
  ).code, 'role');
  // A different role family is excluded even when it is a plausible neighbour.
  assert.equal(evaluateGatesWith(baseJob({ title: 'Data Analyst' }), target).code, 'role');
  // Security engineers are part of the engineering family and the software sub-family.
  assert.equal(goldRoleFamilyOfTitle('Security Engineer'), 'engineering');
  assert.equal(evaluateGatesWith(baseJob({ title: 'Security Engineer' }), target).blocked, false);

  // Product / finance targets keep their own family and reject cross-family roles.
  assert.equal(roleFamilyGap({ title: 'Product Manager, Growth' }, ['Product Manager']), null);
  assert.equal(roleFamilyGap({ title: 'Product Marketing Analyst' }, ['Product Manager']), 'role');
  assert.equal(roleFamilyGap({ title: 'Finance Analyst' }, ['Investment Banking Analyst']), null);
  assert.equal(roleFamilyGap({ title: 'Event Volunteer' }, ['Investment Banking Analyst']), 'role');
  // Data sub-family: Data Analyst targets analytics, not Data Engineer / ML Engineer / Data Scientist.
  // Umbrella "Data" target still accepts all data sub-families; Data Engineer targets Data Engineer.
  assert.equal(dataSubfamilyOfTitle('Data Analyst'), 'analytics');
  assert.equal(dataSubfamilyOfTitle('Data Engineer'), 'engineering');
  assert.equal(dataSubfamilyOfTitle('Machine Learning Engineer'), 'ml');
  assert.equal(dataSubfamilyOfTitle('Data Scientist'), 'science');
  assert.equal(roleFamilyGap({ title: 'Data Analyst' }, ['Data Analyst']), null);
  assert.equal(roleFamilyGap({ title: 'Data Engineer' }, ['Data Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Machine Learning Engineer' }, ['Data Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Data Scientist' }, ['Data Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Data Engineer' }, ['Data Engineer']), null);
  assert.equal(roleFamilyGap({ title: 'Data Engineer' }, ['Data']), null);

  // Finance sub-family: IB / Financial Analyst separates from Quant, Compliance/Risk, and Accounting/Audit.
  assert.equal(financeSubfamilyOfTitle('Financial Analyst, Amazon Leo'), 'ib_corporate');
  assert.equal(financeSubfamilyOfTitle('Quantitative Researcher'), 'quant');
  assert.equal(financeSubfamilyOfTitle('Compliance Analyst'), 'compliance_risk');
  assert.equal(financeSubfamilyOfTitle('Audit Associate'), 'accounting_audit');
  assert.equal(roleFamilyGap({ title: 'Treasury Analyst' }, ['Investment Banking Analyst', 'Financial Analyst']), null);
  assert.equal(roleFamilyGap({ title: 'Quantitative Trader' }, ['Investment Banking Analyst', 'Financial Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Compliance Analyst' }, ['Investment Banking Analyst', 'Financial Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Financial Crime Analyst' }, ['Investment Banking Analyst', 'Financial Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Quantitative Trader' }, ['Quantitative Researcher']), null);
  assert.equal(roleFamilyGap({ title: 'Compliance Analyst' }, ['Compliance Analyst']), null);
  assert.equal(roleFamilyGap({ title: 'Quantitative Trader' }, ['Finance']), null);
  assert.equal(roleFamilyGap({ title: 'Sportsbook Trader, Live' }, ['Investment Banking Analyst']), 'role');
  assert.equal(roleFamilyGap({ title: 'Robotics Data Collection Operator' }, ['Data Analyst']), 'role');
}

function testEntryEvidenceGate() {
  const target = {
    careerStage: 'senior' as const,
    experienceYears: 0.5,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['校招' as const],
    targetRoles: ['Software Engineer'],
  };
  // No entry evidence: a plain experienced posting without a campus signal.
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Software Engineer', job_type: 'Full-time', audience: null, experience_min_years: 2 }),
    target,
  ).code, 'stage');
  // Entry evidence in the title, the audience, the job type or a <= 1 year bar passes.
  assert.equal(stageGap({ title: 'New Grad Software Engineer' }, 'senior', {
    minimumYears: null,
    track: 'unknown',
  }), null);
  assert.equal(stageGap({ title: 'Software Engineer', audience: 'New Graduate 2026' }, 'senior', {
    minimumYears: null,
    track: 'unknown',
  }), null);
  assert.equal(stageGap({ title: 'Software Engineer', job_type: '校招' }, 'senior', {
    minimumYears: null,
    track: 'campus',
  }), null);
  assert.equal(stageGap({ title: 'Software Engineer' }, 'senior', {
    minimumYears: 1,
    track: 'unknown',
  }), null);
  // The p2 failures from the R-1d audit must all be blocked.
  for (const title of ['Credit Specialist', 'Event Volunteer', 'Internal Audit - Executive Assistant']) {
    assert.equal(stageGap({ title, job_type: null }, 'senior', {
      minimumYears: null,
      track: 'unknown',
    }), 'stage', title);
  }
  // The same rule must not touch profiles that are not new-grad searches.
  assert.equal(stageGap({ title: 'Credit Specialist' }, 'experienced', {
    minimumYears: null,
    track: 'unknown',
  }), null);
}

function testChinaRegionGate() {
  const target = {
    careerStage: 'senior' as const,
    experienceYears: 0.58,
    regionKeys: ['cn_t1'],
    seeksInternship: false,
    needsSponsorship: false,
    jobTypes: ['校招' as const],
    targetRoles: ['Product Manager'],
  };
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Beijing, China' }),
    target,
  ).blocked, false);
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Guangzhou, China' }),
    target,
  ).blocked, false);
  // A mainland-China search may not let an unknown market through.
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Bangalore, India' }),
    target,
  ).code, 'region');
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Fully remote' }),
    target,
  ).code, 'region');
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Singapore' }),
    target,
  ).code, 'region');
  // Other markets keep the old unknown-passes design.
  assert.equal(evaluateGatesWith(
    baseJob({ title: 'Product Manager', region: 'Fully remote' }),
    { ...target, regionKeys: ['us'] },
  ).blocked, false);
}

function testChinaRegionScopeKeys() {
  // The legacy route (v7) keeps its six-market scope contract.
  assert.deepEqual(configuredRegionScopeKeys(['国内一线']), []);
  // The v2 retrieval path (v8_light + 0195 classifier) gets the CN scope.
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['国内一线']), ['china']);
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['国内二三线']), ['china']);
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['cn_t1']), ['china']);
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['新加坡']), ['singapore']);
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['新加坡', '国内一线']), ['singapore', 'china']);
  assert.deepEqual(configuredAiMatchRegionScopeKeys(['未知市场']), []);
  assert.deepEqual(aiMatchTargetRegionScopeKeys(), [
    'us', 'canada', 'uk', 'australia', 'hong_kong', 'singapore', 'china',
  ]);
}

function testExperienceAndManagerGate() {
  const target = {
    careerStage: 'experienced' as const,
    experienceYears: 2.83,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['社招' as const],
    targetRoles: ['Growth Marketing'],
  };
  const base = {
    title: 'Marketing Specialist',
    job_type: '社招',
    region: 'Austin, TX, United States',
  };
  assert.equal(evaluateGatesWith(baseJob({ ...base, experience_min_years: 2 }), target).blocked, false);
  // A manager posting with no stated minimum is a level mismatch for 1-3y.
  assert.equal(evaluateGatesWith(
    baseJob({ ...base, title: 'Content & Editorial Manager', experience_min_years: null, description: 'Own the content calendar.', requirements: 'Editorial judgement.' }),
    target,
  ).code, 'stage');
  // Manager with a plausible minimum (<= 3 years) is still allowed by the frozen rule.
  assert.equal(evaluateGatesWith(
    baseJob({ ...base, title: 'Marketing Manager', experience_min_years: 2, description: 'Coordinate campaigns.', requirements: 'Marketing experience.' }),
    target,
  ).blocked, false);
  // The ceiling is tightened from ~6.8 years to four; the 1-3y band itself is enforced by the stage gate.
  assert.equal(evaluateGatesWith(
    baseJob({ ...base, title: 'Marketing Specialist', experience_min_years: 3.5, description: 'Coordinate campaigns.', requirements: 'Marketing experience.' }),
    target,
  ).code, 'stage');
  assert.equal(evaluateGatesWith(
    baseJob({ ...base, title: 'Marketing Specialist', experience_min_years: 5, description: 'Coordinate campaigns.', requirements: 'Marketing experience.' }),
    target,
  ).code, 'experience');
  // A sub-0.5-year minimum is not a 1-3y posting.
  assert.equal(stageGap({ title: 'Marketing Specialist' }, 'experienced', {
    minimumYears: 0,
    track: 'experienced',
  }), 'stage');
  // New-grad-only programs are excluded from a 1-3y search.
  assert.equal(stageGap({ title: 'Graduate Program, Marketing', job_type: '校招' }, 'experienced', {
    minimumYears: null,
    track: 'campus',
  }), 'stage');

  // The stage rule trusts the structured column first, exactly like the frozen
  // gold rule. Without a structured value the frozen regex picks the last
  // number before "years" (the upper bound of "3-5 years").
  assert.equal(stageMinimumYears({
    experience_min_years: 1,
    experience_text: '5 or more years of relevant work experience',
  }), 1);
  assert.equal(stageMinimumYears({
    experience_min_years: null,
    experience_text: '3-5 years of experience',
  }), 5);
  // The hard JD statement is a separate bar: only "N+ / N or more / at least /
  // minimum" forms count. Ranges and bare "N years" do not.
  assert.equal(jdMinimumYears({
    experience_min_years: 1,
    experience_text: '5 or more years of relevant work experience',
  }), 5);
  assert.equal(jdMinimumYears({
    experience_text: '3-5 years of experience',
  }), null, 'a range is not a hard minimum');
  assert.equal(jdMinimumYears({
    experience_min_years: null,
    experience_text: null,
    description: 'We were founded 10 years ago. Our offices span several countries.',
  }), null, 'a bare "N years" in the JD body is not a hard minimum');
  assert.equal(jdMinimumYears({
    experience_min_years: 1,
    experience_text: '1-2+ years of experience designing applications',
  }), 2);
  assert.equal(jdMinimumYears({
    experience_min_years: 1,
    experience_text: '~5 years of Salesforce development experience',
  }), 5);
  assert.equal(evaluateGatesWith(
    baseJob({
      ...base,
      title: 'Marketing Specialist',
      experience_min_years: 2,
      experience_text: '5 or more years of relevant work experience',
      description: 'Coordinate campaigns.',
      requirements: 'Marketing experience.',
    }),
    target,
  ).code, 'experience');
  assert.equal(evaluateGatesWith(
    baseJob({
      title: 'Software Engineer',
      job_type: 'Full-time',
      audience: null,
      experience_min_years: 1,
      requirements: '3+ years of experience with distributed systems.',
      description: 'Build services.',
    }),
    {
      careerStage: 'senior' as const,
      experienceYears: 0.5,
      regionKeys: ['us'],
      seeksInternship: false,
      needsSponsorship: true,
      jobTypes: ['校招' as const],
      targetRoles: ['Software Engineer'],
    },
  ).code, 'experience');
  // A range's upper bound must not block a candidate whose structured minimum
  // is inside the 1-3 year band.
  assert.equal(evaluateGatesWith(
    baseJob({
      ...base,
      experience_min_years: 3,
      experience_text: '3-5 years of marketing experience',
    }),
    target,
  ).blocked, false);
  // A new-grad posting whose experience summary says "~5 years" is still a
  // 5-year requirement even when the structured column says 1.
  assert.equal(evaluateGatesWith(
    baseJob({
      title: 'Software Engineer',
      region: 'Boston, Massachusetts, United States',
      job_type: 'Full-time',
      audience: null,
      experience_min_years: 1,
      experience_text: '~5 years of software development experience',
      description: 'Build backend services.',
      requirements: 'Bachelor degree in Computer Science.',
    }),
    {
      careerStage: 'senior' as const,
      experienceYears: 0.5,
      regionKeys: ['us'],
      seeksInternship: false,
      needsSponsorship: true,
      jobTypes: ['校招' as const],
      targetRoles: ['Software Engineer'],
    },
  ).code, 'experience');
  // A new-grad posting that says "0-2 years" is still entry-level.
  assert.equal(evaluateGatesWith(
    baseJob({
      title: 'Software Engineer',
      region: 'Boston, Massachusetts, United States',
      job_type: 'Full-time',
      audience: null,
      experience_min_years: 0,
      experience_text: '0-2 years of software development experience',
      description: 'Build backend services.',
      requirements: 'Bachelor degree in Computer Science.',
    }),
    {
      careerStage: 'senior' as const,
      experienceYears: 0.5,
      regionKeys: ['us'],
      seeksInternship: false,
      needsSponsorship: true,
      jobTypes: ['校招' as const],
      targetRoles: ['Software Engineer'],
    },
  ).blocked, false);
}

function testBlindAuditRuleFixes() {
  const dataTarget = {
    careerStage: 'experienced' as const,
    experienceYears: 3,
    regionKeys: ['sg'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['社招' as const],
    targetRoles: ['Data Analyst', 'Business Analyst'],
    hasPhd: false,
  };
  const financeTarget = {
    careerStage: 'senior' as const,
    experienceYears: 0.5,
    regionKeys: ['uk'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['校招' as const],
    targetRoles: ['Investment Banking Analyst', 'Financial Analyst'],
    hasPhd: false,
  };
  const sweTarget = {
    careerStage: 'senior' as const,
    experienceYears: 0.5,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['校招' as const],
    targetRoles: ['Software Engineer', 'Backend Engineer'],
    hasPhd: false,
  };
  const mktTarget = {
    careerStage: 'experienced' as const,
    experienceYears: 2.5,
    regionKeys: ['us'],
    seeksInternship: false,
    needsSponsorship: true,
    jobTypes: ['社招' as const],
    targetRoles: ['Growth Marketing', 'Marketing Manager'],
    hasPhd: false,
  };

  // 1. Vice President / AVP / Managing Director must be blocked by seniority gate.
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Analytics Product Group, Technology Product (Aladdin), Vice President',
    region: 'Singapore',
    job_type: '社招',
    experience_min_years: 2,
  }), dataTarget).code, 'seniority');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Markets Quantitative Analyst, AVP',
    region: 'London, United Kingdom',
    job_type: '校招',
    experience_min_years: 0,
  }), financeTarget).code, 'seniority');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Vice President, Global Marketing and Strategy',
    region: 'Florida, United States',
    job_type: '社招',
    experience_min_years: 2,
  }), mktTarget).code, 'seniority');

  // 2. Clearance Required / US citizenship only must be blocked for sponsorship-needing users.
  assert.equal(requiresSecurityClearance({ title: '.NET Developer/Tester - Clearance Required' }), true);
  assert.equal(requiresSecurityClearance({ title: 'Software Engineer', description: 'No clearance required for this role.' }), false);
  assert.equal(evaluateGatesWith(baseJob({
    title: '.NET Developer/Tester - Clearance Required',
    sponsorship: 'unknown',
    experience_min_years: 1,
  }), sweTarget).code, 'sponsorship');
  // Domestic user not needing sponsorship is not blocked by clearance gate.
  assert.equal(evaluateGatesWith(baseJob({
    title: '.NET Developer/Tester - Clearance Required',
    sponsorship: 'unknown',
    experience_min_years: 1,
  }), { ...sweTarget, needsSponsorship: false }).blocked, false);

  // 3. Data Center / Data Curation / Instructor / Freelance / Admin Business Partner / IT Support / New Business.
  for (const title of [
    'Data Center Technician, Global Server Operations',
    'Data Centre Engineer',
    'Data Center Facilities Electrical Technician',
    'Visual Data Curation Specialist',
    'Data Analytics Instructor',
  ]) {
    assert.equal(evaluateGatesWith(baseJob({
      title,
      region: 'Singapore',
      job_type: '社招',
      experience_min_years: 2,
    }), dataTarget).code, 'role', title);
  }
  // Real Data Analyst & Data Engineer remain allowed.
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Data Analyst',
    region: 'Singapore',
    job_type: '社招',
    experience_min_years: 2,
  }), dataTarget).blocked, false);
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Risk Analyst - AI Trainer - Freelance - 8-20hrs/week - Remote',
    region: 'London, United Kingdom',
    job_type: 'Contract',
    experience_min_years: 0,
  }), financeTarget).code, 'role');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Trading Systems Support Analyst',
    region: 'London, United Kingdom',
    job_type: '校招',
    experience_min_years: 0,
  }), financeTarget).code, 'role');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Trading Desk Operations Engineer',
    region: 'London, United Kingdom',
    job_type: '校招',
    experience_min_years: 0,
  }), financeTarget).code, 'role');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'New Business Executive at Private Equity Insights',
    region: 'London, United Kingdom',
    job_type: '未知',
    experience_min_years: 1,
  }), financeTarget).code, 'role');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Administrative Business Partner III, Cloud Marketing',
    region: 'New York, NY, USA',
    job_type: '社招',
    experience_min_years: 2,
  }), mktTarget).code, 'role');

  // 4. 3-month Summer development programs are internships, not full-time new grad.
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Summer 2027 Software Engineering Development Program (3 Months - Path to Hire)',
    job_type: '未知',
    experience_min_years: 0,
  }), sweTarget).code, 'internship');

  // 5. PhD-only titles are blocked for non-PhD candidates, allowed for PhD candidates.
  assert.equal(profileHasPhd({ education: [{ degree: 'BSc', major: 'Math' }] }), false);
  assert.equal(profileHasPhd({ education: [{ degree: 'PhD', major: 'Economics' }] }), true);
  assert.equal(profileHasPhd({ education: [] }), undefined);
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Quantitative Research - Economics PhD Graduate',
    region: 'London, United Kingdom',
    job_type: '校招',
    experience_min_years: 0,
  }), financeTarget).code, 'stage');
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Quantitative Research - Economics PhD Graduate',
    region: 'London, United Kingdom',
    job_type: '校招',
    experience_min_years: 0,
  }), { ...financeTarget, targetRoles: ['Quantitative Researcher'], hasPhd: true }).blocked, false);

  // 6. London, Ontario is Canada (north_america), not UK.
  assert.equal(evaluateGatesWith(baseJob({
    title: 'Financial Analyst',
    region: 'London, Ontario',
    job_type: '校招',
    experience_min_years: 0,
  }), financeTarget).code, 'region');
}

process.env.AI_MATCH_SCORING_V2 = '1';

testFlagDefaultsToV1();
testMissingDescriptionIsNotZero();
testRegionIsABinaryGate();
testCompanyAndFamilyConverge();
testGateSet();
testRankingPolicy();
testTrackAndFamilyTables();
testV2AdapterAndConfidence();
testWeightsAreNormalised();
testRoleFamilyGate();
testEntryEvidenceGate();
testChinaRegionGate();
testChinaRegionScopeKeys();
testExperienceAndManagerGate();
testBlindAuditRuleFixes();
console.log('ai-match scoring v2 tests passed');
