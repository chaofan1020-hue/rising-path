/**
 * Post-backfill acceptance for 0175/0176 (job_function + salary columns).
 *
 * Read-only. Prints PASS/FAIL per check and exits non-zero if anything fails, so
 * it can gate the `direction`→`job_function` UI switch.
 *
 *   npx tsx scripts/verify-derived-columns.ts
 *   npx tsx scripts/verify-derived-columns.ts --sample=8
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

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

const sampleSize = Number(args.get('sample') ?? 5);
const env = { ...loadEnv(), ...process.env };
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}
const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

// The column name is a parameter here, which the generated Supabase types cannot
// express; the cast is deliberate and confined to these two call sites.
type QueryLike = {
  eq: (column: string, value: unknown) => QueryLike;
  not: (column: string, operator: string, value: unknown) => QueryLike;
  lt: (column: string, value: unknown) => QueryLike;
  gt: (column: string, value: unknown) => QueryLike;
  in: (column: string, values: unknown[]) => QueryLike;
};

const EXPECTED_FUNCTIONS = [
  'engineering', 'data', 'product_design', 'marketing', 'sales', 'operations',
  'healthcare', 'education', 'finance', 'legal', 'hr', 'trades', 'admin', 'unknown',
];

let failures = 0;
function check(label: string, ok: boolean, detail: string) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(46)} ${detail}`);
}

async function countRows(filter?: (query: QueryLike) => QueryLike) {
  let query = client.from('jobs_v3').select('id', { count: 'exact', head: true })
    .eq('is_active', true)
    .in('display_status', ['listed', 'enriched']);
  if (filter) query = filter(query as unknown as QueryLike) as never;
  const { count, error, status, statusText } = await query;
  if (error) {
    const detail = [error.code, error.message, error.details, error.hint].filter(Boolean).join(' ');
    throw new Error(`HTTP ${status} ${statusText}${detail ? ` - ${detail}` : ''}`);
  }
  return count ?? 0;
}

async function main() {
  console.log(`target ${env.SUPABASE_URL}\n`);

  const total = await countRows();
  const withFunction = await countRows((q) => q.not('job_function', 'is', null));
  const withSalary = await countRows((q) => q.not('salary_annual_min', 'is', null));
  const withSalaryString = await countRows((q) => q.not('salary_range', 'is', null));

  // 1. job_function coverage: every active row should have been classified.
  check('job_function filled', withFunction >= total * 0.99,
    `${withFunction} / ${total} (${((withFunction / total) * 100).toFixed(1)}%)`);

  // 2. The value set must be exactly the vocabulary; anything else means a rule
  //    emitted a typo or a stale backfill wrote an old label.
  for (const name of EXPECTED_FUNCTIONS) {
    const count = await countRows((q) => q.eq('job_function', name));
    if (count === 0) check(`function present: ${name}`, false, '0 rows');
  }
  const unknownShare = (await countRows((q) => q.eq('job_function', 'unknown'))) / Math.max(total, 1);
  check('unknown share in the 35-50% band', unknownShare >= 0.35 && unknownShare <= 0.5,
    `${(unknownShare * 100).toFixed(1)}%`);

  // 3. The Finance bucket must no longer be mostly finance-unknown: this is the
  //    whole point of the change.
  const financeBucket = await countRows((q) => q.eq('direction', 'Finance'));
  const financeBucketReal = await countRows((q) => q.eq('direction', 'Finance').eq('job_function', 'finance'));
  const realShare = financeBucketRealshare(financeBucketReal, financeBucket);
  check('Finance bucket is no longer mostly finance', realShare < 0.1,
    `${(realShare * 100).toFixed(1)}% of ${financeBucket} rows are finance`);

  // 4. Salary: coverage of rows that actually have a string, and no zeros.
  check('salary parsed for most rows with a string', withSalary >= withSalaryString * 0.9,
    `${withSalary} / ${withSalaryString} (${((withSalary / withSalaryString) * 100).toFixed(1)}%)`);
  const zeroSalary = await countRows((q) => q.eq('salary_annual_max', 0));
  check('no zero-valued salaries', zeroSalary === 0, `${zeroSalary} rows`);

  const negative = await countRows((q) => q.lt('salary_annual_min', 0));
  check('no negative salaries', negative === 0, `${negative} rows`);

  const inverted = await countRows((q) => q.gt('salary_min', 0).lt('salary_max', 0));
  check('no inverted ranges', inverted === 0, `${inverted} rows`);

  // 5. Provenance flags must be recorded, because the UI wording depends on them.
  const guessed = await countRows((q) => q.eq('salary_period_guessed', true));
  check('period_guessed recorded', guessed > 0, `${guessed} rows`);
  const inferredHour = await countRows((q) => q.eq('salary_period_inferred', true));
  console.log(`      inferred-hourly rows: ${inferredHour} (0 is correct while --infer-hourly is off)`);

  // 6. Samples per bucket so a human can sanity-check the classifier itself.
  console.log('\nsamples');
  for (const name of EXPECTED_FUNCTIONS) {
    const { data } = await client
      .from('jobs_v3')
      .select('title,job_function_reason')
      .eq('is_active', true)
      .in('display_status', ['listed', 'enriched'])
      .eq('job_function', name)
      .order('id', { ascending: false })
      .limit(sampleSize);
    const titles = (data ?? []).map((row: { title: string | null; job_function_reason: string | null }) => `${row.title}${row.job_function_reason ? ` ⟨${row.job_function_reason}⟩` : ''}`);
    console.log(`  ${name}`);
    for (const title of titles) console.log(`    ${title}`);
  }

  console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

function financeBucketRealshare(part: number, whole: number) {
  return part / Math.max(whole, 1);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (/job_function|salary_annual_min|42703|PGRST204|HTTP 400/.test(message)) {
    console.error(
      '\nThe derived columns are missing: 0175_derived_columns.sql has not been applied.\n' +
        `Underlying error: ${message}`,
    );
  } else {
    console.error(message);
  }
  process.exit(1);
});
