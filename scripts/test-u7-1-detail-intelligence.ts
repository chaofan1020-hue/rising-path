import assert from 'node:assert/strict';
import {
  buildCompensationIntelligence,
  buildHiringIntelBrief,
  buildJobDetailIntelligence,
  classifyAtsChannel,
  classifyHiringPace,
  computePostingIntelligence,
  evaluateVisaSalaryThreshold,
  extractCertifications,
  extractCohortSignal,
  extractExplicitLevel,
} from '@/lib/job-detail-intelligence';

const NOW = Date.parse('2026-12-25T12:00:00Z');
let passed = 0;

function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

check('posting freshness classifies fresh_req / active / aging / evergreen / unknown cleanly', () => {
  const fresh = computePostingIntelligence(
    { posted_at: '2026-12-24T00:00:00Z' },
    { status: 200, checkedAt: '2026-12-25T10:00:00Z', stale: false, availability: 'valid', health: 'healthy', failures: 0 },
    NOW,
  );
  assert.equal(fresh.freshness, 'fresh_req');
  assert.equal(fresh.ageDays, 1);
  assert.equal(fresh.verifiedLink, true);
  assert.equal(fresh.isDirectEmployer, true);

  const active = computePostingIntelligence({ posted_at: '2026-12-10T00:00:00Z' }, null, NOW);
  assert.equal(active.freshness, 'active');
  assert.equal(active.ageDays, 15);

  const aging = computePostingIntelligence({ posted_at: '2026-11-10T00:00:00Z' }, null, NOW);
  assert.equal(aging.freshness, 'aging');

  const evergreen = computePostingIntelligence({ first_seen_at: '2026-09-20T00:00:00Z' }, null, NOW);
  assert.equal(evergreen.freshness, 'evergreen');
  assert.equal(evergreen.ageBasis, 'first_seen_at');
  assert.ok((evergreen.ageDays ?? 0) > 60);

  const unknown = computePostingIntelligence({}, null, NOW);
  assert.equal(unknown.freshness, 'unknown');
  assert.equal(unknown.ageDays, null);
});

check('ATS channel classifier separates fast no-account ATS vs account-portal ATS vs direct', () => {
  assert.deepEqual(classifyAtsChannel('https://boards.greenhouse.io/stripe/jobs/123'), {
    vendor: 'greenhouse',
    label: 'Greenhouse',
    friction: 'fast',
  });
  assert.deepEqual(classifyAtsChannel('https://jobs.ashbyhq.com/openai/abc'), {
    vendor: 'ashby',
    label: 'Ashby',
    friction: 'fast',
  });
  assert.deepEqual(classifyAtsChannel('https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIA/job/123'), {
    vendor: 'workday',
    label: 'Workday',
    friction: 'account',
  });
  assert.deepEqual(classifyAtsChannel('https://careers.google.com/jobs/123'), {
    vendor: 'direct',
    label: 'Direct',
    friction: 'standard',
  });
});

check('cohort extractor finds explicit season+year on internships/new-grad without false positives on senior roles', () => {
  const summer = extractCohortSignal('Software Engineering Intern, Summer 2027', '', '实习');
  assert.deepEqual(summer, { year: 2027, season: 'summer', label: 'Summer 2027' });

  const grad = extractCohortSignal('Graduate Analyst - Class of 2027', '', '校招');
  assert.deepEqual(grad, { year: 2027, season: 'grad', label: 'New Grad 2027' });

  const offCycle = extractCohortSignal('Off-Cycle Intern, M&A (Fall 2026)', '', '实习');
  assert.equal(offCycle?.year, 2026);
  assert.equal(offCycle?.season, 'fall');

  const seniorNoCohort = extractCohortSignal('Staff Software Engineer', 'We launched our 2027 product roadmap.', '社招');
  assert.equal(seniorNoCohort, null);
});

check('certifications extractor detects finance/cloud/security certs without noisy false positives', () => {
  const certs = extractCertifications(
    'Requirements: CFA Level II or FRM preferred. Series 7 and Series 63 license required. AWS Certified Solutions Architect or CISSP is a plus.',
  );
  assert.deepEqual(certs, ['CFA', 'FRM', 'Series 7', 'Series 63', 'AWS Certified', 'CISSP']);

  const none = extractCertifications('Great team player who excels in Python and SQL.');
  assert.deepEqual(none, []);
});

check('explicit level distinguishes IB Associate from tech L5 / standard entry Associate', () => {
  const ib = extractExplicitLevel('Investment Banking Associate', 'Goldman Sachs', 'IBD/S&T');
  assert.equal(ib?.code, 'Associate');
  assert.equal(ib?.band, 'mid');
  assert.equal(ib?.noteKey, 'ib_associate');

  const l5 = extractExplicitLevel('Software Engineer (L5)', 'Google', 'SDE');
  assert.equal(l5?.code, 'L5');
  assert.equal(l5?.band, 'senior');
  assert.equal(l5?.noteKey, 'tech_level');

  const retailIgnored = extractExplicitLevel('Retail Store Associate', 'Acme', 'Sales');
  assert.equal(retailIgnored, null);
});

check('2026 statutory visa salary thresholds verify GB / DE / NL / SG strictly in local currency', () => {
  const ukStd = evaluateVisaSalaryThreshold({
    countryCode: 'GB',
    published: { min: 55_000, max: 65_000, mid: 60_000, currency: 'GBP', interval: 'year', annualMin: 55_000, annualMax: 65_000, annualMid: 60_000 },
  });
  assert.equal(ukStd?.programKey, 'uk_skilled_worker');
  assert.equal(ukStd?.status, 'meets_standard');

  const ukGrad = evaluateVisaSalaryThreshold({
    countryCode: 'GB',
    published: { min: 34_000, max: 38_000, mid: 36_000, currency: 'GBP', interval: 'year', annualMin: 34_000, annualMax: 38_000, annualMid: 36_000 },
  });
  assert.equal(ukGrad?.status, 'meets_graduate');

  const deGrad = evaluateVisaSalaryThreshold({
    countryCode: 'DE',
    published: { min: 44_000, max: 48_000, mid: 46_000, currency: 'EUR', interval: 'year', annualMin: 44_000, annualMax: 48_000, annualMid: 46_000 },
  });
  assert.equal(deGrad?.programKey, 'de_blue_card');
  assert.equal(deGrad?.status, 'meets_graduate');

  const sgFinBelow = evaluateVisaSalaryThreshold({
    countryCode: 'SG',
    direction: 'Finance',
    published: { min: 5_800, max: 6_000, mid: 5_900, currency: 'SGD', interval: 'month', annualMin: 69_600, annualMax: 72_000, annualMid: 70_800 },
  });
  assert.equal(sgFinBelow?.programKey, 'sg_ep');
  assert.equal(sgFinBelow?.standardThreshold, 6_200);
  assert.equal(sgFinBelow?.status, 'below_standard');

  // Never compare USD against UK GBP threshold
  const wrongCurrency = evaluateVisaSalaryThreshold({
    countryCode: 'GB',
    published: { min: 90_000, max: 110_000, mid: 100_000, currency: 'USD', interval: 'year', annualMin: 90_000, annualMax: 110_000, annualMid: 100_000 },
  });
  assert.equal(wrongCurrency, null);
});

check('compensation intelligence computes apples-to-apples P50 delta and refuses cross-currency delta', () => {
  const sameCurrency = buildCompensationIntelligence({
    salary_range: '$180,000 - $220,000',
    country_code: 'US',
    direction: 'SDE',
    salaryBenchmark: {
      sampleSize: 1240,
      currency: 'USD',
      p25: 140_000,
      p50: 170_000,
      p75: 205_000,
      scope: 'country',
      band: 'mid',
    },
  });
  assert.equal(sameCurrency.published?.annualMid, 200_000);
  assert.equal(sameCurrency.comparison?.deltaPctVsP50, 18);
  assert.equal(sameCurrency.comparison?.bandPosition, 'p50_p75');

  const diffCurrency = buildCompensationIntelligence({
    salary_range: '€60,000 - €72,000',
    country_code: 'DE',
    salaryBenchmark: {
      sampleSize: 800,
      currency: 'USD',
      p25: 120_000,
      p50: 150_000,
      p75: 185_000,
      scope: 'any-country',
      band: 'any',
    },
  });
  assert.equal(diffCurrency.comparison, null);
  assert.equal(diffCurrency.visaSalaryCheck?.status, 'meets_standard');
});

check('hiring pace & curated DNA/region brief return locale-neutral slugs', () => {
  assert.equal(classifyHiringPace(100, 25, 40), 'surging');
  assert.equal(classifyHiringPace(50, 2, 10), 'active');
  assert.equal(classifyHiringPace(50, 0, 2), 'steady');
  assert.equal(classifyHiringPace(50, 0, 0), 'quiet');

  const brief = buildHiringIntelBrief({ company: 'NVIDIA', qualityTier: null, countryCode: 'US' });
  assert.equal(brief.companyTier, 'S');
  assert.equal(brief.dnaKey, 'nvidia');
  assert.equal(brief.regionCode, 'US');
});

check('end-to-end buildJobDetailIntelligence wires all 6 sections cleanly', () => {
  const intel = buildJobDetailIntelligence({
    job: {
      title: 'Quantitative Research Intern (Summer 2027)',
      company: 'Jane Street',
      direction: 'Quant',
      job_function: 'data',
      country_code: 'GB',
      salary_range: '£80,000 - £100,000',
      apply_url: 'https://boards.greenhouse.io/janestreet/jobs/999',
      posted_at: '2026-12-24T10:00:00Z',
      employment_kind: '实习',
      description: 'Strong probability and CFA or FRM welcome.',
      requirements_structured: null,
    },
    companyRow: { quality_tier: 'S' },
    salaryBenchmark: {
      sampleSize: 420,
      currency: 'GBP',
      p25: 55_000,
      p50: 75_000,
      p75: 95_000,
      scope: 'country',
      band: 'entry',
    },
    linkCheck: { status: 200, checkedAt: '2026-12-25T09:00:00Z', stale: false, availability: 'valid', health: 'healthy', failures: 0 },
    companyMomentum: { activeJobs: 428, new14d: 35, new30d: 82, internNewgradJobs: 112, countriesCount: 4, pace: 'active' },
    nowMs: NOW,
  });

  assert.equal(intel.posting.freshness, 'fresh_req');
  assert.equal(intel.ats.friction, 'fast');
  assert.equal(intel.roleSignals.cohort?.label, 'Summer 2027');
  assert.deepEqual(intel.roleSignals.certifications, ['CFA', 'FRM']);
  assert.equal(intel.compensation.comparison?.bandPosition, 'p50_p75');
  assert.equal(intel.compensation.visaSalaryCheck?.status, 'meets_standard');
  assert.equal(intel.hiringIntel.dnaKey, 'jane_street');
  assert.equal(intel.hiringIntel.regionCode, 'GB');
});

console.log(`\nALL ${passed} U7-1 DETAIL INTELLIGENCE CHECKS PASSED`);
