/**
 * Backfill `jobs_v3.sponsorship` and `field_evidence.fields.sponsorship` from
 * official `description` text using the canonical `parseSponsorshipFromText`
 * parser (`src/lib/job-sponsorship-parser.ts`).
 *
 * Designed to run on the production host directly against `liorvix-supabase-db`
 * (or any local Postgres Docker container via `--container=<name>`) so large
 * descriptions never leave the host and batch updates use a temp staging table.
 *
 * Safety guarantees:
 *   - Default mode is dry-run (pass `--apply` to write).
 *   - Only updates rows with `is_active = true` and `sponsorship` in ('unknown', '', null).
 *   - Never overwrites an existing 'yes'/'no' value.
 *   - Never modifies `is_active` or `is_closed`.
 *   - Uses a mathematically lossless SQL prefilter (superset of every token in
 *     `parseSponsorshipFromText`) unless `--no-prefilter` is passed.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-sponsorship-v2.ts --samples=10
 *   pnpm exec tsx scripts/backfill-sponsorship-v2.ts --apply --batch=2000
 */

import { spawnSync } from 'node:child_process';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';

const DEFAULT_CONTAINER = 'liorvix-supabase-db';
const DEFAULT_BATCH = 2000;

// Guaranteed superset of every rule in src/lib/job-sponsorship-parser.ts:
// - EXPORT_CONTROL_RE: itar | arms | export | ear[- ]controlled | u.?s.? person | 1101(a) | 1324b | 120.15
// - SECURITY_CLEARANCE_RE: clearance
// - CITIZENSHIP_REQUIRED_RE: citizen
// - EXPLICIT_NO_PATTERNS & EXPLICIT_YES_PATTERNS: sponsor
const PREFILTER_REGEX =
  '(sponsor|clearance|citizen|itar|export|arms|u\\.?s\\.?\\s+person|ear[- ]controlled|1101\\(a\\)|1324b|120\\.15)';

function getArg(name: string): string | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() || null : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const apply = hasFlag('apply');
const noPrefilter = hasFlag('no-prefilter');
const useSudo = !hasFlag('no-sudo');
const container = getArg('container') || DEFAULT_CONTAINER;
const batchSize = Math.max(100, Math.min(10_000, Number(getArg('batch') || DEFAULT_BATCH) || DEFAULT_BATCH));
const limit = Math.max(0, Number(getArg('limit') || 0) || 0);
const sampleCount = Math.max(0, Number(getArg('samples') || 10) || 10);

function runPsql(sql: string, stdin?: string): string {
  const cmd = useSudo ? 'sudo' : 'docker';
  const args = [
    ...(useSudo ? ['-n', 'docker'] : []),
    'exec',
    '-i',
    '-e',
    'PGOPTIONS=-c statement_timeout=300000',
    container,
    'psql',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-tA',
    '-c',
    sql,
  ];
  const proc = spawnSync(cmd, args, {
    input: stdin,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(`psql failed (exit ${proc.status}): ${(proc.stderr || proc.stdout || '').slice(0, 800)}`);
  }
  return proc.stdout;
}

function baseWhereSql(): string {
  const parts = [
    'is_active = true',
    "coalesce(btrim(description), '') <> ''",
    "coalesce(lower(btrim(sponsorship)), 'unknown') IN ('unknown', '')",
  ];
  if (!noPrefilter) {
    parts.push(`description ~* '${PREFILTER_REGEX}'`);
  }
  return `FROM jobs_v3 WHERE ${parts.join(' AND ')}`;
}

interface CandidateRow {
  id: number;
  company: string;
  title: string;
  url: string | null;
  description: string;
}

function fetchBatch(afterId: number, take: number): CandidateRow[] {
  const sql = `
    SELECT coalesce(json_agg(row_to_json(t)), '[]'::json)
    FROM (
      SELECT id, company, title, coalesce(job_url, apply_url, source_url) AS url, description
      ${baseWhereSql()}
      AND id > ${afterId}
      ORDER BY id ASC
      LIMIT ${take}
    ) t;
  `;
  const out = runPsql(sql).trim();
  if (!out) return [];
  return JSON.parse(out) as CandidateRow[];
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function writeBatch(rows: Array<{ id: number; state: 'yes' | 'no'; evidence: Record<string, unknown> }>): number {
  if (rows.length === 0) return 0;
  const payload = rows
    .map((r) => [csvCell(String(r.id)), csvCell(r.state), csvCell(JSON.stringify(r.evidence))].join(','))
    .join('\n') + '\n';

  runPsql(`
    CREATE TEMP TABLE IF NOT EXISTS _tmp_noop (id int);
    DROP TABLE IF EXISTS public._tmp_sponsor_v2_backfill;
    CREATE UNLOGGED TABLE public._tmp_sponsor_v2_backfill (
      id bigint PRIMARY KEY,
      state text NOT NULL,
      evidence jsonb NOT NULL
    );
  `);

  try {
    runPsql(
      `COPY public._tmp_sponsor_v2_backfill (id, state, evidence) FROM STDIN WITH (FORMAT csv, QUOTE '"', ESCAPE '"');`,
      payload,
    );

    const out = runPsql(`
      WITH updated AS (
        UPDATE jobs_v3 j
        SET
          sponsorship = t.state,
          field_evidence = jsonb_set(
            CASE
              WHEN j.field_evidence IS NULL OR jsonb_typeof(j.field_evidence) <> 'object'
                THEN '{"version":1,"fields":{}}'::jsonb
              WHEN j.field_evidence->'fields' IS NULL OR jsonb_typeof(j.field_evidence->'fields') <> 'object'
                THEN j.field_evidence || '{"fields":{}}'::jsonb
              ELSE j.field_evidence
            END,
            '{fields,sponsorship}',
            t.evidence,
            true
          ),
          updated_at = now()
        FROM public._tmp_sponsor_v2_backfill t
        WHERE j.id = t.id
          AND j.is_active = true
          AND coalesce(lower(btrim(j.sponsorship)), 'unknown') IN ('unknown', '')
        RETURNING j.id
      )
      SELECT count(*) FROM updated;
    `).trim();

    return Number(out) || 0;
  } finally {
    runPsql('DROP TABLE IF EXISTS public._tmp_sponsor_v2_backfill;');
  }
}

function main(): void {
  const envInfo = runPsql(
    `SELECT current_database() || ' | active_jobs=' || count(*) FILTER (WHERE is_active) || ' | sp_no=' || count(*) FILTER (WHERE is_active AND sponsorship='no') || ' | sp_yes=' || count(*) FILTER (WHERE is_active AND sponsorship='yes') || ' | sp_unknown=' || count(*) FILTER (WHERE is_active AND coalesce(lower(btrim(sponsorship)),'unknown') IN ('unknown','')) FROM jobs_v3;`,
  ).trim();
  const candidateTotal = Number(runPsql(`SELECT count(*) ${baseWhereSql()};`).trim()) || 0;

  console.log(`[backfill-sponsorship-v2] container=${container} mode=${apply ? 'APPLY' : 'DRY-RUN'} prefilter=${!noPrefilter} batch=${batchSize} limit=${limit || 'ALL'}`);
  console.log(`[backfill-sponsorship-v2] db: ${envInfo}`);
  console.log(`[backfill-sponsorship-v2] candidate rows to examine: ${candidateTotal}`);

  const nowIso = new Date().toISOString();
  let afterId = 0;
  let scanned = 0;
  let matchedYes = 0;
  let matchedNo = 0;
  let stayedUnknown = 0;
  let written = 0;
  const reasonCounts: Record<string, number> = {};
  const samples: string[] = [];

  for (;;) {
    const take = limit > 0 ? Math.min(batchSize, limit - scanned) : batchSize;
    if (take <= 0) break;
    const rows = fetchBatch(afterId, take);
    if (rows.length === 0) break;

    const toWrite: Array<{ id: number; state: 'yes' | 'no'; evidence: Record<string, unknown> }> = [];

    for (const row of rows) {
      afterId = Math.max(afterId, Number(row.id));
      const parsed = parseSponsorshipFromText(row.description);
      if (parsed.state === 'unknown') {
        stayedUnknown += 1;
        continue;
      }
      if (parsed.state === 'yes') matchedYes += 1;
      else matchedNo += 1;
      reasonCounts[parsed.reason] = (reasonCounts[parsed.reason] ?? 0) + 1;

      const ev: Record<string, unknown> = {
        status: 'verified',
        source: 'official_description',
        evidence_url: row.url || null,
        evidence_kind: 'official_detail_page',
        verified_at: nowIso,
        reason: parsed.reason,
        ...(parsed.quote ? { quote: parsed.quote } : {}),
      };
      toWrite.push({ id: Number(row.id), state: parsed.state, evidence: ev });

      if (samples.length < sampleCount) {
        samples.push(
          `  #${row.id} ${row.company} — ${row.title} => ${parsed.state} (${parsed.reason}) :: "${(parsed.quote || '').slice(0, 140)}"`,
        );
      }
    }

    scanned += rows.length;
    if (apply && toWrite.length > 0) {
      written += writeBatch(toWrite);
    }

    console.log(
      `[progress] scanned=${scanned}/${limit || candidateTotal} no=${matchedNo} yes=${matchedYes} unknown=${stayedUnknown} written=${written}`,
    );

    if (rows.length < take) break;
    if (limit > 0 && scanned >= limit) break;
  }

  console.log('\n=== Summary ===');
  console.log(`mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);
  console.log(`scanned=${scanned} matched_no=${matchedNo} matched_yes=${matchedYes} stayed_unknown=${stayedUnknown} written=${written}`);
  console.log('reasons:', JSON.stringify(reasonCounts));
  if (samples.length > 0) {
    console.log('\nSamples:');
    for (const line of samples) console.log(line);
  }
}

main();
