/**
 * Default listing readiness gate (J2-1).
 *
 * Ensures freshly ingested rows with empty descriptions (`needs_detail`) do not
 * occupy the top of the default browsing feed while background detail fetchers
 * are still catching up. Operates strictly at page/cushion level in TypeScript so
 * PostgREST never incurs an unindexed `description != ''` scan over 535k rows.
 *
 * Rollback: set `JOBS_READY_FIRST_GATE=false`.
 */

import { isDisplayableJobDescription } from './job-content';
import { demoteAggregatorsEnabled, isKnownAggregatorOrSpamCompany } from './job-aggregator-filter';

export const READY_FIRST_GATE_FLAG = 'JOBS_READY_FIRST_GATE';
export const READY_FIRST_FIRST_PAGE_CUSHION = 15;
const MIN_READY_PLAIN_CHARS = 40;

export function readyFirstGateEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[READY_FIRST_GATE_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

function plainDescriptionLength(value: unknown): number {
  if (typeof value !== 'string') return 0;
  return value.replace(/<[^>]{0,500}>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

function hasStructuredContent(structured: unknown): boolean {
  if (!structured || typeof structured !== 'object' || Array.isArray(structured)) return false;
  const record = structured as Record<string, unknown>;
  const llm = record.llm;
  if (llm && typeof llm === 'object' && !Array.isArray(llm)) {
    const summary = (llm as Record<string, unknown>).summary;
    if (typeof summary === 'string' && summary.trim().length > 0) return true;
  }
  const sections = record.sections;
  if (sections && typeof sections === 'object' && !Array.isArray(sections)) {
    return Object.values(sections).some(
      (items) => Array.isArray(items) && items.some((item) => typeof item === 'string' && item.trim().length > 0),
    );
  }
  return false;
}

/**
 * 2 = displayable description + structured sections or LLM summary,
 * 1 = displayable description (>=40 plain chars) awaiting structuring,
 * 0 = missing/empty/junk description (`needs_detail`).
 */
export function jobReadinessTier(row: {
  description?: unknown;
  requirements_structured?: unknown;
}): 0 | 1 | 2 {
  if (!isDisplayableJobDescription(row.description)) return 0;
  if (plainDescriptionLength(row.description) < MIN_READY_PLAIN_CHARS) return 0;
  return hasStructuredContent(row.requirements_structured) ? 2 : 1;
}

/**
 * Stable tier partition: Tier 2 before Tier 1 before Tier 0, preserving exact
 * relative order within each tier.
 *
 * `T` is deliberately unconstrained: constraining it to the probe shape makes
 * TypeScript infer the constraint (not the caller's row type) for callers whose
 * rows carry an index signature, which poisoned downstream property access in
 * `/api/jobs`. The cast below is the only place that needs the probe fields.
 */
export function demoteIncompleteJobs<T>(
  rows: readonly T[],
  env: Record<string, string | undefined> = process.env,
): T[] {
  const demoteAgg = demoteAggregatorsEnabled(env);
  const directTier2: T[] = [];
  const directTier1: T[] = [];
  const aggReady: T[] = [];
  const tier0: T[] = [];
  for (const row of rows) {
    const probe = row as unknown as {
      company?: string | null;
      description?: unknown;
      requirements_structured?: unknown;
    };
    const tier = jobReadinessTier(probe);
    if (tier === 0) {
      tier0.push(row);
      continue;
    }
    if (demoteAgg && isKnownAggregatorOrSpamCompany(probe.company)) {
      aggReady.push(row);
      continue;
    }
    if (tier === 2) directTier2.push(row);
    else directTier1.push(row);
  }
  return [...directTier2, ...directTier1, ...aggReady, ...tier0];
}

export function shouldApplyReadyFirstGate(params: {
  status: string;
  search: string;
  company: string;
  exactCompaniesCount: number;
  sort: string;
  offset: number;
  env?: Record<string, string | undefined>;
}): boolean {
  if (!readyFirstGateEnabled(params.env)) return false;
  if (params.status === 'closed' || params.status === 'all') return false;
  if (params.search || params.company || params.exactCompaniesCount > 0) return false;
  if (params.sort === 'salary') return false;
  return true;
}
