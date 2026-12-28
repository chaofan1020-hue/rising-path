/**
 * Same-role salary reference ranges.
 *
 * ~65% of active postings publish no salary. Rather than guess one for a specific
 * job, read the statistic we measure from our own catalogue (see
 * `scripts/build-salary-benchmarks.ts` and migration 0172) and let the UI label it
 * as a peer statistic. This module never derives a per-job number.
 *
 * U6-1 upgrade:
 * - Multi-currency bounds (supports USD/EUR/GBP/CAD/AUD/SGD/CHF/JPY/KRW/HKD/TWD/SEK/PLN/DKK/NOK)
 * - `fn:<job_function>` fallback buckets so the 59% of postings without a narrow
 *   `direction` still receive accurate country-native peer salary ranges.
 * - Prefers each country's native currency when multiple currencies exist in the same bucket.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseSalaryRangeDetailed } from '@/lib/salary-parse';
import { isCurrencyCompatibleWithCountry } from '@/lib/salary-currency';

export type ExperienceBand = 'entry' | 'mid' | 'senior' | 'lead' | 'any';

export interface SalaryBenchmark {
  sampleSize: number;
  currency: string;
  p25: number;
  p50: number;
  p75: number;
  /** Whether the match came from the same employer+direction/function, same country, or country-agnostic row. */
  scope: 'company-direction' | 'country' | 'any-country';
  band: ExperienceBand;
  companyName?: string | null;
  countryCode?: string | null;
}

export const COUNTRY_NATIVE_CURRENCY: Record<string, string> = {
  US: 'USD',
  CA: 'CAD',
  GB: 'GBP',
  AU: 'AUD',
  NZ: 'NZD',
  SG: 'SGD',
  HK: 'HKD',
  TW: 'TWD',
  JP: 'JPY',
  KR: 'KRW',
  CH: 'CHF',
  SE: 'SEK',
  NO: 'NOK',
  DK: 'DKK',
  PL: 'PLN',
  DE: 'EUR',
  FR: 'EUR',
  NL: 'EUR',
  IE: 'EUR',
  ES: 'EUR',
  IT: 'EUR',
  BE: 'EUR',
  AT: 'EUR',
  FI: 'EUR',
  PT: 'EUR',
  LU: 'EUR',
};

export const CURRENCY_ANNUAL_BOUNDS: Record<string, [number, number]> = {
  USD: [15_000, 1_500_000],
  EUR: [15_000, 1_200_000],
  GBP: [15_000, 1_200_000],
  CAD: [20_000, 1_500_000],
  AUD: [25_000, 1_500_000],
  NZD: [25_000, 1_200_000],
  CHF: [25_000, 1_500_000],
  SGD: [20_000, 1_500_000],
  HKD: [100_000, 12_000_000],
  TWD: [350_000, 25_000_000],
  SEK: [150_000, 12_000_000],
  NOK: [150_000, 12_000_000],
  DKK: [120_000, 10_000_000],
  PLN: [60_000, 5_000_000],
  JPY: [2_000_000, 150_000_000],
  KRW: [20_000_000, 1_500_000_000],
};

export function annualBoundsForCurrency(currency: string): [number, number] {
  return CURRENCY_ANNUAL_BOUNDS[currency.toUpperCase()] ?? [15_000, 1_500_000];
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

export interface SalarySampleRow {
  salary_range?: string | null;
  salary_annual_min?: number | string | null;
  salary_annual_max?: number | string | null;
  salary_currency?: string | null;
  salary_period?: string | null;
}

function toFiniteNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Compute Tier-1 salary quartiles (P25/P50/P75) from a set of real postings
 * belonging to the same company/direction/country. Requires >= 3 valid samples
 * in the dominant (or country-native) currency.
 */
export function computeSalaryPercentiles(
  rows: ReadonlyArray<SalarySampleRow>,
  companyName?: string | null,
  countryCode?: string | null,
): SalaryBenchmark | null {
  const byCurrency = new Map<string, number[]>();
  for (const row of rows) {
    let currency: string | null = null;
    let lo: number | null = null;
    let hi: number | null = null;

    const period = typeof row.salary_period === 'string' ? row.salary_period.toLowerCase() : null;
    const preMin = toFiniteNum(row.salary_annual_min);
    const preMax = toFiniteNum(row.salary_annual_max);
    const preCur = typeof row.salary_currency === 'string' && row.salary_currency.trim()
      ? row.salary_currency.trim().toUpperCase()
      : null;

    if (preCur && (preMin != null || preMax != null) && (!period || period === 'year')) {
      currency = preCur;
      lo = preMin ?? preMax;
      hi = preMax ?? preMin;
    } else if (row.salary_range) {
      const { parsed } = parseSalaryRangeDetailed(row.salary_range, {
        inferHourly: true,
        countryCode,
      });
      if (!parsed || !parsed.currency) continue;
      if (parsed.period && parsed.period !== 'year') continue;
      currency = parsed.currency.toUpperCase();
      lo = parsed.annualMin ?? parsed.annualMax;
      hi = parsed.annualMax ?? parsed.annualMin;
    }

    if (!currency || lo == null || hi == null || hi <= 0) continue;
    // Never let foreign-currency pay bands from cross-regional JDs pollute a
    // country-specific market benchmark.
    if (countryCode && !isCurrencyCompatibleWithCountry(currency, countryCode)) continue;
    const mid = (lo + hi) / 2;
    const [minFloor, maxCeil] = annualBoundsForCurrency(currency);
    if (mid < minFloor || mid > maxCeil) continue;
    const list = byCurrency.get(currency) ?? [];
    list.push(mid);
    byCurrency.set(currency, list);
  }

  const nativeCur = countryCode ? COUNTRY_NATIVE_CURRENCY[countryCode.toUpperCase()] ?? '' : '';
  let topCurrency = '';
  let topValues: number[] = [];

  if (nativeCur && (byCurrency.get(nativeCur)?.length ?? 0) >= 3) {
    topCurrency = nativeCur;
    topValues = byCurrency.get(nativeCur)!;
  } else {
    for (const [currency, values] of byCurrency.entries()) {
      if (values.length > topValues.length) {
        topCurrency = currency;
        topValues = values;
      }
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
    ...(countryCode ? { countryCode: countryCode.toUpperCase() } : {}),
  };
}

function cleanScopeValue(raw: string | null | undefined): string {
  const s = (raw ?? '').trim();
  if (!s || s.toLowerCase() === 'unknown') return '';
  return s;
}

export async function loadCompanyDirectionSalaryBenchmark(
  client: SupabaseClient,
  job: { company?: string | null; direction?: string | null; job_function?: string | null; country_code?: string | null },
): Promise<SalaryBenchmark | null> {
  const company = (job.company ?? '').trim();
  const direction = cleanScopeValue(job.direction);
  const jobFunction = cleanScopeValue(job.job_function);
  const country = (job.country_code ?? '').trim().toUpperCase();
  if (!company) return null;

  const cacheKey = `${company.toLowerCase()}::${direction.toLowerCase()}::${jobFunction.toLowerCase()}::${country}`;
  const cached = companyBenchmarkCache.get(cacheKey);
  if (cached && Date.now() - cached.at < COMPANY_BENCHMARK_CACHE_TTL_MS) {
    return cached.value;
  }

  try {
    let query = client
      .from('jobs_v3')
      .select('salary_range, salary_annual_min, salary_annual_max, salary_currency, salary_period')
      .eq('company', company)
      .eq('is_active', true)
      .not('salary_range', 'is', null);
    if (country) query = query.eq('country_code', country);
    if (direction) query = query.eq('direction', direction);
    else if (jobFunction) query = query.eq('job_function', jobFunction);

    const { data, error } = await query.limit(100);
    const benchmark = (!error && Array.isArray(data))
      ? computeSalaryPercentiles(data as SalarySampleRow[], company, country || null)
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

export interface BenchmarkRow {
  direction: string;
  country_code: string;
  experience_band: string;
  currency: string;
  sample_size: number | string;
  p25: number | string;
  p50: number | string;
  p75: number | string;
}

/**
 * Pure selector so Tier-2 ranking can be unit-tested without a DB.
 * Preference order:
 *  1. Same country over `ANY` country (so a real UK/DE/JP function benchmark
 *     beats a global USD bucket)
 *  2. Native currency of the target country over foreign currencies
 *  3. Exact `direction` over `fn:<job_function>` fallback
 *  4. Exact `experience_band` over `'any'`
 *  5. Larger `sample_size`
 */
export function selectBestSalaryBenchmark(
  rows: ReadonlyArray<BenchmarkRow>,
  opts: { country?: string | null; desiredBand: ExperienceBand; exactDirection?: string | null },
): SalaryBenchmark | null {
  if (!rows.length) return null;
  const country = (opts.country ?? '').trim().toUpperCase();
  const nativeCurrency = country ? (COUNTRY_NATIVE_CURRENCY[country] ?? '') : '';
  const exactDir = cleanScopeValue(opts.exactDirection);

  const scored = rows.map((row) => {
    const isCountryMatch = Boolean(country && row.country_code.toUpperCase() === country);
    const cur = (row.currency || 'USD').toUpperCase();
    const isNativeCur = Boolean(nativeCurrency && cur === nativeCurrency);
    const isExactDir = Boolean(exactDir && row.direction === exactDir);
    const band = (row.experience_band || 'any') as ExperienceBand;
    const isExactBand = band === opts.desiredBand;
    const isAnyBand = band === 'any';
    const samples = Number(row.sample_size) || 0;

    let score = 0;
    if (isCountryMatch) score += 100_000;
    if (isCountryMatch && isNativeCur) score += 40_000;
    else if (!isCountryMatch && cur === (nativeCurrency || 'USD')) score += 10_000;
    if (isExactDir) score += 4_000;
    if (isExactBand) score += 1_500;
    else if (isAnyBand) score += 500;

    return { row, scope: (isCountryMatch ? 'country' : 'any-country') as 'country' | 'any-country', band, score, samples };
  });

  scored.sort((a, b) => (b.score - a.score) || (b.samples - a.samples));
  const chosen = scored[0];
  if (!chosen) return null;

  return {
    sampleSize: Number(chosen.row.sample_size),
    currency: (chosen.row.currency || 'USD').toUpperCase(),
    p25: Number(chosen.row.p25),
    p50: Number(chosen.row.p50),
    p75: Number(chosen.row.p75),
    scope: chosen.scope,
    band: chosen.band,
    ...(chosen.row.country_code && chosen.row.country_code !== 'ANY'
      ? { countryCode: chosen.row.country_code.toUpperCase() }
      : {}),
  };
}

/**
 * Look up the most specific benchmark for a job:
 * Tier 1: (company, direction/function, country) real published postings (>=3 samples)
 * Tier 2: `job_salary_benchmarks` across `direction` and `fn:<job_function>`,
 *         prioritizing same-country native currency & exact experience band.
 *
 * Returns null when we have no bucket with enough samples — the UI then hides
 * the salary box rather than fabricating a range.
 */
export async function loadSalaryBenchmark(
  client: SupabaseClient,
  job: {
    company?: string | null;
    direction?: string | null;
    job_function?: string | null;
    country_code?: string | null;
    experience_min_years?: unknown;
  },
): Promise<SalaryBenchmark | null> {
  if (job.company) {
    const tier1 = await loadCompanyDirectionSalaryBenchmark(client, job);
    if (tier1) return tier1;
  }

  const direction = cleanScopeValue(job.direction);
  const jobFunction = cleanScopeValue(job.job_function);
  const lookupKeys: string[] = [];
  if (direction) lookupKeys.push(direction);
  if (jobFunction) lookupKeys.push(`fn:${jobFunction}`);
  if (lookupKeys.length === 0) return null;

  const country = (job.country_code ?? '').trim().toUpperCase();
  const candidates = country ? [country, 'ANY'] : ['ANY'];

  const { data, error } = await client
    .from('job_salary_benchmarks')
    .select('direction, country_code, experience_band, currency, sample_size, p25, p50, p75')
    .in('direction', lookupKeys)
    .in('country_code', candidates)
    .in('experience_band', ['entry', 'mid', 'senior', 'lead', 'any']);

  if (error || !data || data.length === 0) return null;

  return selectBestSalaryBenchmark(data as BenchmarkRow[], {
    country: country || null,
    desiredBand: experienceBand(job.experience_min_years),
    exactDirection: direction || null,
  });
}
