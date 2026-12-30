import assert from 'node:assert/strict';
import { normaliseEmploymentType } from '@/lib/job-card';
import {
  buildJobCardV2,
  formatRelativeTime,
  formatSalaryView,
  readCompanyMeta,
  readEducation,
  readEmployees,
  readIndustry,
  readListedStatus,
  readLocations,
  readOverview,
  readSectionCounts,
  readSalaryView,
  readSeniority,
  readSkillSignals,
  readSponsorshipV2,
  readWorkModel,
  slugifyCompany,
} from '@/lib/job-card-v2';

/* --------------------------------------------------------------- salary */

assert.deepEqual(readSalaryView('USD $157,000 - $184,000 per year'), {
  min: 157000, max: 184000, currency: 'USD', interval: 'year',
});
assert.deepEqual(readSalaryView('$22.00 - $27.50 per hour'), {
  min: 22, max: 27.5, currency: 'USD', interval: 'hour',
});
assert.deepEqual(readSalaryView('min: 200000; max: 350000; currency: USD; interval: per-year'), {
  min: 200000, max: 350000, currency: 'USD', interval: 'year',
});
// A year mentioned in the text must not become a salary amount.
assert.equal(readSalaryView('Competitive salary, reviewed in 2026'), null);
assert.equal(readSalaryView(null), null);
assert.equal(readSalaryView(''), null);

const yearly = readSalaryView('USD $157,000 - $184,000 per year');
assert.equal(formatSalaryView(yearly, 'zh-CN'), '$157K–184K/年');
assert.equal(formatSalaryView(yearly, 'en'), '$157K–184K/yr');
assert.equal(formatSalaryView(readSalaryView('$120000 per year'), 'en'), '$120K/yr');
assert.equal(formatSalaryView(null), null);

/* ------------------------------------------------------------ work model */

assert.equal(readWorkModel('Remote - US'), 'remote');
assert.equal(readWorkModel('', 'Hybrid (3 days in office)'), 'hybrid');
assert.equal(readWorkModel(null, null, 'On-site'), 'onsite');
assert.equal(readWorkModel('深圳'), null);
// Field order is precedence: an explicit workplace_type wins over location text.
assert.equal(readWorkModel('Hybrid', 'Remote'), 'hybrid');
// S12-1: Hybrid beats remote in mixed strings; negated remote resolves to onsite, never remote.
assert.equal(readWorkModel('Hybrid / Remote'), 'hybrid');
assert.equal(readWorkModel('Hybrid (2 days remote)'), 'hybrid');
assert.equal(readWorkModel('Not remote'), 'onsite');
assert.equal(readWorkModel('Remote work available: No'), 'onsite');
assert.equal(readWorkModel('Home-Office'), 'remote');

/* ------------------------------------------------------------- seniority */

assert.equal(readSeniority('Software Engineering Intern (Summer 2027)'), 'intern');
assert.equal(readSeniority('New Grad Software Engineer'), 'entry');
assert.equal(readSeniority('Principal Backend Engineer'), 'lead');
assert.equal(readSeniority('Senior Software Engineer, Developer Platform'), 'senior');
// S12-1: Lead/Senior beat Associate; MBA/experienced Associate must not be labeled entry.
assert.equal(readSeniority('Associate Director, Quantitative Research'), 'lead');
assert.equal(readSeniority('Associate Vice President, Risk'), 'lead');
assert.equal(readSeniority('Associate Partner'), 'lead');
assert.equal(readSeniority('Senior Associate, Private Equity'), 'senior');
assert.equal(readSeniority('Investment Banking Associate', 4, 6), 'mid');
assert.equal(readSeniority('Associate Software Engineer'), 'entry');
assert.equal(readSeniority('Associate Product Manager', 0, 2), 'entry');
assert.equal(readSeniority('Associate Software Engineer', 4, 6), 'mid');
// S12-1: Weekly/daily/biweekly pay normalizes to annual figures when interval='year'.
assert.deepEqual(readSalaryView('$1,200 - $1,500 per week'), {
  min: 62400, max: 78000, currency: 'USD', interval: 'year',
});
assert.deepEqual(readSalaryView('$500 per day'), {
  min: 130000, max: null, currency: 'USD', interval: 'year',
});
// Title wins over years.
assert.equal(readSeniority('Senior Analyst', 2, 4), 'senior');
// No title signal: fall back to the stated years.
assert.equal(readSeniority('Software Engineer', 6, 9), 'senior');
assert.equal(readSeniority('Software Engineer', 3, 5), 'mid');
assert.equal(readSeniority('Software Engineer', 0, 1), 'entry');
assert.equal(readSeniority('Software Engineer', 10, null), 'lead');
assert.equal(readSeniority('Software Engineer'), null);

/* ----------------------------------------------------------- sponsorship */

assert.deepEqual(readSponsorshipV2('yes', null), { kind: 'explicit', basis: 'jd' });
assert.deepEqual(readSponsorshipV2('no', null), { kind: 'no', basis: 'jd' });
assert.deepEqual(readSponsorshipV2('unknown', null), { kind: 'unknown', basis: null });
assert.deepEqual(
  readSponsorshipV2('yes', { fields: { sponsorship: { status: 'pending_recheck' } } }),
  { kind: 'likely', basis: 'company_history' },
);
assert.deepEqual(
  readSponsorshipV2(null, null, { similarRolesLastThreeYears: 4 }),
  { kind: 'likely', basis: 'company_history' },
);
assert.deepEqual(readSponsorshipV2(null, null, { similarRolesLastThreeYears: 0 }), { kind: 'unknown', basis: null });

/* --------------------------------------------------------------- company */

assert.equal(slugifyCompany('Chainguard, Inc.'), 'chainguard');
assert.equal(slugifyCompany('Bain & Company'), 'bainand');
assert.equal(slugifyCompany(null), 'company');

assert.deepEqual(readIndustry('Cloud Computing, Cyber Security, Software, Enterprise Software'), [
  'Cloud Computing', 'Cyber Security', 'Software',
]);
assert.deepEqual(readIndustry(['AI', 'ai', 'Fintech']), ['AI', 'Fintech']);
assert.deepEqual(readIndustry(null), []);

assert.deepEqual(readLocations('Seattle, WA; Bellevue, WA'), ['Seattle, WA', 'Bellevue, WA']);
assert.deepEqual(readLocations('United States'), ['United States']);
assert.deepEqual(readLocations(''), []);

/* ---------------------------------------------------------------- skills */

const structured = {
  sections: {
    requirements: ['Proficiency with Go and Kubernetes', 'Experience with CI/CD'],
    preferred: ['Argo Workflows'],
  },
  facets: { skills: ['go', 'kubernetes', 'argo workrflows', 'argo_workflows', 'ci_cd', 'terraform', 'aws', 'gcp'] },
};
const skills = readSkillSignals(structured, 6);
assert.equal(skills.length, 6);
assert.deepEqual(skills[0], { name: 'Go', must: true });
assert.deepEqual(skills[1], { name: 'Kubernetes', must: true });
assert.deepEqual(skills[3], { name: 'Argo Workflows', must: false });
assert.equal(readSkillSignals(null).length, 0);

/* ------------------------------------------------------------------ time */

const NOW = Date.parse('2026-12-03T05:00:00.000Z');
assert.equal(formatRelativeTime('2026-12-03T04:45:00.000Z', 'zh-CN', NOW), '15分钟前');
assert.equal(formatRelativeTime('2026-12-03T04:45:00.000Z', 'en', NOW), '15 minutes ago');
assert.equal(formatRelativeTime('2026-12-03T04:59:30.000Z', 'en', NOW), 'just now');
assert.equal(formatRelativeTime('2026-11-30T05:00:00.000Z', 'en', NOW), '3 days ago');
assert.equal(formatRelativeTime('not-a-date', 'en', NOW), null);
assert.equal(formatRelativeTime(null, 'en', NOW), null);

/* ----------------------------------------------------------------- model */

const model = buildJobCardV2({
  id: 42,
  title: 'Senior Software Engineer, Developer Platform',
  company: 'Chainguard',
  region: 'Seattle, WA; Bellevue, WA',
  workplace_type: 'Remote',
  sponsorship: 'yes',
  employment_type: 'Full-time',
  experience_min_years: 5,
  salary_range: 'USD $157,000 - $184,000 per year',
  posted_at: '2026-12-03T04:45:00.000Z',
  job_url: 'https://www.chainguard.dev/careers/123',
  requirements_structured: structured,
  company_meta: {
    name: 'Chainguard',
    short_desc: 'Chainguard is a cloud-native development platform that provides low-to-zero CVE container images.',
    industry: 'Cloud Computing, Cyber Security, Software',
    headquarters: 'Kirkland, Washington, USA',
    employee_range: '201-500',
    listed_status: 'public',
    ticker: ' CGNR ',
    exchange: ' NASDAQ ',
    website: ' https://www.chainguard.dev ',
    employees: 500,
  },
});

assert.equal(model.id, '42');
assert.equal(model.detailHref, '/jobs/42');
assert.equal(model.company.id, 'chainguard');
assert.equal(model.company.industry.length, 3);
assert.equal(model.company.oneLiner?.startsWith('Chainguard is'), true);
assert.deepEqual(model.location, { label: 'Seattle, WA', extra: 1, count: null, workModel: 'remote' });
assert.equal(model.level, 'senior');
// T1: "Full-time" is the canonical 社招 code, not the old four-value
// full_time/part_time enum. The card and the detail page share this resolver.
assert.equal(model.employment, '社招');
assert.equal(formatSalaryView(model.salary, 'zh-CN'), '$157K–184K/年');
assert.deepEqual(model.sponsorship, { kind: 'explicit', basis: 'jd' });
assert.equal(model.skills.length, 6);

/* ------------------------------------------- 0183 company profile fields */

// Passthrough: the listing/detail contract carries the employer profile, and
// string values are trimmed exactly once here (the API never re-formats them).
assert.equal(model.company.listedStatus, 'public');
assert.equal(model.company.ticker, 'CGNR');
assert.equal(model.company.exchange, 'NASDAQ');
assert.equal(model.company.website, 'https://www.chainguard.dev');
assert.equal(model.company.employees, 500);
// The existing fields keep their meaning alongside the new ones.
assert.equal(model.company.oneLiner?.startsWith('Chainguard is'), true);
assert.equal(model.company.employeeRange, '201-500');

// Listing status has exactly three states; anything else is `unknown`.
assert.equal(readListedStatus('public'), 'public');
assert.equal(readListedStatus('PRIVATE'), 'private');
assert.equal(readListedStatus('  public  '), 'public');
assert.equal(readListedStatus('listed'), 'unknown');
assert.equal(readListedStatus(null), 'unknown');

// Head count: positive integers only. 0 / negatives / floats / strings are not
// coerced — the card must never print a number the employer did not state.
assert.equal(readEmployees(500), 500);
assert.equal(readEmployees(-5), null);
assert.equal(readEmployees(0), null);
assert.equal(readEmployees(12.5), null);
assert.equal(readEmployees('500'), null);
assert.equal(readEmployees(null), null);

const profileMeta = readCompanyMeta('Acme', {
  short_desc: 'Acme builds rockets.',
  listed_status: 'public',
  ticker: '   ',
  exchange: '',
  website: '   ',
  employees: -3,
});
assert.equal(profileMeta.oneLiner, 'Acme builds rockets.');
assert.equal(profileMeta.listedStatus, 'public');
// Blank strings are states ("not listed"), not values.
assert.equal(profileMeta.ticker, null);
assert.equal(profileMeta.exchange, null);
assert.equal(profileMeta.website, null);
assert.equal(profileMeta.employees, null);
assert.equal(profileMeta.listedStatus === 'public', true);

// Backwards compatibility: callers that predate 0183 get unknown/null.
const legacyMeta = readCompanyMeta('Acme', { short_desc: 'Acme builds rockets.' });
assert.equal(legacyMeta.listedStatus, 'unknown');
assert.equal(legacyMeta.ticker, null);
assert.equal(legacyMeta.exchange, null);
assert.equal(legacyMeta.website, null);
assert.equal(legacyMeta.employees, null);
assert.equal(legacyMeta.oneLiner, 'Acme builds rockets.');

const privateMeta = readCompanyMeta('Acme', { listed_status: 'private', employees: 42 });
assert.equal(privateMeta.listedStatus, 'private');
assert.equal(privateMeta.ticker, null);
assert.equal(privateMeta.employees, 42);

// Sparse row: nothing but a title must still produce a renderable model.
const sparse = buildJobCardV2({ id: 7, title: 'Analyst', company: 'Acme' });
assert.equal(sparse.salary, null);
assert.equal(sparse.location.label, null);
assert.equal(sparse.location.workModel, null);
assert.equal(sparse.level, null);
assert.equal(sparse.company.oneLiner, null);
assert.equal(sparse.company.listedStatus, 'unknown');
assert.equal(sparse.company.ticker, null);
assert.equal(sparse.company.exchange, null);
assert.equal(sparse.company.website, null);
assert.equal(sparse.company.employees, null);
assert.equal(sparse.sponsorship.kind, 'unknown');
assert.deepEqual(sparse.skills, []);
assert.equal(sparse.detailHref, '/jobs/7');

// Logo candidates survive even when no company profile was joined.
const withLogo = buildJobCardV2({
  id: 9,
  title: 'Analyst',
  company: 'Acme',
  logo_url: 'https://cdn.example.com/acme.png',
  logo_fallback_url: 'https://cdn.example.com/acme-fav.png',
});
assert.equal(withLogo.company.logoUrl, 'https://cdn.example.com/acme.png');
assert.equal(withLogo.company.logoFallbackUrl, 'https://cdn.example.com/acme-fav.png');

/* ------------------------------------------- real-catalogue shapes (2026-12) */

// Pay bands listed per level must keep the first band; min/max across the whole
// string would invent a range nobody posted.
assert.deepEqual(readSalaryView('$145,311 - $196,597; $158,931 - $215,025'), {
  min: 145311, max: 196597, currency: 'USD', interval: 'year',
});
// Hourly strings as they arrive from the feed.
assert.deepEqual(readSalaryView('$33.00 to $46.00'), { min: 33, max: 46, currency: 'USD', interval: 'hour' });
assert.equal(formatSalaryView(readSalaryView('USD 35.00 - 41.00'), 'en'), '$35–41/hr');

// Feeds collapse multi-site postings to "N Locations"; keep the count localised.
const multiSite = buildJobCardV2({ id: 3, title: 'Engineer', company: 'Stryker', region: '3 Locations' });
assert.equal(multiSite.location.label, null);
assert.equal(multiSite.location.count, 3);
assert.equal(multiSite.location.extra, 0);

// Enum strings arrive in every casing the collector emits.
assert.equal(normaliseEmploymentType('FullTime'), 'full_time');
assert.equal(normaliseEmploymentType('Full time'), 'full_time');
assert.equal(normaliseEmploymentType('part-time'), 'part_time');
assert.equal(normaliseEmploymentType('Temporary'), 'contract');
assert.equal(readWorkModel('OnSite'), 'onsite');
assert.equal(readWorkModel('In-Office'), 'onsite');
assert.equal(readWorkModel('Hybrid'), 'hybrid');

// Education + section sizes feed the detail page's at-a-glance block.
assert.deepEqual(readEducation({ facets: { education_level: 'master', education_field: 'Business' } }), {
  level: 'master',
  field: 'Business',
});
assert.equal(readEducation({ facets: { education_level: "Bachelor's degree" } }).level, 'bachelor');
assert.equal(readEducation({ facets: { education_level: 'PhD' } }).level, 'doctorate');
assert.deepEqual(readEducation({ facets: {} }), { level: null, field: null });
assert.deepEqual(
  readSectionCounts({
    sections: { responsibilities: ['a', 'b'], requirements: ['x'], preferred: [], benefits: ['b1'] },
  }),
  { responsibilities: 2, requirements: 1, preferred: 0, benefits: 1 },
);

/* --------------------------------------------------------------- overview */

// `jobs.overview` is empty for nearly every feed row; the detail page quotes the
// employer's opening paragraph instead. These cases mirror the real shapes.
assert.equal(readOverview(null), null);
assert.equal(readOverview('Too short.'), null);
assert.equal(
  readOverview('<p>We are building the data platform that powers every product surface.</p><ul><li>Own the pipeline</li><li>Ship it</li></ul>'),
  'We are building the data platform that powers every product surface.',
);
assert.equal(readOverview('- Own the pipeline\n- Ship the schemas\n- Keep it boring'), null);
assert.equal(
  readOverview('About us:\n\nWe are a distributed team building developer tools for data engineers.'),
  'We are a distributed team building developer tools for data engineers.',
);

const longOverview = readOverview('We are hiring an engineer to own the pipeline. ' + 'Every sentence here is filler. '.repeat(20));
assert.equal(longOverview?.endsWith('…'), true);
assert.equal((longOverview?.length ?? 0) <= 421, true);

console.log('job-card-v2: all assertions passed');
