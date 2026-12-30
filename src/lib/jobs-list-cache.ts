/**
 * Stale-while-revalidate cache for the public job listing (GET /api/jobs).
 *
 * The listing is the new site's first-screen bottleneck: the same unfiltered
 * page (`?page=1&limit=100&summary=1`) measured 4.2-15.9 s locally, and every
 * visitor paid that cost again. The payload is public catalogue data — the
 * route adds no per-user fields (favorites / applied ids are merged by the
 * client from separate endpoints), so one normalized query result can be
 * served to everybody.
 *
 * A plain TTL cache was not enough: the payload stayed useful for seconds, but
 * *recomputing it after expiry* still cost 18-41 s whenever the database or the
 * gateway was slow, and every unlucky visitor blocked for that whole time. So
 * an entry has two lifetimes:
 *
 *   - `freshUntil` (default 60 s, `JOBS_LIST_CACHE_TTL_MS`): served as a plain
 *     hit, no database work at all.
 *   - `staleUntil` (default 300 s after the fresh window,
 *     `JOBS_LIST_CACHE_STALE_MS`): the old payload is served *immediately*
 *     while exactly one refresh runs in the background. This is the window
 *     that removes the 18-41 s stall; the worst case becomes "first screen is
 *     up to a few minutes old" instead of "first screen does not load".
 *
 * Once `staleUntil` has passed the entry is dropped and the next request takes
 * the old blocking path (load once, share with the concurrent burst).
 *
 * Guards that keep the cache from becoming a liability:
 *   - single-flight per key: a burst of N requests for one key (fresh miss or
 *     stale refresh) costs one load instead of N;
 *   - at most `JOBS_LIST_CACHE_MAX_BACKGROUND_REFRESHES` (5) refreshes run at
 *     the same time per process, so a slow database is not hammered by one
 *     refresh per cached key;
 *   - bounded size: at most 200 keys are retained; entries past `staleUntil`
 *     are pruned first, then the least recently stored are dropped.
 *
 * Failures are never cached: a rejected loader removes the in-flight entry, and
 * a failed *background* refresh leaves the stale entry in place (it stays
 * servable until `staleUntil`) instead of turning the request into a 500.
 *
 * Note the cache is per process. Several workers/instances each keep their own
 * copy, so the effective staleness is per instance and bounded by
 * `freshUntil + staleUntil` on each of them.
 */

export const JOBS_LIST_CACHE_MAX_ENTRIES = 400;
/** Fresh window: hits younger than this need no database work (default 120 s). */
export const JOBS_LIST_CACHE_DEFAULT_TTL_MS = 120_000;
/** Extra window after the fresh window during which the old payload is served (default 10 min). */
export const JOBS_LIST_CACHE_DEFAULT_STALE_MS = 600_000;
/** Concurrent background refreshes allowed per process. */
export const JOBS_LIST_CACHE_MAX_BACKGROUND_REFRESHES = 5;
const KEY_VERSION = 'v1';

/**
 * Query parameters whose value list is comma-separated in the URL (see
 * `parseJobFilters`): splitting, trimming and sorting them is semantics
 * preserving, because the route turns them into `in (...)` predicates.
 */
const COMMA_LIST_KEYS = new Set([
  'country',
  'continent',
  'kind',
  'job_type',
  'function',
  'domain',
  'track',
  'mode',
  'band',
  'direction_code',
  'skill',
  'perk',
  'lang',
  'cohort',
]);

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
  'status',
  'region_scope',
  'summary',
  'lite',
  'company',
  'diverse',
  'limit',
  'offset',
  'page',
  'sort',
  'salary',
  'salary_min',
  'salary_max',
  'salary_include_est',
  'posted',
  'fold',
] as const;

type Entry = {
  value: unknown;
  storedAt: number;
  freshUntil: number;
  /** `freshUntil` plus the stale window; after this the payload is unusable. */
  staleUntil: number;
};

type LoadOutcome =
  | { ok: true; value: unknown }
  | { ok: false; error: unknown };

type InflightLoad = {
  promise: Promise<LoadOutcome>;
  /** A background refresh is not awaited by any request. */
  background: boolean;
};

const entries = new Map<string, Entry>();
const inflight = new Map<string, InflightLoad>();
let backgroundRefreshes = 0;

export type JobsListCacheStatus = 'hit' | 'stale' | 'miss';

export type JobsListCacheLookup<T> = {
  value: T;
  status: JobsListCacheStatus;
  /** True when this request joined another request's in-flight load. */
  coalesced: boolean;
  /** Age of the served entry in ms (`hit` and `stale` only). */
  ageMs?: number;
  /**
   * `stale` only: true when this lookup started the one background refresh for
   * the key. False when a refresh was already running or the concurrency cap
   * was reached.
   */
  revalidating?: boolean;
};

export type JobsListCacheStats = {
  hits: number;
  /** Requests served from the stale window (payload returned, refresh running). */
  stales: number;
  misses: number;
  /** Requests that shared another request's in-flight load (a subset of misses). */
  coalesced: number;
  stores: number;
  evictions: number;
  /** Loader rejections; never stored. */
  failures: number;
  refreshesStarted: number;
  refreshesCompleted: number;
  /** Background refresh rejections; the stale entry is kept. */
  refreshesFailed: number;
  /** Stale requests that found no refresh slot (per-key or concurrency cap). */
  refreshesSkipped: number;
  entries: number;
  inflight: number;
};

const stats: JobsListCacheStats = {
  hits: 0,
  stales: 0,
  misses: 0,
  coalesced: 0,
  stores: 0,
  evictions: 0,
  failures: 0,
  refreshesStarted: 0,
  refreshesCompleted: 0,
  refreshesFailed: 0,
  refreshesSkipped: 0,
  entries: 0,
  inflight: 0,
};

/**
 * Fresh window in milliseconds. `JOBS_LIST_CACHE_TTL_MS` overrides the 60 s
 * default; an unparsable or negative value falls back to the default. `0`
 * disables storing new results (and therefore stale serving too), which is
 * handy as an operational kill switch.
 */
export function jobsListCacheTtlMs(): number {
  const raw = process.env.JOBS_LIST_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === '') return JOBS_LIST_CACHE_DEFAULT_TTL_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return JOBS_LIST_CACHE_DEFAULT_TTL_MS;
  return Math.floor(parsed);
}

/**
 * Stale window in milliseconds, measured from the end of the fresh window.
 * `JOBS_LIST_CACHE_STALE_MS` overrides the 5 min default; an unparsable or
 * negative value falls back to the default. `0` turns stale serving off, which
 * restores the old "expired entries block" behaviour.
 */
export function jobsListCacheStaleMs(): number {
  const raw = process.env.JOBS_LIST_CACHE_STALE_MS;
  if (raw === undefined || raw.trim() === '') return JOBS_LIST_CACHE_DEFAULT_STALE_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return JOBS_LIST_CACHE_DEFAULT_STALE_MS;
  return Math.floor(parsed);
}

export function jobsListCacheStatsSnapshot(): JobsListCacheStats {
  return { ...stats, entries: entries.size, inflight: inflight.size };
}

/** Test helper: drop every entry, in-flight load and counter. */
export function resetJobsListCacheForTests(): void {
  entries.clear();
  inflight.clear();
  backgroundRefreshes = 0;
  stats.hits = 0;
  stats.stales = 0;
  stats.misses = 0;
  stats.coalesced = 0;
  stats.stores = 0;
  stats.evictions = 0;
  stats.failures = 0;
  stats.refreshesStarted = 0;
  stats.refreshesCompleted = 0;
  stats.refreshesFailed = 0;
  stats.refreshesSkipped = 0;
}

function normalizeCommaList(key: string, values: string[]): string[] {
  const out = new Set<string>();
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // Match the route: country codes are upper-case (except `unknown`),
      // continents/modes/bands/functions are lower-case.
      if (key === 'country') {
        out.add(trimmed.toLowerCase() === 'unknown' ? 'unknown' : trimmed.toUpperCase());
      } else if (
        key === 'continent'
        || key === 'mode'
        || key === 'band'
        || key === 'function'
        || key === 'domain'
        || key === 'track'
        || key === 'direction_code'
        || key === 'skill'
        || key === 'perk'
        || key === 'lang'
        || key === 'cohort'
      ) {
        out.add(trimmed.toLowerCase());
      } else {
        out.add(trimmed);
      }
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
 *
 * The stale window reuses the same key/version: an entry's payload does not
 * depend on which lifetime phase a reader is in, so no key change is needed.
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

  // Subdivision picks (`?state=CA:alberta`): the route drops blank values and
  // the "全部" sentinel before filtering, and the OR group is order-insensitive,
  // so the key sorts and de-duplicates them the same way.
  const states = [...new Set(
    params.getAll('state')
      .map((value) => value.trim())
      .filter((value) => value && value !== '全部'),
  )].sort();
  if (states.length > 0) pairs.push(['state', states]);

  for (const key of SCALAR_KEYS) {
    const value = (params.get(key) ?? '').trim();
    if (value) pairs.push([key, [value]]);
  }

  // Aliases: `q` wins over `search`, `sponsorship` over `sponsor`; both feed the
  // same predicate in the route. `全部` means "no filter" for sponsorship.
  const search = (params.get('q') || params.get('search') || '').trim();
  if (search) pairs.push(['q', [search]]);

  const rawSponsorship = params.getAll('sponsorship').length > 0
    ? params.getAll('sponsorship')
    : params.getAll('sponsor');
  const sponsorships = normalizeCommaList('sponsorship', rawSponsorship)
    .filter((value) => value !== '全部')
    .map((value) => value.toLowerCase());
  if (sponsorships.length > 0) pairs.push(['sponsorship', [...new Set(sponsorships)].sort()]);

  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `${KEY_VERSION}|${JSON.stringify(pairs)}`;
}

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (entry.staleUntil <= now) {
      entries.delete(key);
      stats.evictions += 1;
    }
  }
}

function store(key: string, value: unknown, ttl: number, staleMs: number): void {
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
  const freshUntil = now + ttl;
  entries.set(key, {
    value,
    storedAt: now,
    freshUntil,
    staleUntil: freshUntil + staleMs,
  });
  stats.stores += 1;
}

/**
 * Register one load for `key` and return its promise. Every outcome is captured
 * as a value so the promise itself never rejects; the caller decides whether a
 * failure is request-local (throw) or absorbed (background refresh).
 *
 * The loader starts one microtask after registration: that lets
 * `inflight.set(key, ...)` happen first even if the loader returns synchronously,
 * so the entry is always removed by this load's own `finally`.
 */
function trackLoad(
  key: string,
  background: boolean,
  loader: () => Promise<unknown>,
  isCacheable: (value: unknown) => boolean,
  ttl: number,
  staleMs: number,
): Promise<LoadOutcome> {
  const promise = (async (): Promise<LoadOutcome> => {
    await Promise.resolve();
    try {
      const value = await loader();
      if (ttl > 0 && isCacheable(value)) store(key, value, ttl, staleMs);
      if (background) stats.refreshesCompleted += 1;
      return { ok: true, value };
    } catch (error) {
      stats.failures += 1;
      if (background) stats.refreshesFailed += 1;
      return { ok: false, error };
    } finally {
      inflight.delete(key);
      if (background) backgroundRefreshes -= 1;
    }
  })();
  if (background) backgroundRefreshes += 1;
  inflight.set(key, { promise, background });
  return promise;
}

/**
 * Kick off the one background refresh for a stale key. Returns false when a
 * refresh is already running or the concurrency cap has been reached; the
 * caller still serves the stale payload, it just does not start anything.
 */
function startBackgroundRefresh<T>(
  key: string,
  loader: () => Promise<T>,
  isCacheable: (value: T) => boolean,
  ttl: number,
  staleMs: number,
): boolean {
  if (inflight.has(key)) {
    stats.refreshesSkipped += 1;
    return false;
  }
  if (backgroundRefreshes >= JOBS_LIST_CACHE_MAX_BACKGROUND_REFRESHES) {
    // A slow database is not made worse by a burst of page-shaped queries;
    // the entry stays servable until `staleUntil` and the next stale request
    // after a slot frees up starts the refresh.
    stats.refreshesSkipped += 1;
    return false;
  }
  stats.refreshesStarted += 1;
  trackLoad(key, true, loader as () => Promise<unknown>, isCacheable as (value: unknown) => boolean, ttl, staleMs);
  return true;
}

/**
 * Serve `key` from the cache, join an in-flight load for the same key, or run
 * `loader` exactly once for the concurrent burst.
 *
 * Three outcomes:
 *   - `hit`: inside the fresh window, returned without using the loader;
 *   - `stale`: past the fresh window but inside the stale window; the previous
 *     payload is returned immediately and one background refresh is started
 *     (`revalidating`), so the caller never waits for the slow database;
 *   - `miss`: nothing usable cached (or stale window exhausted); the loader
 *     runs (or is awaited from a concurrent request) and the request blocks,
 *     exactly like the previous TTL-only behaviour.
 *
 * `isCacheable` lets the caller veto storage of results that are not a
 * successful listing payload (validation errors, timeouts). Such results are
 * still returned to the caller and to anyone who joined the same load, they
 * just never become a cache entry — and a vetoed background refresh leaves the
 * stale entry untouched instead of replacing it.
 */
export async function getJobsListCached<T>(
  key: string,
  loader: () => Promise<T>,
  isCacheable: (value: T) => boolean = () => true,
): Promise<JobsListCacheLookup<T>> {
  const ttl = jobsListCacheTtlMs();
  const staleMs = jobsListCacheStaleMs();
  const now = Date.now();

  if (ttl > 0) {
    const cached = entries.get(key);
    if (cached && cached.freshUntil > now) {
      stats.hits += 1;
      return { value: cached.value as T, status: 'hit', coalesced: false, ageMs: now - cached.storedAt };
    }
    if (cached && cached.staleUntil > now) {
      stats.stales += 1;
      const revalidating = startBackgroundRefresh(key, loader, isCacheable, ttl, staleMs);
      return {
        value: cached.value as T,
        status: 'stale',
        coalesced: false,
        ageMs: now - cached.storedAt,
        revalidating,
      };
    }
    if (cached) {
      // Past the stale window (or the stale window is disabled): the payload is
      // no longer trustworthy, so the next request has to wait for a fresh one.
      entries.delete(key);
      stats.evictions += 1;
    }
  }

  const pending = inflight.get(key);
  if (pending) {
    stats.misses += 1;
    stats.coalesced += 1;
    const outcome = await pending.promise;
    if (!outcome.ok) throw outcome.error;
    return { value: outcome.value as T, status: 'miss', coalesced: true };
  }

  stats.misses += 1;
  const outcome = await trackLoad(
    key,
    false,
    loader as () => Promise<unknown>,
    isCacheable as (value: unknown) => boolean,
    ttl,
    staleMs,
  );
  if (!outcome.ok) throw outcome.error;
  return { value: outcome.value as T, status: 'miss', coalesced: false };
}
