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
  EMPTY_JOB_FILTERS,
  type EmploymentKind,
  type JobFilters,
  type SponsorSignal,
  parseJobFilters,
  serializeJobFilters,
} from './job-filter-params';

/** Every key this module owns. `search` is the legacy alias of `q`, and
 * `job_type` is the legacy alias of `kind` (kept readable for one release, then
 * rewritten to `kind` so old share links stop carrying two spellings). */
export const MANAGED_PARAMS = [
  'q',
  'search',
  'function',
  'kind',
  'job_type',
  'mode',
  'band',
  'country',
  'continent',
  'sponsor',
  'salary',
  'posted',
  'sort',
  'page',
  'limit',
] as const;

export type BrowseState = {
  q: string;
  functions: string[];
  kinds: string[];
  sponsors: string[];
  countries: string[];
  continents: string[];
  page: number;
};

export const EMPTY_BROWSE_STATE: BrowseState = {
  q: '',
  functions: [],
  kinds: [],
  sponsors: [],
  countries: [],
  continents: [],
  page: 0,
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
    kinds: filters.kinds,
    sponsors: filters.sponsors,
    countries: filters.countries,
    continents: filters.continents,
    page: filters.page,
  };
}

/**
 * Component state -> filters. Dimensions the page does not expose yet keep their
 * contract defaults, so a future control only has to fill in its own field.
 */
export function browseStateToFilters(state: BrowseState, base: JobFilters = EMPTY_JOB_FILTERS): JobFilters {
  return {
    ...base,
    q: state.q.trim(),
    functions: state.functions as JobFilters['functions'],
    kinds: state.kinds as EmploymentKind[],
    sponsors: state.sponsors as SponsorSignal[],
    countries: state.countries,
    continents: state.continents,
    page: state.page,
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
