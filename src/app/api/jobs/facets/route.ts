import { NextRequest, NextResponse } from 'next/server';

import { getSupabaseClient } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { enforceGuestJobRateLimit, isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { BAND_VALUES, DOMAIN_VALUES, FUNCTION_VALUES, KIND_VALUES, MODE_VALUES, SPONSOR_VALUES, TRACK_VALUES } from '@/lib/job-filter-params';
import { DIRECTION_CODES } from '@/lib/job-direction';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * Filter counts for the job list.
 *
 * Counting the active catalogue per request costs ~290ms / 139k buffers
 * (measured 2026-12-04, see docs/job-filter-logic.md), so the counts are
 * precomputed by `refresh_job_facets()` after each sync and this endpoint only
 * reads them. Missing table / missing function degrades to `unavailable` so a
 * deploy cannot outrun migration 0173 — same pattern as /api/jobs/filters.
 */
const CACHE_TTL_MS = 5 * 60 * 1000;

type FacetRow = { dimension: string; value: string; jobs: number };

export type FacetDimension = { value: string; jobs: number };

export type JobFacets = {
  dimensions: Record<string, FacetDimension[]>;
  total: number;
  generated_at: string;
  unavailable?: boolean;
};

let cached: { at: number; payload: JobFacets } | null = null;

// Display order matters: the rail must not reorder itself between refreshes.
const ORDER: Record<string, readonly string[]> = {
  employment_kind: KIND_VALUES,
  workplace_mode: MODE_VALUES,
  experience_band: BAND_VALUES,
  sponsorship: SPONSOR_VALUES,
  job_function: FUNCTION_VALUES,
  direction_code: DIRECTION_CODES,
  specialty_domain: DOMAIN_VALUES,
  specialty_track: TRACK_VALUES,
};

function sortValues(dimension: string, rows: FacetRow[]): FacetDimension[] {
  const order = ORDER[dimension];
  return rows
    .map((row) => ({ value: row.value, jobs: Number(row.jobs) || 0 }))
    .sort((a, b) => {
      if (order) {
        const ai = order.indexOf(a.value);
        const bi = order.indexOf(b.value);
        if (ai !== bi) {
          if (ai === -1) return 1;
          if (bi === -1) return -1;
          return ai - bi;
        }
      }
      return b.jobs - a.jobs || a.value.localeCompare(b.value);
    });
}

function isMissingStructure(error: { code?: string; message?: string }): boolean {
  return (
    error.code === 'PGRST202' ||
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    error.code === '42883' ||
    /could not find the (function|table)|does not exist/i.test(error.message ?? '')
  );
}

/**
 * Live `employment_kind` counts (T1).
 *
 * `job_facet_counts` is refreshed by a sync hook that stopped updating on
 * 2026-12-04; the kind counts are the one dimension the P0 acceptance compares
 * with the listing total, so they cannot be served from that stale table. The
 * migration provides `get_job_employment_kind_counts()` (one GROUP BY, ~300 ms).
 * Before the migration reaches an environment, fall back to six exact head
 * counts against the view — slower but still correct. The endpoint caches for
 * five minutes, so this runs at most once per cache window.
 */
async function loadLiveEmploymentKindCounts(
  client: ReturnType<typeof getSupabaseClient>,
): Promise<FacetDimension[] | null> {
  const rpc = await client.rpc('get_job_employment_kind_counts');
  if (!rpc.error && Array.isArray(rpc.data) && rpc.data.length > 0) {
    const rows = (rpc.data as Array<{ code: string; jobs: number | string }>).map((row) => ({
      dimension: 'employment_kind',
      value: row.code,
      jobs: Number(row.jobs) || 0,
    }));
    return sortValues('employment_kind', rows);
  }

  const results = await Promise.all(KIND_VALUES.map(async (value) => {
    const { count, error } = await client
      .from('jobs_search_v1')
      .select('id', { count: 'exact', head: true })
      .eq('employment_kind', value);
    return error ? null : { dimension: 'employment_kind', value, jobs: typeof count === 'number' ? count : 0 };
  }));
  if (results.some((row) => row === null)) return null;
  return sortValues('employment_kind', results as FacetRow[]);
}

export async function GET(request: NextRequest) {
  const denied = await requireJobAccess(request);
  if (denied) {
    if (!isGuestJobBrowseEnabled()) return denied;
    const limited = await enforceGuestJobRateLimit(request, 'facets');
    if (limited) return limited;
  }

  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return NextResponse.json(cached.payload, { headers: { 'Cache-Control': 'private, max-age=300' } });
  }

  const client = getSupabaseClient();
  const { data, error } = await client
    .from('job_facet_counts')
    .select('dimension,value,jobs')
    .order('dimension', { ascending: true })
    .order('jobs', { ascending: false });

  if (error) {
    if (isMissingStructure(error)) {
      return NextResponse.json(
        { dimensions: {}, total: 0, generated_at: new Date().toISOString(), unavailable: true } satisfies JobFacets,
        { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
      );
    }
    console.error('Error reading job facet counts:', error);
    return NextResponse.json({ error: '读取筛选项计数失败' }, { status: 500 });
  }

  const rows = (data ?? []) as FacetRow[];
  const grouped: Record<string, FacetRow[]> = {};
  for (const row of rows) {
    (grouped[row.dimension] ??= []).push(row);
  }
  const dimensions: Record<string, FacetDimension[]> = {};
  for (const [dimension, dimensionRows] of Object.entries(grouped)) {
    dimensions[dimension] = sortValues(dimension, dimensionRows);
  }

  // T1: replace the stale precomputed kind bucket with live counts (or keep it
  // when every live path is unavailable — showing no badge beats a wrong one).
  const liveKindCounts = await loadLiveEmploymentKindCounts(client);
  if (liveKindCounts) {
    dimensions.employment_kind = liveKindCounts;
  }

  // Every dimension partitions the same catalogue, so any complete dimension
  // sums to the total. Summing (rather than taking the max) matters: the max was
  // the largest single kind, which understated the catalogue by ~40%.
  const total = (dimensions.employment_kind ?? []).reduce((sum, entry) => sum + entry.jobs, 0);

  const payload: JobFacets = {
    dimensions,
    total,
    generated_at: new Date().toISOString(),
  };
  cached = { at: Date.now(), payload };

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, max-age=300' } });
}
