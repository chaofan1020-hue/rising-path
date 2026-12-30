import { jobsListCacheStaleMs, jobsListCacheTtlMs } from '@/lib/jobs-list-cache';

/**
 * Consistent multi-page company diversification pool (Stage U8-16).
 *
 * Why a segmented pool instead of per-page independent diversification:
 *   1. Previously, `applyQualityDiversity` only ran for `offset === 0`. Page 2+
 *      fell back to raw `company_tier_rank, effective_posted_at` order where a
 *      single batch-synced employer (e.g. Santander, Gartner, Bank of America)
 *      often occupied 15–20 out of 20 rows.
 *   2. Diversifying each page independently around `offset..offset+240` would
 *      cause severe cross-page duplicates and skipped rows.
 *   3. Grouping pages into deterministic 1,000-row blocks (50 pages of 20 rows:
 *      Block 0 = offsets 0..999, Block 1 = offsets 1000..1999) and interleaving
 *      companies page-by-page inside each block guarantees:
 *        - Zero duplicate rows across pages within a block
 *        - At most `maxPerCompanyPerPage` (2) rows per company on every page
 *          whenever enough distinct employers exist in the block
 *        - Near-instant (<5ms) page 2..50 turns from the shared block cache
 */

// Keep block size strictly below PostgREST's default `db-max-rows` (1,000) so
// `.range(blockStart, blockStart + DIVERSE_POOL_BLOCK_SIZE)` can return 801
// rows and unambiguously distinguish "more rows exist" from "exact end of list".
export const DIVERSE_POOL_BLOCK_SIZE = 800;
export const DIVERSE_POOL_MAX_OFFSET = 2_000;
export const DIVERSE_POOL_UI_PAGE_SIZE = 20;
const DIVERSE_POOL_CACHE_MAX = 32;

export function buildDiversityPoolKey(searchParams: URLSearchParams, blockIndex: number): string {
  const clone = new URLSearchParams(searchParams);
  clone.delete('offset');
  clone.delete('page');
  clone.delete('limit');
  const entries = [...clone.entries()].sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1),
  );
  return `dpool:v1:b${blockIndex}|${JSON.stringify(entries)}`;
}

/**
 * Reorders `rows` into consecutive pages of `pageSize` so that:
 *   - Every row appears exactly once (zero loss, zero duplication).
 *   - Each page prioritizes distinct companies first (1 row per company), then
 *     a second pass up to `maxPerCompanyPerPage` (default 2) before overflowing.
 *   - The starting cursor advances across pages so the same top companies do not
 *     monopolize the top slot of every single page while still preserving
 *     quality + recency preference within each company's bucket.
 *   - When a narrow filter has fewer distinct companies than needed to fill a
 *     page under the strict cap, remaining buckets are interleaved round-robin
 *     so jobs from the same company still avoid clumping consecutively.
 */
export function interleavePagesByCompany<T extends { company?: string | null }>(
  rows: readonly T[],
  pageSize = DIVERSE_POOL_UI_PAGE_SIZE,
  maxPerCompanyPerPage = 2,
): T[] {
  if (rows.length <= 1) return [...rows];
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const cap = Math.max(1, Math.floor(maxPerCompanyPerPage));

  const buckets = new Map<string, T[]>();
  const companyOrder: string[] = [];
  for (const row of rows) {
    const key = String(row.company ?? '').trim().toLowerCase() || '__unknown__';
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
      companyOrder.push(key);
    }
    list.push(row);
  }

  if (companyOrder.length <= 1) return [...rows];

  const out: T[] = [];
  let remaining = rows.length;
  let activeCompanies = companyOrder.slice();
  let startCursor = 0;

  while (remaining > 0 && activeCompanies.length > 0) {
    const targetCount = Math.min(safePageSize, remaining);
    const page: T[] = [];
    const perPageCount = new Map<string, number>();

    // Pass 1..cap: take at most 1 row per company per round so 20+ distinct
    // companies yield 20 distinct companies on the page (1 each), and 10..19
    // companies interleave cleanly with at most `cap` (2) per page.
    let nextCursor = startCursor;
    for (let round = 0; round < cap && page.length < targetCount; round += 1) {
      const len = activeCompanies.length;
      if (len === 0) break;
      const offsetCursor = round === 0 ? startCursor % len : startCursor % len;
      let tookAny = false;
      for (let i = 0; i < len && page.length < targetCount; i += 1) {
        const idx = (offsetCursor + i) % len;
        const key = activeCompanies[idx];
        const bucket = buckets.get(key);
        if (!bucket || bucket.length === 0) continue;
        const used = perPageCount.get(key) ?? 0;
        if (used >= cap) continue;
        page.push(bucket.shift()!);
        perPageCount.set(key, used + 1);
        remaining -= 1;
        tookAny = true;
        if (round === 0) nextCursor = (idx + 1) % len;
      }
      if (!tookAny) break;
    }

    // Overflow fallback when fewer distinct employers remain than needed to fill
    // this page under `cap`: keep interleaving round-robin instead of clumping.
    while (page.length < targetCount && remaining > 0) {
      let tookAny = false;
      for (let i = 0; i < activeCompanies.length && page.length < targetCount; i += 1) {
        const key = activeCompanies[i];
        const bucket = buckets.get(key);
        if (!bucket || bucket.length === 0) continue;
        page.push(bucket.shift()!);
        remaining -= 1;
        tookAny = true;
      }
      if (!tookAny) break;
    }

    out.push(...page);

    // Compact exhausted companies and preserve round-robin fairness for the next page.
    const nextActive: string[] = [];
    let mappedCursor = 0;
    for (let i = 0; i < activeCompanies.length; i += 1) {
      const key = activeCompanies[i];
      const bucket = buckets.get(key);
      if (bucket && bucket.length > 0) {
        if (i < nextCursor) mappedCursor += 1;
        nextActive.push(key);
      }
    }
    activeCompanies = nextActive;
    startCursor = activeCompanies.length > 0 ? mappedCursor % activeCompanies.length : 0;
  }

  return out;
}

/**
 * Counts how many distinct companies appear in a raw window and returns the
 * top saturated companies when a single batch-synced employer dominates the
 * block, so the route can pull one lightweight supplemental slice.
 */
export function findDominantCompaniesInBlock<T extends { company?: string | null }>(
  rows: readonly T[],
  minDistinctCompanies = 12,
  dominanceThreshold = 15,
): string[] {
  const counts = new Map<string, { display: string; count: number }>();
  for (const row of rows) {
    const display = String(row.company ?? '').trim();
    if (!display) continue;
    const key = display.toLowerCase();
    const cur = counts.get(key);
    if (cur) cur.count += 1;
    else counts.set(key, { display, count: 1 });
  }
  if (counts.size >= minDistinctCompanies) return [];
  return [...counts.values()]
    .filter((entry) => entry.count >= dominanceThreshold)
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)
    .map((entry) => entry.display);
}

type PoolCacheEntry<T> = {
  value: T;
  freshUntil: number;
  staleUntil: number;
};

const poolEntries = new Map<string, PoolCacheEntry<unknown>>();
const poolInflight = new Map<string, Promise<unknown>>();

export function resetDiversityPoolCacheForTests(): void {
  poolEntries.clear();
  poolInflight.clear();
}

export async function getDiversifiedPoolCached<T>(
  key: string,
  loader: () => Promise<T>,
  isCacheable: (value: T) => boolean = () => true,
): Promise<T> {
  const ttl = jobsListCacheTtlMs();
  const staleMs = Math.min(jobsListCacheStaleMs(), 300_000);
  const now = Date.now();

  if (ttl > 0) {
    const hit = poolEntries.get(key);
    if (hit && hit.freshUntil > now) return hit.value as T;
    if (hit && hit.staleUntil > now) {
      if (!poolInflight.has(key)) {
        const bg = (async () => {
          try {
            const fresh = await loader();
            if (isCacheable(fresh)) storePool(key, fresh, ttl, staleMs);
            return fresh;
          } finally {
            poolInflight.delete(key);
          }
        })();
        poolInflight.set(key, bg);
        bg.catch(() => {});
      }
      return hit.value as T;
    }
    if (hit) poolEntries.delete(key);
  }

  const pending = poolInflight.get(key);
  if (pending) return (await pending) as T;

  const promise = (async () => {
    try {
      const value = await loader();
      if (ttl > 0 && isCacheable(value)) storePool(key, value, ttl, staleMs);
      return value;
    } finally {
      poolInflight.delete(key);
    }
  })();
  poolInflight.set(key, promise);
  return (await promise) as T;
}

function storePool(key: string, value: unknown, ttl: number, staleMs: number): void {
  if (poolEntries.has(key)) poolEntries.delete(key);
  const now = Date.now();
  while (poolEntries.size >= DIVERSE_POOL_CACHE_MAX) {
    const oldest = poolEntries.keys().next();
    if (oldest.done) break;
    poolEntries.delete(oldest.value);
  }
  poolEntries.set(key, {
    value,
    freshUntil: now + ttl,
    staleUntil: now + ttl + staleMs,
  });
}
