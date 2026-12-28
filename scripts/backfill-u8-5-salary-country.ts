/**
 * Stage U8-5 Production Backfill (Dry-Run by default; pass `--apply` to write):
 *  - Phase 1 (Bucket 4): Re-sync `country_code` after migration 0214 + strip verified
 *    bogus `, United States` / `, Canada` suffixes appended onto DE/NL/CA/GB/ME/FR rows.
 *  - Phase 2 (Bucket 1): Re-extract local-country salary from `description` when the
 *    stored `salary_currency` disagrees with `country_code` (Google, Black Forest Labs,
 *    Salesforce, GE Vernova, Binance US, Flatiron Health, Brex, etc.).
 *  - Phase 3 (Buckets 1b / 2 / 3-stipend / 5 / slash-space period): Re-parse every
 *    active salaried row using `parseSalaryRangeDetailed(..., { inferHourly: true, countryCode })`
 *    to fix:
 *      - ~7,961 bare `$`/`¥`/legacy `TWD` & 18 dirty US currency rows
 *      - ~4,700 European `EUR ... / month`, `CAD ... / hour`, `EUR ... / year` rows
 *      - `;` multi-currency bands (Bristol Myers Squibb, GSK, HPE, S&P Global)
 *      - Annual stipends (`€1,000 annually`, `USD 2,000 per year`) & 10x truncated ranges
 *    while preserving genuine Bucket 3 cross-regional salaries in DB for detail-page
 *    reference display (hidden on list cards).
 *
 * Safety invariants:
 *  - Never alters `is_active` or `is_closed`.
 *  - Creates backup snapshot tables `_u85_country_fix_backup_20261228` and
 *    `_u85_salary_fix_backup_20261228` before any write.
 *  - Refuses local dev DB unless `--allow-local-prod-exec` is explicitly passed.
 */
import pg from 'pg';

import { extractSalaryFromDescription } from '@/lib/job-text-extractor';
import { parseSalaryRangeDetailed } from '@/lib/salary-parse';
import { isCurrencyCompatibleWithCountry, normalizeCountryCode } from '@/lib/salary-currency';

const PAGE_SIZE = 5_000;

interface RegionFixRule {
  reason: string;
  match: (row: { region: string; title: string; salary_currency: string | null; country_code: string | null }) => string | null;
}

const REAL_DELAWARE_CITIES_RE =
  /\b(?:wilmington|newark|dover|seaford|claymont|middletown|smyrna|milford|bear|hockessin|rehoboth|lewes|georgetown|laurel|elsmere|camden|brookside|glasgow|pike\s+creek|new\s+castle|delaware)\b/i;

const REAL_NL_CANADA_CITIES_RE =
  /\b(?:st\.?\s*john'?s|corner\s+brook|gander|mount\s+pearl|paradise|conception\s+bay|grand\s+falls|labrador|stephenville|marystown|carbonear|bay\s+roberts|happy\s+valley|clarenville|deer\s+lake|port\s+aux\s+basques|newfoundland)\b/i;

const GERMAN_CITY_OR_SIGNAL_RE =
  /\b(?:oberhausen|heppenheim|paderborn|grafenau|wolkenstein|erzgebirge|heilbronn|burscheid|schwabach|andernach|schwerin|hanau|ehningen|heidenheim|luedinghausen|lüdinghausen|poppendorf|freiburg|altenkirchen|lübeck|lubeck|erding|berlin|munich|münchen|hamburg|frankfurt|stuttgart|cologne|köln|düsseldorf|dusseldorf|leipzig|dresden|nuremberg|nürnberg|mannheim|karlsruhe|bonn|essen|dortmund|bremen|hannover|wiesbaden|mainz|augsburg|ulm|regensburg|wuppertal|bochum|aachen|kiel|rostock|germany|deutschland)\b|\(m\/[wf]\/d\)/i;

const DUTCH_CITY_OR_SIGNAL_RE =
  /\b(?:vianen|rijswijk|amstelveen|nunspeet|geleen|apeldoorn|rosmalen|terneuzen|capelle\s+aan\s+den\s+ijssel|amsterdam|rotterdam|utrecht|eindhoven|groningen|maastricht|nijmegen|zwolle|breda|deventer|tilburg|haarlem|leiden|delft|hilversum|almere|amersfoort|hoofddorp|den\s+haag|the\s+hague|netherlands|nederland)\b/i;

const CANADIAN_IN_US_RE =
  /(?:,\s*(?:QC|ON|BC|AB|MB|NS|NB|SK),\s*ca,\s*United\s+States$|,\s*(?:Capitale\s+Nationale|Mont[eé]r[eé]gie|Estrie|British\s+Columbia|Ontario|Qu[eé]bec|Alberta),\s*CA,\s*United\s+States$|^\s*(?:Ste-Julie|Sainte-Julie|Boucherville|Ch[aâ]teauguay|Cowansville|Brockville|Red\s+Deer|Hagersville|Carseland|Moberly\s+Lake|Oakville|Toronto|Montr[eé]al|Vancouver|Ottawa|Calgary|Edmonton)\b.*,\s*(?:CA|ONTARIO),\s*(?:US,\s*|us,\s*)?United\s+States$)/i;

const REGION_FIX_RULES: RegionFixRule[] = [
  {
    reason: 'uk_postcode_or_gbr_bogus_us_suffix',
    match: ({ region }) => {
      if (/^GBR\s+.+,\s*United\s+States$/i.test(region)) {
        return region.replace(/,\s*United\s+States$/i, ', United Kingdom').trim();
      }
      if (/^Postcodes\s*-\s*CM,\s*SS,\s*CO,\s*RM,\s*IG,\s*United\s+States$/i.test(region)) {
        return region.replace(/,\s*United\s+States$/i, ', United Kingdom').trim();
      }
      if (/(?:,\s*GB,\s*[A-Z0-9 ]+,\s*United\s+States$|,\s*gb,\s*United\s+States$|^Thetford,\s*Norfolk,\s*United\s+States$)/i.test(region)) {
        return region.replace(/,\s*United\s+States$/i, '').trim();
      }
      return null;
    },
  },
  {
    reason: 'germany_de_bogus_us_suffix',
    match: ({ region, title, salary_currency }) => {
      if (!/,\s*DE,\s*United\s+States$/i.test(region) && !/\(DE\),\s*United\s+States$/i.test(region)) {
        return null;
      }
      if (REAL_DELAWARE_CITIES_RE.test(region) || /,\s*US\s*,/i.test(region)) return null;
      if (
        GERMAN_CITY_OR_SIGNAL_RE.test(region)
        || /\(m\/[wf]\/d\)|\(m\/w\/x\)|germany|deutschland/i.test(title)
        || salary_currency === 'EUR'
      ) {
        return region
          .replace(/,\s*DE,\s*United\s+States$/i, ', Germany')
          .replace(/\s*\(DE\),\s*United\s+States$/i, ', Germany')
          .trim();
      }
      return null;
    },
  },
  {
    reason: 'netherlands_nl_bogus_canada_or_us_suffix',
    match: ({ region, salary_currency }) => {
      if (/,\s*NL,\s*Canada$/i.test(region) || /^NL\s*-\s*.+,\s*Canada$/i.test(region)) {
        if (REAL_NL_CANADA_CITIES_RE.test(region)) return null;
        if (DUTCH_CITY_OR_SIGNAL_RE.test(region) || salary_currency === 'EUR') {
          return region
            .replace(/,\s*NL,\s*Canada$/i, ', Netherlands')
            .replace(/,\s*Canada$/i, ', Netherlands')
            .trim();
        }
      }
      if (/Capelle\s+aan\s+den\s+IJssel,\s*United\s+States$/i.test(region)) {
        return region.replace(/,\s*United\s+States$/i, ', Netherlands').trim();
      }
      return null;
    },
  },
  {
    reason: 'canada_ca_bogus_us_suffix',
    match: ({ region }) => {
      if (CANADIAN_IN_US_RE.test(region)) {
        return region
          .replace(/,\s*(?:us|US),\s*United\s+States$/i, ', Canada')
          .replace(/,\s*United\s+States$/i, ', Canada')
          .trim();
      }
      return null;
    },
  },
  {
    reason: 'montenegro_me_or_france_bogus_us_suffix',
    match: ({ region }) => {
      if (/^(?:Herceg\s+Novi|Luštica|Lustica),\s*ME,\s*United\s+States$/i.test(region)) {
        return region.replace(/,\s*ME,\s*United\s+States$/i, ', Montenegro').trim();
      }
      if (/^LA\s+SEYNE\s+SUR\s+MER,\s*United\s+States$/i.test(region)) {
        return 'La Seyne-sur-Mer, France';
      }
      return null;
    },
  },
  {
    reason: 'malta_ny_us_state',
    match: ({ region, country_code }) => {
      if (/^Malta,\s*New\s+York$/i.test(region.trim()) && country_code === 'MT') {
        return 'Malta, New York, United States';
      }
      return null;
    },
  },
];

function numEq(a: number | string | null | undefined, b: number | null | undefined): boolean {
  const na = a === null || a === undefined || a === '' ? null : Number(a);
  const nb = b === null || b === undefined ? null : Number(b);
  if (na === null && nb === null) return true;
  if (na === null || nb === null) return false;
  return Math.abs(na - nb) < 0.005;
}

function strEq(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? '').trim() === (b ?? '').trim();
}

function boolEq(a: boolean | null | undefined, b: boolean | null | undefined): boolean {
  return Boolean(a) === Boolean(b);
}

async function ensureBackupTables(client: pg.Client): Promise<void> {
  await client.query(`
    create table if not exists public._u85_country_fix_backup_20261228 (
      id integer primary key,
      old_region text,
      old_country_code text,
      old_continent text,
      new_region text,
      new_country_code text,
      fix_reason text not null,
      backed_up_at timestamptz not null default now()
    );
    create table if not exists public._u85_salary_fix_backup_20261228 (
      id integer primary key,
      old_salary_range text,
      old_salary_source text,
      old_salary_min numeric,
      old_salary_max numeric,
      old_salary_currency text,
      old_salary_period text,
      old_salary_annual_min numeric,
      old_salary_annual_max numeric,
      old_salary_period_guessed boolean,
      old_salary_period_inferred boolean,
      old_salary_currency_inferred boolean,
      new_salary_range text,
      new_salary_currency text,
      fix_reason text not null,
      backed_up_at timestamptz not null default now()
    );
  `);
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
  if (!allowLocal && ['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname) && (parsedUrl.port || '5432') === '5432') {
    console.error('Refusing to run against local dev DB without --allow-local-prod-exec');
    process.exit(2);
  }

  console.log(`U8-5 backfill | host=${parsedUrl.hostname}:${parsedUrl.port || 5432} | mode=${apply ? 'APPLY' : 'DRY-RUN'} | utc=${new Date().toISOString()}`);

  const client = new pg.Client({ connectionString: url, ssl: false, statement_timeout: 600_000 });
  await client.connect();

  try {
    if (apply) await ensureBackupTables(client);

    // =========================================================================
    // PHASE 1: Bucket 4 — Region suffix & job_country_code drift repair
    // =========================================================================
    console.log('\n--- Phase 1: Bucket 4 country_code & bogus suffix audit ---');
    const candidateRegions = await client.query<{
      id: number;
      title: string;
      region: string;
      country_code: string | null;
      computed_cc: string | null;
      continent: string | null;
      salary_currency: string | null;
    }>(`
      select id, title, region, trim(country_code) as country_code,
             trim(public.job_country_code(region)) as computed_cc,
             continent, salary_currency
        from public.jobs_v3
       where is_active = true
         and region is not null
         and (
           region ~* ', (DE|CA|ME|GB|gb), United States$'
           or region ~* '\\(DE\\), United States$'
           or region ~* '^GBR .*United States$'
           or region ~* ', GB, .*United States$'
           or region ~* ', NL, Canada$'
           or region ~* '^NL - .*, Canada$'
           or region ~* 'Capelle aan den IJssel, United States$'
           or region ~* 'LA SEYNE SUR MER, United States$'
           or region ~* '^Thetford, Norfolk, United States$'
           or region ~* '^Postcodes - CM, SS, CO, RM, IG, United States$'
           or region ~* '^Malta, New York$'
           or (trim(coalesce(country_code, '')) <> coalesce(trim(public.job_country_code(region)), ''))
         )
    `);

    const regionFixes: Array<{
      id: number;
      old_region: string;
      old_cc: string | null;
      old_continent: string | null;
      new_region: string;
      reason: string;
    }> = [];
    const regionCounts: Record<string, number> = {};

    for (const row of candidateRegions.rows) {
      let fixedRegion: string | null = null;
      let reason = '';
      for (const rule of REGION_FIX_RULES) {
        const next = rule.match(row);
        if (next && next !== row.region) {
          fixedRegion = next;
          reason = rule.reason;
          break;
        }
      }
      if (fixedRegion) {
        regionFixes.push({
          id: row.id,
          old_region: row.region,
          old_cc: row.country_code,
          old_continent: row.continent,
          new_region: fixedRegion,
          reason,
        });
        regionCounts[reason] = (regionCounts[reason] || 0) + 1;
      } else if ((row.country_code ?? '') !== (row.computed_cc ?? '')) {
        // Pure job_country_code() drift (after migration 0214)
        regionFixes.push({
          id: row.id,
          old_region: row.region,
          old_cc: row.country_code,
          old_continent: row.continent,
          new_region: row.region,
          reason: 'job_country_code_0214_resync',
        });
        regionCounts['job_country_code_0214_resync'] = (regionCounts['job_country_code_0214_resync'] || 0) + 1;
      }
    }

    console.log('Phase 1 candidates:', regionFixes.length, JSON.stringify(regionCounts));
    for (const sample of regionFixes.slice(0, 12)) {
      console.log(`  [P1] #${sample.id} (${sample.reason}): "${sample.old_region}" [${sample.old_cc}] -> "${sample.new_region}"`);
    }

    if (apply && regionFixes.length > 0) {
      for (let i = 0; i < regionFixes.length; i += 500) {
        const batch = regionFixes.slice(i, i + 500);
        for (const item of batch) {
          await client.query(
            `insert into public._u85_country_fix_backup_20261228
               (id, old_region, old_country_code, old_continent, new_region, new_country_code, fix_reason)
             values ($1, $2, $3, $4, $5, trim(public.job_country_code($5)), $6)
             on conflict (id) do nothing`,
            [item.id, item.old_region, item.old_cc, item.old_continent, item.new_region, item.reason],
          );
          await client.query(
            `update public.jobs_v3 set region = $2 where id = $1`,
            [item.id, item.new_region],
          );
        }
      }
      console.log(`Phase 1 applied: ${regionFixes.length} rows updated.`);
    }

    // =========================================================================
    // PHASE 2: Bucket 1 — Multi-currency JD rescue for foreign-currency rows
    // =========================================================================
    console.log('\n--- Phase 2: Bucket 1 multi-currency JD rescue ---');
    const mismatchedRows = await client.query<{
      id: number;
      company: string;
      region: string | null;
      country_code: string | null;
      salary_range: string | null;
      salary_source: string | null;
      salary_min: string | null;
      salary_max: string | null;
      salary_currency: string | null;
      salary_period: string | null;
      salary_annual_min: string | null;
      salary_annual_max: string | null;
      salary_period_guessed: boolean | null;
      salary_period_inferred: boolean | null;
      salary_currency_inferred: boolean | null;
      description: string | null;
    }>(`
      select id, company, region, trim(country_code) as country_code,
             salary_range, salary_source,
             salary_min, salary_max, salary_currency, salary_period,
             salary_annual_min, salary_annual_max,
             salary_period_guessed, salary_period_inferred, salary_currency_inferred,
             description
        from public.jobs_v3
       where is_active = true
         and country_code is not null
         and salary_range is not null
         and description is not null
         and length(description) >= 60
         and salary_currency is not null
         and not (
           (trim(country_code) = 'US' and upper(salary_currency) = 'USD')
           or (trim(country_code) = 'CA' and upper(salary_currency) = 'CAD')
           or (trim(country_code) in ('GB','UK') and upper(salary_currency) = 'GBP')
           or (trim(country_code) = 'AU' and upper(salary_currency) = 'AUD')
           or (trim(country_code) = 'NZ' and upper(salary_currency) = 'NZD')
           or (trim(country_code) = 'SG' and upper(salary_currency) = 'SGD')
           or (trim(country_code) = 'HK' and upper(salary_currency) = 'HKD')
           or (trim(country_code) = 'TW' and upper(salary_currency) = 'TWD')
           or (trim(country_code) = 'JP' and upper(salary_currency) = 'JPY')
           or (trim(country_code) = 'KR' and upper(salary_currency) = 'KRW')
           or (trim(country_code) = 'CH' and upper(salary_currency) = 'CHF')
           or (trim(country_code) = 'SE' and upper(salary_currency) = 'SEK')
           or (trim(country_code) = 'NO' and upper(salary_currency) = 'NOK')
           or (trim(country_code) = 'DK' and upper(salary_currency) = 'DKK')
           or (trim(country_code) = 'PL' and upper(salary_currency) in ('PLN','EUR'))
           or (trim(country_code) = 'CZ' and upper(salary_currency) in ('CZK','EUR'))
           or (trim(country_code) = 'HU' and upper(salary_currency) in ('HUF','EUR'))
           or (trim(country_code) = 'RO' and upper(salary_currency) in ('RON','EUR'))
           or (trim(country_code) in ('DE','FR','NL','IE','ES','IT','BE','AT','PT','FI','LU','GR','SK','EE','LV','LT','SI','MT','CY','HR','ME') and upper(salary_currency) = 'EUR')
         )
    `);

    const rescuedIds = new Set<number>();
    let rescuedCount = 0;
    const rescuedSamples: string[] = [];

    const watchedIds = new Set([1045227, 706524, 1047213, 139318, 986401, 599305, 770200, 21887, 885775]);
    for (const row of mismatchedRows.rows) {
      const cc = normalizeCountryCode(row.country_code);
      if (!cc || !row.description) continue;
      // Skip bare `$` / bare `¥` rows here — Phase 3 handles them without rewriting `salary_range`!
      const reparsedSame = parseSalaryRangeDetailed(row.salary_range, { inferHourly: true, countryCode: cc }).parsed;
      if (reparsedSame?.currency && isCurrencyCompatibleWithCountry(reparsedSame.currency, cc)) {
        continue;
      }
      const extracted = extractSalaryFromDescription(row.description, {
        countryCode: cc,
        region: row.region,
      });
      if (!extracted?.parsed.currency || !isCurrencyCompatibleWithCountry(extracted.parsed.currency, cc)) {
        if (watchedIds.has(row.id)) {
          console.log(`  [P2-WATCH-SKIP] #${row.id} ${row.company} [${cc}]: "${row.salary_range}" -> extracted=${extracted ? `${extracted.rawText} (${extracted.parsed.currency})` : 'null'}`);
        }
        continue;
      }

      rescuedCount += 1;
      rescuedIds.add(row.id);
      if (rescuedSamples.length < 15 || watchedIds.has(row.id)) {
        rescuedSamples.push(
          `  [P2] #${row.id} ${row.company} [${cc}]: "${row.salary_range}" (${row.salary_currency}) -> "${extracted.rawText}" (${extracted.parsed.currency})`,
        );
      }
      if (apply) {
        const p = extracted.parsed;
        await client.query(
          `insert into public._u85_salary_fix_backup_20261228
             (id, old_salary_range, old_salary_source, old_salary_min, old_salary_max,
              old_salary_currency, old_salary_period, old_salary_annual_min, old_salary_annual_max,
              old_salary_period_guessed, old_salary_period_inferred, old_salary_currency_inferred,
              new_salary_range, new_salary_currency, fix_reason)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'bucket1_jd_country_rescue')
           on conflict (id) do nothing`,
          [
            row.id, row.salary_range, row.salary_source, row.salary_min, row.salary_max,
            row.salary_currency, row.salary_period, row.salary_annual_min, row.salary_annual_max,
            row.salary_period_guessed, row.salary_period_inferred, row.salary_currency_inferred,
            extracted.rawText, p.currency,
          ],
        );
        await client.query(
          `update public.jobs_v3
              set salary_range = $2,
                  salary_source = 'official_description',
                  salary_min = $3,
                  salary_max = $4,
                  salary_currency = $5,
                  salary_period = $6,
                  salary_annual_min = $7,
                  salary_annual_max = $8,
                  salary_period_guessed = $9,
                  salary_period_inferred = $10,
                  salary_currency_inferred = $11
            where id = $1`,
          [
            row.id, extracted.rawText, p.min, p.max, p.currency, p.period,
            p.annualMin, p.annualMax, p.periodGuessed, p.periodInferred, Boolean(p.currencyInferred),
          ],
        );
      }
    }

    console.log(`Phase 2 multi-currency JD rescues: ${rescuedCount} (out of ${mismatchedRows.rows.length} scanned mismatched rows)`);
    for (const line of rescuedSamples) console.log(line);

    // =========================================================================
    // PHASE 3: Full-catalogue re-derivation (Buckets 1b / 2 / period / 3-stipend / 5)
    // =========================================================================
    console.log('\n--- Phase 3: Full active salaried catalogue re-derivation ---');
    let lastId = 0;
    let scanned = 0;
    let updatedValid = 0;
    let clearedInvalid = 0;
    const reasonCounts: Record<string, number> = {};
    const p3Samples: string[] = [];

    const clearSamples: Record<string, string[]> = {};
    for (;;) {
      const { rows } = await client.query<{
        id: number;
        company: string;
        country_code: string | null;
        salary_range: string;
        salary_source: string | null;
        salary_min: string | null;
        salary_max: string | null;
        salary_currency: string | null;
        salary_period: string | null;
        salary_annual_min: string | null;
        salary_annual_max: string | null;
        salary_period_guessed: boolean | null;
        salary_period_inferred: boolean | null;
        salary_currency_inferred: boolean | null;
      }>(`
        select id, company, trim(country_code) as country_code,
               salary_range, salary_source,
               salary_min, salary_max, salary_currency, salary_period,
               salary_annual_min, salary_annual_max,
               salary_period_guessed, salary_period_inferred, salary_currency_inferred
          from public.jobs_v3
         where is_active = true
           and salary_range is not null
           and salary_range <> ''
           and id > $1
         order by id
         limit $2
      `, [lastId, PAGE_SIZE]);
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1].id;
      scanned += rows.length;

      for (const row of rows) {
        if (rescuedIds.has(row.id)) continue;
        const cc = normalizeCountryCode(row.country_code);
        const { parsed, refusal } = parseSalaryRangeDetailed(row.salary_range, {
          inferHourly: true,
          countryCode: cc,
        });

        if (!parsed) {
          // Only clear rows that previously had corrupt numbers stored (stipends, 10x truncated, etc.)
          const hadStoredNums = row.salary_min !== null || row.salary_max !== null || row.salary_currency !== null;
          if (!hadStoredNums) continue;
          const reason = `clear_invalid_${refusal || 'unparseable'}`;
          clearedInvalid += 1;
          reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
          const bucketSamples = clearSamples[reason] || (clearSamples[reason] = []);
          if (bucketSamples.length < 15) {
            bucketSamples.push(`  [${reason}] #${row.id} ${row.company} [${cc || '-'}]: "${row.salary_range}" (was ${row.salary_currency}/${row.salary_period || 'null'} ${row.salary_min}-${row.salary_max})`);
          }
          if (apply) {
            await client.query(
              `insert into public._u85_salary_fix_backup_20261228
                 (id, old_salary_range, old_salary_source, old_salary_min, old_salary_max,
                  old_salary_currency, old_salary_period, old_salary_annual_min, old_salary_annual_max,
                  old_salary_period_guessed, old_salary_period_inferred, old_salary_currency_inferred,
                  new_salary_range, new_salary_currency, fix_reason)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,null,null,$13)
               on conflict (id) do nothing`,
              [
                row.id, row.salary_range, row.salary_source, row.salary_min, row.salary_max,
                row.salary_currency, row.salary_period, row.salary_annual_min, row.salary_annual_max,
                row.salary_period_guessed, row.salary_period_inferred, row.salary_currency_inferred,
                reason,
              ],
            );
            await client.query(
              `update public.jobs_v3
                  set salary_range = null,
                      salary_source = null,
                      salary_min = null,
                      salary_max = null,
                      salary_currency = null,
                      salary_period = null,
                      salary_annual_min = null,
                      salary_annual_max = null,
                      salary_period_guessed = null,
                      salary_period_inferred = null,
                      salary_currency_inferred = null
                where id = $1`,
              [row.id],
            );
          }
          continue;
        }

        const changed =
          !numEq(row.salary_min, parsed.min)
          || !numEq(row.salary_max, parsed.max)
          || !strEq(row.salary_currency, parsed.currency)
          || !strEq(row.salary_period, parsed.period)
          || !numEq(row.salary_annual_min, parsed.annualMin)
          || !numEq(row.salary_annual_max, parsed.annualMax)
          || !boolEq(row.salary_period_guessed, parsed.periodGuessed)
          || !boolEq(row.salary_period_inferred, parsed.periodInferred)
          || !boolEq(row.salary_currency_inferred, Boolean(parsed.currencyInferred));

        if (!changed) continue;

        let reason = 'rederive_other';
        if (!strEq(row.salary_currency, parsed.currency)) {
          reason = `currency_${row.salary_currency || 'NULL'}_to_${parsed.currency || 'NULL'}`;
        } else if (!strEq(row.salary_period, parsed.period)) {
          reason = `period_${row.salary_period || 'NULL'}_to_${parsed.period || 'NULL'}`;
        }
        updatedValid += 1;
        reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
        if (p3Samples.length < 25) {
          p3Samples.push(
            `  [P3-${reason}] #${row.id} ${row.company} [${cc || '-'}]: "${row.salary_range}" `
            + `(${row.salary_currency}/${row.salary_period || 'null'} ${row.salary_annual_min}-${row.salary_annual_max} -> `
            + `${parsed.currency}/${parsed.period || 'null'} ${parsed.annualMin}-${parsed.annualMax})`,
          );
        }

        if (apply) {
          await client.query(
            `insert into public._u85_salary_fix_backup_20261228
               (id, old_salary_range, old_salary_source, old_salary_min, old_salary_max,
                old_salary_currency, old_salary_period, old_salary_annual_min, old_salary_annual_max,
                old_salary_period_guessed, old_salary_period_inferred, old_salary_currency_inferred,
                new_salary_range, new_salary_currency, fix_reason)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             on conflict (id) do nothing`,
            [
              row.id, row.salary_range, row.salary_source, row.salary_min, row.salary_max,
              row.salary_currency, row.salary_period, row.salary_annual_min, row.salary_annual_max,
              row.salary_period_guessed, row.salary_period_inferred, row.salary_currency_inferred,
              row.salary_range, parsed.currency, reason,
            ],
          );
          await client.query(
            `update public.jobs_v3
                set salary_min = $2,
                    salary_max = $3,
                    salary_currency = $4,
                    salary_period = $5,
                    salary_annual_min = $6,
                    salary_annual_max = $7,
                    salary_period_guessed = $8,
                    salary_period_inferred = $9,
                    salary_currency_inferred = $10
              where id = $1`,
            [
              row.id, parsed.min, parsed.max, parsed.currency, parsed.period,
              parsed.annualMin, parsed.annualMax, parsed.periodGuessed, parsed.periodInferred,
              Boolean(parsed.currencyInferred),
            ],
          );
        }
      }
    }

    console.log(`Phase 3 summary: scanned=${scanned}, updatedValid=${updatedValid}, clearedInvalid=${clearedInvalid}`);
    const topReasons = Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]).slice(0, 25);
    console.log('Top Phase 3 reasons:', JSON.stringify(Object.fromEntries(topReasons), null, 2));
    for (const [k, lines] of Object.entries(clearSamples)) {
      console.log(`--- Samples for ${k} ---`);
      for (const line of lines) console.log(line);
    }
    for (const line of p3Samples) console.log(line);

    if (!apply) {
      console.log('\nDRY-RUN complete. Re-run with --apply to write changes with backup tables.');
    } else {
      console.log('\nAPPLY complete.');
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
