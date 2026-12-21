import assert from 'node:assert/strict';
import { normalizeFeedItem } from '../src/lib/jobs-feed';

const evidence = { structured_field_sources: { employment_type: 'official_payload', location: 'official_payload' } };
// The feed client is ATS-only by default (JOBS_FEED_V2_ENABLED defaults on and
// JOBS_FEED_ALLOW_LEGACY is an explicit opt-in), and that lane drops any row
// without a `source_key`. These cases exercise employment/experience
// normalization, not the legacy lane, so the fixture carries a stable ATS key
// instead of flipping the gate.
const base = {
  id: 'standard-test', source_key: 'greenhouse:fixture', company_name: 'Example', title: 'Software Engineer',
  source_url: 'https://careers.example.com/jobs/standard-test', location: 'New York, NY', country: 'United States',
  source_evidence: evidence,
};

const experienced = normalizeFeedItem({ ...base, description: 'Bachelor degree and 3+ years of experience building distributed systems.' });
assert.ok(experienced);
assert.equal(experienced.employment_category, '未知');
assert.equal(experienced.experience_min_years, 3);
assert.equal(experienced.experience_max_years, null);

const internship = normalizeFeedItem({ ...base, title: '2027 Summer Analyst Internship', employment_type: 'Internship' });
assert.ok(internship);
assert.equal(internship.employment_category, '实习');

const graduate = normalizeFeedItem({ ...base, title: 'New Graduate Software Engineer', level: 'Entry Level' });
assert.ok(graduate);
assert.equal(graduate.employment_category, '校招');
assert.equal(graduate.experience_min_years, 0);

const analystProgram = normalizeFeedItem({ ...base, title: '2027 Operations Full-time Analyst Program', employment_type: 'Full-Time', level: 'Analyst' });
assert.ok(analystProgram);
assert.equal(analystProgram.employment_category, '校招');

const range = normalizeFeedItem({ ...base, description: 'Requires 2-4 years of relevant experience.' });
assert.ok(range);
assert.equal(range.experience_min_years, 2);
assert.equal(range.experience_max_years, 4);

// "International" and "Internal" must never turn an experienced role into
// an internship merely because they contain the letters "intern".
const internationalManager = normalizeFeedItem({
  ...base,
  title: 'International Private Bank, Vice President',
  description: 'Experienced professional role requiring 5+ years of experience.',
});
assert.ok(internationalManager);
assert.equal(internationalManager.employment_category, '社招');
assert.equal(internationalManager.experience_min_years, 5);

const seniorInternLabel = normalizeFeedItem({
  ...base,
  title: 'Internship Software Engineer',
  description: 'Entry-level opportunity; 3+ years of relevant experience preferred.',
});
assert.ok(seniorInternLabel);
assert.equal(seniorInternLabel.employment_category, '实习');
assert.equal(seniorInternLabel.experience_min_years, 3);

const internCompanyHistory = normalizeFeedItem({
  ...base,
  title: 'Engineering Product Management Specialist I (Intern) – United States',
  description: 'Why Cisco? We’ve been innovating fearlessly for 40 years to create solutions. Collaborate with engineering and design teams to define product strategy and requirements.',
});
assert.ok(internCompanyHistory);
assert.equal(internCompanyHistory.employment_category, '实习');
assert.equal(internCompanyHistory.experience_min_years, null);
assert.equal(internCompanyHistory.experience_max_years, null);

const malformedLargeRequirement = normalizeFeedItem({
  ...base,
  description: '1000 years of experience required.',
});
assert.ok(malformedLargeRequirement);
assert.equal(malformedLargeRequirement.experience_min_years, null);
assert.equal(malformedLargeRequirement.experience_max_years, null);

const numericOverflowBoundary = normalizeFeedItem({ ...base, experience_min_years: 999.95 });
assert.ok(numericOverflowBoundary);
assert.equal(numericOverflowBoundary.experience_min_years, null);

// Q1-2: Part-time / Contract canonical mapping & no raw English leaks into employment_category
const partTimeRole = normalizeFeedItem({ ...base, title: 'Customer Support Associate', employment_type: 'Part-time' });
assert.ok(partTimeRole);
assert.equal(partTimeRole.employment_category, '兼职');
assert.equal(partTimeRole.job_type, '兼职');
assert.equal(partTimeRole.employment_type, 'Part-time');

const contractRole = normalizeFeedItem({ ...base, title: 'Cloud Architect', employment_type: 'Contractor' });
assert.ok(contractRole);
assert.equal(contractRole.employment_category, '合同');
assert.equal(contractRole.job_type, '合同');
assert.equal(contractRole.employment_type, 'Contract');

const unknownRawType = normalizeFeedItem({ ...base, title: 'Analyst', employment_type: 'Remote Work Available: No' });
assert.ok(unknownRawType);
assert.equal(unknownRawType.employment_category, '未知');
assert.equal(unknownRawType.employment_type, null);

// Q1-2: Workplace negation guard & bare "Office" location name guard
const notRemote = normalizeFeedItem({
  ...base,
  location: 'New York Office',
  workplace_type: 'Not Remote',
  source_evidence: { structured_field_sources: { location: 'official_payload', workplace_type: 'official_payload' } },
});
assert.ok(notRemote);
assert.equal(notRemote.workplace_type, null);

// Q1-2: RTX #763120 end-to-end feed normalization (suffix salary + Hybrid heading + U.S. Person ITAR)
const rtxFeed = normalizeFeedItem({
  ...base,
  company_name: 'RTX (Raytheon)',
  title: 'AI Engineer - Early Career',
  source_url: 'https://globalhr.wd5.myworkdayjobs.com/rec_rtx_ext_gateway/job/123',
  source_evidence: { source_type: 'official_ats', structured_field_sources: { location: 'official_payload' } },
  description: [
    'Hybrid: Employees who are working in Hybrid roles will work regularly both onsite and offsite.',
    'The salary range for this role is 68,900 USD - 131,100 USD.',
    'This job requires a U.S. Person. A U.S. Person is a lawful permanent resident as defined in 8 U.S.C. 1101(a)(20).',
  ].join('\n'),
});
assert.ok(rtxFeed);
assert.equal(rtxFeed.salary_range, '68,900 USD - 131,100 USD');
assert.equal(rtxFeed.workplace_type, 'Hybrid');
assert.equal(rtxFeed.sponsorship, 'no');

console.log('job standard fields tests passed');
