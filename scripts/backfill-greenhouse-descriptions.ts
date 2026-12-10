/**
 * Fill empty job descriptions from the official Greenhouse job API.
 *
 * Measured on production 2026-12-08: 75,375 active jobs had no description;
 * 60,902 of them (81%) are Greenhouse postings whose official payload carries
 * the full body. The collector stored the list row and never fetched the
 * posting, so every one of these rows renders as "官网未提供正文" and parses to
 * zero structured sections.
 *
 * What this does (and does not) touch:
 *   - writes `description` only when the column is still null/empty
 *   - records provenance in `field_evidence.fields.description`
 *   - nulls `requirements_structured*` so the hook that rebuilds structures
 *     (store-side cron, or `scripts/jobs/repair_structured_remote.py`) sees the
 *     row again — a row that keeps `item_count: 0` is never re-selected
 *   - never touches `is_active` / `is_closed` / `display_status` / `last_seen_at`
 *
 * Safety rails:
 *   - dry-run by default; `--apply` is required to write
 *   - refuses to write against the local read-only proxy (loopback URL), so a
 *     canary cannot silently land in the dev view
 *   - resumable: enriched rows stop matching the selection
 *   - ids already proven gone (`tmp/greenhouse-404-ids.txt`) are skipped without
 *     a network call, but they still count towards `--limit`; pass a larger
 *     limit once that file grows
 *
 * Usage:
 *   npx tsx scripts/backfill-greenhouse-descriptions.ts --limit=20
 *   npx tsx scripts/backfill-greenhouse-descriptions.ts --limit=20 --apply
 *   npx tsx scripts/backfill-greenhouse-descriptions.ts --apply --concurrency=8
 *   npx tsx scripts/backfill-greenhouse-descriptions.ts --apply --company="Couchbase, Inc."
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import {
  descriptionPatch,
  extractGreenhouseDescription,
  greenhouseApiUrl,
  greenhouseJobUrl,
  needsDescription,
  parseGreenhouseTarget,
} from '../src/lib/job-description-enrichment';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, '').split('=');
    return [key, value ?? 'true'];
  }),
);

const apply = args.get('apply') === 'true';
const limit = Number(args.get('limit') ?? 200);
const pageSize = Math.min(Number(args.get('batch') ?? 200), 500);
const concurrency = Math.max(1, Math.min(Number(args.get('concurrency') ?? 6), 16));
const company = args.get('company') ?? null;
const order = args.get('order') === 'oldest' ? 'oldest' : 'newest';
const requestTimeoutMs = Number(args.get('timeout') ?? 20000);
const retries = Math.max(0, Number(args.get('retries') ?? 2));

const env = { ...loadEnv(), ...process.env };
const url = env.SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}

const host = new URL(url).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

console.log(`target      ${url} (${host})`);
console.log(`mode        ${apply ? 'APPLY' : 'dry-run'}`);
console.log(`limit       ${limit}, batch ${pageSize}, concurrency ${concurrency}, order ${order}${company ? `, company ${company}` : ''}`);

if (apply && isLoopback) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at the local read-only proxy.\n' +
      'Export the production URL for a write run, so the canary cannot land in the wrong database.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

interface Row {
  id: number;
  company: string | null;
  job_url: string | null;
  external_job_id: string | null;
  source_key: string | null;
  description: string | null;
  field_evidence: Record<string, unknown> | null;
  salary_range: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  experience_text: string | null;
  workplace_type: string | null;
}

const stats = {
  scanned: 0,
  candidates: 0,
  fetched: 0,
  no_target: 0,
  not_found_at_source: 0,
  no_usable_body: 0,
  written: 0,
  write_failed: 0,
  skipped_because_filled: 0,
  skipped_known_dead: 0,
  http_errors: 0,
  bytes: 0,
};

/**
 * Jobs a previous run already proved gone at the official source. They keep an
 * empty description (nothing to write), so they stay in the selection set and
 * would otherwise be re-fetched on every run. Skipping them client-side keeps
 * the request budget for rows that can actually be filled.
 */
function loadKnownDead(): Set<number> {
  const file = path.join(repoRoot, 'tmp', 'greenhouse-404-ids.txt');
  if (!fs.existsSync(file)) return new Set();
  return new Set(
    fs.readFileSync(file, 'utf8')
      .split(/\s+/)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value > 0),
  );
}

const knownDead = loadKnownDead();

/**
 * Jobs whose posting no longer exists at the official source. They stay
 * untouched (an empty body is honest), but the ids are worth keeping: they are
 * evidence for the link-health / closing rules, which is a separate workflow.
 */
const notFoundIds: number[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOfficial(target: { token: string; jobId: string }): Promise<
  | { kind: 'ok'; text: string }
  | { kind: 'missing' }
  | { kind: 'unusable' }
  | { kind: 'error'; status: number | null; reason: string }
> {
  const api = greenhouseApiUrl(target);
  let lastError = '';
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(api, {
        headers: { 'user-agent': 'Liorvix-JobBackfill/1.0 (+https://liorvix.com)' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.status === 404 || response.status === 410) {
        stats.fetched += 1;
        return { kind: 'missing' };
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = `HTTP ${response.status}`;
        await sleep(400 * (attempt + 1) + Math.floor(Math.random() * 300));
        continue;
      }
      if (!response.ok) {
        stats.http_errors += 1;
        return { kind: 'error', status: response.status, reason: `HTTP ${response.status}` };
      }
      const payload = await response.json().catch(() => null);
      stats.fetched += 1;
      const parsed = extractGreenhouseDescription(payload);
      if (!parsed) return { kind: 'unusable' };
      return { kind: 'ok', text: parsed.text };
    } catch (error) {
      clearTimeout(timer);
      lastError = error instanceof Error ? error.message : String(error);
      await sleep(400 * (attempt + 1));
    }
  }
  stats.http_errors += 1;
  return { kind: 'error', status: null, reason: lastError || 'network error' };
}

async function writeDescription(row: Row, body: string, evidenceUrl: string): Promise<void> {
  const patch = descriptionPatch({
    text: body,
    existingEvidence: row.field_evidence,
    evidenceUrl,
    verifiedAt: new Date().toISOString(),
    existingRow: row,
  });
  const { error, count } = await client
    .from('jobs_v3')
    .update(patch, { count: 'exact' })
    .eq('id', row.id)
    .eq('is_active', true)
    .or('description.is.null,description.eq.');
  if (error) {
    stats.write_failed += 1;
    console.error(`write failed ${row.id}: ${error.message}`);
    return;
  }
  if (!count) {
    stats.skipped_because_filled += 1;
    return;
  }
  stats.written += 1;
}

async function enrich(row: Row): Promise<void> {
  if (!needsDescription(row.description)) {
    stats.skipped_because_filled += 1;
    return;
  }
  if (knownDead.has(row.id)) {
    stats.skipped_known_dead += 1;
    return;
  }
  const target = parseGreenhouseTarget(row);
  if (!target) {
    stats.no_target += 1;
    return;
  }
  const result = await fetchOfficial(target);
  if (result.kind === 'missing') { stats.not_found_at_source += 1; notFoundIds.push(row.id); return; }
  if (result.kind === 'unusable') { stats.no_usable_body += 1; return; }
  if (result.kind === 'error') {
    console.error(`fetch failed ${row.id}: ${result.reason}`);
    return;
  }
  stats.bytes += result.text.length;
  if (apply) await writeDescription(row, result.text, greenhouseJobUrl(target));
}

async function main() {
  const startedAt = Date.now();
  const newestFirst = order === 'newest';
  // jobs_v3.id is int4; the newest-first cursor starts at the column's max value.
  let cursor = newestFirst ? 2_147_483_647 : 0;

  while (stats.candidates < limit) {
    const remaining = limit - stats.candidates;
    let query = client
      .from('jobs_v3')
      .select('id,company,job_url,external_job_id,source_key,description,field_evidence,salary_range,experience_min_years,experience_max_years,experience_text,workplace_type')
      .eq('is_active', true)
      .eq('is_closed', false)
      .or('description.is.null,description.eq.')
      .ilike('external_job_id', 'greenhouse:%')
      .order('id', { ascending: !newestFirst })
      .limit(Math.min(pageSize, remaining));
    query = newestFirst ? query.lt('id', cursor) : query.gt('id', cursor);
    if (company) query = query.eq('company', company);

    const { data, error } = await query;
    if (error) throw new Error(`select failed: ${error.message}`);
    const rows = (data ?? []) as Row[];
    if (rows.length === 0) break;

    stats.scanned += rows.length;
    stats.candidates += rows.length;
    cursor = rows[rows.length - 1].id;

    for (let index = 0; index < rows.length; index += concurrency) {
      const chunk = rows.slice(index, index + concurrency);
      await Promise.all(chunk.map((row) => enrich(row)));
      const done = Math.min(stats.candidates, index + chunk.length);
      const rate = stats.candidates / Math.max(1, (Date.now() - startedAt) / 1000);
      process.stdout.write(
        `\rpage ${done}/${stats.candidates} · body ${stats.bytes ? Math.round(stats.bytes / 1000) : 0}k chars · written ${stats.written}` +
          ` · 404 ${stats.not_found_at_source} · unusable ${stats.no_usable_body} · errors ${stats.http_errors}` +
          ` · ${rate.toFixed(1)}/s   `,
      );
    }

    if (rows.length < Math.min(pageSize, remaining)) break;
  }

  console.log('\n');
  console.log(JSON.stringify(stats, null, 2));
  if (notFoundIds.length > 0) {
    const outFile = path.join(repoRoot, 'tmp', 'greenhouse-404-ids.txt');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    // Cumulative list: later runs merge with what earlier runs found instead of
    // overwriting, so the closing workflow always sees the full dead set.
    const previous = fs.existsSync(outFile)
      ? fs.readFileSync(outFile, 'utf8').split(/\s+/).map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)
      : [];
    const merged = [...new Set([...previous, ...notFoundIds])].sort((a, b) => a - b);
    fs.writeFileSync(outFile, `${merged.join('\n')}\n`, 'utf8');
    console.log(`\n${notFoundIds.length} jobs no longer exist at the official source; cumulative list (${merged.length}) in ${outFile}`);
  }
  if (!apply) console.log('\nDry-run only. Re-run with --apply to write.');
  else if (stats.written > 0) {
    console.log('\nStructured requirements were invalidated for the written rows (set to NULL).');
    console.log('The store-side parser only picks up NULL structures, so it will rebuild these on its');
    console.log('next runs; run the structure pass for an immediate, bounded repair:');
    console.log(`  python3 scripts/jobs/repair_structured_remote.py --apply --order newest --limit ${stats.written}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
