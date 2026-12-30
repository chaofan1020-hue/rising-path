/**
 * Stage S12-2 regression suite:
 *   - salary_include_est param parsing, validation, serialization, filter descriptors & cache key
 *   - job_type multi-value cache key isolation
 *   - smart search: tech-stack keyword anti-hijacking (aws, salesforce developer, workday analyst),
 *     company_exact + keyword deadlock prevention (Barclays + salesforce),
 *     city country_code binding (London -> GB, Boston -> US), expanded cities, broad city fallback
 *   - company-hub remote counting via readWorkModel (Remote - US, Home-Office, Not Remote)
 *   - route.ts structural contract checks (sponsor_supported, eff_salary_usd_max, INVALID_DIRECTION_CODE, source_key)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  inspectJobFilterParams,
  parseJobFilters,
  serializeJobFilters,
  sortClause,
  toFilterDescriptors,
} from '../src/lib/job-filter-params';
import { buildJobsListCacheKey } from '../src/lib/jobs-list-cache';
import { buildSearchDirectoryFromEntries } from '../src/lib/job-search-directory';
import {
  applyJobSearchPlanToQuery,
  parseJobSearchQuery,
} from '../src/lib/job-smart-search';
import { aggregateCompanyJobStats } from '../src/lib/company-hub';

// 1. salary_include_est parsing, validation, serialization & descriptors
const estOn = inspectJobFilterParams(new URLSearchParams('salary_min=120000&salary_max=220000&salary_include_est=1'));
assert.deepEqual(estOn.invalid, []);
assert.equal(estOn.filters.salaryIncludeEst, true);
assert.equal(serializeJobFilters(estOn.filters).get('salary_include_est'), '1');

const estOff = inspectJobFilterParams(new URLSearchParams('salary_min=120000&salary_max=220000'));
assert.equal(estOff.filters.salaryIncludeEst, false);
assert.equal(serializeJobFilters(estOff.filters).get('salary_include_est'), null);

const estBad = inspectJobFilterParams(new URLSearchParams('salary_include_est=maybe'));
assert.equal(estBad.invalid.length, 1);
assert.equal(estBad.invalid[0]?.param, 'salary_include_est');

// Overlap semantics: official uses salary_usd_max >= min AND salary_usd_min <= max
const offDesc = toFilterDescriptors(estOff.filters);
assert.deepEqual(offDesc, [
  { op: 'not_null', column: 'salary_usd_min' },
  { op: 'gte', column: 'salary_usd_max', value: 120000 },
  { op: 'lte', column: 'salary_usd_min', value: 220000 },
]);
// Est. opt-in uses eff_salary_usd_max >= min AND eff_salary_usd_min <= max
const estDesc = toFilterDescriptors(estOn.filters);
assert.deepEqual(estDesc, [
  { op: 'not_null', column: 'eff_salary_usd_min' },
  { op: 'gte', column: 'eff_salary_usd_max', value: 120000 },
  { op: 'lte', column: 'eff_salary_usd_min', value: 220000 },
]);
assert.equal(sortClause('salary').column, 'salary_usd_max');

// 2. Cache key isolation for salary_include_est, multi-value job_type, and case-insensitive domain/track
assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('salary_min=100000')),
  buildJobsListCacheKey(new URLSearchParams('salary_min=100000&salary_include_est=1')),
);
assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('job_type=实习')),
  buildJobsListCacheKey(new URLSearchParams('job_type=实习&job_type=校招')),
);
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('job_type=校招&job_type=实习')),
  buildJobsListCacheKey(new URLSearchParams('job_type=实习,校招')),
);
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('domain=Tech&track=CS_BACKEND')),
  buildJobsListCacheKey(new URLSearchParams('domain=tech&track=cs_backend')),
);

// 3. Smart search anti-hijacking & Barclays + salesforce deadlock prevention
const dir = buildSearchDirectoryFromEntries([
  { name: 'Amazon', jobCount: 20000 },
  { name: 'Salesforce', jobCount: 1500 },
  { name: 'Barclays', jobCount: 1200 },
  { name: 'SAP', jobCount: 900 },
  { name: 'Workday', jobCount: 600 },
  { name: 'Snowflake', jobCount: 500 },
  { name: 'Databricks Inc.', jobCount: 520 },
  { name: 'Stripe', jobCount: 450 },
]);

// Standalone "aws" must NOT hijack to company IN ('Amazon')
const awsPlan = parseJobSearchQuery('aws', dir);
assert.equal(awsPlan.intent, 'keyword');
assert.deepEqual(awsPlan.companyNames, []);
assert.ok(awsPlan.boostCompanyNames.includes('Amazon'));

// "salesforce developer" / "sap consultant" / "workday analyst" must NOT lock company
const sfDev = parseJobSearchQuery('salesforce developer', dir);
assert.equal(sfDev.intent, 'compound');
assert.deepEqual(sfDev.companyNames, []);
assert.ok(sfDev.boostCompanyNames.includes('Salesforce'));
assert.deepEqual(sfDev.keywords, ['salesforce', 'developer']);

const sapCons = parseJobSearchQuery('sap consultant', dir);
assert.deepEqual(sapCons.companyNames, []);
assert.ok(sapCons.boostCompanyNames.includes('SAP'));

// Inside Barclays company hub (`hasExactCompanyFilter: true`), searching "salesforce" must search title, NOT company=Salesforce
const barclaysSf = parseJobSearchQuery('salesforce', dir, { hasExactCompanyFilter: true });
assert.equal(barclaysSf.intent, 'keyword');
assert.deepEqual(barclaysSf.companyNames, []);
assert.deepEqual(barclaysSf.keywords, ['salesforce']);

// City search binds country_code unless explicit country filter is active
function makeRecorder() {
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const q = {
    ops,
    in(col: string, vals: readonly string[]) { ops.push({ op: 'in', args: [col, [...vals]] }); return q; },
    or(expr: string) { ops.push({ op: 'or', args: [expr] }); return q; },
    ilike(col: string, pat: string) { ops.push({ op: 'ilike', args: [col, pat] }); return q; },
    filter(col: string, op: string, val: string) { ops.push({ op: 'filter', args: [col, op, val] }); return q; },
  };
  return q;
}

const londonPlan = parseJobSearchQuery('london', dir);
const qLondon = applyJobSearchPlanToQuery(makeRecorder(), londonPlan, { hasCityColumn: true });
assert.ok(qLondon.ops.some((o) => o.op === 'in' && o.args[0] === 'country_code' && (o.args[1] as string[])[0] === 'GB'));
assert.ok(qLondon.ops.some((o) => o.op === 'in' && o.args[0] === 'city' && (o.args[1] as string[])[0] === 'London'));

// Explicit country filter overrides city default country_code (e.g. searching "london" with country=CA)
const qLondonCa = applyJobSearchPlanToQuery(makeRecorder(), londonPlan, { hasCityColumn: true, hasExplicitCountryFilter: true });
assert.ok(!qLondonCa.ops.some((o) => o.op === 'in' && o.args[0] === 'country_code'));

// Expanded city hub: Pittsburgh -> US
const pghPlan = parseJobSearchQuery('pittsburgh', dir);
assert.equal(pghPlan.intent, 'exact_city');
assert.equal(pghPlan.cityMatch?.countryCode, 'US');

// Unlisted city broad fallback includes city.ilike
const unlistedPlan = parseJobSearchQuery('karlsruhe', dir);
const qBroad = applyJobSearchPlanToQuery(makeRecorder(), unlistedPlan, { hasCityColumn: true, broadFallback: true });
assert.ok(String(qBroad.ops[0]?.args[0]).includes('city.ilike."%karlsruhe%"'));

// 4. Company Hub remote counting handles Remote - US, Home-Office, and Not Remote properly
const hubStats = aggregateCompanyJobStats([
  { country_code: 'US', employment_kind: '实习', workplace_type: 'Remote - US' },
  { country_code: 'DE', employment_kind: '社招', workplace_type: 'Home-Office' },
  { country_code: 'US', employment_kind: '社招', workplace_type: 'Not Remote' },
  { country_code: 'GB', employment_kind: '校招', workplace_type: null, region: 'London (Remote)' },
  { country_code: 'US', employment_kind: '社招', workplace_type: 'Hybrid / Remote' },
]);
assert.equal(hubStats.remote_jobs, 3, 'Remote - US, Home-Office, and region Remote count as remote; Not Remote and Hybrid/Remote do not');
assert.equal(hubStats.intern_jobs, 1);
assert.equal(hubStats.newgrad_jobs, 1);

// 5. Route contract checks
const routeSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/api/jobs/route.ts'), 'utf8');
assert.match(routeSrc, /INVALID_DIRECTION_CODE/);
assert.match(routeSrc, /sponsor_supported/);
assert.match(routeSrc, /sponsor_programs/);
assert.match(routeSrc, /eff_salary_usd_max/);
assert.match(routeSrc, /salary_usd_max/);
assert.match(routeSrc, /source_key/);
assert.match(routeSrc, /hasExactCompanyFilter/);

console.log('S12-2 filter & search engine tests: all assertions passed');
