/**
 * Deterministic Same-Company Same-Title Cross-Location Folding (Stage U5-6).
 *
 * Collapses multiple requisitions from the exact same employer with the exact
 * same normalized title posted across multiple locations into a single primary
 * listing carrying a `location_group` array of sibling openings.
 *
 * Principles:
 *   1. Zero fabrication: every location option references a real active job ID.
 *   2. Conservative key matching: exact company + normalized title (lowercase,
 *      collapsed whitespace/dashes) so distinct tracks like "(Frontend)" vs
 *      "(Backend)" or "Senior" vs "Staff" are NEVER falsely merged.
 *   3. Honest location badge: exact same-location duplicate reqs still collapse
 *      so cards don't repeat, while `location_group` is only attached when
 *      there are >= 2 distinct locations (`distinct_locations >= 2`).
 */

import { cleanJobLocation } from '@/lib/job-location';

export interface CrossLocationOption {
  id: number;
  label: string;
  country_code: string | null;
  city: string | null;
  workplace_type: string | null;
  salary_range: string | null;
  posted_at: string | null;
}

export interface CrossLocationGroup {
  count: number;
  distinct_locations: number;
  locations: CrossLocationOption[];
}

export interface FoldCandidateJob {
  id?: number | string | null;
  company?: string | null;
  title?: string | null;
  city?: string | null;
  region?: string | null;
  country_code?: string | null;
  workplace_type?: string | null;
  salary_range?: string | null;
  salary_source?: string | null;
  posted_at?: string | null;
  first_seen_at?: string | null;
  created_at?: string | null;
}

export interface FoldedJobEntry<T> {
  primary: T;
  locationGroup: CrossLocationGroup | null;
  collapsedCount: number;
}

const DEFAULT_MAX_LOCATIONS = 12;

export function normalizeFoldTitle(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[\u200b\ufeff\u00a0]/g, ' ')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function buildFoldGroupKey(
  company: string | null | undefined,
  title: string | null | undefined,
): string | null {
  const co = String(company ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const ti = normalizeFoldTitle(title);
  if (!co || !ti) return null;
  return `${co}::${ti}`;
}

function locationLabelOf(job: FoldCandidateJob): string {
  const city = typeof job.city === 'string' ? job.city.trim() : '';
  const cc = typeof job.country_code === 'string' ? job.country_code.trim().toUpperCase() : '';
  if (city && city !== '—' && city.toLowerCase() !== 'unknown') {
    if (cc && !new RegExp(`\\b${cc}\\b`, 'i').test(city)) {
      return `${city}, ${cc}`;
    }
    return city;
  }
  const cleaned = cleanJobLocation(typeof job.region === 'string' ? job.region : null);
  if (cleaned && cleaned.toLowerCase() !== 'unknown') {
    return cleaned.length > 48 ? `${cleaned.slice(0, 47).trim()}…` : cleaned;
  }
  return cc || 'Multiple locations';
}

const COUNTRY_NOISE_TOKENS = new Set([
  'united states', 'usa', 'us', 'united kingdom', 'uk', 'gb', 'great britain',
  'canada', 'ca', 'australia', 'au', 'germany', 'de', 'france', 'fr',
  'netherlands', 'nl', 'singapore', 'sg', 'japan', 'jp', 'south korea', 'korea', 'kr',
  'taiwan', 'tw', 'hong kong', 'hk', 'ireland', 'ie', 'switzerland', 'ch',
  'sweden', 'se', 'poland', 'pl', 'spain', 'es', 'italy', 'it', 'new zealand', 'nz',
  'remote', 'hybrid', 'onsite', 'on-site',
]);

function normalizeLocalityToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function locationKeyOf(opt: CrossLocationOption): string {
  const cc = (opt.country_code ?? '').trim().toUpperCase();
  const city = normalizeLocalityToken(opt.city ?? '');
  if (city && !COUNTRY_NOISE_TOKENS.has(city)) {
    return `${city}|${cc}`;
  }
  const parts = opt.label
    .split(/[,/|·-]+/)
    .map((p) => normalizeLocalityToken(p))
    .filter((p) => p && !COUNTRY_NOISE_TOKENS.has(p) && p.length > 2);
  if (parts.length > 0) {
    // Prefer the most specific city segment: when formatted "Country, State, City"
    // the last non-noise segment is the city; for "City, Country" parts.length === 1.
    const picked = parts.length >= 2 && opt.label.toLowerCase().startsWith('united ')
      ? parts[parts.length - 1]
      : parts[0];
    return `${picked}|${cc}`;
  }
  return `${normalizeLocalityToken(opt.label)}|${cc}`;
}

function toOption(job: FoldCandidateJob): CrossLocationOption | null {
  const id = Number(job.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const cc = typeof job.country_code === 'string' && job.country_code.trim()
    ? job.country_code.trim().toUpperCase()
    : null;
  const city = typeof job.city === 'string' && job.city.trim() && job.city.trim() !== '—'
    ? job.city.trim()
    : null;
  const mode = typeof job.workplace_type === 'string' && job.workplace_type.trim()
    ? job.workplace_type.trim().toLowerCase()
    : null;
  const salary = typeof job.salary_range === 'string' && job.salary_range.trim()
    ? job.salary_range.trim()
    : null;
  const posted = (typeof job.posted_at === 'string' && job.posted_at)
    || (typeof job.first_seen_at === 'string' && job.first_seen_at)
    || (typeof job.created_at === 'string' && job.created_at)
    || null;
  return {
    id,
    label: locationLabelOf(job),
    country_code: cc,
    city,
    workplace_type: mode,
    salary_range: salary,
    posted_at: posted,
  };
}

/**
 * Fold rows sharing the exact same `(company, normalizedTitle)` while strictly
 * preserving the primary row's ranking order.
 */
export function foldCrossLocationJobs<T extends FoldCandidateJob>(
  rows: readonly T[],
  options?: { maxLocations?: number },
): FoldedJobEntry<T>[] {
  const maxLocations = Math.max(2, Math.min(options?.maxLocations ?? DEFAULT_MAX_LOCATIONS, 25));

  interface Bucket {
    primary: T;
    seenIds: Set<number>;
    distinctLocKeys: Set<string>;
    distinctOptions: CrossLocationOption[];
    extraSameLocOptions: CrossLocationOption[];
    totalCount: number;
  }

  const orderedEntries: Array<{ type: 'single'; row: T } | { type: 'bucket'; bucket: Bucket }> = [];
  const bucketsByKey = new Map<string, Bucket>();

  for (const row of rows) {
    const groupKey = buildFoldGroupKey(row.company, row.title);
    const opt = toOption(row);
    if (!groupKey || !opt) {
      orderedEntries.push({ type: 'single', row });
      continue;
    }

    let bucket = bucketsByKey.get(groupKey);
    if (!bucket) {
      bucket = {
        primary: row,
        seenIds: new Set([opt.id]),
        distinctLocKeys: new Set([locationKeyOf(opt)]),
        distinctOptions: [opt],
        extraSameLocOptions: [],
        totalCount: 1,
      };
      bucketsByKey.set(groupKey, bucket);
      orderedEntries.push({ type: 'bucket', bucket });
      continue;
    }

    if (bucket.seenIds.has(opt.id)) continue;
    bucket.seenIds.add(opt.id);
    bucket.totalCount += 1;

    const locKey = locationKeyOf(opt);
    if (!bucket.distinctLocKeys.has(locKey)) {
      bucket.distinctLocKeys.add(locKey);
      if (bucket.distinctOptions.length < maxLocations) {
        bucket.distinctOptions.push(opt);
      }
    } else if (bucket.distinctOptions.length + bucket.extraSameLocOptions.length < maxLocations) {
      bucket.extraSameLocOptions.push(opt);
    }
  }

  const result: FoldedJobEntry<T>[] = [];
  for (const entry of orderedEntries) {
    if (entry.type === 'single') {
      result.push({ primary: entry.row, locationGroup: null, collapsedCount: 0 });
      continue;
    }
    const { bucket } = entry;
    const distinctCount = bucket.distinctLocKeys.size;
    const collapsedCount = Math.max(0, bucket.totalCount - 1);
    if (distinctCount >= 2) {
      result.push({
        primary: bucket.primary,
        locationGroup: {
          count: bucket.totalCount,
          distinct_locations: distinctCount,
          locations: bucket.distinctOptions.slice(0, maxLocations),
        },
        collapsedCount,
      });
    } else {
      result.push({
        primary: bucket.primary,
        locationGroup: null,
        collapsedCount,
      });
    }
  }
  return result;
}
