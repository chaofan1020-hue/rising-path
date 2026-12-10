/**
 * Ingest-time derivation (src/lib/job-derived-fields.ts).
 *
 * What this protects: the backfill classified 517k rows, but new rows arrive every
 * minute. If toJobPayload stops deriving, the rail counts drift back toward null and
 * the salary filter silently loses coverage — with no error anywhere.
 */

import { deriveFieldsEnabled, deriveJobFields } from '@/lib/job-derived-fields';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(detail ? `${name} — ${detail}` : name);
}

function eq(name: string, actual: unknown, expected: unknown): void {
  check(name, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`);
}

// Migrations 0175/0176 are live in production, so derivation defaults to ON;
// explicit false values act as the fast rollback switch.
eq('flag on by default', deriveFieldsEnabled({}), true);
eq('flag off for 0', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: '0' }), false);
eq('flag off for false', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'false' }), false);
eq('flag off for off', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'off' }), false);
eq('flag off for no', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'NO' }), false);
eq('flag on for garbage fallback', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'maybe' }), true);
eq('flag on for 1', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: '1' }), true);
eq('flag on for true', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'true' }), true);
eq('flag on for on', deriveFieldsEnabled({ JOBS_DERIVE_FIELDS: 'ON' }), true);

// Function classification rides along on every write.
const engineer = deriveJobFields({ title: 'Senior Software Engineer' });
eq('engineer -> engineering', engineer.job_function, 'engineering');
check('engineer confidence set', typeof engineer.job_function_confidence === 'string' && engineer.job_function_confidence.length > 0);
check('engineer reason set', typeof engineer.job_function_reason === 'string' && engineer.job_function_reason.length > 0);

const nurse = deriveJobFields({ title: 'Aesthetic Nurse Practitioner' });
eq('nurse -> healthcare', nurse.job_function, 'healthcare');

// An untitled row still has to write something; unknown is the honest answer.
const untitled = deriveJobFields({ title: null });
eq('null title -> unknown', untitled.job_function, 'unknown');

// Salary: a stated annual range keeps its own currency and period.
const annual = deriveJobFields({ title: 'Engineer', salary_range: '$120,000 - $150,000 a year' });
eq('annual min', annual.salary_annual_min, 120000);
eq('annual max', annual.salary_annual_max, 150000);
eq('annual currency', annual.salary_currency, 'USD');
eq('annual period', annual.salary_period, 'year');
eq('annual not guessed', annual.salary_period_guessed, false);
eq('annual not inferred', annual.salary_period_inferred, false);

// Hourly strings get annualised so the column is comparable across rows.
const hourly = deriveJobFields({ title: 'Barista', salary_range: '$20 - $30 an hour' });
eq('hourly period', hourly.salary_period, 'hour');
eq('hourly annual min', hourly.salary_annual_min, 41600);
eq('hourly annual max', hourly.salary_annual_max, 62400);

// A bare number in an hourly-looking range is inferred only when the switch allows it.
const bare = deriveJobFields({ title: 'Barista', salary_range: '$20 - $30' });
eq('bare range inferred hourly', bare.salary_period, 'hour');
check('bare range marked inferred', bare.salary_period_inferred === true);
const bareOff = deriveJobFields({ title: 'Barista', salary_range: '$20 - $30' }, { inferHourly: false });
check('bare range not inferred when switched off', bareOff.salary_period_inferred !== true);

// No salary string: omit the keys. Writing nulls would erase a value a poster
// already verified on a previous sync.
const noSalary = deriveJobFields({ title: 'Engineer', salary_range: null });
check('no salary -> no salary_min key', !('salary_min' in noSalary));
check('no salary -> no salary_period key', !('salary_period' in noSalary));
check('no salary still classifies function', noSalary.job_function === 'engineering');

const unparsable = deriveJobFields({ title: 'Engineer', salary_range: 'Competitive' });
check('unparsable salary -> no keys', !('salary_annual_min' in unparsable));

// Every emitted salary value must be a finite number or a known string: a NaN here
// would surface as a broken card, not as an error.
for (const [label, fields] of [['annual', annual], ['hourly', hourly]] as const) {
  for (const key of ['salary_min', 'salary_max', 'salary_annual_min', 'salary_annual_max'] as const) {
    const value = fields[key];
    check(`${label} ${key} is finite`, typeof value === 'number' && Number.isFinite(value), String(value));
  }
}

if (failures.length > 0) {
  console.error(`job-derived-fields: ${failures.length} FAILED, ${passed} passed`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`job-derived-fields: ${passed} checks passed`);
