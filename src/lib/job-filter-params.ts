/**
 * One vocabulary for job filtering, shared by the URL, the API and the UI.
 *
 * The catalogue's raw columns are not filterable: `job_type` still carries
 * "FULL_TIME" / "part-time" / "未知", and `workplace_type` carries "OnSite" /
 * "in-office" / null. Migration 0173 derives stable values
 * (`employment_kind`, `workplace_mode`, `experience_band`, `has_salary`), and
 * this module is the only place that knows how those values are spelled.
 *
 * Contract (deliberately close to the benchmark's array-of-enums):
 *   ?q=backend&function=engineering,data&kind=实习,校招&mode=remote&band=0-1&country=US,GB
 *   &continent=north_america&sponsor=yes&salary=1&posted=7d&sort=posted&page=1
 *
 * Unknown values are dropped instead of rejected: links outlive deployments,
 * and a stale `?mode=Remote` should degrade to "no mode filter", not 400.
 */

import {
  EMPLOYMENT_KIND_CODES,
  normalizeEmploymentKind,
  type EmploymentKindCode,
} from './job-employment-kind';

export const KIND_VALUES = EMPLOYMENT_KIND_CODES;
export const MODE_VALUES = ['remote', 'hybrid', 'onsite'] as const;
export const BAND_VALUES = ['0-1', '2', '3-4', '5-7', '8+'] as const;
export const SPONSOR_VALUES = ['yes', 'no'] as const;
export const POSTED_VALUES = ['24h', '7d', '30d'] as const;
export const SORT_VALUES = ['relevance', 'posted', 'salary'] as const;
export const CONTINENT_VALUES = ['north_america', 'europe', 'asia', 'oceania', 'south_america', 'africa'] as const;

/**
 * Title-derived function (migration 0175). `unknown` is deliberately absent: it is
 * 38% of the catalogue and filtering by "I don't know" is not a user intent.
 */
export const FUNCTION_VALUES = [
  'engineering',
  'data',
  'product_design',
  'marketing',
  'sales',
  'operations',
  'finance',
  'healthcare',
  'education',
  'legal',
  'hr',
  'trades',
  'admin',
] as const;

export type EmploymentKind = (typeof KIND_VALUES)[number];
export type WorkplaceMode = (typeof MODE_VALUES)[number];
export type ExperienceBand = (typeof BAND_VALUES)[number];
export type SponsorSignal = (typeof SPONSOR_VALUES)[number];
export type PostedWindow = (typeof POSTED_VALUES)[number];
export type JobSort = (typeof SORT_VALUES)[number];
export type JobFunction = (typeof FUNCTION_VALUES)[number];

export interface JobFilters {
  q: string;
  functions: JobFunction[];
  kinds: EmploymentKind[];
  modes: WorkplaceMode[];
  bands: ExperienceBand[];
  countries: string[];
  continents: string[];
  sponsors: SponsorSignal[];
  hasSalary: boolean;
  posted: PostedWindow | null;
  sort: JobSort;
  page: number;
  limit: number;
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;
const MAX_MULTI = 20;

export const EMPTY_JOB_FILTERS: JobFilters = {
  q: '',
  functions: [],
  kinds: [],
  modes: [],
  bands: [],
  countries: [],
  continents: [],
  sponsors: [],
  hasSalary: false,
  posted: null,
  sort: 'relevance',
  page: 0,
  limit: DEFAULT_LIMIT,
};

type QueryInput = URLSearchParams | Record<string, string | string[] | undefined>;

function readAll(input: QueryInput, key: string): string[] {
  if (input instanceof URLSearchParams) {
    return input.getAll(key).flatMap((value) => value.split(','));
  }
  const raw = input[key];
  if (raw === undefined) return [];
  const values = Array.isArray(raw) ? raw : [raw];
  return values.flatMap((value) => value.split(','));
}

function readOne(input: QueryInput, key: string): string | undefined {
  if (input instanceof URLSearchParams) return input.get(key) ?? undefined;
  const raw = input[key];
  if (raw === undefined) return undefined;
  return Array.isArray(raw) ? raw[0] : raw;
}

/** Keep only allow-listed values, trimmed, de-duplicated, capped. */
function pick<T extends string>(values: string[], allowed: readonly T[]): T[] {
  const allowedSet = new Set<string>(allowed);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!allowedSet.has(value) || seen.has(value)) continue;
    seen.add(value);
    out.push(value as T);
    if (out.length >= MAX_MULTI) break;
  }
  return out;
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

/**
 * `kind` is the canonical parameter; `job_type` is the legacy alias kept for one
 * release so old share links keep working. Both go through the taxonomy
 * normalizer, so `?kind=intern`, `?kind=实习` and `?job_type=Internship` are the
 * same filter. Unknown spellings are dropped (never rejected).
 */
function pickEmploymentKinds(input: QueryInput): EmploymentKind[] {
  const seen = new Set<string>();
  const out: EmploymentKind[] = [];
  // `kind` wins when both are present; the legacy alias is only a fallback for
  // links written before T1, never a second AND-ed source.
  const canonical = readAll(input, 'kind');
  const rawKinds = canonical.length > 0 ? canonical : readAll(input, 'job_type');
  for (const raw of rawKinds) {
    const code: EmploymentKindCode | null = normalizeEmploymentKind(raw);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= MAX_MULTI) break;
  }
  return out;
}

export function parseJobFilters(input: QueryInput): JobFilters {
  const q = (readOne(input, 'q') ?? readOne(input, 'search') ?? '').trim().slice(0, 120);
  const countries = pick(
    readAll(input, 'country').map((value) => value.trim().toUpperCase()),
    // Country codes are ISO-3166 alpha-2; the DB stores uppercase.
    Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).flatMap((a) =>
      Array.from({ length: 26 }, (_, i) => a + String.fromCharCode(65 + i)),
    ),
  );

  const postedRaw = (readOne(input, 'posted') ?? '').trim();
  const sortRaw = (readOne(input, 'sort') ?? '').trim();

  return {
    q,
    functions: pick(readAll(input, 'function'), FUNCTION_VALUES),
    kinds: pickEmploymentKinds(input),
    modes: pick(readAll(input, 'mode'), MODE_VALUES),
    bands: pick(readAll(input, 'band'), BAND_VALUES),
    countries,
    continents: pick(readAll(input, 'continent'), CONTINENT_VALUES),
    sponsors: pick(readAll(input, 'sponsor'), SPONSOR_VALUES),
    hasSalary: ['1', 'true', 'yes'].includes((readOne(input, 'salary') ?? '').trim().toLowerCase()),
    posted: (POSTED_VALUES as readonly string[]).includes(postedRaw) ? (postedRaw as PostedWindow) : null,
    sort: (SORT_VALUES as readonly string[]).includes(sortRaw) ? (sortRaw as JobSort) : 'relevance',
    page: clampInt(readOne(input, 'page'), 0, 0, 500),
    limit: clampInt(readOne(input, 'limit'), DEFAULT_LIMIT, 1, MAX_LIMIT),
  };
}

/** Only non-default values are written, so shared links stay short and stable. */
export function serializeJobFilters(filters: JobFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.functions.length) params.set('function', filters.functions.join(','));
  if (filters.kinds.length) params.set('kind', filters.kinds.join(','));
  if (filters.modes.length) params.set('mode', filters.modes.join(','));
  if (filters.bands.length) params.set('band', filters.bands.join(','));
  if (filters.countries.length) params.set('country', filters.countries.join(','));
  if (filters.continents.length) params.set('continent', filters.continents.join(','));
  if (filters.sponsors.length) params.set('sponsor', filters.sponsors.join(','));
  if (filters.hasSalary) params.set('salary', '1');
  if (filters.posted) params.set('posted', filters.posted);
  if (filters.sort !== 'relevance') params.set('sort', filters.sort);
  if (filters.page > 0) params.set('page', String(filters.page));
  if (filters.limit !== DEFAULT_LIMIT) params.set('limit', String(filters.limit));
  return params;
}

export function toggleValue<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export type FilterDescriptor =
  | { op: 'in'; column: string; values: string[] }
  | { op: 'eq'; column: string; value: string | boolean }
  | { op: 'gte'; column: string; value: string }
  | { op: 'text'; columns: string[]; value: string };

export const POSTED_INTERVAL_MS: Record<PostedWindow, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

/**
 * Translate the parsed state into storage-level predicates over `jobs_search_v1`.
 * Kept storage-agnostic (no supabase-js) so the same output can drive the API,
 * a SQL builder or a test.
 *
 * `now` is injected so the output is deterministic in tests.
 */
export function toFilterDescriptors(filters: JobFilters, now: Date = new Date()): FilterDescriptor[] {
  const out: FilterDescriptor[] = [];
  if (filters.q) out.push({ op: 'text', columns: ['title', 'company'], value: filters.q });
  if (filters.functions.length) out.push({ op: 'in', column: 'job_function', values: filters.functions });
  if (filters.kinds.length) out.push({ op: 'in', column: 'employment_kind', values: filters.kinds });
  if (filters.modes.length) out.push({ op: 'in', column: 'workplace_mode', values: filters.modes });
  if (filters.bands.length) out.push({ op: 'in', column: 'experience_band', values: filters.bands });
  if (filters.countries.length) out.push({ op: 'in', column: 'country_code', values: filters.countries });
  if (filters.continents.length) out.push({ op: 'in', column: 'continent', values: filters.continents });
  if (filters.sponsors.length) out.push({ op: 'in', column: 'sponsorship', values: filters.sponsors });
  if (filters.hasSalary) out.push({ op: 'eq', column: 'has_salary', value: true });
  if (filters.posted) {
    const since = new Date(now.getTime() - POSTED_INTERVAL_MS[filters.posted]);
    out.push({ op: 'gte', column: 'posted_at', value: since.toISOString() });
  }
  return out;
}

export function sortClause(sort: JobSort): { column: string; ascending: boolean; nullsFirst: boolean } {
  switch (sort) {
    case 'posted':
      return { column: 'posted_at', ascending: false, nullsFirst: false };
    case 'salary':
      // Rows without a salary must not outrank rows with one.
      return { column: 'has_salary', ascending: false, nullsFirst: false };
    default:
      return { column: 'posted_at', ascending: false, nullsFirst: false };
  }
}

export function hasActiveFilters(filters: JobFilters): boolean {
  return Boolean(
    filters.q ||
      filters.functions.length ||
      filters.kinds.length ||
      filters.modes.length ||
      filters.bands.length ||
      filters.countries.length ||
      filters.continents.length ||
      filters.sponsors.length ||
      filters.hasSalary ||
      filters.posted,
  );
}
