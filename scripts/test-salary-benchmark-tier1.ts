import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeSalaryPercentiles,
  loadSalaryBenchmark,
  resetSalaryBenchmarkCache,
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

// 3. Hourly normalization works seamlessly
const hourlyBench = computeSalaryPercentiles([
  { salary_range: '$50 - $60 per hour' }, // ~114.4k
  { salary_range: '$60 - $70 per hour' }, // ~135.2k
  { salary_range: '$70 - $80 per hour' }, // ~156.0k
], 'HourlyCo');
check(Boolean(hourlyBench) && hourlyBench!.p50 > 130000 && hourlyBench!.p50 < 140000, 'Hourly bands annualized cleanly');

// 4. Tier 1 -> Tier 2 fallback integration with mock client
async function testFallbacks() {
  resetSalaryBenchmarkCache();

  const mockTier1HitClient = {
    from(table: string) {
      assert.equal(table, 'jobs_v3');
      const chain = {
        select() { return chain; },
        eq() { return chain; },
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
}

testFallbacks().then(() => {
  console.log(`test-salary-benchmark-tier1: ${passed} checks passed`);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
