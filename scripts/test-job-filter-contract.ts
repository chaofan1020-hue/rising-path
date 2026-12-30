/**
 * D1-3 / T3 assertions: unified filter contract (`unknown` support, invalid enum
 * detection, 1-based page indexing, URL state preservation, and `country_code`
 * listing projection).
 *
 *   pnpm exec tsx scripts/test-job-filter-contract.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BAND_VALUES,
  EMPTY_JOB_FILTERS,
  FUNCTION_VALUES,
  KIND_VALUES,
  MODE_VALUES,
  POSTED_INTERVAL_MS,
  POSTED_VALUES,
  SPONSOR_VALUES,
  inspectJobFilterParams,
  normalizeCountryFilterValue,
  parseJobFilters,
  serializeJobFilters,
  toFilterDescriptors,
} from '../src/lib/job-filter-params';
import {
  MAX_STATE_FILTERS,
  inspectStateFilters,
  parseStateFilterValue,
} from '../src/lib/job-state-filter';
import {
  EMPTY_BROWSE_STATE,
  browseStateToFilters,
  buildBrowseSearch,
  readBrowseState,
} from '../src/lib/job-filter-url';
import { applyJobFilters, type JobQueryBuilder } from '../src/lib/job-search-query';
import { buildJobsListCacheKey } from '../src/lib/jobs-list-cache';

// 1. Canonical vocabularies expose explicit `unknown` wherever DB columns store it.
assert.ok(KIND_VALUES.includes('unknown'));
assert.ok(MODE_VALUES.includes('unknown'));
assert.ok(BAND_VALUES.includes('unknown'));
assert.ok(FUNCTION_VALUES.includes('unknown'));
assert.ok(SPONSOR_VALUES.includes('unknown'));

assert.equal(normalizeCountryFilterValue('unknown'), 'unknown');
assert.equal(normalizeCountryFilterValue('UNKNOWN'), 'unknown');
assert.equal(normalizeCountryFilterValue('us'), 'US');
assert.equal(normalizeCountryFilterValue('MARS'), null);
assert.equal(normalizeCountryFilterValue('全部'), null);

// 2. `unknown` parses into real filters instead of being silently dropped.
const unknownFilters = parseJobFilters(
  new URLSearchParams('mode=unknown&band=unknown&country=unknown&function=unknown&kind=unknown&sponsor=unknown'),
);
assert.deepEqual(unknownFilters.modes, ['unknown']);
assert.deepEqual(unknownFilters.bands, ['unknown']);
assert.deepEqual(unknownFilters.countries, ['unknown']);
assert.deepEqual(unknownFilters.functions, ['unknown']);
assert.deepEqual(unknownFilters.kinds, ['unknown']);
assert.deepEqual(unknownFilters.sponsors, ['unknown']);

// Mixed country codes + `unknown`, plus case normalization.
const mixedFilters = inspectJobFilterParams(
  new URLSearchParams('mode=Remote&band=0-1&country=us,Unknown&continent=North_America&function=Engineering&sponsorship=YES&posted=7D&salary=true'),
);
assert.deepEqual(mixedFilters.invalid, []);
assert.deepEqual(mixedFilters.filters.modes, ['remote']);
assert.deepEqual(mixedFilters.filters.bands, ['0-1']);
assert.deepEqual(mixedFilters.filters.countries, ['US', 'unknown']);
assert.deepEqual(mixedFilters.filters.continents, ['north_america']);
assert.deepEqual(mixedFilters.filters.functions, ['engineering']);
assert.deepEqual(mixedFilters.filters.sponsors, ['yes']);
assert.equal(mixedFilters.filters.posted, '7d');
assert.equal(mixedFilters.filters.hasSalary, true);

// 3. Invalid non-empty enum values are surfaced instead of returning the whole catalogue.
const invalidCases: Array<[string, string, string[]]> = [
  ['mode=teleport', 'mode', ['teleport']],
  ['band=99', 'band', ['99']],
  ['country=MARS', 'country', ['MARS']],
  ['function=wizard', 'function', ['wizard']],
  ['kind=unicorn', 'kind', ['unicorn']],
  ['job_type=unicorn', 'job_type', ['unicorn']],
  ['continent=atlantis', 'continent', ['atlantis']],
  ['posted=forever', 'posted', ['forever']],
  ['salary=maybe', 'salary', ['maybe']],
  ['sponsor=maybe', 'sponsor', ['maybe']],
  ['sponsorship=maybe', 'sponsorship', ['maybe']],
  ['kind=实习&kind=unicorn', 'kind', ['unicorn']],
];
for (const [query, expectedParam, expectedValues] of invalidCases) {
  const inspected = inspectJobFilterParams(new URLSearchParams(query));
  assert.equal(inspected.invalid.length, 1, `expected invalid entry for ${query}`);
  assert.equal(inspected.invalid[0]?.param, expectedParam);
  assert.deepEqual(inspected.invalid[0]?.values, expectedValues);
}

// Empty strings and the "全部" UI sentinel stay tolerant (no invalid errors).
const tolerant = inspectJobFilterParams(
  new URLSearchParams('mode=&band=&country=全部&function=&kind=全部&sponsorship=全部&posted=&salary='),
);
assert.deepEqual(tolerant.invalid, []);
assert.deepEqual(tolerant.filters.modes, []);
assert.deepEqual(tolerant.filters.countries, []);
assert.deepEqual(tolerant.filters.kinds, []);
assert.deepEqual(tolerant.filters.sponsors, []);

// 4. SQL descriptors & PostgREST query builder handle `country=unknown` (`IS NULL`) + 1-based page.
type RecordedCall = { op: string; args: unknown[] };
function createMockBuilder(calls: RecordedCall[]): JobQueryBuilder {
  const builder: JobQueryBuilder = {
    eq(column, value) {
      calls.push({ op: 'eq', args: [column, value] });
      return builder;
    },
    in(column, values) {
      calls.push({ op: 'in', args: [column, values] });
      return builder;
    },
    is(column, value) {
      calls.push({ op: 'is', args: [column, value] });
      return builder;
    },
    gte(column, value) {
      calls.push({ op: 'gte', args: [column, value] });
      return builder;
    },
    or(filters) {
      calls.push({ op: 'or', args: [filters] });
      return builder;
    },
    order(column, options) {
      calls.push({ op: 'order', args: [column, options] });
      return builder;
    },
    range(from, to) {
      calls.push({ op: 'range', args: [from, to] });
      return builder;
    },
  };
  return builder;
}

const countryUnknownDescriptors = toFilterDescriptors(parseJobFilters(new URLSearchParams('country=unknown')));
assert.deepEqual(countryUnknownDescriptors, [{ op: 'is_null', column: 'country_code' }]);

const countryUnknownCalls: RecordedCall[] = [];
applyJobFilters(createMockBuilder(countryUnknownCalls), parseJobFilters(new URLSearchParams('country=unknown')));
assert.ok(countryUnknownCalls.some((c) => c.op === 'is' && c.args[0] === 'country_code' && c.args[1] === null));
assert.ok(countryUnknownCalls.some((c) => c.op === 'range' && c.args[0] === 0 && c.args[1] === 19));

const countryMixedCalls: RecordedCall[] = [];
applyJobFilters(createMockBuilder(countryMixedCalls), parseJobFilters(new URLSearchParams('country=US,unknown&page=2&limit=25')));
assert.ok(countryMixedCalls.some((c) => c.op === 'or' && c.args[0] === 'country_code.in.(US),country_code.is.null'));
assert.ok(countryMixedCalls.some((c) => c.op === 'range' && c.args[0] === 25 && c.args[1] === 49));

// 5. 1-based page baseline & URL round-trip preserve all managed dimensions (`mode`, `posted`, etc.).
assert.equal(EMPTY_JOB_FILTERS.page, 1);
assert.equal(EMPTY_BROWSE_STATE.page, 1);
assert.equal(serializeJobFilters(EMPTY_JOB_FILTERS).get('page'), null);
assert.equal(serializeJobFilters({ ...EMPTY_JOB_FILTERS, page: 2 }).get('page'), '2');

const deepSearch = '?mode=remote&posted=7d&band=0-1&salary=1&sort=posted&limit=50&page=2&function=unknown&country=unknown&sponsorship=yes&company=Stripe&keep=1';
const state = readBrowseState(deepSearch);
assert.deepEqual(state.modes, ['remote']);
assert.equal(state.posted, '7d');
assert.deepEqual(state.bands, ['0-1']);
assert.equal(state.hasSalary, true);
assert.equal(state.sort, 'posted');
assert.equal(state.limit, 50);
assert.equal(state.page, 2);
assert.deepEqual(state.functions, ['unknown']);
assert.deepEqual(state.countries, ['unknown']);
assert.deepEqual(state.sponsors, ['yes']);

const rewritten = new URLSearchParams(buildBrowseSearch(browseStateToFilters(state), deepSearch));
assert.equal(rewritten.get('mode'), 'remote');
assert.equal(rewritten.get('posted'), '7d');
assert.equal(rewritten.get('band'), '0-1');
assert.equal(rewritten.get('salary'), '1');
assert.equal(rewritten.get('sort'), 'posted');
assert.equal(rewritten.get('limit'), '50');
assert.equal(rewritten.get('page'), '2');
assert.equal(rewritten.get('function'), 'unknown');
assert.equal(rewritten.get('country'), 'unknown');
assert.equal(rewritten.get('sponsor'), 'yes');
assert.equal(rewritten.get('sponsorship'), null);
assert.equal(rewritten.get('company'), 'Stripe');
assert.equal(rewritten.get('keep'), '1');

// 6. Cache key normalizes country `unknown` and sponsorship aliases consistently.
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('country=US,unknown&sponsor=yes,no&mode=Remote')),
  buildJobsListCacheKey(new URLSearchParams('country=UNKNOWN,us&sponsorship=no,yes&mode=remote')),
);

// 7. Route projection & page sync checks.
const routeSource = fs.readFileSync(path.join(process.cwd(), 'src/app/api/jobs/route.ts'), 'utf8');
assert.match(routeSource, /SUMMARY_COLUMNS = '[^']*country_code,continent/);
assert.match(routeSource, /SUMMARY_COLUMNS_LIGHT = '[^']*country_code,continent/);
assert.match(routeSource, /DETAIL_COLUMNS = '[^']*country_code,continent/);
assert.match(routeSource, /query = query\.is\('country_code', null\)/);
assert.match(routeSource, /INVALID_MODE/);
assert.match(routeSource, /INVALID_BAND/);
assert.match(routeSource, /INVALID_FUNCTION/);
assert.match(routeSource, /INVALID_DOMAIN/);
assert.match(routeSource, /INVALID_TRACK/);
assert.match(routeSource, /INVALID_COUNTRY/);
assert.match(routeSource, /query = query\.overlaps\('specialty_tags', effectiveSpecialtyTracks\)/);

// S9 specialty domain + track filter contract & cache key isolation
const specOk = inspectJobFilterParams(new URLSearchParams('domain=Tech&track=cs_backend,fin_ibd_cm&skill=Python,go'));
assert.deepEqual(specOk.invalid, []);
assert.deepEqual(specOk.filters.domains, ['tech']);
assert.deepEqual(specOk.filters.tracks, ['cs_backend', 'fin_ibd_cm']);
assert.deepEqual(specOk.filters.skills, ['python', 'go']);
const specDescs = toFilterDescriptors(specOk.filters);
assert.ok(specDescs.some((d) => d.op === 'overlaps' && d.column === 'specialty_tags' && d.values.includes('fin_ibd_cm') && d.values.includes('cs_swe')));
assert.ok(specDescs.some((d) => d.op === 'overlaps' && d.column === 'skill_tags' && d.values.includes('python')));
const specBadDomain = inspectJobFilterParams(new URLSearchParams('domain=alchemy'));
assert.equal(specBadDomain.invalid[0]?.param, 'domain');
const specBadTrack = inspectJobFilterParams(new URLSearchParams('track=cs_nonexistent'));
assert.equal(specBadTrack.invalid[0]?.param, 'track');
assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('track=cs_backend')),
  buildJobsListCacheKey(new URLSearchParams('track=fin_ibd_cm')),
);
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('track=fin_ibd_cm,cs_backend&domain=finance,tech')),
  buildJobsListCacheKey(new URLSearchParams('track=cs_backend,fin_ibd_cm&domain=tech,finance')),
);
// Subdivision filter: parser wired in, ILIKE clauses OR-ed, country narrowing
// only when the request did not pick a country itself.
assert.match(routeSource, /inspectStateFilters\(searchParams\)/);
assert.match(routeSource, /INVALID_STATE/);
assert.match(routeSource, /region\.ilike\.%\$\{escapePostgrestSearchTerm\(state\.token\)\}%/);
assert.match(routeSource, /if \(options\.countryIndex && countries\.length === 0\)/);
assert.match(routeSource, /query\.in\('country_code', stateCountries\)/);

// The facet endpoint exposes the same subdivisions the listing accepts.
const filtersRouteSource = fs.readFileSync(
  path.join(process.cwd(), 'src/app/api/jobs/filters/route.ts'),
  'utf8',
);
assert.match(filtersRouteSource, /subdivisions: SubdivisionFacet\[\]/);
assert.match(filtersRouteSource, /\.eq\('kind', 'state'\)/);
assert.match(filtersRouteSource, /\.eq\('priority', 4\)/);
assert.match(filtersRouteSource, /\.limit\(MAX_SUBDIVISIONS\)/);
assert.match(filtersRouteSource, /name: toDisplayName\(token\)/);
assert.match(filtersRouteSource, /subdivisions: \[\]/);

// 8. Posted window: 3d joined the vocabulary, 24h / 7d / 30d keep their cut-offs.
assert.deepEqual([...POSTED_VALUES], ['24h', '3d', '7d', '30d']);
assert.equal(POSTED_INTERVAL_MS['24h'], 24 * 60 * 60 * 1000);
assert.equal(POSTED_INTERVAL_MS['3d'], 3 * 24 * 60 * 60 * 1000);
assert.equal(POSTED_INTERVAL_MS['7d'], 7 * 24 * 60 * 60 * 1000);
assert.equal(POSTED_INTERVAL_MS['30d'], 30 * 24 * 60 * 60 * 1000);
assert.equal(parseJobFilters(new URLSearchParams('posted=3d')).posted, '3d');
assert.deepEqual(
  toFilterDescriptors(parseJobFilters(new URLSearchParams('posted=3d')), new Date('2026-01-10T00:00:00.000Z')),
  [{ op: 'gte', column: 'posted_at', value: '2026-01-07T00:00:00.000Z' }],
);
const invalidPostedWeek = inspectJobFilterParams(new URLSearchParams('posted=2w'));
assert.equal(invalidPostedWeek.filters.posted, null);
assert.equal(invalidPostedWeek.invalid.length, 1);
assert.equal(invalidPostedWeek.invalid[0]?.param, 'posted');
assert.deepEqual(invalidPostedWeek.invalid[0]?.values, ['2w']);

// 9. state=<ISO2>:<token> parsing is strict. A malformed pick must surface as an
//    explicit 400 upstream instead of becoming a dropped filter that returns the
//    whole catalog.
const stateOk = inspectStateFilters(
  new URLSearchParams('state=CA:alberta&state=US:new york&state=CA:alberta'),
);
assert.deepEqual(stateOk.states, [
  { country: 'CA', token: 'alberta' },
  { country: 'US', token: 'new york' },
]);
assert.deepEqual(stateOk.invalid, []);
assert.deepEqual(inspectStateFilters(new URLSearchParams('state=&state=全部')).states, []);
assert.deepEqual(inspectStateFilters(new URLSearchParams('')).invalid, []);

const stateInvalidValues = [
  'alberta',
  'CA',
  'Canada:alberta',
  'CA:Alberta',
  'CA:a',
  `CA:${'a'.repeat(61)}`,
  'CA:alberta,US:california',
  'CA:alberta),region.ilike.*',
  'CA:california%',
  'CA:california_',
  'CA:california*',
  'CA:california;--',
  'CA:california:tx',
];
for (const value of stateInvalidValues) {
  assert.equal(parseStateFilterValue(value), null, `expected ${value} to be rejected`);
  const inspected = inspectStateFilters(new URLSearchParams({ state: value }));
  assert.deepEqual(inspected.states, [], `expected ${value} to be dropped`);
  assert.deepEqual(inspected.invalid, [value], `expected ${value} to be reported`);
}
assert.equal(parseStateFilterValue('us:california'), null);
assert.deepEqual(parseStateFilterValue(' CA:alberta '), { country: 'CA', token: 'alberta' });
assert.deepEqual(parseStateFilterValue('CA:new   york'), { country: 'CA', token: 'new york' });
assert.deepEqual(parseStateFilterValue('CA:prince edward island'), { country: 'CA', token: 'prince edward island' });

const cappedStates = new URLSearchParams();
for (let index = 0; index <= MAX_STATE_FILTERS; index += 1) {
  cappedStates.append('state', `US:area${'a'.repeat(index)}`);
}
const cappedInspection = inspectStateFilters(cappedStates);
assert.equal(cappedInspection.states.length, MAX_STATE_FILTERS);
assert.deepEqual(cappedInspection.invalid, [`US:area${'a'.repeat(MAX_STATE_FILTERS)}`]);

// The cache key must separate state picks (they change the result set) and stay
// order-insensitive, while `state=` / `state=全部` behave like an absent filter.
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('state=CA:alberta&state=US:california')),
  buildJobsListCacheKey(new URLSearchParams('state=US:california&state=CA:alberta')),
);
assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('state=CA:alberta')),
  buildJobsListCacheKey(new URLSearchParams('state=CA:british columbia')),
);
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('state=&state=全部')),
  buildJobsListCacheKey(new URLSearchParams('')),
);

// 10. U5-1 / U5-2: server-side salary_min & salary_max range filtering + effective_posted_at.
const salOk = inspectJobFilterParams(new URLSearchParams('salary_min=120000&salary_max=250000'));
assert.deepEqual(salOk.invalid, []);
assert.equal(salOk.filters.salaryMin, 120000);
assert.equal(salOk.filters.salaryMax, 250000);
assert.equal(serializeJobFilters(salOk.filters).get('salary_min'), '120000');
assert.equal(serializeJobFilters(salOk.filters).get('salary_max'), '250000');

const salZero = inspectJobFilterParams(new URLSearchParams('salary_min=0&salary_max=0'));
assert.deepEqual(salZero.invalid, []);
assert.equal(salZero.filters.salaryMin, null);
assert.equal(salZero.filters.salaryMax, null);

for (const badSal of ['salary_min=-100', 'salary_min=abc', 'salary_max=99999999', 'salary_min=200000&salary_max=100000']) {
  const res = inspectJobFilterParams(new URLSearchParams(badSal));
  assert.ok(res.invalid.length >= 1, `expected invalid salary for ${badSal}`);
}

assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('salary_min=100000')),
  buildJobsListCacheKey(new URLSearchParams('salary_min=150000')),
);
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('salary_min=100000&salary_max=200000')),
  buildJobsListCacheKey(new URLSearchParams('salary_max=200000&salary_min=100000')),
);
assert.match(routeSource, /effective_posted_at/);
assert.match(routeSource, /salary_annual_min/);
assert.match(routeSource, /INVALID_SALARY/);

console.log('job filter contract tests passed');
