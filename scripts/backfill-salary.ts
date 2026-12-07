/**
 * Backfills the salary columns from the free-text `salary_range`.
 *
 * The three open decisions from docs/job-filter-s7-salary-dryrun.md are runtime
 * switches, not code changes, so each can be turned on separately:
 *   (always)          assume year when no unit is written; sets period_guessed
 *   --infer-hourly    read a small range with no unit as an hourly rate
 *   --infer-currency  map a bare "$" from country_code (CA->CAD, AU->AUD, ...)
 *
 * Dry-run by default. Refuses to write to a loopback URL (the read-only proxy the
 * dev app uses) so a write cannot land in the wrong database.
 *
 * Usage (tsx resolves the TypeScript parser directly):
 *   npx tsx scripts/backfill-salary.ts --limit=5000
 *   npx tsx scripts/backfill-salary.ts --limit=5000 --infer-hourly
 *   npx tsx scripts/backfill-salary.ts --apply --batch=2000 --infer-hourly --infer-currency
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import { parseSalaryRange } from '../src/lib/salary-parse';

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
const inferHourly = args.get('infer-hourly') === 'true';
const inferCurrency = args.get('infer-currency') === 'true';
const batchSize = Number(args.get('batch') ?? 2000);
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
console.log(`switches infer-hourly=${inferHourly} infer-currency=${inferCurrency} redo=${redo}`);
console.log(`batch    ${batchSize}, limit ${limit}`);

if (apply && isLoopback) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at the local read-only proxy.\n' +
      'Run this on the server, or export the production URL first.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

const COUNTRY_CURRENCY: Record<string, string> = {
  US: 'USD',
  CA: 'CAD',
  AU: 'AUD',
  SG: 'SGD',
  HK: 'HKD',
  NZ: 'NZD',
  GB: 'GBP',
  DE: 'EUR',
  FR: 'EUR',
  NL: 'EUR',
  IE: 'EUR',
  ES: 'EUR',
  IT: 'EUR',
  CN: 'CNY',
  JP: 'JPY',
  IN: 'INR',
  KR: 'KRW',
};

interface Row {
  id: number;
  salary_range: string | null;
  country_code: string | null;
  salary_annual_min?: number | null;
}

function toPayload(row: Row, options: { inferHourly: boolean; inferCurrency: boolean }) {
  const parsed = parseSalaryRange(row.salary_range, { inferHourly: options.inferHourly });
  if (!parsed) return null;

  let currency = parsed.currency;
  let currencyInferred = false;
  if (options.inferCurrency && currency === 'USD') {
    // "USD" here may be the default for a bare "$"; only override when the string
    // carried no currency code and the country disagrees with the assumption.
    const stated = /\b(?:USD|CAD|SGD|AUD|HKD|NZD)\b/i.test(row.salary_range ?? '');
    const byCountry = row.country_code ? COUNTRY_CURRENCY[row.country_code] : undefined;
    if (!stated && byCountry && byCountry !== 'USD') {
      currency = byCountry;
      currencyInferred = true;
    }
  }

  return {
    id: row.id,
    salary_min: parsed.min === null ? '' : String(parsed.min),
    salary_max: parsed.max === null ? '' : String(parsed.max),
    salary_currency: currency ?? '',
    salary_period: parsed.period ?? '',
    salary_annual_min: parsed.annualMin === null ? '' : String(parsed.annualMin),
    salary_annual_max: parsed.annualMax === null ? '' : String(parsed.annualMax),
    salary_period_guessed: String(parsed.periodGuessed),
    salary_period_inferred: String(parsed.periodInferred),
    salary_currency_inferred: String(currencyInferred),
  };
}

async function main() {
  const stats = { scanned: 0, parsed: 0, refused: 0, skipped: 0, written: 0 };
  const provenance = { statedPeriod: 0, guessedYear: 0, inferredHour: 0, inferredCurrency: 0 };
  let cursor = 0;
  let columnsExist = true;

  while (stats.scanned < limit) {
    const select = columnsExist
      ? 'id,salary_range,country_code,salary_annual_min'
      : 'id,salary_range,country_code';
    const { data, error } = await client
      .from('jobs_v3')
      .select(select)
      .eq('is_active', true)
      .in('display_status', ['listed', 'enriched'])
      .not('salary_range', 'is', null)
      .order('id', { ascending: true })
      .range(cursor, cursor + pageSize - 1);

    if (error) {
      // 42703: 0175 has not been applied yet, so the salary columns do not exist.
      if (error.code === '42703' && columnsExist) {
        console.log('\n0175 not applied yet (salary columns missing) - dry-run only.');
        columnsExist = false;
        continue;
      }
      throw new Error(`select failed: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    cursor += data.length;
    stats.scanned += data.length;

    const rows = data as unknown as Row[];
    const updates = rows.flatMap((row) => {
      if (!redo && row.salary_annual_min) {
        stats.skipped += 1;
        return [];
      }
      const payload = toPayload(row, { inferHourly, inferCurrency });
      if (!payload) {
        stats.refused += 1;
        return [];
      }
      if (payload.salary_period_guessed === 'true') provenance.guessedYear += 1;
      else provenance.statedPeriod += 1;
      if (payload.salary_period_inferred === 'true') provenance.inferredHour += 1;
      if (payload.salary_currency_inferred === 'true') provenance.inferredCurrency += 1;
      return [payload];
    });

    if (apply && updates.length > 0) {
      const { data: written, error: writeError } = await client.rpc('apply_salary_parse', {
        rows: updates,
      });
      if (writeError) throw new Error(`apply_salary_parse failed: ${writeError.message}`);
      stats.written += Number(written ?? 0);
    }

    stats.parsed += updates.length;
    process.stdout.write(
      `\rscanned ${stats.scanned} parsed ${stats.parsed} refused ${stats.refused} skipped ${stats.skipped} written ${stats.written}`,
    );
    if (data.length < pageSize) continue;
  }

  console.log('\n');
  console.log(JSON.stringify(stats, null, 2));
  console.log('provenance', JSON.stringify(provenance, null, 2));
  const total = Math.max(stats.scanned, 1);
  console.log(`coverage ${((stats.parsed / total) * 100).toFixed(1)}% of rows with a salary string`);
  if (!apply) console.log('\nDry-run only. Re-run with --apply to write.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
