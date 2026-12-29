/**
 * Stage U8-9: Audit & Fix Misclassified Company Industries & Junk Bios.
 *
 * Root causes remediated:
 *   1. Historical `infrastructure -> Real Estate & Construction` false positives
 *      (Nooks, Langchain, Tensorwave, Lightning AI, Intuitivemachines, Huawei, etc.).
 *   2. Buggy `company-self-heal.ts` runs (2026-12-28 05:35 / 06:30 & 12-29 06:21)
 *      that ran greedy first-match regexes over raw JD postings ("shipping",
 *      "cloud security", "health insurance", "supply chain", "construction").
 *   3. Non-company Wikipedia disambiguation blurbs ("is a crater on Mercury",
 *      "is a fictional antihero", "is a gravity dam", "In computing, bandwidth...")
 *      and JD recruiting-pitch bios ("Are you an experienced...", "We're looking for...").
 *   4. Global bio-contradiction audit across remaining unverified industries
 *      (e.g. NexHealth dental/medical EHR mislabeled Financial Services).
 *
 * Defaults to DRY-RUN (zero DB writes). Pass `--apply` against production Supabase.
 * Always writes a complete before-state rollback backup JSON before applying.
 *
 * Usage:
 *   tsx scripts/audit-and-fix-company-industries.ts [--dry-run]
 *   tsx scripts/audit-and-fix-company-industries.ts --apply [--backup-path=.tmp/u8-9-company-industry-backup.json]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { inferIndustries } from '@/lib/company-profile';
import { isUsableCompanyDescription } from '@/lib/company-enrichment/normalize';

loadDotenv({ path: process.env.ENV_FILE || '.env.local', quiet: true });

const APPLY = process.argv.includes('--apply');
const ALLOW_LOCAL = process.argv.includes('--allow-local');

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
  hq_country: string | null;
  industry: string | null;
  description: string | null;
  profile_status: string | null;
  profile_source_url: string | null;
  profile_fields: Record<string, { source_kind?: string; source_url?: string }> | null;
  enrichment_source: string | null;
  wikidata_qid: string | null;
  sec_cik: string | null;
  quality_tier: string | null;
  updated_at: string;
}

const SELF_HEAL_UNIQUE_LABELS = new Set([
  'Biotechnology & Pharma',
  'Artificial Intelligence & Robotics',
  'Automotive & Mobility',
  'Energy & Sustainability',
  'Consulting & Professional Services',
  'Retail & Consumer',
  'Logistics & Supply Chain',
  'Media & Gaming',
  'Enterprise Software & Cloud',
  'Industrial & Manufacturing',
]);

const JUNK_JD_BIO_RE =
  /(?:^(?:are you an?\s+(?:experienced|ambitious|passionate|motivated|driven)|we['’]re looking for\b|we are looking for\b|reporting to the\b|the\s+[a-z0-9()./\s-]{2,40}\s+(?:developer|engineer|manager|lead)\s+is\s+accountable\b|as\s+(?:a|an|the)\s+(?:head|senior|staff|lead|principal|director|manager)\b)|\bis\s+(?:currently\s+)?(?:hiring|looking\s+for)\s+(?:a|an|its\s+first)\s+(?:lead|senior|staff|summer|payroll|head|principal|junior|software|security|product|data)\b)/i;

const REAL_RE_NAME_RE =
  /\b(?:construction|realty|properties|property|homes|residential|builders?|homebuilders?|architect(?:s|ure)?|housing|estates?|reit|drywall|plumbing|hvac|landscaping|roofing|paving|civil|excavat(?:ing|ion)|masonry|contracting|contractors?|ware malcomb|jll|cbre|cushman|colliers|prologis|zillow|redfin|compass|hntb|olsson|langan|loenbro|knauf|svevia|ls3p|brph|upchurch|lessen|mcadams|avanath|fairstead|brighthaven|comstock|nemetschek|bluebeam|mainstay|muller|wight\s*&\s*company|burns engineering|monroe tractor|xyz reality|forgen|doxel)\b/i;

const REAL_RE_BIO_RE =
  /\b(?:real estate|property management|property developers?|construction compan(?:y|ies)|construction industry|industrial construction|construction equipment|construction delivery|civil construction|engineering and construction|construction progress|general contractors?|homebuilders?|commercial real estate|proptech|residential (?:housing|communities|properties|real estate)|housing (?:company|operator)|flex-living|affordable housing|multifamily|architecture firm|civil engineering|structural engineering|landscape architecture|building engineering|home building|drywall|bygga|zestimates?|rental listings|student housing|design buildings|define skylines)\b/i;

function isAuthoritativeIndustry(row: CompanyRow): boolean {
  const src = row.profile_fields?.industry?.source_kind;
  return src === 'sec_edgar' || src === 'wikidata';
}

function isInSelfHealWindow(updatedAt: string): boolean {
  const ms = Date.parse(updatedAt);
  if (!Number.isFinite(ms)) return false;
  const windows: Array<[number, number]> = [
    [Date.parse('2026-12-28T05:35:00Z'), Date.parse('2026-12-28T05:37:00Z')],
    [Date.parse('2026-12-28T06:30:00Z'), Date.parse('2026-12-28T06:34:00Z')],
    [Date.parse('2026-12-29T06:21:00Z'), Date.parse('2026-12-29T06:28:00Z')],
  ];
  return windows.some(([lo, hi]) => ms >= lo && ms <= hi);
}

function normalizeFamily(label: string | null | undefined): string {
  const s = (label ?? '').trim().toLowerCase();
  if (!s) return '';
  // Match domain-specific families BEFORE generic `tech` so `FinTech`, `EdTech`,
  // `Medical Technology & Healthcare`, and `PropTech` land in their true domain family.
  if (/(?:health|medical|pharma|biotech|biomed|hospital|dental|clinical|life science|therapeut|oncolog)/.test(s)) return 'health';
  if (/(?:bank|financ|fintech|insur|invest|asset|wealth|hedge|capital|trading|credit|payment|account)/.test(s)) return 'finance';
  if (/(?:real estate|construct|property|housing|architect|proptech|homebuild)/.test(s)) return 'real_estate';
  if (/(?:educat|edtech|universit|school|learning)/.test(s)) return 'education';
  if (/(?:logistic|supply chain|transport|freight|shipping|airline|railroad|courier|delivery|maritime)/.test(s)) return 'logistics';
  if (/(?:aerospace|defense|defence|space|aviation|satellite)/.test(s)) return 'aerospace';
  if (/(?:energy|utilit|oil|gas|solar|wind|power|electric|renew|cleantech|sustainab|nuclear)/.test(s)) return 'energy';
  if (/(?:retail|e-commerce|ecommerce|consumer|apparel|fashion|cosmetic|skincare|food|beverage|grocery)/.test(s)) return 'consumer';
  if (/(?:media|entertain|gaming|video game|film|music|publish|advertis|marketing|sports|broadcast|news|public relations)/.test(s)) return 'media';
  if (/(?:hospitality|travel|hotel|restaurant|tourism)/.test(s)) return 'hospitality';
  if (/(?:consult|advis|professional|legal|law|staffing|recruiting|audit)/.test(s)) return 'services';
  if (/(?:manufactur|industrial|automotive|chemical|material|mining|machinery)/.test(s)) return 'industrial';
  if (/(?:nonprofit|charity|ngo|government|public sector)/.test(s)) return 'public';
  if (/(?:artificial intelligence|\bai\b|machine learning|llm|generative|data|software|saas|cloud|internet|information technology|tech|developer|cyber|security|semiconductor|telecom|data cent|identity verification)/.test(s)) return 'tech';
  return s;
}

function isJunkBio(desc: string | null | undefined): boolean {
  const s = (desc ?? '').trim();
  if (!s) return false;
  // Preserve short-but-accurate stubs like "AI startup" / "Alarm company"; only clear
  // generic country-only stubs ("American company"), non-company Wikipedia blurbs, and JD pitches.
  if (!isUsableCompanyDescription(s, 8)) return true;
  if (JUNK_JD_BIO_RE.test(s)) return true;
  return false;
}

/**
 * Curated official-website-verified fixes for specific confirmed entities
 * (100% verified directly against official company websites / Wikidata).
 */
const VERIFIED_OVERRIDES: Record<string, {
  domain?: string;
  domain_source?: string;
  website?: string;
  hq_country?: string;
  industry?: string;
  description?: string;
  profile_status?: string;
  reason: string;
}> = {
  nooks: {
    domain: 'nooks.ai',
    domain_source: 'manual',
    website: 'https://www.nooks.ai',
    hq_country: 'United States',
    industry: 'Artificial Intelligence',
    reason: 'verified_official_site_nooks_ai',
  },
  takeda: {
    industry: 'Pharmaceuticals & Biotech',
    description: 'Takeda Pharmaceutical Company Limited is a Japanese multinational biopharmaceutical company focused on oncology, rare genetics, neuroscience, gastroenterology, and vaccines.',
    profile_status: 'ok',
    reason: 'verified_official_takeda_pharma_replace_jd_bio',
  },
  nestle: {
    industry: 'Consumer Goods',
    reason: 'verified_official_nestle_consumer_goods',
  },
  'playstation global': {
    industry: 'Media & Entertainment',
    reason: 'verified_official_playstation_gaming',
  },
  mrbeast: {
    industry: 'Media & Entertainment',
    reason: 'verified_official_mrbeast_media',
  },
  'global lending services': {
    industry: 'Financial Services',
    reason: 'verified_name_lending_not_healthcare',
  },
  'milhouse engineering and construction': {
    industry: 'Real Estate & Construction',
    reason: 'verified_name_construction_not_fintech',
  },
  volta: {
    industry: 'Artificial Intelligence',
    reason: 'verified_bio_volta_ai_infrastructure',
  },
};

interface PlannedChange {
  id: number;
  name: string;
  quality_tier: string | null;
  active_jobs: number;
  bucket: string;
  before: {
    industry: string | null;
    description: string | null;
    domain: string | null;
    website: string | null;
    hq_country: string | null;
    profile_status: string | null;
  };
  patch: Record<string, unknown>;
  reason: string;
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

async function main() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) throw new Error('Missing Supabase key in environment');

  if (APPLY && !ALLOW_LOCAL && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(url)) {
    throw new Error(`Refusing --apply against local proxy (${url}). Pass SUPABASE_URL of production.`);
  }

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const volRows = await selectAll<{ name_key: string; active_jobs: number }>(sb, 'company_job_volume', 'name_key,active_jobs', 'name_key');
  const activeJobsByKey = new Map<string, number>();
  for (const r of volRows) activeJobsByKey.set(r.name_key, r.active_jobs);

  const companies = await selectAll<CompanyRow>(
    sb,
    'companies',
    'id,name,domain,domain_source,website,hq_country,industry,description,profile_status,profile_source_url,profile_fields,enrichment_source,wikidata_qid,sec_cik,quality_tier,updated_at',
    'id',
  );

  const changes: PlannedChange[] = [];

  for (const row of companies) {
    const nameKey = row.name.trim().toLowerCase();
    const activeJobs = activeJobsByKey.get(nameKey) ?? 0;
    const patch: Record<string, unknown> = {};
    const reasons: string[] = [];
    let bucket = '';

    // 1. Explicit verified overrides (Nooks, Takeda)
    const override = VERIFIED_OVERRIDES[nameKey];
    if (override) {
      if (override.domain && row.domain !== override.domain) {
        patch.domain = override.domain;
        patch.domain_source = override.domain_source ?? 'manual';
      }
      if (override.website && row.website !== override.website) patch.website = override.website;
      if (override.hq_country && !row.hq_country) patch.hq_country = override.hq_country;
      if (override.industry && row.industry !== override.industry) patch.industry = override.industry;
      if (override.description && row.description !== override.description) {
        patch.description = override.description;
        if (override.profile_status) patch.profile_status = override.profile_status;
      }
      if (Object.keys(patch).length > 0) {
        bucket = '1_verified_override';
        reasons.push(override.reason);
      }
    }

    // 2. Junk bio cleanup (non-company Wikipedia disambiguation & JD role prompts)
    const effectiveBio = typeof patch.description === 'string' ? patch.description : row.description;
    let bioCleared = false;
    if (!override && isJunkBio(effectiveBio)) {
      patch.description = null;
      patch.profile_status = 'pending';
      bioCleared = true;
      if (!bucket) bucket = '2_junk_bio';
      reasons.push('cleared_junk_or_non_company_bio');
    }

    const cleanBio = bioCleared ? '' : (effectiveBio ?? '').trim();
    const currentIndustry = (typeof patch.industry === 'string' ? patch.industry : row.industry)?.trim() || null;

    if (!override && currentIndustry && !isAuthoritativeIndustry(row)) {
      const bioIndustries = cleanBio ? inferIndustries(cleanBio) : [];
      const topBioIndustry = bioIndustries[0] ?? null;

      // 3. Real Estate & Construction false-positive audit (infrastructure bug)
      if (currentIndustry === 'Real Estate & Construction') {
        const looksRealRe = REAL_RE_NAME_RE.test(row.name)
          || REAL_RE_BIO_RE.test(cleanBio)
          || bioIndustries.includes('Real Estate & Construction');
        if (!looksRealRe) {
          patch.industry = topBioIndustry; // null if no clear bio match ("宁缺毋滥")
          if (!bucket) bucket = '3_real_estate_false_positive';
          reasons.push(topBioIndustry ? `re_fp->${topBioIndustry}` : 're_fp->NULL');
        }
      }
      // 4. `Logistics & Supply Chain` (44-company self-heal `shipping` disaster):
      // ALWAYS re-evaluate strictly from clean bio (or clear to NULL if unsupported).
      else if (currentIndustry === 'Logistics & Supply Chain') {
        if (topBioIndustry) {
          patch.industry = topBioIndustry;
          if (!bucket) bucket = '4_logistics_fp_reclassified';
          reasons.push(`logistics_fp->${topBioIndustry}`);
        } else {
          patch.industry = null;
          if (!bucket) bucket = '4_logistics_fp_cleared';
          reasons.push('logistics_fp->NULL');
        }
      }
      // 5. Companies whose junk Wikipedia/JD bio was cleared AND industry was unverified:
      // clear industry if it's in a high-risk leaky bucket or came from self-heal window.
      else if (bioCleared && (SELF_HEAL_UNIQUE_LABELS.has(currentIndustry) || isInSelfHealWindow(row.updated_at) || ['Cybersecurity', 'Real Estate & Construction', 'Media & Entertainment', 'Industrial & Manufacturing', 'Hospitality & Travel'].includes(currentIndustry))) {
        const nameFam = normalizeFamily(row.name);
        const curFam = normalizeFamily(currentIndustry);
        if (!nameFam || nameFam !== curFam) {
          patch.industry = null;
          reasons.push(`cleared_with_junk_bio(${currentIndustry})->NULL`);
        }
      }
      // 6. High-precision cross-family bio-contradiction audit across ALL unverified companies
      // (catches MLB/CC&L/Deploy/phData=Cybersecurity, NexHealth/Alloy/Entrata/Scarpel=FinServ,
      // Volta=Energy, Cresta/Cortland=Hospitality, Hawthorne=FinTech, Bloomreach=Manufacturing, etc.
      // WITHOUT ever clearing valid industries on bio-less companies like Palo Alto Networks!)
      else if (cleanBio && topBioIndustry) {
        const curFam = normalizeFamily(currentIndustry);
        const bioFam = normalizeFamily(topBioIndustry);
        const bioSupportsCurrent = bioIndustries.some((b) => normalizeFamily(b) === curFam);
        const nameFam = normalizeFamily(row.name);
        const nameSupportsCurrent = Boolean(nameFam && nameFam === curFam);
        // Protect benign secondary mentions (e.g., Johnson Controls, Vestas, Norsk Hydro, Cowboy Space, Swan, Emerald AI, Clarasight, Quantcast, Metriport, Moment/Setpoint/Maybern)
        const isBenignSecondary =
          (curFam === 'industrial' && bioFam === 'tech')
          || (curFam === 'energy' && (bioFam === 'industrial' || bioFam === 'tech' || bioFam === 'public'))
          || (curFam === 'industrial' && bioFam === 'energy')
          || (curFam === 'aerospace' && (bioFam === 'tech' || bioFam === 'logistics'))
          || (curFam === 'consumer' && bioFam === 'tech')
          || (curFam === 'tech' && bioFam === 'services')
          || (curFam === 'services' && bioFam === 'tech')
          || (curFam === 'finance' && (bioFam === 'public' || bioFam === 'logistics'))
          || (curFam === 'finance' && bioFam === 'tech' && /\b(?:investment management|asset-backed finance|fund management|wealth|lending|payments?|financial)\b/i.test(cleanBio))
          || (curFam === 'health' && bioFam === 'tech' && /\b(?:patient|clinical|health|medical)\b/i.test(cleanBio))
          || (curFam === 'logistics' && bioFam === 'consumer')
          || (curFam === 'media' && bioFam === 'tech')
          || (curFam === 'hospitality' && bioFam === 'tech')
          || (curFam === 'health' && bioFam === 'consumer');
        if (!bioSupportsCurrent && !nameSupportsCurrent && !isBenignSecondary && curFam && bioFam && curFam !== bioFam) {
          const LEAKY_OR_SELF_HEAL = new Set([
            'Cybersecurity',
            'Financial Services',
            'FinTech & Financial Services',
            'Real Estate & Construction',
            'Hospitality & Travel',
            'Manufacturing',
            'Industrial & Manufacturing',
            'Energy & Utilities',
            'Energy & Sustainability',
            'Media & Gaming',
            'Telecommunications',
          ]);
          if (LEAKY_OR_SELF_HEAL.has(currentIndustry) || isInSelfHealWindow(row.updated_at)) {
            patch.industry = topBioIndustry;
            if (!bucket) bucket = '5_bio_contradiction_fix';
            reasons.push(`bio_contradiction(${currentIndustry})->${topBioIndustry}`);
          }
        }
      }
    }

    if (Object.keys(patch).length > 0) {
      changes.push({
        id: row.id,
        name: row.name,
        quality_tier: row.quality_tier,
        active_jobs: activeJobs,
        bucket,
        before: {
          industry: row.industry,
          description: row.description,
          domain: row.domain,
          website: row.website,
          hq_country: row.hq_country,
          profile_status: row.profile_status,
        },
        patch,
        reason: reasons.join('; '),
      });
    }
  }

  changes.sort((a, b) => b.active_jobs - a.active_jobs || a.id - b.id);

  const byBucket = new Map<string, number>();
  for (const c of changes) {
    byBucket.set(c.bucket, (byBucket.get(c.bucket) ?? 0) + 1);
  }

  console.log(`\n=== U8-9 Company Industry & Bio Audit (${APPLY ? 'APPLY' : 'DRY-RUN'}) ===`);
  console.log(`Scanned companies: ${companies.length}`);
  console.log(`Planned updates:   ${changes.length} (active companies: ${changes.filter((c) => c.active_jobs > 0).length})`);
  console.log('By bucket:');
  for (const [b, n] of [...byBucket.entries()].sort()) {
    console.log(`  ${b}: ${n}`);
  }

  console.log('\nTop 80 planned updates by active jobs:');
  for (const c of changes.slice(0, 80)) {
    const indChange = 'industry' in c.patch
      ? `industry: ${c.before.industry ?? 'NULL'} -> ${String(c.patch.industry ?? 'NULL')}`
      : 'industry unchanged';
    const bioNote = 'description' in c.patch ? (c.patch.description === null ? ' [BIO CLEARED]' : ' [BIO UPDATED]') : '';
    const domNote = 'domain' in c.patch ? ` [domain=${c.patch.domain}]` : '';
    console.log(`  [${c.active_jobs} jobs | ${c.quality_tier ?? '-'}] ${c.name} (${c.bucket}): ${indChange}${bioNote}${domNote}`);
  }

  const backupPath = path.resolve(argVal('--backup-path=') ?? '.tmp/u8-9-company-industry-backup.json');
  await fs.mkdir(path.dirname(backupPath), { recursive: true });
  await fs.writeFile(
    backupPath,
    JSON.stringify({
      mode: APPLY ? 'apply' : 'dry-run',
      generatedAt: new Date().toISOString(),
      totalChanges: changes.length,
      byBucket: Object.fromEntries(byBucket),
      changes,
    }, null, 2),
    'utf8',
  );
  console.log(`\nAudit / backup written to ${backupPath}`);

  if (!APPLY || changes.length === 0) return;

  let applied = 0;
  let failed = 0;
  const nowIso = new Date().toISOString();
  for (const c of changes) {
    const { error } = await sb
      .from('companies')
      .update({ ...c.patch, updated_at: nowIso })
      .eq('id', c.id);
    if (error) {
      failed += 1;
      console.error(`  FAILED id=${c.id} (${c.name}): ${error.message}`);
    } else {
      applied += 1;
    }
  }
  console.log(`\nApplied ${applied}/${changes.length} updates (${failed} failures).`);

  const { error: facetErr } = await sb.rpc('refresh_job_facets');
  if (facetErr) {
    console.warn('refresh_job_facets warning:', facetErr.message);
  } else {
    console.log('refresh_job_facets() completed.');
  }
}

main().catch((err) => {
  console.error('[audit-and-fix-company-industries] fatal:', err);
  process.exit(1);
});
