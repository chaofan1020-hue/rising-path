/**
 * Build same-role salary benchmarks from the postings we already have (U6-1).
 *
 * ~65% of active postings publish no salary. Rather than guessing one, measure the
 * share that does and publish a clearly-labelled reference range (n / p25 / p50 /
 * p75). Only annual-interval salaries are used: hourly postings are not comparable
 * with salaried roles and would pull medians down.
 *
 * U6-1 upgrades:
 * - Uses pre-parsed `salary_annual_min/max`, `salary_currency`, `salary_period`
 *   (with `parseSalaryRangeDetailed` fallback) and currency-aware bounds so JPY,
 *   KRW, TWD, HKD, CHF, SEK, PLN, EUR, GBP, AUD, CAD, SGD, USD all work cleanly.
 * - Computes BOTH `direction` buckets (excluding `unknown`) AND `fn:<job_function>`
 *   fallback buckets so jobs without a narrow `direction` still get accurate
 *   country-native reference ranges.
 * - Never writes `UNKNOWN` or non-2-letter country buckets.
 *
 * Usage:
 *   DB_URL=postgresql://... npx tsx scripts/build-salary-benchmarks.ts --dry-run
 *   DB_URL=postgresql://... npx tsx scripts/build-salary-benchmarks.ts --apply
 */
import pg from 'pg';

import { parseSalaryRangeDetailed } from '@/lib/salary-parse';
import {
  annualBoundsForCurrency,
  companyBenchmarkPrefix,
  COUNTRY_NATIVE_CURRENCY,
  isInternshipJob,
  resolveBenchmarkBand,
} from '@/lib/salary-benchmark';
import { isCurrencyCompatibleWithCountry } from '@/lib/salary-currency';

const PAGE_SIZE = 10_000;
const MIN_COUNTRY_BAND_BUCKET = 15;
const MIN_COUNTRY_ANY_BUCKET = 20;
const MIN_ANY_COUNTRY_BUCKET = 80;
const MIN_COMPANY_BUCKET = 5;

type Band = 'entry' | 'mid' | 'senior' | 'lead' | 'any';

interface Bucket {
  direction: string;
  country: string;
  band: Band;
  currency: string;
  values: number[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function roundForCurrency(value: number, currency: string): number {
  const cur = currency.toUpperCase();
  if (cur === 'JPY' || cur === 'KRW') return Math.round(value / 10_000) * 10_000;
  if (cur === 'TWD') return Math.round(value / 1_000) * 1_000;
  return Math.round(value / 100) * 100;
}

function toFinite(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const allowLocal = process.argv.includes('--allow-local-prod-exec');
  const url = process.env.DB_URL || process.env.SUPABASE_DB_URL;
  if (!url) {
    console.error('DB_URL is required');
    process.exit(2);
  }
  const parsedUrl = new URL(url);
  const host = parsedUrl.hostname;
  console.log(`target host: ${host}:${parsedUrl.port || 5432}`);
  if (!allowLocal && ['127.0.0.1', 'localhost', '::1'].includes(host) && (parsedUrl.port || '5432') === '5432') {
    console.error('refusing to run against the local dev database (use the SSH tunnel or pass --allow-local-prod-exec inside prod container)');
    process.exit(2);
  }
  if (!apply) console.log('DRY RUN — pass --apply to write job_salary_benchmarks\n');

  const client = new pg.Client({ connectionString: url, ssl: false, statement_timeout: 600_000 });
  await client.connect();

  const buckets = new Map<string, Bucket>();
  const keyOf = (direction: string, country: string, band: Band, currency: string) =>
    `${direction}|${country}|${band}|${currency}`;

  const add = (scopeKey: string, country: string | null, band: Band, currency: string, value: number, countryOnly = false) => {
    const [minBound, maxBound] = annualBoundsForCurrency(currency);
    if (value < minBound || value > maxBound) return;
    const targets: Array<[string, string, Band]> = countryOnly
      ? []
      : [
          [scopeKey, 'ANY', band],
          [scopeKey, 'ANY', 'any'],
        ];
    if (country && /^[A-Z]{2}$/.test(country)) {
      if (band !== 'any') targets.push([scopeKey, country, band]);
      targets.push([scopeKey, country, 'any']);
    }
    for (const [d, c, b] of targets) {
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
  let nonAnnualSkipped = 0;
  let internSkipped = 0;
  let unparsed = 0;

  for (;;) {
    const { rows } = await client.query<{
      id: string;
      company: string | null;
      title: string | null;
      employment_kind: string | null;
      direction: string | null;
      direction_code: string | null;
      job_function: string | null;
      specialty_tags: string[] | null;
      country_code: string | null;
      experience_min_years: number | string | null;
      salary_range: string | null;
      salary_annual_min: number | string | null;
      salary_annual_max: number | string | null;
      salary_currency: string | null;
      salary_period: string | null;
      salary_period_guessed: boolean | null;
    }>(
      `select id, company, title, employment_kind, direction, direction_code, job_function,
              specialty_tags, country_code, experience_min_years, salary_range,
              salary_annual_min, salary_annual_max, salary_currency,
              salary_period, salary_period_guessed
         from public.jobs_v3
        where is_active
          and coalesce(is_closed, false) = false
          and (salary_annual_min is not null or salary_range is not null)
          and id > $1
        order by id
        limit $2`,
      [lastId, PAGE_SIZE],
    );
    if (rows.length === 0) break;
    lastId = Number(rows[rows.length - 1].id);
    scanned += rows.length;

    for (const row of rows) {
      if (isInternshipJob({ employment_kind: row.employment_kind, title: row.title })) {
        internSkipped += 1;
        continue;
      }
      let currency: string | null = null;
      let mid: number | null = null;

      const period = (row.salary_period || '').trim().toLowerCase();
      const preMin = toFinite(row.salary_annual_min);
      const preMax = toFinite(row.salary_annual_max);
      const preCur = (row.salary_currency || '').trim().toUpperCase();

      if (period && period !== 'year') {
        nonAnnualSkipped += 1;
        continue;
      }

      const rawCountry = (row.country_code || '').trim().toUpperCase();
      const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : null;

      if (preCur && (preMin != null || preMax != null) && (period === 'year' || row.salary_period_guessed === true)) {
        const lo = preMin ?? preMax!;
        const hi = preMax ?? preMin!;
        currency = preCur;
        mid = (lo + hi) / 2;
      } else if (row.salary_range) {
        const { parsed } = parseSalaryRangeDetailed(row.salary_range, { countryCode: country });
        if (!parsed || !parsed.currency) {
          unparsed += 1;
          continue;
        }
        if (parsed.period && parsed.period !== 'year') {
          nonAnnualSkipped += 1;
          continue;
        }
        const lo = parsed.annualMin ?? parsed.annualMax;
        const hi = parsed.annualMax ?? parsed.annualMin;
        if (lo == null || hi == null) {
          unparsed += 1;
          continue;
        }
        currency = parsed.currency.toUpperCase();
        mid = (lo + hi) / 2;
      } else {
        unparsed += 1;
        continue;
      }

      if (!currency || mid == null || !Number.isFinite(mid) || mid <= 0) {
        unparsed += 1;
        continue;
      }
      // U8-5: Never let foreign-currency pay bands from cross-regional JDs
      // pollute a country-specific salary benchmark bucket.
      if (country && !isCurrencyCompatibleWithCountry(currency, country)) {
        continue;
      }

      const dirCode = (row.direction_code || '').trim().toLowerCase();
      const direction = dirCode && dirCode !== 'unknown' ? (row.direction || '').trim() : '';
      const fn = (row.job_function || '').trim().toLowerCase();
      const validFn = fn && fn !== 'unknown' ? `fn:${fn}` : '';
      const tracks = Array.isArray(row.specialty_tags)
        ? row.specialty_tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [];
      if (!direction && !validFn && tracks.length === 0) continue;

      const band = resolveBenchmarkBand({
        experience_min_years: row.experience_min_years,
        employment_kind: row.employment_kind,
        title: row.title,
      });

      usable += 1;
      if (direction) add(direction, country, band, currency, mid);
      if (validFn) add(validFn, country, band, currency, mid);
      for (const tr of tracks) {
        add(`tr:${tr}`, country, band, currency, mid);
      }

      // Stage S10-1: Same-company native-currency benchmarks (only country-scoped)
      const coPrefix = companyBenchmarkPrefix(row.company);
      const nativeCur = country ? (COUNTRY_NATIVE_CURRENCY[country] ?? '') : '';
      if (coPrefix && country && (!nativeCur || currency === nativeCur)) {
        for (const tr of tracks) {
          add(`${coPrefix}|tr:${tr}`, country, band, currency, mid, true);
        }
        if (validFn) {
          add(`${coPrefix}|${validFn}`, country, band, currency, mid, true);
        }
      }
    }
  }

  const output: Array<{ bucket: Bucket; n: number; p25: number; p50: number; p75: number }> = [];
  for (const bucket of buckets.values()) {
    const n = bucket.values.length;
    const isCompany = bucket.direction.startsWith('co:');
    const threshold = isCompany
      ? MIN_COMPANY_BUCKET
      : bucket.country === 'ANY'
        ? MIN_ANY_COUNTRY_BUCKET
        : bucket.band === 'any'
          ? MIN_COUNTRY_ANY_BUCKET
          : MIN_COUNTRY_BAND_BUCKET;
    if (n < threshold) continue;
    const sorted = [...bucket.values].sort((a, b) => a - b);
    output.push({
      bucket,
      n,
      p25: roundForCurrency(percentile(sorted, 0.25), bucket.currency),
      p50: roundForCurrency(percentile(sorted, 0.5), bucket.currency),
      p75: roundForCurrency(percentile(sorted, 0.75), bucket.currency),
    });
  }
  output.sort((a, b) => b.n - a.n);

  const byCountry = new Map<string, number>();
  for (const r of output) {
    byCountry.set(r.bucket.country, (byCountry.get(r.bucket.country) ?? 0) + 1);
  }
  const trackCount = output.filter((r) => r.bucket.direction.startsWith('tr:')).length;
  const companyCount = output.filter((r) => r.bucket.direction.startsWith('co:')).length;
  console.log(`scanned ${scanned.toLocaleString()} postings with salary (interns skipped: ${internSkipped.toLocaleString()})`);
  console.log(`annual samples ${usable.toLocaleString()}, non-annual skipped ${nonAnnualSkipped.toLocaleString()}, unparsed ${unparsed.toLocaleString()}`);
  console.log(`buckets kept ${output.length.toLocaleString()} (track=${trackCount}, company=${companyCount}) across ${byCountry.size} countries`);
  console.log('countries:', [...byCountry.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}:${n}`).join(', '));
  console.log('top buckets (direction | country | band | cur | n | p25 - p50 - p75):');
  for (const row of output.slice(0, 15)) {
    console.log(
      `  ${row.bucket.direction.padEnd(18)} ${row.bucket.country.padEnd(4)} ${row.bucket.band.padEnd(7)} ${row.bucket.currency.padEnd(4)} n=${String(row.n).padStart(5)}  ${row.p25.toLocaleString()} / ${row.p50.toLocaleString()} / ${row.p75.toLocaleString()}`,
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
