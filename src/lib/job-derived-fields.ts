/**
 * Derived columns computed at write time, so newly ingested jobs do not arrive
 * without a function and a salary.
 *
 * The backfill (scripts/backfill-{job-function,salary}.ts) fixed history; without
 * this hook every new row would be `job_function = null` again and the rail's
 * counts would quietly drift away from the catalogue.
 *
 * Rollback: set `JOBS_DERIVE_FIELDS=false` to disable derived writes and return
 * the payload to pre-0175 behavior without a code revert.
 *
 * Currency inference (Q3 in the salary dry-run) needs `country_code`, which the
 * feed record does not carry at this point, so it stays a backfill-only decision
 * until the ingest record gains that field.
 */

import { classifyJobFunction } from './job-function';
import { classifyJobSpecialty } from './job-specialty';
import { parseSalaryRange } from './salary-parse';
import { inferCountryCodeFromLocation, normalizeCountryCode } from './salary-currency';

export const DERIVE_FIELDS_FLAG = 'JOBS_DERIVE_FIELDS';
export const DERIVE_SPECIALTY_FLAG = 'JOBS_DERIVE_SPECIALTY';

export function deriveFieldsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env[DERIVE_FIELDS_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function deriveSpecialtyFieldsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env[DERIVE_SPECIALTY_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export interface DerivableJob {
  title?: string | null;
  department?: string | null;
  company?: string | null;
  salary_range?: string | null;
  country_code?: string | null;
  region?: string | null;
}

export type DerivedJobFields = {
  job_function?: string;
  job_function_confidence?: string;
  job_function_reason?: string | null;
  specialty_domain?: string | null;
  specialty_tags?: string[];
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  salary_period?: string | null;
  salary_annual_min?: number | null;
  salary_annual_max?: number | null;
  salary_period_guessed?: boolean;
  salary_period_inferred?: boolean;
  salary_currency_inferred?: boolean;
};

/**
 * Returns only the fields that could actually be derived. A missing `salary_range`
 * omits the salary keys entirely instead of writing nulls over an existing value —
 * "the source did not say" is not "the salary was removed".
 */
export function deriveJobFields(
  job: DerivableJob,
  options: { inferHourly?: boolean; includeSpecialty?: boolean } = { inferHourly: true },
): DerivedJobFields {
  const out: DerivedJobFields = {};

  const classified = classifyJobFunction(job.title ?? '', job.department);
  out.job_function = classified.jobFunction;
  out.job_function_confidence = classified.confidence;
  out.job_function_reason = classified.reason;

  const shouldDeriveSpecialty = options.includeSpecialty ?? deriveSpecialtyFieldsEnabled();
  if (shouldDeriveSpecialty) {
    const specialty = classifyJobSpecialty({
      title: job.title ?? '',
      department: job.department,
      company: job.company,
    });
    out.specialty_domain = specialty.domain;
    out.specialty_tags = specialty.tracks;
  }

  const countryCode =
    normalizeCountryCode(job.country_code)
    ?? inferCountryCodeFromLocation(job.region);

  const parsed = parseSalaryRange(job.salary_range, {
    inferHourly: options.inferHourly !== false,
    countryCode,
  });
  if (parsed) {
    out.salary_min = parsed.min;
    out.salary_max = parsed.max;
    out.salary_currency = parsed.currency;
    out.salary_period = parsed.period;
    out.salary_annual_min = parsed.annualMin;
    out.salary_annual_max = parsed.annualMax;
    out.salary_period_guessed = parsed.periodGuessed;
    out.salary_period_inferred = parsed.periodInferred;
    if (countryCode) {
      out.salary_currency_inferred = Boolean(parsed.currencyInferred);
    }
  }

  return out;
}
