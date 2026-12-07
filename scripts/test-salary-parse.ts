/**
 * Assertion suite for the salary parser, using strings taken verbatim from the
 * production catalogue. Convention follows the existing scripts/test-*.ts files:
 * run with tsx, fail loudly, no test framework.
 *
 *   npx tsx scripts/test-salary-parse.ts
 */
import assert from 'node:assert/strict';

import { formatAnnualRange, parseSalaryRange } from '../src/lib/salary-parse';

let checks = 0;
function check(label: string, fn: () => void) {
  fn();
  checks += 1;
  void label;
}

// --- shapes seen in the data ------------------------------------------------
check('us range', () => {
  const parsed = parseSalaryRange('$89,900.00 - $141,200.00');
  assert.ok(parsed);
  assert.equal(parsed.min, 89900);
  assert.equal(parsed.max, 141200);
  assert.equal(parsed.currency, 'USD');
  assert.equal(parsed.period, null);
  assert.equal(parsed.periodGuessed, true);
});

check('explicit year', () => {
  const parsed = parseSalaryRange('USD $162,000 per year');
  assert.equal(parsed?.period, 'year');
  assert.equal(parsed?.periodGuessed, false);
  assert.equal(parsed?.annualMax, 162000);
});

check('euro range', () => {
  const parsed = parseSalaryRange('€40,000 - €67,000');
  assert.equal(parsed?.currency, 'EUR');
  assert.equal(parsed?.max, 67000);
});

check('hourly', () => {
  const parsed = parseSalaryRange('$20.00 - $24.00 per hour');
  assert.equal(parsed?.period, 'hour');
  assert.equal(parsed?.annualMin, 20 * 2080);
  assert.equal(parsed?.annualMax, 24 * 2080);
});

check('monthly', () => {
  const parsed = parseSalaryRange('SGD 6,000 - 8,000 monthly');
  assert.equal(parsed?.currency, 'SGD');
  assert.equal(parsed?.max, 8000, '"monthly" must not be read as the million suffix');
  assert.equal(parsed?.period, 'month');
  assert.equal(parsed?.annualMax, 96000);
});

check('chinese wan', () => {
  const parsed = parseSalaryRange('年薪 30-40万');
  assert.equal(parsed?.min, 300000, 'a unit written once applies to the whole range');
  assert.equal(parsed?.max, 400000);
  assert.equal(parsed?.currency, 'CNY');
});

check('k suffix applies to whole range', () => {
  const parsed = parseSalaryRange('$157K - 184K');
  assert.equal(parsed?.min, 157000);
  assert.equal(parsed?.max, 184000);
});

check('european thousands', () => {
  const parsed = parseSalaryRange('€42.800 - €67.700');
  assert.equal(parsed?.min, 42800);
  assert.equal(parsed?.max, 67700);
});

check('decimal comma', () => {
  const parsed = parseSalaryRange('CA $49,34 per hour');
  assert.equal(parsed?.min, 49.34, 'comma with two digits is a decimal separator');
  assert.equal(parsed?.period, 'hour');
});

check('biweek', () => {
  const parsed = parseSalaryRange('min: 14; max: 16; currency: USD; interval: bi-week-salary');
  assert.equal(parsed?.period, 'biweek');
  assert.equal(parsed?.annualMax, 16 * 26);
});

// --- refusals: guessing must be worse than silence --------------------------
for (const raw of ['', '   ', 'Competitive', 'DOE', 'Negotiable', 'Level 4', 'Grade 12', '$10M–$50M']) {
  check(`refuse ${JSON.stringify(raw)}`, () => {
    assert.equal(parseSalaryRange(raw), null);
  });
}

check('zero floor is not a floor', () => {
  assert.equal(parseSalaryRange('0.00 - $157,450.00')?.annualMin, 157450);
});

// --- the inference switch ---------------------------------------------------
check('hourly inference off by default', () => {
  assert.equal(parseSalaryRange('$21.00 - $30.00'), null);
});

check('hourly inference on', () => {
  const parsed = parseSalaryRange('$21.00 - $30.00', { inferHourly: true });
  assert.ok(parsed);
  assert.equal(parsed.period, 'hour');
  assert.equal(parsed.periodInferred, true);
  assert.equal(parsed.periodGuessed, false);
  assert.equal(parsed.annualMax, 30 * 2080);
});

check('hourly inference does not swallow real years', () => {
  assert.equal(parseSalaryRange('$120,000 - $140,000', { inferHourly: true })?.period, null);
});

check('hourly inference respects the 400 ceiling', () => {
  assert.equal(parseSalaryRange('$500 - $900', { inferHourly: true }), null);
});

// --- display ----------------------------------------------------------------
check('display keeps the unit the source used', () => {
  assert.equal(formatAnnualRange(parseSalaryRange('$157K - $184K')!), '$157K–184K');
  assert.equal(formatAnnualRange(parseSalaryRange('$89,900.00 - $141,200.00')!), '$89.9K–141K');
});

console.log(`salary-parse: ${checks} checks passed`);
