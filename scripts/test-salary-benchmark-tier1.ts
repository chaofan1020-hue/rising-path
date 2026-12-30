import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildSalaryBenchmarkCatalog,
  computeSalaryPercentiles,
  isInternshipJob,
  loadSalaryBenchmark,
  lookupSalaryBenchmarkFromCatalog,
  resetSalaryBenchmarkCache,
  resolveBenchmarkBand,
} from '@/lib/salary-benchmark';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

// 1. Minimum 3-sample guard
eq(
  computeSalaryPercentiles([
    { salary_range: '$140,000 - $160,000' },
    { salary_range: '$150,000 - $170,000' },
  ], 'Acme'),
  null,
  'Returns null when fewer than 3 valid salary rows exist',
);

// 2. Dominant currency filtering + P25/P50/P75 calculation
const computed = computeSalaryPercentiles([
  { salary_range: '$120,000 - $140,000' }, // mid 130k
  { salary_range: '$150,000 - $170,000' }, // mid 160k
  { salary_range: '$180,000 - $200,000' }, // mid 190k
  { salary_range: '$210,000 - $230,000' }, // mid 220k
  { salary_range: '£80,000 - £90,000' },   // non-dominant GBP excluded
  { salary_range: 'Competitive' },         // unparseable skipped
], 'Amazon');

check(Boolean(computed), 'Computes quartiles for >=3 USD samples');
eq(computed?.scope, 'company-direction', 'scope is company-direction');
eq(computed?.currency, 'USD', 'dominant currency selected');
eq(computed?.sampleSize, 4, 'excludes GBP and unparseable strings');
eq(computed?.companyName, 'Amazon', 'preserves companyName');
eq(computed?.p25, 152500, 'P25 quartile accurate');
eq(computed?.p50, 175000, 'P50 median accurate');
eq(computed?.p75, 197500, 'P75 quartile accurate');

// 3. Hourly postings are excluded from annual full-time benchmark quartiles (U6-1)
const hourlyBench = computeSalaryPercentiles([
  { salary_range: '$50 - $60 per hour' },
  { salary_range: '$60 - $70 per hour' },
  { salary_range: '$70 - $80 per hour' },
], 'HourlyCo');
eq(hourlyBench, null, 'Hourly bands excluded from annual benchmark quartiles');

// 4. Tier 1 -> Tier 2 fallback integration with mock client
async function testFallbacks() {
  resetSalaryBenchmarkCache();

  const mockTier1HitClient = {
    from(table: string) {
      assert.ok(table === 'jobs_v3' || table === 'job_salary_benchmarks', `unexpected table ${table}`);
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        in() { return chain; },
        not() { return chain; },
        limit() {
          return Promise.resolve({
            data: [
              { salary_range: '$140,000 - $160,000' },
              { salary_range: '$160,000 - $180,000' },
              { salary_range: '$180,000 - $200,000' },
            ],
            error: null,
          });
        },
        then(resolve: (val: unknown) => void) {
          resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;

  const t1 = await loadSalaryBenchmark(mockTier1HitClient, {
    company: 'Stripe',
    direction: 'SDE',
    country_code: 'US',
    experience_min_years: 3,
  });
  eq(t1?.scope, 'company-direction', 'Tier 1 returned when >=3 company rows exist');
  eq(t1?.p50, 170000, 'Tier 1 median matches');

  const mockTier2FallbackClient = {
    from(table: string) {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        not() { return chain; },
        in() {
          if (table === 'job_salary_benchmarks') {
            return chain;
          }
          return chain;
        },
        limit() {
          return Promise.resolve({ data: [{ salary_range: '$150,000 - $170,000' }], error: null });
        },
        then(resolve: (val: unknown) => void) {
          resolve({
            data: [
              {
                direction: 'SDE',
                country_code: 'US',
                experience_band: 'mid',
                currency: 'USD',
                sample_size: 420,
                p25: 135000,
                p50: 160000,
                p75: 190000,
              },
            ],
            error: null,
          });
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;

  const t2 = await loadSalaryBenchmark(mockTier2FallbackClient, {
    company: 'SmallCo',
    direction: 'SDE',
    country_code: 'US',
    experience_min_years: 3,
  });
  eq(t2?.scope, 'country', 'Falls back to Tier 2 job_salary_benchmarks when Tier 1 has <3 samples');
  eq(t2?.p50, 160000, 'Tier 2 P50 preserved');

  // 5. Stage S10-1: resolveBenchmarkBand, internship exclusion, and O(1) catalog lookup
  eq(resolveBenchmarkBand({ experience_min_years: null, employment_kind: '校招', title: 'Software Development Engineer, Early Career - 2027 (US)' }), 'entry', 'Early Career / 校招 resolves to entry band');
  eq(resolveBenchmarkBand({ experience_min_years: null, title: 'Staff Software Engineer' }), 'lead', 'Staff resolves to lead band');
  eq(resolveBenchmarkBand({ experience_min_years: null, title: 'Senior Backend Engineer' }), 'senior', 'Senior resolves to senior band');
  eq(isInternshipJob({ employment_kind: '实习', title: 'Software Engineer' }), true, 'employment_kind=实习 detected as intern');
  eq(isInternshipJob({ employment_kind: 'unknown', title: 'Summer 2027 Software Engineer Intern' }), true, 'Intern title detected');
  eq(isInternshipJob({ employment_kind: '校招', title: 'Software Engineer, New Grad (2027)' }), false, 'New Grad is not intern');

  const catalog = buildSalaryBenchmarkCatalog([
    { direction: 'co:amazon|tr:cs_swe', country_code: 'US', experience_band: 'any', currency: 'USD', sample_size: 400, p25: 165000, p50: 195000, p75: 230000 },
    { direction: 'tr:cs_swe', country_code: 'US', experience_band: 'entry', currency: 'USD', sample_size: 520, p25: 118000, p50: 135000, p75: 155000 },
    { direction: 'co:google|tr:cs_swe', country_code: 'US', experience_band: 'entry', currency: 'USD', sample_size: 25, p25: 138000, p50: 152000, p75: 168000 },
    { direction: 'fn:engineering', country_code: 'US', experience_band: 'any', currency: 'USD', sample_size: 50000, p25: 126000, p50: 160000, p75: 200000 },
  ]);

  // Amazon Early Career (entry) should pick exact-band `tr:cs_swe/entry` ($118k-$155k) over senior-heavy `co:amazon|tr:cs_swe/any` ($165k-$230k)
  const amazonNewGrad = lookupSalaryBenchmarkFromCatalog(catalog, {
    company: 'Amazon',
    specialty_tags: ['cs_swe', 'cs_ai_ml'],
    job_function: 'engineering',
    country_code: 'US',
    employment_kind: '校招',
    title: 'Software Development Engineer, Machine Learning/Automated Reasoning, Early Career - 2027 (US)',
  });
  eq(amazonNewGrad?.band, 'entry', 'Amazon Early Career uses entry band');
  eq(amazonNewGrad?.p25, 118000, 'Amazon Early Career uses entry P25 instead of senior-skewed company any');
  eq(amazonNewGrad?.scope, 'country', 'Amazon Early Career falls back cleanly to market track entry');

  // Google Early Career has its own exact-band company bucket -> wins over market track entry
  const googleNewGrad = lookupSalaryBenchmarkFromCatalog(catalog, {
    company: 'Google',
    specialty_tags: ['cs_swe'],
    job_function: 'engineering',
    country_code: 'US',
    employment_kind: '校招',
    title: 'Software Engineer, Early Career (2027)',
  });
  eq(googleNewGrad?.scope, 'company-direction', 'Exact-band company track beats market track');
  eq(googleNewGrad?.companyName, 'Google', 'Company name attached');
  eq(googleNewGrad?.p50, 152000, 'Company exact-band P50 selected');

  // Internships never receive annual full-time benchmarks
  const internBench = lookupSalaryBenchmarkFromCatalog(catalog, {
    company: 'Amazon',
    specialty_tags: ['cs_swe'],
    country_code: 'US',
    employment_kind: '实习',
    title: 'Software Development Engineer Intern - Summer 2027',
  });
  eq(internBench, null, 'Internship returns null for annual benchmark');

  // Country mismatch returns null when requireCountryMatch=true (default)
  const jpBench = lookupSalaryBenchmarkFromCatalog(catalog, {
    company: 'Amazon',
    specialty_tags: ['cs_swe'],
    country_code: 'JP',
    title: 'Software Engineer',
  });
  eq(jpBench, null, 'Never attaches USD benchmark to JP posting');
}

testFallbacks().then(() => {
  console.log(`test-salary-benchmark-tier1: ${passed} checks passed`);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
