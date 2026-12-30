/**
 * Assertion suite for the salary parser, using strings taken verbatim from the
 * production catalogue. Convention follows the existing scripts/test-*.ts files:
 * run with tsx, fail loudly, no test framework.
 *
 *   npx tsx scripts/test-salary-parse.ts
 */
import assert from 'node:assert/strict';

import {
  formatAnnualRange,
  parseSalaryRange,
  parseSalaryRangeDetailed,
} from '../src/lib/salary-parse';
import { deriveJobFields } from '../src/lib/job-derived-fields';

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

check('zero floor is not a floor (S12-4: min stays null, max preserved)', () => {
  const parsed = parseSalaryRange('0.00 - $157,450.00');
  assert.ok(parsed);
  assert.equal(parsed.min, null);
  assert.equal(parsed.annualMin, null);
  assert.equal(parsed.max, 157450);
  assert.equal(parsed.annualMax, 157450);
});

check('S12-4: European dot-thousands + comma-decimal (€ 3.802,93)', () => {
  const parsed = parseSalaryRange('€ 3.802,93 / month');
  assert.ok(parsed);
  assert.equal(parsed.currency, 'EUR');
  assert.equal(parsed.min, 3802.93);
  assert.equal(parsed.annualMin, Math.round(3802.93 * 12));
});

check('S12-4: Polish monthly PLN without period does not masquerade as annual', () => {
  const parsed = parseSalaryRange('19,075 - 35,425 PLN');
  assert.equal(parsed, null);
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

// --- R2: pay bands per region/level, first band only -------------------------
// The bug: min-of-min / max-of-max folded 3 bands into $20.00–57.43, a range
// nobody posted. `inferHourly` is on because these bands carry no unit (see R1).
check('R2 multi-band takes the first band', () => {
  const parsed = parseSalaryRange('$23.13 to $57.43; $24.42 to $51.15; $20.00 to $40.00', {
    inferHourly: true,
  });
  assert.ok(parsed);
  assert.equal(parsed.min, 23.13, 'floor comes from band 1, not the widest band');
  assert.equal(parsed.max, 57.43, 'ceiling comes from band 1, not the widest band');
  assert.notEqual(parsed.min, 20, 'min-of-min is the 23–64 bug');
  assert.equal(parsed.multiBand, true);
  assert.equal(parsed.bandCount, 3);
  assert.equal(parsed.fallbackBand, undefined);
  assert.equal(parsed.period, 'hour');
  assert.equal(parsed.annualMax, Math.round(57.43 * 2080));
});

check('R2 multi-band annual range, no switch needed', () => {
  const parsed = parseSalaryRange('$234,000 - $321,000; $244,000 - $336,000');
  assert.ok(parsed);
  assert.equal(parsed.min, 234000);
  assert.equal(parsed.max, 321000, 'must not widen to the second band');
  assert.equal(parsed.multiBand, true);
  assert.equal(parsed.bandCount, 2);
  assert.equal(parsed.period, null);
  // The same string with a full-width separator must behave identically.
  assert.equal(parseSalaryRange('$234,000 - $321,000；$244,000 - $336,000')?.max, 321000);
});

check('R2 falls through to a later band, loudly', () => {
  const parsed = parseSalaryRange('$0 - $0; $23.13 - $57.43; $20.00 - $40.00', {
    inferHourly: true,
  });
  assert.ok(parsed);
  assert.equal(parsed.min, 23.13);
  assert.equal(parsed.max, 57.43);
  assert.equal(parsed.bandCount, 3);
  assert.equal(parsed.fallbackBand, true, 'using band 2 must not look like band 1');
});

check('R2 does not mistake min:/max: keys for bands', () => {
  const parsed = parseSalaryRange('min: 14; max: 16; currency: USD; interval: bi-week-salary');
  assert.equal(parsed?.min, 14);
  assert.equal(parsed?.max, 16);
  assert.equal(parsed?.multiBand, undefined);
});

// --- R5: a unit glued to the number -----------------------------------------
check('R5 per-hour glued to the amount', () => {
  const parsed = parseSalaryRange('$19.15per hour');
  assert.ok(parsed);
  assert.equal(parsed.min, 19.15, 'the amount itself was swallowed, not just the unit');
  assert.equal(parsed.period, 'hour');
  assert.equal(parsed.annualMin, Math.round(19.15 * 2080));
});

check('R5 fully glued amount and unit', () => {
  const parsed = parseSalaryRange('$19.15perhour');
  assert.equal(parsed?.min, 19.15);
  assert.equal(parsed?.period, 'hour');
});

// --- R1: a written currency code plus a decimal is hourly --------------------
check('R1 explicit currency with decimals is hourly', () => {
  const parsed = parseSalaryRange('USD 27 - USD 48.8');
  assert.ok(parsed);
  assert.equal(parsed.min, 27);
  assert.equal(parsed.max, 48.8);
  assert.equal(parsed.period, 'hour');
  assert.equal(parsed.periodInferred, true);
  assert.equal(parsed.periodGuessed, false);
  assert.equal(parsed.annualMax, Math.round(48.8 * 2080));
});

check('R1 a bare $ is not a written currency code', () => {
  assert.equal(parseSalaryRange('$27 - $48.8'), null, 'no code, no hourly guess');
});

// --- R3: truncated strings ---------------------------------------------------
check('R3 leading-zero fragment is truncated', () => {
  assert.equal(parseSalaryRange('000 - $31'), null);
  assert.equal(parseSalaryRangeDetailed('000 - $31').refusal, 'truncated');
});

check('R3 inverted range is truncated', () => {
  assert.equal(parseSalaryRange('800 - $117'), null, '117–800 would be a fabricated range');
  assert.equal(parseSalaryRangeDetailed('800 - $117').refusal, 'truncated');
});

// --- R4: budget/revenue strings ---------------------------------------------
check('R4 million-scale revenue is not pay', () => {
  assert.equal(parseSalaryRange('$90-120M'), null);
  assert.equal(parseSalaryRangeDetailed('$90-120M').refusal, 'budget');
  assert.equal(parseSalaryRangeDetailed('$10M–$50M').refusal, 'budget');
});

check('R4 a scale letter after thousands is a stray unit', () => {
  // "$70,000-$80,000 M" is pay with a stray unit letter, not 80,000 million.
  const parsed = parseSalaryRange('$70,000-$80,000 M');
  assert.equal(parsed?.min, 70000);
  assert.equal(parsed?.max, 80000);
  // A small base really is a scale: 1.5M stays 1,500,000.
  assert.equal(parseSalaryRange('$1.5M - $2M')?.min, 1500000);
  assert.equal(parseSalaryRange('$1.5M - $2M')?.max, 2000000);
});

// --- the untouched paths must stay untouched --------------------------------
check('normal annual range is unaffected', () => {
  const parsed = parseSalaryRange('$166,000 - $195,000 per year');
  assert.equal(parsed?.period, 'year');
  assert.equal(parsed?.annualMin, 166000);
  assert.equal(parsed?.annualMax, 195000);
  assert.equal(parsed?.multiBand, undefined);
});

check('normal monthly range is unaffected', () => {
  const parsed = parseSalaryRange('£3,500 - £4,200 per month');
  assert.equal(parsed?.currency, 'GBP');
  assert.equal(parsed?.period, 'month');
  assert.equal(parsed?.annualMax, 50400);
});

check('normal hourly range is unaffected', () => {
  const parsed = parseSalaryRange('EUR 25.50 - 30.00 per hour');
  assert.equal(parsed?.currency, 'EUR');
  assert.equal(parsed?.period, 'hour');
  assert.equal(parsed?.annualMax, Math.round(30 * 2080));
});

check('currency detection order is unaffected', () => {
  assert.equal(parseSalaryRange('HK$45,000 - HK$60,000')?.currency, 'HKD');
  assert.equal(parseSalaryRange('S$5,000 - S$7,000 monthly')?.currency, 'SGD');
});

// --- display ----------------------------------------------------------------
check('display keeps the unit the source used', () => {
  assert.equal(formatAnnualRange(parseSalaryRange('$157K - $184K')!), '$157K–184K');
  assert.equal(formatAnnualRange(parseSalaryRange('$89,900.00 - $141,200.00')!), '$89.9K–141K');
});

// --- the write path must not gain columns -----------------------------------
// 0175 has no salary_multi_band column, so a new key in the derived payload would
// fail the whole row. The markers are in-memory only.
check('multi-band markers never become derived columns', () => {
  const fields = deriveJobFields({
    title: 'Senior Software Engineer',
    salary_range: '$23.13 to $57.43; $24.42 to $51.15',
  });
  const salaryKeys = Object.keys(fields)
    .filter((key) => key.startsWith('salary_'))
    .sort();
  assert.deepEqual(salaryKeys, [
    'salary_annual_max',
    'salary_annual_min',
    'salary_currency',
    'salary_max',
    'salary_min',
    'salary_period',
    'salary_period_guessed',
    'salary_period_inferred',
  ]);
  assert.equal((fields as Record<string, unknown>).salary_multi_band, undefined);
  assert.equal((fields as Record<string, unknown>).multiBand, undefined);
  assert.equal(fields.salary_min, 23.13);
  assert.equal(fields.salary_max, 57.43);
});

console.log(`salary-parse: ${checks} checks passed`);
