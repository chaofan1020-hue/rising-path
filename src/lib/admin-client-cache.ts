'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface CacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
}

const memoryStore = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<() => void>>();
const revalidateListeners = new Map<string, Set<() => void>>();

function notifyKey(key: string): void {
  const subs = listeners.get(key);
  if (!subs) return;
  for (const fn of subs) fn();
}

function notifyRevalidate(prefix?: string): void {
  for (const [key, subs] of revalidateListeners.entries()) {
    if (!prefix || key.startsWith(prefix)) {
      for (const fn of subs) fn();
    }
  }
}

export function peekAdminCache<T>(url: string): CacheEntry<T> | null {
  return (memoryStore.get(url) as CacheEntry<T> | undefined) ?? null;
}

export function writeAdminCache<T>(url: string, data: T): void {
  memoryStore.set(url, { data, fetchedAt: Date.now() });
  notifyKey(url);
}

export function invalidateAdminCache(prefix?: string): void {
  if (!prefix) {
    memoryStore.clear();
    notifyRevalidate();
    return;
  }
  for (const key of [...memoryStore.keys()]) {
    if (key.startsWith(prefix)) {
      memoryStore.delete(key);
    }
  }
  notifyRevalidate(prefix);
}

export async function fetchAdminJson<T>(
  url: string,
  options: { force?: boolean; staleMs?: number } = {},
): Promise<T> {
  const staleMs = options.staleMs ?? 25_000;
  const cached = peekAdminCache<T>(url);
  if (!options.force && cached && Date.now() - cached.fetchedAt < staleMs) {
    return cached.data;
  }

  const existing = inflightRequests.get(url) as Promise<T> | undefined;
  if (existing && !options.force) {
    return existing;
  }

  const task = (async (): Promise<T> => {
    const res = await fetch(url, { credentials: 'same-origin' });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        (typeof json?.error === 'string' ? json.error : json?.error?.message) ||
        `请求失败 (${res.status})`;
      throw new Error(msg);
    }
    writeAdminCache(url, json as T);
    return json as T;
  })();

  inflightRequests.set(url, task);
  try {
    return await task;
  } finally {
    if (inflightRequests.get(url) === task) {
      inflightRequests.delete(url);
    }
  }
}

export function prefetchAdminUrl(url: string, staleMs = 30_000): void {
  if (!url) return;
  const cached = peekAdminCache(url);
  if (cached && Date.now() - cached.fetchedAt < staleMs) return;
  void fetchAdminJson(url, { staleMs }).catch(() => {
    // Silent background prefetch
  });
}

export interface UseAdminQueryResult<T> {
  data: T | null;
  initialLoading: boolean;
  refreshing: boolean;
  error: string;
  reload: (force?: boolean) => Promise<void>;
  mutate: (updater: T | ((prev: T | null) => T)) => void;
}

/**
 * Stale-While-Revalidate hook for instant 0ms tab/view switching.
 * When a URL has been visited before, `data` is populated synchronously on the
 * very first render frame (no skeleton flash!), while stale entries refresh
 * quietly in the background.
 */
export function useAdminQuery<T>(
  url: string | null,
  options: { staleMs?: number; enabled?: boolean } = {},
): UseAdminQueryResult<T> {
  const enabled = options.enabled !== false && Boolean(url);
  const staleMs = options.staleMs ?? 25_000;

  const [data, setData] = useState<T | null>(() =>
    url && enabled ? (peekAdminCache<T>(url)?.data ?? null) : null,
  );
  const [fetching, setFetching] = useState<boolean>(() =>
    Boolean(url && enabled && !peekAdminCache<T>(url)),
  );
  const [error, setError] = useState('');
  const latestUrlRef = useRef(url);
  latestUrlRef.current = url;

  const load = useCallback(
    async (force = false) => {
      if (!url || !enabled) return;
      const targetUrl = url;
      const warm = peekAdminCache<T>(targetUrl);
      if (warm) {
        setData(warm.data);
        if (!force && Date.now() - warm.fetchedAt < staleMs) {
          setFetching(false);
          return;
        }
      }
      setFetching(true);
      setError('');
      try {
        const fresh = await fetchAdminJson<T>(targetUrl, { force, staleMs });
        if (latestUrlRef.current === targetUrl) {
          setData(fresh);
        }
      } catch (err) {
        if (latestUrlRef.current === targetUrl) {
          setError(err instanceof Error ? err.message : '数据读取失败');
        }
      } finally {
        if (latestUrlRef.current === targetUrl) {
          setFetching(false);
        }
      }
    },
    [enabled, staleMs, url],
  );

  useEffect(() => {
    if (!url || !enabled) {
      setFetching(false);
      return;
    }
    const warm = peekAdminCache<T>(url);
    if (warm) {
      setData(warm.data);
    } else {
      setData(null);
    }
    void load(false);

    const onCacheUpdate = () => {
      const updated = peekAdminCache<T>(url);
      if (updated && latestUrlRef.current === url) {
        setData(updated.data);
      }
    };
    const set = listeners.get(url) ?? new Set<() => void>();
    set.add(onCacheUpdate);
    listeners.set(url, set);

    const onRevalidate = () => {
      if (latestUrlRef.current === url) {
        void load(true);
      }
    };
    const rSet = revalidateListeners.get(url) ?? new Set<() => void>();
    rSet.add(onRevalidate);
    revalidateListeners.set(url, rSet);

    return () => {
      set.delete(onCacheUpdate);
      if (set.size === 0) listeners.delete(url);
      rSet.delete(onRevalidate);
      if (rSet.size === 0) revalidateListeners.delete(url);
    };
  }, [enabled, load, url]);

  const mutate = useCallback(
    (updater: T | ((prev: T | null) => T)) => {
      setData((prev) => {
        const next = typeof updater === 'function' ? (updater as (p: T | null) => T)(prev) : updater;
        if (url) writeAdminCache(url, next);
        return next;
      });
    },
    [url],
  );

  return {
    data,
    initialLoading: fetching && data === null,
    refreshing: fetching && data !== null,
    error,
    reload: load,
    mutate,
  };
}
