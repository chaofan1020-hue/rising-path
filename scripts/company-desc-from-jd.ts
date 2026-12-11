/**
 * E1-4: Zero-crawler company description extraction from active `jobs_v3`
 * descriptions (`About <Company>` / `Who We Are` / brand intro paragraphs) for
 * direct employers that currently have `description is null`.
 *
 * Defaults to DRY-RUN. Pass `--apply` against production Supabase (`127.0.0.1:5439` refused).
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd scripts/company-desc-from-jd.ts --limit=50
 */
import { config as loadDotenv } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractCompanyBioFromJd } from '@/lib/company-enrichment/jd-bio';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';

loadDotenv({ path: '.env.local', quiet: true });

function getNumArg(prefix: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  const val = hit ? Number(hit.slice(prefix.length)) : fallback;
  return Number.isFinite(val) && val > 0 ? Math.trunc(val) : fallback;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

interface CompanyTarget {
  id: number;
  name: string;
  description: string | null;
  active_jobs: number;
}

async function main() {
  const apply = hasFlag('--apply');
  const limit = getNumArg('--limit=', 100);

  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) throw new Error('Missing Supabase key in .env.local');

  if (apply && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(url)) {
    throw new Error(`Refusing --apply against local proxy (${url}).`);
  }

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const volRows: Array<{ name_key: string; name: string; active_jobs: number }> = [];
  const fetchVolLimit = Math.min(2500, Math.max(limit * 6, 600));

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

  const compByKey = new Map<string, Omit<CompanyTarget, 'active_jobs'>>();
  const names = volRows.map((v) => v.name).filter(Boolean);
  for (let i = 0; i < names.length; i += 200) {
    const chunk = names.slice(i, i + 200);
    const { data, error } = await sb
      .from('companies')
      .select('id,name,description')
      .in('name', chunk);
    if (error) throw new Error(`Failed loading companies: ${error.message}`);
    for (const c of (data ?? []) as Array<Omit<CompanyTarget, 'active_jobs'>>) {
      compByKey.set(c.name.trim().toLowerCase(), c);
    }
  }

  const targets: CompanyTarget[] = [];
  for (const v of volRows) {
    if (targets.length >= limit) break;
    const c = compByKey.get(v.name_key);
    if (!c || !c.id || c.description) continue;
    if (isKnownAggregatorOrSpamCompany(c.name)) continue;
    targets.push({ ...c, active_jobs: v.active_jobs });
  }

  const extracted: Array<{ id: number; name: string; active_jobs: number; bio: string; source_url: string | null }> = [];
  for (const target of targets) {
    const { data: jobs, error } = await sb
      .from('jobs_v3')
      .select('id,description,job_url')
      .eq('company_id', target.id)
      .eq('is_active', true)
      .not('description', 'is', null)
      .order('id', { ascending: false })
      .limit(5);
    if (error || !jobs || jobs.length === 0) continue;

    for (const job of jobs as Array<{ id: number; description: string | null; job_url: string | null }>) {
      const bio = extractCompanyBioFromJd(job.description, target.name);
      if (bio) {
        extracted.push({
          id: target.id,
          name: target.name,
          active_jobs: target.active_jobs,
          bio,
          source_url: job.job_url ?? null,
        });
        break;
      }
    }
  }

  console.log(`\n=== JD-About Company Bio Extraction (${apply ? 'APPLY' : 'DRY-RUN'}) ===`);
  console.log(`Missing-bio direct employers scanned (limit=${limit}): ${targets.length}`);
  console.log(`Valid company bios extracted from JDs: ${extracted.length} (${targets.length ? ((extracted.length / targets.length) * 100).toFixed(1) : '0'}%)`);

  console.log('\nTop 15 Extracted Samples:');
  for (const item of extracted.slice(0, 15)) {
    console.log(`  [${item.active_jobs} jobs] ${item.name} :: "${item.bio.slice(0, 140)}${item.bio.length > 140 ? '...' : ''}"`);
  }

  const outPath = path.resolve('.tmp', 'jd-bio-dry-run.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(
    outPath,
    JSON.stringify({
      mode: apply ? 'apply' : 'dry-run',
      generatedAt: new Date().toISOString(),
      scanned: targets.length,
      extractedCount: extracted.length,
      extracted,
    }, null, 2),
    'utf8',
  );
  console.log(`\nReport saved to ${outPath}`);

  if (apply && extracted.length > 0) {
    let written = 0;
    for (const item of extracted) {
      const { error } = await sb
        .from('companies')
        .update({
          description: item.bio,
          profile_status: 'ok',
          profile_source_url: item.source_url,
        })
        .eq('id', item.id)
        .is('description', null);
      if (!error) written++;
    }
    console.log(`Applied ${written} / ${extracted.length} bios to companies.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
