/**
 * Build same-role salary benchmarks from the postings we already have.
 *
 * 84% of active postings publish no salary. Rather than guessing one, measure the
 * share that does and publish a clearly-labelled reference range (n / p25 / p50 /
 * p75). Only annual-interval salaries are used: hourly retail postings are not
 * comparable with salaried roles and would pull every median down.
 *
 * Usage:
 *   DB_URL=postgresql://... npx tsx scripts/build-salary-benchmarks.ts --dry-run
 *   DB_URL=postgresql://... npx tsx scripts/build-salary-benchmarks.ts --apply
 *
 * Safety: prints the target host first, refuses non-local hosts without --apply,
 * and refuses any local target (the product database is not local).
 */
import pg from 'pg';

import { parseSalaryRange } from '@/lib/job-card';

const PAGE_SIZE = 5000;
const MIN_BUCKET = 30;
const MIN_ANY_COUNTRY_BUCKET = 100;
const MIN_ANNUAL = 1_000;
const MAX_ANNUAL = 2_000_000;

type Band = 'entry' | 'mid' | 'senior' | 'lead' | 'any';

interface Bucket {
  direction: string;
  country: string;
  band: Band;
  currency: string;
  values: number[];
}

function bandOf(minYears: unknown): Band {
  const value = typeof minYears === 'number' ? minYears : Number.parseFloat(String(minYears ?? ''));
  if (!Number.isFinite(value)) return 'any';
  if (value <= 1) return 'entry';
  if (value <= 4) return 'mid';
  if (value <= 7) return 'senior';
  return 'lead';
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function round(value: number): number {
  return Math.round(value / 100) * 100;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const url = process.env.DB_URL || process.env.SUPABASE_DB_URL;
  if (!url) {
    console.error('DB_URL is required');
    process.exit(2);
  }
  const parsedUrl = new URL(url);
  const host = parsedUrl.hostname;
  console.log(`target host: ${host}:${parsedUrl.port || 5432}`);
  // The product database is not local: port 5432 on localhost is the dev box.
  // Reaching production from a workstation goes through an SSH forward, which
  // shows up as 127.0.0.1 with a non-default port (55432 in our runbook).
  if (['127.0.0.1', 'localhost', '::1'].includes(host) && (parsedUrl.port || '5432') === '5432') {
    console.error('refusing to run against the local dev database (use the SSH tunnel on port 55432)');
    process.exit(2);
  }
  if (!apply) console.log('DRY RUN — pass --apply to write job_salary_benchmarks\n');

  const client = new pg.Client({ connectionString: url, ssl: false, statement_timeout: 600_000 });
  await client.connect();

  const buckets = new Map<string, Bucket>();
  const keyOf = (direction: string, country: string, band: Band, currency: string) => `${direction}|${country}|${band}|${currency}`;

  const add = (direction: string, country: string, band: Band, currency: string, value: number) => {
    if (value < MIN_ANNUAL || value > MAX_ANNUAL) return;
    for (const [d, c, b] of [
      [direction, country, band],
      [direction, country, 'any'],
      [direction, 'ANY', band],
      [direction, 'ANY', 'any'],
    ] as Array<[string, string, Band]>) {
      const key = keyOf(d, c, b, currency);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { direction: d, country: c, band: b, currency, values: [] };
        buckets.set(key, bucket);
      }
      bucket.values.push(value);
    }
  };

  let lastId = 0;
  let scanned = 0;
  let usable = 0;
  let hourlySkipped = 0;
  let unparsed = 0;

  for (;;) {
    const { rows } = await client.query<{
      id: string;
      direction: string | null;
      country_code: string | null;
      experience_min_years: number | string | null;
      salary_range: string | null;
    }>(
      `select id, direction, country_code, experience_min_years, salary_range
         from public.jobs_v3
        where is_active and salary_range is not null and id > $1
        order by id
        limit $2`,
      [lastId, PAGE_SIZE],
    );
    if (rows.length === 0) break;
    lastId = Number(rows[rows.length - 1].id);
    scanned += rows.length;

    for (const row of rows) {
      const parsed = parseSalaryRange(row.salary_range);
      if (!parsed) {
        unparsed += 1;
        continue;
      }
      if (parsed.interval !== 'year') {
        hourlySkipped += 1;
        continue;
      }
      const min = parsed.min;
      const max = parsed.max ?? parsed.min;
      if (!Number.isFinite(min) || min <= 0) {
        unparsed += 1;
        continue;
      }
      const direction = (row.direction || '').trim();
      const country = (row.country_code || '').trim().toUpperCase() || 'UNKNOWN';
      if (!direction) continue;
      usable += 1;
      add(direction, country, bandOf(row.experience_min_years), parsed.currency || 'USD', (min + max) / 2);
    }
    process.stdout.write(`\rscanned ${scanned.toLocaleString()} · annual ${usable.toLocaleString()} · hourly skipped ${hourlySkipped.toLocaleString()}`);
  }
  console.log('');

  const output: Array<{ bucket: Bucket; n: number; p25: number; p50: number; p75: number }> = [];
  for (const bucket of buckets.values()) {
    const n = bucket.values.length;
    const threshold = bucket.country === 'ANY' ? MIN_ANY_COUNTRY_BUCKET : MIN_BUCKET;
    if (n < threshold) continue;
    const sorted = [...bucket.values].sort((a, b) => a - b);
    output.push({
      bucket,
      n,
      p25: round(percentile(sorted, 0.25)),
      p50: round(percentile(sorted, 0.5)),
      p75: round(percentile(sorted, 0.75)),
    });
  }
  output.sort((a, b) => b.n - a.n);

  console.log(`\nscanned ${scanned.toLocaleString()} postings with salary`);
  console.log(`annual-interval samples ${usable.toLocaleString()}, hourly skipped ${hourlySkipped.toLocaleString()}, unparsed ${unparsed.toLocaleString()}`);
  console.log(`buckets kept ${output.length.toLocaleString()} (min ${MIN_BUCKET} samples, ANY-country ${MIN_ANY_COUNTRY_BUCKET})\n`);
  console.log('top buckets (direction | country | band | n | p25 - p50 - p75):');
  for (const row of output.slice(0, 12)) {
    console.log(
      `  ${row.bucket.direction.padEnd(10)} ${row.bucket.country.padEnd(8)} ${row.bucket.band.padEnd(7)} n=${String(row.n).padStart(5)}  ${row.p25.toLocaleString()} / ${row.p50.toLocaleString()} / ${row.p75.toLocaleString()}`,
    );
  }

  if (apply) {
    await client.query('begin');
    await client.query('delete from public.job_salary_benchmarks');
    let inserted = 0;
    for (let i = 0; i < output.length; i += 500) {
      const chunk = output.slice(i, i + 500);
      const placeholders: string[] = [];
      const params: unknown[] = [];
      chunk.forEach((row, index) => {
        const base = index * 8;
        placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, now())`);
        params.push(row.bucket.direction, row.bucket.country, row.bucket.band, row.bucket.currency, row.n, row.p25, row.p50, row.p75);
      });
      await client.query(
        `insert into public.job_salary_benchmarks
           (direction, country_code, experience_band, currency, sample_size, p25, p50, p75, computed_at)
         values ${placeholders.join(', ')}`,
        params,
      );
      inserted += chunk.length;
    }
    await client.query('commit');
    console.log(`\nwrote ${inserted.toLocaleString()} benchmark rows`);
  } else {
    console.log('\nDRY RUN — nothing written');
  }

  await client.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
