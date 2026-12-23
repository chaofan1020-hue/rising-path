import { getSupabaseClient } from '@/storage/database/supabase-client';

export type UpstreamCompany = {
  id?: unknown;
  name?: unknown;
  industry?: unknown;
  career_url?: unknown;
  sources?: unknown;
  open_jobs?: unknown;
  active_jobs?: unknown;
  job_count?: unknown;
  last_crawl_at?: unknown;
  latest_run_status?: unknown;
  last_crawl_expected?: unknown;
  last_crawl_discovered?: unknown;
  last_crawl_error?: unknown;
  official_open_jobs?: unknown;
  official_count_status?: unknown;
  official_count_source?: unknown;
  official_count_observed_at?: unknown;
  official_count_lower_bound?: unknown;
  last_crawled_at?: unknown;
  last_crawl_status?: unknown;
};

export interface BulkBoardVendorStats {
  vendor: string;
  total: number;
  active: number;
  disabled: number;
  paused: number;
  blocked: number;
  postings: number;
  overdue_10m: number;
  failing: number;
  stale_2h: number;
}

export interface BulkBoardIssueRow {
  id: string;
  vendor: string;
  token: string;
  company_name: string | null;
  tier: string | null;
  status: string;
  posting_count: number;
  consecutive_failures: number;
  last_ok_at: string | null;
  last_error: string | null;
}

export interface UpstreamBulkBoardSummary {
  generated_at: string;
  totals: {
    total_boards: number;
    active: number;
    disabled: number;
    paused: number;
    blocked: number;
    postings: number;
    overdue_10m: number;
    failing: number;
    stale_2h: number;
  };
  vendors: BulkBoardVendorStats[];
  issues: BulkBoardIssueRow[];
}

function sourceBase(value: string): string {
  const endpoint = new URL(value);
  endpoint.pathname = endpoint.pathname.replace(/\/integrations\/v1\/jobs\/?$/, '');
  endpoint.search = '';
  endpoint.hash = '';
  return endpoint.toString().replace(/\/$/, '');
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function count(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const parsed = Number(value);
  // 9999/99999 are connector placeholders used by older upstream runs, not
  // real company job totals. Never persist them as an observed count.
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 1_000_000 && parsed !== 9999 && parsed !== 99999 ? parsed : null;
}

function hostFromUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function normalizeUpstreamSourceType(sources: unknown): string {
  if (!Array.isArray(sources)) return 'official';
  const cleaned = sources
    .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
    .filter(Boolean);
  if (cleaned.length === 0) return 'official';
  // Prefer specific ATS types over generic "official" wrapper when both exist.
  const specific = cleaned.find((item) => item !== 'official');
  return (specific || cleaned[0]).slice(0, 50);
}

export function buildUpstreamCompanyTelemetryPatch(row: UpstreamCompany, observedAt: string): Record<string, unknown> {
  const upstreamJobs = count(row.open_jobs ?? row.active_jobs ?? row.job_count);
  const officialExpectedJobs = count(row.official_open_jobs ?? row.last_crawl_expected);
  const upstreamDiscoveredJobs = count(row.last_crawl_discovered);
  const officialCountStatus = text(row.official_count_status);
  const officialCountSource = text(row.official_count_source);
  const officialCountObservedAt = text(row.official_count_observed_at);
  const officialCountLowerBound = count(row.official_count_lower_bound);
  const runStatus = text(row.latest_run_status ?? row.last_crawl_status);
  const crawlError = runStatus?.toLowerCase() === 'failed' ? text(row.last_crawl_error)?.slice(0, 500) || null : null;

  const patch: Record<string, unknown> = {
    upstream_last_observed_at: observedAt,
    upstream_snapshot_error: crawlError,
  };
  if (upstreamJobs !== null) patch.upstream_active_jobs = upstreamJobs;
  if (officialExpectedJobs !== null) {
    patch.official_expected_jobs = officialExpectedJobs;
    patch.official_count_observed_at = officialCountObservedAt || observedAt;
  } else if (officialCountStatus === 'capped_unavailable') {
    // A provider ceiling is an auditable lower bound, not an exact total.
    // Keep the previous exact count untouched and store the bound/status.
    patch.official_count_observed_at = officialCountObservedAt || observedAt;
  }
  if (upstreamDiscoveredJobs !== null) {
    patch.upstream_discovered_jobs = upstreamDiscoveredJobs;
    patch.official_count_observed_at = observedAt;
  }
  const crawlAt = text(row.last_crawl_at ?? row.last_crawled_at);
  if (crawlAt) patch.upstream_last_crawl_at = crawlAt;
  if (runStatus) patch.upstream_latest_run_status = runStatus;
  if (officialCountStatus) patch.official_count_status = officialCountStatus;
  if (officialCountSource) patch.official_count_source = officialCountSource;
  if (officialCountLowerBound !== null) patch.official_count_lower_bound = officialCountLowerBound;
  else if (officialCountStatus !== 'capped_unavailable') patch.official_count_lower_bound = null;
  return patch;
}

export function buildUpstreamCompanyInsertRow(row: UpstreamCompany, observedAt: string): Record<string, unknown> | null {
  const id = text(row.id);
  const name = text(row.name);
  if (!id || !name) return null;
  const careerUrl = text(row.career_url);
  const host = hostFromUrl(careerUrl);
  const upstreamJobs = count(row.open_jobs ?? row.active_jobs ?? row.job_count) ?? 0;
  return {
    company_name: name.slice(0, 255),
    is_active: true,
    upstream_company_id: id,
    active_jobs: upstreamJobs,
    official_careers_url: careerUrl,
    official_hosts: host ? [host] : [],
    source_type: normalizeUpstreamSourceType(row.sources),
    source_basis: 'upstream_directory',
    detail_required: false,
    status: 'source_family_identified',
    last_observed_at: observedAt,
    ...buildUpstreamCompanyTelemetryPatch(row, observedAt),
  };
}

const UPDATE_CONCURRENCY = 8;

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(workers);
}

export async function refreshUpstreamCompanySnapshots(
  client = getSupabaseClient(),
): Promise<{ updated: number; inserted: number; available: boolean }> {
  const feedUrl = process.env.JOBS_FEED_URL;
  const apiKey = process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY;
  if (!feedUrl || !apiKey) return { updated: 0, inserted: 0, available: false };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${sourceBase(feedUrl)}/dashboard/company-directory`, {
      headers: { Accept: 'application/json', 'X-Integration-Key': apiKey },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`上游公司目录返回 HTTP ${response.status}`);
    const rows = await response.json() as unknown;
    if (!Array.isArray(rows)) throw new Error('上游公司目录格式无效');

    // Load existing ledger rows so we match by upstream_company_id OR company_name
    // and auto-register every active upstream enterprise not yet tracked locally.
    const { data: existingRows, error: existingErr } = await client
      .from('job_company_sources')
      .select('company_name,upstream_company_id,is_active')
      .limit(2000);
    if (existingErr) throw new Error(`读取本地来源台账失败: ${existingErr.message}`);

    const byUpstreamId = new Map<string, { company_name: string; is_active: boolean }>();
    const byNameLower = new Map<string, { company_name: string; upstream_company_id: string | null; is_active: boolean }>();
    for (const row of (existingRows || []) as Array<{ company_name: string; upstream_company_id: string | null; is_active: boolean }>) {
      if (row.upstream_company_id) byUpstreamId.set(row.upstream_company_id, { company_name: row.company_name, is_active: row.is_active });
      byNameLower.set(row.company_name.trim().toLocaleLowerCase(), row);
    }

    const observedAt = new Date().toISOString();
    const toUpdate: Array<{ keyCol: 'upstream_company_id' | 'company_name'; keyVal: string; patch: Record<string, unknown> }> = [];
    const toInsert: Array<Record<string, unknown>> = [];
    const seenNewNames = new Set<string>();

    for (const row of rows as UpstreamCompany[]) {
      const id = text(row.id);
      const name = text(row.name);
      if (!id || !name) continue;
      const patch = buildUpstreamCompanyTelemetryPatch(row, observedAt);
      const matchById = byUpstreamId.get(id);
      if (matchById) {
        toUpdate.push({ keyCol: 'upstream_company_id', keyVal: id, patch });
        continue;
      }
      const matchByName = byNameLower.get(name.toLocaleLowerCase());
      if (matchByName) {
        toUpdate.push({
          keyCol: 'company_name',
          keyVal: matchByName.company_name,
          patch: { ...patch, upstream_company_id: id },
        });
        continue;
      }
      const lower = name.toLocaleLowerCase();
      if (seenNewNames.has(lower)) continue;
      seenNewNames.add(lower);
      const insertRow = buildUpstreamCompanyInsertRow(row, observedAt);
      if (insertRow) toInsert.push(insertRow);
    }

    let updated = 0;
    await runWithConcurrency(toUpdate, UPDATE_CONCURRENCY, async (item) => {
      const result = await client
        .from('job_company_sources')
        .update(item.patch)
        .eq(item.keyCol, item.keyVal);
      if (!result.error) updated += 1;
      else console.error('[Job Source Telemetry] company snapshot write failed:', result.error.message);
    });

    let inserted = 0;
    for (let i = 0; i < toInsert.length; i += 50) {
      const chunk = toInsert.slice(i, i + 50);
      const result = await client
        .from('job_company_sources')
        .upsert(chunk, { onConflict: 'company_name', ignoreDuplicates: true });
      if (!result.error) inserted += chunk.length;
      else console.error('[Job Source Telemetry] company auto-register failed:', result.error.message);
    }

    return { updated, inserted, available: true };
  } catch (error) {
    console.error('[Job Source Telemetry] upstream snapshot failed:', error instanceof Error ? error.message : error);
    return { updated: 0, inserted: 0, available: false };
  } finally {
    clearTimeout(timeout);
  }
}

let bulkBoardCache: { expiresAt: number; data: UpstreamBulkBoardSummary } | null = null;
const BULK_BOARD_CACHE_MS = 60_000;

export async function fetchUpstreamBulkBoardSummary(forceRefresh = false): Promise<UpstreamBulkBoardSummary | null> {
  if (!forceRefresh && bulkBoardCache && bulkBoardCache.expiresAt > Date.now()) {
    return bulkBoardCache.data;
  }
  const feedUrl = process.env.JOBS_FEED_URL;
  const apiKey = process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY;
  if (!feedUrl || !apiKey) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${sourceBase(feedUrl)}/dashboard/board-health/summary?issue_limit=50`, {
      headers: { Accept: 'application/json', 'X-Integration-Key': apiKey },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = await response.json() as UpstreamBulkBoardSummary;
    if (!data || !data.totals || !Array.isArray(data.vendors)) return null;
    bulkBoardCache = { expiresAt: Date.now() + BULK_BOARD_CACHE_MS, data };
    return data;
  } catch (error) {
    console.error('[Job Source Telemetry] bulk board summary failed:', error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
