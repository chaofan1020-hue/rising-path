/**
 * Replay collector close events that the incremental sync skipped.
 *
 * Background (2026-12-07): `shouldSkipClosedLegacyItem` dropped every close
 * event whose payload had no `source_key`. Legacy rows therefore kept
 * `is_active = true` forever unless their link also 404'd (e.g. ASML Workday
 * rows whose posting page still returns HTTP 200). The upstream feed exposes
 * those events when queried with `since=...&include_closed=true`.
 *
 * This script replays a bounded window of close events without touching the
 * main sync cursor. It only closes rows whose identity appears in the close
 * event, and only inside the event's own lane:
 *   - event with source_key  -> rows with the same source_key;
 *   - event without source_key -> rows with source_key IS NULL.
 * Open events are ignored.
 *
 * Usage:
 *   pnpm tsx scripts/replay-job-close-events.ts --since=2026-12-01
 *   pnpm tsx scripts/replay-job-close-events.ts --since=2026-12-01 --apply --confirm=CLOSE_SKIPPED_CLOSE_EVENTS
 */
import { config as loadDotenv } from 'dotenv';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

loadDotenv({ path: process.env.ENV_FILE || '.env.local' });

const WRITE_URL = (process.env.UPSTREAM_SUPABASE_URL || '').replace(/\/+$/, '');
const READ_URL = (process.env.SUPABASE_URL || WRITE_URL).replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const FEED_URL = process.env.JOBS_FEED_URL || '';
const FEED_KEY = process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY || '';
const PAGE_LIMIT = 500;
const IDENTITY_CHUNK = 100;

type FeedItem = {
  status?: string | null;
  sync_action?: string | null;
  closed_at?: string | null;
  company_name?: string | null;
  source_key?: string | null;
  external_job_id?: string | null;
  id?: string | null;
  source_url?: string | null;
  apply_url?: string | null;
};

type CloseGroup = {
  company: string;
  sourceKey: string;
  externalIds: Set<string>;
  sourceUrls: Set<string>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function hasCloseSignal(item: FeedItem): boolean {
  const status = text(item.status).toLowerCase();
  return item.sync_action === 'close'
    || status === 'closed'
    || status === 'close'
    || Boolean(text(item.closed_at));
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return true;
  }
}

async function rest<T>(base: string, pathAndQuery: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${base}/rest/v1/${pathAndQuery}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${body.slice(0, 500)}`);
  return (body ? JSON.parse(body) : null) as T;
}

function args() {
  const sinceArg = process.argv.find((arg) => arg.startsWith('--since='))?.split('=')[1];
  const since = sinceArg || new Date(Date.now() - 14 * 24 * 3600e3).toISOString();
  const cursor = process.argv.find((arg) => arg.startsWith('--cursor='))?.split('=')[1] || undefined;
  const companies = (process.argv.find((arg) => arg.startsWith('--companies='))?.split('=')[1] || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const maxPagesArg = Number(process.argv.find((arg) => arg.startsWith('--max-pages='))?.split('=')[1]);
  return {
    since,
    cursor,
    companies,
    apply: process.argv.includes('--apply'),
    confirm: process.argv.find((arg) => arg.startsWith('--confirm='))?.split('=')[1] || null,
    maxPages: Number.isFinite(maxPagesArg) && maxPagesArg > 0 ? Math.floor(maxPagesArg) : 100,
  };
}

async function fetchPage(since: string, cursor?: string): Promise<{ items: FeedItem[]; cursor?: string; hasMore: boolean }> {
  const params = new URLSearchParams({ include_closed: 'true', limit: String(PAGE_LIMIT) });
  if (cursor) params.set('cursor', cursor);
  else params.set('since', since);
  const response = await fetch(`${FEED_URL}?${params.toString()}`, {
    headers: { Accept: 'application/json', 'X-Integration-Key': FEED_KEY },
  });
  if (!response.ok) throw new Error(`Feed HTTP ${response.status}`);
  const payload = await response.json() as { items?: FeedItem[]; next_cursor?: string | null; has_more?: boolean };
  return {
    items: Array.isArray(payload.items) ? payload.items : [],
    cursor: payload.next_cursor || undefined,
    hasMore: payload.has_more === true && Boolean(payload.next_cursor),
  };
}

function collectGroups(items: FeedItem[]): Map<string, CloseGroup> {
  const groups = new Map<string, CloseGroup>();
  for (const item of items) {
    if (!hasCloseSignal(item)) continue;
    const company = text(item.company_name);
    const sourceKey = text(item.source_key);
    const externalId = text(item.external_job_id) || text(item.id);
    const sourceUrl = text(item.source_url) || text(item.apply_url);
    if (!company || (!externalId && !sourceUrl)) continue;
    const key = `${company}\u0000${sourceKey}`;
    const group = groups.get(key) || { company, sourceKey, externalIds: new Set<string>(), sourceUrls: new Set<string>() };
    if (externalId) group.externalIds.add(externalId);
    if (sourceUrl) group.sourceUrls.add(sourceUrl);
    groups.set(key, group);
  }
  return groups;
}

function quotedList(values: string[]): string {
  return values.map((value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',');
}

function chunked<T>(values: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) output.push(values.slice(index, index + size));
  return output;
}

async function findActiveRows(group: CloseGroup): Promise<number[]> {
  const ids = new Set<number>();
  const laneParams = new URLSearchParams({
    select: 'id',
    source_system: 'eq.collector_feed',
    company: `eq.${group.company}`,
    is_active: 'eq.true',
    display_status: 'neq.manual_hold',
  });
  if (group.sourceKey) laneParams.set('source_key', `eq.${group.sourceKey}`);
  else laneParams.set('source_key', 'is.null');

  const queries: string[] = [];
  for (const values of chunked([...group.externalIds], 20)) {
    const params = new URLSearchParams(laneParams);
    params.set('external_job_id', `in.(${quotedList(values)})`);
    queries.push(params.toString());
  }
  for (const field of ['source_url', 'job_url'] as const) {
    for (const values of chunked([...group.sourceUrls], 10)) {
      const params = new URLSearchParams(laneParams);
      params.set(field, `in.(${quotedList(values)})`);
      queries.push(params.toString());
    }
  }

  for (const query of queries) {
    const rows = await rest<Array<{ id: number }>>(READ_URL, `jobs_v3?${query}`);
    for (const row of rows || []) ids.add(row.id);
  }
  return [...ids];
}

async function applyClose(ids: number[]): Promise<void> {
  const now = new Date().toISOString();
  for (let offset = 0; offset < ids.length; offset += IDENTITY_CHUNK) {
    const list = ids.slice(offset, offset + IDENTITY_CHUNK).join(',');
    await rest(WRITE_URL, `jobs_v3?id=in.(${list})&is_active=eq.true`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ is_active: false, is_closed: true, updated_at: now }),
    });
    await rest(WRITE_URL, `job_sync_records?job_id=in.(${list})`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        availability_status: 'closed',
        link_health: 'closed',
        last_link_error: '上游关闭事件补放：增量同步曾跳过无 source_key 的关闭事件（2026-12-07）',
        availability_checked_at: now,
        updated_at: now,
      }),
    });
  }
}

async function main() {
  const options = args();
  if (!SERVICE_KEY || !FEED_KEY || !FEED_URL) throw new Error('缺少 SUPABASE_SERVICE_ROLE_KEY / JOBS_FEED_URL / JOBS_FEED_API_KEY');
  if (options.apply && isLoopback(WRITE_URL)) throw new Error(`拒绝写入回环地址 ${WRITE_URL}`);
  if (options.apply && options.confirm !== 'CLOSE_SKIPPED_CLOSE_EVENTS') {
    throw new Error('写操作需要 --confirm=CLOSE_SKIPPED_CLOSE_EVENTS');
  }

  console.log(JSON.stringify({ phase: 'start', since: options.since, cursor: options.cursor || null, companies: options.companies.length ? options.companies : 'all', apply: options.apply, read: READ_URL, write: options.apply ? WRITE_URL : '(dry-run)' }));
  const seen = new Set<number>();
  const byCompany: Record<string, number> = {};
  let pages = 0;
  let closedEvents = 0;
  let matched = 0;
  let applied = 0;
  let cursor: string | undefined = options.cursor;
  const appliedIds: number[] = [];
  let restoreFile: string | null = null;
  if (options.apply) {
    mkdirSync('tmp', { recursive: true });
    restoreFile = path.join('tmp', `replayed-close-events-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(restoreFile, JSON.stringify({ since: options.since, ids: [], byCompany: {} }, null, 2), 'utf8');
    console.log(JSON.stringify({ phase: 'restore-file', file: restoreFile }));
  }

  do {
    const page = await fetchPage(options.since, cursor);
    pages += 1;
    closedEvents += page.items.filter(hasCloseSignal).length;
    const companyFilter = new Set(options.companies);
    const groups = collectGroups(page.items);
    const pageIds: number[] = [];
    for (const group of groups.values()) {
      if (companyFilter.size > 0 && !companyFilter.has(group.company)) continue;
      for (const id of await findActiveRows(group)) {
        if (seen.has(id)) continue;
        seen.add(id);
        pageIds.push(id);
        matched += 1;
        byCompany[group.company] = (byCompany[group.company] || 0) + 1;
      }
    }
    if (options.apply && pageIds.length > 0) {
      await applyClose(pageIds);
      applied += pageIds.length;
      appliedIds.push(...pageIds);
      writeFileSync(restoreFile!, JSON.stringify({ since: options.since, ids: appliedIds, byCompany }, null, 2), 'utf8');
    }
    console.log(JSON.stringify({
      phase: 'page',
      page: pages,
      items: page.items.length,
      closed_events: page.items.filter(hasCloseSignal).length,
      matched_total: matched,
      applied_total: applied,
      has_more: page.hasMore,
      cursor: page.cursor || null,
    }));
    cursor = page.cursor;
    if (!page.hasMore || pages >= options.maxPages) break;
  } while (true);

  const ids = [...seen];
  const topCompanies = Object.entries(byCompany).sort((a, b) => b[1] - a[1]).slice(0, 20);
  console.log(JSON.stringify({ phase: 'classified', pages, closedEvents, matched: ids.length, applied, topCompanies }, null, 2));

  if (!options.apply) {
    console.log(JSON.stringify({ phase: 'dry-run', message: '未写入；确认后加 --apply --confirm=CLOSE_SKIPPED_CLOSE_EVENTS' }));
    return;
  }
  console.log(JSON.stringify({ phase: 'complete', pages, closedEvents, matched: ids.length, applied, restoreFile }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
