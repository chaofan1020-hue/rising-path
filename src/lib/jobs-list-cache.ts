/**
 * Short-lived, process-local cache for the public job listing (GET /api/jobs).
 *
 * The listing is the new site's first-screen bottleneck: the same unfiltered
 * page (`?page=1&limit=100&summary=1`) measured 4.2-15.9 s locally, and every
 * visitor paid that cost again. The payload is public catalogue data — the
 * route adds no per-user fields (favorites / applied ids are merged by the
 * client from separate endpoints), so one normalized query result can be
 * served to everybody for a few seconds.
 *
 * Two guards keep the cache from becoming a liability:
 *   - single-flight: concurrent requests for one key share one in-flight load,
 *     so a burst of N requests costs one query instead of N;
 *   - bounded size: at most 200 keys are retained; expired entries are pruned
 *     first, then the oldest are dropped.
 *
 * Failures are never cached: the in-flight entry is removed when the loader
 * rejects, so the next request retries instead of pinning an error for 15 s.
 *
 * Note the cache is per process. Several workers/instances each keep their own
 * copy, so the effective staleness is `JOBS_LIST_CACHE_TTL_MS` per instance.
 */

export const JOBS_LIST_CACHE_MAX_ENTRIES = 200;
export const JOBS_LIST_CACHE_DEFAULT_TTL_MS = 15_000;
const KEY_VERSION = 'v1';

/**
 * Query parameters whose value list is comma-separated in the URL (see
 * `parseJobFilters`): splitting, trimming and sorting them is semantics
 * preserving, because the route turns them into `in (...)` predicates.
 */
const COMMA_LIST_KEYS = new Set(['country', 'continent', 'kind', 'function', 'mode', 'band']);

/**
 * Parameters that may repeat (`?region=美国&region=英国`) and whose order is not
 * part of the meaning. Values are kept verbatim: region and company names can
 * contain commas ("San Francisco, CA", "Goldman Sachs, Inc."), so they must
 * never be split.
 */
const MULTI_KEYS = new Set(['region', 'direction', 'company_exact']);

/**
 * Single-value parameters the route reads with `searchParams.get()`, i.e. the
 * first occurrence is the one that matters. Empty values behave like an absent
 * parameter for every one of them, so they are dropped from the key.
 */
const SCALAR_KEYS = [
  'audience',
  'job_type',
  'status',
  'region_scope',
  'summary',
  'company',
  'diverse',
  'limit',
  'offset',
  'page',
  'sort',
  'salary',
  'posted',
] as const;

type Entry = {
  value: unknown;
  expiresAt: number;
  storedAt: number;
};

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

export type JobsListCacheStatus = 'hit' | 'miss';

export type JobsListCacheLookup<T> = {
  value: T;
  status: JobsListCacheStatus;
  /** True when this request joined another request's in-flight load. */
  coalesced: boolean;
};

export type JobsListCacheStats = {
  hits: number;
  misses: number;
  /** Requests that shared another request's in-flight load (a subset of misses). */
  coalesced: number;
  stores: number;
  evictions: number;
  /** Loader rejections; never stored. */
  failures: number;
  entries: number;
  inflight: number;
};

const stats: JobsListCacheStats = {
  hits: 0,
  misses: 0,
  coalesced: 0,
  stores: 0,
  evictions: 0,
  failures: 0,
  entries: 0,
  inflight: 0,
};

/**
 * TTL in milliseconds. `JOBS_LIST_CACHE_TTL_MS` overrides the 15 s default; an
 * unparsable or negative value falls back to the default. `0` disables storing
 * new results (coalescing still applies to a concurrent burst) which is handy
 * as an operational kill switch.
 */
export function jobsListCacheTtlMs(): number {
  const raw = process.env.JOBS_LIST_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === '') return JOBS_LIST_CACHE_DEFAULT_TTL_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return JOBS_LIST_CACHE_DEFAULT_TTL_MS;
  return Math.floor(parsed);
}

export function jobsListCacheStatsSnapshot(): JobsListCacheStats {
  return { ...stats, entries: entries.size, inflight: inflight.size };
}

/** Test helper: drop every entry, in-flight load and counter. */
export function resetJobsListCacheForTests(): void {
  entries.clear();
  inflight.clear();
  stats.hits = 0;
  stats.misses = 0;
  stats.coalesced = 0;
  stats.stores = 0;
  stats.evictions = 0;
  stats.failures = 0;
}

function normalizeCommaList(key: string, values: string[]): string[] {
  const out = new Set<string>();
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // Match the route: country codes are upper-case, continents lower-case.
      if (key === 'country') out.add(trimmed.toUpperCase());
      else if (key === 'continent') out.add(trimmed.toLowerCase());
      else out.add(trimmed);
    }
  }
  return [...out].sort();
}

/**
 * Canonical cache key for one listing request.
 *
 * Only parameters the route actually reads are part of the key, which keeps
 * unrelated telemetry/cache-busting parameters from splitting the cache. The
 * `sponsorship`/`sponsor` and `q`/`search` aliases collapse to the value the
 * route would use, multi-value parameters are sorted (their order does not
 * change the result set) and empty scalar values behave like absent ones,
 * exactly as they do in the route.
 */
export function buildJobsListCacheKey(params: URLSearchParams): string {
  const pairs: Array<[string, string[]]> = [];

  for (const key of MULTI_KEYS) {
    const values = [...new Set(params.getAll(key))].sort();
    if (values.length > 0) pairs.push([key, values]);
  }

  for (const key of COMMA_LIST_KEYS) {
    const raw = params.getAll(key);
    if (raw.length === 0) continue;
    const values = normalizeCommaList(key, raw);
    if (values.length > 0) pairs.push([key, values]);
  }

  for (const key of SCALAR_KEYS) {
    const value = (params.get(key) ?? '').trim();
    if (value) pairs.push([key, [value]]);
  }

  // Aliases: `q` wins over `search`, `sponsorship` over `sponsor`; both feed the
  // same predicate in the route. `全部` means "no filter" for sponsorship.
  const search = (params.get('q') || params.get('search') || '').trim();
  if (search) pairs.push(['q', [search]]);

  const sponsorship = (params.get('sponsorship') || params.get('sponsor') || '').trim();
  if (sponsorship && sponsorship !== '全部') pairs.push(['sponsorship', [sponsorship.toLowerCase()]]);

  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `${KEY_VERSION}|${JSON.stringify(pairs)}`;
}

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) {
      entries.delete(key);
      stats.evictions += 1;
    }
  }
}

function store(key: string, value: unknown, expiresAt: number): void {
  // Re-insert so Map iteration order stays "least recently stored first".
  if (entries.has(key)) entries.delete(key);
  const now = Date.now();
  if (entries.size >= JOBS_LIST_CACHE_MAX_ENTRIES) {
    prune(now);
    // Still full: drop the oldest entries until there is room for this one.
    while (entries.size >= JOBS_LIST_CACHE_MAX_ENTRIES) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
      stats.evictions += 1;
    }
  }
  entries.set(key, { value, expiresAt, storedAt: now });
  stats.stores += 1;
}

/**
 * Serve `key` from the cache, join an in-flight load for the same key, or run
 * `loader` exactly once for the concurrent burst.
 *
 * `isCacheable` lets the caller veto storage of results that are not a
 * successful listing payload (validation errors, timeouts). Such results are
 * still returned to the caller and to anyone who joined the same load, they
 * just never become a cache entry.
 */
export async function getJobsListCached<T>(
  key: string,
  loader: () => Promise<T>,
  isCacheable: (value: T) => boolean = () => true,
): Promise<JobsListCacheLookup<T>> {
  const ttl = jobsListCacheTtlMs();
  const now = Date.now();

  if (ttl > 0) {
    const cached = entries.get(key);
    if (cached && cached.expiresAt > now) {
      stats.hits += 1;
      return { value: cached.value as T, status: 'hit', coalesced: false };
    }
    if (cached) {
      entries.delete(key);
      stats.evictions += 1;
    }
  }

  const pending = inflight.get(key);
  if (pending) {
    stats.misses += 1;
    stats.coalesced += 1;
    return { value: (await pending) as T, status: 'miss', coalesced: true };
  }

  stats.misses += 1;
  const load = (async () => {
    try {
      const value = await loader();
      if (ttl > 0 && isCacheable(value)) store(key, value, Date.now() + ttl);
      return value;
    } catch (error) {
      stats.failures += 1;
      throw error;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, load);

  return { value: await load, status: 'miss', coalesced: false };
}
