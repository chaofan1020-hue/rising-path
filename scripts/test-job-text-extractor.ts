import assert from 'node:assert/strict';

import {
  extractEmploymentTypeFromText,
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

// 10. Q1-2 regressions: suffix currencies (RTX #763120, EU/UK), title/Workday workplace & negation guards
const rtx763120Jd = `
Hybrid: Employees who are working in Hybrid roles will work regularly both onsite and offsite.
The salary range for this role is 68,900 USD - 131,100 USD.
The salary range provided is a good faith estimate representative of all experience levels.
`;
const rtxExtracted = extractFieldsFromDescription(rtx763120Jd, 'AI Engineer - Early Career');
assert.ok(rtxExtracted.salary, 'RTX suffix-currency USD salary should extract');
assert.equal(rtxExtracted.salary.parsed.min, 68900);
assert.equal(rtxExtracted.salary.parsed.max, 131100);
assert.equal(rtxExtracted.salary.parsed.currency, 'USD');
assert.equal(rtxExtracted.workplaceType, 'Hybrid', 'RTX Hybrid heading should extract');

const euSuffixSal = extractSalaryFromDescription('Base salary range: 60,000 - 80,000 EUR depending on level.');
assert.ok(euSuffixSal);
assert.equal(euSuffixSal.parsed.min, 60000);
assert.equal(euSuffixSal.parsed.max, 80000);
assert.equal(euSuffixSal.parsed.currency, 'EUR');

const ukPeriodSuffixSal = extractSalaryFromDescription('Compensation includes 85,000 GBP per annum plus bonus.');
assert.ok(ukPeriodSuffixSal);
assert.equal(ukPeriodSuffixSal.parsed.min, 85000);
assert.equal(ukPeriodSuffixSal.parsed.currency, 'GBP');
assert.equal(ukPeriodSuffixSal.parsed.period, 'year');

// Title marker extraction (RTX #763121)
assert.equal(extractWorkplaceFromDescription('General engineering duties.', 'Senior Software Engineer (Onsite)'), 'On-site');
assert.equal(extractWorkplaceFromDescription('General engineering duties.', 'Backend Engineer - Hybrid'), 'Hybrid');
assert.equal(extractWorkplaceFromDescription('Work Arrangement: Remote\nBuild cloud services.'), 'Remote');

// Multi-mode Workday glossary must stay null (never guess!)
const workdayGlossaryJd = `
Onsite: Employees who are working in Onsite roles will work primarily onsite.
Hybrid: Employees who are working in Hybrid roles will work regularly both onsite and offsite.
Remote: Employees who are working in Remote roles will work primarily offsite.
`;
assert.equal(extractWorkplaceFromDescription(workdayGlossaryJd), null);

// Negation guard: "not remote" must never resolve to Remote
assert.equal(extractWorkplaceFromDescription('This is not a remote role and requires daily lab attendance.'), null);

// 11. Q3.5-2 regressions: expanded enterprise workplace, region fallback, employment type, multi-lang experience & cross-industry skills
assert.equal(extractWorkplaceFromDescription('Team members work 3 days per week in the office in Seattle.'), 'Hybrid');
assert.equal(extractWorkplaceFromDescription('This role is expected to work in-person at our Munich plant.'), 'On-site');
assert.equal(extractWorkplaceFromDescription('You can work from home across Canada.'), 'Remote');
assert.equal(extractWorkplaceFromDescription('General duties.', 'Staff Engineer', 'San Francisco, CA (Hybrid)'), 'Hybrid');
assert.equal(extractWorkplaceFromDescription('General duties.', 'Staff Engineer', 'Remote - US'), 'Remote');
assert.equal(extractEmploymentTypeFromText('Employment Type: Full-time\nBuild backend systems.'), 'Full-time');
assert.equal(extractEmploymentTypeFromText('General duties.', 'Vendeur CDI Temps Partiel H/F'), null); // conflicting CDI + Temps Partiel -> null
assert.equal(extractEmploymentTypeFromText('General duties.', 'Store Associate (Part-Time)'), 'Part-time');
assert.equal(extractEmploymentTypeFromText('This is a fixed-term contract position for 12 months.'), 'Contract');
assert.equal(extractExperienceFromDescription('Minimum of three (3) years of enterprise architecture experience.').min, 3);
assert.equal(extractExperienceFromDescription('Mindestens 5 Jahre Berufserfahrung im Bereich Cloud.').min, 5);
assert.equal(extractExperienceFromDescription('実務経験3年以上（Webアプリケーション開発）').min, 3);
const crossSkills = extractSkillsFromDescription('Experience with HIPAA, SOC 2, Okta, FactSet, SOX, and Six Sigma.');
assert.ok(crossSkills.includes('HIPAA'));
assert.ok(crossSkills.includes('SOC 2'));
assert.ok(crossSkills.includes('Okta'));
assert.ok(crossSkills.includes('FactSet'));
assert.ok(crossSkills.includes('SOX'));
assert.ok(crossSkills.includes('Six Sigma'));

// Q3.5-2 false-positive & real-ATS workplace guards
assert.equal(extractWorkplaceFromDescription('Join our team!\n\n#LI-Onsite\n\nPrivacy policy.'), 'On-site');
assert.equal(extractWorkplaceFromDescription('Join our team!\n\n#li-hybrid'), 'Hybrid');
assert.equal(extractWorkplaceFromDescription('Work Schedule:\nOnsite – Buffalo, NY'), 'On-site');
assert.equal(extractWorkplaceFromDescription('This role will be onsite in Greater Seattle Area.'), 'On-site');
assert.equal(extractWorkplaceFromDescription('We are an office-first company and value collaboration.'), 'On-site');
assert.equal(extractWorkplaceFromDescription('Security practices for Azure-based and hybrid environments.'), null);
assert.equal(extractWorkplaceFromDescription('Flight Computers and Remote Input/Output (RIOs).'), null);
assert.deepEqual(extractSkillsFromDescription('Client outreach in Palo Alto on an epic journey at the helm.'), []);

// 12. Stage S12-3 regressions: case-sensitive React/PLC, disambiguated dbt/AML/GCP/Spark,
// QA frameworks, finance synonyms, title-priority ranking & employer self-tag suppression
assert.deepEqual(
  extractSkillsFromDescription('Traders must react quickly to market conditions at Barclays UK PLC.'),
  [],
);
assert.ok(extractSkillsFromDescription('Build web apps with React, TypeScript, and Playwright.').includes('React'));
assert.ok(extractSkillsFromDescription('Build web apps with React, TypeScript, and Playwright.').includes('Playwright'));
assert.deepEqual(
  extractSkillsFromDescription('Licensed Therapist specializing in DBT (Dialectical Behavior Therapy) and CBT.'),
  [],
);
assert.ok(extractSkillsFromDescription('Data Engineer building Snowflake and dbt models in SQL.').includes('dbt'));
assert.deepEqual(
  extractSkillsFromDescription('Applied Machine Learning (AML) research team building multimodal LLMs.'),
  ['Machine Learning', 'LLM'],
);
assert.ok(
  extractSkillsFromDescription('Financial Crime & KYC Operations investigating AML alerts and sanctions.').includes('AML'),
);
assert.deepEqual(
  extractSkillsFromDescription('Clinical Research Associate following ICH-GCP and Good Clinical Practice guidelines.'),
  [],
);
assert.ok(
  extractSkillsFromDescription('Deploy microservices on Google Cloud Platform with Kubernetes.').includes('GCP'),
);
const finSynonyms = extractSkillsFromDescription('Strong Financial Modelling, Discounted Cash Flow, CapIQ, ASC606, and Bloomberg Terminal skills.');
assert.ok(finSynonyms.includes('Financial Modeling'));
assert.ok(finSynonyms.includes('DCF'));
assert.ok(finSynonyms.includes('Capital IQ'));
assert.ok(finSynonyms.includes('ASC 606'));
assert.ok(finSynonyms.includes('Bloomberg'));

// Employer self-tagging suppressed in intro prose, kept when explicitly in qualifications/title
assert.deepEqual(
  extractSkillsFromDescription('ServiceNow is a cloud company transforming digital workflows.', 16, {
    title: 'Social Media Manager',
    company: 'ServiceNow',
  }),
  [],
);
assert.ok(
  extractSkillsFromDescription('ServiceNow builds workflows.', 16, {
    title: 'ServiceNow Developer',
    company: 'ServiceNow',
  }).includes('ServiceNow'),
);
// Title skills never truncated even when >16 skills appear in body intro
const titlePrioritySkills = extractSkillsFromDescription(
  'Python Java TypeScript JavaScript SQL PostgreSQL MySQL MongoDB Redis Docker Kubernetes Terraform AWS Azure GCP Airflow Kafka Spark Hadoop',
  16,
  { title: 'Senior Software Engineer .NET (C#)', company: 'Acme' },
);
assert.equal(titlePrioritySkills.length, 16);
assert.ok(titlePrioritySkills.includes('.NET'));
assert.ok(titlePrioritySkills.includes('C#'));

console.log('job-text-extractor: all assertions passed');