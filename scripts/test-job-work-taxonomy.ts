/**
 * U8-11 unit tests: authoritative workplace_type & employment_type normalization
 * and detail-payload dirty-value defense.
 *
 *   pnpm run test:job-work-taxonomy
 */
import assert from 'node:assert/strict';
import {
  normalizeEmploymentType,
  normalizeWorkplaceType,
  resolveCanonicalWorkFields,
} from '../src/lib/job-work-taxonomy';
import { buildJobDetailPayload } from '../src/lib/job-detail-payload';

/* ----------------------------------------------------- normalizeWorkplaceType */

const workplaceCases: Array<[string | null | undefined, 'On-site' | 'Hybrid' | 'Remote' | null]> = [
  ['On-site', 'On-site'],
  ['Onsite', 'On-site'],
  ['onsite', 'On-site'],
  ['on-site', 'On-site'],
  ['on site', 'On-site'],
  ['On site', 'On-site'],
  ['On-Site', 'On-site'],
  ['OnSite', 'On-site'],
  ['Onsite Only', 'On-site'],
  ['in office', 'On-site'],
  ['in-office', 'On-site'],
  ['On-Location', 'On-site'],
  ['Customer Location', 'On-site'],
  ['Client Site', 'On-site'],
  ['Field', 'On-site'],
  ['坐班', 'On-site'],
  ['现场办公', 'On-site'],
  ['线下办公', 'On-site'],

  ['Hybrid', 'Hybrid'],
  ['hybrid', 'Hybrid'],
  ['HYBRID', 'Hybrid'],
  ["['Hybrid']", 'Hybrid'],
  ['Partially Remote/Hybrid', 'Hybrid'],
  ['Operate under a hybrid system requiring residence', 'Hybrid'],
  ['This is a hybrid role, eligible candidates must re', 'Hybrid'],
  ['混合办公', 'Hybrid'],

  ['Remote', 'Remote'],
  ['remote', 'Remote'],
  ['REMOTE', 'Remote'],
  ['Fully Remote', 'Remote'],
  ['remote_local', 'Remote'],
  ['This role will be fully remote. Although this posi', 'Remote'],
  ['CharterUP operates as a remote-first company, with', 'Remote'],
  ['Work from home', 'Remote'],
  ['远程办公', 'Remote'],

  // Dirty / noisy / conflicting / HTML values from real prod rows MUST return null
  [null, null],
  [undefined, null],
  ['', null],
  ['No', null],
  ['Yes', null],
  ['unspecified', null],
  ['not remote', null],
  ["['Aichi, Japan']", null],
  ["['United States']", null],
  ["['Connected']", null],
  ["['Hybrid', 'On-Site']", null],
  ['We embrace a mix of remote and hybrid work models', null],
  ['We offer remote work flexibility, but we value in-', null],
  ['</span></strong><span data-contrast="auto"> On the', null],
  ['</em></strong></p>\n<p><em>Catamount Constructors,', null],
  ['</strong> Hybrid of Field, Remote, Office</div>', null],
  ['Toronto, Ontario, Canada\nHours:\n37.5\nLine of Busin', null],
  ['Science Park II (Moving to Tampines starting from', null],
  ['we are committed to equal opportunity for all appl', null],
];

for (const [raw, expected] of workplaceCases) {
  assert.equal(
    normalizeWorkplaceType(raw),
    expected,
    `normalizeWorkplaceType(${JSON.stringify(raw)}) expected ${String(expected)}`,
  );
}

/* ---------------------------------------------------- normalizeEmploymentType */

const employmentCases: Array<
  [string | null | undefined, 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary' | null]
> = [
  ['Full-time', 'Full-time'],
  ['full-time', 'Full-time'],
  ['Full time', 'Full-time'],
  ['FULL_TIME', 'Full-time'],
  ['FullTime', 'Full-time'],
  ['Full-Time', 'Full-time'],
  ['Full Time', 'Full-time'],
  ['Full-Time: Experienced', 'Full-time'],
  ['Full-Time: New Grad', 'Full-time'],
  ['Full-time_exempt', 'Full-time'],
  ['Full-time_non-exempt', 'Full-time'],
  ['permanent', 'Full-time'],
  ['Permanent', 'Full-time'],
  ['Regular', 'Full-time'],
  ['Indefinite', 'Full-time'],
  ['FTE', 'Full-time'],

  ['Part-time', 'Part-time'],
  ['part-time', 'Part-time'],
  ['Part time', 'Part-time'],
  ['Part-Time', 'Part-time'],
  ['Per Diem', 'Part-time'],
  ['Per Diem W2', 'Part-time'],
  ['PRN', 'Part-time'],

  ['Internship', 'Internship'],
  ['internship', 'Internship'],
  ['INTERN', 'Internship'],
  ['Summer Internship', 'Internship'],
  ['Intern (Fixed Term) (Trainee)', 'Internship'],
  ['Co-op', 'Internship'],
  ['Werkstudent', 'Internship'],

  ['Contract', 'Contract'],
  ['contract', 'Contract'],
  ['contractor', 'Contract'],
  ['Fixed-Term', 'Contract'],

  ['Temporary', 'Temporary'],
  ['temporary', 'Temporary'],
  ['Temporary (Fixed Term)', 'Temporary'],
  ['relief', 'Temporary'],

  // Dirty / noisy / HTML / workplace-in-employment rows MUST return null
  [null, null],
  [undefined, null],
  ['', null],
  ['Employee', null],
  ['Other', null],
  ['New Position', null],
  ['International', null],
  ['40.0', null],
  ['0.0', null],
  ['Standard', null],
  ['N/A', null],
  ['--------------------------------------------------', null],
  ['Replacement', null],
  ['Corporate', null],
  ['Professional', null],
  ['Non-quota carrying', null],
  ['In-House Program', null],
  ['4 x 10 hour shifts', null],
  ['5 x 8 hour shifts', null],
  ['Full-time / Part-time', null],
  ['Onsite', null],
  ['Hybrid', null],
  ['Remote', null],
  ["['Hybrid']", null],
  ['Field', null],
  ['Everyone deserves a work-life balance</li>\n<li>Pai', null],
  ['</strong> Set your own schedule with no minimum re', null],
  ['</strong></p>\n</td>\n</tr>', null],
  ['Full-Time\nDay Shift\nMonday-Friday', null],
];

for (const [raw, expected] of employmentCases) {
  assert.equal(
    normalizeEmploymentType(raw),
    expected,
    `normalizeEmploymentType(${JSON.stringify(raw)}) expected ${String(expected)}`,
  );
}

/* ------------------------------------------------- resolveCanonicalWorkFields */

// Recovers workplace_type misplaced inside employment_type when workplace_type is null.
assert.deepEqual(
  resolveCanonicalWorkFields({ workplace_type: null, employment_type: "['Hybrid']" }),
  { workplace_type: 'Hybrid', employment_type: null },
);
assert.deepEqual(
  resolveCanonicalWorkFields({ workplace_type: null, employment_type: 'Onsite' }),
  { workplace_type: 'On-site', employment_type: null },
);
// Does NOT overwrite an existing valid workplace_type.
assert.deepEqual(
  resolveCanonicalWorkFields({ workplace_type: 'Remote', employment_type: 'Onsite' }),
  { workplace_type: 'Remote', employment_type: null },
);

/* -------------------------------------------------- buildJobDetailPayload e2e */

// Regression 1: Stryker Singapore Internship Program 2027 (#1076249)
const stryker = buildJobDetailPayload({
  id: 1076249,
  title: 'Stryker Singapore Internship Program 2027',
  company: 'Stryker',
  region: 'Singapore',
  location_source: 'official_payload',
  workplace_type: null,
  employment_type: 'Full-time',
  employment_kind: '实习',
  description: 'An assessed internship in MedTech. '.repeat(12),
});
assert.equal(stryker.workplace_type, null);
assert.equal(stryker.employment_type, 'Full-time');
assert.equal(stryker.employment_kind, '实习');

// Regression 2: Dirty HTML workplace_type & numeric employment_type stripped cleanly
const dirty = buildJobDetailPayload({
  id: 999001,
  title: 'Operations Specialist',
  company: 'Acme',
  region: 'Toronto, Canada',
  location_source: 'official_payload',
  workplace_type: '</span></strong><span data-contrast="auto"> On the',
  employment_type: '40.0',
  employment_kind: 'unknown',
  description: 'Manage operations cleanly. '.repeat(12),
});
assert.equal(dirty.workplace_type, null);
assert.equal(dirty.employment_type, null);
assert.equal(dirty.employment_kind, 'unknown');

// Regression 3: Misplaced workplace token in employment_type recovered cleanly
const misplaced = buildJobDetailPayload({
  id: 999002,
  title: 'Product Designer',
  company: 'Acme',
  region: 'London, UK',
  location_source: 'official_payload',
  workplace_type: null,
  employment_type: "['Hybrid']",
  employment_kind: '社招',
  description: 'Design modern digital tools. '.repeat(12),
});
assert.equal(misplaced.workplace_type, 'Hybrid');
assert.equal(misplaced.employment_type, null);
assert.equal(misplaced.employment_kind, '社招');

// Regression 4: Variant spellings collapse to authoritative enums
const variant = buildJobDetailPayload({
  id: 999003,
  title: 'Software Engineer',
  company: 'Acme',
  region: 'New York, NY',
  location_source: 'official_payload',
  workplace_type: 'on site',
  employment_type: 'FULL_TIME',
  employment_kind: '社招',
  description: 'Build distributed systems. '.repeat(12),
});
assert.equal(variant.workplace_type, 'On-site');
assert.equal(variant.employment_type, 'Full-time');

console.log(`PASS test-job-work-taxonomy (${workplaceCases.length + employmentCases.length + 7} checks)`);
