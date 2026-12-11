/**
 * E1-3: Bypass 403/WAF blocks on corporate homepages by resolving official logos
 * via Wikidata P154 (Wikimedia Commons) for companies that already have `wikidata_qid`,
 * with domain favicon fallback for remaining verified domains.
 *
 * Defaults to DRY-RUN. Pass `--apply` against production Supabase (`127.0.0.1:5439` refused).
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd scripts/company-logo-wikidata-backfill.ts --limit=200
 *   .\node_modules\.bin\tsx.cmd scripts/company-logo-wikidata-backfill.ts --limit=200 --wikidata-only
 */
import { config as loadDotenv } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';

loadDotenv({ path: '.env.local', quiet: true });

const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const UA = 'LiorvixLogoBackfill/1.0 (+https://liorvix.com)';

function getNumArg(prefix: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  const val = hit ? Number(hit.slice(prefix.length)) : fallback;
  return Number.isFinite(val) && val > 0 ? Math.trunc(val) : fallback;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function toCommonsLogoUrl(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    const fileMatch = trimmed.match(/Special:FilePath\/([^?#]+)/i);
    const filename = fileMatch ? decodeURIComponent(fileMatch[1]) : null;
    if (filename) {
      return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(filename)}?width=256`;
    }
    return trimmed;
  }
  const cleanName = trimmed.replace(/^File:/i, '').trim();
  if (!cleanName) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(cleanName)}?width=256`;
}

async function fetchP154BatchSparql(qids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (qids.length === 0) return out;
  const values = qids.map((q) => `wd:${q}`).join(' ');
  const query = `SELECT ?item ?logo WHERE { VALUES ?item { ${values} } ?item wdt:P154 ?logo . }`;
  const url = `${SPARQL_ENDPOINT}?format=json&query=${encodeURIComponent(query)}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/sparql-results+json',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`SPARQL HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    results?: { bindings?: Array<{ item?: { value?: string }; logo?: { value?: string } }> };
  };
  for (const row of data.results?.bindings ?? []) {
    const itemUri = row.item?.value ?? '';
    const logoVal = row.logo?.value ?? '';
    const qid = itemUri.match(/(Q\d+)$/)?.[1];
    const logoUrl = toCommonsLogoUrl(logoVal);
    if (qid && logoUrl && !out.has(qid)) {
      out.set(qid, logoUrl);
    }
  }
  return out;
}

async function fetchP154BatchApiFallback(qids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (qids.length === 0) return out;
  const url = `${WIKIDATA_API}?action=wbgetentities&ids=${encodeURIComponent(qids.join('|'))}&props=claims&format=json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return out;
  const data = (await res.json()) as {
    entities?: Record<string, { claims?: { P154?: Array<{ mainsnak?: { datavalue?: { value?: string } } }> } }>;
  };
  for (const [qid, entity] of Object.entries(data.entities ?? {})) {
    const rawName = entity.claims?.P154?.[0]?.mainsnak?.datavalue?.value;
    if (typeof rawName === 'string') {
      const logoUrl = toCommonsLogoUrl(rawName);
      if (logoUrl) out.set(qid, logoUrl);
    }
  }
  return out;
}

interface CompanyCandidate {
  id: number;
  name: string;
  domain: string | null;
  logo_status: string | null;
  logo_url: string | null;
  wikidata_qid: string | null;
  active_jobs: number;
}

async function main() {
  const apply = hasFlag('--apply');
  const wikidataOnly = hasFlag('--wikidata-only');
  const limit = getNumArg('--limit=', 200);

  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) throw new Error('Missing Supabase key in .env.local');

  if (apply && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(url)) {
    throw new Error(`Refusing --apply against local proxy (${url}).`);
  }

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const volRows: Array<{ name_key: string; name: string; active_jobs: number }> = [];
  const fetchVolLimit = Math.min(2000, Math.max(limit * 4, 400));

  for (let from = 0; from < fetchVolLimit; from += 1000) {
    const { data, error } = await sb
      .from('company_job_volume')
      .select('name_key,name,active_jobs')
      .order('active_jobs', { ascending: false })
      .range(from, from + Math.min(999, fetchVolLimit - from - 1));
    if (error) throw new Error(`Failed loading company_job_volume: ${error.message}`);
    if (!data || data.length === 0) break;
    volRows.push(...(data as Array<{ name_key: string; name: string; active_jobs: number }>));
    if (data.length < 1000) break;
  }

  const compByKey = new Map<string, Omit<CompanyCandidate, 'active_jobs'>>();
  const names = volRows.map((v) => v.name).filter(Boolean);
  for (let i = 0; i < names.length; i += 200) {
    const chunk = names.slice(i, i + 200);
    const { data, error } = await sb
      .from('companies')
      .select('id,name,domain,logo_status,logo_url,wikidata_qid')
      .in('name', chunk);
    if (error) throw new Error(`Failed loading companies: ${error.message}`);
    for (const c of (data ?? []) as Array<Omit<CompanyCandidate, 'active_jobs'>>) {
      compByKey.set(c.name.trim().toLowerCase(), c);
    }
  }

  const missingCandidates: CompanyCandidate[] = [];
  for (const v of volRows) {
    if (missingCandidates.length >= limit) break;
    const comp = compByKey.get(v.name_key);
    if (!comp || !comp.id) continue;
    if (comp.logo_status === 'ok' && comp.logo_url) continue;
    if (isKnownAggregatorOrSpamCompany(comp.name)) continue;
    missingCandidates.push({ ...comp, active_jobs: v.active_jobs });
  }

  const qids = [...new Set(
    missingCandidates
      .map((c) => (c.wikidata_qid ?? '').trim().toUpperCase())
      .filter((q) => /^Q\d+$/.test(q)),
  )];

  const p154ByQid = new Map<string, string>();
  let sparqlErrors = 0;
  for (let i = 0; i < qids.length; i += 50) {
    const batch = qids.slice(i, i + 50);
    try {
      const hits = await fetchP154BatchSparql(batch);
      for (const [k, v] of hits.entries()) p154ByQid.set(k, v);
    } catch {
      sparqlErrors++;
      try {
        const fallbackHits = await fetchP154BatchApiFallback(batch);
        for (const [k, v] of fallbackHits.entries()) p154ByQid.set(k, v);
      } catch {
        // Non-fatal; continue remaining batches.
      }
    }
  }

  const updates: Array<{ id: number; name: string; active_jobs: number; source: 'wikidata_p154' | 'domain_s2_fallback'; logo_url: string }> = [];
  for (const c of missingCandidates) {
    const qid = (c.wikidata_qid ?? '').trim().toUpperCase();
    const p154Url = qid ? p154ByQid.get(qid) : undefined;
    if (p154Url) {
      updates.push({ id: c.id, name: c.name, active_jobs: c.active_jobs, source: 'wikidata_p154', logo_url: p154Url });
      continue;
    }
    if (!wikidataOnly && c.domain && c.domain.includes('.')) {
      updates.push({
        id: c.id,
        name: c.name,
        active_jobs: c.active_jobs,
        source: 'domain_s2_fallback',
        logo_url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(c.domain)}&sz=128`,
      });
    }
  }

  const p154Hits = updates.filter((u) => u.source === 'wikidata_p154');
  const s2Hits = updates.filter((u) => u.source === 'domain_s2_fallback');

  console.log(`\n=== Logo WAF-Bypass Backfill (${apply ? 'APPLY' : 'DRY-RUN'}) ===`);
  console.log(`Missing-logo direct employers scanned (limit=${limit}): ${missingCandidates.length}`);
  console.log(`Candidates with wikidata_qid: ${qids.length} (SPARQL fallback errors: ${sparqlErrors})`);
  console.log(`Wikidata P154 hits: ${p154Hits.length}`);
  console.log(`Verified-domain S2 fallback hits: ${s2Hits.length}`);
  console.log(`Total recoverable logos: ${updates.length}`);

  console.log('\nTop 15 Wikidata P154 Samples:');
  for (const u of p154Hits.slice(0, 15)) {
    console.log(`  [${u.active_jobs} jobs] ${u.name} -> ${u.logo_url}`);
  }
  if (s2Hits.length > 0) {
    console.log('\nTop 10 Verified-Domain Fallback Samples:');
    for (const u of s2Hits.slice(0, 10)) {
      console.log(`  [${u.active_jobs} jobs] ${u.name} -> ${u.logo_url}`);
    }
  }

  const outPath = path.resolve('.tmp', 'logo-backfill-dry-run.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(
    outPath,
    JSON.stringify({
      mode: apply ? 'apply' : 'dry-run',
      generatedAt: new Date().toISOString(),
      scanned: missingCandidates.length,
      p154Count: p154Hits.length,
      s2Count: s2Hits.length,
      updates,
    }, null, 2),
    'utf8',
  );
  console.log(`\nReport saved to ${outPath}`);

  if (apply && updates.length > 0) {
    let written = 0;
    for (const u of updates) {
      const { error } = await sb
        .from('companies')
        .update({ logo_url: u.logo_url, logo_status: 'ok' })
        .eq('id', u.id)
        .neq('logo_status', 'ok');
      if (!error) written++;
    }
    console.log(`Applied ${written} / ${updates.length} logo updates to companies.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
