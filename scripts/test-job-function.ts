/**
 * Assertion suite for the title-based function classifier.
 *
 * Every case below is either a title lifted from the production catalogue or a
 * regression for a misclassification that actually happened during development.
 *
 *   npx tsx scripts/test-job-function.ts
 */
import assert from 'node:assert/strict';

import { classifyJobFunction, JOB_FUNCTION_ORDER } from '../src/lib/job-function';

let checks = 0;
function check(label: string, fn: () => void) {
  fn();
  checks += 1;
  void label;
}

const cases: Array<[string, string, string]> = [
  // title, expected function, expected confidence
  ['Forklift Operator - 2nd Shift, M-F', 'trades', 'high'],
  ['Senior Accountant', 'finance', 'high'],
  ['Aesthetic Nurse Practitioner', 'healthcare', 'high'],
  ['Staff Software Engineer', 'engineering', 'high'],
  ['Data Entry Clerk', 'admin', 'medium'],
  ['Senior Marketing Manager, Demand Generation', 'marketing', 'high'],
  ['Commercial Account Executive', 'sales', 'high'],
  ['Supply Chain Operations Coordinator 3', 'operations', 'high'],
  ['Lead Product Manager (Sydney Office)', 'product_design', 'high'],
  ['High School Teacher', 'education', 'high'],
  ['Paralegal', 'legal', 'high'],
  ['Talent Acquisition Specialist, Early Talent', 'hr', 'high'],
];

for (const [title, expectedFunction, expectedConfidence] of cases) {
  check(title, () => {
    const result = classifyJobFunction(title);
    assert.equal(result.jobFunction, expectedFunction, `${title} -> function`);
    assert.equal(result.confidence, expectedConfidence, `${title} -> confidence`);
  });
}

// --- order-sensitive cases --------------------------------------------------
check('Data Engineer is engineering, not data', () => {
  assert.equal(classifyJobFunction('Data Engineer').jobFunction, 'engineering');
});

check('Machine Learning Engineer is engineering by rule order', () => {
  assert.equal(classifyJobFunction('Machine Learning Engineer').jobFunction, 'engineering');
});

check('Data Scientist is data', () => {
  assert.equal(classifyJobFunction('Sr. Data Scientist').jobFunction, 'data');
});

check('account executive wins over account-ing', () => {
  assert.equal(classifyJobFunction('Account Executive - Identity').jobFunction, 'sales');
});

// --- regressions found during the trial -------------------------------------
check('HR manager with payroll wording stays HR', () => {
  const result = classifyJobFunction('Human Resource Manager- Benefits & Payroll');
  assert.equal(result.jobFunction, 'hr', 'payroll keyword must not pull this into finance');
});

check('company name containing ".ai" is not an AI role', () => {
  const result = classifyJobFunction('Enterprise Account Executive - Identity (C1.ai) - Financial Services');
  assert.equal(result.jobFunction, 'sales');
});

check('"Principal" as a seniority prefix is not education', () => {
  const result = classifyJobFunction('Principal Consultant - Safety Management');
  assert.equal(result.jobFunction, 'unknown', 'principal is a level, not a school');
});

check('associate director is not admin', () => {
  const result = classifyJobFunction('Enterprise Workforce Capacity Management Governance and Strategy Associate Director');
  assert.equal(result.jobFunction, 'unknown', 'bare "associate" must not match admin');
});

check('media planner is marketing, not operations', () => {
  assert.equal(classifyJobFunction('BYD Canada - Media Planner & Buyer').jobFunction, 'marketing');
});

check('generic engineer still lands in engineering', () => {
  assert.equal(classifyJobFunction('Engineer I, Field Service').jobFunction, 'engineering');
});

// --- unknown is a real answer ----------------------------------------------
for (const title of ['', '   ', 'Personal Trainer', 'P&C Manager', 'Technical Writer']) {
  check(`unknown: ${JSON.stringify(title)}`, () => {
    const result = classifyJobFunction(title);
    assert.equal(result.jobFunction, 'unknown');
    assert.equal(result.confidence, 'none');
  });
}

check('every result uses a declared function', () => {
  for (const [title] of cases) {
    assert.ok(JOB_FUNCTION_ORDER.includes(classifyJobFunction(title).jobFunction));
  }
});

check('reason is recorded for classified rows and null for unknown', () => {
  assert.ok(classifyJobFunction('Senior Accountant').reason);
  assert.equal(classifyJobFunction('zzz').reason, null);
});

console.log(`job-function: ${checks} checks passed`);
