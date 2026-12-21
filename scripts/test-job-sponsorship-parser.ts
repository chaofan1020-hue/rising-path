import assert from 'node:assert/strict';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import { detectSponsorship } from '@/lib/utils';

let passed = 0;

function check(
  name: string,
  text: string | null | undefined,
  expectedState: 'yes' | 'no' | 'unknown',
  expectedReason: string,
  expectedQuoteSubstr?: string | null,
) {
  const actual = parseSponsorshipFromText(text);
  assert.equal(actual.state, expectedState, `[${name}] state mismatch: got ${actual.state} (${actual.reason}: ${actual.quote})`);
  assert.equal(actual.reason, expectedReason, `[${name}] reason mismatch: got ${actual.reason}`);
  if (expectedState === 'unknown') {
    assert.equal(actual.quote, null, `[${name}] expected null quote for unknown`);
  } else {
    assert.ok(actual.quote && actual.quote.length > 0, `[${name}] expected non-empty quote`);
    if (expectedQuoteSubstr) {
      assert.ok(
        actual.quote.toLowerCase().includes(expectedQuoteSubstr.toLowerCase()),
        `[${name}] quote "${actual.quote}" missing "${expectedQuoteSubstr}"`,
      );
    }
  }
  passed++;
}

// 1. Empty / generic EEO / relocation / non-visa text -> unknown (fix false positives)
check('empty-string', '', 'unknown', 'not_stated');
check('null-input', null, 'unknown', 'not_stated');
check(
  'eeo-boilerplate',
  'Acme Corp is an Equal Opportunity Employer (EOE). All qualified applicants receive consideration without regard to race or gender.',
  'unknown',
  'not_stated',
);
check(
  'relocation-assistance-only',
  'We offer comprehensive health benefits, 401k match, and relocation assistance to Seattle.',
  'unknown',
  'not_stated',
);
check(
  'employment-authorization-i9-boilerplate',
  'Employment eligibility and employment authorization will be verified via Form I-9 upon hire.',
  'unknown',
  'not_stated',
);
check(
  'international-applicants-no-promise',
  'We build products for global talent and collaborate across international teams.',
  'unknown',
  'not_stated',
);
check(
  'spacex-short-description-no-whitelist-guess',
  'Join SpaceX Software Engineering team in Hawthorne.',
  'unknown',
  'not_stated',
);
check(
  'bare-ear-anatomy-or-word',
  'You will work with ear nose and throat clinicians in a fast-paced digital health startup.',
  'unknown',
  'not_stated',
);

// 2. Fix inverted require-sponsorship / work-authorization phrasing -> unknown or yes
check(
  'application-question-require-sponsorship',
  'Application questions: Are you legally authorized to work? Will you now or in the future require sponsorship for employment visa status?',
  'unknown',
  'not_stated',
);
check(
  'i9-must-be-authorized',
  'Successful candidates must be authorized to work in the United States and complete verification.',
  'unknown',
  'not_stated',
);
check(
  'must-have-work-authorization-without-refusal',
  'You must have work authorization in your target country prior to onboarding.',
  'unknown',
  'not_stated',
);
check(
  'welcome-require-sponsorship',
  'We welcome candidates who will require visa sponsorship for this Software Engineer role.',
  'yes',
  'explicit_yes',
  'welcome candidates who will require visa sponsorship',
);

// 3. Explicit positive cases -> yes + verbatim quote
check(
  'explicit-will-sponsor',
  '<p>About the role:</p><p>We will sponsor H-1B visas for exceptional backend engineers.</p>',
  'yes',
  'explicit_yes',
  'will sponsor H-1B visas',
);
check(
  'explicit-visa-sponsorship-available',
  'Competitive base salary, equity, and visa sponsorship is available for qualified engineers.',
  'yes',
  'explicit_yes',
  'visa sponsorship is available',
);
check(
  'explicit-provide-visa-sponsorship',
  'Databricks will provide visa sponsorship and relocation support for new graduates.',
  'yes',
  'explicit_yes',
  'will provide visa sponsorship',
);
check(
  'explicit-h1b-sponsorship-offered',
  'Benefits: Medical, dental, and H-1B sponsorship offered for eligible full-time hires.',
  'yes',
  'explicit_yes',
  'H-1B sponsorship offered',
);
check(
  'explicit-open-to-visa-sponsorship',
  'Location: London, UK. We are open to Skilled Worker visa sponsorship for strong applicants.',
  'yes',
  'explicit_yes',
  'open to Skilled Worker visa sponsorship',
);
check(
  'explicit-sponsoring-visa-transfers',
  'Currently sponsoring visa transfers and new H1B petitions.',
  'yes',
  'explicit_yes',
  'sponsoring visa transfers',
);
check(
  'explicit-eligible-for-h1b',
  'Full-time employees in this track are eligible for visa sponsorship.',
  'yes',
  'explicit_yes',
  'eligible for visa sponsorship',
);
check(
  'explicit-gladly-sponsor',
  'Our immigration team will gladly sponsor work authorization transfers.',
  'yes',
  'explicit_yes',
  'gladly sponsor',
);

// 4. Negation guard on positive patterns -> must not flip to yes
check(
  'negated-not-open-to-sponsorship',
  'Please note we are not open to visa sponsorship at this time.',
  'unknown',
  'not_stated',
);
check(
  'negated-will-not-offer-sponsorship',
  'The company will not offer visa sponsorship for this internship.',
  'no',
  'explicit_no',
  'will not offer visa sponsorship',
);

// 5. Explicit negative cases -> no + explicit_no + quote
check(
  'explicit-does-not-sponsor',
  'This position does not sponsor work visas now or in the future.',
  'no',
  'explicit_no',
  'does not sponsor',
);
check(
  'explicit-cannot-sponsor',
  'Unfortunately we cannot sponsor employment visas for this entry-level position.',
  'no',
  'explicit_no',
  'cannot sponsor',
);
check(
  'explicit-unable-to-sponsor',
  'Acme is unable to sponsor applicants who require an H-1B or OPT visa.',
  'no',
  'explicit_no',
  'unable to sponsor',
);
check(
  'explicit-unable-to-provide-sponsorship',
  'We are unable to provide visa sponsorship for candidates outside the US.',
  'no',
  'explicit_no',
  'unable to provide visa sponsorship',
);
check(
  'explicit-no-visa-sponsorship-available',
  'Note: No visa sponsorship available for this role.',
  'no',
  'explicit_no',
  'No visa sponsorship available',
);
check(
  'explicit-not-eligible-for-sponsorship',
  'Contract and part-time roles are not eligible for visa sponsorship.',
  'no',
  'explicit_no',
  'not eligible for visa sponsorship',
);
check(
  'explicit-without-sponsorship-future',
  'Candidates must be eligible to work in the US without sponsorship now or in the future.',
  'no',
  'explicit_no',
  'without sponsorship now or in the future',
);
check(
  'explicit-not-offering-sponsorship',
  'This team is not currently offering employment sponsorship.',
  'no',
  'explicit_no',
  'not currently offering employment sponsorship',
);
check(
  'explicit-sponsorship-not-available',
  'Work visa sponsorship is not available for this graduate program.',
  'no',
  'explicit_no',
  'Work visa sponsorship is not available',
);

// 6. Legal / export control / security clearance / citizenship blocks -> no
check(
  'itar-controlled',
  'Due to ITAR regulations, applicants must meet export compliance criteria.',
  'no',
  'export_control_itar',
  'ITAR',
);
check(
  'ear-controlled',
  'This engineering team handles EAR controlled technical data.',
  'no',
  'export_control_itar',
  'EAR controlled',
);
check(
  'us-person-under-export-control',
  'Applicant must be a U.S. Person as defined under 22 CFR 120.15 / U.S. export control laws.',
  'no',
  'export_control_itar',
  'U.S. Person as defined',
);
check(
  'rtx-763120-requires-us-person-8usc',
  'This job requires a U.S. Person. A U.S. Person is a lawful permanent resident as defined in 8 U.S.C. 1101(a)(20) or protected individual as defined by 8 U.S.C. 1324b(a)(3).',
  'no',
  'export_control_itar',
  'requires a U.S. Person',
);
check(
  '8-usc-1101-citation-standalone',
  'Eligibility is limited under 8 U.S.C. 1101(a)(20) statutory rules.',
  'no',
  'export_control_itar',
  '8 U.S.C. 1101(a)(20)',
);
check(
  'active-secret-clearance',
  'Requirements: 5+ years of systems engineering and an active Secret clearance.',
  'no',
  'security_clearance',
  'active Secret clearance',
);
check(
  'ts-sci-clearance-required',
  'Candidates must hold or be eligible for a TS/SCI clearance.',
  'no',
  'security_clearance',
  'TS/SCI clearance',
);
check(
  'us-citizenship-required',
  'Federal project: U.S. citizenship is required for all hires on this contract.',
  'no',
  'citizenship_required',
  'U.S. citizenship is required',
);
check(
  'us-citizens-only',
  'US Citizens only due to federal agency requirements.',
  'no',
  'citizenship_required',
  'US Citizens only',
);

// 7. Precedence: hard blocks & explicit refusal always beat positive phrases in same JD
check(
  'precedence-positive-overridden-by-itar',
  'Acme generally states we will sponsor visas for corporate roles. However, this role requires compliance with ITAR.',
  'no',
  'export_control_itar',
  'ITAR',
);
check(
  'precedence-positive-overridden-by-explicit-no',
  'While visa sponsorship is available on select engineering teams, this role does not sponsor H-1B visas.',
  'no',
  'explicit_no',
  'does not sponsor',
);

// 8. HTML entities + detectSponsorship wrapper parity
check(
  'html-entities-and-smart-quotes',
  '<div><p>We&nbsp;can&rsquo;t&nbsp;offer sponsorship&nbsp;at this time.</p></div>',
  'no',
  'explicit_no',
  "can't offer sponsorship",
);

assert.equal(detectSponsorship('Equal Opportunity Employer with relocation assistance', 'SpaceX'), 'unknown');
assert.equal(detectSponsorship('We will sponsor H-1B visas for this role.', 'Acme'), 'yes');
assert.equal(detectSponsorship('Must be eligible to obtain an active Secret clearance.'), 'no');
passed += 3;

// 9. Q3.5-2 UK/EU/CA/AU sponsorship patterns
check(
  'uk-right-to-work-without-sponsorship',
  'Candidates must already have the legal right to work in the UK without requiring sponsorship.',
  'no',
  'explicit_no',
  'right to work in the UK without requiring sponsorship',
);
check(
  'eu-blue-card-sponsorship-available',
  'For international engineers, EU Blue Card sponsorship is available for Berlin hires.',
  'yes',
  'explicit_yes',
  'EU Blue Card sponsorship is available',
);
check(
  'nl-highly-skilled-migrant-sponsorship',
  'We provide Highly Skilled Migrant sponsorship and relocation support to Amsterdam.',
  'yes',
  'explicit_yes',
  'Highly Skilled Migrant sponsorship',
);

console.log(`test-job-sponsorship-parser: ${passed} checks passed`);
