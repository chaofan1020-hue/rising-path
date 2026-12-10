/**
 * Diagnose and repair scraped shell/nav/chrome pollution stored in `jobs_v3.description`.
 *
 * Usage:
 *   pnpm exec tsx scripts/repair-polluted-descriptions.ts --limit=500
 *   pnpm exec tsx scripts/repair-polluted-descriptions.ts --limit=5000 --company=DigitalOcean
 *   pnpm exec tsx scripts/repair-polluted-descriptions.ts --limit=5000 --greenhouse-only --apply
 *   pnpm exec tsx scripts/repair-polluted-descriptions.ts --limit=5000 --apply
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
  parseGreenhouseTarget,
} from '../src/lib/job-description-enrichment';
import { detectPollutedDescription } from '../src/lib/job-description-quality';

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
        return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^["']|["']$/g, '')];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const clean = arg.replace(/^--/, '');
    const eq = clean.indexOf('=');
    if (eq === -1) return [clean, 'true'];
    return [clean.slice(0, eq), clean.slice(eq + 1)];
  }),
);

const apply = args.get('apply') === 'true';
const allowLocal = args.get('allow-local') === 'true';
const greenhouseOnly = args.get('greenhouse-only') === 'true';
const limit = Math.max(1, Number(args.get('limit') ?? 1000));
const pageSize = Math.min(Math.max(1, Number(args.get('batch') ?? 200)), 500);
const concurrency = Math.max(1, Math.min(Number(args.get('concurrency') ?? 6), 16));
const company = args.get('company') ?? null;
const requestTimeoutMs = Math.max(3_000, Number(args.get('timeout') ?? 15_000));

const env = { ...loadEnv(), ...process.env };
const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}

const host = new URL(url).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

console.log(`target      ${new URL(url).origin} (${host})`);
console.log(`mode        ${apply ? 'APPLY' : 'dry-run'}`);
console.log(
  `limit       ${limit}, batch ${pageSize}, concurrency ${concurrency}${company ? `, company ${company}` : ''}${greenhouseOnly ? ', greenhouse-only' : ''}`,
);

if (apply && isLoopback && !allowLocal) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at localhost/loopback.\n' +
      'Export the target Supabase URL for a production run, or pass --allow-local explicitly for local testing.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

interface JobRow {
  id: number;
  title: string | null;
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

interface SampleSummary {
  id: number;
  company: string | null;
  title: string | null;
  reason: string;
  action: 'replace_with_greenhouse' | 'clear_to_null' | 'skip_fetch_error';
  official_preview_len: number | null;
  head: string;
}

const stats = {
  scanned: 0,
  polluted_found: 0,
  greenhouse_candidates: 0,
  replaced_with_official: 0,
  cleared_to_null: 0,
  http_errors: 0,
  write_failed: 0,
};

const byReason = new Map<string, number>();
const byCompany = new Map<string, number>();
const samples: SampleSummary[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchGreenhouseOfficial(target: { token: string; jobId: string }): Promise<
  | { kind: 'ok'; text: string }
  | { kind: 'missing' }
  | { kind: 'error' }
> {
  const apiUrl = greenhouseApiUrl(target);
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const response = await fetch(apiUrl, {
        headers: {
          accept: 'application/json',
          'user-agent': 'Liorvix-PollutedRepair/1.0 (+https://liorvix.com)',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.status === 404 || response.status === 410) {
        return { kind: 'missing' };
      }
      if (response.status === 429 || response.status >= 500) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      if (!response.ok) return { kind: 'error' };
      const payload = await response.json().catch(() => null);
      const parsed = extractGreenhouseDescription(payload);
      return parsed ? { kind: 'ok', text: parsed.text } : { kind: 'missing' };
    } catch {
      clearTimeout(timer);
      await sleep(300 * (attempt + 1));
    }
  }
  return { kind: 'error' };
}

function stripDescriptionEvidence(existing: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return existing;
  const fields = existing.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return existing;
  const nextFields = { ...(fields as Record<string, unknown>) };
  delete nextFields.description;
  return { ...existing, fields: nextFields };
}

async function handlePollutedRow(row: JobRow, reason: string): Promise<void> {
  stats.polluted_found += 1;
  byReason.set(reason, (byReason.get(reason) || 0) + 1);
  const companyName = row.company || '(unknown)';
  byCompany.set(companyName, (byCompany.get(companyName) || 0) + 1);

  const ghTarget = parseGreenhouseTarget({
    job_url: row.job_url,
    external_job_id: row.external_job_id,
    source_key: row.source_key,
  });

  if (ghTarget) {
    stats.greenhouse_candidates += 1;
    const fetched = await fetchGreenhouseOfficial(ghTarget);
    if (fetched.kind === 'ok') {
      if (samples.length < 10) {
        samples.push({
          id: row.id,
          company: row.company,
          title: row.title,
          reason,
          action: 'replace_with_greenhouse',
          official_preview_len: fetched.text.length,
          head: (row.description || '').slice(0, 140).replace(/\s+/g, ' '),
        });
      }
      if (apply) {
        const patch = descriptionPatch({
          text: fetched.text,
          existingEvidence: row.field_evidence,
          evidenceUrl: greenhouseJobUrl(ghTarget),
          verifiedAt: new Date().toISOString(),
          existingRow: row,
        });
        const { error } = await client
          .from('jobs_v3')
          .update(patch)
          .eq('id', row.id)
          .eq('is_active', true);
        if (error) {
          stats.write_failed += 1;
          console.error(`write failed ${row.id}: ${error.message}`);
          return;
        }
      }
      stats.replaced_with_official += 1;
      return;
    }

    if (fetched.kind === 'error') {
      stats.http_errors += 1;
      if (samples.length < 10) {
        samples.push({
          id: row.id,
          company: row.company,
          title: row.title,
          reason,
          action: 'skip_fetch_error',
          official_preview_len: null,
          head: (row.description || '').slice(0, 140).replace(/\s+/g, ' '),
        });
      }
      return;
    }
  }

  if (samples.length < 10) {
    samples.push({
      id: row.id,
      company: row.company,
      title: row.title,
      reason,
      action: 'clear_to_null',
      official_preview_len: null,
      head: (row.description || '').slice(0, 140).replace(/\s+/g, ' '),
    });
  }

  if (apply) {
    const clearPatch: Record<string, unknown> = {
      description: null,
      requirements_structured: null,
      requirements_structured_at: null,
      requirements_parser_version: null,
      field_evidence: stripDescriptionEvidence(row.field_evidence),
      updated_at: new Date().toISOString(),
    };
    const { error } = await client
      .from('jobs_v3')
      .update(clearPatch)
      .eq('id', row.id)
      .eq('is_active', true);
    if (error) {
      stats.write_failed += 1;
      console.error(`clear failed ${row.id}: ${error.message}`);
      return;
    }
  }
  stats.cleared_to_null += 1;
}

async function main() {
  let cursor = 2_147_483_647;

  while (stats.scanned < limit) {
    const remaining = limit - stats.scanned;
    let query = client
      .from('jobs_v3')
      .select('id,title,company,job_url,external_job_id,source_key,description,field_evidence,salary_range,experience_min_years,experience_max_years,experience_text,workplace_type')
      .eq('is_active', true)
      .eq('is_closed', false)
      .not('description', 'is', null)
      .lt('id', cursor)
      .order('id', { ascending: false })
      .limit(Math.min(pageSize, remaining));

    if (company) query = query.eq('company', company);
    if (greenhouseOnly) query = query.ilike('external_job_id', 'greenhouse:%');

    const { data, error } = await query;
    if (error) throw new Error(`select failed: ${error.message}`);
    const rows = (data ?? []) as JobRow[];
    if (rows.length === 0) break;

    stats.scanned += rows.length;
    cursor = rows[rows.length - 1].id;

    const pollutedRows: Array<{ row: JobRow; reason: string }> = [];
    for (const row of rows) {
      const check = detectPollutedDescription(row.description);
      if (check.polluted) {
        pollutedRows.push({ row, reason: check.reason || 'unknown' });
      }
    }

    for (let i = 0; i < pollutedRows.length; i += concurrency) {
      const chunk = pollutedRows.slice(i, i + concurrency);
      await Promise.all(chunk.map(({ row, reason }) => handlePollutedRow(row, reason)));
    }

    if (rows.length < Math.min(pageSize, remaining)) break;
  }

  const report = {
    stats,
    by_reason: Object.fromEntries([...byReason.entries()].sort((a, b) => b[1] - a[1])),
    by_company: Object.fromEntries([...byCompany.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)),
    samples,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!apply) {
    console.log('\nDry-run only. Re-run with --apply against target DB to write.');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
