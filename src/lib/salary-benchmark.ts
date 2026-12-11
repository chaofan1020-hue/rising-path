/**
 * Same-role salary reference ranges.
 *
 * 84% of active postings publish no salary. Rather than guess one for a specific
 * job, read the statistic we measure from our own catalogue (see
 * `scripts/build-salary-benchmarks.ts` and migration 0172) and let the UI label it
 * as a peer statistic. This module never derives a per-job number.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseSalaryRangeDetailed } from '@/lib/salary-parse';

export type ExperienceBand = 'entry' | 'mid' | 'senior' | 'lead' | 'any';

export interface SalaryBenchmark {
  sampleSize: number;
  currency: string;
  p25: number;
  p50: number;
  p75: number;
  /** Whether the match came from the same employer+direction, same country, or country-agnostic row. */
  scope: 'company-direction' | 'country' | 'any-country';
  band: ExperienceBand;
  companyName?: string | null;
}

const COMPANY_BENCHMARK_CACHE_TTL_MS = 15 * 60 * 1000;
const companyBenchmarkCache = new Map<string, { at: number; value: SalaryBenchmark | null }>();

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return Math.round(sorted[0]);
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return Math.round(sorted[lo]);
  const frac = pos - lo;
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * frac);
}

/**
 * Compute Tier-1 salary quartiles (P25/P50/P75) from a set of real postings
 * belonging to the same company/direction/country. Requires >= 3 valid samples
 * in the dominant currency.
 */
export function computeSalaryPercentiles(
  rows: ReadonlyArray<{ salary_range?: string | null }>,
  companyName?: string | null,
): SalaryBenchmark | null {
  const byCurrency = new Map<string, number[]>();
  for (const row of rows) {
    if (!row.salary_range) continue;
    const { parsed } = parseSalaryRangeDetailed(row.salary_range, { inferHourly: true });
    if (!parsed || !parsed.currency) continue;
    const lo = parsed.annualMin ?? parsed.annualMax;
    const hi = parsed.annualMax ?? parsed.annualMin;
    if (lo == null || hi == null || hi <= 0) continue;
    const mid = (lo + hi) / 2;
    if (mid < 15_000) continue;
    const list = byCurrency.get(parsed.currency) ?? [];
    list.push(mid);
    byCurrency.set(parsed.currency, list);
  }

  let topCurrency = '';
  let topValues: number[] = [];
  for (const [currency, values] of byCurrency.entries()) {
    if (values.length > topValues.length) {
      topCurrency = currency;
      topValues = values;
    }
  }

  if (!topCurrency || topValues.length < 3) return null;
  topValues.sort((a, b) => a - b);

  return {
    sampleSize: topValues.length,
    currency: topCurrency,
    p25: quantile(topValues, 0.25),
    p50: quantile(topValues, 0.5),
    p75: quantile(topValues, 0.75),
    scope: 'company-direction',
    band: 'any',
    ...(companyName ? { companyName } : {}),
  };
}

export async function loadCompanyDirectionSalaryBenchmark(
  client: SupabaseClient,
  job: { company?: string | null; direction?: string | null; country_code?: string | null },
): Promise<SalaryBenchmark | null> {
  const company = (job.company ?? '').trim();
  const direction = (job.direction ?? '').trim();
  const country = (job.country_code ?? '').trim().toUpperCase();
  if (!company) return null;

  const cacheKey = `${company.toLowerCase()}::${direction.toLowerCase()}::${country}`;
  const cached = companyBenchmarkCache.get(cacheKey);
  if (cached && Date.now() - cached.at < COMPANY_BENCHMARK_CACHE_TTL_MS) {
    return cached.value;
  }

  try {
    let query = client
      .from('jobs_v3')
      .select('salary_range')
      .eq('company', company)
      .eq('is_active', true)
      .not('salary_range', 'is', null);
    if (country) query = query.eq('country_code', country);
    if (direction) query = query.eq('direction', direction);

    const { data, error } = await query.limit(80);
    const benchmark = (!error && Array.isArray(data))
      ? computeSalaryPercentiles(data as Array<{ salary_range?: string | null }>, company)
      : null;

    if (companyBenchmarkCache.size > 500) companyBenchmarkCache.clear();
    companyBenchmarkCache.set(cacheKey, { at: Date.now(), value: benchmark });
    return benchmark;
  } catch {
    return null;
  }
}

export function resetSalaryBenchmarkCache(): void {
  companyBenchmarkCache.clear();
}

export function experienceBand(minYears: unknown): ExperienceBand {
  const value = typeof minYears === 'number' ? minYears : Number.parseFloat(String(minYears ?? ''));
  if (!Number.isFinite(value)) return 'any';
  if (value <= 1) return 'entry';
  if (value <= 4) return 'mid';
  if (value <= 7) return 'senior';
  return 'lead';
}

interface BenchmarkRow {
  direction: string;
  country_code: string;
  experience_band: string;
  currency: string;
  sample_size: number | string;
  p25: number | string;
  p50: number | string;
  p75: number | string;
}

const PRIORITY: Array<{ scope: 'country' | 'any-country'; band: ExperienceBand }> = [
  { scope: 'country', band: 'entry' },
  { scope: 'country', band: 'mid' },
  { scope: 'country', band: 'senior' },
  { scope: 'country', band: 'lead' },
  { scope: 'country', band: 'any' },
  { scope: 'any-country', band: 'entry' },
  { scope: 'any-country', band: 'mid' },
  { scope: 'any-country', band: 'senior' },
  { scope: 'any-country', band: 'lead' },
  { scope: 'any-country', band: 'any' },
];

function priorityOf(row: { scope: 'country' | 'any-country'; band: ExperienceBand }): number {
  const index = PRIORITY.findIndex((entry) => entry.scope === row.scope && entry.band === row.band);
  return index === -1 ? PRIORITY.length : index;
}

/**
 * Look up the most specific benchmark for a job:
 * Tier 1: (company, direction, country) real published postings (>=3 samples)
 * Tier 2: (direction, country, band) → (country, any) → (ANY, band) → (ANY, any).
 *
 * Returns null when we have no bucket with enough samples — the UI then hides
 * the salary box rather than fabricating a range.
 */
export async function loadSalaryBenchmark(
  client: SupabaseClient,
  job: { company?: string | null; direction?: string | null; country_code?: string | null; experience_min_years?: unknown },
): Promise<SalaryBenchmark | null> {
  if (job.company) {
    const tier1 = await loadCompanyDirectionSalaryBenchmark(client, job);
    if (tier1) return tier1;
  }

  const direction = (job.direction ?? '').trim();
  if (!direction) return null;

  const country = (job.country_code ?? '').trim().toUpperCase();
  const candidates = country ? [country, 'ANY'] : ['ANY'];

  const { data, error } = await client
    .from('job_salary_benchmarks')
    .select('direction, country_code, experience_band, currency, sample_size, p25, p50, p75')
    .eq('direction', direction)
    .in('country_code', candidates)
    .in('experience_band', ['entry', 'mid', 'senior', 'lead', 'any']);

  if (error || !data || data.length === 0) return null;

  const ranked = (data as BenchmarkRow[])
    .map((row) => ({
      row,
      scope: (row.country_code === 'ANY' ? 'any-country' : 'country') as 'country' | 'any-country',
      band: row.experience_band as ExperienceBand,
    }))
    .map((entry) => ({ ...entry, priority: priorityOf(entry) }))
    .sort((a, b) => a.priority - b.priority);

  // Prefer the job's own experience band over the rolled-up 'any' row.
  const desired = experienceBand(job.experience_min_years);
  const exact = ranked.find((entry) => entry.band === desired && entry.priority < PRIORITY.length);
  const chosen = exact ?? ranked[0];
  if (!chosen) return null;

  return {
    sampleSize: Number(chosen.row.sample_size),
    currency: chosen.row.currency || 'USD',
    p25: Number(chosen.row.p25),
    p50: Number(chosen.row.p50),
    p75: Number(chosen.row.p75),
    scope: chosen.scope,
    band: chosen.band,
  };
}
