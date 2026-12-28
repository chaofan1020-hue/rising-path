import { maintainJobLifecycle } from '@/lib/job-maintenance';
import {
  getIncrementalSyncPolicy,
  releaseActiveJobFeedLeases,
  runJobFeedSync,
} from '@/lib/job-feed-orchestrator';
import { runOfficialDetailsCycle } from '@/lib/official-details-worker';
import { runJobSyncFailureCycle } from '@/lib/job-sync-failure-worker';
import { refreshUpstreamCompanySnapshots } from '@/lib/job-source-telemetry';
import { runHistoricalFieldReviewCycle } from '@/lib/job-historical-field-review-worker';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { recoverStaleJobSyncRuns } from '@/lib/job-sync-dashboard';
import { runJobTtlCycle } from '@/lib/job-ttl-worker';
import { runJobLlmEnrichmentCycle } from '@/lib/job-llm-worker';
import { runGreenhouseDescriptionEnrichmentCycle } from '@/lib/job-greenhouse-enrichment-worker';
import { runCompanyEnrichmentCycle } from '@/lib/company-enrichment-worker';

const DEFAULT_SYNC_INTERVAL_MINUTES = 10;
const DEFAULT_OFFICIAL_DETAILS_INTERVAL_MINUTES = 2;
const DEFAULT_START_DELAY_SECONDS = 15;
const DEFAULT_TTL_INTERVAL_HOURS = 6;
const DEFAULT_COMPANY_ENRICH_INTERVAL_HOURS = 24;
const MAX_INCREMENTAL_CATCHUP_CYCLES = 8;

let started = false;
let shuttingDown = false;
let running = false;
let officialRunning = false;
let timer: NodeJS.Timeout | null = null;
let officialTimer: NodeJS.Timeout | null = null;
let historicalRunning = false;
let historicalTimer: NodeJS.Timeout | null = null;
let ttlRunning = false;
let ttlTimer: NodeJS.Timeout | null = null;
let companyEnrichRunning = false;
let companyEnrichTimer: NodeJS.Timeout | null = null;
const startupTimers: NodeJS.Timeout[] = [];

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function feedConfigured(): boolean {
  return Boolean(process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY);
}

async function runCycle(): Promise<void> {
  if (running || shuttingDown) return;
  running = true;

  let feedUpserted = 0;
  let feedClosed = 0;
  let facetsRefreshedMs = 0;
  let failuresRetried = 0;
  let ghDescEnriched = 0;
  let ghDescFailed = 0;
  let llmV2Written = 0;
  let llmV2Failed = 0;
  let lifecycleClosed = 0;

  try {
    await recoverStaleJobSyncRuns(getSupabaseClient());
  } catch (error) {
    console.error('[Job Worker] stale run recovery failed:', error instanceof Error ? error.message : error);
  }

  try {
    if (feedConfigured()) {
      // Incremental updates are the freshness path. Always run them first so a
      // long reconciliation can never starve newly changed jobs. A page/time
      // budget stop is not a failure; continue immediately instead of waiting
      // for the next 10-minute interval while a large Amazon/Apple dump is still
      // sitting on the feed cursor.
      for (let catchUpCycle = 0; catchUpCycle <= MAX_INCREMENTAL_CATCHUP_CYCLES; catchUpCycle += 1) {
        if (shuttingDown) break;
        const incremental = await runJobFeedSync({
          mode: 'incremental',
          maxPages: getIncrementalSyncPolicy().maxPages,
        });
        feedUpserted += incremental.upserted;
        feedClosed += incremental.closed;
        if (incremental.facets_refreshed_ms) facetsRefreshedMs = incremental.facets_refreshed_ms;
        console.info('[Job Worker] incremental sync completed', {
          pages: incremental.pages,
          completed: incremental.completed,
          received: incremental.received,
          upserted: incremental.upserted,
          closed: incremental.closed,
          skipped: incremental.skipped,
          skipped_by_reason: incremental.skipped_by_reason,
          failed: incremental.failed,
          row_failures: incremental.row_failures,
          fatal_failures: incremental.fatal_failures,
          write_batches: incremental.write_batches,
          write_batch_failures: incremental.write_batch_failures,
          write_fallback_rows: incremental.write_fallback_rows,
          write_duration_ms: incremental.write_duration_ms,
          duration_ms: incremental.duration_ms,
          stop_reason: incremental.stop_reason,
          catch_up_cycle: catchUpCycle,
        });
        const catchingUp = !incremental.completed
          && (incremental.stop_reason === 'page_budget' || incremental.stop_reason === 'time_budget');
        if (!catchingUp) break;
        if (catchUpCycle === MAX_INCREMENTAL_CATCHUP_CYCLES) {
          console.info('[Job Worker] incremental catch-up deferred to next interval', {
            stop_reason: incremental.stop_reason,
            has_more: incremental.has_more,
          });
          break;
        }
        console.info('[Job Worker] incremental still has more; continuing catch-up immediately');
      }

      // Full reconciliation is an explicit recovery operation. The upstream
      // feed emits close events, so a recurring full scan adds load without
      // improving freshness and can magnify a partial upstream outage.
    } else {
      console.info('[Job Worker] feed sync skipped: JOBS_FEED_API_KEY is not configured');
    }
  } catch (error) {
    console.error('[Job Worker] feed sync failed:', error instanceof Error ? error.message : error);
  }

  try {
    // Failure retries have their own database lease and row claims. A broken
    // retry source must not hold the primary feed cursor or official queues.
    const failures = await runJobSyncFailureCycle();
    failuresRetried = failures.retried;
    console.info('[Job Worker] failure queue cycle completed', failures);
  } catch (error) {
    console.error('[Job Worker] failure queue cycle failed:', error instanceof Error ? error.message : error);
  }

  try {
    const ghResult = await runGreenhouseDescriptionEnrichmentCycle();
    ghDescEnriched = ghResult.enriched;
    ghDescFailed = ghResult.failed;
    if (ghResult.enabled && (ghResult.scanned > 0 || ghResult.failed > 0)) {
      console.info('[Job Worker] greenhouse description enrichment completed', ghResult);
    }
  } catch (error) {
    console.error('[Job Worker] greenhouse description enrichment failed:', error instanceof Error ? error.message : error);
  }

  try {
    const llmResult = await runJobLlmEnrichmentCycle();
    llmV2Written = llmResult.written;
    llmV2Failed = llmResult.failed;
    if (llmResult.enabled) {
      console.info('[Job Worker] jd-llm-v2 cycle completed', llmResult);
    }
  } catch (error) {
    console.error('[Job Worker] jd-llm-v2 cycle failed:', error instanceof Error ? error.message : error);
  }

  try {
    // The dashboard reads persisted snapshots; an upstream outage must not
    // block the primary feed or change any job lifecycle state.
    await refreshUpstreamCompanySnapshots();
  } catch (error) {
    console.error('[Job Worker] upstream company telemetry failed:', error instanceof Error ? error.message : error);
  }

  try {
    const result = await maintainJobLifecycle();
    lifecycleClosed = result.expired + result.links_closed;
    console.info('[Job Worker] lifecycle maintenance completed', result);
  } catch (error) {
    console.error('[Job Worker] lifecycle maintenance failed:', error instanceof Error ? error.message : error);
  } finally {
    console.info('[Job Pipeline] cycle summary', {
      feed_upserted: feedUpserted,
      feed_closed: feedClosed,
      facets_refreshed_ms: facetsRefreshedMs,
      failures_retried: failuresRetried,
      gh_desc_enriched: ghDescEnriched,
      gh_desc_failed: ghDescFailed,
      llm_v2_written: llmV2Written,
      llm_v2_failed: llmV2Failed,
      lifecycle_closed: lifecycleClosed,
    });
    running = false;
  }
}

async function runOfficialDetailsCycleInBackground(): Promise<void> {
  if (officialRunning) return;
  officialRunning = true;
  try {
    // Official details use an independent rotating cursor and lease. Keeping
    // this loop separate from the 10-minute feed loop lets field enrichment
    // continue without delaying freshness or waiting for the next feed cycle.
    const result = await runOfficialDetailsCycle();
    console.info('[Job Worker] official detail cycle completed', {
      enabled: result.enabled,
      companies: result.companies,
      processed: result.processed,
      batches: result.results.length,
      updated: result.results.reduce((sum, item) => sum + (Number(item.updated) || 0), 0),
      failed: result.results.reduce((sum, item) => sum + (Number(item.failed) || 0), 0),
    });
  } catch (error) {
    console.error('[Job Worker] official detail enrichment failed:', error instanceof Error ? error.message : error);
  } finally {
    officialRunning = false;
  }
}

async function runHistoricalFieldReviewCycleInBackground(): Promise<void> {
  if (historicalRunning) return;
  historicalRunning = true;
  try {
    const result = await runHistoricalFieldReviewCycle();
    if (result.enabled || result.claimed > 0) {
      console.info('[Job Worker] historical field review cycle completed', result);
    }
  } catch (error) {
    // Historical review is strictly best-effort. Never let a queue/database
    // problem affect the primary feed or official incremental scheduler.
    console.error('[Job Worker] historical field review cycle failed:', error instanceof Error ? error.message : error);
  } finally {
    historicalRunning = false;
  }
}

async function runTtlCycleInBackground(): Promise<void> {
  if (ttlRunning) return;
  ttlRunning = true;
  try {
    const result = await runJobTtlCycle(getSupabaseClient(), { apply: true });
    if (result.enabled && (result.scanned > 0 || result.written > 0)) {
      console.info('[Job Worker] TTL cycle completed', result);
    }
  } catch (error) {
    console.error('[Job Worker] TTL cycle failed:', error instanceof Error ? error.message : error);
  } finally {
    ttlRunning = false;
  }
}

async function runCompanyEnrichmentCycleInBackground(): Promise<void> {
  if (companyEnrichRunning) return;
  companyEnrichRunning = true;
  try {
    const result = await runCompanyEnrichmentCycle(getSupabaseClient(), { apply: true });
    if (result.enabled && (result.biosFilled > 0 || result.logosFilled > 0 || result.failed > 0)) {
      console.info('[Job Worker] daily company enrichment completed', result);
    }
  } catch (error) {
    console.error('[Job Worker] daily company enrichment failed:', error instanceof Error ? error.message : error);
  } finally {
    companyEnrichRunning = false;
  }
}

/**
 * Starts one bounded background loop for the custom Node server. The database
 * lease still prevents concurrent feed syncs when more than one app instance
 * is running, while link checks remain cheap and retryable.
 */
export function startJobBackgroundWorker(): void {
  if (started || process.env.JOBS_AUTO_WORKER === 'false') return;
  started = true;

  const intervalMs = positiveNumber(
    process.env.JOBS_SYNC_INTERVAL_MINUTES,
    DEFAULT_SYNC_INTERVAL_MINUTES,
  ) * 60_000;
  const officialIntervalMs = positiveNumber(
    process.env.JOBS_OFFICIAL_DETAILS_INTERVAL_MINUTES,
    DEFAULT_OFFICIAL_DETAILS_INTERVAL_MINUTES,
  ) * 60_000;
  const historicalIntervalMs = positiveNumber(
    process.env.JOBS_HISTORICAL_FIELD_REVIEW_INTERVAL_MINUTES,
    1,
  ) * 60_000;
  const delayMs = positiveNumber(
    process.env.JOBS_WORKER_START_DELAY_SECONDS,
    DEFAULT_START_DELAY_SECONDS,
  ) * 1_000;
  const ttlIntervalMs = positiveNumber(
    process.env.JOBS_TTL_INTERVAL_HOURS,
    DEFAULT_TTL_INTERVAL_HOURS,
  ) * 60 * 60_000;
  const companyEnrichIntervalMs = positiveNumber(
    process.env.COMPANY_ENRICH_INTERVAL_HOURS,
    DEFAULT_COMPANY_ENRICH_INTERVAL_HOURS,
  ) * 60 * 60_000;

  const schedule = () => {
    if (shuttingDown) return;
    timer = setInterval(() => {
      void runCycle();
    }, intervalMs);
    timer.unref?.();
  };

  const scheduleOfficialDetails = () => {
    if (shuttingDown) return;
    officialTimer = setInterval(() => {
      void runOfficialDetailsCycleInBackground();
    }, officialIntervalMs);
    officialTimer.unref?.();
  };

  const scheduleHistoricalReview = () => {
    if (shuttingDown) return;
    historicalTimer = setInterval(() => {
      void runHistoricalFieldReviewCycleInBackground();
    }, historicalIntervalMs);
    historicalTimer.unref?.();
  };

  const scheduleTtl = () => {
    if (shuttingDown) return;
    ttlTimer = setInterval(() => {
      void runTtlCycleInBackground();
    }, ttlIntervalMs);
    ttlTimer.unref?.();
  };

  const scheduleCompanyEnrich = () => {
    if (shuttingDown) return;
    companyEnrichTimer = setInterval(() => {
      void runCompanyEnrichmentCycleInBackground();
    }, companyEnrichIntervalMs);
    companyEnrichTimer.unref?.();
  };

  const enqueueStart = (fn: () => void, waitMs: number) => {
    const handle = setTimeout(fn, waitMs);
    handle.unref?.();
    startupTimers.push(handle);
  };

  enqueueStart(() => {
    void runCycle().finally(schedule);
  }, delayMs);
  enqueueStart(() => {
    void runOfficialDetailsCycleInBackground().finally(scheduleOfficialDetails);
  }, delayMs + 5_000);
  enqueueStart(() => {
    void runHistoricalFieldReviewCycleInBackground().finally(scheduleHistoricalReview);
  }, delayMs + 10_000);
  enqueueStart(() => {
    void runTtlCycleInBackground().finally(scheduleTtl);
  }, delayMs + 15_000);
  enqueueStart(() => {
    void runCompanyEnrichmentCycleInBackground().finally(scheduleCompanyEnrich);
  }, delayMs + 120_000);
}

/**
 * Stops scheduling new background sync cycles and immediately releases any
 * in-flight feed lease so deploys/restarts never strand a 15-minute lock.
 */
export async function stopJobBackgroundWorker(timeoutMs = 4_000): Promise<void> {
  shuttingDown = true;
  while (startupTimers.length > 0) {
    const handle = startupTimers.pop();
    if (handle) clearTimeout(handle);
  }
  for (const interval of [timer, officialTimer, historicalTimer, ttlTimer, companyEnrichTimer]) {
    if (interval) clearInterval(interval);
  }
  timer = null;
  officialTimer = null;
  historicalTimer = null;
  ttlTimer = null;
  companyEnrichTimer = null;
  await Promise.race([
    releaseActiveJobFeedLeases().catch((error) => {
      console.error('[Job Worker] failed to release active leases on shutdown:', error instanceof Error ? error.message : error);
    }),
    new Promise<void>((resolve) => {
      const guard = setTimeout(resolve, timeoutMs);
      guard.unref?.();
    }),
  ]);
}
