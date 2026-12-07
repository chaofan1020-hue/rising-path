/**
 * Same-role salary reference ranges.
 *
 * 84% of active postings publish no salary. Rather than guess one for a specific
 * job, read the statistic we measure from our own catalogue (see
 * `scripts/build-salary-benchmarks.ts` and migration 0172) and let the UI label it
 * as a peer statistic. This module never derives a per-job number.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type ExperienceBand = 'entry' | 'mid' | 'senior' | 'lead' | 'any';

export interface SalaryBenchmark {
  sampleSize: number;
  currency: string;
  p25: number;
  p50: number;
  p75: number;
  /** Whether the match came from the job's country or the country-agnostic row. */
  scope: 'country' | 'any-country';
  band: ExperienceBand;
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
 * Look up the most specific benchmark for a job, falling back in order:
 * (country, band) → (country, any) → (ANY, band) → (ANY, any).
 *
 * Returns null when we have no bucket with enough samples — the UI then keeps
 * showing "not listed" rather than a made-up range.
 */
export async function loadSalaryBenchmark(
  client: SupabaseClient,
  job: { direction?: string | null; country_code?: string | null; experience_min_years?: unknown },
): Promise<SalaryBenchmark | null> {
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
