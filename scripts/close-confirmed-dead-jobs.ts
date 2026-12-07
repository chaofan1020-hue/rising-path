/**
 * Close catalog rows whose official posting URL is already dead.
 *
 * Background (2026-12-07): the link-health worker had been vetoing every
 * 404/410 close when the upstream feed still listed the record as OPEN. That
 * left ~13.9k active rows whose apply URL returned 404 and ~1.3k whose page
 * said "this job has expired"; users clicked them, landed on a dead posting,
 * and asked why they were still listed.
 *
 * Policy (must stay in sync with src/lib/job-link-health.ts):
 *   - explicit closed/expired page -> close (any lane);
 *   - ATS row (source_key present) -> close on a 410 or two 404 observations;
 *   - legacy row (source_key null)  -> close only when the upstream feed no
 *     longer lists it, or lists it as closed. This keeps the 2026-11-25
 *     false-close incident from repeating.
 *
 * Safety:
 *   - dry-run by default; `--apply` also needs `--confirm=CLOSE_CONFIRMED_DEAD`;
 *   - reads/writes go to UPSTREAM_SUPABASE_URL, never the loopback dev proxy;
 *   - only active, non-manual-hold rows are touched;
 *   - the IDs and reasons are written to tmp/closed-jobs-restore-*.json before
 *     any write, so a bad batch can be restored explicitly.
 *
 * Usage:
 *   pnpm tsx scripts/close-confirmed-dead-jobs.ts
 *   pnpm tsx scripts/close-confirmed-dead-jobs.ts --limit=500
 *   pnpm tsx scripts/close-confirmed-dead-jobs.ts --apply --confirm=CLOSE_CONFIRMED_DEAD
 */
import { config as loadDotenv } from 'dotenv';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fetchJobForSyncRetry, isClosedItem } from '@/lib/jobs-feed';

loadDotenv({ path: process.env.ENV_FILE || '.env.local' });

const WRITE_URL = (process.env.UPSTREAM_SUPABASE_URL || '').replace(/\/+$/, '');
const READ_URL = (process.env.SUPABASE_URL || WRITE_URL).replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const PAGE_SIZE = 500;
const WRITE_CHUNK = 100;

type Args = {
  apply: boolean;
  confirm: string | null;
  limit: number | null;
  company: string | null;
};

type SyncRow = {
  job_id: number;
  last_link_http_status: number | null;
  link_check_failures: number | null;
  last_link_error: string | null;
  jobs: {
    id: number;
    title: string | null;
    company: string | null;
    source_key: string | null;
    is_active: boolean;
    display_status: string | null;
    external_job_id: string | null;
    source_url: string | null;
    job_url: string | null;
  };
};

type Candidate = {
  id: number;
  company: string;
  title: string;
  reason: 'explicit_closed_page' | 'http_410' | '404_confirmed';
  failures: number;
  sourceKey: string | null;
};

function parseArgs(): Args {
  const apply = process.argv.includes('--apply');
  const confirm = process.argv.find((arg) => arg.startsWith('--confirm='))?.split('=')[1] || null;
  const limitArg = Number(process.argv.find((arg) => arg.startsWith('--limit='))?.split('=')[1]);
  return {
    apply,
    confirm,
    limit: Number.isFinite(limitArg) && limitArg > 0 ? Math.floor(limitArg) : null,
    company: process.argv.find((arg) => arg.startsWith('--company='))?.split('=')[1] || null,
  };
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return true;
  }
}

async function rest<T>(base: string, pathAndQuery: string, init: RequestInit = {}): Promise<{ data: T; headers: Headers; status: number }> {
  const response = await fetch(`${base}/rest/v1/${pathAndQuery}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase ${response.status}: ${text.slice(0, 500)}`);
  }
  return { data: (text ? JSON.parse(text) : null) as T, headers: response.headers, status: response.status };
}

async function loadRows(limit: number | null, company: string | null): Promise<SyncRow[]> {
  const rows: SyncRow[] = [];
  let cursor = 0;
  const max = limit ?? Number.POSITIVE_INFINITY;
  while (rows.length < max) {
    const pageLimit = Math.min(PAGE_SIZE, max - rows.length);
    const params = new URLSearchParams({
      select: 'job_id,last_link_http_status,link_check_failures,last_link_error,jobs:jobs_v3!inner(id,title,company,source_key,is_active,display_status,external_job_id,source_url,job_url)',
      'jobs.is_active': 'eq.true',
      'jobs.display_status': 'neq.manual_hold',
      or: '(last_link_http_status.eq.404,last_link_http_status.eq.410)',
      order: 'job_id.asc',
      limit: String(pageLimit),
    });
    if (cursor > 0) params.set('job_id', `gt.${cursor}`);
    if (company) params.set('jobs.company', `eq.${company}`);
    const { data } = await rest<SyncRow[]>(READ_URL, `job_sync_records?${params.toString()}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    cursor = data[data.length - 1].job_id;
    if (rows.length % 2_000 === 0 || data.length < pageLimit) {
      console.log(JSON.stringify({ phase: 'scan', scanned: rows.length, cursor }));
    }
    if (data.length < pageLimit) break;
  }
  return rows;
}

function isExplicitClosed(row: SyncRow): boolean {
  return /目标页面显示岗位已关闭|job has expired|no longer available|position (?:has been )?filled/i.test(row.last_link_error || '');
}

function classify(row: SyncRow): Candidate | null {
  const status = row.last_link_http_status;
  const failures = row.link_check_failures || 0;
  const sourceKey = row.jobs.source_key;
  if (status === 410) {
    return {
      id: row.job_id,
      company: row.jobs.company || '',
      title: row.jobs.title || '',
      reason: isExplicitClosed(row) ? 'explicit_closed_page' : 'http_410',
      failures,
      sourceKey,
    };
  }
  if (status === 404 && failures >= 2) {
    return {
      id: row.job_id,
      company: row.jobs.company || '',
      title: row.jobs.title || '',
      reason: isExplicitClosed(row) ? 'explicit_closed_page' : '404_confirmed',
      failures,
      sourceKey,
    };
  }
  return null;
}

async function upstreamGone(row: SyncRow): Promise<boolean> {
  try {
    const item = await fetchJobForSyncRetry({
      externalJobId: row.jobs.external_job_id,
      sourceUrl: row.jobs.source_url || row.jobs.job_url,
      company: row.jobs.company,
    });
    return !item || isClosedItem(item);
  } catch {
    return false;
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function applyClose(candidates: Candidate[]): Promise<void> {
  const now = new Date().toISOString();
  for (let offset = 0; offset < candidates.length; offset += WRITE_CHUNK) {
    const chunk = candidates.slice(offset, offset + WRITE_CHUNK);
    const ids = chunk.map((candidate) => candidate.id);
    await rest(WRITE_URL, `jobs_v3?id=in.(${ids.join(',')})&is_active=eq.true`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        is_active: false,
        is_closed: true,
        updated_at: now,
      }),
    });
    await rest(WRITE_URL, `job_sync_records?job_id=in.(${ids.join(',')})`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        availability_status: 'closed',
        link_health: 'closed',
        last_link_error: '官方岗位页已确认失效，按确定性链接证据下架（2026-12-07 清理）',
        availability_checked_at: now,
        updated_at: now,
      }),
    });
  }
}

async function verifyClosed(ids: number[]): Promise<number> {
  let remaining = 0;
  for (let offset = 0; offset < ids.length; offset += 200) {
    const chunk = ids.slice(offset, offset + 200);
    const { data } = await rest<Array<{ id: number }>>(
      WRITE_URL,
      `jobs_v3?select=id&is_active=eq.true&id=in.(${chunk.join(',')})`,
    );
    remaining += data?.length || 0;
  }
  return remaining;
}

async function main() {
  const args = parseArgs();
  if (!SERVICE_KEY) throw new Error('缺少 SUPABASE_SERVICE_ROLE_KEY');
  if (args.apply && isLoopback(WRITE_URL)) {
    throw new Error(`拒绝写入回环地址 ${WRITE_URL}；请设置 UPSTREAM_SUPABASE_URL 指向生产`);
  }
  if (args.apply && args.confirm !== 'CLOSE_CONFIRMED_DEAD') {
    throw new Error('写操作需要 --confirm=CLOSE_CONFIRMED_DEAD');
  }

  console.log(JSON.stringify({ phase: 'start', apply: args.apply, read: READ_URL, write: args.apply ? WRITE_URL : '(dry-run)', limit: args.limit, company: args.company }));
  const rows = await loadRows(args.limit, args.company);
  const candidates: Candidate[] = [];
  const legacyPending: Array<{ row: SyncRow; candidate: Candidate }> = [];
  for (const row of rows) {
    const candidate = classify(row);
    if (!candidate) continue;
    if (!candidate.sourceKey && candidate.reason !== 'explicit_closed_page') {
      legacyPending.push({ row, candidate });
      continue;
    }
    candidates.push(candidate);
  }
  console.log(JSON.stringify({ phase: 'preclassified', scanned: rows.length, direct: candidates.length, legacyToVerify: legacyPending.length }));

  let verified = 0;
  const legacyResults = await mapWithConcurrency(legacyPending, 8, async ({ row, candidate }) => {
    const gone = await upstreamGone(row);
    verified += 1;
    if (verified % 50 === 0 || verified === legacyPending.length) {
      console.log(JSON.stringify({ phase: 'legacy-verify', verified, total: legacyPending.length }));
    }
    return gone ? candidate : null;
  });
  const legacyVetoed = legacyResults.filter((candidate) => candidate === null).length;
  for (const candidate of legacyResults) {
    if (candidate) candidates.push(candidate);
  }

  const byReason = candidates.reduce<Record<string, number>>((acc, candidate) => {
    acc[candidate.reason] = (acc[candidate.reason] || 0) + 1;
    return acc;
  }, {});
  const byCompany = candidates.reduce<Record<string, number>>((acc, candidate) => {
    acc[candidate.company] = (acc[candidate.company] || 0) + 1;
    return acc;
  }, {});
  const topCompanies = Object.entries(byCompany).sort((a, b) => b[1] - a[1]).slice(0, 15);

  console.log(JSON.stringify({
    phase: 'classified',
    scanned: rows.length,
    closable: candidates.length,
    byReason,
    legacyVetoed,
    topCompanies,
    samples: candidates.slice(0, 12).map((candidate) => ({
      id: candidate.id,
      company: candidate.company,
      title: candidate.title.slice(0, 60),
      reason: candidate.reason,
      failures: candidate.failures,
    })),
  }, null, 2));

  if (!args.apply) {
    console.log(JSON.stringify({ phase: 'dry-run', message: '未写入；确认后加 --apply --confirm=CLOSE_CONFIRMED_DEAD' }));
    return;
  }
  if (candidates.length === 0) {
    console.log(JSON.stringify({ phase: 'complete', closed: 0 }));
    return;
  }

  mkdirSync('tmp', { recursive: true });
  const restoreFile = path.join('tmp', `closed-jobs-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(restoreFile, JSON.stringify({ createdAt: new Date().toISOString(), candidates }, null, 2), 'utf8');
  console.log(JSON.stringify({ phase: 'restore-file', file: restoreFile }));

  await applyClose(candidates);
  const remaining = await verifyClosed(candidates.map((candidate) => candidate.id));
  console.log(JSON.stringify({ phase: 'complete', closed: candidates.length, stillActive: remaining, restoreFile }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
