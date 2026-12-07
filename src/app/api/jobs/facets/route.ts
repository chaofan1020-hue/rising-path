import { NextRequest, NextResponse } from 'next/server';

import { getSupabaseClient } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { BAND_VALUES, FUNCTION_VALUES, KIND_VALUES, MODE_VALUES, SPONSOR_VALUES } from '@/lib/job-filter-params';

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

export async function GET(request: NextRequest) {
  const denied = await requireJobAccess(request);
  if (denied) return denied;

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
