/**
 * Fast, 100% official-source, zero-LLM company enrichment pipeline.
 *
 * Designed to run directly on the production overseas host (`43.172.117.125`)
 * against `public.companies` + `public.jobs_v3` + Supabase Storage (`risingpath-assets`):
 *
 *   Stage 1: Curated domain map + non-ATS `job_url` official domain extraction (0 network)
 *   Stage 2: Bulk Wikidata SPARQL (`80` names/query) + Wikipedia REST summaries
 *            -> fills `website`, `domain`, `wikidata_qid`, `description`, `industry`,
 *               `employees`, `size_band`, `hq_country`, and collects P154 Commons logos
 *   Stage 3: Official ATS board metadata + official website meta/JSON-LD extraction
 *            (SmartRecruiters API, Teamtailor JSON Feed & page, Recruitee, Breezy,
 *             Greenhouse, Ashby, Lever, Eightfold, plus verified official websites &
 *             strict title-verified Clearbit/slug domain discovery)
 *   Stage 4: Employer JD-based bio extraction (`extractCompanyBioFromJd` across up to 10
 *            active JDs per company — zero external crawling, employer's own words)
 *   Stage 5: Self-hosted logo download & upload into `risingpath-assets` bucket
 *            (ATS official logo -> Wikidata P154 -> website favicon/icon/og:image ->
 *             placeholder-guarded high-res domain icon), updating `companies.logo_url`
 *            and `logo_status = 'ok'`.
 *
 * Usage:
 *   UPSTREAM_SUPABASE_URL=https://supabase.liorvix.com \
 *     ./node_modules/.bin/tsx scripts/enrich-all-companies-fast.ts --apply [--stages=1,2,3,4,5] [--concurrency=24]
 */
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { config as loadDotenv } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { COMPANY_DOMAINS, extractDomainFromWebsiteUrl, extractParentCompanyName } from '@/lib/company-logo';
import {
  atsSlug,
  companyNameVariants,
  hostOf,
  isAtsHost,
  isParkedTitle,
  looksLikeCompany,
  normalizeCompanyName as normalizeDomainCompanyName,
  registrableDomain,
  titleOf,
} from '@/lib/company-domain';
import { extractCompanyProfile } from '@/lib/company-profile';
import { extractCompanyBioFromJd } from '@/lib/company-enrichment/jd-bio';
import { deriveSizeBand, isUsableCompanyDescription } from '@/lib/company-enrichment/normalize';
import { isUsableSiteDescription } from '@/lib/company-enrichment/site';
import { extractLogoCandidates, inspectImage, isUsableLogo, safeSlug } from '@/lib/logo-candidates';
import { jobHtmlToPlainText } from '@/lib/job-content';

loadDotenv({ path: '.env.local', quiet: true });

const APPLY = process.argv.includes('--apply');
const CONCURRENCY = Math.max(4, Math.min(32, Number(argVal('--concurrency=') ?? 24)));
const STAGES = new Set(
  (argVal('--stages=') ?? '1,2,3,4,5').split(',').map((s) => s.trim()).filter(Boolean),
);
const LIMIT = Number(argVal('--limit=') ?? 10000);
const UA = 'LiorvixBot/1.0 (+https://liorvix.com; company enrichment)';
const WIKIDATA_ENDPOINT = 'https://query.wikidata.org/sparql';

function argVal(prefix: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

interface CompanyRow {
  id: number;
  name: string;
  domain: string | null;
  domain_source: string | null;
  website: string | null;
  logo_url: string | null;
  logo_status: string | null;
  description: string | null;
  industry: string | null;
  employees: number | null;
  size_band: string | null;
  hq_country: string | null;
  wikidata_qid: string | null;
  profile_status: string | null;
  profile_source_url: string | null;
  enrichment_source: string | null;
}

interface EnrichContext {
  company: CompanyRow;
  activeJobs: number;
  sampleUrls: string[];
  atsLogoCandidate?: string | null;
  wikidataLogoCandidate?: string | null;
  wikiTitle?: string | null;
}

const COMPANY_DOMAINS_LOWER = new Map<string, string>(
  Object.entries(COMPANY_DOMAINS).map(([k, v]) => [k.trim().toLowerCase(), v]),
);

function curatedDomainOf(name: string): string | null {
  const direct = COMPANY_DOMAINS_LOWER.get(name.trim().toLowerCase());
  if (direct) return direct;
  const parent = extractParentCompanyName(name);
  if (parent) return COMPANY_DOMAINS_LOWER.get(parent.trim().toLowerCase()) ?? null;
  return null;
}

async function fetchBuf(
  url: string,
  timeoutMs = 7000,
  accept = '*/*',
  maxBytes = 1_500_000,
): Promise<{ status: number; finalUrl: string; contentType: string; buf: Buffer } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': UA, accept },
    });
    if (!res.ok) return { status: res.status, finalUrl: res.url || url, contentType: '', buf: Buffer.alloc(0) };
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) return { status: 413, finalUrl: res.url || url, contentType: '', buf: Buffer.alloc(0) };
    return {
      status: res.status,
      finalUrl: res.url || url,
      contentType: res.headers.get('content-type') ?? '',
      buf: Buffer.from(ab),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T>(items: T[], concurrency: number, fn: (item: T, idx: number) => Promise<void>): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function selectAll<T>(sb: SupabaseClient, table: string, cols: string, orderCol: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(cols).order(orderCol, { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`selectAll(${table}) failed: ${error.message}`);
    const page = (data ?? []) as T[];
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

async function updateCompany(sb: SupabaseClient, id: number, patch: Record<string, unknown>): Promise<boolean> {
  if (!APPLY || Object.keys(patch).length === 0) return true;
  const { error } = await sb
    .from('companies')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id);
  return !error;
}

function isGoodBio(text: string | null | undefined, companyName: string): string | null {
  if (!text) return null;
  const clean = jobHtmlToPlainText(text).replace(/\s+/g, ' ').trim();
  if (clean.length < 30) return null;
  if (!isUsableCompanyDescription(clean, 30)) return null;
  if (!isUsableSiteDescription(clean, companyName)) return null;
  if (clean.length <= 420) return clean;
  const cut = clean.slice(0, 420);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return stop >= 100 ? cut.slice(0, stop + 1).trim() : `${cut.trimEnd()}…`;
}

// ------------------------------------------------------------ Stage 2: Wikidata + Wikipedia

const ORG_TYPES = [
  'Q4830453', 'Q43229', 'Q783794', 'Q6881511', 'Q891723', 'Q210167',
  'Q163740', 'Q1364904', 'Q1201876', 'Q22687', 'Q3918', 'Q16917',
].map((id) => `wd:${id}`).join(' ');

interface WikidataHit {
  name: string;
  qid: string;
  desc: string;
  website: string;
  logoFile: string;
  industry: string;
  employees: number | null;
  hq: string;
  wikiTitle: string;
}

async function queryWikidataBatch(names: string[]): Promise<Map<string, WikidataHit>> {
  const escapeLit = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
  const values = names.map((n) => `"${escapeLit(n)}"@en`).join(' ');
  const sparql = `SELECT ?name ?item ?desc ?website ?logo ?industryLabel ?employees ?hqLabel ?article WHERE {
    VALUES ?name { ${values} }
    { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name }
    ?item wdt:P31 ?type .
    VALUES ?type { ${ORG_TYPES} }
    OPTIONAL { ?item schema:description ?desc . FILTER(LANG(?desc) = "en") }
    OPTIONAL { ?item wdt:P856 ?website }
    OPTIONAL { ?item wdt:P154 ?logo }
    OPTIONAL { ?item wdt:P452 ?industry . ?industry rdfs:label ?industryLabel . FILTER(LANG(?industryLabel) = "en") }
    OPTIONAL { ?item wdt:P1128 ?employees }
    OPTIONAL { ?item wdt:P159 ?hq . ?hq rdfs:label ?hqLabel . FILTER(LANG(?hqLabel) = "en") }
    OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  } LIMIT 3000`;

  const out = new Map<string, WikidataHit>();
  const body = new URLSearchParams({ query: sparql, format: 'json' });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const res = await fetch(WIKIDATA_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'user-agent': UA,
          accept: 'application/sparql-results+json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 2500 * attempt));
        continue;
      }
      if (!res.ok) return out;
      const json = (await res.json()) as { results?: { bindings?: Array<Record<string, { value: string }>> } };
      for (const b of json.results?.bindings ?? []) {
        const key = (b.name?.value ?? '').trim().toLowerCase();
        if (!key) continue;
        const qid = (b.item?.value ?? '').split('/').pop() ?? '';
        const articleUrl = b.article?.value ?? '';
        const wikiTitle = articleUrl.includes('/wiki/') ? decodeURIComponent(articleUrl.split('/wiki/').pop() ?? '') : '';
        const empRaw = Number(b.employees?.value ?? '');
        const hit: WikidataHit = {
          name: b.name?.value ?? '',
          qid,
          desc: b.desc?.value ?? '',
          website: b.website?.value ?? '',
          logoFile: b.logo?.value ?? '',
          industry: b.industryLabel?.value ?? '',
          employees: Number.isFinite(empRaw) && empRaw > 0 ? Math.round(empRaw) : null,
          hq: b.hqLabel?.value ?? '',
          wikiTitle,
        };
        const prev = out.get(key);
        const score = (h: WikidataHit) =>
          (h.website ? 3 : 0) + (h.logoFile ? 2 : 0) + (h.wikiTitle ? 2 : 0) + (h.desc ? 1 : 0) + (h.employees ? 1 : 0);
        if (!prev || score(hit) > score(prev)) out.set(key, hit);
      }
      return out;
    } catch {
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}

function commonsUrlFromWikidata(raw: string): string | null {
  if (!raw) return null;
  if (/^https?:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\//i.test(raw)) {
    return `${raw}${raw.includes('?') ? '&' : '?'}width=256`;
  }
  const file = raw.replace(/^File:/i, '').split('/').pop()?.trim();
  if (!file) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(decodeURIComponent(file))}?width=256`;
}

const WIKI_COMPANY_SIGNAL_RE = /\b(?:company|corporation|multinational|enterprise|firm|conglomerate|manufacturer|provider|bank|financial services|pharmaceutical|biotech|software|technology|consulting|retailer|hospital|health(?:care)? system|airline|hotel|hospitality|engineering|construction|energy|telecom|insurer|insurance|investment|holdings|subsidiary|startup|founded in \d{4}|headquartered in)\b/i;

async function fetchWikipediaSummary(title: string, requireCompanySignal = false): Promise<{ extract: string; pageUrl: string } | null> {
  if (!title) return null;
  const r = await fetchBuf(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`, 6000, 'application/json', 200_000);
  if (!r || r.status !== 200 || r.buf.length === 0) return null;
  try {
    const json = JSON.parse(r.buf.toString('utf8')) as {
      type?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    };
    if (json.type === 'disambiguation') return null;
    const extract = json.extract?.trim() || '';
    if (!extract || extract.length < 40) return null;
    if (requireCompanySignal && !WIKI_COMPANY_SIGNAL_RE.test(extract)) return null;
    return {
      extract,
      pageUrl: json.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    };
  } catch {
    return null;
  }
}

async function searchWikipediaFallback(companyName: string): Promise<{ extract: string; pageUrl: string } | null> {
  // 1. Direct exact title summary
  const direct = await fetchWikipediaSummary(companyName, true);
  if (direct) return direct;
  // 2. Wikipedia search API for close title match (e.g. "Takeda Pharmaceutical" -> "Takeda Pharmaceutical Company", "Hilton" -> "Hilton Worldwide")
  const r = await fetchBuf(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${companyName} company`)}&srlimit=3&format=json`,
    6000,
    'application/json',
    100_000,
  );
  if (!r || r.status !== 200 || r.buf.length === 0) return null;
  try {
    const json = JSON.parse(r.buf.toString('utf8')) as { query?: { search?: Array<{ title?: string }> } };
    const normTarget = normalizeDomainCompanyName(companyName);
    for (const hit of json.query?.search ?? []) {
      const title = hit.title?.trim() ?? '';
      if (!title) continue;
      const normTitle = normalizeDomainCompanyName(title);
      if (normTitle === normTarget || normTitle.startsWith(`${normTarget} `) || normTarget.startsWith(`${normTitle} `)) {
        const sum = await fetchWikipediaSummary(title, true);
        if (sum) return sum;
      }
    }
  } catch { /* ignore */ }
  return null;
}

async function searchWikidataFallback(companyName: string): Promise<string | null> {
  const r = await fetchBuf(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(companyName)}&language=en&format=json&limit=4`,
    6000,
    'application/json',
    120_000,
  );
  if (!r || r.status !== 200 || r.buf.length === 0) return null;
  try {
    const json = JSON.parse(r.buf.toString('utf8')) as {
      search?: Array<{ id?: string; label?: string; description?: string }>;
    };
    const normTarget = normalizeDomainCompanyName(companyName);
    for (const item of json.search ?? []) {
      const desc = item.description ?? '';
      if (!WIKI_COMPANY_SIGNAL_RE.test(desc)) continue;
      const normLabel = normalizeDomainCompanyName(item.label ?? '');
      if (normLabel === normTarget || normLabel.startsWith(`${normTarget} `) || normTarget.startsWith(`${normLabel} `)) {
        return item.id ?? null;
      }
    }
  } catch { /* ignore */ }
  return null;
}

async function fetchWikidataEntitiesByQid(qids: string[]): Promise<Map<string, WikidataHit>> {
  const out = new Map<string, WikidataHit>();
  for (let i = 0; i < qids.length; i += 50) {
    const chunk = qids.slice(i, i + 50);
    const r = await fetchBuf(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(chunk.join('|'))}&props=labels|descriptions|claims|sitelinks&languages=en&format=json`,
      10_000,
      'application/json',
      1_500_000,
    );
    if (!r || r.status !== 200 || r.buf.length === 0) continue;
    try {
      const json = JSON.parse(r.buf.toString('utf8')) as {
        entities?: Record<string, {
          labels?: { en?: { value?: string } };
          descriptions?: { en?: { value?: string } };
          claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;
          sitelinks?: { enwiki?: { title?: string } };
        }>;
      };
      for (const [qid, ent] of Object.entries(json.entities ?? {})) {
        const website = String(ent.claims?.P856?.[0]?.mainsnak?.datavalue?.value ?? '');
        const logoFile = String(ent.claims?.P154?.[0]?.mainsnak?.datavalue?.value ?? '');
        const empObj = ent.claims?.P1128?.[0]?.mainsnak?.datavalue?.value as { amount?: string } | undefined;
        const empNum = empObj?.amount ? Number(String(empObj.amount).replace(/^\+/, '')) : NaN;
        out.set(qid, {
          name: ent.labels?.en?.value ?? '',
          qid,
          desc: ent.descriptions?.en?.value ?? '',
          website,
          logoFile,
          industry: '',
          employees: Number.isFinite(empNum) && empNum > 0 ? Math.round(empNum) : null,
          hq: '',
          wikiTitle: ent.sitelinks?.enwiki?.title ?? '',
        });
      }
    } catch { /* ignore */ }
  }
  return out;
}

// ------------------------------------------------------------ Stage 3: Official ATS + Website

const SOCIAL_HOSTS = /(^|\.)(linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|tiktok\.com|github\.com|glassdoor\.com|indeed\.com|apple\.com|google\.com|play\.google\.com|vimeo\.com|medium\.com|cookiebot\.com|onetrust\.com|trustarc\.com|privacy-center\.org|w3\.org|schema\.org)$/i;

function extractOfficialWebsiteFromHtml(html: string, companyName: string): string | null {
  const normTokens = normalizeDomainCompanyName(companyName).split(' ').filter((t) => t.length >= 3);
  const candidates: Array<{ domain: string; score: number }> = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/href=["'](https?:\/\/[^"'#\s]{6,200})["']/gi)) {
    const domain = extractDomainFromWebsiteUrl(m[1]);
    if (!domain || seen.has(domain) || isAtsHost(domain) || SOCIAL_HOSTS.test(domain)) continue;
    seen.add(domain);
    const label = domain.split('.')[0];
    let score = 0;
    for (const tok of normTokens) {
      if (label.includes(tok) || tok.includes(label)) score += 3;
    }
    if (/visit\s+(?:our\s+)?(?:website|site|homepage)|company\s+website|go\s+to\s+website/i.test(html.slice(Math.max(0, (m.index ?? 0) - 80), (m.index ?? 0) + 180))) {
      score += 4;
    }
    if (score >= 3) candidates.push({ domain, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.domain ?? null;
}

interface AtsExtractResult {
  logoUrl?: string | null;
  domain?: string | null;
  website?: string | null;
  description?: string | null;
  sourceUrl?: string | null;
}

async function extractFromAtsUrl(sampleUrl: string, companyName: string): Promise<AtsExtractResult> {
  const host = hostOf(sampleUrl);
  if (!host) return {};

  // SmartRecruiters careers portal HTML (gives official logo, website, description)
  if (host.endsWith('smartrecruiters.com')) {
    const slug = atsSlug(sampleUrl);
    if (!slug) return {};
    const portalUrl = `https://jobs.smartrecruiters.com/${slug}`;
    const page = await fetchBuf(portalUrl, 7000, 'text/html', 400_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const cands = extractLogoCandidates(html, `${portalUrl}/`);
      const nonVendor = cands.find((c) => !/smartrecruiters\.com\/.*(?:favicon|sr-logo|default)/i.test(c.url));
      const dom = extractOfficialWebsiteFromHtml(html, companyName);
      const prof = extractCompanyProfile(html, portalUrl, companyName);
      return {
        logoUrl: nonVendor?.url ?? null,
        domain: dom,
        website: dom ? `https://${dom}` : null,
        description: isGoodBio(prof.description, companyName),
        sourceUrl: portalUrl,
      };
    }
    return {};
  }

  // Teamtailor JSON Feed 1.1 + careers page
  if (host.endsWith('.teamtailor.com')) {
    const origin = `https://${host}`;
    let logoUrl: string | null = null;
    let domain: string | null = null;
    let description: string | null = null;

    const feed = await fetchBuf(`${origin}/jobs.json`, 7000, 'application/json', 600_000);
    if (feed && feed.status === 200 && feed.buf.length > 0) {
      try {
        const json = JSON.parse(feed.buf.toString('utf8')) as {
          icon?: string;
          favicon?: string;
          home_page_url?: string;
          description?: string;
        };
        const candLogo = (json.icon || json.favicon || '').trim();
        if (candLogo && /^https?:\/\//i.test(candLogo)) logoUrl = candLogo;
        domain = extractDomainFromWebsiteUrl(json.home_page_url);
        description = isGoodBio(json.description, companyName);
      } catch { /* ignore */ }
    }
    if (!logoUrl || !domain || !description) {
      const page = await fetchBuf(origin, 7000, 'text/html', 400_000);
      if (page && page.status === 200 && page.buf.length > 0) {
        const html = page.buf.toString('utf8');
        if (!logoUrl) {
          const cands = extractLogoCandidates(html, `${origin}/`);
          const good = cands.find((c) => !/teamtailor\.com\/assets\/favicon/i.test(c.url));
          if (good) logoUrl = good.url;
        }
        if (!domain) domain = extractOfficialWebsiteFromHtml(html, companyName);
        if (!description) {
          const prof = extractCompanyProfile(html, origin, companyName);
          description = isGoodBio(prof.description, companyName);
        }
      }
    }
    return {
      logoUrl,
      domain,
      website: domain ? `https://${domain}` : null,
      description,
      sourceUrl: origin,
    };
  }

  // Recruitee & Breezy
  if (host.endsWith('.recruitee.com') || host.endsWith('.breezy.hr')) {
    const origin = `https://${host}`;
    const page = await fetchBuf(origin, 7000, 'text/html', 400_000);
    if (!page || page.status !== 200 || page.buf.length === 0) return {};
    const html = page.buf.toString('utf8');
    let logoUrl: string | null = null;
    const imgMatch = html.match(/<img[^>]+class=["'][^"']*logo[^"']*["'][^>]+src=["'](https?:\/\/[^"']+)["']/i)?.[1]
      || html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["'][^>]+class=["'][^"']*logo[^"']*["']/i)?.[1];
    if (imgMatch && !/breezy\.hr\/images\/logo|recruitee-logo/i.test(imgMatch)) logoUrl = imgMatch;
    if (!logoUrl) {
      const cands = extractLogoCandidates(html, `${origin}/`);
      const nonVendor = cands.find((c) => !/breezy\.hr\/images\/|recruitee\.com\/assets\/favicon/i.test(c.url));
      if (nonVendor) logoUrl = nonVendor.url;
    }
    const domain = extractOfficialWebsiteFromHtml(html, companyName);
    const prof = extractCompanyProfile(html, origin, companyName);
    const description = isGoodBio(prof.description, companyName);
    return { logoUrl, domain, website: domain ? `https://${domain}` : null, description, sourceUrl: origin };
  }

  // Greenhouse / Ashby / Lever / Eightfold
  const slug = atsSlug(sampleUrl);
  if (host.endsWith('greenhouse.io') && slug) {
    const page = await fetchBuf(`https://boards.greenhouse.io/embed/job_board?for=${slug}`, 8000, 'text/html', 400_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const logoUrl = html.match(/"logo"\s*:\s*\{[^}]*?"url"\s*:\s*"([^"]{8,400})"/)?.[1]?.replace(/\\\//g, '/') ?? null;
      const domain = extractOfficialWebsiteFromHtml(html, companyName);
      return { logoUrl, domain, website: domain ? `https://${domain}` : null, sourceUrl: `https://boards.greenhouse.io/${slug}` };
    }
    return {};
  }
  if (host.includes('ashbyhq.com') && slug) {
    const page = await fetchBuf(`https://jobs.ashbyhq.com/${slug}`, 8000, 'text/html', 400_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const square = html.match(/"logoSquareImageUrl"\s*:\s*"([^"]{8,400})"/)?.[1]?.replace(/\\\//g, '/');
      const wordmark = html.match(/"logoWordmarkImageUrl"\s*:\s*"([^"]{8,400})"/)?.[1]?.replace(/\\\//g, '/');
      const domain = extractOfficialWebsiteFromHtml(html, companyName);
      return { logoUrl: square || wordmark || null, domain, website: domain ? `https://${domain}` : null, sourceUrl: `https://jobs.ashbyhq.com/${slug}` };
    }
    return {};
  }
  if (host.includes('lever.co') && slug) {
    const page = await fetchBuf(`https://jobs.lever.co/${slug}`, 8000, 'text/html', 400_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const logoUrl = html.match(/(https:\/\/[^"'\s]*lever[^"'\s]*logo[^"'\s]*\.(?:png|jpe?g|svg|webp))/i)?.[1]
        ?? html.match(/"(?:logo|logoUrl)"\s*:\s*"(https:[^"]{8,300})"/)?.[1]?.replace(/\\\//g, '/')
        ?? null;
      const domain = extractOfficialWebsiteFromHtml(html, companyName);
      return { logoUrl, domain, website: domain ? `https://${domain}` : null, sourceUrl: `https://jobs.lever.co/${slug}` };
    }
    return {};
  }
  if (host.endsWith('.eightfold.ai')) {
    const origin = `https://${host}`;
    const page = await fetchBuf(`${origin}/careers`, 8000, 'text/html', 400_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const cands = extractLogoCandidates(html, `${origin}/careers`);
      const nonVendor = cands.find((c) => !/eightfold\.ai\/favicon/i.test(c.url));
      const domain = extractOfficialWebsiteFromHtml(html, companyName);
      return { logoUrl: nonVendor?.url ?? null, domain, website: domain ? `https://${domain}` : null, sourceUrl: `${origin}/careers` };
    }
    return {};
  }
  return {};
}

async function discoverDomainViaClearbit(companyName: string): Promise<{ domain: string; website: string } | null> {
  const r = await fetchBuf(
    `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(companyName)}`,
    5000,
    'application/json',
    60_000,
  );
  if (!r || r.status !== 200 || r.buf.length === 0) return null;
  let suggestions: Array<{ name?: string; domain?: string }> = [];
  try {
    const parsed = JSON.parse(r.buf.toString('utf8'));
    if (Array.isArray(parsed)) suggestions = parsed;
  } catch {
    return null;
  }
  const variants = companyNameVariants(companyName);
  const targetNorm = normalizeDomainCompanyName(companyName);
  const allowedLabels = new Set<string>();
  for (const v of variants) {
    const words = normalizeDomainCompanyName(v).split(' ').filter((w) => w.length >= 2);
    if (words.length === 0) continue;
    allowedLabels.add(words.join(''));
    if (words.length >= 2) allowedLabels.add(words.slice(0, 2).join(''));
    if (words.length >= 2) allowedLabels.add(words.filter((w) => !/^(the|and|of|for)$/.test(w)).map((w) => w[0]).join(''));
  }

  // Sort exact normalized name matches first
  const ranked = [...suggestions].sort((a, b) => {
    const ea = normalizeDomainCompanyName(String(a.name ?? '')) === targetNorm ? 0 : 1;
    const eb = normalizeDomainCompanyName(String(b.name ?? '')) === targetNorm ? 0 : 1;
    return ea - eb;
  });

  for (const s of ranked.slice(0, 5)) {
    const dom = typeof s.domain === 'string' ? registrableDomain(s.domain.toLowerCase()) : '';
    if (!dom || isAtsHost(dom) || SOCIAL_HOSTS.test(dom)) continue;
    const label = dom.split('.')[0].replace(/[^a-z0-9]/g, '');
    const nameMatch = normalizeDomainCompanyName(String(s.name ?? '')) === targetNorm;
    const labelMatch = allowedLabels.has(label);
    if (!nameMatch && !labelMatch) continue;

    // Fast path: Clearbit exact company name match + brand label match + live DNS
    // (avoids corporate Akamai/Cloudflare WAF blocking bot homepage GETs).
    if (nameMatch && labelMatch) {
      try {
        const ips = await dns.resolve4(dom);
        if (ips.length > 0) return { domain: dom, website: `https://${dom}` };
      } catch { /* fall through to HTTP probe */ }
    }

    // Standard path: verify homepage title matches company (strict anti-spoof guard)
    const page = await fetchBuf(`https://${dom}`, 5000, 'text/html', 250_000);
    if (!page) continue;
    if ((page.status === 403 || page.status === 429) && nameMatch) {
      return { domain: dom, website: `https://${dom}` };
    }
    if (page.status !== 200 || page.buf.length === 0) continue;
    const html = page.buf.toString('utf8');
    const title = titleOf(html) ?? '';
    if (isParkedTitle(title, dom)) continue;
    if (variants.some((v) => looksLikeCompany(title, v, dom))) {
      return { domain: dom, website: `https://${dom}` };
    }
  }
  return null;
}

// ------------------------------------------------------------ Stage 5: Self-hosted Logo Upload

const placeholderHashes = new Map<string, string | null>();
const providerBroken = new Set<string>();

async function getPlaceholderHash(name: string, probeUrl: string): Promise<string | null> {
  if (placeholderHashes.has(name)) return placeholderHashes.get(name) ?? null;
  const r = await fetchBuf(probeUrl, 5000, 'image/*', 500_000);
  const hash = r && r.status === 200 && r.buf.length > 0
    ? createHash('sha256').update(r.buf).digest('hex')
    : null;
  placeholderHashes.set(name, hash);
  return hash;
}

async function resolveLogoImage(ctx: EnrichContext): Promise<{ buf: Buffer; mime: string; sourceUrl: string } | null> {
  // 1. Official ATS logo (highest authority, directly uploaded by employer)
  if (ctx.atsLogoCandidate) {
    const img = await fetchBuf(ctx.atsLogoCandidate, 7000, 'image/*', 2_000_000);
    const info = img && img.status === 200 ? inspectImage(img.buf) : null;
    if (img && info && (info.mime === 'image/svg+xml' ? img.buf.length >= 200 : info.width >= 32 && info.height >= 24)) {
      return { buf: img.buf, mime: info.mime, sourceUrl: ctx.atsLogoCandidate };
    }
  }

  const domain = ctx.company.domain?.trim() || extractDomainFromWebsiteUrl(ctx.company.website);

  // 2. Direct /favicon.ico (fast, >=48px)
  if (domain) {
    const favUrl = `https://${domain}/favicon.ico`;
    const fav = await fetchBuf(favUrl, 4500, 'image/*', 500_000);
    if (fav && fav.status === 200 && fav.buf.length > 0) {
      const info = inspectImage(fav.buf);
      if (info && (info.mime === 'image/x-icon' ? info.width >= 48 : isUsableLogo(info, 'icon'))) {
        return { buf: fav.buf, mime: info.mime, sourceUrl: favUrl };
      }
    }

    // 3. Official homepage icon / apple-touch-icon / og:image
    const page = await fetchBuf(`https://${domain}`, 5500, 'text/html', 350_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const cands = extractLogoCandidates(page.buf.toString('utf8'), `https://${domain}/`);
      for (const c of cands.slice(0, 4)) {
        const img = await fetchBuf(c.url, 5000, 'image/*', 2_000_000);
        const info = img && img.status === 200 ? inspectImage(img.buf) : null;
        if (img && info && isUsableLogo(info, c.kind)) {
          return { buf: img.buf, mime: info.mime, sourceUrl: c.url };
        }
      }
    }

    // 4. Verified-domain high-res square icon (>=48px, self-hosted into our bucket, placeholder-guarded)
    const providers = [
      {
        name: 'google-s2',
        url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
        probe: 'https://www.google.com/s2/favicons?domain=no-such-company-8f3a1.liorvix.invalid&sz=128',
      },
      {
        name: 'favicon-im',
        url: `https://favicon.im/${encodeURIComponent(domain)}?larger=true`,
        probe: 'https://favicon.im/no-such-company-8f3a1.liorvix.invalid?larger=true',
      },
      {
        name: 'unavatar',
        url: `https://unavatar.io/${encodeURIComponent(domain)}`,
        probe: 'https://unavatar.io/no-such-company-8f3a1.liorvix.invalid',
      },
      {
        name: 'icon-horse',
        url: `https://icon.horse/icon/${encodeURIComponent(domain)}`,
        probe: 'https://icon.horse/icon/no-such-company-8f3a1.liorvix.invalid',
      },
    ];
    let mediumFallback: { buf: Buffer; mime: string; sourceUrl: string } | null = null;
    for (const p of providers) {
      if (providerBroken.has(p.name)) continue;
      const r = await fetchBuf(p.url, 5000, 'image/*', 1_000_000);
      if (!r || r.status !== 200 || r.buf.length === 0) continue;
      const info = inspectImage(r.buf);
      if (!info) continue;
      const ph = await getPlaceholderHash(p.name, p.probe);
      const hash = createHash('sha256').update(r.buf).digest('hex');
      if (ph && hash === ph) continue;
      const isHiRes = info.mime === 'image/svg+xml'
        ? r.buf.length >= 400
        : info.width >= 48 && Math.abs(info.width - info.height) <= 8;
      if (isHiRes) {
        return { buf: r.buf, mime: info.mime, sourceUrl: p.url };
      }
      if (!mediumFallback && info.width >= 32 && Math.abs(info.width - info.height) <= 4) {
        mediumFallback = { buf: r.buf, mime: info.mime, sourceUrl: p.url };
      }
    }

    // 5. Wikidata P154 Wikimedia Commons official brand logo (accepts horizontal corporate wordmarks)
    if (ctx.wikidataLogoCandidate) {
      const img = await fetchBuf(ctx.wikidataLogoCandidate, 8000, 'image/*', 2_000_000);
      const info = img && img.status === 200 ? inspectImage(img.buf) : null;
      if (img && info && (info.mime === 'image/svg+xml' ? img.buf.length >= 200 : info.width >= 32 && info.height >= 16)) {
        return { buf: img.buf, mime: info.mime, sourceUrl: ctx.wikidataLogoCandidate };
      }
    }

    if (mediumFallback) return mediumFallback;
  } else if (ctx.wikidataLogoCandidate) {
    // No domain yet, but Wikidata gave us the official Commons brand logo
    const img = await fetchBuf(ctx.wikidataLogoCandidate, 8000, 'image/*', 2_000_000);
    const info = img && img.status === 200 ? inspectImage(img.buf) : null;
    if (img && info && (info.mime === 'image/svg+xml' ? img.buf.length >= 200 : info.width >= 32 && info.height >= 16)) {
      return { buf: img.buf, mime: info.mime, sourceUrl: ctx.wikidataLogoCandidate };
    }
  }

  return null;
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
};

async function uploadLogoToStorage(
  sb: SupabaseClient,
  bucket: string,
  companyName: string,
  buf: Buffer,
  mime: string,
): Promise<string | null> {
  const ext = MIME_EXT[mime] ?? 'png';
  const hash = createHash('sha1').update(buf).digest('hex').slice(0, 8);
  const objectPath = `logos/v1/${safeSlug(companyName)}-${hash}.${ext}`;
  const { error } = await sb.storage.from(bucket).upload(objectPath, buf, {
    contentType: mime,
    upsert: true,
    cacheControl: '2592000',
  });
  if (error) return null;
  const { data } = sb.storage.from(bucket).getPublicUrl(objectPath);
  return data.publicUrl || null;
}

// ------------------------------------------------------------ Main

async function main() {
  const url = (process.env.UPSTREAM_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucket = process.env.SUPABASE_ASSETS_BUCKET?.trim() || 'risingpath-assets';
  if (!url || !key) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  if (APPLY && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(url)) {
    throw new Error(`Refusing --apply against loopback URL (${url})`);
  }

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  console.log(`=== Fast Company Enrichment Pipeline (${APPLY ? 'APPLY' : 'DRY-RUN'}, stages=${[...STAGES].join(',')}, concurrency=${CONCURRENCY}) ===`);

  const [volRows, compRows] = await Promise.all([
    selectAll<{ name_key: string; name: string; active_jobs: number }>(sb, 'company_job_volume', 'name_key,name,active_jobs', 'name_key'),
    selectAll<CompanyRow>(
      sb,
      'companies',
      'id,name,domain,domain_source,website,logo_url,logo_status,description,industry,employees,size_band,hq_country,wikidata_qid,profile_status,profile_source_url,enrichment_source',
      'id',
    ),
  ]);

  const compByKey = new Map<string, CompanyRow>();
  for (const c of compRows) compByKey.set(c.name.trim().toLowerCase(), c);

  const contexts: EnrichContext[] = [];
  for (const v of volRows.sort((a, b) => b.active_jobs - a.active_jobs)) {
    const c = compByKey.get(v.name_key);
    if (!c) continue;
    const needsLogo = c.logo_status !== 'ok' || !c.logo_url;
    const needsDesc = !c.description || !c.description.trim();
    const needsDom = !c.domain && !extractDomainFromWebsiteUrl(c.website);
    if (!needsLogo && !needsDesc && !needsDom) continue;
    contexts.push({ company: c, activeJobs: v.active_jobs, sampleUrls: [] });
    if (contexts.length >= LIMIT) break;
  }

  console.log(`Loaded ${volRows.length} active companies; ${contexts.length} need logo/desc/domain enrichment.`);

  // Preload 1-2 sample job_urls per target company via batched queries
  console.log('Preloading sample job_urls for target companies...');
  await mapLimit(contexts, 24, async (ctx) => {
    const { data } = await sb
      .from('jobs_v3')
      .select('job_url')
      .eq('company_id', ctx.company.id)
      .eq('is_active', true)
      .not('job_url', 'is', null)
      .limit(3);
    ctx.sampleUrls = ((data ?? []) as Array<{ job_url: string | null }>)
      .map((r) => r.job_url ?? '')
      .filter(Boolean);
  });

  // -------- STAGE 1: Curated domains + non-ATS job_url domains (zero external HTTP)
  if (STAGES.has('1')) {
    let s1Domains = 0;
    await mapLimit(contexts, 20, async (ctx) => {
      const c = ctx.company;
      if (c.domain) return;
      let dom = curatedDomainOf(c.name);
      let src: 'curated' | 'apply_url' = 'curated';
      if (!dom && c.website) {
        dom = extractDomainFromWebsiteUrl(c.website);
        src = 'apply_url';
      }
      if (!dom) {
        for (const u of ctx.sampleUrls) {
          const d = extractDomainFromWebsiteUrl(u);
          if (d) {
            dom = d;
            src = 'apply_url';
            break;
          }
        }
      }
      if (!dom) return;
      const patch: Record<string, unknown> = { domain: dom, domain_source: src };
      if (!c.website) patch.website = `https://${dom}`;
      if (await updateCompany(sb, c.id, patch)) {
        c.domain = dom;
        if (!c.website) c.website = `https://${dom}`;
        s1Domains += 1;
      }
    });
    console.log(`[Stage 1] Domains filled from curated map + non-ATS job_url: ${s1Domains}`);
  }

  // -------- STAGE 2: Bulk Wikidata SPARQL + Wikipedia REST Summary
  if (STAGES.has('2')) {
    const needWd = contexts.filter((ctx) => !ctx.company.domain || !ctx.company.description || ctx.company.logo_status !== 'ok');
    console.log(`[Stage 2] Querying Wikidata SPARQL for ${needWd.length} companies in batches of 80...`);
    let wdHits = 0;
    let wdDomains = 0;
    let wdBios = 0;
    let wdP154 = 0;
    const wikiSummaryQueue: EnrichContext[] = [];

    for (let i = 0; i < needWd.length; i += 80) {
      const batch = needWd.slice(i, i + 80);
      const names = [...new Set(batch.map((b) => b.company.name.trim()))];
      const map = await queryWikidataBatch(names);
      for (const ctx of batch) {
        const hit = map.get(ctx.company.name.trim().toLowerCase());
        if (!hit) continue;
        wdHits += 1;
        const c = ctx.company;
        const patch: Record<string, unknown> = {};
        const hitDom = extractDomainFromWebsiteUrl(hit.website);
        if (!c.domain && hitDom) {
          patch.domain = hitDom;
          patch.domain_source = 'curated';
          wdDomains += 1;
        }
        if (!c.website && hitDom) patch.website = `https://${hitDom}`;
        if (!c.wikidata_qid && hit.qid) patch.wikidata_qid = hit.qid;
        if (!c.industry && hit.industry) patch.industry = hit.industry.slice(0, 120);
        if (!c.hq_country && hit.hq) patch.hq_country = hit.hq.slice(0, 120);
        if (!c.employees && hit.employees) {
          patch.employees = hit.employees;
          const band = deriveSizeBand(hit.employees);
          if (!c.size_band && band) patch.size_band = band;
        }
        const commonsLogo = commonsUrlFromWikidata(hit.logoFile);
        if (commonsLogo) {
          ctx.wikidataLogoCandidate = commonsLogo;
          wdP154 += 1;
        }
        if (hit.wikiTitle && !c.description) {
          ctx.wikiTitle = hit.wikiTitle;
          wikiSummaryQueue.push(ctx);
        } else if (!c.description && hit.desc && hit.desc.length >= 25) {
          const bio = isGoodBio(`${c.name} is ${hit.desc.replace(/^[A-Z]/, (ch) => ch.toLowerCase())}.`, c.name);
          if (bio) {
            patch.description = bio;
            patch.profile_status = 'ok';
            patch.enrichment_source = 'wikidata';
            patch.profile_source_url = `https://www.wikidata.org/wiki/${hit.qid}`;
            wdBios += 1;
          }
        }
        if (Object.keys(patch).length > 0 && (await updateCompany(sb, c.id, patch))) {
          Object.assign(c, patch);
        }
      }
      if ((i + 80) % 800 === 0 || i + 80 >= needWd.length) {
        console.log(`  [Stage 2] Wikidata progress ${Math.min(i + 80, needWd.length)}/${needWd.length}: hits=${wdHits} domains=${wdDomains} p154=${wdP154} wikiQueue=${wikiSummaryQueue.length}`);
      }
    }

    // 2b. For higher-volume companies still missing domain/description after exact SPARQL,
    // use polite Wikidata wbsearchentities (concurrency=4 to respect Wikidata rate limits)
    const fallbackTargets = needWd.filter(
      (ctx) => ctx.activeJobs >= 15 && (!ctx.company.domain || !ctx.company.description) && !ctx.company.wikidata_qid,
    );
    if (fallbackTargets.length > 0) {
      console.log(`  [Stage 2b] Running polite Wikidata search fallback for ${fallbackTargets.length} companies (>=15 jobs)...`);
      const qidByCtx = new Map<EnrichContext, string>();
      await mapLimit(fallbackTargets, 4, async (ctx) => {
        const qid = await searchWikidataFallback(ctx.company.name);
        if (qid) qidByCtx.set(ctx, qid);
      });
      const entMap = await fetchWikidataEntitiesByQid([...new Set(qidByCtx.values())]);
      for (const [ctx, qid] of qidByCtx) {
        const hit = entMap.get(qid);
        if (!hit) continue;
        wdHits += 1;
        const c = ctx.company;
        const patch: Record<string, unknown> = {};
        const hitDom = extractDomainFromWebsiteUrl(hit.website);
        if (!c.domain && hitDom) {
          patch.domain = hitDom;
          patch.domain_source = 'curated';
          wdDomains += 1;
        }
        if (!c.website && hitDom) patch.website = `https://${hitDom}`;
        if (!c.wikidata_qid && hit.qid) patch.wikidata_qid = hit.qid;
        if (!c.employees && hit.employees) {
          patch.employees = hit.employees;
          const band = deriveSizeBand(hit.employees);
          if (!c.size_band && band) patch.size_band = band;
        }
        const commonsLogo = commonsUrlFromWikidata(hit.logoFile);
        if (commonsLogo) {
          ctx.wikidataLogoCandidate = commonsLogo;
          wdP154 += 1;
        }
        if (hit.wikiTitle && !c.description) {
          ctx.wikiTitle = hit.wikiTitle;
          wikiSummaryQueue.push(ctx);
        }
        if (Object.keys(patch).length > 0 && (await updateCompany(sb, c.id, patch))) {
          Object.assign(c, patch);
        }
      }
    }

    // 2c. Direct + search Wikipedia REST summary for wikiSummaryQueue + remaining >=5-job companies
    const directWikiTargets = needWd.filter((ctx) => !ctx.company.description && !ctx.wikiTitle && ctx.activeJobs >= 5);
    let wikiBios = 0;
    await mapLimit(wikiSummaryQueue, 8, async (ctx) => {
      if (ctx.company.description || !ctx.wikiTitle) return;
      const summary = await fetchWikipediaSummary(ctx.wikiTitle, false);
      const bio = isGoodBio(summary?.extract, ctx.company.name);
      if (!bio) return;
      const patch = {
        description: bio,
        profile_status: 'ok',
        enrichment_source: 'wikipedia',
        profile_source_url: summary!.pageUrl,
      };
      if (await updateCompany(sb, ctx.company.id, patch)) {
        Object.assign(ctx.company, patch);
        wikiBios += 1;
      }
    });
    await mapLimit(directWikiTargets, 8, async (ctx) => {
      if (ctx.company.description) return;
      const summary = await searchWikipediaFallback(ctx.company.name);
      const bio = isGoodBio(summary?.extract, ctx.company.name);
      if (!bio) return;
      const patch = {
        description: bio,
        profile_status: 'ok',
        enrichment_source: 'wikipedia',
        profile_source_url: summary!.pageUrl,
      };
      if (await updateCompany(sb, ctx.company.id, patch)) {
        Object.assign(ctx.company, patch);
        wikiBios += 1;
      }
    });
    console.log(`[Stage 2] Done: wdHits=${wdHits}, domains=${wdDomains}, p154Logos=${wdP154}, wdBios=${wdBios}, wikiBios=${wikiBios}`);
  }

  // -------- STAGE 3: Official ATS Board Metadata + Official Website Bio + Clearbit Verified Domain
  if (STAGES.has('3')) {
    const needS3 = contexts.filter((ctx) => !ctx.company.domain || !ctx.company.description || ctx.company.logo_status !== 'ok');
    console.log(`[Stage 3] Probing ATS boards + official websites for ${needS3.length} companies (concurrency=${CONCURRENCY})...`);
    let atsLogos = 0;
    let s3Domains = 0;
    let s3Bios = 0;
    let done = 0;

    await mapLimit(needS3, CONCURRENCY, async (ctx) => {
      const c = ctx.company;
      const patch: Record<string, unknown> = {};

      // 3a. Extract from ATS board page/API
      if (ctx.sampleUrls[0] && (!c.domain || !c.description || c.logo_status !== 'ok')) {
        const ats = await extractFromAtsUrl(ctx.sampleUrls[0], c.name);
        if (ats.logoUrl) {
          ctx.atsLogoCandidate = ats.logoUrl;
          atsLogos += 1;
        }
        if (!c.domain && ats.domain) {
          patch.domain = ats.domain;
          patch.domain_source = 'apply_url';
          if (!c.website && ats.website) patch.website = ats.website;
          s3Domains += 1;
        }
        if (!c.description && ats.description) {
          patch.description = ats.description;
          patch.profile_status = 'ok';
          patch.enrichment_source = 'official_site';
          if (ats.sourceUrl) patch.profile_source_url = ats.sourceUrl;
          s3Bios += 1;
        }
      }

      // 3b. If still no domain, try Clearbit suggest + strict homepage title verification
      let dom = (patch.domain as string | undefined) ?? c.domain ?? extractDomainFromWebsiteUrl(c.website);
      if (!dom) {
        const cb = await discoverDomainViaClearbit(c.name);
        if (cb) {
          dom = cb.domain;
          patch.domain = cb.domain;
          patch.domain_source = 'clearbit';
          if (!c.website) patch.website = cb.website;
          s3Domains += 1;
        }
      }

      // 3c. If we have a verified domain and still missing description, fetch homepage meta / JSON-LD
      if (dom && !c.description && !patch.description) {
        const page = await fetchBuf(`https://${dom}`, 6000, 'text/html', 350_000);
        if (page && page.status === 200 && page.buf.length > 0) {
          const prof = extractCompanyProfile(page.buf.toString('utf8'), page.finalUrl || `https://${dom}/`, c.name);
          const bio = isGoodBio(prof.description, c.name);
          if (bio) {
            patch.description = bio;
            patch.profile_status = 'ok';
            patch.enrichment_source = 'official_site';
            patch.profile_source_url = page.finalUrl || `https://${dom}/`;
            s3Bios += 1;
          }
          if (!c.industry && prof.industries.length > 0) patch.industry = prof.industries.slice(0, 2).join(', ');
          if (!c.hq_country && prof.hq) patch.hq_country = prof.hq.slice(0, 120);
          if (!c.size_band && prof.sizeBand) patch.size_band = prof.sizeBand;
        }
      }

      if (Object.keys(patch).length > 0 && (await updateCompany(sb, c.id, patch))) {
        Object.assign(c, patch);
      }

      done += 1;
      if (done % 400 === 0 || done === needS3.length) {
        console.log(`  [Stage 3] progress ${done}/${needS3.length}: atsLogos=${atsLogos} domains=${s3Domains} bios=${s3Bios}`);
      }
    });
    console.log(`[Stage 3] Done: atsLogos=${atsLogos}, domains=${s3Domains}, bios=${s3Bios}`);
  }

  // -------- STAGE 4: Employer JD-based Bio Extraction (zero external HTTP)
  if (STAGES.has('4')) {
    const needBio = contexts.filter((ctx) => !ctx.company.description || !ctx.company.description.trim());
    console.log(`[Stage 4] Extracting company bios from active JDs for ${needBio.length} companies...`);
    let jdBios = 0;
    let done = 0;

    await mapLimit(needBio, 20, async (ctx) => {
      const c = ctx.company;
      const { data: jobs } = await sb
        .from('jobs_v3')
        .select('description,job_url')
        .eq('company_id', c.id)
        .eq('is_active', true)
        .not('description', 'is', null)
        .order('id', { ascending: false })
        .limit(10);

      for (const job of (jobs ?? []) as Array<{ description: string | null; job_url: string | null }>) {
        const bio = extractCompanyBioFromJd(job.description, c.name);
        if (bio) {
          const patch: Record<string, unknown> = {
            description: bio,
            profile_status: 'ok',
            enrichment_source: 'official_site',
            ...(job.job_url ? { profile_source_url: job.job_url } : {}),
          };
          if (await updateCompany(sb, c.id, patch)) {
            Object.assign(c, patch);
            jdBios += 1;
          }
          break;
        }
      }
      done += 1;
      if (done % 500 === 0 || done === needBio.length) {
        console.log(`  [Stage 4] progress ${done}/${needBio.length}: jdBios=${jdBios}`);
      }
    });
    console.log(`[Stage 4] Done: jdBios=${jdBios}`);
  }

  // -------- STAGE 5: Self-hosted Logo Download & Upload to risingpath-assets
  if (STAGES.has('5')) {
    const needLogo = contexts.filter((ctx) => ctx.company.logo_status !== 'ok' || !ctx.company.logo_url);
    console.log(`[Stage 5] Fetching & self-hosting official logos for ${needLogo.length} companies (concurrency=${CONCURRENCY})...`);
    let logosOk = 0;
    let logosMissing = 0;
    let done = 0;

    await mapLimit(needLogo, CONCURRENCY, async (ctx) => {
      const c = ctx.company;
      const resolved = await resolveLogoImage(ctx);
      if (resolved) {
        const hostedUrl = APPLY
          ? await uploadLogoToStorage(sb, bucket, c.name, resolved.buf, resolved.mime)
          : `https://dry-run/${safeSlug(c.name)}`;
        if (hostedUrl) {
          const patch = {
            logo_url: hostedUrl,
            logo_source_url: resolved.sourceUrl,
            logo_status: 'ok',
            logo_attempted_at: new Date().toISOString(),
          };
          if (await updateCompany(sb, c.id, patch)) {
            Object.assign(c, patch);
            logosOk += 1;
          }
        }
      } else {
        logosMissing += 1;
        if (APPLY && c.logo_status === 'pending') {
          await updateCompany(sb, c.id, { logo_status: 'missing', logo_attempted_at: new Date().toISOString() });
        }
      }
      done += 1;
      if (done % 300 === 0 || done === needLogo.length) {
        console.log(`  [Stage 5] progress ${done}/${needLogo.length}: ok=${logosOk} missing=${logosMissing}`);
      }
    });
    console.log(`[Stage 5] Done: logosOk=${logosOk}, logosMissing=${logosMissing}`);
  }

  console.log('\n=== Fast Company Enrichment Pipeline Complete ===');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
