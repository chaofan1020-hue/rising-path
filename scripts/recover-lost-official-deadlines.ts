import { config as loadDotenv } from 'dotenv';
import { resolveJobDeadline } from '@/lib/job-deadline';
import { fetchSafeExternalPage, ExternalFetchError } from '@/lib/safe-external-fetch';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { jobWriteTable } from '@/lib/job-write-source';

loadDotenv({ path: '.env.local' });

/**
 * Recover deadlines whose value was wiped by the old feed-sync bug.
 *
 * Background: `job-sync.ts` used to null `valid_through`/`deadline_source` on
 * every feed poll while the evidence merge kept `deadline.status = verified`.
 * That left ~7.8k active jobs that say "verified" but show no date. The value is
 * not in the evidence blob (only the URL is), so the only honest recovery is to
 * re-fetch the official page and re-extract the labelled date.
 *
 * Safety rules mirror the production maintenance path:
 *  - only rows whose deadline evidence is `verified` and names an official URL;
 *  - only labelled text dates (`resolveJobDeadline` with official_description);
 *  - a fetch failure (403/429/timeout/blocked) changes nothing — inconclusive is
 *    not evidence of absence;
 *  - a successful fetch with no labelled date demotes the evidence to
 *    `pending_recheck` instead of inventing a value.
 *
 * Flags: --limit=N (default 100) --concurrency=N (default 5) --dry-run
 *        --batch=N (page size, max 500)
 */

function argument(name: string): string | null {
  const prefix = `--${name}=`;
  const value = process.argv.find((item) => item.startsWith(prefix));
  return value ? value.slice(prefix.length).trim() || null : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function boundedNumber(name: string, fallback: number, min: number, max: number): number {
  const raw = argument(name);
  if (raw == null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function deadlineEvidence(row: Record<string, unknown>): Record<string, unknown> | null {
  const fields = (row.field_evidence as Record<string, unknown> | null)?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const deadline = (fields as Record<string, unknown>).deadline;
  return deadline && typeof deadline === 'object' && !Array.isArray(deadline)
    ? deadline as Record<string, unknown>
    : null;
}

interface Candidate {
  id: number;
  company: string | null;
  evidenceUrl: string;
  evidenceKind: string | null;
}

interface Stats {
  scanned: number;
  recovered: number;
  notFound: number;
  fetchFailed: number;
  skipped: number;
}

const stats: Stats = { scanned: 0, recovered: 0, notFound: 0, fetchFailed: 0, skipped: 0 };

async function loadCandidates(limit: number, batch: number): Promise<Candidate[]> {
  const client = getSupabaseClient();
  const table = jobWriteTable();
  const candidates: Candidate[] = [];
  let offset = 0;
  while (candidates.length < limit) {
    const take = batch;
    const { data, error } = await client
      .from(table)
      .select('id, company, field_evidence')
      .eq('is_active', true)
      .is('valid_through', null)
      // PostgREST json filter: only rows whose deadline evidence still claims
      // verification. Without it this scan would page through 500k rows.
      .filter('field_evidence->fields->deadline->>status', 'eq', 'verified')
      .order('id', { ascending: true })
      .range(offset, offset + take - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    offset += data.length;
    for (const row of data) {
      const evidence = deadlineEvidence(row);
      if (evidence?.status !== 'verified') continue;
      const evidenceUrl = typeof evidence.evidence_url === 'string' ? evidence.evidence_url.trim() : '';
      if (!evidenceUrl.startsWith('https://')) continue;
      const evidenceKind = typeof evidence.evidence_kind === 'string' ? evidence.evidence_kind : null;
      candidates.push({ id: Number(row.id), company: (row.company as string | null) ?? null, evidenceUrl, evidenceKind });
      if (candidates.length >= limit) break;
    }
    if (data.length < take) break;
  }
  return candidates;
}

async function processCandidate(candidate: Candidate, dryRun: boolean): Promise<void> {
  const client = getSupabaseClient();
  const table = jobWriteTable();
  stats.scanned += 1;

  let page;
  try {
    page = await fetchSafeExternalPage(candidate.evidenceUrl);
  } catch (error) {
    stats.fetchFailed += 1;
    const status = error instanceof ExternalFetchError ? error.upstreamStatus : undefined;
    console.log(`  FAIL ${candidate.id} fetch ${candidate.evidenceUrl} status=${status ?? 'n/a'} ${error instanceof Error ? error.message : ''}`);
    return;
  }

  const resolved = resolveJobDeadline({
    description: page.content,
    source_evidence: { structured_field_sources: { description: 'official_description' } },
  });

  if (!resolved) {
    stats.notFound += 1;
    if (dryRun) {
      console.log(`  MISS ${candidate.id} ${candidate.company ?? ''} ${candidate.evidenceUrl} (http ${page.httpStatus}, kind=${candidate.evidenceKind ?? 'n/a'})`);
      return;
    }
    // Page-based evidence can honestly be demoted once the page itself shows no
    // labelled date. Payload-based verification refers to a structured ATS field
    // that this page fetch cannot reproduce, so leave it for the payload path.
    if (candidate.evidenceKind !== 'official_detail_page') {
      stats.skipped += 1;
      console.log(`  SKIP ${candidate.id} ${candidate.company ?? ''} kind=${candidate.evidenceKind ?? 'n/a'}`);
      return;
    }
    const { error } = await client.from(table).update({
      field_evidence: {
        version: 1,
        fields: {
          deadline: {
            status: 'pending_recheck',
            source: null,
            evidence_url: null,
            evidence_kind: null,
            verified_at: null,
            rejected_reason: '官网页面未找到明确截止日期（07 恢复重抓）',
            last_rechecked_at: new Date().toISOString(),
          },
        },
      },
      updated_at: new Date().toISOString(),
    }).eq('id', candidate.id);
    if (error) throw error;
    return;
  }

  stats.recovered += 1;
  if (dryRun) {
    console.log(`  HIT  ${candidate.id} ${candidate.company ?? ''} ${resolved.value} (${candidate.evidenceUrl})`);
    return;
  }
  const { error } = await client.from(table).update({
    valid_through: resolved.value,
    deadline_source: 'official_link_description',
    field_evidence: {
      version: 1,
      fields: {
        deadline: {
          status: 'verified',
          source: 'official_link_description',
          evidence_url: candidate.evidenceUrl,
          evidence_kind: 'official_detail_page',
          verified_at: new Date().toISOString(),
          last_rechecked_at: new Date().toISOString(),
        },
      },
    },
    updated_at: new Date().toISOString(),
  }).eq('id', candidate.id);
  if (error) throw error;
}

async function main() {
  const limit = boundedNumber('limit', 100, 1, 5000);
  const concurrency = boundedNumber('concurrency', 5, 1, 20);
  const batch = boundedNumber('batch', 200, 1, 500);
  const dryRun = hasFlag('dry-run');

  const candidates = await loadCandidates(limit, batch);
  console.log(`recover deadlines: candidates=${candidates.length} limit=${limit} concurrency=${concurrency} dryRun=${dryRun}`);

  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (cursor < candidates.length) {
      const index = cursor;
      cursor += 1;
      await processCandidate(candidates[index], dryRun);
    }
  });
  await Promise.all(workers);

  console.log(`done ${JSON.stringify(stats)}`);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
