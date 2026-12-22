/**
 * T2 assertions (D1-2): direction de-guessing, 3-state provenance, and
 * removal of the legacy `'Finance'` catch-all fallback.
 *
 *   tsx scripts/test-job-direction.ts
 */
import assert from 'node:assert/strict';

import {
  DIRECTION_CODES,
  LEGACY_DIRECTION_BY_CODE,
  classifyDirection,
  deriveDirectionFieldsEnabled,
  formatDirectionCode,
  normalizeDirectionCode,
} from '../src/lib/job-direction';
import { localizeJobEnum } from '../src/lib/job-display';
import { normalizeFeedItem, type JobsFeedItem } from '../src/lib/jobs-feed';
import { toJobPayload } from '../src/lib/job-sync';

const t = (key: string): string => ({
  'jobs.direction.sde': 'Software Engineering',
  'jobs.direction.ml_ai': 'ML / AI',
  'jobs.direction.data': 'Data & Analytics',
  'jobs.direction.pm': 'Product Management',
  'jobs.direction.quant': 'Quant & Trading',
  'jobs.direction.finance': 'Finance',
  'jobs.direction.ibd_st': 'IBD / Sales & Trading',
  'jobs.direction.consulting': 'Consulting',
  'jobs.direction.risk': 'Risk & Compliance',
  'jobs.direction.mkt': 'Marketing',
  'jobs.direction.legal': 'Legal',
  'jobs.enum.notSpecified': 'Not specified',
}[key] ?? key);

// 1. Canonical dictionary covers all 11 directions + explicit unknown.
assert.equal(DIRECTION_CODES.length, 12);
assert.equal(DIRECTION_CODES.includes('unknown'), true);

// 2. Legacy aliases & case variants normalize to stable lowercase slugs.
const aliases: Array<[string, string]> = [
  ['SDE', 'sde'],
  ['Tech/SDE', 'sde'],
  ['Fullstack', 'sde'],
  ['ML/AI', 'ml_ai'],
  ['MLE', 'ml_ai'],
  ['IBD/S&T', 'ibd_st'],
  ['Marketing', 'mkt'],
  ['Finance', 'finance'],
  ['unknown', 'unknown'],
  ['Other', 'unknown'],
  ['未注明', 'unknown'],
];
for (const [raw, expected] of aliases) {
  assert.equal(normalizeDirectionCode(raw), expected, `${raw} -> ${expected}`);
  assert.equal(typeof LEGACY_DIRECTION_BY_CODE[expected as keyof typeof LEGACY_DIRECTION_BY_CODE], 'string');
}

// 3. Unmatched / non-finance roles MUST become `'unknown'`, NEVER `'Finance'`.
const nonFinanceTitles: Array<{ title: string; department?: string | null; job_function?: string | null }> = [
  { title: 'Registered Nurse' },
  { title: 'Forklift Operator' },
  { title: 'CDL Truck Driver' },
  { title: 'Warehouse Associate' },
  { title: 'Technical Recruiter', department: 'Engineering', job_function: 'hr' },
  { title: 'Sales Development Representative', department: 'Technology', job_function: 'sales' },
  { title: 'Data Entry Clerk', job_function: 'admin' },
  { title: 'Camp Counselor' },
  { title: 'Mental Health Counselor' },
  { title: 'Production Supervisor' },
  { title: 'Retail Sales Consultant' },
  { title: 'Associate' },
  { title: 'Administrative Assistant' },
  { title: 'Stationary Engineer' },
  { title: 'Senior Civil Engineer', job_function: 'engineering' },
  { title: 'Mechanical Engineer II', job_function: 'engineering' },
  { title: 'Manufacturing Engineer', department: 'Engineering' },
  { title: 'Enterprise Sales Engineer', job_function: 'sales' },
];
for (const sample of nonFinanceTitles) {
  const result = classifyDirection(sample);
  assert.equal(result.direction, 'unknown', `${sample.title} must not become Finance`);
  assert.equal(result.directionCode, 'unknown', `${sample.title} code must be unknown`);
  assert.equal(result.directionOrigin, 'unknown', `${sample.title} origin must be unknown`);
  assert.equal(result.directionConfidence, 0, `${sample.title} confidence must be 0`);
}

// 4. Genuine Finance roles STILL match Finance via explicit rule.
for (const title of [
  'Financial Analyst',
  'Senior Accountant',
  'FP&A Manager',
  'Corporate Finance Associate',
  'Portfolio Manager',
]) {
  const result = classifyDirection({ title });
  assert.equal(result.direction, 'Finance', `${title} -> Finance`);
  assert.equal(result.directionCode, 'finance');
  assert.equal(result.directionOrigin, 'rule');
  assert.ok(result.directionConfidence >= 0.7 && result.directionConfidence <= 1);
}

// 5. Three-state provenance (`official` vs `rule` vs `unknown`).
const officialAgreed = classifyDirection({
  title: 'Staff Software Engineer',
  department: 'Engineering',
});
assert.equal(officialAgreed.direction, 'SDE');
assert.equal(officialAgreed.directionCode, 'sde');
assert.equal(officialAgreed.directionOrigin, 'official');
assert.ok(officialAgreed.directionConfidence >= 0.9);

const officialDeptOnly = classifyDirection({
  title: 'Summer Analyst',
  department: 'Investment Banking',
});
assert.equal(officialDeptOnly.direction, 'IBD/S&T');
assert.equal(officialDeptOnly.directionCode, 'ibd_st');
assert.equal(officialDeptOnly.directionOrigin, 'official');
assert.ok(officialDeptOnly.directionConfidence >= 0.85);

const ruleOnly = classifyDirection({
  title: 'Machine Learning Engineer',
});
assert.equal(ruleOnly.direction, 'ML/AI');
assert.equal(ruleOnly.directionCode, 'ml_ai');
assert.equal(ruleOnly.directionOrigin, 'rule');

// Role title beats cost-center department.
const titleBeatsDept = classifyDirection({
  title: 'Software Engineer',
  department: 'Finance',
});
assert.equal(titleBeatsDept.direction, 'SDE');
assert.equal(titleBeatsDept.directionCode, 'sde');
assert.equal(titleBeatsDept.directionOrigin, 'rule');

// Case-sensitive AI/ML acronym avoids matching "C1.ai" or lowercase French words.
const frenchUnmatched = classifyDirection({ title: "Chargé d'affaires" });
assert.equal(frenchUnmatched.directionCode, 'unknown');
const aiRole = classifyDirection({ title: 'Applied AI Engineer' });
assert.equal(aiRole.directionCode, 'ml_ai');

// 6. Localization & formatting for both unknown and canonical codes.
assert.equal(formatDirectionCode('unknown', t), 'Not specified');
assert.equal(formatDirectionCode('sde', t), 'Software Engineering');
assert.equal(localizeJobEnum('unknown', t), 'Not specified');
assert.equal(localizeJobEnum('SDE', t), 'Software Engineering');

// 7. `normalizeFeedItem` writes `'unknown'` instead of `'Finance'` for unmatched jobs,
//    and gates `direction_code`/`direction_origin`/`direction_confidence` behind JOBS_DERIVE_DIRECTION.
function makeFeedItem(overrides: Partial<JobsFeedItem> = {}): JobsFeedItem {
  return {
    id: 'feed-t2-1',
    external_job_id: 'greenhouse:acme:1',
    source_key: 'greenhouse:acme',
    company_name: 'Acme',
    title: 'Registered Nurse',
    source_url: 'https://boards.greenhouse.io/acme/jobs/1',
    location: 'New York, NY, United States',
    country: 'United States',
    ...overrides,
  };
}

assert.equal(deriveDirectionFieldsEnabled({}), false);
assert.equal(deriveDirectionFieldsEnabled({ JOBS_DERIVE_DIRECTION: 'true' }), true);

delete process.env.JOBS_DERIVE_DIRECTION;
const unmatchedRecord = normalizeFeedItem(makeFeedItem());
assert.ok(unmatchedRecord);
assert.equal(unmatchedRecord.direction, 'unknown');
assert.equal('direction_code' in unmatchedRecord, false, 'new columns gated off before 0182');
const unmatchedPayload = toJobPayload(unmatchedRecord);
assert.equal('direction_code' in unmatchedPayload, false);

process.env.JOBS_DERIVE_DIRECTION = 'true';
try {
  const derivedUnknown = normalizeFeedItem(makeFeedItem());
  assert.ok(derivedUnknown);
  assert.equal(derivedUnknown.direction, 'unknown');
  assert.equal(derivedUnknown.direction_code, 'unknown');
  assert.equal(derivedUnknown.direction_origin, 'unknown');
  assert.equal(derivedUnknown.direction_confidence, 0);

  const derivedOfficial = normalizeFeedItem(makeFeedItem({
    title: 'Quantitative Researcher',
    department: 'Quant',
  }));
  assert.ok(derivedOfficial);
  assert.equal(derivedOfficial.direction, 'Quant');
  assert.equal(derivedOfficial.direction_code, 'quant');
  assert.equal(derivedOfficial.direction_origin, 'official');
  assert.equal(derivedOfficial.direction_confidence, 0.95);

  const payload = toJobPayload(derivedOfficial);
  assert.equal(payload.direction_code, 'quant');
  assert.equal(payload.direction_origin, 'official');
  assert.equal(payload.direction_confidence, 0.95);
} finally {
  delete process.env.JOBS_DERIVE_DIRECTION;
}

console.log('job direction tests passed');
