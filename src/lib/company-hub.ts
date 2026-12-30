/**
 * Company Careers Hub aggregation helpers (Stage U5-6).
 *
 * Pure, deterministic aggregation of company-level open-job facets (countries,
 * employment kinds, directions, remote/intern/newgrad counts) from real active
 * job rows. Zero LLM calls, zero fabricated metrics.
 */

import { readWorkModel } from './job-card-v2';

export interface CompanyFacetCount {
  code: string;
  count: number;
}

export interface CompanyJobStats {
  active_jobs: number;
  sampled_jobs: number;
  intern_jobs: number;
  newgrad_jobs: number;
  remote_jobs: number;
  countries: CompanyFacetCount[];
  kinds: CompanyFacetCount[];
  directions: CompanyFacetCount[];
}

export interface CompanyJobStatRow {
  country_code?: string | null;
  employment_kind?: string | null;
  workplace_mode?: string | null;
  workplace_type?: string | null;
  region?: string | null;
  direction_code?: string | null;
  direction?: string | null;
}

const KIND_ORDER: Record<string, number> = {
  '实习': 1,
  '校招': 2,
  '社招': 3,
  '合同': 4,
  '兼职': 5,
};

function sortedFacets(map: Map<string, number>, maxItems: number, customOrder?: Record<string, number>): CompanyFacetCount[] {
  return [...map.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      if (customOrder) {
        const oa = customOrder[a[0]] ?? 99;
        const ob = customOrder[b[0]] ?? 99;
        if (oa !== ob) return oa - ob;
      }
      return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0);
    })
    .slice(0, maxItems)
    .map(([code, count]) => ({ code, count }));
}

export function aggregateCompanyJobStats(
  rows: ReadonlyArray<CompanyJobStatRow>,
  exactActiveJobs?: number | null,
): CompanyJobStats {
  const countryMap = new Map<string, number>();
  const kindMap = new Map<string, number>();
  const dirMap = new Map<string, number>();
  let internJobs = 0;
  let newgradJobs = 0;
  let remoteJobs = 0;

  for (const row of rows) {
    const cc = typeof row.country_code === 'string' ? row.country_code.trim().toUpperCase() : '';
    if (cc && cc.length === 2) {
      countryMap.set(cc, (countryMap.get(cc) ?? 0) + 1);
    }

    const kind = typeof row.employment_kind === 'string' ? row.employment_kind.trim() : '';
    if (kind && kind !== 'unknown') {
      kindMap.set(kind, (kindMap.get(kind) ?? 0) + 1);
      if (kind === '实习') internJobs += 1;
      if (kind === '校招') newgradJobs += 1;
    }

    const rawMode = typeof row.workplace_mode === 'string' && row.workplace_mode.trim() && row.workplace_mode !== 'unknown'
      ? row.workplace_mode.trim().toLowerCase()
      : readWorkModel(row.workplace_type, row.region);
    if (rawMode === 'remote') remoteJobs += 1;

    const dir = (typeof row.direction_code === 'string' && row.direction_code.trim())
      || (typeof row.direction === 'string' && row.direction.trim())
      || '';
    if (dir && dir !== 'unknown') {
      dirMap.set(dir, (dirMap.get(dir) ?? 0) + 1);
    }
  }

  const sampled = rows.length;
  const active = typeof exactActiveJobs === 'number' && Number.isFinite(exactActiveJobs) && exactActiveJobs >= sampled
    ? Math.trunc(exactActiveJobs)
    : sampled;

  return {
    active_jobs: active,
    sampled_jobs: sampled,
    intern_jobs: internJobs,
    newgrad_jobs: newgradJobs,
    remote_jobs: remoteJobs,
    countries: sortedFacets(countryMap, 16),
    kinds: sortedFacets(kindMap, 8, KIND_ORDER),
    directions: sortedFacets(dirMap, 10),
  };
}
