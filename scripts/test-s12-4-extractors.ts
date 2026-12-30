/**
 * Stage S12-4 comprehensive regression tests for all 6 raw-JD field extractor groups:
 *   1. Experience (French `ans?` boundary, <=20 cap, min<=max, intern upper-bound guard,
 *      company-history/strategic-horizon guard, `<N> or more years`, CJK parens, FR/ES/PL, degree ladder)
 *   2. Employment Kind (untrusted upstream Contract blocked, STAGE -, New College Graduate,
 *      blue-collar/retail Entry Level demoted, Contract Manager/Specialist not Contract)
 *   3. Education (`splitRunon` preserves "Bachelor's or Master's", HPE "without a degree, 3 additional years",
 *      BS/BA, Bac+5 prose cues)
 *   4. Location & Market Scope (4-segment single-address no fake `+1`, Tel Aviv / Chennai / MY / MX / PH blocked)
 *   5. Salary (`0.00 - $X` min=null + JD rescue, European `€ 3.802,93`, Polish monthly PLN floor)
 *   6. Sponsorship (negationGuard on clearance/ITAR/citizenship, non-US generic EAR footer guard,
 *      `Visa Sponsorship: YES`, `will consider sponsoring`, untrusted `visa_sponsorship: false` ignored)
 *
 * Run:
 *   pnpm exec tsx scripts/test-s12-4-extractors.ts
 */
import assert from 'node:assert/strict';

import { parseExperience } from '../src/lib/job-connectors/utils';
import {
  inferEarlyCareerKindFromTitle,
  inferEmploymentKindFromText,
  normalizeEmploymentKind,
  shouldDemoteFalseNewGrad,
} from '../src/lib/job-employment-kind';
import { structureJobNative } from '../src/lib/job-native-structurer';
import { extractJobEducation } from '../src/lib/job-education-extractor';
import { parseJobLocations } from '../src/lib/job-location';
import { detectMarketDecision } from '../src/lib/job-region-scope';
import { parseSalaryRange } from '../src/lib/salary-parse';
import { parseSponsorshipFromText } from '../src/lib/job-sponsorship-parser';
import { normalizeFeedItem } from '../src/lib/jobs-feed';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// --- 1. Experience ---
check('S12-4 exp: French ans? boundary blocks NIST 800-171 and / $75,500+ annually / 0 to 1 and', () => {
  assert.equal(parseExperience(['Supporting NIST SP 800-171 and CMMC compliance across federal teams.']).min, null);
  assert.equal(parseExperience(['Drivers can earn $65,000+ to $75,500+ annually with full benefits.']).min, null);
  const bilt = parseExperience([
    'We love builders who go from 0 to 1 and 1 to 100. Requirements: 7+ years of product management experience.',
  ]);
  assert.equal(bilt.min, 7);
});

check('S12-4 exp: intern upper caps ("fewer than 2 years", "within past 2-3 years") never become min>=2', () => {
  assert.equal(
    parseExperience(['2027 Ventures Intern', 'Candidates must have fewer than two years of relevant, full-time work experience.']).min,
    null,
  );
  assert.equal(
    parseExperience(['Summer Intern', 'Must be a recent graduate (within the past two to three years).']).min,
    0, // falls back to "recent graduate" -> 0-1, NOT min=2!
  );
});

check('S12-4 exp: strategic horizon & company history blocked', () => {
  assert.equal(parseExperience(['Define our 3-5 year strategic product vision and roadmap.']).min, null);
  assert.equal(parseExperience(['With more than 60 years of experience, Weight Watchers empowers millions.']).min, null);
  assert.equal(parseExperience(['Mit rund 30 Jahren Erfahrung zählt unser Unternehmen zu den Marktführern.']).min, null);
});

check('S12-4 exp: <N> or more years, ~ range, CJK parens, FR/ES/PL, and degree ladder lowest floor', () => {
  assert.equal(parseExperience(['8 or more years of relevant work experience with a bachelor degree.']).min, 8);
  assert.equal(parseExperience(['Four or more years of enterprise networking experience.']).min, 4);
  assert.equal(parseExperience(['Typically 15 years or more of financial services leadership.']).min, 15);
  assert.equal(parseExperience(['3~6+ years of semiconductor equipment engineering experience.']).min, 3);
  assert.equal(parseExperience(['必須要件：実務経験（5年以上）のある方']).min, 5);
  assert.equal(parseExperience(['Expérience de 3 à 5 ans en développement logiciel.']).min, 3);
  assert.equal(parseExperience(['Al menos 4 años de experiencia en ingeniería de datos.']).min, 4);
  assert.equal(parseExperience(['Minimum 3 lata doświadczenia w pracy z Python i SQL.']).min, 3);
  const ng = parseExperience(['5 Years with Bachelors; 3 Years with Masters; 1 Year with PhD.']);
  assert.equal(ng.min, 1);
});

// --- 2. Employment Kind ---
check('S12-4 kind: untrusted upstream Contract blocked; Contract Manager/Specialist not Contract', () => {
  assert.equal(normalizeEmploymentKind('consultant'), null);
  assert.equal(normalizeEmploymentKind('agency'), null);
  assert.equal(normalizeEmploymentKind('FTC'), '合同');
  assert.equal(normalizeEmploymentKind('CDI'), '社招');
  assert.equal(normalizeEmploymentKind('New College Graduate'), '校招');
  assert.equal(inferEmploymentKindFromText('Senior Contract Specialist', 'This is a full-time permanent position.'), '社招');
  assert.equal(inferEarlyCareerKindFromTitle('STAGE - Assistant(e) Marketing'), '实习');
  assert.equal(inferEarlyCareerKindFromTitle('Software Engineer (2026 New College Graduate)'), '校招');
  assert.equal(shouldDemoteFalseNewGrad({ title: 'Automotive Detailer / Lot Attendant - Entry Level', experienceMinYears: 0 }), true);
  assert.equal(shouldDemoteFalseNewGrad({ title: 'Sales Advisor', experienceMinYears: 0 }), true);
  assert.equal(shouldDemoteFalseNewGrad({ title: 'Entry Level Wastewater Technician', experienceMinYears: 0 }), true);
  assert.equal(shouldDemoteFalseNewGrad({ title: 'Software Engineer (2026 New College Graduate)', experienceMinYears: 0 }), false);

  const feedFullTime = normalizeFeedItem({
    id: 'everlaw-1',
    external_job_id: 'everlaw-1',
    source_key: 'greenhouse:everlaw',
    title: 'Director, Sales Development',
    company_name: 'Everlaw',
    source_url: 'https://boards.greenhouse.io/everlaw/jobs/1',
    location: 'Oakland, CA, United States',
    employment_type: 'Contract', // untrusted upstream field (no structured_field_sources)
    description: 'This is a full-time, exempt position leading our sales development team. EEO Federal Contractor notice.',
    status: 'open',
  });
  assert.equal(feedFullTime?.job_type, '社招');
});

// --- 3. Education ---
check('S12-4 edu: splitRunon never deletes "Bachelor\'s or" in long bullets; HPE without-a-degree preserved', () => {
  const visa = structureJobNative({
    title: 'Senior Consultant',
    description: [
      'Qualifications:',
      "- Strong analytical and communication skills across executive stakeholders along with 8 or more years of relevant work experience with a Bachelor's degree, OR 5 or more years of experience with an Advanced Degree (e.g. Masters, MBA, JD, MD), OR 2 or more years of work experience with a PhD.",
    ].join('\n'),
  });
  assert.equal(visa?.facets.education_level, 'bachelor');

  const reflect = structureJobNative({
    title: 'Engineering Intern',
    description: [
      'Requirements:',
      "- Passion for aerospace innovation, rapid prototyping, hands-on hardware testing, and collaborative engineering while currently enrolled in a Bachelor's or Master's degree program in Mechanical or Electrical Engineering.",
    ].join('\n'),
  });
  assert.equal(reflect?.facets.education_level, 'bachelor');

  const hpe = extractJobEducation({
    requirementsItems: ["Bachelor of Arts/Science required; without a degree, three additional years of relevant experience."],
  });
  assert.equal(hpe.education_level, 'bachelor');

  const fr = extractJobEducation({
    fullCleanText: 'Profil recherché:\nFormation Bac+5 en informatique ou école d’ingénieur.',
  });
  assert.equal(fr.education_level, 'master');
});

// --- 4. Location & Market Scope ---
check('S12-4 location: 4-segment single addresses do NOT split into fake +1', () => {
  assert.deepEqual(parseJobLocations('JP, 13, Tokyo, Japan'), ['JP, 13, Tokyo, Japan']);
  assert.deepEqual(parseJobLocations('US, FL, Temple Terrace, United States'), ['US, FL, Temple Terrace, United States']);
  assert.deepEqual(parseJobLocations('Toronto, ON, CA, Canada'), ['Toronto, ON, CA, Canada']);
  // Real paired city/state multi-location strings still split cleanly
  assert.deepEqual(parseJobLocations('Seattle, WA, Bellevue, WA'), ['Seattle, WA', 'Bellevue, WA']);
});

check('S12-4 market scope: Tel Aviv IL/US, Chennai DLF IT Park/Italy, KL Eco City, Sonora, Lapu Lapu rejected', () => {
  assert.equal(detectMarketDecision({ location: 'Tel Aviv, 05, IL, United States' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Chennai, DLF IT Park, Italy' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'KL Eco City' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Sonora' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Lapu Lapu City' }), 'reject');
});

// --- 5. Salary ---
check('S12-4 salary: placeholder 0.00 floor stays null & feed rescues real JD range', () => {
  const zeroFloor = parseSalaryRange('0.00 - $237,350.00');
  assert.equal(zeroFloor?.min, null);
  assert.equal(zeroFloor?.annualMin, null);
  assert.equal(zeroFloor?.max, 237350);

  const eu = parseSalaryRange('€ 3.802,93 / month');
  assert.equal(eu?.min, 3802.93);
  assert.equal(eu?.annualMin, 45635);

  assert.equal(parseSalaryRange('19,075 - 35,425 PLN'), null);

  const leidos = normalizeFeedItem({
    id: 'leidos-221693',
    external_job_id: 'leidos-221693',
    source_key: 'workday:leidos',
    title: 'Senior Systems Engineer',
    company_name: 'Leidos',
    source_url: 'https://careers.leidos.com/jobs/221693',
    location: 'Reston, VA, United States',
    salary_range: '0.00 - $237,350.00',
    description: 'The pay range for this position is $131,300 - $237,350 per year.',
    source_evidence: { source_type: 'official_ats', structured_field_sources: { salary: 'official_payload', description: 'official_description' } },
    status: 'open',
  });
  assert.equal(leidos?.salary_range, '$131,300 - $237,350 per year');
});

// --- 6. Sponsorship ---
check('S12-4 sponsorship: negated clearance, non-US EAR footer, YES/will consider, untrusted false ignored', () => {
  assert.equal(
    parseSponsorshipFromText('This position does not require a Security Clearance.').state,
    'unknown',
  );
  assert.equal(
    parseSponsorshipFromText(
      'This position is subject to Export Administration Regulations (EAR) compliance guidelines.',
      { countryCode: 'TW' },
    ).state,
    'unknown',
  );
  assert.equal(
    parseSponsorshipFromText(
      'This position is subject to Export Administration Regulations (EAR) compliance guidelines.',
      { countryCode: 'US' },
    ).state,
    'no',
  );
  assert.equal(
    parseSponsorshipFromText('Available for Work Visa Sponsorship: YES').state,
    'yes',
  );
  assert.equal(
    parseSponsorshipFromText('Capital One will consider sponsoring a new qualified applicant for employment authorization for this position.').state,
    'yes',
  );

  const untrustedFalse = normalizeFeedItem({
    id: 'marvell-1',
    external_job_id: 'marvell-1',
    source_key: 'workday:marvell',
    title: 'Senior Silicon Engineer',
    company_name: 'Marvell',
    source_url: 'https://marvell.wd1.myworkdayjobs.com/jobs/1',
    location: 'Santa Clara, CA, United States',
    visa_sponsorship: false, // untrusted upstream default with no structured_field_sources
    description: 'Design next-generation networking ASICs.',
    status: 'open',
  });
  assert.equal(untrustedFalse?.sponsorship, 'unknown');
});

console.log(`PASS: test-s12-4-extractors (${passed} checks)`);
