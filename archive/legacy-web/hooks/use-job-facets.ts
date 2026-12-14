'use client';

/**
 * Reads the precomputed facet counts (migration 0173) so the filter UI can show
 * "Internship 13,362" instead of guessing or re-counting on every keystroke.
 *
 * The endpoint is global, not per-filter-combination: the number next to a value
 * answers "how many jobs exist with this attribute", which is what Jobright's
 * own filter panel shows. Requesting per-combination counts would mean a GROUP BY
 * per interaction (277 ms each before 0173, still tens of ms after).
 */

import { useEffect, useState } from 'react';

import { apiFetch } from '@/lib/api-client';

export type FacetDimension =
  | 'employment_kind'
  | 'workplace_mode'
  | 'experience_band'
  | 'sponsorship'
  | 'has_salary'
  | 'country'
  | 'job_function';

export type FacetValue = { value: string; jobs: number };

export type JobFacets = {
  dimensions: Partial<Record<FacetDimension, FacetValue[]>>;
  total: number;
  refreshedAt: string | null;
};

type FacetResponse = {
  dimensions?: Record<string, FacetValue[]>;
  total?: number;
  generated_at?: string | null;
  refreshed_at?: string | null;
  unavailable?: boolean;
};

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { at: number; data: JobFacets } | null = null;

function normalize(payload: FacetResponse): JobFacets | null {
  if (payload.unavailable || !payload.dimensions) return null;
  return {
    dimensions: payload.dimensions as JobFacets['dimensions'],
    total: typeof payload.total === 'number' ? payload.total : 0,
    refreshedAt: payload.generated_at ?? payload.refreshed_at ?? null,
  };
}

/**
 * Counts for one dimension, keyed by value, or `null` when counts are not
 * available — the callers pass that straight through to a `count?: number`
 * prop, and the UI renders no badge rather than a wrong one.
 */
export function facetCountMap(facets: JobFacets | null, dimension: FacetDimension): Record<string, number> | null {
  const values = facets?.dimensions[dimension];
  if (!values || values.length === 0) return null;
  const map: Record<string, number> = {};
  for (const entry of values) map[entry.value] = entry.jobs;
  return map;
}

/**
 * `has_salary` comes back as 'true'/'false' strings; the UI wants a single
 * "has salary" toggle whose count is the `true` bucket.
 */
export function facetCount(facets: JobFacets | null, dimension: FacetDimension, value: string): number | null {
  const map = facetCountMap(facets, dimension);
  return map ? (map[value] ?? 0) : null;
}

export function clearJobFacetsCache() {
  cache = null;
}

export function useJobFacets(options: { enabled?: boolean } = {}): JobFacets | null {
  const enabled = options.enabled !== false;
  const [facets, setFacets] = useState<JobFacets | null>(() => {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
    return null;
  });

  useEffect(() => {
    if (!enabled) return;
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
      setFacets(cache.data);
      return;
    }
    let cancelled = false;
    apiFetch('/api/jobs/facets', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: FacetResponse | null) => {
        if (cancelled || !payload) return;
        const next = normalize(payload);
        if (!next) return;
        cache = { at: Date.now(), data: next };
        setFacets(next);
      })
      // Counts are decoration: a failure must leave the filters working with no
      // badges, never surface an error to the user.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return facets;
}
