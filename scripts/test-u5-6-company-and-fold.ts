import assert from 'node:assert/strict';
import {
  buildFoldGroupKey,
  foldCrossLocationJobs,
  normalizeFoldTitle,
} from '@/lib/job-cross-location-fold';
import { aggregateCompanyJobStats } from '@/lib/company-hub';
import {
  buildSponsorshipLookupIndex,
  lookupCompanySponsorshipAllCountries,
} from '@/lib/company-sponsorship-service';
import { buildJobsListCacheKey } from '@/lib/jobs-list-cache';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// 1. Title normalization & conservative fold key
test('normalizeFoldTitle normalizes case, whitespace, and en/em dashes', () => {
  assert.equal(normalizeFoldTitle('  Software   Engineer – Backend '), 'software engineer - backend');
  assert.equal(normalizeFoldTitle('Software Engineer — Backend'), 'software engineer - backend');
  assert.notEqual(
    normalizeFoldTitle('Software Engineer (Frontend)'),
    normalizeFoldTitle('Software Engineer (Backend)'),
  );
});

test('buildFoldGroupKey requires both company and title', () => {
  assert.equal(buildFoldGroupKey('Google', 'Software Engineer'), 'google::software engineer');
  assert.equal(buildFoldGroupKey('', 'Software Engineer'), null);
  assert.equal(buildFoldGroupKey('Google', '   '), null);
});

// 2. Cross-location folding behavior
test('foldCrossLocationJobs collapses multi-location identical roles preserving primary order', () => {
  const rows = [
    { id: 101, company: 'Google', title: 'Software Engineer', city: 'Mountain View', country_code: 'US', workplace_type: 'hybrid', salary_range: '$180K-$240K', posted_at: '2026-12-24T00:00:00Z' },
    { id: 201, company: 'Stripe', title: 'Backend Engineer', city: 'San Francisco', country_code: 'US', workplace_type: 'hybrid', salary_range: '$200K-$260K', posted_at: '2026-12-24T00:00:00Z' },
    { id: 102, company: 'Google', title: 'Software  Engineer', city: 'New York', country_code: 'US', workplace_type: 'hybrid', salary_range: '$190K-$250K', posted_at: '2026-12-23T00:00:00Z' },
    { id: 103, company: 'Google', title: 'Software Engineer', city: 'London', country_code: 'GB', workplace_type: 'onsite', salary_range: null, posted_at: '2026-12-22T00:00:00Z' },
    { id: 104, company: 'Google', title: 'Software Engineer (Frontend)', city: 'Seattle', country_code: 'US', workplace_type: 'hybrid', salary_range: null, posted_at: '2026-12-22T00:00:00Z' },
  ];

  const folded = foldCrossLocationJobs(rows);
  assert.equal(folded.length, 3);
  assert.equal(folded[0].primary.id, 101);
  assert.equal(folded[0].collapsedCount, 2);
  assert.ok(folded[0].locationGroup);
  assert.equal(folded[0].locationGroup.count, 3);
  assert.equal(folded[0].locationGroup.distinct_locations, 3);
  assert.deepEqual(
    folded[0].locationGroup.locations.map((l) => [l.id, l.label]),
    [
      [101, 'Mountain View, US'],
      [102, 'New York, US'],
      [103, 'London, GB'],
    ],
  );
  // Stripe stays in exact slot #2
  assert.equal(folded[1].primary.id, 201);
  assert.equal(folded[1].locationGroup, null);
  // Distinct "(Frontend)" role is NOT falsely merged
  assert.equal(folded[2].primary.id, 104);
  assert.equal(folded[2].locationGroup, null);
});

test('foldCrossLocationJobs dedupes same-location duplicates without showing bogus cross-location badge', () => {
  const rows = [
    { id: 301, company: 'HSBC', title: 'Data Scientist', city: 'London', country_code: 'GB' },
    { id: 302, company: 'HSBC', title: 'Data Scientist', city: 'London', country_code: 'GB' },
  ];
  const folded = foldCrossLocationJobs(rows);
  assert.equal(folded.length, 1);
  assert.equal(folded[0].primary.id, 301);
  assert.equal(folded[0].collapsedCount, 1);
  assert.equal(folded[0].locationGroup, null);
});

test('foldCrossLocationJobs dedupes cross-format same city (Hsinchu, TW vs Hsinchu, Taiwan)', () => {
  const rows = [
    { id: 351, company: 'NVIDIA', title: 'Mixed Signal Intern', city: 'Taipei', region: 'Taipei, Taiwan', country_code: 'TW' },
    { id: 352, company: 'NVIDIA', title: 'Mixed Signal Intern', city: 'Hsinchu', region: 'Hsinchu, Taiwan', country_code: 'TW' },
    { id: 353, company: 'NVIDIA', title: 'Mixed Signal Intern', city: null, region: 'Hsinchu, Taiwan', country_code: 'TW' },
  ];
  const folded = foldCrossLocationJobs(rows);
  assert.equal(folded.length, 1);
  assert.ok(folded[0].locationGroup);
  assert.equal(folded[0].locationGroup.distinct_locations, 2);
  assert.equal(folded[0].locationGroup.count, 3);
  assert.equal(folded[0].locationGroup.locations.length, 2);
});

test('foldCrossLocationJobs respects maxLocations cap while keeping honest total count', () => {
  const cities = ['London', 'Paris', 'Berlin', 'Munich', 'Zurich', 'Amsterdam'];
  const rows = cities.map((city, i) => ({
    id: 400 + i,
    company: 'ABB',
    title: 'Product Manager',
    city,
    country_code: 'DE',
  }));
  const folded = foldCrossLocationJobs(rows, { maxLocations: 3 });
  assert.equal(folded.length, 1);
  assert.ok(folded[0].locationGroup);
  assert.equal(folded[0].locationGroup.count, 6);
  assert.equal(folded[0].locationGroup.distinct_locations, 6);
  assert.equal(folded[0].locationGroup.locations.length, 3);
});

// 3. Multi-country official sponsorship aggregation
test('lookupCompanySponsorshipAllCountries returns sorted verified US/GB/NL/CA records with zero cross-company leak', () => {
  const index = buildSponsorshipLookupIndex([
    {
      company_id: 77,
      company_name: 'Google',
      country_code: 'NL',
      program: 'nl_ind_sponsor',
      status: 'verified',
      filings_3yr: 0,
      initial_approvals_3yr: 0,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: 'Recognized Sponsor',
      fiscal_years: ['2026'],
      source_name: 'IND Public Register',
      source_url: 'https://ind.nl',
    },
    {
      company_id: 77,
      company_name: 'Google',
      country_code: 'US',
      program: 'us_h1b',
      status: 'verified',
      filings_3yr: 37559,
      initial_approvals_3yr: 8400,
      continuing_approvals_3yr: 29159,
      approval_rate: 0.99,
      license_rating: null,
      fiscal_years: ['2022', '2023', '2024'],
      source_name: 'USCIS H-1B Employer Data Hub',
      source_url: 'https://www.uscis.gov',
    },
    {
      company_id: 77,
      company_name: 'Google',
      country_code: 'GB',
      program: 'uk_skilled_worker',
      status: 'verified',
      filings_3yr: 0,
      initial_approvals_3yr: 0,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: 'A-rating',
      fiscal_years: ['2026'],
      source_name: 'UK Home Office',
      source_url: 'https://www.gov.uk',
    },
    {
      company_id: 88,
      company_name: 'Other Co',
      country_code: 'CA',
      program: 'ca_lmia',
      status: 'verified',
      filings_3yr: 12,
      initial_approvals_3yr: 12,
      continuing_approvals_3yr: 0,
      approval_rate: null,
      license_rating: null,
      fiscal_years: ['2025'],
      source_name: 'ESDC',
      source_url: 'https://open.canada.ca',
    },
  ]);

  const list = lookupCompanySponsorshipAllCountries(index, 77, 'Google');
  assert.deepEqual(list.map((r) => r.country_code), ['US', 'GB', 'NL']);
  assert.equal(list[0].qualifies_likely, true);
  assert.equal(list[0].sponsorship_tier, 'strong');
  assert.equal(lookupCompanySponsorshipAllCountries(index, 999, 'Unknown').length, 0);
});

// 4. Company Hub stats aggregation
test('aggregateCompanyJobStats computes accurate counts and preserves exact volume override', () => {
  const stats = aggregateCompanyJobStats(
    [
      { country_code: 'US', employment_kind: '实习', workplace_type: 'hybrid', direction_code: 'SDE' },
      { country_code: 'US', employment_kind: '校招', workplace_type: 'remote', direction_code: 'SDE' },
      { country_code: 'SG', employment_kind: '社招', workplace_type: 'onsite', direction_code: 'Data' },
      { country_code: 'GB', employment_kind: 'unknown', workplace_type: 'remote', direction_code: 'unknown' },
    ],
    120,
  );
  assert.equal(stats.active_jobs, 120);
  assert.equal(stats.sampled_jobs, 4);
  assert.equal(stats.intern_jobs, 1);
  assert.equal(stats.newgrad_jobs, 1);
  assert.equal(stats.remote_jobs, 2);
  assert.deepEqual(stats.countries, [
    { code: 'US', count: 2 },
    { code: 'GB', count: 1 },
    { code: 'SG', count: 1 },
  ]);
  assert.deepEqual(stats.kinds, [
    { code: '实习', count: 1 },
    { code: '校招', count: 1 },
    { code: '社招', count: 1 },
  ]);
  assert.deepEqual(stats.directions, [
    { code: 'SDE', count: 2 },
    { code: 'Data', count: 1 },
  ]);
});

// 5. Cache key isolates fold=1
test('buildJobsListCacheKey distinguishes fold=1 from unfolded listing', () => {
  const k0 = buildJobsListCacheKey(new URLSearchParams('summary=1&limit=20'));
  const k1 = buildJobsListCacheKey(new URLSearchParams('summary=1&limit=20&fold=1'));
  assert.notEqual(k0, k1);
});

console.log(`test-u5-6-company-and-fold: ${passed}/${passed} assertions passed`);
