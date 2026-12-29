/**
 * Stage U8-4: Daily Automated Takedown Reconciliation Engine.
 *
 * Keeps `public.jobs_v3` free of zombie/closed listings and dead Greenhouse
 * redirects without risking mass false takedowns:
 *   1. Dead redirect sweep: deterministically soft-closes active jobs whose
 *      `job_url` is a known dead redirect (`?error=true`, `?unavailable=true`, etc.).
 *   2. Upstream-authoritative status check: streams aging active `collector_feed`
 *      jobs (`coalesce(last_seen_at, updated_at) < cutoff`) and queries upstream
 *      `POST /integrations/v1/jobs/status-check` in indexed batches of 500.
 *      - ONLY closes jobs when upstream explicitly responds `status === "CLOSED"`.
 *      - NEVER closes on `NOT_FOUND`, missing, network error, or `OPEN`.
 *      - Refreshes `last_seen_at` on `OPEN` jobs so healthy long-lived postings
 *        are not re-scanned every single day.
 *   3. Circuit breaker: aborts applying closes if planned takedowns exceed
 *      `maxCloseRatio` (default 5%) or `maxCloseCount` (default 25,000) unless
 *      `force: true` is passed explicitly.
 *   4. Writes `closure_evidence` (required by migration 0141 close gate),
 *      updates `job_sync_records`, `job_sync_state`, `job_sync_runs`, and
 *      refreshes `refresh_job_facets()`.
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isDeadJobRedirectUrl } from '@/lib/job-location';
import { TARGET_MARKET_COUNTRY_CODES, regionFilterMode } from '@/lib/job-region-scope';
import { JOBS_FEED_SOURCE } from '@/lib/jobs-feed';
import { jobWriteTable } from '@/lib/job-write-source';

export const DAILY_RECONCILE_SOURCE_SYSTEM = 'daily_takedown_reconcile';
export const DEFAULT_RECONCILE_STATUS_FILE = '/var/lib/liorvix-ops/daily-reconcile-status.json';

export interface UpstreamJobStatusEntry {
  status: 'OPEN' | 'CLOSED' | string;
  closed_at?: string | null;
  last_seen_at?: string | null;
  updated_at?: string | null;
}

export interface UpstreamStatusCheckResponse {
  checked: number;
  matched: number;
  missing: number;
  statuses: Record<string, UpstreamJobStatusEntry>;
  generated_at?: string;
}

export interface DailyTakedownReconcileOptions {
  apply?: boolean;
  force?: boolean;
  staleDays?: number;
  batchSize?: number;
  maxJobs?: number;
  maxCloseRatio?: number;
  maxCloseCount?: number;
  statusFilePath?: string | null;
  now?: Date;
  statusFetcher?: (sourceUrls: string[]) => Promise<UpstreamStatusCheckResponse>;
}

export interface DailyTakedownReconcileResult {
  ok: boolean;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  totalActiveBefore: number;
  deadRedirectCandidates: number;
  deadRedirectClosed: number;
  nonTargetCandidates: number;
  nonTargetClosed: number;
  upstreamScanned: number;
  upstreamMatched: number;
  upstreamClosedCandidates: number;
  upstreamClosedApplied: number;
  upstreamOpenRefreshed: number;
  upstreamMissing: number;
  batchErrors: number;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
  facetsRefreshed: boolean;
  message: string;
}

export function resolveStatusCheckEndpoint(feedUrl: string): string {
  const endpoint = new URL(feedUrl);
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/status-check`;
  endpoint.search = '';
  endpoint.hash = '';
  return endpoint.toString();
}

export function evaluateCloseCircuitBreaker(params: {
  plannedCloseCount: number;
  totalActive: number;
  maxCloseRatio: number;
  maxCloseCount: number;
  force?: boolean;
}): { tripped: boolean; reason: string | null } {
  if (params.force || params.plannedCloseCount <= 0) {
    return { tripped: false, reason: null };
  }
  const ratioCap = Math.max(500, Math.floor(Math.max(1, params.totalActive) * params.maxCloseRatio));
  const effectiveCap = Math.min(ratioCap, params.maxCloseCount);
  if (params.plannedCloseCount > effectiveCap) {
    return {
      tripped: true,
      reason: `计划关闭 ${params.plannedCloseCount} 条岗位超过安全熔断上限 ${effectiveCap} 条（总在招 ${params.totalActive}，阈值 ${(params.maxCloseRatio * 100).toFixed(1)}% / 硬上限 ${params.maxCloseCount}）；已拒绝写入，请人工核对或显式传入 --force`,
    };
  }
  return { tripped: false, reason: null };
}

export function writeOpsStatusFile(filePath: string | null | undefined, payload: Record<string, unknown>): boolean {
  if (!filePath) return false;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

async function defaultFetchUpstreamStatuses(sourceUrls: string[]): Promise<UpstreamStatusCheckResponse> {
  const feedUrl = process.env.JOBS_FEED_URL;
  const apiKey = process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY;
  if (!feedUrl || !apiKey) {
    throw new Error('缺少 JOBS_FEED_URL 或 JOBS_FEED_API_KEY，无法调用上游 status-check');
  }
  const endpoint = resolveStatusCheckEndpoint(feedUrl);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Integration-Key': apiKey,
        },
        body: JSON.stringify({ source_urls: sourceUrls }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`status-check 返回 HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`);
      }
      const data = (await res.json()) as UpstreamStatusCheckResponse;
      if (!data || typeof data.statuses !== 'object') {
        throw new Error('status-check 返回格式无效');
      }
      return data;
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1_500));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function closeJobBatchWithEvidence(
  client: SupabaseClient,
  jobs: Array<{ id: number; reason: 'dead_redirect_url' | 'upstream_closed' | 'outside_target_market'; detail?: string | null; upstreamClosedAt?: string | null }>,
  nowIso: string,
): Promise<number> {
  if (jobs.length === 0) return 0;
  let closedCount = 0;
  const table = jobWriteTable();
  // Group by reason so we can batch-update cleanly while keeping exact evidence.
  const byReason = new Map<'dead_redirect_url' | 'upstream_closed' | 'outside_target_market', number[]>();
  for (const job of jobs) {
    const list = byReason.get(job.reason) ?? [];
    list.push(job.id);
    byReason.set(job.reason, list);
  }

  for (const [reason, ids] of byReason.entries()) {
    const evidence = {
      source: DAILY_RECONCILE_SOURCE_SYSTEM,
      reason,
      checked_at: nowIso,
      verdict: reason === 'dead_redirect_url'
        ? 'dead_redirect_url'
        : reason === 'outside_target_market'
          ? 'outside_target_market'
          : 'upstream_status_closed',
    };
    const errorNote = reason === 'dead_redirect_url'
      ? '每日对账发现死链重定向 URL'
      : reason === 'outside_target_market'
        ? '每日对账拦截 D11 非目标市场漏网岗位'
        : '每日对账确认上游岗位已 CLOSED';

    for (const batchIds of chunkArray(ids, 200)) {
      const { error } = await client
        .from(table)
        .update({
          is_active: false,
          is_closed: true,
          closure_evidence: evidence,
          updated_at: nowIso,
        })
        .in('id', batchIds)
        .eq('is_active', true);
      if (error) {
        throw new Error(`批量关闭岗位失败(${reason}): ${error.message}`);
      }
      closedCount += batchIds.length;

      // Best-effort sync to job_sync_records so link health telemetry stays aligned.
      await client
        .from('job_sync_records')
        .update({
          availability_status: 'closed',
          link_health: 'closed',
          last_link_http_status: reason === 'dead_redirect_url' ? 410 : undefined,
          last_link_error: errorNote,
          availability_checked_at: nowIso,
          updated_at: nowIso,
        })
        .in('job_id', batchIds);
    }
  }
  return closedCount;
}

export async function runDailyTakedownReconcile(
  client: SupabaseClient,
  options: DailyTakedownReconcileOptions = {},
): Promise<DailyTakedownReconcileResult> {
  const startedMs = Date.now();
  const nowDate = options.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const apply = options.apply === true;
  const force = options.force === true;
  const staleDays = Math.max(1, Math.min(options.staleDays ?? 3, 60));
  const batchSize = Math.max(50, Math.min(options.batchSize ?? 500, 800));
  const maxJobs = Math.max(100, Math.min(options.maxJobs ?? 250_000, 600_000));
  const maxCloseRatio = options.maxCloseRatio ?? 0.05;
  const maxCloseCount = options.maxCloseCount ?? 25_000;
  const statusFetcher = options.statusFetcher ?? defaultFetchUpstreamStatuses;
  const table = jobWriteTable();

  const { count: activeCountRaw, error: countErr } = await client
    .from(table)
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true);
  if (countErr) {
    throw new Error(`统计当前在招岗位总数失败: ${countErr.message}`);
  }
  const totalActiveBefore = activeCountRaw ?? 0;

  // Step 1: Deterministic dead-redirect sweep across active jobs
  const deadRedirectIds: number[] = [];
  let deadCursor = 0;
  while (deadRedirectIds.length < 20_000) {
    const { data, error } = await client
      .from(table)
      .select('id,job_url')
      .eq('is_active', true)
      .gt('id', deadCursor)
      .or('job_url.ilike.%error=true%,job_url.ilike.%unavailable=true%,job_url.ilike.%error=1%,job_url.ilike.%expired=true%,job_url.ilike.%not_found=true%')
      .order('id', { ascending: true })
      .limit(1000);
    if (error) throw new Error(`扫描死链重定向候选失败: ${error.message}`);
    const rows = (data ?? []) as Array<{ id: number; job_url: string | null }>;
    if (rows.length === 0) break;
    deadCursor = rows[rows.length - 1].id;
    for (const row of rows) {
      if (isDeadJobRedirectUrl(row.job_url)) {
        deadRedirectIds.push(row.id);
      }
    }
    if (rows.length < 1000) break;
  }

  // Step 1B: Daily D11 non-target market self-healing sweep (when market filter is active)
  const nonTargetIds: number[] = [];
  if (regionFilterMode() === 'market') {
    const allowedList = `(${[...TARGET_MARKET_COUNTRY_CODES].map((c) => `"${c}"`).join(',')})`;
    let ntCursor = 0;
    while (nonTargetIds.length < 10_000) {
      const { data, error } = await client
        .from(table)
        .select('id,country_code')
        .eq('is_active', true)
        .not('country_code', 'is', null)
        .not('country_code', 'in', allowedList)
        .gt('id', ntCursor)
        .order('id', { ascending: true })
        .limit(1000);
      if (error) {
        console.warn('[Daily Reconcile] non-target sweep skipped:', error.message);
        break;
      }
      const rows = (data ?? []) as Array<{ id: number; country_code: string | null }>;
      if (rows.length === 0) break;
      ntCursor = rows[rows.length - 1].id;
      for (const row of rows) {
        const cc = String(row.country_code || '').trim().toUpperCase();
        if (cc.length === 2 && !TARGET_MARKET_COUNTRY_CODES.has(cc)) {
          nonTargetIds.push(row.id);
        }
      }
      if (rows.length < 1000) break;
    }
  }

  // Step 2: Stream aging active collector_feed jobs and query upstream status-check
  const cutoffIso = new Date(nowDate.getTime() - staleDays * 24 * 60 * 60 * 1000).toISOString();
  let lastId = 0;
  let upstreamScanned = 0;
  let upstreamMatched = 0;
  let upstreamMissing = 0;
  let batchErrors = 0;
  const upstreamClosedList: Array<{ id: number; upstreamClosedAt: string | null }> = [];
  const openRefreshIds: number[] = [];

  while (upstreamScanned < maxJobs) {
    const pageLimit = Math.min(batchSize, maxJobs - upstreamScanned);
    const { data, error } = await client
      .from(table)
      .select('id,source_url,last_seen_at')
      .eq('is_active', true)
      .eq('source_system', JOBS_FEED_SOURCE)
      .gt('id', lastId)
      .or(`last_seen_at.is.null,last_seen_at.lt.${cutoffIso}`)
      .order('id', { ascending: true })
      .limit(pageLimit);
    if (error) throw new Error(`读取待核验老化岗位失败: ${error.message}`);
    const rows = (data ?? []) as Array<{ id: number; source_url: string | null; last_seen_at: string | null }>;
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    const validRows = rows.filter((r) => typeof r.source_url === 'string' && r.source_url.trim().length > 0);
    upstreamScanned += rows.length;
    if (validRows.length === 0) continue;

    const urls = [...new Set(validRows.map((r) => r.source_url!.trim()))];
    let response: UpstreamStatusCheckResponse;
    try {
      response = await statusFetcher(urls);
    } catch (err) {
      batchErrors += 1;
      console.error('[Daily Reconcile] status-check batch failed:', err instanceof Error ? err.message : err);
      if (batchErrors >= 10) {
        throw new Error(`上游 status-check 连续失败 ${batchErrors} 批，已安全中止（未关闭任何岗位）`);
      }
      continue;
    }

    for (const row of validRows) {
      const url = row.source_url!.trim();
      const entry = response.statuses[url];
      if (!entry) {
        upstreamMissing += 1;
        continue;
      }
      upstreamMatched += 1;
      const st = String(entry.status || '').toUpperCase();
      if (st === 'CLOSED') {
        upstreamClosedList.push({ id: row.id, upstreamClosedAt: entry.closed_at ?? null });
      } else if (st === 'OPEN') {
        openRefreshIds.push(row.id);
      }
    }

    if (rows.length < pageLimit) break;
  }

  // Step 3: Evaluate circuit breaker before applying closes
  const totalPlannedClose = deadRedirectIds.length + nonTargetIds.length + upstreamClosedList.length;
  const breaker = evaluateCloseCircuitBreaker({
    plannedCloseCount: totalPlannedClose,
    totalActive: totalActiveBefore,
    maxCloseRatio,
    maxCloseCount,
    force,
  });

  let deadRedirectClosed = 0;
  let nonTargetClosed = 0;
  let upstreamClosedApplied = 0;
  let upstreamOpenRefreshed = 0;
  let facetsRefreshed = false;

  if (apply && !breaker.tripped) {
    if (deadRedirectIds.length > 0) {
      deadRedirectClosed = await closeJobBatchWithEvidence(
        client,
        deadRedirectIds.map((id) => ({ id, reason: 'dead_redirect_url' })),
        nowIso,
      );
    }
    if (nonTargetIds.length > 0) {
      nonTargetClosed = await closeJobBatchWithEvidence(
        client,
        nonTargetIds.map((id) => ({ id, reason: 'outside_target_market' })),
        nowIso,
      );
    }
    if (upstreamClosedList.length > 0) {
      upstreamClosedApplied = await closeJobBatchWithEvidence(
        client,
        upstreamClosedList.map((item) => ({
          id: item.id,
          reason: 'upstream_closed',
          upstreamClosedAt: item.upstreamClosedAt,
        })),
        nowIso,
      );
    }

    // Refresh last_seen_at for confirmed-OPEN jobs in 250-row chunks so each PostgREST
    // PATCH finishes well below PostgREST's statement timeout (zero 5xx bursts).
    for (const batchIds of chunkArray(openRefreshIds, 250)) {
      const { error } = await client
        .from(table)
        .update({ last_seen_at: nowIso })
        .in('id', batchIds)
        .eq('is_active', true);
      if (!error) upstreamOpenRefreshed += batchIds.length;
    }

    if (deadRedirectClosed + nonTargetClosed + upstreamClosedApplied > 0) {
      const { error: facetErr } = await client.rpc('refresh_job_facets');
      facetsRefreshed = !facetErr;
      if (facetErr) {
        console.warn('[Daily Reconcile] refresh_job_facets warning:', facetErr.message);
      }
    }

    // Persist durable telemetry in job_sync_state + job_sync_runs for /admin & monitor
    const finishedNow = new Date().toISOString();
    await client
      .from('job_sync_state')
      .update({ last_reconcile_success_at: finishedNow, updated_at: finishedNow })
      .eq('source_system', JOBS_FEED_SOURCE);

    await client
      .from('job_sync_state')
      .upsert(
        {
          source_system: DAILY_RECONCILE_SOURCE_SYSTEM,
          last_attempted_at: nowIso,
          last_success_at: finishedNow,
          last_reconcile_success_at: finishedNow,
          consecutive_failures: 0,
          last_error: null,
          updated_at: finishedNow,
        },
        { onConflict: 'source_system' },
      );

    await client.from('job_sync_runs').insert({
      source_system: DAILY_RECONCILE_SOURCE_SYSTEM,
      mode: 'reconcile',
      status: 'success',
      pages: Math.ceil(upstreamScanned / batchSize),
      received: upstreamScanned,
      upserted: upstreamOpenRefreshed,
      closed: deadRedirectClosed + nonTargetClosed + upstreamClosedApplied,
      skipped: upstreamMissing,
      row_failures: batchErrors,
      fatal_failures: 0,
      started_at: nowIso,
      completed_at: finishedNow,
      last_heartbeat_at: finishedNow,
      stop_reason: 'completed',
    });
  } else if (apply && breaker.tripped) {
    const finishedNow = new Date().toISOString();
    await client
      .from('job_sync_state')
      .upsert(
        {
          source_system: DAILY_RECONCILE_SOURCE_SYSTEM,
          last_attempted_at: nowIso,
          consecutive_failures: 1,
          last_error: (breaker.reason || '熔断触发').slice(0, 1000),
          updated_at: finishedNow,
        },
        { onConflict: 'source_system' },
      );
    await client.from('job_sync_runs').insert({
      source_system: DAILY_RECONCILE_SOURCE_SYSTEM,
      mode: 'reconcile',
      status: 'failed',
      received: upstreamScanned,
      closed: 0,
      skipped: upstreamMissing,
      fatal_failures: 1,
      error_message: (breaker.reason || '熔断触发').slice(0, 1000),
      started_at: nowIso,
      completed_at: finishedNow,
      stop_reason: 'circuit_breaker',
    });
  }

  const finishedAt = new Date().toISOString();
  const ok = !breaker.tripped && batchErrors < 10;
  const result: DailyTakedownReconcileResult = {
    ok,
    dryRun: !apply,
    startedAt: nowIso,
    finishedAt,
    durationMs: Date.now() - startedMs,
    totalActiveBefore,
    deadRedirectCandidates: deadRedirectIds.length,
    deadRedirectClosed,
    nonTargetCandidates: nonTargetIds.length,
    nonTargetClosed,
    upstreamScanned,
    upstreamMatched,
    upstreamClosedCandidates: upstreamClosedList.length,
    upstreamClosedApplied,
    upstreamOpenRefreshed,
    upstreamMissing,
    batchErrors,
    circuitBreakerTripped: breaker.tripped,
    circuitBreakerReason: breaker.reason,
    facetsRefreshed,
    message: breaker.tripped
      ? breaker.reason || '熔断触发'
      : apply
        ? `已核验 ${upstreamScanned} 条老化岗，安全关闭 ${deadRedirectClosed + nonTargetClosed + upstreamClosedApplied} 条（上游已关 ${upstreamClosedApplied} + 死链 ${deadRedirectClosed} + 非目标兜底 ${nonTargetClosed}），刷新 ${upstreamOpenRefreshed} 条在招心跳`
        : `Dry-run 完成：扫描 ${upstreamScanned} 条老化岗，检出待关闭 ${totalPlannedClose} 条（上游已关 ${upstreamClosedList.length} + 死链 ${deadRedirectIds.length} + 非目标 ${nonTargetIds.length}），未写入数据库`,
  };

  if (apply) {
    const statusFile = options.statusFilePath === undefined ? DEFAULT_RECONCILE_STATUS_FILE : options.statusFilePath;
    writeOpsStatusFile(statusFile, {
      checked_at: result.finishedAt,
      ...result,
    });
  }

  return result;
}
