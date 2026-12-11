import assert from 'node:assert/strict';
import { readSponsorshipV2 } from '@/lib/job-card-v2';
import {
  buildSponsorshipLookupIndex,
  lookupCompanySponsorship,
  qualifiesForLikelySponsor,
  toCompanySponsorshipHistory,
  type CompanySponsorshipRecord,
} from '@/lib/company-sponsorship-service';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

const smallUsTransferOnly: CompanySponsorshipRecord = {
  company_id: 101,
  company_name: 'Small Transfer Co',
  country_code: 'US',
  program: 'us_h1b',
  status: 'verified',
  filings_3yr: 3,
  initial_approvals_3yr: 0,
  continuing_approvals_3yr: 3,
  approval_rate: 1,
  license_rating: null,
  fiscal_years: ['2022', '2023'],
  source_name: 'USCIS H-1B Employer Data Hub',
  source_url: 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub',
};

const qualifiedByFilings: CompanySponsorshipRecord = {
  ...smallUsTransferOnly,
  company_id: 102,
  company_name: 'Mid Employer',
  filings_3yr: 5,
  initial_approvals_3yr: 0,
};

const qualifiedByInitial: CompanySponsorshipRecord = {
  ...smallUsTransferOnly,
  company_id: 103,
  company_name: 'Startup New Hire',
  filings_3yr: 2,
  initial_approvals_3yr: 2,
};

const amazonUs: CompanySponsorshipRecord = {
  company_id: 2,
  company_name: 'Amazon',
  country_code: 'US',
  program: 'us_h1b',
  status: 'verified',
  filings_3yr: 27168,
  initial_approvals_3yr: 6119,
  continuing_approvals_3yr: 21049,
  approval_rate: 0.982,
  license_rating: null,
  fiscal_years: ['2022', '2023'],
  source_name: 'USCIS H-1B Employer Data Hub',
  source_url: 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub',
};

const googleUk: CompanySponsorshipRecord = {
  company_id: 2032,
  company_name: 'Google',
  country_code: 'GB',
  program: 'uk_skilled_worker',
  status: 'verified',
  filings_3yr: 0,
  initial_approvals_3yr: 0,
  continuing_approvals_3yr: 0,
  approval_rate: null,
  license_rating: 'A (Premium)',
  fiscal_years: [],
  source_name: 'UK Home Office Register of Licensed Sponsors',
  source_url: 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers',
};

// 1. Thresholds for likely sponsorship
eq(qualifiesForLikelySponsor(smallUsTransferOnly), false, 'filings=3 initial=0 does not qualify likely');
eq(qualifiesForLikelySponsor(qualifiedByFilings), true, 'filings=5 qualifies likely');
eq(qualifiesForLikelySponsor(qualifiedByInitial), true, 'initial=2 qualifies likely');
eq(qualifiesForLikelySponsor(googleUk), true, 'UK Skilled Worker active license qualifies likely');
eq(qualifiesForLikelySponsor({ ...googleUk, status: 'revoked' }), false, 'revoked license rejected');

// 2. Country-isolated lookup index
const index = buildSponsorshipLookupIndex([smallUsTransferOnly, amazonUs, googleUk]);
check(lookupCompanySponsorship(index, 2, 'Amazon', 'US') !== null, 'Amazon US found by company_id + country');
check(lookupCompanySponsorship(index, null, 'amazon', 'US') !== null, 'Amazon US found case-insensitively by company name');
eq(lookupCompanySponsorship(index, 2, 'Amazon', 'SG'), null, 'Amazon US never leaks to SG');
eq(lookupCompanySponsorship(index, 2, 'Amazon', 'CN'), null, 'Amazon US never leaks to CN');
check(index.qualifiedCompanyNamesByCountry.get('US')?.includes('Amazon'), 'qualified US names include Amazon');
check(!index.qualifiedCompanyNamesByCountry.get('US')?.includes('Small Transfer Co'), 'qualified US names exclude below-threshold employer');

// 3. Strict precedence: JD refusal / ITAR always overrides company US history
const itarOverride = readSponsorshipV2(
  'no',
  { fields: { sponsorship: { status: 'verified', source: 'official_description', reason: 'export_control_itar', quote: 'ITAR controlled defense program.' } } },
  toCompanySponsorshipHistory(amazonUs),
  'US',
);
eq(itarOverride.kind, 'no', 'ITAR JD overrides Amazon US H-1B history');
eq(itarOverride.basis, 'jd', 'ITAR basis is jd');
eq(itarOverride.reason, 'export_control_itar', 'reason preserved');
eq(itarOverride.quote, 'ITAR controlled defense program.', 'quote preserved');

// 4. Explicit yes keeps JD quote and reason
const explicitYes = readSponsorshipV2(
  'yes',
  { fields: { sponsorship: { status: 'verified', source: 'official_description', reason: 'explicit_yes', quote: 'We will sponsor H-1B visas.' } } },
  toCompanySponsorshipHistory(amazonUs),
  'US',
);
eq(explicitYes.kind, 'explicit', 'explicit yes kind');
eq(explicitYes.basis, 'jd', 'explicit yes basis');
eq(explicitYes.quote, 'We will sponsor H-1B visas.', 'explicit yes quote preserved');

// 5. Unstated JD + qualifying US history -> likely with full USCIS stats
const likelyUs = readSponsorshipV2(
  'unknown',
  null,
  toCompanySponsorshipHistory(amazonUs),
  'US',
);
eq(likelyUs.kind, 'likely', 'Amazon unstated US JD -> likely');
eq(likelyUs.basis, 'company_history', 'likely basis is company_history');
eq(likelyUs.program, 'us_h1b', 'program preserved');
eq(likelyUs.filings3yr, 27168, 'filings3yr populated');
eq(likelyUs.initialApprovals3yr, 6119, 'initialApprovals3yr populated');
eq(likelyUs.approvalRate, 0.982, 'approvalRate populated');

// 6. Unstated JD + UK Skilled Worker license -> likely with rating
const likelyGb = readSponsorshipV2(
  'unknown',
  null,
  toCompanySponsorshipHistory(googleUk),
  'GB',
);
eq(likelyGb.kind, 'likely', 'Google unstated GB JD -> likely');
eq(likelyGb.program, 'uk_skilled_worker', 'UK program populated');
eq(likelyGb.licenseRating, 'A (Premium)', 'UK license rating populated');

// 7. Country isolation & CN non-visa noise reduction
const sgUnknown = readSponsorshipV2(
  'unknown',
  null,
  toCompanySponsorshipHistory(lookupCompanySponsorship(index, 2, 'Amazon', 'SG')),
  'SG',
);
eq(sgUnknown.kind, 'unknown', 'SG without local record stays unknown');
eq(sgUnknown.notApplicable ?? false, false, 'SG not marked CN-notApplicable');

const cnNotApplicable = readSponsorshipV2(
  'unknown',
  null,
  toCompanySponsorshipHistory(lookupCompanySponsorship(index, 2, 'Amazon', 'CN')),
  'CN',
);
eq(cnNotApplicable.kind, 'unknown', 'CN stays unknown');
eq(cnNotApplicable.notApplicable, true, 'CN unknown flagged notApplicable for UI noise reduction');

console.log(`test-sponsorship-fusion: ${passed} checks passed`);
