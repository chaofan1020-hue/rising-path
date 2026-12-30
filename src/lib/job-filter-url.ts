/**
 * URL <-> browse state for the job list.
 *
 * The job list is statically rendered and reads its query string in an effect
 * (see the `company` deep link in `/jobs`), so this module stays framework-free:
 * it converts between component state and a query string, and the caller decides
 * when to call `history.replaceState`.
 *
 * Only the contract keys from job-filter-params are managed here. Anything else
 * already on the URL (`company`, experiment flags, …) is preserved verbatim, so
 * writing filters never silently drops someone else's parameter.
 */

import {
  DEFAULT_LIMIT,
  EMPTY_JOB_FILTERS,
  type EmploymentKind,
  type ExperienceBand,
  type JobFilters,
  type JobSort,
  type PostedWindow,
  type SponsorSignal,
  type WorkplaceMode,
  parseJobFilters,
  serializeJobFilters,
} from './job-filter-params';

/** Every key this module owns. `search` is the legacy alias of `q`,
 * `job_type` is the legacy alias of `kind`, and `sponsorship` is the alias
 * of `sponsor` (kept readable and rewritten to canonical keys). */
export const MANAGED_PARAMS = [
  'q',
  'search',
  'function',
  'domain',
  'track',
  'skill',
  'kind',
  'job_type',
  'mode',
  'band',
  'country',
  'continent',
  'sponsor',
  'sponsorship',
  'salary',
  'salary_min',
  'salary_max',
  'posted',
  'sort',
  'page',
  'limit',
] as const;

export type BrowseState = {
  q: string;
  functions: string[];
  domains?: string[];
  tracks?: string[];
  skills?: string[];
  kinds: string[];
  modes: string[];
  bands: string[];
  sponsors: string[];
  countries: string[];
  continents: string[];
  hasSalary: boolean;
  posted: PostedWindow | null;
  sort: JobSort;
  limit: number;
  page: number;
};

export type BrowseStateInput = Omit<
  BrowseState,
  'modes' | 'bands' | 'hasSalary' | 'posted' | 'sort' | 'limit'
> &
  Partial<Pick<BrowseState, 'modes' | 'bands' | 'hasSalary' | 'posted' | 'sort' | 'limit'>>;

export const EMPTY_BROWSE_STATE: BrowseState = {
  q: '',
  functions: [],
  kinds: [],
  modes: [],
  bands: [],
  sponsors: [],
  countries: [],
  continents: [],
  hasSalary: false,
  posted: null,
  sort: 'relevance',
  limit: DEFAULT_LIMIT,
  page: 1,
};

type QueryInput = string | URLSearchParams;

function toParams(input: QueryInput): URLSearchParams {
  return typeof input === 'string' ? new URLSearchParams(input) : input;
}

/** Seeds the page's own state from the URL. */
export function readBrowseState(input: QueryInput): BrowseState {
  const filters = parseJobFilters(toParams(input));
  return {
    q: filters.q,
    functions: filters.functions,
    ...(filters.domains.length ? { domains: filters.domains } : {}),
    ...(filters.tracks.length ? { tracks: filters.tracks } : {}),
    ...(filters.skills.length ? { skills: filters.skills } : {}),
    kinds: filters.kinds,
    modes: filters.modes,
    bands: filters.bands,
    sponsors: filters.sponsors,
    countries: filters.countries,
    continents: filters.continents,
    hasSalary: filters.hasSalary,
    posted: filters.posted,
    sort: filters.sort,
    limit: filters.limit,
    page: filters.page,
  };
}

/**
 * Component state -> filters. Missing optional dimensions keep their defaults
 * from `base` so simpler callers still compose cleanly without dropping URL state.
 */
export function browseStateToFilters(state: BrowseStateInput, base: JobFilters = EMPTY_JOB_FILTERS): JobFilters {
  return {
    ...base,
    q: state.q.trim(),
    functions: state.functions as JobFilters['functions'],
    domains: (state.domains ?? base.domains) as JobFilters['domains'],
    tracks: (state.tracks ?? base.tracks) as JobFilters['tracks'],
    skills: state.skills ?? base.skills,
    kinds: state.kinds as EmploymentKind[],
    modes: (state.modes ?? base.modes) as WorkplaceMode[],
    bands: (state.bands ?? base.bands) as ExperienceBand[],
    sponsors: state.sponsors as SponsorSignal[],
    countries: state.countries,
    continents: state.continents,
    hasSalary: state.hasSalary ?? base.hasSalary,
    posted: state.posted ?? base.posted,
    sort: state.sort ?? base.sort,
    limit: state.limit ?? base.limit,
    page: Math.max(1, state.page),
  };
}

/**
 * Filters -> query string, preserving unmanaged parameters. Empty defaults are
 * omitted (serializeJobFilters), so "no filters" is an empty string and the URL
 * stays clean enough to paste into a chat.
 */
export function buildBrowseSearch(filters: JobFilters, current: QueryInput = ''): string {
  const next = new URLSearchParams(toParams(current));
  for (const key of MANAGED_PARAMS) next.delete(key);
  serializeJobFilters(filters).forEach((value, key) => next.set(key, value));
  return next.toString();
}

/** `?a=1&b=2` and `b=2&a=1` are the same state; compare canonical forms. */
function normalizeSearch(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const sorted = [...params.entries()].sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1));
  return new URLSearchParams(sorted).toString();
}

/**
 * True when the URL already describes this state — lets the caller skip a write
 * instead of pushing an identical entry on every keystroke.
 */
export function browseSearchMatches(search: string, filters: JobFilters): boolean {
  return normalizeSearch(buildBrowseSearch(filters, search)) === normalizeSearch(search);
}

export function buildBrowseUrl(pathname: string, filters: JobFilters, current: QueryInput = ''): string {
  const search = buildBrowseSearch(filters, current);
  return search ? `${pathname}?${search}` : pathname;
}
