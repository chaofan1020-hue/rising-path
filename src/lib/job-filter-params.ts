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
 * Values outside the active enum vocabulary are dropped by `parseJobFilters`
 * (keeping browser URL state resilient across deployments) and reported by
 * `inspectJobFilterParams` so the API route can return explicit HTTP 400
 * errors instead of silently ignoring invalid filters and returning the whole
 * catalogue.
 */

import {
  EMPLOYMENT_KIND_CODES,
  normalizeEmploymentKind,
  type EmploymentKindCode,
} from './job-employment-kind';
import {
  SPECIALTY_DOMAINS,
  SPECIALTY_TRACK_VALUES,
  expandDomainsToTracks,
  type SpecialtyDomain,
  type SpecialtyTrack,
} from './job-specialty';

export const KIND_VALUES = EMPLOYMENT_KIND_CODES;
export const DOMAIN_VALUES = SPECIALTY_DOMAINS;
export const TRACK_VALUES = SPECIALTY_TRACK_VALUES;
export const MODE_VALUES = ['remote', 'hybrid', 'onsite', 'unknown'] as const;
export const BAND_VALUES = ['0-1', '2', '3-4', '5-7', '8+', 'unknown'] as const;
export const SPONSOR_VALUES = ['yes', 'no', 'unknown', 'supported', 'explicit', 'exclude_no', 'perm', 'cap_exempt', 'everify'] as const;
export const POSTED_VALUES = ['24h', '3d', '7d', '30d'] as const;
export const SORT_VALUES = ['relevance', 'posted', 'salary'] as const;
export const CONTINENT_VALUES = ['north_america', 'europe', 'asia', 'oceania', 'south_america', 'africa'] as const;
export const PERK_VALUES = [
  'equity',
  'sign_on_bonus',
  'performance_bonus',
  'relocation',
  'retirement',
  'health_insurance',
  'parental_leave',
  'learning_stipend',
  'pto',
  'wellness',
  'free_meals',
] as const;
export const LANGUAGE_FILTER_VALUES = [
  'english_only',
  'en',
  'de',
  'fr',
  'ja',
  'ko',
  'zh',
  'nl',
  'es',
  'it',
  'sv',
  'pl',
  'pt',
  'da',
  'no',
] as const;
export const COHORT_FILTER_VALUES = [
  'summer_2027',
  'summer_2026',
  'fall_2026',
  'fall_2027',
  'spring_2027',
  'winter_2027',
  '2027',
  '2026',
  '2028',
  'summer',
  'fall',
  'spring',
  'winter',
  'coop',
  'off_cycle',
] as const;

/**
 * Title-derived function (migration 0175/0177). `unknown` is part of the
 * canonical API & facet contract so `?function=unknown` matches the unclassified
 * bucket instead of being ignored; UI navigation rails may hide `unknown`
 * via `UI_FUNCTION_VALUES` unless explicitly selected.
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
  'unknown',
] as const;

export const UI_FUNCTION_VALUES = FUNCTION_VALUES.filter(
  (value): value is Exclude<(typeof FUNCTION_VALUES)[number], 'unknown'> => value !== 'unknown',
);

export type EmploymentKind = (typeof KIND_VALUES)[number];
export type WorkplaceMode = (typeof MODE_VALUES)[number];
export type ExperienceBand = (typeof BAND_VALUES)[number];
export type SponsorSignal = (typeof SPONSOR_VALUES)[number];
export type PostedWindow = (typeof POSTED_VALUES)[number];
export type JobSort = (typeof SORT_VALUES)[number];
export type JobFunction = (typeof FUNCTION_VALUES)[number];
export type JobPerkFilter = (typeof PERK_VALUES)[number];
export type JobLanguageFilter = (typeof LANGUAGE_FILTER_VALUES)[number];
export type JobCohortFilter = (typeof COHORT_FILTER_VALUES)[number];
export type { SpecialtyDomain, SpecialtyTrack };

export interface JobFilters {
  q: string;
  functions: JobFunction[];
  domains: SpecialtyDomain[];
  tracks: SpecialtyTrack[];
  kinds: EmploymentKind[];
  modes: WorkplaceMode[];
  bands: ExperienceBand[];
  countries: string[];
  continents: string[];
  sponsors: SponsorSignal[];
  skills: string[];
  perks: JobPerkFilter[];
  languages: JobLanguageFilter[];
  cohorts: JobCohortFilter[];
  hasSalary: boolean;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryIncludeEst: boolean;
  posted: PostedWindow | null;
  sort: JobSort;
  page: number;
  limit: number;
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 200;
const MAX_MULTI = 20;

export const EMPTY_JOB_FILTERS: JobFilters = {
  q: '',
  functions: [],
  domains: [],
  tracks: [],
  kinds: [],
  modes: [],
  bands: [],
  countries: [],
  continents: [],
  sponsors: [],
  skills: [],
  perks: [],
  languages: [],
  cohorts: [],
  hasSalary: false,
  salaryMin: null,
  salaryMax: null,
  salaryIncludeEst: false,
  posted: null,
  sort: 'relevance',
  page: 1,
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
function isAllSentinel(raw: string): boolean {
  const trimmed = raw.trim();
  return !trimmed || trimmed === '全部';
}

export function normalizeCountryFilterValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '全部') return null;
  if (trimmed.toLowerCase() === 'unknown') return 'unknown';
  const upper = trimmed.toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : null;
}

const SKILL_FILTER_ALIASES: Record<string, string> = {
  golang: 'go',
  js: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  cpp: 'c++',
  csharp: 'c#',
  dotnet: '.net',
  postgres: 'postgresql',
  ml: 'machine learning',
  spark: 'apache spark',
  kafka: 'apache kafka',
  'google cloud': 'gcp',
  'google cloud platform': 'gcp',
  capiq: 'capital iq',
  'financial modelling': 'financial modeling',
  'discounted cash flow': 'dcf',
  asc606: 'asc 606',
  'bloomberg terminal': 'bloomberg',
  powerbi: 'power bi',
  nodejs: 'node.js',
  reactjs: 'react',
};

export function normalizeSkillFilterValue(raw: string): string | null {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed === '全部') return null;
  const lower = trimmed.toLowerCase();
  const mapped = SKILL_FILTER_ALIASES[lower] ?? lower;
  if (mapped.length < 1 || mapped.length > 48) return null;
  if (!/^[a-z0-9.][a-z0-9+#./&\s-]{0,47}$/.test(mapped)) return null;
  return mapped;
}

function pickNormalized<T extends string>(
  values: string[],
  normalize: (raw: string) => T | null,
): { accepted: T[]; invalid: string[] } {
  const seen = new Set<string>();
  const accepted: T[] = [];
  const invalid: string[] = [];
  for (const raw of values) {
    if (isAllSentinel(raw)) continue;
    const normalized = normalize(raw);
    if (!normalized) {
      const trimmed = raw.trim();
      if (trimmed && !invalid.includes(trimmed)) invalid.push(trimmed);
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (accepted.length < MAX_MULTI) accepted.push(normalized);
  }
  return { accepted, invalid };
}

function makeAllowListNormalizer<T extends string>(allowed: readonly T[], caseInsensitive = true): (raw: string) => T | null {
  const allowedSet = new Set<string>(allowed);
  return (raw: string) => {
    const candidate = caseInsensitive ? raw.trim().toLowerCase() : raw.trim();
    return allowedSet.has(candidate) ? (candidate as T) : null;
  };
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

export type FilterEnumParamName =
  | 'function'
  | 'domain'
  | 'track'
  | 'kind'
  | 'job_type'
  | 'mode'
  | 'band'
  | 'country'
  | 'continent'
  | 'sponsor'
  | 'sponsorship'
  | 'skill'
  | 'perk'
  | 'lang'
  | 'cohort'
  | 'posted'
  | 'salary'
  | 'salary_min'
  | 'salary_max'
  | 'salary_include_est';

export type InvalidJobFilterParam = {
  param: FilterEnumParamName;
  values: string[];
  allowed: readonly string[];
};

export type InspectedJobFilters = {
  filters: JobFilters;
  invalid: InvalidJobFilterParam[];
};

const SALARY_TRUE_VALUES = new Set(['1', 'true', 'yes']);
const SALARY_FALSE_VALUES = new Set(['0', 'false', 'no']);
export const MAX_SALARY_FILTER = 5_000_000;

function parseSalaryBound(raw: string | undefined): { value: number | null; invalid: boolean } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed === '全部') return { value: null, invalid: false };
  if (!/^\d+$/.test(trimmed)) return { value: null, invalid: true };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_SALARY_FILTER) {
    return { value: null, invalid: true };
  }
  return { value: parsed === 0 ? null : parsed, invalid: false };
}
const normalizeFunction = makeAllowListNormalizer(FUNCTION_VALUES);
const normalizeDomain = makeAllowListNormalizer(DOMAIN_VALUES);
const normalizeTrack = makeAllowListNormalizer(TRACK_VALUES);
const normalizeMode = makeAllowListNormalizer(MODE_VALUES);
const normalizeBand = makeAllowListNormalizer(BAND_VALUES);
const normalizeContinent = makeAllowListNormalizer(CONTINENT_VALUES);
const normalizeSponsor = makeAllowListNormalizer(SPONSOR_VALUES);
const normalizePosted = makeAllowListNormalizer(POSTED_VALUES);
const normalizePerk = makeAllowListNormalizer(PERK_VALUES);
const normalizeLanguage = makeAllowListNormalizer(LANGUAGE_FILTER_VALUES);
const normalizeCohort = makeAllowListNormalizer(COHORT_FILTER_VALUES);

/**
 * Parse query parameters and collect any invalid non-empty enum values instead
 * of silently ignoring them. Browser URL readers use `parseJobFilters` so stale
 * links degrade harmlessly; API routes inspect `invalid` to return HTTP 400.
 */
export function inspectJobFilterParams(input: QueryInput): InspectedJobFilters {
  const q = (readOne(input, 'q') ?? readOne(input, 'search') ?? '').trim().slice(0, 120);
  const invalid: InvalidJobFilterParam[] = [];

  const functionsResult = pickNormalized(readAll(input, 'function'), normalizeFunction);
  if (functionsResult.invalid.length > 0) {
    invalid.push({ param: 'function', values: functionsResult.invalid, allowed: FUNCTION_VALUES });
  }

  const domainsResult = pickNormalized(readAll(input, 'domain'), normalizeDomain);
  if (domainsResult.invalid.length > 0) {
    invalid.push({ param: 'domain', values: domainsResult.invalid, allowed: DOMAIN_VALUES });
  }

  const tracksResult = pickNormalized(readAll(input, 'track'), normalizeTrack);
  if (tracksResult.invalid.length > 0) {
    invalid.push({ param: 'track', values: tracksResult.invalid, allowed: TRACK_VALUES });
  }

  // `kind` wins when both are present; `job_type` is kept as the legacy alias.
  const canonicalKindRaw = readAll(input, 'kind');
  const usesLegacyKind = canonicalKindRaw.length === 0;
  const rawKinds = usesLegacyKind ? readAll(input, 'job_type') : canonicalKindRaw;
  const kindsResult = pickNormalized(rawKinds, (raw) => normalizeEmploymentKind(raw));
  if (kindsResult.invalid.length > 0) {
    invalid.push({ param: usesLegacyKind ? 'job_type' : 'kind', values: kindsResult.invalid, allowed: KIND_VALUES });
  }

  const modesResult = pickNormalized(readAll(input, 'mode'), normalizeMode);
  if (modesResult.invalid.length > 0) {
    invalid.push({ param: 'mode', values: modesResult.invalid, allowed: MODE_VALUES });
  }

  const bandsResult = pickNormalized(readAll(input, 'band'), normalizeBand);
  if (bandsResult.invalid.length > 0) {
    invalid.push({ param: 'band', values: bandsResult.invalid, allowed: BAND_VALUES });
  }

  const countriesResult = pickNormalized(readAll(input, 'country'), normalizeCountryFilterValue);
  if (countriesResult.invalid.length > 0) {
    invalid.push({ param: 'country', values: countriesResult.invalid, allowed: ['ISO-3166 alpha-2', 'unknown'] });
  }

  const continentsResult = pickNormalized(readAll(input, 'continent'), normalizeContinent);
  if (continentsResult.invalid.length > 0) {
    invalid.push({ param: 'continent', values: continentsResult.invalid, allowed: CONTINENT_VALUES });
  }

  const rawSponsorship = readAll(input, 'sponsorship');
  const usesCanonicalSponsorship = rawSponsorship.length > 0;
  const rawSponsors = usesCanonicalSponsorship ? rawSponsorship : readAll(input, 'sponsor');
  const sponsorsResult = pickNormalized(rawSponsors, normalizeSponsor);
  if (sponsorsResult.invalid.length > 0) {
    invalid.push({
      param: usesCanonicalSponsorship ? 'sponsorship' : 'sponsor',
      values: sponsorsResult.invalid,
      allowed: SPONSOR_VALUES,
    });
  }

  const skillsResult = pickNormalized(readAll(input, 'skill'), normalizeSkillFilterValue);
  if (skillsResult.invalid.length > 0) {
    invalid.push({ param: 'skill', values: skillsResult.invalid, allowed: ['1..48 char skill token (e.g. python, c++, aws)'] });
  }

  const perksResult = pickNormalized(readAll(input, 'perk'), normalizePerk);
  if (perksResult.invalid.length > 0) {
    invalid.push({ param: 'perk', values: perksResult.invalid, allowed: PERK_VALUES });
  }

  const languagesResult = pickNormalized(readAll(input, 'lang'), normalizeLanguage);
  if (languagesResult.invalid.length > 0) {
    invalid.push({ param: 'lang', values: languagesResult.invalid, allowed: LANGUAGE_FILTER_VALUES });
  }

  const cohortsResult = pickNormalized(readAll(input, 'cohort'), normalizeCohort);
  if (cohortsResult.invalid.length > 0) {
    invalid.push({ param: 'cohort', values: cohortsResult.invalid, allowed: COHORT_FILTER_VALUES });
  }

  const salaryRaw = (readOne(input, 'salary') ?? '').trim();
  const salaryLower = salaryRaw.toLowerCase();
  const hasSalary = SALARY_TRUE_VALUES.has(salaryLower);
  if (salaryRaw && salaryRaw !== '全部' && !hasSalary && !SALARY_FALSE_VALUES.has(salaryLower)) {
    invalid.push({ param: 'salary', values: [salaryRaw], allowed: ['1', '0', 'true', 'false'] });
  }

  const salaryMinRaw = readOne(input, 'salary_min');
  const salaryMaxRaw = readOne(input, 'salary_max');
  const salaryMinParsed = parseSalaryBound(salaryMinRaw);
  const salaryMaxParsed = parseSalaryBound(salaryMaxRaw);
  if (salaryMinParsed.invalid) {
    invalid.push({ param: 'salary_min', values: [(salaryMinRaw ?? '').trim()], allowed: [`0..${MAX_SALARY_FILTER}`] });
  }
  if (salaryMaxParsed.invalid) {
    invalid.push({ param: 'salary_max', values: [(salaryMaxRaw ?? '').trim()], allowed: [`0..${MAX_SALARY_FILTER}`] });
  }
  let salaryMin = salaryMinParsed.value;
  let salaryMax = salaryMaxParsed.value;
  if (salaryMin !== null && salaryMax !== null && salaryMin > salaryMax) {
    invalid.push({
      param: 'salary_min',
      values: [`${salaryMin}>${salaryMax}`],
      allowed: ['salary_min <= salary_max'],
    });
    salaryMin = null;
    salaryMax = null;
  }

  const salaryIncludeEstRaw = (readOne(input, 'salary_include_est') ?? '').trim();
  const salaryIncludeEstLower = salaryIncludeEstRaw.toLowerCase();
  const salaryIncludeEst = SALARY_TRUE_VALUES.has(salaryIncludeEstLower);
  if (
    salaryIncludeEstRaw
    && salaryIncludeEstRaw !== '全部'
    && !salaryIncludeEst
    && !SALARY_FALSE_VALUES.has(salaryIncludeEstLower)
  ) {
    invalid.push({ param: 'salary_include_est', values: [salaryIncludeEstRaw], allowed: ['1', '0', 'true', 'false'] });
  }

  const postedRaw = (readOne(input, 'posted') ?? '').trim();
  const posted = !isAllSentinel(postedRaw) ? normalizePosted(postedRaw) : null;
  if (!isAllSentinel(postedRaw) && posted === null) {
    invalid.push({ param: 'posted', values: [postedRaw], allowed: POSTED_VALUES });
  }

  const sortRaw = (readOne(input, 'sort') ?? '').trim().toLowerCase();
  const sort = (SORT_VALUES as readonly string[]).includes(sortRaw) ? (sortRaw as JobSort) : 'relevance';

  return {
    filters: {
      q,
      functions: functionsResult.accepted,
      domains: domainsResult.accepted,
      tracks: tracksResult.accepted,
      kinds: kindsResult.accepted,
      modes: modesResult.accepted,
      bands: bandsResult.accepted,
      countries: countriesResult.accepted,
      continents: continentsResult.accepted,
      sponsors: sponsorsResult.accepted,
      skills: skillsResult.accepted.slice(0, 10),
      perks: perksResult.accepted,
      languages: languagesResult.accepted,
      cohorts: cohortsResult.accepted,
      hasSalary,
      salaryMin,
      salaryMax,
      salaryIncludeEst,
      posted,
      sort,
      page: clampInt(readOne(input, 'page'), 1, 1, 501),
      limit: clampInt(readOne(input, 'limit'), DEFAULT_LIMIT, 1, MAX_LIMIT),
    },
    invalid,
  };
}

export function parseJobFilters(input: QueryInput): JobFilters {
  return inspectJobFilterParams(input).filters;
}

/** Only non-default values are written, so shared links stay short and stable. */
export function serializeJobFilters(filters: JobFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.functions.length) params.set('function', filters.functions.join(','));
  if (filters.domains.length) params.set('domain', filters.domains.join(','));
  if (filters.tracks.length) params.set('track', filters.tracks.join(','));
  if (filters.kinds.length) params.set('kind', filters.kinds.join(','));
  if (filters.modes.length) params.set('mode', filters.modes.join(','));
  if (filters.bands.length) params.set('band', filters.bands.join(','));
  if (filters.countries.length) params.set('country', filters.countries.join(','));
  if (filters.continents.length) params.set('continent', filters.continents.join(','));
  if (filters.sponsors.length) params.set('sponsor', filters.sponsors.join(','));
  if (filters.skills.length) params.set('skill', filters.skills.join(','));
  if (filters.perks.length) params.set('perk', filters.perks.join(','));
  if (filters.languages.length) params.set('lang', filters.languages.join(','));
  if (filters.cohorts.length) params.set('cohort', filters.cohorts.join(','));
  if (filters.hasSalary) params.set('salary', '1');
  if (filters.salaryMin !== null) params.set('salary_min', String(filters.salaryMin));
  if (filters.salaryMax !== null) params.set('salary_max', String(filters.salaryMax));
  if (filters.salaryIncludeEst) params.set('salary_include_est', '1');
  if (filters.posted) params.set('posted', filters.posted);
  if (filters.sort !== 'relevance') params.set('sort', filters.sort);
  if (filters.page > 1) params.set('page', String(filters.page));
  if (filters.limit !== DEFAULT_LIMIT) params.set('limit', String(filters.limit));
  return params;
}

export function toggleValue<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export type FilterDescriptor =
  | { op: 'in'; column: string; values: string[] }
  | { op: 'overlaps'; column: string; values: string[] }
  | { op: 'contains'; column: string; values: string[] }
  | { op: 'is_null'; column: string }
  | { op: 'not_null'; column: string }
  | { op: 'in_or_null'; column: string; values: string[] }
  | { op: 'eq'; column: string; value: string | boolean }
  | { op: 'gte'; column: string; value: string | number }
  | { op: 'lte'; column: string; value: number }
  | { op: 'text'; columns: string[]; value: string };

export const POSTED_INTERVAL_MS: Record<PostedWindow, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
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
  const effectiveTracks = expandDomainsToTracks(filters.domains, filters.tracks);
  if (effectiveTracks.length) out.push({ op: 'overlaps', column: 'specialty_tags', values: effectiveTracks });
  if (filters.kinds.length) out.push({ op: 'in', column: 'employment_kind', values: filters.kinds });
  if (filters.modes.length) out.push({ op: 'in', column: 'workplace_mode', values: filters.modes });
  if (filters.bands.length) out.push({ op: 'in', column: 'experience_band', values: filters.bands });
  if (filters.countries.length) {
    const isoCodes = filters.countries.filter((code) => code !== 'unknown');
    const includeUnknown = filters.countries.includes('unknown');
    if (includeUnknown && isoCodes.length === 0) {
      out.push({ op: 'is_null', column: 'country_code' });
    } else if (includeUnknown && isoCodes.length > 0) {
      out.push({ op: 'in_or_null', column: 'country_code', values: isoCodes });
    } else {
      out.push({ op: 'in', column: 'country_code', values: isoCodes });
    }
  }
  if (filters.continents.length) out.push({ op: 'in', column: 'continent', values: filters.continents });
  if (filters.sponsors.length) {
    if (filters.sponsors.includes('explicit')) {
      out.push({ op: 'in', column: 'sponsorship', values: ['yes'] });
    } else if (filters.sponsors.includes('exclude_no')) {
      out.push({ op: 'in', column: 'sponsorship', values: ['yes', 'unknown'] });
    } else {
      out.push({ op: 'in', column: 'sponsorship', values: filters.sponsors });
    }
  }
  if (filters.skills.length) out.push({ op: 'overlaps', column: 'skill_tags', values: filters.skills });
  if (filters.perks.length) out.push({ op: 'contains', column: 'perk_tags', values: filters.perks });
  if (filters.languages.length) out.push({ op: 'overlaps', column: 'language_tags', values: filters.languages });
  if (filters.cohorts.length) out.push({ op: 'overlaps', column: 'cohort_tags', values: filters.cohorts });
  if (filters.hasSalary) out.push({ op: 'eq', column: 'has_salary', value: true });
  if (filters.salaryMin !== null || filters.salaryMax !== null) {
    const minCol = filters.salaryIncludeEst ? 'eff_salary_usd_min' : 'salary_usd_min';
    const maxCol = filters.salaryIncludeEst ? 'eff_salary_usd_max' : 'salary_usd_max';
    out.push({ op: 'not_null', column: minCol });
    if (filters.salaryMin !== null) out.push({ op: 'gte', column: maxCol, value: filters.salaryMin });
    if (filters.salaryMax !== null) out.push({ op: 'lte', column: minCol, value: filters.salaryMax });
  }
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
      // Order by actual normalized annual USD salary descending, with NULLs last.
      return { column: 'salary_usd_max', ascending: false, nullsFirst: false };
    default:
      return { column: 'posted_at', ascending: false, nullsFirst: false };
  }
}

export function hasActiveFilters(filters: JobFilters): boolean {
  return Boolean(
    filters.q ||
      filters.functions.length ||
      filters.domains.length ||
      filters.tracks.length ||
      filters.kinds.length ||
      filters.modes.length ||
      filters.bands.length ||
      filters.countries.length ||
      filters.continents.length ||
      filters.sponsors.length ||
      filters.skills.length ||
      filters.perks.length ||
      filters.languages.length ||
      filters.cohorts.length ||
      filters.hasSalary ||
      filters.salaryMin !== null ||
      filters.salaryMax !== null ||
      filters.posted,
  );
}
