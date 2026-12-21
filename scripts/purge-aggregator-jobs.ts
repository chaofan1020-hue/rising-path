/**
 * Auditable production cleanup for non-direct aggregator / staffing / gig /
 * ATS-sandbox jobs (Q1-1 / D8).
 *
 * Usage:
 *   pnpm exec tsx scripts/purge-aggregator-jobs.ts              # fast dry-run (default)
 *   pnpm exec tsx scripts/purge-aggregator-jobs.ts --apply      # close active rows in prod DB
 *   pnpm exec tsx scripts/purge-aggregator-jobs.ts --apply --skip-facets
 *
 * Safety guarantees:
 * - Dry-run by default; zero writes without `--apply`.
 * - Refuses `--apply` against loopback/read-only proxy URLs (`127.0.0.1` / `localhost`)
 *   unless `--allow-local-write` is explicitly supplied.
 * - Soft-closes rows (`is_active=false, is_closed=true`) instead of hard DELETE
 *   so user applications, bookmarks, and foreign keys remain intact.
 * - Saves a rollback manifest of every closed `job_id` to `.tmp/purge-aggregator-backup-<ts>.json`.
 * - Prints exact upstream collector `ats_boards` SQL for `47.83.172.45` so the
 *   crawler stops fetching those boards as well.
 */

import { config as loadEnv } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  getBlockedAggregatorSourceKeys,
  isKnownAggregatorOrSpamCompany,
  TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES,
} from '@/lib/job-aggregator-filter';

loadEnv({ path: '.env.local' });
loadEnv();

interface CliOptions {
  apply: boolean;
  allowLocalWrite: boolean;
  skipFacets: boolean;
  batchSize: number;
}

function parseArgs(argv: string[]): CliOptions {
  let apply = false;
  let allowLocalWrite = false;
  let skipFacets = false;
  let batchSize = 500;
  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') apply = false;
    else if (arg === '--allow-local-write') allowLocalWrite = true;
    else if (arg === '--skip-facets') skipFacets = true;
    else if (arg.startsWith('--batch=')) {
      const parsed = Number.parseInt(arg.slice('--batch='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 2000) batchSize = parsed;
    }
  }
  return { apply, allowLocalWrite, skipFacets, batchSize };
}

function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

interface CompanyRow {
  id: number;
  name: string;
  domain: string | null;
}

interface BlockedSummary {
  company: string;
  companyId: number | null;
  sourceKeys: string[];
  activeCount: number;
}

async function mapConcurrent<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(items.length, 1)) }, () => worker()));
  return results;
}

async function loadBlockedCompanies(sb: SupabaseClient): Promise<CompanyRow[]> {
  const matched: CompanyRow[] = [];
  for (let offset = 0; offset < 20_000; offset += 1000) {
    const { data, error } = await sb
      .from('companies')
      .select('id,name,domain')
      .order('id', { ascending: true })
      .range(offset, offset + 999);
    if (error) throw new Error(`Failed to scan companies: ${error.message}`);
    const batch = (data ?? []) as CompanyRow[];
    if (batch.length === 0) break;
    for (const row of batch) {
      if (isKnownAggregatorOrSpamCompany(row.name)) matched.push(row);
    }
    if (batch.length < 1000) break;
  }
  return matched;
}

async function probeCompanyActiveCount(sb: SupabaseClient, comp: CompanyRow): Promise<BlockedSummary> {
  const [{ count, error }, sampleRes] = await Promise.all([
    sb
      .from('jobs_v3')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', comp.id)
      .eq('is_active', true),
    sb
      .from('jobs_v3')
      .select('source_key')
      .eq('company_id', comp.id)
      .eq('is_active', true)
      .not('source_key', 'is', null)
      .limit(5),
  ]);
  if (error) throw new Error(`Failed counting jobs_v3 for company_id=${comp.id}: ${error.message}`);
  const keys = [
    ...new Set(
      ((sampleRes.data ?? []) as Array<{ source_key: string | null }>)
        .map((r) => r.source_key)
        .filter((k): k is string => Boolean(k)),
    ),
  ].sort();
  return {
    company: comp.name,
    companyId: comp.id,
    sourceKeys: keys,
    activeCount: count ?? 0,
  };
}

async function fetchActiveIdsByCompanyId(sb: SupabaseClient, companyId: number): Promise<number[]> {
  const ids: number[] = [];
  let lastId = 0;
  for (;;) {
    const { data, error } = await sb
      .from('jobs_v3')
      .select('id')
      .eq('company_id', companyId)
      .eq('is_active', true)
      .gt('id', lastId)
      .order('id', { ascending: true })
      .limit(1000);
    if (error) throw new Error(`Failed scanning jobs_v3 for company_id=${companyId}: ${error.message}`);
    const rows = (data ?? []) as Array<{ id: number }>;
    if (rows.length === 0) break;
    for (const r of rows) ids.push(r.id);
    lastId = rows[rows.length - 1].id;
    if (rows.length < 1000) break;
  }
  return ids;
}

function buildCollectorDisableSql(sourceKeys: Iterable<string>): string {
  const keys = [...new Set([...getBlockedAggregatorSourceKeys(), ...sourceKeys].filter(Boolean))].sort();
  const tuples = keys
    .map((key) => {
      const colon = key.indexOf(':');
      if (colon <= 0) return null;
      const ats = key.slice(0, colon).replace(/'/g, "''");
      const token = key.slice(colon + 1).replace(/'/g, "''");
      return `('${ats}', '${token}')`;
    })
    .filter((v): v is string => Boolean(v));

  return [
    '-- Run on collector PostgreSQL (47.83.172.45) to permanently block non-direct boards',
    "-- (uses status='blocked' so janitor.py will NOT auto-revive disabled/paused boards):",
    'UPDATE ats_boards',
    "SET status = 'blocked', last_error = 'Q1-1/D8: blocked non-direct board', updated_at = now()",
    `WHERE (vendor, token) IN (\n  ${tuples.join(',\n  ')}\n);`,
  ].join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  console.log(`[purge-aggregator-jobs] target=${supabaseUrl} mode=${opts.apply ? 'APPLY' : 'DRY-RUN'}`);
  if (opts.apply && isLoopbackUrl(supabaseUrl) && !opts.allowLocalWrite) {
    throw new Error(
      'Refusing --apply against loopback/read-only proxy SUPABASE_URL. Point SUPABASE_URL to the writable target DB (or pass --allow-local-write for local test DB).',
    );
  }

  const sb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const matchedCompanies = await loadBlockedCompanies(sb);
  console.log(`[purge-aggregator-jobs] matched ${matchedCompanies.length} blocked companies in \`companies\``);

  const probed = await mapConcurrent(matchedCompanies, 8, (comp) => probeCompanyActiveCount(sb, comp));
  const summaries = probed.filter((s) => s.activeCount > 0).sort((a, b) => b.activeCount - a.activeCount);
  const discoveredSourceKeys = new Set<string>();
  for (const s of summaries) {
    for (const sk of s.sourceKeys) discoveredSourceKeys.add(sk);
  }

  // Fast check for any active rows whose company_id is NULL but company matches a top blocked display name.
  const unlinkedRes = await sb
    .from('jobs_v3')
    .select('id', { count: 'exact', head: true })
    .is('company_id', null)
    .in('company', [...TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES])
    .eq('is_active', true);
  const unlinkedCount = unlinkedRes.error ? 0 : (unlinkedRes.count ?? 0);

  const totalActive = summaries.reduce((sum, s) => sum + s.activeCount, 0) + unlinkedCount;

  console.log('\n--- Breakdown by blocked entity ---');
  for (const s of summaries) {
    console.log(
      `  ${String(s.activeCount).padStart(6)} | cid=${String(s.companyId ?? '-').padStart(5)} | ${s.company.padEnd(40)} | ${s.sourceKeys.join(', ') || '-'}`,
    );
  }
  if (unlinkedCount > 0) {
    console.log(`  ${String(unlinkedCount).padStart(6)} | cid=    - | [company_id IS NULL top display names]`);
  }
  console.log(`Total active non-direct jobs to soft-close: ${totalActive}`);

  console.log('\n' + buildCollectorDisableSql(discoveredSourceKeys) + '\n');

  if (!opts.apply) {
    console.log('[purge-aggregator-jobs] DRY-RUN complete. No database rows were modified.');
    console.log('Re-run against writable production DB with `--apply` to soft-close these rows.');
    return;
  }

  if (totalActive === 0) {
    console.log('[purge-aggregator-jobs] Nothing to close.');
    return;
  }

  console.log('[purge-aggregator-jobs] Collecting active job IDs for rollback manifest...');
  const uniqueIds = new Set<number>();
  const companyIdLists = await mapConcurrent(summaries, 4, (s) =>
    s.companyId != null ? fetchActiveIdsByCompanyId(sb, s.companyId) : Promise.resolve([]),
  );
  for (const list of companyIdLists) {
    for (const id of list) uniqueIds.add(id);
  }
  if (unlinkedCount > 0) {
    let lastId = 0;
    for (;;) {
      const { data, error } = await sb
        .from('jobs_v3')
        .select('id')
        .is('company_id', null)
        .in('company', [...TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES])
        .eq('is_active', true)
        .gt('id', lastId)
        .order('id', { ascending: true })
        .limit(1000);
      if (error) throw new Error(`Failed scanning unlinked rows: ${error.message}`);
      const rows = (data ?? []) as Array<{ id: number }>;
      if (rows.length === 0) break;
      for (const r of rows) uniqueIds.add(r.id);
      lastId = rows[rows.length - 1].id;
      if (rows.length < 1000) break;
    }
  }
  const allIds = [...uniqueIds].sort((a, b) => a - b);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.resolve(process.cwd(), '.tmp');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `purge-aggregator-backup-${stamp}.json`);
  fs.writeFileSync(
    backupPath,
    JSON.stringify(
      {
        created_at: new Date().toISOString(),
        target: supabaseUrl,
        total_ids: allIds.length,
        summaries,
        job_ids: allIds,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`[purge-aggregator-jobs] Saved rollback manifest: ${backupPath}`);

  const nowIso = new Date().toISOString();
  let closedV3 = 0;
  for (let i = 0; i < allIds.length; i += opts.batchSize) {
    const chunk = allIds.slice(i, i + opts.batchSize);
    const { error } = await sb
      .from('jobs_v3')
      .update({ is_active: false, is_closed: true, updated_at: nowIso })
      .in('id', chunk)
      .eq('is_active', true);
    if (error) throw new Error(`Failed closing jobs_v3 batch at offset ${i}: ${error.message}`);
    closedV3 += chunk.length;
    if (closedV3 % 5000 === 0 || closedV3 === allIds.length) {
      console.log(`[purge-aggregator-jobs] closed jobs_v3: ${closedV3}/${allIds.length}`);
    }
  }

  // Best-effort mirror to legacy `jobs` table if rows share the same IDs.
  let closedLegacy = 0;
  for (let i = 0; i < allIds.length; i += opts.batchSize) {
    const chunk = allIds.slice(i, i + opts.batchSize);
    const { error } = await sb
      .from('jobs')
      .update({ is_active: false, is_closed: true, updated_at: nowIso })
      .in('id', chunk)
      .eq('is_active', true);
    if (!error) closedLegacy += chunk.length;
  }
  console.log(`[purge-aggregator-jobs] mirrored close to legacy \`jobs\` batches: ${closedLegacy}`);

  if (!opts.skipFacets) {
    console.log('[purge-aggregator-jobs] refreshing job_facet_counts via refresh_job_facets()...');
    const { error: facetErr } = await sb.rpc('refresh_job_facets');
    if (facetErr) console.warn(`[purge-aggregator-jobs] refresh_job_facets warning: ${facetErr.message}`);
    else console.log('[purge-aggregator-jobs] refresh_job_facets() OK');
  }

  console.log('[purge-aggregator-jobs] APPLY complete.');
}

main().catch((err) => {
  console.error('[purge-aggregator-jobs] FAILED:', err);
  process.exit(1);
});
