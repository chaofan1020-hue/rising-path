/**
 * Runtime checks for src/lib/job-card.ts against values actually observed in
 * production jobs_v3 (2026-12-02). Run:
 *   node node_modules/tsx/dist/cli.mjs scripts/dev-job-card-check.ts
 */
import {
  buildJobCardModel,
  formatExperience,
  formatRelativeAge,
  formatSalary,
  normaliseEmploymentType,
  parseSalaryRange,
  readSponsorship,
} from '../src/lib/job-card';

let failures = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const ok = a === e;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(46)} ${ok ? '' : `expected=${e} got=${a}`}`);
}

// --- employment_type: real production values, including the junk ones
check('employment Full time', normaliseEmploymentType('Full time'), 'full_time');
check('employment FullTime', normaliseEmploymentType('FullTime'), 'full_time');
check('employment FULL_TIME', normaliseEmploymentType('FULL_TIME'), 'full_time');
check('employment Regular', normaliseEmploymentType('Regular'), 'full_time');
check('employment Permanent', normaliseEmploymentType('Permanent'), 'full_time');
check('employment Part-time', normaliseEmploymentType('Part-time'), 'part_time');
check('employment PartTime', normaliseEmploymentType('PartTime'), 'part_time');
check('employment Temporary/ locum', normaliseEmploymentType('Temporary/ locum'), 'contract');
check('employment contract', normaliseEmploymentType('contract'), 'contract');
check('employment Intern', normaliseEmploymentType('Intern'), 'internship');
check('employment internship', normaliseEmploymentType('internship'), 'internship');
check('employment junk UI label', normaliseEmploymentType('Remote Work Available: No'), null);
check('employment junk Job Descr', normaliseEmploymentType('Job Descr'), null);
check('employment Other', normaliseEmploymentType('Other'), null);
check('employment empty', normaliseEmploymentType(''), null);

// --- experience
check('experience fresher', formatExperience(0, null), '应届可投');
check('experience 3+', formatExperience(3, null), '3+ 年');
check('experience 3-5', formatExperience(3, 5), '3–5 年');
check('experience from string', formatExperience('2', '4'), '2–4 年');
check('experience missing', formatExperience(null, null), null);
check('experience absurd', formatExperience(120, null), null);

// --- salary: the four real flavours, including hourly vs yearly
check('salary USD yearly range', formatSalary('USD $119,800 - $234,700 per year'), '$120k–235k/年');
check('salary plain range (no currency)', formatSalary('$207000 - $300000'), '$207k–300k/年');
check('salary hourly', formatSalary('$22.00 - $27.50'), '$22–27.5/时');
check('salary structured kv', formatSalary('min: 200000; max: 350000; currency: USD; interval: per-year-'), '$200k–350k/年');
check('salary EUR yearly', formatSalary('EUR €60,000 - €80,000 per year'), '€60k–80k/年');
check('salary single value', formatSalary('$150000'), '$150k/年');
check('salary garbage', formatSalary('competitive'), null);
check('salary empty', formatSalary(''), null);
const hourly = parseSalaryRange('$22.00 - $27.50');
check('salary hourly interval detected', hourly?.interval, 'hour');
const yearly = parseSalaryRange('USD $102,100 - $202,200 per year');
check('salary yearly interval detected', yearly?.interval, 'year');

// --- relative age
const now = Date.parse('2026-12-02T06:00:00Z');
check('age minutes', formatRelativeAge('2026-12-02T05:35:00Z', now), '刚刚');
check('age hours', formatRelativeAge('2026-12-02T01:00:00Z', now), '5 小时前');
check('age yesterday', formatRelativeAge('2026-12-01T04:00:00Z', now), '昨天');
check('age days', formatRelativeAge('2026-11-29T06:00:00Z', now), '3 天前');
check('age months', formatRelativeAge('2026-09-02T06:00:00Z', now), '3 个月前');
check('age future ignored', formatRelativeAge('2026-12-09T06:00:00Z', now), null);
check('age missing', formatRelativeAge(null, now), null);

// --- sponsorship: three states, inferred flag from field_evidence
check('sponsor unknown', readSponsorship('unknown', null), { state: 'unknown', inferred: false });
check('sponsor verified yes',
  readSponsorship('yes', { fields: { sponsorship: { status: 'verified', source: 'official_description' } } }),
  { state: 'yes', inferred: false });
check('sponsor inferred no',
  readSponsorship('no', { fields: { sponsorship: { status: 'pending_recheck', source: 'official_description_inferred' } } }),
  { state: 'no', inferred: true });
check('sponsor empty string', readSponsorship('', null), { state: 'unknown', inferred: false });

// --- full model, shaped like a real jobs_v3 row
const model = buildJobCardModel({
  id: 613194,
  title: '  Senior Frontend Engineer ',
  company: ' Mistral ',
  region: 'Singapore',
  sponsorship: 'yes',
  employment_type: 'FullTime',
  experience_min_years: 5,
  salary_range: 'USD $119,800 - $234,700 per year',
  posted_at: '2026-11-29T06:00:00Z',
  apply_url: 'https://jobs.lever.co/mistral/abc',
  requirements_structured: { facets: { skills: ['figma', 'scala', 'python', 'python', 'SQL'] } },
  field_evidence: { fields: { sponsorship: { status: 'verified', source: 'official_description' } } },
}, now);
check('model title trimmed', model.title, 'Senior Frontend Engineer');
check('model company trimmed', model.company, 'Mistral');
check('model location', model.location, 'Singapore');
check('model sponsorship', model.sponsorship, { state: 'yes', inferred: false });
check('model experience', model.experience, '5+ 年');
check('model employment', model.employment, 'full_time');
check('model posted', model.posted, '3 天前');
check('model skills deduped+cased+limited', model.skills, ['Figma', 'Scala', 'Python']);

// skills must not mangle acronyms (seen in production: AWS -> Aws, SQL -> Sql)
const acronyms = buildJobCardModel({
  id: 2,
  title: 'Data Engineer',
  requirements_structured: { facets: { skills: ['aws', 'sql', 'sap', 'go', 'r', 'python'] } },
}, now);
check('skills keep acronyms', acronyms.skills, ['AWS', 'SQL', 'SAP']);

// facet keys arrive snake_cased; the card must not show "machine_learning"
const snake = buildJobCardModel({
  id: 3,
  title: 'ML Engineer',
  requirements_structured: { facets: { skills: ['machine_learning', 'deep_learning', 'cpp', 'node_js'] } },
}, now);
check('skills de-snake-case', snake.skills, ['Machine Learning', 'Deep Learning', 'Cpp']);
check('model salary', model.salary, '$120k–235k/年');
check('model apply url', model.applyUrl, 'https://jobs.lever.co/mistral/abc');

// --- sparse row: the card must degrade, not invent
const sparse = buildJobCardModel({ id: 1, title: 'Warehouse Associate' }, now);
check('sparse company placeholder', sparse.company, '未知公司');
check('sparse no location', sparse.location, null);
check('sparse sponsorship unknown', sparse.sponsorship.state, 'unknown');
check('sparse no experience', sparse.experience, null);
check('sparse no salary', sparse.salary, null);
check('sparse no skills', sparse.skills, []);
check('sparse no url', sparse.applyUrl, null);

console.log(`\n${failures === 0 ? 'ALL PASSED' : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
