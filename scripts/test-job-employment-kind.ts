/**
 * T1 assertions: one vocabulary, one predicate, one label formatter.
 *
 *   pnpm exec tsx scripts/test-job-employment-kind.ts
 */
import assert from 'node:assert/strict';

import {
  EMPLOYMENT_KIND_CODES,
  formatEmploymentKind,
  normalizeEmploymentKind,
  resolveEmploymentKindForDisplay,
  shouldDemoteFalseNewGrad,
} from '../src/lib/job-employment-kind';
import { KIND_VALUES, parseJobFilters } from '../src/lib/job-filter-params';
import { browseStateToFilters, buildBrowseSearch, readBrowseState } from '../src/lib/job-filter-url';
import { buildJobCardV2 } from '../src/lib/job-card-v2';

const t = (key: string): string => ({
  'jobs.enum.internship': '实习',
  'jobs.enum.newGrad': '校招',
  'jobs.enum.experienced': '社招',
  'jobs.enum.partTime': '兼职',
  'jobs.enum.contract': '合同',
  'jobs.enum.notSpecified': '未注明',
}[key] ?? key);

// Six canonical values, including the unclassified bucket the old UI hid.
assert.deepEqual([...EMPLOYMENT_KIND_CODES], ['实习', '校招', '社招', '兼职', '合同', 'unknown']);
assert.deepEqual([...KIND_VALUES], [...EMPLOYMENT_KIND_CODES]);

// The mixed spellings from the audit all land on a code.
const cases: Array<[string, string]> = [
  ['Contract', '合同'],
  ['contract', '合同'],
  ['Contractor', '合同'],
  ['Part-time', '兼职'],
  ['part_time', '兼职'],
  ['FULL_TIME', '社招'],
  ['full-time', '社招'],
  ['Full time', '社招'],
  ['Regular', '社招'],
  ['Internship', '实习'],
  ['实习', '实习'],
  ['New Grad', '校招'],
  ['校招', '校招'],
  ['未知', 'unknown'],
  ['unknown', 'unknown'],
];
for (const [raw, expected] of cases) {
  assert.equal(normalizeEmploymentKind(raw), expected, `${raw} -> ${expected}`);
}

// Junk stays hidden on the card, explicit unknown is a real answer.
assert.equal(normalizeEmploymentKind('Remote Work Available: No'), null);
assert.equal(normalizeEmploymentKind(''), null);
assert.equal(resolveEmploymentKindForDisplay('unknown'), null);
assert.equal(resolveEmploymentKindForDisplay('实习'), '实习');

// One label formatter, six labels.
assert.equal(formatEmploymentKind('实习', t), '实习');
assert.equal(formatEmploymentKind('兼职', t), '兼职');
assert.equal(formatEmploymentKind('合同', t), '合同');
assert.equal(formatEmploymentKind('unknown', t), '未注明');
assert.equal(formatEmploymentKind(null, t), null);

// Legacy `?job_type=` and canonical `?kind=` parse to the same filter.
const kind = parseJobFilters(new URLSearchParams('kind=实习'));
const legacy = parseJobFilters(new URLSearchParams('job_type=实习'));
assert.deepEqual(kind.kinds, ['实习']);
assert.deepEqual(legacy.kinds, ['实习']);
assert.deepEqual(kind.kinds, legacy.kinds);
assert.deepEqual(parseJobFilters(new URLSearchParams('job_type=Contract')).kinds, ['合同']);
assert.deepEqual(parseJobFilters(new URLSearchParams('kind=unknown')).kinds, ['unknown']);
assert.deepEqual(parseJobFilters(new URLSearchParams('kind=全部')).kinds, []);

// Old links keep working and are rewritten to the canonical `kind=`.
const state = readBrowseState('?job_type=实习&page=2');
assert.deepEqual(state.kinds, ['实习']);
assert.equal(state.page, 2);
const rewritten = new URLSearchParams(buildBrowseSearch(
  browseStateToFilters(state),
  '?job_type=实习&page=2&keep=1',
));
assert.equal(rewritten.get('kind'), '实习');
assert.equal(rewritten.get('job_type'), null);
assert.equal(rewritten.get('keep'), '1');

// Same job, same label on the list card and on the detail page: both call the
// same resolver + formatter, so a row can only differ if the stored fields differ.
const row = {
  id: 1,
  title: 'Marketing Intern',
  job_type: '实习',
  employment_type: 'Intern',
  employment_category: '实习',
};
const listCard = buildJobCardV2(row);
const detailCard = buildJobCardV2({
  ...row,
  // The detail page passes the DB row as-is; this models the same fields.
  employment_kind: null,
});
assert.equal(listCard.employment, '实习');
assert.equal(detailCard.employment, listCard.employment);
assert.equal(formatEmploymentKind(listCard.employment, t), formatEmploymentKind(detailCard.employment, t));

// The canonical column wins once the backfill has filled it, even if the legacy
// column still holds a stale spelling.
const backfilled = buildJobCardV2({ ...row, job_type: 'Contract', employment_kind: '实习' });
assert.equal(backfilled.employment, '实习');

// Stage S11-1: Demote Senior/Sr./II-V/3+yr experienced roles falsely tagged 校招,
// while preserving genuine New Grad / Early Career / Graduate Scheme postings.
assert.equal(shouldDemoteFalseNewGrad({ title: 'Sr. Analyst, Strategic FP&A', experienceMinYears: 3 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Senior Officer, ALM and Portfolio Management, Investment', experienceMinYears: 3 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Sr. Financial Analyst', experienceMinYears: 0 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Sr Fraud Analyst II - Global Payment Operations', experienceMinYears: 1 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Senior Quantitative Analyst, Model Quantification', experienceMinYears: null }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'IT Operations Manager', experienceMinYears: 7 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Demand Planning Analyst', experienceMinYears: 8 }), true);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Software Engineer, New Grad (2027)', experienceMinYears: 0 }), false);
assert.equal(shouldDemoteFalseNewGrad({ title: '2027 New Grad Product Manager', experienceMinYears: null }), false);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Area Manager, Early Career (2027) – Georgia', experienceMinYears: null }), false);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Category Manager Graduate (TikTok Shop) - 2027 Start (MBA)', experienceMinYears: null }), false);
assert.equal(shouldDemoteFalseNewGrad({ title: 'Entry-Level Floor Trader', experienceMinYears: 0 }), false);

console.log('job employment-kind tests passed');
