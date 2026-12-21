/**
 * V1-2 Official Company Sponsorship Importer (USCIS H-1B + UK Home Office Skilled Worker).
 * Defaults to DRY-RUN. Pass `--apply` to upsert into production `company_sponsorship_records`.
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts
 *   .\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts --refresh
 *   .\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts --uscis-dir=path --uk-file=path --apply
 */
import { config as loadDotenv } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  matchCompaniesToSponsorship,
  mergeUscisAggregates,
  mergeUscisWithDol,
  parseCaLmiaCsv,
  parseDolLcaCsv,
  parseNlIndHtml,
  parseUkSponsorCsv,
  parseUscisH1bCsv,
  type CaLmiaAggregate,
  type CompanyRef,
  type NlSponsorAggregate,
  type UscisEmployerAggregate,
} from '@/lib/company-sponsorship-matcher';

loadDotenv({ path: '.env.local', quiet: true });

const CACHE_DIR = path.resolve('.tmp', 'visa-data');
const UK_PUBLICATION_URL = 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers';
const NL_IND_URL = 'https://ind.nl/en/public-register-recognised-sponsors/public-register-regular-labour-and-highly-skilled-migrants';
const USCIS_YEAR_FILES = [
  { year: '2022', url: 'https://www.uscis.gov/sites/default/files/document/data/h1b_datahubexport-2022.csv' },
  { year: '2023', url: 'https://www.uscis.gov/sites/default/files/document/data/h1b_datahubexport-2023.csv' },
];

function getArg(prefix: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'LiorvixVisaImporter/1.0 (+https://liorvix.com)' },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return await res.text();
}

async function ensureUkCsv(overridePath: string | null, refresh: boolean): Promise<{ csvText: string; sourceUrl: string }> {
  if (overridePath) {
    const csvText = await fs.readFile(overridePath, 'utf8');
    return { csvText, sourceUrl: UK_PUBLICATION_URL };
  }

  const cachedCsv = path.join(CACHE_DIR, 'uk-sponsors.csv');
  const cachedMeta = path.join(CACHE_DIR, 'uk-sponsors.meta.json');
  if (!refresh) {
    try {
      const [csvText, metaRaw] = await Promise.all([
        fs.readFile(cachedCsv, 'utf8'),
        fs.readFile(cachedMeta, 'utf8'),
      ]);
      const meta = JSON.parse(metaRaw) as { sourceUrl?: string };
      return { csvText, sourceUrl: meta.sourceUrl || UK_PUBLICATION_URL };
    } catch {
      // Cache miss; fetch live below.
    }
  }

  console.log(`Fetching UK sponsor publication page: ${UK_PUBLICATION_URL}`);
  const html = await fetchText(UK_PUBLICATION_URL);
  const match = html.match(/https:\/\/assets\.publishing\.service\.gov\.uk\/[^\s"'<>]+\.csv/i);
  if (!match) {
    throw new Error('Could not find official CSV download URL on GOV.UK page');
  }
  const csvUrl = match[0];
  console.log(`Downloading UK Skilled Worker CSV: ${csvUrl}`);
  const csvText = await fetchText(csvUrl);
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await Promise.all([
    fs.writeFile(cachedCsv, csvText, 'utf8'),
    fs.writeFile(cachedMeta, JSON.stringify({ sourceUrl: csvUrl, downloadedAt: new Date().toISOString() }, null, 2), 'utf8'),
  ]);
  return { csvText, sourceUrl: csvUrl };
}

async function ensureUscisCsvs(
  overrideDir: string | null,
  refresh: boolean,
): Promise<Array<{ label: string; csvText: string }>> {
  if (overrideDir) {
    const entries = await fs.readdir(overrideDir);
    const csvFiles = entries.filter((f) => f.toLowerCase().endsWith('.csv')).sort();
    if (csvFiles.length === 0) {
      throw new Error(`No .csv files found in --uscis-dir=${overrideDir}`);
    }
    const out: Array<{ label: string; csvText: string }> = [];
    for (const file of csvFiles) {
      out.push({ label: file, csvText: await fs.readFile(path.join(overrideDir, file), 'utf8') });
    }
    return out;
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  const out: Array<{ label: string; csvText: string }> = [];
  for (const item of USCIS_YEAR_FILES) {
    const dest = path.join(CACHE_DIR, `h1b_datahubexport-${item.year}.csv`);
    let csvText: string | null = null;
    if (!refresh) {
      try {
        csvText = await fs.readFile(dest, 'utf8');
      } catch {
        csvText = null;
      }
    }
    if (!csvText) {
      console.log(`Downloading USCIS FY${item.year} CSV: ${item.url}`);
      csvText = await fetchText(item.url);
      await fs.writeFile(dest, csvText, 'utf8');
    }
    out.push({ label: `FY${item.year}`, csvText });
  }
  return out;
}

async function loadAllCompanies(supabase: SupabaseClient): Promise<CompanyRef[]> {
  const out: CompanyRef[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('companies')
      .select('id,name')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Failed loading companies: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const row of data as CompanyRef[]) {
      if (row.id && row.name) out.push(row);
    }
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return out;
}

async function loadCompanyJobVolumes(supabase: SupabaseClient): Promise<Map<string, number>> {
  const volumes = new Map<string, number>();
  const pageSize = 1000;
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('company_job_volume')
      .select('name_key,active_jobs')
      .range(from, from + pageSize - 1);
    if (error) {
      console.warn(`Warning: company_job_volume unavailable (${error.message}); coverage weights skipped.`);
      return volumes;
    }
    if (!data || data.length === 0) break;
    for (const row of data as Array<{ name_key?: string; active_jobs?: number }>) {
      if (row.name_key && typeof row.active_jobs === 'number') {
        volumes.set(row.name_key, row.active_jobs);
      }
    }
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return volumes;
}

async function ensureNlHtml(overridePath: string | null, refresh: boolean): Promise<string | null> {
  if (overridePath) {
    return await fs.readFile(overridePath, 'utf8');
  }
  const cachedHtml = path.join(CACHE_DIR, 'nl-ind-sponsors.html');
  if (!refresh) {
    try {
      const existing = await fs.readFile(cachedHtml, 'utf8');
      if (existing.trim().length > 0) return existing;
    } catch {
      // Cache miss
    }
  }
  try {
    console.log(`Downloading NL IND sponsor register: ${NL_IND_URL}`);
    const res = await fetch(NL_IND_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      console.warn(`Warning: NL IND HTTP ${res.status}; skipping NL import unless --nl-file provided.`);
      return null;
    }
    const html = await res.text();
    if (!html || !/<tr\b/i.test(html)) {
      console.warn('Warning: NL IND response did not contain a sponsor table; skipping.');
      return null;
    }
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(cachedHtml, html, 'utf8');
    return html;
  } catch (err) {
    console.warn(`Warning: failed fetching NL IND register (${err instanceof Error ? err.message : String(err)}); skipping.`);
    return null;
  }
}

async function readOptionalCsvDir(dirPath: string): Promise<Array<{ label: string; csvText: string }>> {
  try {
    const entries = await fs.readdir(dirPath);
    const csvFiles = entries.filter((f) => f.toLowerCase().endsWith('.csv')).sort();
    const out: Array<{ label: string; csvText: string }> = [];
    for (const file of csvFiles) {
      out.push({ label: file, csvText: await fs.readFile(path.join(dirPath, file), 'utf8') });
    }
    return out;
  } catch {
    return [];
  }
}

async function main() {
  const apply = hasFlag('--apply');
  const refresh = hasFlag('--refresh');
  const ukOverride = getArg('--uk-file=');
  const uscisOverride = getArg('--uscis-dir=');
  const nlOverride = getArg('--nl-file=');
  const dolDir = getArg('--dol-dir=') || path.join(CACHE_DIR, 'dol');
  const caDir = getArg('--ca-dir=') || path.join(CACHE_DIR, 'ca');

  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) throw new Error('Missing Supabase key in environment (.env.local)');

  if (apply && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(url)) {
    throw new Error(`Refusing --apply against local proxy (${url}). Point SUPABASE_URL to target DB.`);
  }

  const [ukData, uscisFiles, nlHtml, dolFiles, caFiles] = await Promise.all([
    ensureUkCsv(ukOverride, refresh),
    ensureUscisCsvs(uscisOverride, refresh),
    ensureNlHtml(nlOverride, refresh),
    readOptionalCsvDir(dolDir),
    readOptionalCsvDir(caDir),
  ]);

  const ukMap = parseUkSponsorCsv(ukData.csvText);
  const uscisMaps: Map<string, UscisEmployerAggregate>[] = uscisFiles.map((f) => {
    const parsed = parseUscisH1bCsv(f.csvText);
    console.log(`Parsed USCIS ${f.label}: ${parsed.size} normalized employers`);
    return parsed;
  });
  const uscisOnlyMap = mergeUscisAggregates(uscisMaps);
  const dolMaps = dolFiles.map((f) => {
    const parsed = parseDolLcaCsv(f.csvText);
    console.log(`Parsed DOL LCA ${f.label}: ${parsed.size} normalized employers`);
    return parsed;
  });
  const uscisMap = dolMaps.length > 0 ? mergeUscisWithDol(uscisOnlyMap, dolMaps) : uscisOnlyMap;
  const nlMap: Map<string, NlSponsorAggregate> = nlHtml ? parseNlIndHtml(nlHtml) : new Map();
  const caMap: Map<string, CaLmiaAggregate> = new Map();
  for (const f of caFiles) {
    const parsed = parseCaLmiaCsv(f.csvText);
    console.log(`Parsed CA LMIA ${f.label}: ${parsed.size} normalized employers`);
    for (const [k, v] of parsed.entries()) {
      const prev = caMap.get(k);
      if (!prev) caMap.set(k, { ...v, fiscalYears: [...v.fiscalYears], rawNames: [...v.rawNames] });
      else {
        prev.approvedPositions += v.approvedPositions;
        prev.fiscalYears = [...new Set([...prev.fiscalYears, ...v.fiscalYears])].sort();
      }
    }
  }
  console.log(`Merged US employers: ${uscisMap.size} | UK Skilled Worker: ${ukMap.size} | NL IND: ${nlMap.size} | CA LMIA: ${caMap.size}`);

  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const [companies, volumes] = await Promise.all([
    loadAllCompanies(supabase),
    loadCompanyJobVolumes(supabase),
  ]);
  const companyNameById = new Map<number, string>(companies.map((c) => [c.id, c.name]));

  const records = matchCompaniesToSponsorship(
    companies,
    uscisMap,
    ukMap,
    { ukSourceUrl: ukData.sourceUrl },
    { nlMap, caMap },
  );

  const usRecords = records.filter((r) => r.country_code === 'US');
  const gbRecords = records.filter((r) => r.country_code === 'GB');
  const nlRecords = records.filter((r) => r.country_code === 'NL');
  const caRecords = records.filter((r) => r.country_code === 'CA');
  const totalActiveJobs = [...volumes.values()].reduce((acc, n) => acc + n, 0);

  const volOf = (companyId: number) => {
    const name = companyNameById.get(companyId) ?? '';
    return volumes.get(name.trim().toLowerCase()) ?? 0;
  };
  const usVolumeCovered = usRecords.reduce((acc, r) => acc + volOf(r.company_id), 0);
  const gbVolumeCovered = gbRecords.reduce((acc, r) => acc + volOf(r.company_id), 0);

  const topUs = [...usRecords]
    .sort((a, b) => (volOf(b.company_id) - volOf(a.company_id)) || (b.filings_3yr - a.filings_3yr))
    .slice(0, 25);
  const topGb = [...gbRecords]
    .sort((a, b) => volOf(b.company_id) - volOf(a.company_id))
    .slice(0, 20);
  const topNl = [...nlRecords]
    .sort((a, b) => volOf(b.company_id) - volOf(a.company_id))
    .slice(0, 15);

  console.log(`\n=== Company Sponsorship Match Report (${apply ? 'APPLY' : 'DRY-RUN'}) ===`);
  console.log(`Companies loaded: ${companies.length}`);
  console.log(`Matched US (us_h1b): ${usRecords.length} companies (global job-volume share: ${totalActiveJobs ? ((usVolumeCovered / totalActiveJobs) * 100).toFixed(2) : 'n/a'}%)`);
  console.log(`Matched GB (uk_skilled_worker): ${gbRecords.length} companies (global job-volume share: ${totalActiveJobs ? ((gbVolumeCovered / totalActiveJobs) * 100).toFixed(2) : 'n/a'}%)`);
  if (nlMap.size > 0) console.log(`Matched NL (nl_ind_sponsor): ${nlRecords.length} companies`);
  if (caMap.size > 0) console.log(`Matched CA (ca_lmia): ${caRecords.length} companies`);

  console.log('\nTop 25 Matched US Companies (sorted by active jobs, then 3yr filings):');
  for (const r of topUs) {
    const name = companyNameById.get(r.company_id) ?? `#${r.company_id}`;
    const rate = r.approval_rate != null ? `${(r.approval_rate * 100).toFixed(1)}%` : 'n/a';
    console.log(
      `  [id=${r.company_id} jobs=${volOf(r.company_id)}] ${name} -> filings=${r.filings_3yr}, initial=${r.initial_approvals_3yr}, rate=${rate}, conf=${r.match_confidence}, matched=[${r.matched_employer_names.slice(0, 3).join(' | ')}]`,
    );
  }

  console.log('\nTop 20 Matched GB Companies (sorted by active jobs):');
  for (const r of topGb) {
    const name = companyNameById.get(r.company_id) ?? `#${r.company_id}`;
    console.log(
      `  [id=${r.company_id} jobs=${volOf(r.company_id)}] ${name} -> rating=${r.license_rating}, conf=${r.match_confidence}, matched=[${r.matched_employer_names.slice(0, 3).join(' | ')}]`,
    );
  }

  if (topNl.length > 0) {
    console.log('\nTop 15 Matched NL Companies (sorted by active jobs):');
    for (const r of topNl) {
      const name = companyNameById.get(r.company_id) ?? `#${r.company_id}`;
      console.log(
        `  [id=${r.company_id} jobs=${volOf(r.company_id)}] ${name} -> rating=${r.license_rating}, conf=${r.match_confidence}, matched=[${r.matched_employer_names.slice(0, 3).join(' | ')}]`,
      );
    }
  }

  await fs.mkdir(CACHE_DIR, { recursive: true });
  const summaryPath = path.join(CACHE_DIR, 'import-dry-run-summary.json');
  const lookupPath = path.join(CACHE_DIR, 'company-sponsorship-lookup.json');
  await Promise.all([
    fs.writeFile(
      summaryPath,
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          generatedAt: new Date().toISOString(),
          companiesCount: companies.length,
          matchedUsCount: usRecords.length,
          matchedGbCount: gbRecords.length,
          matchedNlCount: nlRecords.length,
          matchedCaCount: caRecords.length,
          topUs: topUs.map((r) => ({ company: companyNameById.get(r.company_id), activeJobs: volOf(r.company_id), ...r })),
          topGb: topGb.map((r) => ({ company: companyNameById.get(r.company_id), activeJobs: volOf(r.company_id), ...r })),
          topNl: topNl.map((r) => ({ company: companyNameById.get(r.company_id), activeJobs: volOf(r.company_id), ...r })),
        },
        null,
        2,
      ),
      'utf8',
    ),
    fs.writeFile(
      lookupPath,
      JSON.stringify({
        generatedAt: new Date().toISOString(),
        records: records.map((r) => ({
          company_id: r.company_id,
          company_name: companyNameById.get(r.company_id) ?? '',
          country_code: r.country_code,
          program: r.program,
          status: r.status,
          filings_3yr: r.filings_3yr,
          initial_approvals_3yr: r.initial_approvals_3yr,
          continuing_approvals_3yr: r.continuing_approvals_3yr,
          approval_rate: r.approval_rate,
          license_rating: r.license_rating,
          fiscal_years: r.fiscal_years,
          matched_employer_names: r.matched_employer_names,
          match_confidence: r.match_confidence,
          source_name: r.source_name,
          source_url: r.source_url,
          active_jobs: volOf(r.company_id),
        })),
      }),
      'utf8',
    ),
  ]);
  console.log(`\nSummary saved to ${summaryPath}`);
  console.log(`Lookup cache saved to ${lookupPath}`);

  if (apply) {
    const now = new Date().toISOString();
    const batchSize = 500;
    let written = 0;
    for (let i = 0; i < records.length; i += batchSize) {
      const slice = records.slice(i, i + batchSize).map((r) => ({
        ...r,
        fetched_at: now,
        updated_at: now,
      }));
      const { error } = await supabase
        .from('company_sponsorship_records')
        .upsert(slice as never[], { onConflict: 'company_id,country_code,program' });
      if (error) {
        throw new Error(`Upsert failed at batch ${i}: ${error.message}`);
      }
      written += slice.length;
    }
    console.log(`Applied ${written} rows into company_sponsorship_records.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
