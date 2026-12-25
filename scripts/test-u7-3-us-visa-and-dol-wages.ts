import assert from 'node:assert/strict';
import {
  buildSponsorshipLookupIndex,
  lookupCompanySponsorship,
  lookupCompanyUsVisaProfile,
  type CompanySponsorshipRecord,
} from '@/lib/company-sponsorship-service';
import {
  evaluatePublishedSalaryVsDolLevels,
  extractUsStateCode,
  resolveDolTrackKeys,
  selectBestDolWageIntelligence,
  type DolWageBenchmarkRow,
} from '@/lib/dol-wage-service';
import { inspectJobFilterParams, parseJobFilters } from '@/lib/job-filter-params';
import { buildJobDetailIntelligence } from '@/lib/job-detail-intelligence';

function testUsVisaFourPieceIndex() {
  const rows: CompanySponsorshipRecord[] = [
    {
      company_id: 101,
      company_name: 'Google',
      country_code: 'US',
      program: 'us_h1b',
      status: 'verified',
      filings_3yr: 18500,
      initial_approvals_3yr: 4200,
      continuing_approvals_3yr: 14300,
      approval_rate: 0.992,
      license_rating: null,
      fiscal_years: ['2022', '2023', '2024', '2025'],
      source_name: 'USCIS H-1B Employer Data Hub',
      source_url: 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub',
      active_jobs: 2400,
    },
    {
      company_id: 101,
      company_name: 'Google',
      country_code: 'US',
      program: 'us_perm',
      status: 'verified',
      filings_3yr: 5200,
      initial_approvals_3yr: 5200,
      continuing_approvals_3yr: 0,
      approval_rate: 0.978,
      license_rating: null,
      fiscal_years: ['2024', '2025', '2026'],
      source_name: 'US DOL OFLC PERM Disclosure Data',
      source_url: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
      active_jobs: 2400,
    },
    {
      company_id: 101,
      company_name: 'Google',
      country_code: 'US',
      program: 'us_everify',
      status: 'verified',
      filings_3yr: 120,
      initial_approvals_3yr: 0,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: 'STEM OPT Eligible',
      fiscal_years: ['2026'],
      matched_employer_names: ['Google participates in E-Verify to confirm work authorization.'],
      source_name: 'Direct Employer Official ATS E-Verify Notice',
      source_url: 'https://careers.google.com',
      active_jobs: 2400,
    },
    {
      company_id: 202,
      company_name: 'Broad Institute',
      country_code: 'US',
      program: 'us_cap_exempt',
      status: 'verified',
      filings_3yr: 48,
      initial_approvals_3yr: 0,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: 'research_org',
      fiscal_years: ['2025', '2026'],
      source_name: 'US DOL OFLC ACWIA Prevailing Wage Disclosure',
      source_url: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
      active_jobs: 85,
    },
    {
      company_id: 101,
      company_name: 'Google',
      country_code: 'GB',
      program: 'uk_skilled_worker',
      status: 'verified',
      filings_3yr: 0,
      initial_approvals_3yr: 0,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: 'A rating',
      fiscal_years: [],
      source_name: 'UK Home Office',
      source_url: 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers',
      active_jobs: 2400,
    },
  ];

  const idx = buildSponsorshipLookupIndex(rows);

  // 1. Primary US lookup MUST stay us_h1b (never overwritten by us_perm/us_everify)
  const primaryUs = lookupCompanySponsorship(idx, 101, 'Google', 'US');
  assert.equal(primaryUs?.program, 'us_h1b');
  assert.equal(primaryUs?.filings_3yr, 18500);

  // 2. Country isolation: UK lookup returns uk_skilled_worker, DE returns null
  assert.equal(lookupCompanySponsorship(idx, 101, 'Google', 'GB')?.program, 'uk_skilled_worker');
  assert.equal(lookupCompanySponsorship(idx, 101, 'Google', 'DE'), null);

  // 3. Full 4-piece bundle lookup
  const googleUs = lookupCompanyUsVisaProfile(idx, 101, 'Google');
  assert.ok(googleUs);
  assert.equal(googleUs.h1b?.filings3yr, 18500);
  assert.equal(googleUs.perm?.certified3yr, 5200);
  assert.equal(googleUs.perm?.approvalRate, 0.978);
  assert.equal(googleUs.eVerify?.attestingJobs, 120);
  assert.match(googleUs.eVerify?.quote ?? '', /E-Verify/);
  assert.equal(googleUs.capExempt, null);

  // 4. Cap-exempt research institute included in qualified US list AND cap_exempt program index
  const broadUs = lookupCompanyUsVisaProfile(idx, 202, 'Broad Institute');
  assert.ok(broadUs);
  assert.equal(broadUs.capExempt?.basis, 'research_org');
  assert.equal(broadUs.capExempt?.acwiaFilings, 48);
  assert.ok(idx.qualifiedCompanyNamesByCountry.get('US')?.includes('Broad Institute'));
  assert.deepEqual(idx.qualifiedCompanyNamesByProgram.get('us_cap_exempt'), ['Broad Institute']);
  assert.deepEqual(idx.qualifiedCompanyNamesByProgram.get('us_perm'), ['Google']);
  assert.deepEqual(idx.qualifiedCompanyNamesByProgram.get('us_everify'), ['Google']);

  console.log('PASS testUsVisaFourPieceIndex');
}

function testDolStateAndTrackHelpers() {
  assert.equal(extractUsStateCode('San Francisco, CA', null), 'CA');
  assert.equal(extractUsStateCode('New York, NY; Remote', null), 'NY');
  assert.equal(extractUsStateCode('United States - Massachusetts', null), 'MA');
  assert.equal(extractUsStateCode('Seattle, Washington', null), 'WA');
  assert.equal(extractUsStateCode('Austin', 'Austin'), 'TX');
  assert.equal(extractUsStateCode('Washington, DC', null), 'DC');
  assert.equal(extractUsStateCode('London, United Kingdom', null), null);

  assert.deepEqual(
    resolveDolTrackKeys({ direction_code: 'ml_ai', direction: 'ML/AI', job_function: 'data' }),
    ['ml_ai', 'fn:data'],
  );
  assert.deepEqual(
    resolveDolTrackKeys({ direction_code: 'unknown', direction: 'unknown', job_function: 'finance' }),
    ['fn:finance'],
  );

  const levels = { pwLevel1: 110_000, pwLevel2: 142_000, pwLevel3: 174_000, pwLevel4: 206_000 };
  assert.equal(evaluatePublishedSalaryVsDolLevels(95_000, levels), 'below_l1');
  assert.equal(evaluatePublishedSalaryVsDolLevels(125_000, levels), 'meets_l1');
  assert.equal(evaluatePublishedSalaryVsDolLevels(155_000, levels), 'meets_l2');
  assert.equal(evaluatePublishedSalaryVsDolLevels(185_000, levels), 'meets_l3');
  assert.equal(evaluatePublishedSalaryVsDolLevels(220_000, levels), 'meets_l4');
  assert.equal(evaluatePublishedSalaryVsDolLevels(null, levels), null);

  console.log('PASS testDolStateAndTrackHelpers');
}

function testDolWageWaterfall() {
  const mkRow = (over: Partial<DolWageBenchmarkRow>): DolWageBenchmarkRow => ({
    scope_type: 'track_us',
    company_id: null,
    track_key: 'sde',
    soc_code: '15-1252',
    soc_title: 'Software Developers',
    state_code: 'US',
    pw_level_1: 100_000,
    pw_level_2: 128_000,
    pw_level_3: 156_000,
    pw_level_4: 184_000,
    lca_actual_p25: 130_000,
    lca_actual_p50: 158_000,
    lca_actual_p75: 192_000,
    lca_sample_size: 42000,
    dominant_wage_level: 'Level II',
    wage_year: '2026-2027',
    lca_fiscal_years: ['2025', '2026'],
    source_name: 'US DOL OFLC 2026-2027 & LCA FY25-26',
    source_url: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
    ...over,
  });

  const marketMap = new Map<string, DolWageBenchmarkRow>([
    ['sde::US', mkRow({})],
    ['sde::CA', mkRow({ scope_type: 'track_state', state_code: 'CA', pw_level_1: 122_000, pw_level_2: 155_000, pw_level_3: 188_000, pw_level_4: 221_000, lca_actual_p50: 185_000 })],
  ]);

  // Tier 1: employer_track_state wins (inherits CA 2026-27 OFLC Level I-IV when pw_level_* null on employer row)
  const empRows: DolWageBenchmarkRow[] = [
    mkRow({ scope_type: 'employer_track_state', company_id: 101, state_code: 'CA', pw_level_1: null, pw_level_2: null, pw_level_3: null, pw_level_4: null, lca_actual_p25: 182_000, lca_actual_p50: 210_000, lca_actual_p75: 245_000, lca_sample_size: 620, dominant_wage_level: 'Level III' }),
    mkRow({ scope_type: 'employer_track_us', company_id: 101, state_code: 'US', pw_level_1: null, pw_level_2: null, pw_level_3: null, pw_level_4: null, lca_actual_p25: 168_000, lca_actual_p50: 196_000, lca_actual_p75: 230_000, lca_sample_size: 1400, dominant_wage_level: 'Level II' }),
  ];
  const t1 = selectBestDolWageIntelligence({
    trackKeys: ['sde', 'fn:engineering'],
    stateCode: 'CA',
    employerRows: empRows,
    marketMap,
    publishedAnnualUsd: 195_000,
  });
  assert.equal(t1?.scope, 'employer_track_state');
  assert.equal(t1?.lcaActualP50, 210_000);
  assert.equal(t1?.publishedVsDolLevel, 'meets_l3');

  // Tier 2: employer_track_us when state has no employer rows, inherits NY/US PW levels
  const t2 = selectBestDolWageIntelligence({
    trackKeys: ['sde'],
    stateCode: 'TX',
    employerRows: empRows,
    marketMap,
    publishedAnnualUsd: 140_000,
  });
  assert.equal(t2?.scope, 'employer_track_us');
  assert.equal(t2?.lcaActualP50, 196_000);
  assert.equal(t2?.pwLevel2, 128_000);
  assert.equal(t2?.publishedVsDolLevel, 'meets_l2');

  // Tier 3: market track_state when no employer rows
  const t3 = selectBestDolWageIntelligence({
    trackKeys: ['sde'],
    stateCode: 'CA',
    employerRows: [],
    marketMap,
    publishedAnnualUsd: 160_000,
  });
  assert.equal(t3?.scope, 'track_state');
  assert.equal(t3?.stateCode, 'CA');
  assert.equal(t3?.pwLevel2, 155_000);
  assert.equal(t3?.publishedVsDolLevel, 'meets_l2');

  // Detail intelligence passes through usVisaProfile and dolWage cleanly
  const intel = buildJobDetailIntelligence({
    job: { title: 'Software Engineer', company: 'Google', country_code: 'US', salary_range: '$180,000 - $210,000' },
    companyRow: { quality_tier: 'S' },
    salaryBenchmark: null,
    linkCheck: null,
    companyMomentum: null,
    dolWage: t1,
  });
  assert.equal(intel.dolWage?.socCode, '15-1252');

  console.log('PASS testDolWageWaterfall');
}

function testFilterParamsU73() {
  for (const val of ['perm', 'cap_exempt', 'everify'] as const) {
    const sp = new URLSearchParams(`sponsorship=${val}`);
    const check = inspectJobFilterParams(sp);
    assert.equal(check.invalid.length, 0, `expected ${val} to be valid`);
    const parsed = parseJobFilters(sp);
    assert.deepEqual(parsed.sponsors, [val]);
  }
  const bad = inspectJobFilterParams(new URLSearchParams('sponsorship=fake_visa'));
  assert.equal(bad.invalid.length, 1);

  console.log('PASS testFilterParamsU73');
}

testUsVisaFourPieceIndex();
testDolStateAndTrackHelpers();
testDolWageWaterfall();
testFilterParamsU73();
console.log('ALL U7-3 BACKEND TESTS PASSED');
