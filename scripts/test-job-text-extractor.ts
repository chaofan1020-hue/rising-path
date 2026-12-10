import assert from 'node:assert/strict';

import {
  extractExperienceFromDescription,
  extractFieldsFromDescription,
  extractSalaryFromDescription,
  extractSkillsFromDescription,
  extractWorkplaceFromDescription,
} from '../src/lib/job-text-extractor';

// 1. Zocdoc sample: multiline heading before salary, 4+ years experience, hybrid work, Excel/Looker
const zocdocJd = `
Our Mission
Zocdoc is building healthcare infrastructure.

You'll enjoy this role if you...
- Enjoy building models

You'll be successful in this role if you have...
- 4+ years of work experience in strategic finance or investment banking
- Advanced proficiency in Excel and BI tools (e.g., Looker, SQL)

Benefits
- Flexible, hybrid work environment at our convenient Soho location

NYC Base Salary Range

$145,000 - $180,000

Certain positions are also eligible for variable pay.
`;
const zocdoc = extractFieldsFromDescription(zocdocJd);
assert.ok(zocdoc.salary);
assert.equal(zocdoc.salary.parsed.min, 145000);
assert.equal(zocdoc.salary.parsed.max, 180000);
assert.equal(zocdoc.salary.parsed.currency, 'USD');
assert.equal(zocdoc.experience.min, 4);
assert.equal(zocdoc.workplaceType, 'Hybrid');
assert.deepEqual(zocdoc.skills, ['Excel', 'Looker', 'SQL']);

// 2. DigitalOcean sample: inline base salary + 1 year experience
const doJd = `
Base Salary Range: $107,411 - $169,200 per year
Requirements:
- 1 year of experience in accounting or GAAP reporting
- Experience with NetSuite and Excel
`;
const doExtracted = extractFieldsFromDescription(doJd);
assert.ok(doExtracted.salary);
assert.equal(doExtracted.salary.parsed.min, 107411);
assert.equal(doExtracted.salary.parsed.max, 169200);
assert.equal(doExtracted.salary.parsed.period, 'year');
assert.equal(doExtracted.experience.min, 1);
assert.ok(doExtracted.skills.includes('GAAP'));
assert.ok(doExtracted.skills.includes('NetSuite'));

// 3. ALTEN hourly rate sample
const altenSal = extractSalaryFromDescription('Target hourly rate: $80 - $90/hr depending on experience. SolidWorks and GD&T required.');
assert.ok(altenSal);
assert.equal(altenSal.parsed.min, 80);
assert.equal(altenSal.parsed.max, 90);
assert.equal(altenSal.parsed.period, 'hour');

// 4. Reject company revenue, funding, and 401k/relocation amounts
assert.equal(
  extractSalaryFromDescription('Our company raised $120M in Series C funding and manages $500M revenue.'),
  null,
);
assert.equal(
  extractSalaryFromDescription('Benefits include 401(k) match up to $5,000 and $10,000 relocation stipend.'),
  null,
);
assert.equal(
  extractSalaryFromDescription('Compensation includes a $15,000 sign-on bonus.'),
  null,
);

// 5. Workplace conflict guard: never guess when multiple modes conflict
assert.equal(extractWorkplaceFromDescription('This is a 100% remote role across North America.'), 'Remote');
assert.equal(extractWorkplaceFromDescription('This is an on-site role in our Austin office.'), 'On-site');
assert.equal(
  extractWorkplaceFromDescription('Available as a remote role or on-site role depending on location.'),
  null,
);

// 6. Skill boundary checks (C++, C#, Go, Rust vs ordinary English words)
const skillText = 'Looking for someone good at going fast, trusting teammates, using C++, C#, .NET, TypeScript, Python, and Go, Rust services.';
const skills = extractSkillsFromDescription(skillText);
assert.ok(skills.includes('C++'));
assert.ok(skills.includes('C#'));
assert.ok(skills.includes('.NET'));
assert.ok(skills.includes('TypeScript'));
assert.ok(skills.includes('Python'));
assert.ok(skills.includes('Go'));
assert.ok(skills.includes('Rust'));

const falsePositiveEnglish = 'We go to market quickly and trust our good engineers to write clean code.';
assert.deepEqual(extractSkillsFromDescription(falsePositiveEnglish), []);

// 7. Experience helper & age-requirement rejection
assert.equal(extractExperienceFromDescription('2-4 years of backend engineering experience').min, 2);
assert.equal(extractExperienceFromDescription('2-4 years of backend engineering experience').max, 4);
assert.equal(extractExperienceFromDescription('2-4 years of backend engineering experience').text, '2-4 years');
assert.deepEqual(
  extractExperienceFromDescription('Must be at least 18 years old to work in the yard and pass a drug screen.'),
  { min: null, max: null, text: null },
);

// 8. SmartRecruiters multiline salary without commas & bare single-number guard
const abbvieJd = `
Full-time
Salary Min: 124500
Therapy Area: Neuroscience
Salary Max: 236500
Workday Global Grade: 19
Compensation: USD
124500
- USD
236500
- yearly
Company Description
`;
const abbvieSal = extractSalaryFromDescription(abbvieJd);
assert.ok(abbvieSal);
assert.equal(abbvieSal.parsed.min, 124500);
assert.equal(abbvieSal.parsed.max, 236500);
assert.equal(abbvieSal.parsed.currency, 'USD');
assert.equal(abbvieSal.parsed.period, 'year');

assert.equal(extractSalaryFromDescription('Compensation: USD 124'), null);
const explicitHourly = extractSalaryFromDescription('Compensation: $20/hour');
assert.ok(explicitHourly);
assert.equal(explicitHourly.parsed.min, 20);
assert.equal(explicitHourly.parsed.period, 'hour');

const inferredHourlyRange = extractSalaryFromDescription('Pay range: $21.50 - $32.20');
assert.ok(inferredHourlyRange);
assert.equal(inferredHourlyRange.parsed.min, 21.5);
assert.equal(inferredHourlyRange.parsed.max, 32.2);
assert.equal(inferredHourlyRange.parsed.period, 'hour');

// 9. Common-word brand names: verb/prose usages must not become skills
assert.deepEqual(extractSkillsFromDescription("We'd love to meet you if you think you'd excel in this role."), []);
assert.deepEqual(extractSkillsFromDescription('Through the workday you will support the team and sketch out ideas.'), []);
assert.deepEqual(extractSkillsFromDescription('The notion that process beats talent is wrong.'), []);
assert.ok(extractSkillsFromDescription('Advanced Excel, PowerPoint and Tableau skills.').includes('Excel'));
assert.ok(extractSkillsFromDescription('Experience with Workday HCM and payroll.').includes('Workday'));
assert.ok(extractSkillsFromDescription('Figma, Sketch and Adobe XD for design.').includes('Sketch'));
assert.ok(extractSkillsFromDescription('Team wiki lives in Notion.').includes('Notion'));
assert.ok(!extractSkillsFromDescription('Workday Global Grade: 19').includes('Workday'));

console.log('job-text-extractor: all assertions passed');