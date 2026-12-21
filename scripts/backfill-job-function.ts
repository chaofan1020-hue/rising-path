/**
 * Backfills job_function / job_function_confidence / job_function_reason from
 * job titles. Dry-run by default; `--apply` is required to write anything.
 *
 * Safety rails, because this touches half a million production rows:
 *   - refuses to write when pointed at a loopback Supabase URL (the read-only
 *     proxy the dev app uses), so a write cannot land in the wrong database
 *   - prints target host, batch size and limit before doing anything
 *   - writes only the three new columns, via the apply_job_function() RPC that
 *     migration 0175 creates; never touches direction/title/status
 *   - resumable: rows that already have job_function are skipped unless --redo
 *
 * Usage (run with tsx, which resolves the TypeScript classifier directly):
 *   npx tsx scripts/backfill-job-function.ts                  # dry-run, 20k rows
 *   npx tsx scripts/backfill-job-function.ts --limit=200000   # wider dry-run
 *   npx tsx scripts/backfill-job-function.ts --apply --batch=2000
 *   npx tsx scripts/backfill-job-function.ts --apply --redo    # after rule changes
 *   npx tsx scripts/backfill-job-function.ts --unknown-only --apply  # reclassify only unknown/null rows
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import { classifyJobFunction, type JobFunction } from '../src/lib/job-function';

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
const redo = args.get('redo') === 'true';
const unknownOnly = args.get('unknown-only') === 'true';
const skipFacets = args.get('skip-facets') === 'true';
const batchSize = Number(args.get('batch') ?? 5000);
const limit = Number(args.get('limit') ?? 20000);
// The server caps a page at 1000 rows regardless of what is asked for.
const pageSize = Math.min(batchSize, 1000);

const env = { ...loadEnv(), ...process.env };
const url = env.SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}

const host = new URL(url).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

console.log(`target   ${url} (${host})`);
console.log(`mode     ${apply ? 'APPLY' : 'dry-run'}`);
console.log(`batch    ${batchSize}, limit ${limit}, redo ${redo}, unknownOnly ${unknownOnly}`);

if (apply && isLoopback) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at the local read-only proxy.\n' +
      'Run this on the server, or export the production URL first, so the write\n' +
      'cannot silently land in the wrong database.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

interface Row {
  id: number;
  title: string | null;
  job_function?: string | null;
}

async function main() {
  const stats = { scanned: 0, classified: 0, upgradedFromUnknown: 0, skipped: 0, written: 0 };
  const byFunction: Partial<Record<JobFunction, number>> = {};
  let lastId = 0;
  let columnsExist = true;

  while (stats.scanned < limit) {
    const select = columnsExist ? 'id,title,job_function' : 'id,title';
    let query = client
      .from('jobs_v3')
      .select(select)
      .eq('is_active', true)
      .in('display_status', ['listed', 'enriched'])
      .gt('id', lastId)
      .order('id', { ascending: true })
      .limit(Math.min(pageSize, limit - stats.scanned));
    if (unknownOnly && columnsExist) {
      query = query.or('job_function.eq.unknown,job_function.is.null');
    }
    const { data, error } = await query;

    if (error) {
      // 42703 = undefined_column: 0175 has not been applied yet. Fall back to a
      // plain read so the dry-run still measures classification quality.
      if (error.code === '42703' && columnsExist) {
        console.log('\n0175 not applied yet (job_function missing) - dry-run only.');
        columnsExist = false;
        continue;
      }
      throw new Error(`select failed: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    const rows = data as unknown as Row[];
    lastId = rows[rows.length - 1].id;
    stats.scanned += rows.length;

    const updates = rows.flatMap((row) => {
      if (!redo && !unknownOnly && row.job_function) {
        stats.skipped += 1;
        return [];
      }
      const result = classifyJobFunction(row.title);
      byFunction[result.jobFunction] = (byFunction[result.jobFunction] ?? 0) + 1;
      if (unknownOnly) {
        if (result.jobFunction === 'unknown' && row.job_function === 'unknown') {
          stats.skipped += 1;
          return [];
        }
        if (result.jobFunction !== 'unknown') stats.upgradedFromUnknown += 1;
      }
      return [
        {
          id: row.id,
          job_function: result.jobFunction,
          job_function_confidence: result.confidence,
          job_function_reason: result.reason,
        },
      ];
    });

    if (apply && updates.length > 0) {
      const { data: written, error: writeError } = await client.rpc('apply_job_function', {
        rows: updates,
      });
      if (writeError) throw new Error(`apply_job_function failed: ${writeError.message}`);
      stats.written += Number(written ?? 0);
    }

    stats.classified += updates.length;
    process.stdout.write(
      `\rscanned ${stats.scanned} classified ${stats.classified} upgraded ${stats.upgradedFromUnknown} skipped ${stats.skipped} written ${stats.written}`,
    );
    if (rows.length < Math.min(pageSize, limit - stats.scanned + rows.length)) break;
  }

  console.log('\n');
  console.log(JSON.stringify(stats, null, 2));
  const distribution = Object.entries(byFunction).sort((a, b) => b[1] - a[1]);
  const classifiedTotal = Math.max(Object.values(byFunction).reduce((a, b) => a + (b ?? 0), 0), 1);
  for (const [name, count] of distribution) {
    console.log(
      `  ${name.padEnd(16)} ${String(count).padStart(7)}  ${((count / classifiedTotal) * 100).toFixed(1)}%`,
    );
  }
  if (apply && stats.written > 0 && !skipFacets) {
    console.log('\nRefreshing job_facet_counts via refresh_job_facets()...');
    const { error: facetError } = await client.rpc('refresh_job_facets');
    if (facetError) console.warn(`refresh_job_facets warning: ${facetError.message}`);
    else console.log('refresh_job_facets() OK');
  }
  if (!apply) console.log('\nDry-run only. Re-run with --apply to write.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
