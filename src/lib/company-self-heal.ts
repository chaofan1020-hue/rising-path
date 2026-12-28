/**
 * Stage U8-4: Weekly Automated New Direct-Employer Self-Healing Engine.
 *
 * Closes the quality loop on newly onboarded or incomplete direct-employer
 * companies with ZERO LLM calls:
 *   1. Bind missing `jobs_v3.company_id` for active non-aggregator companies
 *      (matching existing rows case-insensitively or creating new company rows).
 *   2. Fetch, validate (`inspectImage` >= 32px or SVG), and upload missing
 *      own-bucket HD logos into `risingpath-assets/company-logos/` (zero hotlink).
 *   3. Deterministically enrich missing `description`, `industry`, `hq_country`,
 *      and `employees` from active JDs, official website JSON-LD, and Wikidata.
 *   4. Re-calibrate S / A / B / C `quality_tier` via `classifyCompanyQualityTier`.
 *   5. Call `refresh_job_facets()`, record durable telemetry in `job_sync_runs`
 *      and `job_sync_state`, and write `/var/lib/liorvix-ops/company-self-heal-status.json`.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { extractCompanyBioFromJd } from '@/lib/company-enrichment/jd-bio';
import {
  extractRegistrableWebsiteHost,
  toCommonsLogoUrl,
} from '@/lib/company-enrichment-worker';
import { classifyCompanyQualityTier, isMarqueeSTierBrand } from '@/lib/company-quality-tier';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';
import { inspectImage, safeSlug } from '@/lib/logo-candidates';
import { writeOpsStatusFile } from '@/lib/job-takedown-reconciler';
import { jobWriteTable } from '@/lib/job-write-source';

export const WEEKLY_SELF_HEAL_SOURCE_SYSTEM = 'weekly_company_self_heal';
export const DEFAULT_SELF_HEAL_STATUS_FILE = '/var/lib/liorvix-ops/company-self-heal-status.json';

const UA = 'LiorvixCompanySelfHeal/1.0 (+https://liorvix.com)';
const DEFAULT_ASSETS_BUCKET = 'risingpath-assets';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';

export interface CompanyOfficialMeta {
  description?: string;
  industry?: string;
  hqCountry?: string;
  employees?: number;
  logoUrl?: string;
}

export interface WeeklyCompanySelfHealOptions {
  apply?: boolean;
  logoLimit?: number;
  profileLimit?: number;
  tierLimit?: number;
  statusFilePath?: string | null;
  now?: Date;
  fetchWebsiteHtml?: (domain: string) => Promise<string | null>;
  fetchWikidataMeta?: (qids: string[]) => Promise<Map<string, { p154Url?: string; employees?: number }>>;
  persistLogo?: (
    company: { id: number; name: string },
    candidateUrls: string[],
  ) => Promise<{ logoUrl: string; sourceUrl: string } | null>;
}

export interface WeeklyCompanySelfHealResult {
  ok: boolean;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  companiesBootstrapped: number;
  jobsCompanyIdBound: number;
  logoCandidates: number;
  logosHealed: number;
  profileCandidates: number;
  biosFilled: number;
  industriesFilled: number;
  hqCountriesFilled: number;
  employeesFilled: number;
  tiersSynced: number;
  facetsRefreshed: boolean;
  errors: number;
  message: string;
}

const HQ_COUNTRY_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:united states|u\.s\.a\.?|usa|san francisco|new york|seattle|boston|austin|chicago|los angeles|silicon valley|palo alto|mountain view|menlo park|atlanta|dallas|denver|miami|washington,\s*d\.?c\.?|california|texas|massachusetts|delaware|illinois|virginia|north carolina|minnesota|new jersey|pennsylvania|ohio|michigan|georgia|washington)\b/i, 'United States'],
  [/\b(?:united kingdom|u\.k\.|england|scotland|london|manchester|edinburgh|cambridge,\s*uk|oxford,\s*uk|bristol|birmingham|leeds|glasgow)\b/i, 'United Kingdom'],
  [/\b(?:germany|deutschland|berlin|munich|m[üu]nchen|frankfurt|hamburg|stuttgart|d[üu]sseldorf|cologne|k[öo]ln|walldorf|herzogenaurach|leverkusen|wolfsburg)\b/i, 'Germany'],
  [/\b(?:france|paris|lyon|toulouse|marseille|lille|bordeaux|nantes|courbevoie|boulogne-billancourt)\b/i, 'France'],
  [/\b(?:switzerland|schweiz|suisse|zurich|z[üu]rich|geneva|gen[èe]ve|basel|bern|lausanne|zug|winterthur)\b/i, 'Switzerland'],
  [/\b(?:netherlands|holland|amsterdam|rotterdam|utrecht|eindhoven|the hague|delft)\b/i, 'Netherlands'],
  [/\b(?:singapore)\b/i, 'Singapore'],
  [/\b(?:japan|tokyo|osaka|yokohama|kyoto|nagoya|fukuoka|shibuya|minato-ku|chiyoda-ku)\b/i, 'Japan'],
  [/\b(?:canada|toronto|vancouver|montr[ée]al|ottawa|calgary|waterloo|edmonton|qu[ée]bec)\b/i, 'Canada'],
  [/\b(?:australia|sydney|melbourne|brisbane|perth|adelaide|canberra)\b/i, 'Australia'],
  [/\b(?:hong kong)\b/i, 'Hong Kong'],
  [/\b(?:south korea|republic of korea|seoul|pangyo|busan|suwon)\b/i, 'South Korea'],
  [/\b(?:ireland|dublin|cork|galway)\b/i, 'Ireland'],
  [/\b(?:sweden|stockholm|gothenburg|malm[öo])\b/i, 'Sweden'],
  [/\b(?:spain|madrid|barcelona)\b/i, 'Spain'],
  [/\b(?:italy|milan|milano|rome|roma|turin|torino)\b/i, 'Italy'],
  [/\b(?:denmark|copenhagen)\b/i, 'Denmark'],
  [/\b(?:norway|oslo)\b/i, 'Norway'],
  [/\b(?:finland|helsinki|espoo)\b/i, 'Finland'],
  [/\b(?:belgium|brussels|antwerp|leuven)\b/i, 'Belgium'],
  [/\b(?:austria|vienna|wien)\b/i, 'Austria'],
  [/\b(?:poland|warsaw|krakow|wroclaw)\b/i, 'Poland'],
  [/\b(?:new zealand|auckland|wellington)\b/i, 'New Zealand'],
  [/\b(?:taiwan|taipei|hsinchu)\b/i, 'Taiwan'],
  [/\b(?:luxembourg)\b/i, 'Luxembourg'],
  [/\b(?:israel|tel aviv|herzliya)\b/i, 'Israel'],
];

const ISO2_TO_COUNTRY: Readonly<Record<string, string>> = {
  US: 'United States',
  GB: 'United Kingdom',
  UK: 'United Kingdom',
  DE: 'Germany',
  FR: 'France',
  CH: 'Switzerland',
  NL: 'Netherlands',
  SG: 'Singapore',
  JP: 'Japan',
  CA: 'Canada',
  AU: 'Australia',
  HK: 'Hong Kong',
  KR: 'South Korea',
  IE: 'Ireland',
  SE: 'Sweden',
  ES: 'Spain',
  IT: 'Italy',
  DK: 'Denmark',
  NO: 'Norway',
  FI: 'Finland',
  BE: 'Belgium',
  AT: 'Austria',
  PL: 'Poland',
  NZ: 'New Zealand',
  TW: 'Taiwan',
  LU: 'Luxembourg',
  IL: 'Israel',
};

const INDUSTRY_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:cybersecurity|endpoint security|cloud security|threat intelligence|zero[- ]trust|infosec)\b/i, 'Cybersecurity'],
  [/\b(?:semiconductor|microchip|silicon photonics|wafer|chipmaker|fpga|asic|integrated circuit)\b/i, 'Semiconductors'],
  [/\b(?:biotech|biotechnology|biopharma|pharmaceutical|therapeutics|clinical trial|life sciences|genomics|oncology)\b/i, 'Biotechnology & Pharma'],
  [/\b(?:medtech|medical device|diagnostics|digital health|healthcare technology|healthtech|hospital system|health plan)\b/i, 'Healthcare'],
  [/\b(?:fintech|payments? platform|neobank|digital banking|wealth management|investment bank|asset management|private equity|venture capital|hedge fund|capital markets|financial services|insurtech|insurance)\b/i, 'Financial Services'],
  [/\b(?:artificial intelligence|generative ai|machine learning platform|foundation model|autonomous driving|robotics|humanoid)\b/i, 'Artificial Intelligence & Robotics'],
  [/\b(?:aerospace|defense|defence|satellite|spacecraft|aviation|avionics)\b/i, 'Aerospace & Defense'],
  [/\b(?:automotive|electric vehicle|ev manufacturer|mobility platform|powertrain)\b/i, 'Automotive & Mobility'],
  [/\b(?:renewable energy|clean energy|solar|wind power|battery storage|energy transition|oil and gas|utilities|grid)\b/i, 'Energy & Sustainability'],
  [/\b(?:management consulting|strategy consulting|advisory firm|audit and assurance|professional services)\b/i, 'Consulting & Professional Services'],
  [/\b(?:law firm|legal services|attorneys|solicitors|barristers)\b/i, 'Legal Services'],
  [/\b(?:e-commerce|ecommerce|online marketplace|retailer|consumer goods|fmcg|apparel|fashion house|luxury brand)\b/i, 'Retail & Consumer'],
  [/\b(?:telecommunications|telecom|wireless network|5g network|broadband|fiber network)\b/i, 'Telecommunications'],
  [/\b(?:logistics|supply chain|freight|shipping|aviation cargo|maritime)\b/i, 'Logistics & Supply Chain'],
  [/\b(?:real estate|property management|commercial real estate|proptech|construction|civil engineering)\b/i, 'Real Estate & Construction'],
  [/\b(?:video game|gaming studio|interactive entertainment|streaming media|publishing|advertising agency|adtech)\b/i, 'Media & Gaming'],
  [/\b(?:saas|cloud infrastructure|enterprise software|developer tools|devops|data platform|analytics platform|software company)\b/i, 'Enterprise Software & Cloud'],
  [/\b(?:industrial automation|manufacturing|robotics manufacturing|chemicals|materials science|mining)\b/i, 'Industrial & Manufacturing'],
];

export function normalizeCountryLabel(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  if (upper.length === 2 && ISO2_TO_COUNTRY[upper]) return ISO2_TO_COUNTRY[upper];
  for (const [re, canonical] of HQ_COUNTRY_PATTERNS) {
    if (re.test(s)) return canonical;
  }
  return null;
}

export function extractCompanyMetaFromOfficialText(text: string | null | undefined): CompanyOfficialMeta {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 40) return {};
  const sample = clean.slice(0, 3500);
  const out: CompanyOfficialMeta = {};

  const hqMatch = sample.match(
    /(?:headquartered|based|head\s+office|founded\s+and\s+headquartered)\s+in\s+([A-Z][A-Za-zÀ-ÿ.'\-]+(?:,\s*[A-Za-zÀ-ÿ.'\- ]{2,30}){0,2})/,
  );
  if (hqMatch) {
    const country = normalizeCountryLabel(hqMatch[1]);
    if (country) out.hqCountry = country;
  }

  const empMatch = sample.match(
    /(?:over|more\s+than|nearly|approximately|about|with|employs?|team\s+of)\s+([0-9]{1,3}(?:,[0-9]{3})+|[1-9][0-9]{2,5})\+?\s+(?:employees|team\s+members|people|professionals|colleagues|staff|associates)\b/i,
  );
  if (empMatch) {
    const n = Number.parseInt(empMatch[1].replace(/,/g, ''), 10);
    if (Number.isFinite(n) && n >= 10 && n <= 2_500_000) {
      out.employees = n;
    }
  }

  const introWindow = sample.slice(0, 1600);
  for (const [re, industry] of INDUSTRY_RULES) {
    if (re.test(introWindow)) {
      out.industry = industry;
      break;
    }
  }

  return out;
}

export function extractCompanyMetaFromHtml(html: string | null | undefined, domain: string): CompanyOfficialMeta & { iconUrls: string[] } {
  const out: CompanyOfficialMeta & { iconUrls: string[] } = { iconUrls: [] };
  if (!html) return out;

  const toAbsolute = (href: string): string | null => {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('data:')) return null;
    try {
      return new URL(trimmed, `https://${domain}`).toString();
    } catch {
      return null;
    }
  };

  // Extract JSON-LD Organization / Corporation metadata
  const ldRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = ldRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim()) as unknown;
      const nodes: Array<Record<string, unknown>> = [];
      const collect = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) collect(item);
          return;
        }
        const rec = node as Record<string, unknown>;
        if (Array.isArray(rec['@graph'])) collect(rec['@graph']);
        const t = String(rec['@type'] || '');
        if (/Organization|Corporation|LocalBusiness/i.test(t)) nodes.push(rec);
      };
      collect(parsed);
      for (const org of nodes) {
        if (!out.description && typeof org.description === 'string' && org.description.trim().length >= 40) {
          out.description = org.description.trim().slice(0, 600);
        }
        if (!out.logoUrl) {
          const rawLogo = typeof org.logo === 'string'
            ? org.logo
            : (org.logo && typeof org.logo === 'object' ? String((org.logo as Record<string, unknown>).url || '') : '');
          const abs = toAbsolute(rawLogo);
          if (abs) out.logoUrl = abs;
        }
        if (!out.hqCountry && org.address && typeof org.address === 'object') {
          const addr = org.address as Record<string, unknown>;
          const countryRaw = typeof addr.addressCountry === 'string'
            ? addr.addressCountry
            : (addr.addressCountry && typeof addr.addressCountry === 'object'
              ? String((addr.addressCountry as Record<string, unknown>).name || '')
              : '');
          const norm = normalizeCountryLabel(countryRaw || String(addr.addressLocality || ''));
          if (norm) out.hqCountry = norm;
        }
        if (!out.employees && org.numberOfEmployees) {
          const rawEmp = typeof org.numberOfEmployees === 'number'
            ? org.numberOfEmployees
            : (typeof org.numberOfEmployees === 'object'
              ? Number((org.numberOfEmployees as Record<string, unknown>).value)
              : Number(org.numberOfEmployees));
          if (Number.isFinite(rawEmp) && rawEmp >= 10 && rawEmp <= 2_500_000) {
            out.employees = Math.round(rawEmp);
          }
        }
      }
    } catch {
      // Malformed JSON-LD block; ignore cleanly.
    }
  }

  // Extract official icon <link> candidates
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(html.slice(0, 40_000))) !== null) {
    const tag = m[0];
    if (!/\brel=["'][^"']*(?:apple-touch-icon|icon|shortcut\s+icon)[^"']*["']/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const abs = toAbsolute(hrefMatch[1]);
    if (abs && !out.iconUrls.includes(abs)) {
      out.iconUrls.push(abs);
    }
  }

  return out;
}

async function defaultFetchWebsiteHtml(domain: string): Promise<string | null> {
  try {
    const res = await fetch(`https://${domain}`, {
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('html')) return null;
    return (await res.text()).slice(0, 120_000);
  } catch {
    return null;
  }
}

async function defaultFetchWikidataMeta(
  qids: string[],
): Promise<Map<string, { p154Url?: string; employees?: number }>> {
  const out = new Map<string, { p154Url?: string; employees?: number }>();
  if (qids.length === 0) return out;
  for (let i = 0; i < qids.length; i += 45) {
    const slice = qids.slice(i, i + 45);
    try {
      const url = `${WIKIDATA_API}?action=wbgetentities&ids=${encodeURIComponent(slice.join('|'))}&props=claims&format=json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        entities?: Record<string, {
          claims?: {
            P154?: Array<{ mainsnak?: { datavalue?: { value?: string } } }>;
            P1128?: Array<{ mainsnak?: { datavalue?: { value?: { amount?: string } } } }>;
          };
        }>;
      };
      for (const [qid, entity] of Object.entries(data.entities ?? {})) {
        const rec: { p154Url?: string; employees?: number } = {};
        const p154 = entity.claims?.P154?.[0]?.mainsnak?.datavalue?.value;
        const logoUrl = toCommonsLogoUrl(p154);
        if (logoUrl) rec.p154Url = logoUrl;
        const empClaims = entity.claims?.P1128 ?? [];
        const lastEmp = empClaims[empClaims.length - 1]?.mainsnak?.datavalue?.value?.amount;
        if (lastEmp) {
          const n = Number.parseInt(lastEmp.replace(/[^0-9]/g, ''), 10);
          if (Number.isFinite(n) && n >= 10 && n <= 2_500_000) rec.employees = n;
        }
        if (rec.p154Url || rec.employees) out.set(qid, rec);
      }
    } catch {
      // Non-fatal network error; next weekly cycle retries cleanly.
    }
  }
  return out;
}

async function defaultPersistOwnLogo(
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
  const baseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const bucket = (process.env.SUPABASE_ASSETS_BUCKET || DEFAULT_ASSETS_BUCKET).trim();
  if (!storage || typeof storage.from !== 'function' || !baseUrl) return null;

  const seen = new Set<string>();
  for (const rawUrl of candidateUrls) {
    const candidateUrl = rawUrl.trim();
    if (!candidateUrl || seen.has(candidateUrl)) continue;
    seen.add(candidateUrl);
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

interface CompanyFullRow {
  id: number;
  name: string;
  domain: string | null;
  website: string | null;
  description: string | null;
  industry: string | null;
  hq_country: string | null;
  employees: number | null;
  listed_status: string | null;
  logo_status: string | null;
  logo_url: string | null;
  wikidata_qid: string | null;
  quality_tier: string | null;
  quality_score: number | null;
}

function hasOwnBucketLogo(logoUrl: string | null | undefined): boolean {
  const s = String(logoUrl || '');
  return s.includes('/storage/v1/object/public/') && (s.includes('/company-logos/') || s.includes('/logos/'));
}

export async function runWeeklyCompanySelfHeal(
  client: SupabaseClient,
  options: WeeklyCompanySelfHealOptions = {},
): Promise<WeeklyCompanySelfHealResult> {
  const startedMs = Date.now();
  const nowDate = options.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const apply = options.apply === true;
  const logoLimit = Math.max(1, Math.min(options.logoLimit ?? 120, 400));
  const profileLimit = Math.max(1, Math.min(options.profileLimit ?? 150, 400));
  const tierLimit = Math.max(1, Math.min(options.tierLimit ?? 500, 3000));
  const fetchWebsiteHtml = options.fetchWebsiteHtml ?? defaultFetchWebsiteHtml;
  const fetchWikidataMeta = options.fetchWikidataMeta ?? defaultFetchWikidataMeta;
  const persistLogo = options.persistLogo
    ?? ((company: { id: number; name: string }, urls: string[]) => defaultPersistOwnLogo(client, company, urls));
  const jobsTable = jobWriteTable();

  let companiesBootstrapped = 0;
  let jobsCompanyIdBound = 0;
  const boundCompanyIds = new Set<number>();
  let logoCandidates = 0;
  let logosHealed = 0;
  let profileCandidates = 0;
  let biosFilled = 0;
  let industriesFilled = 0;
  let hqCountriesFilled = 0;
  let employeesFilled = 0;
  let tiersSynced = 0;
  let errors = 0;

  // ---------------- Phase 1: Bind active jobs with company_id IS NULL ----------------
  const missingByCompany = new Map<string, number[]>();
  let nullCursor = 0;
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await client
      .from(jobsTable)
      .select('id,company')
      .eq('is_active', true)
      .is('company_id', null)
      .gt('id', nullCursor)
      .order('id', { ascending: true })
      .limit(1000);
    if (error) {
      errors += 1;
      break;
    }
    const rows = (data ?? []) as Array<{ id: number; company: string | null }>;
    if (rows.length === 0) break;
    nullCursor = rows[rows.length - 1].id;
    for (const row of rows) {
      const name = String(row.company || '').trim();
      if (!name || isKnownAggregatorOrSpamCompany(name)) continue;
      const list = missingByCompany.get(name) ?? [];
      list.push(row.id);
      missingByCompany.set(name, list);
    }
    if (rows.length < 1000) break;
  }

  for (const [companyName, jobIds] of missingByCompany.entries()) {
    const { data: existing } = await client
      .from('companies')
      .select('id,name')
      .ilike('name', companyName)
      .limit(1)
      .maybeSingle();

    let companyId: number | null = existing?.id ?? null;
    if (!companyId) {
      if (apply) {
        const { data: created, error: insErr } = await client
          .from('companies')
          .insert({
            name: companyName,
            logo_status: 'pending',
            profile_status: 'pending',
            quality_tier: isMarqueeSTierBrand(companyName) ? 'S' : 'C',
          })
          .select('id')
          .maybeSingle();
        if (!insErr && created?.id) {
          companyId = created.id;
          companiesBootstrapped += 1;
        } else {
          // Race fallback: re-read if unique constraint collided
          const { data: retryRow } = await client
            .from('companies')
            .select('id')
            .ilike('name', companyName)
            .limit(1)
            .maybeSingle();
          companyId = retryRow?.id ?? null;
          if (!companyId) errors += 1;
        }
      } else {
        companiesBootstrapped += 1;
        jobsCompanyIdBound += jobIds.length;
        continue;
      }
    }

    if (companyId) {
      boundCompanyIds.add(companyId);
      if (apply) {
        for (let i = 0; i < jobIds.length; i += 500) {
          const { error: updErr } = await client
            .from(jobsTable)
            .update({ company_id: companyId })
            .in('id', jobIds.slice(i, i + 500))
            .is('company_id', null);
          if (updErr) errors += 1;
          else jobsCompanyIdBound += Math.min(500, jobIds.length - i);
        }
      } else {
        jobsCompanyIdBound += jobIds.length;
      }
    }
  }

  // ---------------- Load active company volumes (from company_job_volume) ----------------
  const activeCountByName = new Map<string, number>();
  const activeNamesOrdered: string[] = [];
  for (let from = 0; from < 12_000; from += 1000) {
    const { data, error } = await client
      .from('company_job_volume')
      .select('name,active_jobs')
      .gte('active_jobs', 1)
      .order('active_jobs', { ascending: false })
      .range(from, from + 999);
    if (error || !data || data.length === 0) break;
    for (const row of data as Array<{ name: string; active_jobs: number }>) {
      if (!row.name || isKnownAggregatorOrSpamCompany(row.name)) continue;
      activeCountByName.set(row.name.trim().toLowerCase(), Number(row.active_jobs) || 0);
      activeNamesOrdered.push(row.name);
    }
    if (data.length < 1000) break;
  }

  // Load company rows in chunks
  const allActiveCompanies: CompanyFullRow[] = [];
  const seenCompanyIds = new Set<number>();
  for (let i = 0; i < activeNamesOrdered.length; i += 200) {
    const { data, error } = await client
      .from('companies')
      .select('id,name,domain,website,description,industry,hq_country,employees,listed_status,logo_status,logo_url,wikidata_qid,quality_tier,quality_score')
      .in('name', activeNamesOrdered.slice(i, i + 200));
    if (error || !data) continue;
    for (const row of data as CompanyFullRow[]) {
      if (seenCompanyIds.has(row.id)) continue;
      seenCompanyIds.add(row.id);
      allActiveCompanies.push(row);
    }
  }

  if (boundCompanyIds.size > 0) {
    const missingIds = [...boundCompanyIds].filter((id) => !seenCompanyIds.has(id));
    if (missingIds.length > 0) {
      const { data: boundRows } = await client
        .from('companies')
        .select('id,name,domain,website,description,industry,hq_country,employees,listed_status,logo_status,logo_url,wikidata_qid,quality_tier,quality_score')
        .in('id', missingIds);
      for (const row of (boundRows ?? []) as CompanyFullRow[]) {
        if (seenCompanyIds.has(row.id)) continue;
        seenCompanyIds.add(row.id);
        allActiveCompanies.push(row);
      }
    }
  }

  // Sort priority: S -> A -> B -> C -> un-tiered, then active_jobs DESC
  const tierRank = (t: string | null) => ({ S: 0, A: 1, B: 2, C: 3 }[(t || '').toUpperCase()] ?? 4);
  allActiveCompanies.sort((a, b) => {
    const tr = tierRank(a.quality_tier) - tierRank(b.quality_tier);
    if (tr !== 0) return tr;
    const aj = activeCountByName.get(a.name.trim().toLowerCase()) ?? 0;
    const bj = activeCountByName.get(b.name.trim().toLowerCase()) ?? 0;
    return bj - aj;
  });

  // ---------------- Phase 2: Own-bucket HD Logo Self-Heal ----------------
  const logoQueue = allActiveCompanies
    .filter((c) => !hasOwnBucketLogo(c.logo_url) || c.logo_status !== 'ok')
    .slice(0, logoLimit);
  logoCandidates = logoQueue.length;

  // ---------------- Phase 3: Zero-AI Official Profile Enrichment ----------------
  const profileQueue = allActiveCompanies
    .filter((c) => !c.description?.trim() || !c.industry?.trim() || !c.hq_country?.trim() || !c.employees)
    .slice(0, profileLimit);
  profileCandidates = profileQueue.length;

  const combinedWorkMap = new Map<number, CompanyFullRow>();
  for (const c of [...logoQueue, ...profileQueue]) {
    combinedWorkMap.set(c.id, c);
  }
  const combinedWork = [...combinedWorkMap.values()];

  const qids = [...new Set(
    combinedWork
      .map((c) => c.wikidata_qid?.trim().toUpperCase())
      .filter((q): q is string => Boolean(q && /^Q\d+$/.test(q))),
  )];
  const wdMeta = qids.length > 0 ? await fetchWikidataMeta(qids) : new Map();

  for (const company of combinedWork) {
    const needLogo = !hasOwnBucketLogo(company.logo_url) || company.logo_status !== 'ok';
    const needDesc = !company.description?.trim();
    const needInd = !company.industry?.trim();
    const needHq = !company.hq_country?.trim();
    const needEmp = !company.employees || company.employees <= 0;
    if (!needLogo && !needDesc && !needInd && !needHq && !needEmp) continue;

    const patch: Record<string, unknown> = {};
    let domain = company.domain?.trim() || extractRegistrableWebsiteHost(company.website);

    // Fetch up to 6 active JDs for this company
    const { data: jobSamples } = await client
      .from(jobsTable)
      .select('description,job_url')
      .eq('company_id', company.id)
      .eq('is_active', true)
      .order('id', { ascending: false })
      .limit(6);
    const samples = (jobSamples ?? []) as Array<{ description: string | null; job_url: string | null }>;

    if (!domain) {
      for (const s of samples) {
        const host = extractRegistrableWebsiteHost(s.job_url);
        if (host) {
          domain = host;
          patch.domain = host;
          patch.domain_source = 'apply_url';
          break;
        }
      }
    }

    // Website HTML JSON-LD + official icon discovery (only when we need logo or profile)
    let htmlMeta: (CompanyOfficialMeta & { iconUrls: string[] }) | null = null;
    if (domain && (needLogo || needDesc || needHq || needEmp)) {
      const html = await fetchWebsiteHtml(domain);
      if (html) {
        htmlMeta = extractCompanyMetaFromHtml(html, domain);
      }
    }

    const qid = company.wikidata_qid?.trim().toUpperCase() || '';
    const wd = qid ? wdMeta.get(qid) : undefined;

    if (needLogo && apply) {
      const logoUrls: string[] = [];
      if (wd?.p154Url) logoUrls.push(wd.p154Url);
      if (htmlMeta?.logoUrl) logoUrls.push(htmlMeta.logoUrl);
      if (htmlMeta?.iconUrls.length) logoUrls.push(...htmlMeta.iconUrls.slice(0, 3));
      if (domain) {
        logoUrls.push(
          `https://${domain}/apple-touch-icon.png`,
          `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
          `https://favicon.im/${encodeURIComponent(domain)}?larger=true`,
        );
      }
      if (logoUrls.length > 0) {
        const persisted = await persistLogo({ id: company.id, name: company.name }, logoUrls);
        if (persisted) {
          patch.logo_url = persisted.logoUrl;
          patch.logo_source_url = persisted.sourceUrl;
          patch.logo_status = 'ok';
          company.logo_url = persisted.logoUrl;
          company.logo_status = 'ok';
          logosHealed += 1;
        }
      }
    }

    if (needDesc) {
      let bio: string | null = null;
      for (const s of samples) {
        const candidate = extractCompanyBioFromJd(s.description, company.name);
        if (candidate) {
          bio = candidate;
          if (s.job_url) patch.profile_source_url = s.job_url;
          break;
        }
      }
      if (!bio && htmlMeta?.description) {
        bio = htmlMeta.description;
      }
      if (bio) {
        patch.description = bio;
        patch.profile_status = 'ok';
        company.description = bio;
        biosFilled += 1;
      }
    }

    const combinedJdText = samples
      .map((s) => (s.description || '').slice(0, 1500))
      .filter(Boolean)
      .join('\n');
    const textMeta = extractCompanyMetaFromOfficialText(
      [company.description || '', htmlMeta?.description || '', combinedJdText].join('\n'),
    );

    if (needInd && textMeta.industry) {
      patch.industry = textMeta.industry;
      company.industry = textMeta.industry;
      industriesFilled += 1;
    }
    if (needHq) {
      const hq = htmlMeta?.hqCountry || textMeta.hqCountry;
      if (hq) {
        patch.hq_country = hq;
        company.hq_country = hq;
        hqCountriesFilled += 1;
      }
    }
    if (needEmp) {
      const emp = wd?.employees || htmlMeta?.employees || textMeta.employees;
      if (emp) {
        patch.employees = emp;
        company.employees = emp;
        employeesFilled += 1;
      }
    }

    if (apply && Object.keys(patch).length > 0) {
      patch.updated_at = nowIso;
      const { error: updErr } = await client.from('companies').update(patch).eq('id', company.id);
      if (updErr) errors += 1;
    }
  }

  // ---------------- Phase 4: Deterministic S/A/B/C Quality Tier Calibration ----------------
  let tierUpdatesDone = 0;
  for (const company of allActiveCompanies) {
    if (tierUpdatesDone >= tierLimit) break;
    const computed = classifyCompanyQualityTier({
      name: company.name,
      listedStatus: company.listed_status,
      employees: company.employees ?? 0,
      activeJobs: activeCountByName.get(company.name.trim().toLowerCase()) ?? 0,
      hasOwnLogo: hasOwnBucketLogo(company.logo_url) && company.logo_status === 'ok',
      hasDescription: Boolean(company.description?.trim()),
    });
    const needsSync = !company.quality_tier
      || (computed.tier === 'S' && company.quality_tier !== 'S')
      || (computed.tier === 'A' && (company.quality_tier === 'B' || company.quality_tier === 'C'))
      || (computed.tier === 'B' && company.quality_tier === 'C');
    if (!needsSync) continue;

    if (apply) {
      const { error: tierErr } = await client
        .from('companies')
        .update({
          quality_tier: computed.tier,
          quality_score: computed.score,
          quality_signals: computed.signals,
          quality_updated_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', company.id);
      if (tierErr) {
        errors += 1;
        continue;
      }
    }
    tierUpdatesDone += 1;
    tiersSynced += 1;
  }

  // ---------------- Phase 5: Facet Refresh & Durable Telemetry ----------------
  const totalChanges = companiesBootstrapped + jobsCompanyIdBound + logosHealed
    + biosFilled + industriesFilled + hqCountriesFilled + employeesFilled + tiersSynced;
  let facetsRefreshed = false;

  if (apply) {
    if (totalChanges > 0) {
      const { error: facetErr } = await client.rpc('refresh_job_facets');
      facetsRefreshed = !facetErr;
      if (facetErr) {
        console.warn('[Weekly Self-Heal] refresh_job_facets warning:', facetErr.message);
      }
    }

    const finishedNow = new Date().toISOString();
    await client
      .from('job_sync_state')
      .upsert(
        {
          source_system: WEEKLY_SELF_HEAL_SOURCE_SYSTEM,
          last_attempted_at: nowIso,
          last_success_at: finishedNow,
          consecutive_failures: errors > 20 ? 1 : 0,
          last_error: errors > 0 ? `${errors} 个子操作出现轻微异常` : null,
          updated_at: finishedNow,
        },
        { onConflict: 'source_system' },
      );

    await client.from('job_sync_runs').insert({
      source_system: WEEKLY_SELF_HEAL_SOURCE_SYSTEM,
      mode: 'reconcile',
      status: errors > 20 ? 'failed' : 'success',
      received: logoCandidates + profileCandidates + missingByCompany.size,
      upserted: totalChanges,
      closed: 0,
      skipped: 0,
      row_failures: errors,
      fatal_failures: 0,
      started_at: nowIso,
      completed_at: finishedNow,
      last_heartbeat_at: finishedNow,
      stop_reason: 'completed',
    });
  }

  const finishedAt = new Date().toISOString();
  const ok = errors <= 20;
  const result: WeeklyCompanySelfHealResult = {
    ok,
    dryRun: !apply,
    startedAt: nowIso,
    finishedAt,
    durationMs: Date.now() - startedMs,
    companiesBootstrapped,
    jobsCompanyIdBound,
    logoCandidates,
    logosHealed,
    profileCandidates,
    biosFilled,
    industriesFilled,
    hqCountriesFilled,
    employeesFilled,
    tiersSynced,
    facetsRefreshed,
    errors,
    message: apply
      ? `新企自愈完成：新建档 ${companiesBootstrapped} 家 / 绑定 ${jobsCompanyIdBound} 岗 company_id / 补齐自有高清 Logo ${logosHealed} 家 / 补厚档案（简介 ${biosFilled}、行业 ${industriesFilled}、总部 ${hqCountriesFilled}、规模 ${employeesFilled}）/ 校准分级 ${tiersSynced} 家`
      : `Dry-run 完成：待新建档 ${companiesBootstrapped} 家 / 待绑 ${jobsCompanyIdBound} 岗 / 待补 Logo ${logoCandidates} 家 / 待补档案 ${profileCandidates} 家 / 待升分级 ${tiersSynced} 家`,
  };

  if (apply) {
    const statusFile = options.statusFilePath === undefined ? DEFAULT_SELF_HEAL_STATUS_FILE : options.statusFilePath;
    writeOpsStatusFile(statusFile, {
      ok: result.ok,
      checked_at: result.finishedAt,
      message: result.message,
      ...result,
    });
  }

  return result;
}
