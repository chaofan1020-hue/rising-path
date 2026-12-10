/**
 * Complete-batch 2-round missing-from-source delisting planner & executor (J3-1).
 *
 * When a full company ATS crawl completes cleanly (`batchComplete: true`) and
 * passes a mass-drop circuit breaker, jobs absent for two consecutive rounds
 * separated by at least 1 hour are safely transitioned to closed (`is_active:
 * false, is_closed: true`), while jobs seen again have their miss counter reset.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { jobWriteTable } from './job-write-source';

export const DEFAULT_MISSING_ROUNDS_TO_CLOSE = 2;
export const DEFAULT_MIN_MISSING_GAP_MS = 60 * 60 * 1000;
export const DEFAULT_CIRCUIT_BREAKER_MIN_RATIO = 0.5;
export const DEFAULT_CIRCUIT_BREAKER_MIN_ACTIVE = 20;

export interface ActiveBatchJob {
  id: number;
  external_job_id: string;
  missing_feed_checks?: number | null;
  missing_from_feed_at?: string | null;
}

export interface CompanyBatchDelistInput {
  company: string;
  sourceSystem: string;
  batchComplete: boolean;
  activeJobs: readonly ActiveBatchJob[];
  seenExternalIds: Iterable<string>;
  now?: string;
  minRoundsToClose?: number;
  minGapMs?: number;
  minRatio?: number;
  minActiveForCircuitBreaker?: number;
}

export interface BatchResetItem {
  id: number;
  external_job_id: string;
}

export interface BatchWarnItem {
  id: number;
  external_job_id: string;
  missing_feed_checks: number;
  missing_from_feed_at: string;
}

export interface BatchCloseItem {
  id: number;
  external_job_id: string;
  missing_feed_checks: number;
  missing_from_feed_at: string;
}

export type BatchAbortReason = 'incomplete_batch' | 'circuit_breaker_drop_too_large';

export interface CompanyBatchDelistPlan {
  company: string;
  sourceSystem: string;
  allowed: boolean;
  abort_reason?: BatchAbortReason;
  now: string;
  toReset: BatchResetItem[];
  toWarn: BatchWarnItem[];
  toClose: BatchCloseItem[];
}

export interface ApplyBatchDelistResult {
  allowed: boolean;
  abort_reason?: BatchAbortReason;
  dry_run: boolean;
  reset: number;
  warned: number;
  closed: number;
  facets_refreshed: boolean;
}

function normalizeId(value: unknown): string {
  return String(value ?? '').trim();
}

export function planCompanyBatchDelist(
  input: CompanyBatchDelistInput,
): CompanyBatchDelistPlan {
  const now = input.now ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  const minRoundsToClose = Math.max(1, input.minRoundsToClose ?? DEFAULT_MISSING_ROUNDS_TO_CLOSE);
  const minGapMs = Math.max(0, input.minGapMs ?? DEFAULT_MIN_MISSING_GAP_MS);
  const minRatio = input.minRatio ?? DEFAULT_CIRCUIT_BREAKER_MIN_RATIO;
  const minActive = input.minActiveForCircuitBreaker ?? DEFAULT_CIRCUIT_BREAKER_MIN_ACTIVE;

  if (!input.batchComplete) {
    return {
      company: input.company,
      sourceSystem: input.sourceSystem,
      allowed: false,
      abort_reason: 'incomplete_batch',
      now,
      toReset: [],
      toWarn: [],
      toClose: [],
    };
  }

  const seenSet = new Set<string>();
  for (const rawId of input.seenExternalIds) {
    const clean = normalizeId(rawId);
    if (clean) seenSet.add(clean);
  }

  if (
    input.activeJobs.length >= minActive
    && seenSet.size / input.activeJobs.length < minRatio
  ) {
    return {
      company: input.company,
      sourceSystem: input.sourceSystem,
      allowed: false,
      abort_reason: 'circuit_breaker_drop_too_large',
      now,
      toReset: [],
      toWarn: [],
      toClose: [],
    };
  }

  const toReset: BatchResetItem[] = [];
  const toWarn: BatchWarnItem[] = [];
  const toClose: BatchCloseItem[] = [];

  for (const job of input.activeJobs) {
    const extId = normalizeId(job.external_job_id);
    if (!extId) continue;
    const prevChecks = Number.isFinite(Number(job.missing_feed_checks))
      ? Math.max(0, Math.floor(Number(job.missing_feed_checks)))
      : 0;
    const prevMissingAt = typeof job.missing_from_feed_at === 'string' && job.missing_from_feed_at.trim()
      ? job.missing_from_feed_at.trim()
      : null;

    if (seenSet.has(extId)) {
      if (prevChecks > 0 || prevMissingAt !== null) {
        toReset.push({ id: job.id, external_job_id: extId });
      }
      continue;
    }

    const nextChecks = prevChecks + 1;
    const firstMissingAt = prevMissingAt ?? now;
    if (nextChecks < minRoundsToClose) {
      toWarn.push({
        id: job.id,
        external_job_id: extId,
        missing_feed_checks: nextChecks,
        missing_from_feed_at: firstMissingAt,
      });
      continue;
    }

    const firstMissingMs = Date.parse(firstMissingAt);
    const gapElapsed = Number.isFinite(nowMs) && Number.isFinite(firstMissingMs)
      ? nowMs - firstMissingMs
      : 0;
    if (gapElapsed < minGapMs) {
      toWarn.push({
        id: job.id,
        external_job_id: extId,
        missing_feed_checks: nextChecks,
        missing_from_feed_at: firstMissingAt,
      });
      continue;
    }

    toClose.push({
      id: job.id,
      external_job_id: extId,
      missing_feed_checks: nextChecks,
      missing_from_feed_at: firstMissingAt,
    });
  }

  return {
    company: input.company,
    sourceSystem: input.sourceSystem,
    allowed: true,
    now,
    toReset,
    toWarn,
    toClose,
  };
}

export async function applyCompanyBatchDelist(
  client: Pick<SupabaseClient, 'from' | 'rpc'>,
  plan: CompanyBatchDelistPlan,
  options: { dryRun?: boolean; now?: string } = {},
): Promise<ApplyBatchDelistResult> {
  const dryRun = options.dryRun !== false;
  if (!plan.allowed) {
    return {
      allowed: false,
      abort_reason: plan.abort_reason,
      dry_run: dryRun,
      reset: 0,
      warned: 0,
      closed: 0,
      facets_refreshed: false,
    };
  }
  if (dryRun) {
    return {
      allowed: true,
      dry_run: true,
      reset: plan.toReset.length,
      warned: plan.toWarn.length,
      closed: plan.toClose.length,
      facets_refreshed: false,
    };
  }

  const now = options.now ?? plan.now;
  let reset = 0;
  let warned = 0;
  let closed = 0;

  if (plan.toReset.length > 0) {
    const ids = plan.toReset.map((item) => item.id);
    const { error } = await client
      .from('job_sync_records')
      .update({ missing_feed_checks: 0, missing_from_feed_at: null, updated_at: now })
      .in('job_id', ids);
    if (error) throw new Error(`重置批次未见计数失败: ${error.message}`);
    reset = ids.length;
  }

  for (const item of plan.toWarn) {
    const { error } = await client
      .from('job_sync_records')
      .update({
        missing_feed_checks: item.missing_feed_checks,
        missing_from_feed_at: item.missing_from_feed_at,
        updated_at: now,
      })
      .eq('job_id', item.id);
    if (error) throw new Error(`记录批次未见告警失败: ${error.message}`);
    warned += 1;
  }

  for (const item of plan.toClose) {
    const { error: jobErr } = await client
      .from(jobWriteTable())
      .update({ is_active: false, is_closed: true, updated_at: now })
      .eq('id', item.id)
      .eq('is_active', true);
    if (jobErr) throw new Error(`关闭批次失踪岗位失败: ${jobErr.message}`);

    const { error: recErr } = await client
      .from('job_sync_records')
      .update({
        missing_feed_checks: item.missing_feed_checks,
        missing_from_feed_at: item.missing_from_feed_at,
        availability_status: 'closed',
        updated_at: now,
      })
      .eq('job_id', item.id);
    if (recErr) throw new Error(`更新批次下架记录失败: ${recErr.message}`);
    closed += 1;
  }

  let facetsRefreshed = false;
  if (closed > 0) {
    try {
      const { error: facetError } = await client.rpc('refresh_job_facets');
      if (facetError) {
        console.warn('applyCompanyBatchDelist refresh_job_facets warning:', facetError.message);
      } else {
        facetsRefreshed = true;
      }
    } catch (error) {
      console.warn('applyCompanyBatchDelist refresh_job_facets exception:', error instanceof Error ? error.message : error);
    }
  }

  return {
    allowed: true,
    dry_run: false,
    reset,
    warned,
    closed,
    facets_refreshed: facetsRefreshed,
  };
}
