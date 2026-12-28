/**
 * Daily incremental company profile enrichment queue (Q2-3).
 *
 * Targets newly added or incomplete direct-employer companies (`active_jobs >= 3`)
 * missing a company description or official logo, enriching them cleanly with
 * zero LLM calls:
 *   1. Company description: extracted deterministically from up to 5 active JDs
 *      via `extractCompanyBioFromJd` (zero external crawling).
 *   2. Company logo: resolves Wikidata P154 via `wbgetentities` when `wikidata_qid`
 *      is known, or derives verified domain from `website` (excluding ATS hosts)
 *      with favicon fallback.
 *
 * Kill-switch: `COMPANY_ENRICH_AUTO_WORKER=false` disables scheduled execution.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { extractCompanyBioFromJd } from '@/lib/company-enrichment/jd-bio';
import { classifyCompanyQualityTier, isMarqueeSTierBrand } from '@/lib/company-quality-tier';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';
import { inspectImage, safeSlug } from '@/lib/logo-candidates';

export const COMPANY_ENRICH_FLAG = 'COMPANY_ENRICH_AUTO_WORKER';
const DEFAULT_MIN_ACTIVE_JOBS = 3;
const DEFAULT_BATCH_LIMIT = 30;
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const UA = 'LiorvixCompanyEnrichWorker/1.0 (+https://liorvix.com)';
const DEFAULT_ASSETS_BUCKET = 'risingpath-assets';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

const ATS_HOST_RE =
  /(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|workday\.com|smartrecruiters\.com|icims\.com|taleo\.net|oraclecloud\.com|bamboohr\.com|workable\.com|recruitee\.com|breezy\.hr|teamtailor\.com|jobs\.personio\.de|jobs\.personio\.com|pinpointhq\.com|ats\.rippling\.com|herp\.careers|avature\.net|eightfold\.ai|jobs2web\.com|brassring\.com|linkedin\.com)$/i;

export function companyEnrichmentWorkerEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[COMPANY_ENRICH_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function extractRegistrableWebsiteHost(website: string | null | undefined): string | null {
  const raw = String(website || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || !host.includes('.') || ATS_HOST_RE.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

export function toCommonsLogoUrl(rawFile: string | null | undefined): string | null {
  const clean = String(rawFile || '').replace(/^File:/i, '').trim();
  if (!clean) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(clean)}?width=256`;
}

async function fetchWikidataP154Map(qids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (qids.length === 0) return out;
  try {
    const url = `${WIKIDATA_API}?action=wbgetentities&ids=${encodeURIComponent(qids.slice(0, 50).join('|'))}&props=claims&format=json`;
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return out;
    const data = (await res.json()) as {
      entities?: Record<string, { claims?: { P154?: Array<{ mainsnak?: { datavalue?: { value?: string } } }> } }>;
    };
    for (const [qid, entity] of Object.entries(data.entities ?? {})) {
      const file = entity.claims?.P154?.[0]?.mainsnak?.datavalue?.value;
      const logoUrl = toCommonsLogoUrl(file);
      if (logoUrl) out.set(qid, logoUrl);
    }
  } catch {
    // Non-fatal network hiccup; next daily cycle will retry cleanly.
  }
  return out;
}

export interface CompanyEnrichmentCycleResult {
  enabled: boolean;
  bootstrapped: number;
  scanned: number;
  biosFilled: number;
  logosFilled: number;
  domainsFilled: number;
  failed: number;
}

export interface CompanyEnrichmentOptions {
  minActiveJobs?: number;
  limit?: number;
  apply?: boolean;
  fetchP154?: (qids: string[]) => Promise<Map<string, string>>;
  persistLogo?: (company: { id: number; name: string }, candidateUrls: string[]) => Promise<{ logoUrl: string; sourceUrl: string } | null>;
}

async function defaultPersistLogoToOwnStorage(
  client: SupabaseClient,
  company: { id: number; name: string },
  candidateUrls: string[],
): Promise<{ logoUrl: string; sourceUrl: string } | null> {
  const storage = (client as unknown as {
    storage?: {
      from: (bucket: string) => {
        upload: (
          path: string,
          data: Buffer,
          opts: { contentType: string; upsert: boolean },
        ) => Promise<{ error: { message?: string } | null }>;
      };
    };
  }).storage;
  const baseUrl = (
    process.env.NEXT_PUBLIC_SUPABASE_URL
    || process.env.SUPABASE_URL
    || ''
  ).trim().replace(/\/+$/, '');
  const bucket = (process.env.SUPABASE_ASSETS_BUCKET || DEFAULT_ASSETS_BUCKET).trim();
  if (!storage || typeof storage.from !== 'function' || !baseUrl) {
    return null;
  }

  for (const candidateUrl of candidateUrls) {
    try {
      const res = await fetch(candidateUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) continue;
      const ab = await res.arrayBuffer();
      if (ab.byteLength < 64 || ab.byteLength > MAX_LOGO_BYTES) continue;
      const buf = Buffer.from(ab);
      const info = inspectImage(buf);
      if (!info) continue;
      // Reject tiny 16x16 generic globes from favicon services
      if (info.mime !== 'image/svg+xml' && info.width > 0 && info.width < 32) continue;

      const objectPath = `company-logos/${safeSlug(company.name)}-${company.id}.${info.ext}`;
      const uploaded = await storage.from(bucket).upload(objectPath, buf, {
        contentType: info.mime,
        upsert: true,
      });
      if (uploaded.error) continue;

      return {
        logoUrl: `${baseUrl}/storage/v1/object/public/${bucket}/${objectPath}`,
        sourceUrl: candidateUrl,
      };
    } catch {
      // Try next candidate cleanly.
    }
  }
  return null;
}

interface CompanyRow {
  id: number;
  name: string;
  domain: string | null;
  website: string | null;
  description: string | null;
  logo_status: string | null;
  logo_url: string | null;
  wikidata_qid: string | null;
  listed_status?: string | null;
  employees?: number | null;
  quality_tier?: string | null;
}

export async function runCompanyEnrichmentCycle(
  client: SupabaseClient,
  options: CompanyEnrichmentOptions = {},
): Promise<CompanyEnrichmentCycleResult> {
  if (!companyEnrichmentWorkerEnabled()) {
    return { enabled: false, bootstrapped: 0, scanned: 0, biosFilled: 0, logosFilled: 0, domainsFilled: 0, failed: 0 };
  }

  const minActiveJobs = Math.max(1, options.minActiveJobs ?? DEFAULT_MIN_ACTIVE_JOBS);
  const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_BATCH_LIMIT, 100));
  const apply = options.apply !== false;
  const fetchP154 = options.fetchP154 ?? fetchWikidataP154Map;
  const persistLogo = options.persistLogo
    ?? ((company: { id: number; name: string }, urls: string[]) => defaultPersistLogoToOwnStorage(client, company, urls));

  const { data: volData, error: volError } = await client
    .from('company_job_volume')
    .select('name_key,name,active_jobs')
    .gte('active_jobs', minActiveJobs)
    .order('active_jobs', { ascending: false })
    .limit(1000);

  if (volError || !volData || volData.length === 0) {
    return { enabled: true, bootstrapped: 0, scanned: 0, biosFilled: 0, logosFilled: 0, domainsFilled: 0, failed: volError ? 1 : 0 };
  }

  const names = (volData as Array<{ name: string }>).map((v) => v.name).filter(Boolean);
  const byKey = new Map<string, CompanyRow>();
  const activeJobsByKey = new Map<string, number>();
  for (const v of volData as Array<{ name_key?: string; name: string; active_jobs?: number }>) {
    if (v.name) activeJobsByKey.set(v.name.trim().toLowerCase(), Number(v.active_jobs) || 0);
    if (v.name_key) activeJobsByKey.set(v.name_key.trim().toLowerCase(), Number(v.active_jobs) || 0);
  }
  for (let i = 0; i < names.length; i += 200) {
    const { data, error } = await client
      .from('companies')
      .select('id,name,domain,website,description,logo_status,logo_url,wikidata_qid,listed_status,employees,quality_tier')
      .in('name', names.slice(i, i + 200));
    if (error || !data) continue;
    for (const row of data as CompanyRow[]) {
      byKey.set(row.name.trim().toLowerCase(), row);
    }
  }

  let bootstrapped = 0;
  const targets: CompanyRow[] = [];
  for (const v of volData as Array<{ name_key: string; name: string }>) {
    if (targets.length >= limit) break;
    if (isKnownAggregatorOrSpamCompany(v.name)) continue;
    let comp = byKey.get(v.name_key) ?? byKey.get(v.name.trim().toLowerCase());
    if (!comp && apply) {
      try {
        const insertApi = client.from('companies') as unknown as {
          insert?: (row: Record<string, unknown>) => {
            select: (cols: string) => {
              maybeSingle: () => Promise<{ data: CompanyRow | null; error: { message?: string } | null }>;
            };
          };
        };
        if (typeof insertApi.insert === 'function') {
          const inserted = await insertApi
            .insert({ name: v.name.trim(), logo_status: 'pending', profile_status: 'pending' })
            .select('id,name,domain,website,description,logo_status,logo_url,wikidata_qid')
            .maybeSingle();
          if (!inserted.error && inserted.data?.id) {
            comp = inserted.data;
            byKey.set(comp.name.trim().toLowerCase(), comp);
            bootstrapped += 1;
          }
        }
      } catch {
        // Ignore race/duplicate errors; next cycle will pick up the row.
      }
    }
    if (!comp || !comp.id) continue;
    const missingDesc = !comp.description || !comp.description.trim();
    const missingLogo = comp.logo_status !== 'ok' || !comp.logo_url;
    const needsTierSync = !comp.quality_tier || (isMarqueeSTierBrand(comp.name) && comp.quality_tier !== 'S');
    if (!missingDesc && !missingLogo && !needsTierSync) continue;
    targets.push(comp);
  }

  const qidsNeedingLogo = [...new Set(
    targets
      .filter((c) => (c.logo_status !== 'ok' || !c.logo_url) && c.wikidata_qid && /^Q\d+$/i.test(c.wikidata_qid.trim()))
      .map((c) => c.wikidata_qid!.trim().toUpperCase()),
  )];
  const p154Map = qidsNeedingLogo.length > 0 ? await fetchP154(qidsNeedingLogo) : new Map<string, string>();

  const result: CompanyEnrichmentCycleResult = {
    enabled: true,
    bootstrapped,
    scanned: targets.length,
    biosFilled: 0,
    logosFilled: 0,
    domainsFilled: 0,
    failed: 0,
  };
  const now = new Date().toISOString();

  for (const company of targets) {
    const patch: Record<string, unknown> = {};
    const missingDesc = !company.description || !company.description.trim();
    const missingLogo = company.logo_status !== 'ok' || !company.logo_url;

    let resolvedDomain = company.domain?.trim() || extractRegistrableWebsiteHost(company.website);

    let sampleJobs: Array<{ description: string | null; job_url: string | null }> = [];
    if (missingDesc || !resolvedDomain) {
      const byId = await client
        .from('jobs_v3')
        .select('description,job_url')
        .eq('company_id', company.id)
        .eq('is_active', true)
        .not('description', 'is', null)
        .order('id', { ascending: false })
        .limit(8);
      sampleJobs = (byId.data ?? []) as Array<{ description: string | null; job_url: string | null }>;
      if (sampleJobs.length === 0) {
        const byName = await client
          .from('jobs_v3')
          .select('description,job_url')
          .eq('company', company.name)
          .eq('is_active', true)
          .not('description', 'is', null)
          .order('id', { ascending: false })
          .limit(8);
        sampleJobs = (byName.data ?? []) as Array<{ description: string | null; job_url: string | null }>;
      }
    }

    if (!resolvedDomain) {
      for (const job of sampleJobs) {
        const host = extractRegistrableWebsiteHost(job.job_url);
        if (host) {
          resolvedDomain = host;
          patch.domain_source = 'apply_url';
          break;
        }
      }
    }
    if (!company.domain && resolvedDomain) {
      patch.domain = resolvedDomain;
    }

    if (missingDesc) {
      for (const job of sampleJobs) {
        const bio = extractCompanyBioFromJd(job.description, company.name);
        if (bio) {
          patch.description = bio;
          patch.profile_status = 'ok';
          if (job.job_url) patch.profile_source_url = job.job_url;
          break;
        }
      }
    }

    if (missingLogo) {
      const qid = company.wikidata_qid?.trim().toUpperCase() || '';
      const p154Url = qid ? p154Map.get(qid) : undefined;
      const candidateUrls: string[] = [];
      if (p154Url) candidateUrls.push(p154Url);
      if (resolvedDomain) {
        candidateUrls.push(
          `https://${resolvedDomain}/apple-touch-icon.png`,
          `https://www.google.com/s2/favicons?domain=${encodeURIComponent(resolvedDomain)}&sz=128`,
          `https://favicon.im/${encodeURIComponent(resolvedDomain)}?larger=true`,
        );
      }
      if (candidateUrls.length > 0) {
        const persisted = await persistLogo({ id: company.id, name: company.name }, candidateUrls);
        if (persisted) {
          patch.logo_url = persisted.logoUrl;
          patch.logo_source_url = persisted.sourceUrl;
          patch.logo_status = 'ok';
        }
      }
    }

    const finalHasLogo = (patch.logo_status ?? company.logo_status) === 'ok'
      && String(patch.logo_url ?? company.logo_url ?? '').includes('/company-logos/');
    const finalHasDesc = Boolean(String(patch.description ?? company.description ?? '').trim());
    const tierRes = classifyCompanyQualityTier({
      name: company.name,
      listedStatus: company.listed_status ?? null,
      employees: company.employees ?? 0,
      activeJobs: activeJobsByKey.get(company.name.trim().toLowerCase()) ?? 0,
      hasOwnLogo: finalHasLogo,
      hasDescription: finalHasDesc,
    });
    if (!company.quality_tier || (tierRes.tier === 'S' && company.quality_tier !== 'S')) {
      patch.quality_tier = tierRes.tier;
      patch.quality_score = tierRes.score;
      patch.quality_signals = tierRes.signals;
      patch.quality_updated_at = now;
    }

    if (Object.keys(patch).length === 0) continue;
    patch.updated_at = now;

    if (apply) {
      const { error } = await client.from('companies').update(patch).eq('id', company.id);
      if (error) {
        result.failed += 1;
        continue;
      }
    }

    if ('description' in patch) result.biosFilled += 1;
    if ('logo_url' in patch) result.logosFilled += 1;
    if ('domain' in patch) result.domainsFilled += 1;
  }

  return result;
}
