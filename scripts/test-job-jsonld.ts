import assert from 'node:assert/strict';

import {
  buildJobPostingJsonLd,
  employmentTypeFor,
  jobSeoDescription,
  serializeJsonLd,
  siteBaseUrl,
} from '../src/lib/job-jsonld';

delete process.env.NEXT_PUBLIC_SITE_URL;
assert.equal(siteBaseUrl(), 'https://liorvix.com');
process.env.NEXT_PUBLIC_SITE_URL = 'https://staging.liorvix.com/';
assert.equal(siteBaseUrl(), 'https://staging.liorvix.com');
delete process.env.NEXT_PUBLIC_SITE_URL;

const full = buildJobPostingJsonLd({
  id: 660200,
  title: 'Principal ML and AI Engineer',
  company: 'Xero',
  region: 'US, WA, Seattle',
  description: 'Build ML systems.\nShip them.',
  created_at: '2026-12-01T08:00:00.000Z',
  valid_through: '2027-01-15T00:00:00.000Z',
  job_type: '社招',
  company_domain: 'xero.com',
});

assert.equal(full['@type'], 'JobPosting');
assert.equal(full.title, 'Principal ML and AI Engineer');
assert.equal(full.description, 'Build ML systems.\nShip them.');
assert.equal(full.datePosted, '2026-12-01');
assert.equal(full.validThrough, '2027-01-15');
assert.equal(full.employmentType, 'FULL_TIME');
assert.equal(full.hiringOrganization.name, 'Xero');
assert.equal(full.hiringOrganization.sameAs, 'https://xero.com');
assert.equal(full.url, 'https://liorvix.com/jobs/660200');
assert.equal(full.identifier.value, '660200');
assert.equal(full.jobLocation?.address.addressLocality, 'US, WA, Seattle');
assert.equal(full.jobLocationType, undefined);

// Remote 岗位标 TELECOMMUTE；日期不可解析时整段省略，不写 "ASAP"
const remote = buildJobPostingJsonLd({
  id: 2,
  title: 'Remote Engineer',
  company: 'Assured',
  region: 'Remote, United States',
  requirements: 'Must know Rust.',
  created_at: 'not-a-date',
  valid_through: 'ASAP',
  job_type: '实习',
});
assert.equal(remote.jobLocationType, 'TELECOMMUTE');
assert.equal(remote.datePosted, undefined);
assert.equal(remote.validThrough, undefined);
assert.equal(remote.description, 'Must know Rust.');
assert.equal(remote.employmentType, 'INTERN');
assert.equal(remote.hiringOrganization.sameAs, undefined);

// 没有地点、没有描述也不能崩
const bare = buildJobPostingJsonLd({ id: 3, title: 'Job', company: 'ACME' });
assert.equal(bare.jobLocation, undefined);
assert.equal(bare.description, 'Job · ACME');
assert.equal(bare.employmentType, undefined);

// 每种合同类型
assert.equal(employmentTypeFor('Part-time'), 'PART_TIME');
assert.equal(employmentTypeFor('合同工'), 'CONTRACTOR');
assert.equal(employmentTypeFor('Temporary'), 'TEMPORARY');
assert.equal(employmentTypeFor('校招'), 'FULL_TIME');
assert.equal(employmentTypeFor(''), undefined);
assert.equal(employmentTypeFor(null), undefined);

// </script> 必须转义，否则 JSON-LD 会把标签截断
const escaped = serializeJsonLd({ description: 'oops </script><b>x</b>' });
assert.ok(!escaped.includes('</script>'));
assert.ok(escaped.includes('\\u003c/script>'));

// 摘要：压空白、截断、空描述回退
const long = jobSeoDescription({ id: 4, title: 't', company: 'Xero', description: 'a '.repeat(300) });
assert.ok(long.length <= 160, `摘要应 ≤160，实际 ${long.length}`);
assert.ok(long.endsWith('…'));
assert.equal(jobSeoDescription({ id: 5, title: 't', company: 'Xero', region: 'AU', description: 'A\n\nB   C' }), 'A B C');
assert.equal(jobSeoDescription({ id: 6, title: 'Job', company: 'Xero' }), 'Job · Xero — Liorvix 岗位详情');
assert.equal(jobSeoDescription({ id: 7, title: 'Job', company: 'Xero', region: 'AU' }), 'Job · Xero · AU — Liorvix 岗位详情');

// 占位地点（未注明/unknown）不能混进 addressLocality 或拼接进描述，重复地名须清洗
const placeholderRegion = buildJobPostingJsonLd({ id: 8, title: 'Backend Engineer', company: 'Acme', region: '未注明' });
assert.equal(placeholderRegion.jobLocation, undefined);
assert.equal(placeholderRegion.description, 'Backend Engineer · Acme');
assert.equal(jobSeoDescription({ id: 8, title: 'Backend Engineer', company: 'Acme', region: '未注明' }), 'Backend Engineer · Acme — Liorvix 岗位详情');
const repeatedCity = buildJobPostingJsonLd({ id: 9, title: 'Engineer', company: 'Xero', region: 'Melbourne, Melbourne' });
assert.equal(repeatedCity.jobLocation?.address.addressLocality, 'Melbourne');

// Q3-3: 规范 baseSalary、workplace_type Remote -> TELECOMMUTE 与 posted_at 优先
const rich = buildJobPostingJsonLd({
  id: 10,
  title: 'Staff Data Engineer',
  company: 'Stripe',
  region: 'New York, NY',
  description: 'Build data systems.',
  posted_at: '2026-12-18T10:00:00.000Z',
  created_at: '2026-12-20T00:00:00.000Z',
  valid_through: '2027-02-01T00:00:00.000Z',
  employment_type: 'Full-time',
  workplace_type: 'Remote',
  salary_min: 180000,
  salary_max: 240000,
  salary_currency: 'USD',
  salary_period: 'year',
});
assert.equal(rich.datePosted, '2026-12-18');
assert.equal(rich.validThrough, '2027-02-01');
assert.equal(rich.jobLocationType, 'TELECOMMUTE');
assert.equal(rich.employmentType, 'FULL_TIME');
assert.deepEqual(rich.baseSalary, {
  '@type': 'MonetaryAmount',
  currency: 'USD',
  value: { '@type': 'QuantitativeValue', minValue: 180000, maxValue: 240000, unitText: 'YEAR' },
});

console.log('job json-ld tests passed');
