/**
 * Stage S9-1 · Zero-AI, lock-free keyset backfill for `jobs_v3.specialty_domain`
 * and `jobs_v3.specialty_tags`.
 *
 * Safety invariants:
 *   - Default mode is DRY-RUN (`--apply` required to write).
 *   - Touches ONLY `specialty_domain` and `specialty_tags`; never modifies
 *     `is_active`, `is_closed`, `display_status`, `job_function`, or any
 *     lifecycle/content column.
 *   - Supports keyset pagination (`id > cursor`) and optional `--only-null`
 *     resumability + `--limit=N` canary batches.
 *   - Supports `--prod-ssh` for direct batched SQL updates over SSH tunnel
 *     against `liorvix-supabase-db`, or standard Supabase env credentials.
 *
 * Usage:
 *   # 1) Dry-run canary on 10,000 rows via prod SSH
 *   pnpm exec tsx scripts/backfill-job-specialty.ts --prod-ssh --limit=10000
 *
 *   # 2) Full production backfill + facets refresh (only after migration 0218)
 *   pnpm exec tsx scripts/backfill-job-specialty.ts --prod-ssh --only-null --apply --refresh-facets
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  classifyJobSpecialty,
  SPECIALTY_TRACK_VALUES,
  type SpecialtyDomain,
  type SpecialtyTrack,
} from '../src/lib/job-specialty';
import { getSupabaseClient } from '../src/storage/database/supabase-client';

interface BackfillRow {
  id: number;
  title: string;
  company: string | null;
}

interface SshConfig {
  host: string;
  key: string;
}

function readSshConfig(): SshConfig {
  const envText = fs.readFileSync('.deploy.env', 'utf8');
  const env: Record<string, string> = {};
  for (const line of envText.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  if (!env.PROD_HOST || !env.PROD_SSH_KEY) {
    throw new Error('Missing PROD_HOST or PROD_SSH_KEY in .deploy.env');
  }
  return { host: env.PROD_HOST, key: env.PROD_SSH_KEY };
}

function runProdPsql(ssh: SshConfig, sql: string, extraFlags: string[] = []): string {
  const cmd = `sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres ${extraFlags.join(' ')}`;
  return execFileSync(
    'ssh',
    ['-i', ssh.key, '-o', 'StrictHostKeyChecking=no', ssh.host, cmd],
    { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000 },
  );
}

function parseIntArg(prefix: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const n = Number.parseInt(hit.slice(prefix.length), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function sqlLiteral(value: string | null): string {
  if (value === null) return 'NULL';
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlTextArray(values: readonly string[]): string {
  if (values.length === 0) return `ARRAY[]::text[]`;
  return `ARRAY[${values.map((v) => sqlLiteral(v)).join(',')}]::text[]`;
}

async function fetchBatchSupabase(
  afterId: number,
  batchSize: number,
  onlyNull: boolean,
): Promise<BackfillRow[]> {
  const client = getSupabaseClient();
  let q = client
    .from('jobs_v3')
    .select('id,title,company')
    .eq('is_active', true)
    .gt('id', afterId)
    .order('id', { ascending: true })
    .limit(batchSize);
  if (onlyNull) q = q.is('specialty_tags', null);
  const { data, error } = await q;
  if (error) throw new Error(`Supabase fetch failed: ${error.message}`);
  return (data ?? []) as BackfillRow[];
}

function fetchBatchSsh(
  ssh: SshConfig,
  afterId: number,
  batchSize: number,
  onlyNull: boolean,
): BackfillRow[] {
  const nullClause = onlyNull ? 'AND specialty_tags IS NULL' : '';
  const sql = `
    SELECT id, replace(replace(coalesce(title, ''), E'\\t', ' '), E'\\n', ' '),
           replace(replace(coalesce(company, ''), E'\\t', ' '), E'\\n', ' ')
    FROM public.jobs_v3
    WHERE is_active = true
      AND coalesce(is_closed, false) = false
      AND id > ${afterId}
      ${nullClause}
    ORDER BY id ASC
    LIMIT ${batchSize};
  `;
  const raw = runProdPsql(ssh, sql, ['-A', '-F', "$'\\t'", '-t']);
  const out: BackfillRow[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const id = Number(parts[0]);
    if (!Number.isFinite(id)) continue;
    out.push({ id, title: parts[1] ?? '', company: parts[2] || null });
  }
  return out;
}

async function applyBatchSupabase(
  updates: Array<{ id: number; domain: SpecialtyDomain | null; tracks: SpecialtyTrack[] }>,
): Promise<void> {
  const client = getSupabaseClient();
  // Group identical (domain, tracks) pairs to minimize round trips cleanly.
  const groups = new Map<string, { domain: SpecialtyDomain | null; tracks: SpecialtyTrack[]; ids: number[] }>();
  for (const u of updates) {
    const key = `${u.domain ?? 'null'}|${u.tracks.join(',')}`;
    const existing = groups.get(key);
    if (existing) existing.ids.push(u.id);
    else groups.set(key, { domain: u.domain, tracks: u.tracks, ids: [u.id] });
  }
  for (const group of groups.values()) {
    const { error } = await client
      .from('jobs_v3')
      .update({
        specialty_domain: group.domain,
        specialty_tags: group.tracks,
      })
      .in('id', group.ids);
    if (error) throw new Error(`Supabase update failed: ${error.message}`);
  }
}

function applyBatchSsh(
  ssh: SshConfig,
  updates: Array<{ id: number; domain: SpecialtyDomain | null; tracks: SpecialtyTrack[] }>,
): void {
  if (updates.length === 0) return;
  const tuples = updates
    .map((u) => `(${u.id}::bigint, ${sqlLiteral(u.domain)}::text, ${sqlTextArray(u.tracks)})`)
    .join(',\n');
  const sql = `
    UPDATE public.jobs_v3 AS j
    SET specialty_domain = v.domain,
        specialty_tags = v.tags
    FROM (VALUES
      ${tuples}
    ) AS v(id, domain, tags)
    WHERE j.id = v.id;
  `;
  runProdPsql(ssh, sql, ['-v', 'ON_ERROR_STOP=1']);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const prodSsh = process.argv.includes('--prod-ssh');
  const onlyNull = process.argv.includes('--only-null');
  const refreshFacets = process.argv.includes('--refresh-facets');
  const batchSize = parseIntArg('--batch=', prodSsh ? 4000 : 1000);
  const limit = parseIntArg('--limit=', 0);
  const startId = parseIntArg('--after-id=', 0);

  const ssh = prodSsh ? readSshConfig() : null;
  console.log(
    `[backfill-job-specialty] mode=${apply ? 'APPLY' : 'DRY-RUN'} target=${prodSsh ? 'prod-ssh' : 'supabase-env'} onlyNull=${onlyNull} batch=${batchSize} limit=${limit || 'ALL'}`,
  );

  let cursor = startId;
  let scanned = 0;
  let written = 0;
  const domainCounts: Record<string, number> = { tech: 0, finance: 0, other: 0, excluded: 0 };
  const trackCounts = new Map<SpecialtyTrack, number>();
  for (const t of SPECIALTY_TRACK_VALUES) trackCounts.set(t, 0);

  const startedAt = Date.now();
  while (true) {
    const take = limit > 0 ? Math.min(batchSize, limit - scanned) : batchSize;
    if (take <= 0) break;
    const rows = ssh
      ? fetchBatchSsh(ssh, cursor, take, onlyNull)
      : await fetchBatchSupabase(cursor, take, onlyNull);
    if (rows.length === 0) break;

    const updates = rows.map((row) => {
      const res = classifyJobSpecialty({ title: row.title, company: row.company });
      if (res.domain) domainCounts[res.domain] += 1;
      else domainCounts.excluded += 1;
      for (const t of res.tracks) trackCounts.set(t, (trackCounts.get(t) ?? 0) + 1);
      return { id: row.id, domain: res.domain, tracks: res.tracks };
    });

    if (apply) {
      if (ssh) applyBatchSsh(ssh, updates);
      else await applyBatchSupabase(updates);
      written += updates.length;
    }

    scanned += rows.length;
    cursor = rows[rows.length - 1].id;
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `  scanned=${scanned} written=${written} last_id=${cursor} elapsed=${elapsedSec}s (tech=${domainCounts.tech} fin=${domainCounts.finance} other=${domainCounts.other} excl=${domainCounts.excluded})`,
    );
    if (rows.length < take) break;
  }

  console.log('\n--- Summary ---');
  console.log(`Total scanned: ${scanned}, written: ${written}`);
  console.log('Domains:', domainCounts);
  console.log('Tracks:');
  for (const t of SPECIALTY_TRACK_VALUES) {
    console.log(`  ${t.padEnd(22)} ${trackCounts.get(t) ?? 0}`);
  }

  if (apply && refreshFacets) {
    console.log('\nRefreshing job_facet_counts...');
    if (ssh) {
      runProdPsql(ssh, 'SELECT public.refresh_job_facets();', ['-v', 'ON_ERROR_STOP=1']);
    } else {
      const { error } = await getSupabaseClient().rpc('refresh_job_facets');
      if (error) throw new Error(`refresh_job_facets failed: ${error.message}`);
    }
    console.log('refresh_job_facets() completed.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
