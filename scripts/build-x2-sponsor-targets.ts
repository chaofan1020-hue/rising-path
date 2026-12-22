/**
 * X2-1 Sponsor / LCA Reverse Target List Builder (NA / EU / AU / JP-KR-SG focus).
 *
 * Cross-references cached official government visa registries:
 *   - USCIS H-1B Employer Data Hub (FY2022–FY2023)
 *   - US DOL LCA Disclosure Data (FY2024–FY2026)
 *   - UK Home Office Register of Licensed Sponsors (Skilled Worker)
 *   - NL IND Public Register of Recognised Sponsors
 * against live production companies (`prod-companies.json`) and upstream
 * collector inventory (`upstream-inventory.json`).
 *
 * Enforces D8 (100% direct-employer only): filters out IT bodyshops, staffing
 * agencies, recruiting firms, crowd/gig platforms, and non-corporate entities
 * (public school districts, K-12 academies, religious/municipal offices).
 *
 * Outputs (in `.tmp/x2/`):
 *   - `x2-1-top2000-gap-employers.csv` & `.json` (Top 2,000 high-sponsor gap direct employers)
 *   - `x2-1-tier-promotions.csv` & `.json` (existing active `ats_boards` eligible for S/A tier promotion)
 *   - `x2-1-summary.json` (audit metrics)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CURATED_EMPLOYER_ALIASES,
  mergeUscisAggregates,
  mergeUscisWithDol,
  normalizeEmployerBaseName,
  normalizeEmployerName,
  parseDolLcaCsv,
  parseNlIndHtml,
  parseUkSponsorCsv,
  parseUscisH1bCsv,
  type UscisEmployerAggregate,
} from '@/lib/company-sponsorship-matcher';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';

const VISA_DIR = path.resolve('.tmp', 'visa-data');
const X2_DIR = path.resolve('.tmp', 'x2');

interface ProdCompany {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  active_jobs: number;
}

interface UpstreamCompany {
  id: string;
  name: string;
  connector_type: string;
  is_active: boolean;
  career_url: string | null;
  source_url: string | null;
  open_jobs: number;
}

interface UpstreamBoard {
  id: string;
  vendor: string;
  token: string;
  company_name: string | null;
  company_domain: string | null;
  status: string;
  tier: string;
  posting_count: number;
  poll_interval_seconds: number;
}

interface UpstreamInventory {
  companies: UpstreamCompany[];
  ats_boards: UpstreamBoard[];
}

/**
 * D8 Hard Exclude: Known H-1B IT bodyshops, staffing/outsourcing firms,
 * recruiting agencies, and pure contractor mills.
 * Note: Major global direct consulting/audit firms (Deloitte/EY/PwC/KPMG/Accenture/McKinsey/BCG/Bain)
 * are direct employers and are NOT in this staffing-agency blocklist.
 */
const STAFFING_AND_BODYSHOP_KEYS = new Set<string>([
  'tata consultancy services',
  'infosys',
  'cognizant technology solutions',
  'cognizant technology solutions us',
  'cognizant worldwide',
  'wipro',
  'hcl america',
  'hcl global systems',
  'hcl technologies',
  'tech mahindra americas',
  'tech mahindra',
  'ltimindtree',
  'larsen toubro infotech',
  'mindtree',
  'mphasis',
  'mphasis wyde',
  'hexaware technologies',
  'virtusa',
  'syntel',
  'atos syntel',
  'persistent systems',
  'cyient',
  'birlasoft',
  'zensar technologies',
  'coforge',
  'niit technologies',
  'ust global',
  'mastech digital',
  'mastech infotrellis',
  'synechron',
  'compunnel',
  'compunnel software group',
  'compunnel digital',
  'randstad',
  'randstad technologies',
  'randstad digital',
  'randstad sourceright',
  'randstad north america',
  'robert half',
  'teksystems',
  'insight global',
  'apex systems',
  'kelly services',
  'manpower',
  'manpowergroup',
  'experis',
  'experis us',
  'adecco',
  'akkodis',
  'modis',
  'kforce',
  'collabera',
  'pyramid consulting',
  'judge group',
  'the judge group',
  'brooksource',
  'aerotek',
  'actalent',
  'aston carter',
  'hays',
  'michael page',
  'pagegroup',
  'robertwalters',
  'robert walters',
  'spencer stuart',
  'korn ferry',
  'heidrick struggles',
  'russell reynolds',
  'eastridge workforce solutions',
  'staffigo technical services',
  'amensys',
  'vasanth',
  'vdart',
  'e solutions',
  'esolutions',
  'marlabs',
  'kpit technologies',
  'l t technology services',
  'tata technologies',
  'sonata software',
  'infogain',
  'xoriant',
  'cigniti technologies',
  'valuelabs',
  'smartworks',
  'itamerica',
  'tekorg',
  'populus group',
  'disys',
  'dexian',
  'signature consultants',
  'beacon hill staffing',
  'motion recruitment',
  'jobspring partners',
  'cybercoders',
  'mri network',
  'lhh',
  'lee hecht harrison',
  'allegis',
  'allegis group',
  'prounlimited',
  'magnit',
  'tapfin',
  'pontoon',
  'kellymitchell',
  'horizon staffing',
  'mphasis',
  'tavant technologies',
  'trianz',
  'kanbay',
  'igate',
  'quess',
  'teamlease',
  's3',
  'strategic staffing solutions',
  'yoh services',
  'day zimmermann',
  'volt workforce solutions',
  'aqura',
  'infostretch',
  'apexon',
  'brillio',
  'nagarro',
  'globallogic',
  'epam systems',
  'luxoft',
  'softserve',
  'endava',
  'ci t',
  'bairesdev',
  'turing',
  'crossover',
  'andela',
  'toptal',
  'upwork',
  'harvey nash',
  'nash squared',
  'capgemini',
  'capgemini america',
  'capgemini financial services',
  'tata elxsi',
  'genpact',
  'exlservice',
  'exl service',
  'wns north america',
  'wns global services',
  'sutherland global services',
  'maveric systems',
  'maveric nxt',
  'ntt data',
  'ntt data services',
  'ntt data americas',
  'kforce',
  'prokarma',
  'concentrix',
  'teleperformance',
  'alorica',
  'ttec',
  'scale ai', // already covered
]);

/**
 * Legal entity -> canonical brand alias map so subsidiaries/legal names of
 * already-covered direct employers are deduplicated accurately.
 */
const BRAND_LEGAL_ALIASES: Record<string, string> = {
  'pricewaterhousecoopers': 'pwc',
  'pwc us advisory': 'pwc',
  'pwc us tax': 'pwc',
  'the boston consulting group': 'bcg',
  'boston consulting group': 'bcg',
  'ernst young u s': 'ey',
  'ernst young': 'ey',
  'ernst and young': 'ey',
  'deloitte consulting': 'deloitte',
  'deloitte touchette': 'deloitte',
  'deloitte tax': 'deloitte',
  'deloitte touche': 'deloitte',
  'kpmg': 'kpmg',
  'oracle financial services software': 'oracle',
  'oracle america': 'oracle',
  'novartis institutes for biomedical research': 'novartis',
  'novartis pharmaceuticals': 'novartis',
  'merck sharp dohme': 'merck',
  'merck sharp and dohme': 'merck',
  'glaxosmithkline': 'gsk',
  'a t kearney': 'kearney',
  'bayer u s': 'bayer',
  'bayer healthcare': 'bayer',
  'bayer crop science': 'bayer',
  'amazon com services': 'amazon',
  'amazon web services': 'amazon',
  'amazon development center u s': 'amazon',
  'google': 'google',
  'meta platforms': 'meta',
  'apple': 'apple',
  'microsoft': 'microsoft',
  'international business machines': 'ibm',
  'jpmorgan chase': 'jpmorgan',
  'jp morgan chase': 'jpmorgan',
  'goldman sachs services': 'goldman sachs',
  'goldman sachs and': 'goldman sachs',
  'morgan stanley services group': 'morgan stanley',
  'bank of america': 'bank of america',
  'citibank': 'citigroup',
  'citigroup technology': 'citigroup',
  'wells fargo bank': 'wells fargo',
  'capital one services': 'capital one',
  'nvidia': 'nvidia',
  'intel': 'intel',
  'qualcomm technologies': 'qualcomm',
  'cisco systems': 'cisco',
  'salesforce com': 'salesforce',
  'adobe': 'adobe',
  'servicenow': 'servicenow',
  'walmart': 'walmart',
  'wal mart associates': 'walmart',
  'tesla': 'tesla',
  'uber technologies': 'uber',
  'airbnb': 'airbnb',
  'doordash': 'doordash',
  'bloomberg': 'bloomberg',
  'blackrock financial management': 'blackrock',
  'mckinsey and': 'mckinsey',
  'mckinsey': 'mckinsey',
  'bain and': 'bain',
  'accenture': 'accenture',
  'accenture federal services': 'accenture',
  'siemens': 'siemens',
  'siemens healthineers': 'siemens healthineers',
  'siemens medical solutions': 'siemens healthineers',
  'robert bosch': 'bosch',
  'boeing': 'boeing',
  'lockheed martin': 'lockheed martin',
  'raytheon': 'rtx',
  'rtx': 'rtx',
  'abbvie': 'abbvie',
  'abbott laboratories': 'abbott',
  'johnson johnson': 'johnson and johnson',
  'eli lilly and': 'eli lilly',
  'amgen': 'amgen',
  'gilead sciences': 'gilead sciences',
  'pfizer': 'pfizer',
  'bristol myers squibb': 'bristol myers squibb',
  'astrazeneca pharmaceuticals': 'astrazeneca',
  'sanofi us services': 'sanofi',
  'genentech': 'roche',
  'hoffmann la roche': 'roche',
};

const STAFFING_PATTERNS: RegExp[] = [
  /\b(staffing|recruiting|recruitment|headhunt(?:ing|er)|talent\s+acquisition|manpower|workforce\s+solutions?|temp(?:orary)?\s+agency|placement\s+services?|bodyshop|outsourcing|contract\s+staff|contingent\s+workforce|human\s+capital\s+solutions?)\b/i,
  /\b(it\s+consulting|software\s+consulting|consulting\s+services|tech(?:nology)?\s+consulting|staff\s+augmentation|resource\s+solutions?)\b/i,
  /\b(infotech|softech|technosoft|techsol|softsol|cybersoft|infosystems|compusoft|sysmind|mindlance|e-?solutions|american\s+unit|v-?soft|k-?force|t-?systems\s+staff)\b/i,
  /\b(solutions\s+llc|technologies\s+llc|consulting\s+llc|systems\s+llc|infotech\s+llc|services\s+llc)\b/i,
  /\b(independent\s+school\s+district|school\s+district|public\s+schools?|charter\s+schools?|unified\s+school|board\s+of\s+education|academy\s+of\s+charter|k-?12|elementary\s+school|high\s+school|middle\s+school)\b/i,
  /\b(church|diocese|parish|temple|mosque|synagogue|ministry|ministries|ymca|ywca)\b/i,
  /\b(dental|dentistry|orthodont|chiropract|veterinary|animal\s+hospital|pet\s+clinic|physical\s+therapy|rehab(?:ilitation)?\s+center|nursing\s+home|assisted\s+living|home\s+health|care\s+home|hospice)\b/i,
  /\b(law\s+offices?\s+of|attorneys?\s+at\s+law|cpa\s+firm|tax\s+services|accounting\s+services|restaurant|bakery|catering|pizza|grill|steakhouse|sushi|bistro|hotel\s+management|motel|cleaners|laundry|salon|spa)\b/i,
];

const NON_CORPORATE_ACADEMIC_PATTERN = /\b(university\s+of|state\s+university|college\s+of|community\s+college|institute\s+of\s+technology|polytechnic|medical\s+school|school\s+of\s+medicine|regents\s+of\s+the\s+university|trustees\s+of|board\s+of\s+regents|research\s+foundation\s+of)\b/i;

function isExcludedEmployer(rawName: string, normKey: string, baseKey: string): { excluded: boolean; reason: string | null } {
  if (!normKey || normKey.length < 2) return { excluded: true, reason: 'empty_key' };
  if (isKnownAggregatorOrSpamCompany(rawName)) return { excluded: true, reason: 'aggregator_blocklist' };
  if (STAFFING_AND_BODYSHOP_KEYS.has(normKey) || STAFFING_AND_BODYSHOP_KEYS.has(baseKey)) {
    return { excluded: true, reason: 'bodyshop_or_staffing_exact' };
  }
  for (const re of STAFFING_PATTERNS) {
    if (re.test(rawName)) return { excluded: true, reason: 'staffing_or_non_target_pattern' };
  }
  if (NON_CORPORATE_ACADEMIC_PATTERN.test(rawName)) {
    return { excluded: true, reason: 'academic_university' };
  }
  return { excluded: false, reason: null };
}

function titleCaseEmployer(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return cleaned;
  // Preserve mixed-case names from UK/NL/display sources; title-case ALL CAPS USCIS/DOL names.
  if (cleaned !== cleaned.toUpperCase()) return cleaned;
  const keepUpper = new Set([
    'LLC', 'LLP', 'LP', 'USA', 'US', 'UK', 'EU', 'NA', 'AG', 'NV', 'BV', 'SA', 'PLC', 'PBC',
    'IBM', 'AMD', 'SAP', 'BMW', 'CVS', 'UPS', 'DHL', 'AWS', 'GE', 'GM', 'HP', 'HPE', 'EY', 'KPMG', 'PWC', 'BCG',
    'RTX', 'BA', 'UBS', 'HSBC', 'ING', 'ABN', 'ASML', 'NXP', 'TSMC', 'ARM', 'ADP', 'AIG', 'AON', 'AXA', 'BD', 'BP',
    'CBRE', 'CDW', 'CF', 'CME', 'CSX', 'DK', 'DXC', 'EA', 'EOG', 'FIS', 'FMC', 'GXO', 'HCA', 'HD', 'IQVIA', 'ITW',
    'JLL', 'KLA', 'L3', 'LKQ', 'LPL', 'M&T', 'MGM', 'MSCI', 'NCR', 'NI', 'NRG', 'NVR', 'PPG', 'PPL', 'PTC', 'PVH',
    'RSM', 'S&P', 'SAIC', 'SE', 'SLB', 'SS&C', 'TD', 'TJX', 'TKO', 'TTM', 'UHG', 'UL', 'USAA', 'VFC', 'WEX', 'WPP', 'XPO', 'YUM',
  ]);
  const lowerWords = new Set(['of', 'the', 'and', 'for', 'in', 'at', 'by', 'to', 'on', 'de', 'van', 'der']);
  return cleaned
    .split(' ')
    .map((word, idx) => {
      const bare = word.replace(/[.,&()]/g, '');
      if (keepUpper.has(bare)) return word;
      if (idx > 0 && lowerWords.has(word.toLowerCase())) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function csvEscape(value: string | number | boolean | null | undefined): string {
  const str = value == null ? '' : String(value);
  return /[",\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
}

function canonicalLookupKeys(name: string): string[] {
  const keys = new Set<string>();
  const norm = normalizeEmployerName(name);
  if (norm) keys.add(norm);
  const base = normalizeEmployerBaseName(name);
  if (base) keys.add(base);
  if (norm && Object.hasOwn(CURATED_EMPLOYER_ALIASES, norm)) {
    keys.add(CURATED_EMPLOYER_ALIASES[norm]);
  }
  if (base && Object.hasOwn(CURATED_EMPLOYER_ALIASES, base)) {
    keys.add(CURATED_EMPLOYER_ALIASES[base]);
  }
  if (norm && Object.hasOwn(BRAND_LEGAL_ALIASES, norm)) {
    keys.add(BRAND_LEGAL_ALIASES[norm]);
  }
  if (base && Object.hasOwn(BRAND_LEGAL_ALIASES, base)) {
    keys.add(BRAND_LEGAL_ALIASES[base]);
  }
  return [...keys];
}

interface UnifiedSponsorEmployer {
  canonicalKey: string;
  displayName: string;
  rawNames: Set<string>;
  usFilings: number;
  usApprovals: number;
  ukLicensed: boolean;
  ukRating: string;
  nlLicensed: boolean;
  countries: Set<'US' | 'GB' | 'NL'>;
}

async function main() {
  console.log('[X2-1] Loading cached official visa registries...');
  const [
    h1b22Text,
    h1b23Text,
    dol24Text,
    dol25Text,
    dol26Text,
    ukCsvText,
    nlHtmlText,
    prodRaw,
    upstreamRaw,
  ] = await Promise.all([
    fs.readFile(path.join(VISA_DIR, 'h1b_datahubexport-2022.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'h1b_datahubexport-2023.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'dol', 'LCA_FY2024.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'dol', 'LCA_FY2025.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'dol', 'LCA_FY2026.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'uk-sponsors.csv'), 'utf8'),
    fs.readFile(path.join(VISA_DIR, 'nl-ind-sponsors.html'), 'utf8'),
    fs.readFile(path.join(X2_DIR, 'prod-companies.json'), 'utf8'),
    fs.readFile(path.join(X2_DIR, 'upstream-inventory.json'), 'utf8'),
  ]);

  console.log('[X2-1] Parsing registries (USCIS + DOL LCA + UK Home Office + NL IND)...');
  const uscisMerged = mergeUscisAggregates([parseUscisH1bCsv(h1b22Text), parseUscisH1bCsv(h1b23Text)]);
  const dolMaps = [
    parseDolLcaCsv(dol24Text),
    parseDolLcaCsv(dol25Text),
    parseDolLcaCsv(dol26Text),
  ];
  const usMap: Map<string, UscisEmployerAggregate> = mergeUscisWithDol(uscisMerged, dolMaps);
  const ukMap = parseUkSponsorCsv(ukCsvText);
  const nlMap = parseNlIndHtml(nlHtmlText);

  console.log(`[X2-1] Parsed registries: US=${usMap.size}, UK=${ukMap.size}, NL=${nlMap.size}`);

  const prodCompanies = JSON.parse(prodRaw) as ProdCompany[];
  const upstream = JSON.parse(upstreamRaw) as UpstreamInventory;

  // Build existing company lookup by normalized & base name keys
  const existingByKey = new Map<string, {
    prodNames: Set<string>;
    prodActiveJobs: number;
    upstreamActive: boolean;
    upstreamOpenJobs: number;
    upstreamConnectors: Set<string>;
    boards: UpstreamBoard[];
    blocked: boolean;
  }>();

  function touchExisting(key: string) {
    let entry = existingByKey.get(key);
    if (!entry) {
      entry = {
        prodNames: new Set(),
        prodActiveJobs: 0,
        upstreamActive: false,
        upstreamOpenJobs: 0,
        upstreamConnectors: new Set(),
        boards: [],
        blocked: false,
      };
      existingByKey.set(key, entry);
    }
    return entry;
  }

  for (const c of prodCompanies) {
    for (const k of canonicalLookupKeys(c.name)) {
      const e = touchExisting(k);
      e.prodNames.add(c.name);
      e.prodActiveJobs = Math.max(e.prodActiveJobs, c.active_jobs);
    }
  }
  for (const c of upstream.companies) {
    for (const k of canonicalLookupKeys(c.name)) {
      const e = touchExisting(k);
      if (c.is_active) e.upstreamActive = true;
      e.upstreamOpenJobs = Math.max(e.upstreamOpenJobs, c.open_jobs);
      e.upstreamConnectors.add(c.connector_type);
    }
  }
  for (const b of upstream.ats_boards) {
    const label = b.company_name || b.token;
    for (const k of canonicalLookupKeys(label)) {
      const e = touchExisting(k);
      e.boards.push(b);
      if (b.status === 'blocked') e.blocked = true;
    }
  }

  // Merge US + UK + NL sponsors into unified employer entities by base key
  const unified = new Map<string, UnifiedSponsorEmployer>();
  function resolveCanonKey(rawKey: string, sampleName: string): string {
    const base = normalizeEmployerBaseName(sampleName) || rawKey;
    if (Object.hasOwn(BRAND_LEGAL_ALIASES, base)) return BRAND_LEGAL_ALIASES[base];
    if (Object.hasOwn(BRAND_LEGAL_ALIASES, rawKey)) return BRAND_LEGAL_ALIASES[rawKey];
    if (Object.hasOwn(CURATED_EMPLOYER_ALIASES, base)) return CURATED_EMPLOYER_ALIASES[base];
    if (Object.hasOwn(CURATED_EMPLOYER_ALIASES, rawKey)) return CURATED_EMPLOYER_ALIASES[rawKey];
    return base;
  }

  function getOrCreate(rawKey: string, sampleName: string): UnifiedSponsorEmployer {
    const canon = resolveCanonKey(rawKey, sampleName);
    let rec = unified.get(canon);
    if (!rec) {
      rec = {
        canonicalKey: canon,
        displayName: titleCaseEmployer(sampleName),
        rawNames: new Set(),
        usFilings: 0,
        usApprovals: 0,
        ukLicensed: false,
        ukRating: '',
        nlLicensed: false,
        countries: new Set(),
      };
      unified.set(canon, rec);
    }
    rec.rawNames.add(sampleName);
    return rec;
  }

  for (const [k, agg] of usMap) {
    const sample = agg.rawNames[0] || k;
    const rec = getOrCreate(k, sample);
    rec.usFilings += agg.filings;
    rec.usApprovals += agg.initialApprovals + agg.continuingApprovals;
    rec.countries.add('US');
    // Prefer shorter clean brand name
    const candidate = titleCaseEmployer(sample);
    if (candidate.length < rec.displayName.length && candidate.length >= 3) {
      rec.displayName = candidate;
    }
  }

  for (const [k, agg] of ukMap) {
    const sample = agg.rawNames[0] || k;
    const canon = resolveCanonKey(k, sample);
    // Attach UK license to existing US/unified record, or create standalone UK record
    const rec = unified.get(canon) ?? getOrCreate(k, sample);
    rec.ukLicensed = true;
    rec.ukRating = agg.licenseRating || rec.ukRating;
    rec.countries.add('GB');
    // UK Home Office names are mixed-case; prefer clean mixed-case over ALL CAPS
    if (sample !== sample.toUpperCase() && rec.displayName === rec.displayName.toUpperCase()) {
      rec.displayName = sample.trim();
    }
  }

  for (const [k, agg] of nlMap) {
    const sample = agg.rawNames[0] || k;
    const canon = resolveCanonKey(k, sample);
    const rec = unified.get(canon) ?? getOrCreate(k, sample);
    rec.nlLicensed = true;
    rec.countries.add('NL');
  }

  console.log(`[X2-1] Unified unique sponsor employer entities: ${unified.size}`);

  // Score, filter (D8), and partition into:
  //   1) gap employers (missing or < 5 active jobs)
  //   2) covered employers (already active >= 5 jobs -> evaluate for ats_boards tier promotion)
  const excludeCounts: Record<string, number> = {};
  interface ScoredEmployer {
    canonicalKey: string;
    displayName: string;
    countries: string;
    countryCount: number;
    usApprovals: number;
    usFilings: number;
    ukLicensed: boolean;
    nlLicensed: boolean;
    sponsorScore: number;
    existingStatus: 'missing' | 'zero_jobs' | 'under_covered' | 'covered';
    existingActiveJobs: number;
    existingConnectors: string;
    sampleRawName: string;
  }

  const gapEmployers: ScoredEmployer[] = [];
  let coveredCount = 0;
  let blockedSkipped = 0;

  // Track best sponsor metrics for every existing active board
  const boardSponsorBoost = new Map<string, {
    board: UpstreamBoard;
    sponsorScore: number;
    usApprovals: number;
    countries: string;
    matchedEmployer: string;
  }>();

  for (const rec of unified.values()) {
    const anyRaw = [...rec.rawNames][0] || rec.displayName;
    const norm = normalizeEmployerName(anyRaw);
    const base = normalizeEmployerBaseName(anyRaw);
    const excl = isExcludedEmployer(rec.displayName, norm, base);
    if (excl.excluded) {
      excludeCounts[excl.reason || 'other'] = (excludeCounts[excl.reason || 'other'] ?? 0) + 1;
      continue;
    }

    // Also check all raw names against staffing/school patterns
    let rawExcluded = false;
    for (const rn of rec.rawNames) {
      const ex2 = isExcludedEmployer(rn, normalizeEmployerName(rn), normalizeEmployerBaseName(rn));
      if (ex2.excluded) {
        excludeCounts[ex2.reason || 'other'] = (excludeCounts[ex2.reason || 'other'] ?? 0) + 1;
        rawExcluded = true;
        break;
      }
    }
    if (rawExcluded) continue;

    // Require meaningful signal: either US filings >= 5, OR multi-country (UK+NL), OR UK+US, OR NL+US
    const countryCount = rec.countries.size;
    if (rec.usFilings < 5 && countryCount < 2) {
      continue;
    }

    // Composite Sponsor Priority Score:
    //   Base = log10(1 + usFilings * 2 + usApprovals) * 30
    //   Multi-region multiplier (rewards true multinational direct employers across NA + EU):
    //     1 country: 1.0x, 2 countries (e.g. US+GB or GB+NL): 1.45x, 3 countries (US+GB+NL): 1.85x
    const volumeSignal = Math.log10(1 + rec.usFilings * 1.5 + rec.usApprovals) * 30
      + (rec.ukLicensed ? 18 : 0)
      + (rec.nlLicensed ? 14 : 0);
    const multiRegionMult = countryCount >= 3 ? 1.85 : countryCount === 2 ? 1.45 : 1.0;
    const sponsorScore = Number((volumeSignal * multiRegionMult).toFixed(2));
    const countriesStr = [...rec.countries].sort().join(',');

    // Lookup existing coverage
    const lookupKeys = new Set([rec.canonicalKey, ...canonicalLookupKeys(rec.displayName)]);
    let bestExisting: ReturnType<typeof touchExisting> | null = null;
    for (const k of lookupKeys) {
      const hit = existingByKey.get(k);
      if (hit) {
        if (!bestExisting || hit.prodActiveJobs > bestExisting.prodActiveJobs || hit.boards.length > bestExisting.boards.length) {
          bestExisting = hit;
        }
      }
    }

    if (bestExisting?.blocked) {
      blockedSkipped += 1;
      continue;
    }

    // Record board tier promotion eligibility for existing active boards
    if (bestExisting && bestExisting.boards.length > 0) {
      for (const b of bestExisting.boards) {
        if (b.status !== 'active') continue;
        const bKey = `${b.vendor}:${b.token}`;
        const prev = boardSponsorBoost.get(bKey);
        if (!prev || sponsorScore > prev.sponsorScore) {
          boardSponsorBoost.set(bKey, {
            board: b,
            sponsorScore,
            usApprovals: rec.usApprovals,
            countries: countriesStr,
            matchedEmployer: rec.displayName,
          });
        }
      }
    }

    const activeJobs = Math.max(bestExisting?.prodActiveJobs ?? 0, bestExisting?.upstreamOpenJobs ?? 0);
    const existingStatus: ScoredEmployer['existingStatus'] = !bestExisting
      ? 'missing'
      : activeJobs === 0
        ? 'zero_jobs'
        : activeJobs < 10 && !bestExisting.upstreamActive
          ? 'under_covered'
          : 'covered';

    if (existingStatus === 'covered') {
      coveredCount += 1;
      continue;
    }

    gapEmployers.push({
      canonicalKey: rec.canonicalKey,
      displayName: rec.displayName,
      countries: countriesStr,
      countryCount,
      usApprovals: rec.usApprovals,
      usFilings: rec.usFilings,
      ukLicensed: rec.ukLicensed,
      nlLicensed: rec.nlLicensed,
      sponsorScore,
      existingStatus,
      existingActiveJobs: activeJobs,
      existingConnectors: bestExisting ? [...bestExisting.upstreamConnectors].join('|') : '',
      sampleRawName: anyRaw,
    });
  }

  // Sort gap employers by sponsorScore desc, usFilings desc, canonicalKey asc
  gapEmployers.sort((a, b) =>
    b.sponsorScore - a.sponsorScore
    || b.usFilings - a.usFilings
    || b.countryCount - a.countryCount
    || a.canonicalKey.localeCompare(b.canonicalKey),
  );

  const top2000 = gapEmployers.slice(0, 2000);

  // Build S/A tier promotion list for existing active ats_boards
  // Rules (keeping fleet capacity well inside X1 1,600+ boards/min budget):
  //   - Promote to S (243s): high sponsor (usApprovals >= 100 or multi-country >= 2 with usApprovals >= 30) AND posting_count >= 120
  //   - Promote to A (378s): strong sponsor (usApprovals >= 25 or multi-country >= 2) AND posting_count >= 25 AND currently in B/C
  const promotions: Array<{
    board_id: string;
    vendor: string;
    token: string;
    company_name: string;
    current_tier: string;
    recommended_tier: string;
    posting_count: number;
    us_approvals: number;
    countries: string;
    sponsor_score: number;
  }> = [];

  const tierRank: Record<string, number> = { S: 4, A: 3, B: 2, C: 1 };
  for (const item of boardSponsorBoost.values()) {
    const b = item.board;
    const countryCnt = item.countries.split(',').filter(Boolean).length;
    let recTier: 'S' | 'A' | null = null;
    if ((item.usApprovals >= 100 || (countryCnt >= 2 && item.usApprovals >= 30)) && b.posting_count >= 120) {
      recTier = 'S';
    } else if ((item.usApprovals >= 25 || countryCnt >= 2) && b.posting_count >= 25) {
      recTier = 'A';
    }
    if (recTier && (tierRank[recTier] > (tierRank[b.tier] ?? 0))) {
      promotions.push({
        board_id: b.id,
        vendor: b.vendor,
        token: b.token,
        company_name: b.company_name || item.matchedEmployer,
        current_tier: b.tier,
        recommended_tier: recTier,
        posting_count: b.posting_count,
        us_approvals: item.usApprovals,
        countries: item.countries,
        sponsor_score: item.sponsorScore,
      });
    }
  }
  promotions.sort((a, b) =>
    (tierRank[b.recommended_tier] - tierRank[a.recommended_tier])
    || b.sponsor_score - a.sponsor_score
    || b.posting_count - a.posting_count,
  );

  await fs.mkdir(X2_DIR, { recursive: true });

  // Write Top 2000 CSV & JSON
  const gapHeader = [
    'rank', 'canonical_key', 'display_name', 'countries', 'country_count',
    'us_filings', 'us_approvals', 'uk_licensed', 'nl_licensed', 'sponsor_score',
    'existing_status', 'existing_active_jobs', 'existing_connectors', 'sample_raw_name',
  ];
  const gapCsv = [
    gapHeader.join(','),
    ...top2000.map((row, idx) => [
      idx + 1, row.canonicalKey, row.displayName, row.countries, row.countryCount,
      row.usFilings, row.usApprovals, row.ukLicensed, row.nlLicensed, row.sponsorScore,
      row.existingStatus, row.existingActiveJobs, row.existingConnectors, row.sampleRawName,
    ].map(csvEscape).join(',')),
  ].join('\n');

  await Promise.all([
    fs.writeFile(path.join(X2_DIR, 'x2-1-top2000-gap-employers.csv'), `${gapCsv}\n`, 'utf8'),
    fs.writeFile(path.join(X2_DIR, 'x2-1-top2000-gap-employers.json'), JSON.stringify(top2000, null, 2), 'utf8'),
  ]);

  // Write Tier Promotions CSV & JSON
  const promoHeader = [
    'board_id', 'vendor', 'token', 'company_name', 'current_tier', 'recommended_tier',
    'posting_count', 'us_approvals', 'countries', 'sponsor_score',
  ];
  const promoCsv = [
    promoHeader.join(','),
    ...promotions.map((p) => [
      p.board_id, p.vendor, p.token, p.company_name, p.current_tier, p.recommended_tier,
      p.posting_count, p.us_approvals, p.countries, p.sponsor_score,
    ].map(csvEscape).join(',')),
  ].join('\n');

  await Promise.all([
    fs.writeFile(path.join(X2_DIR, 'x2-1-tier-promotions.csv'), `${promoCsv}\n`, 'utf8'),
    fs.writeFile(path.join(X2_DIR, 'x2-1-tier-promotions.json'), JSON.stringify(promotions, null, 2), 'utf8'),
  ]);

  const summary = {
    generatedAt: new Date().toISOString(),
    registries: {
      usEmployers: usMap.size,
      ukSponsors: ukMap.size,
      nlSponsors: nlMap.size,
      unifiedUnique: unified.size,
    },
    excludedByD8AndNonCorporate: excludeCounts,
    blockedSkipped,
    alreadyCoveredDirectEmployers: coveredCount,
    totalGapQualified: gapEmployers.length,
    top2000Breakdown: {
      triCountryUsGbNl: top2000.filter((x) => x.countryCount === 3).length,
      dualCountry: top2000.filter((x) => x.countryCount === 2).length,
      singleCountryUsHighVolume: top2000.filter((x) => x.countryCount === 1).length,
      withUkLicense: top2000.filter((x) => x.ukLicensed).length,
      withNlLicense: top2000.filter((x) => x.nlLicensed).length,
      missingCompletely: top2000.filter((x) => x.existingStatus === 'missing').length,
      zeroJobsOrUnderCovered: top2000.filter((x) => x.existingStatus !== 'missing').length,
    },
    tierPromotions: {
      total: promotions.length,
      toS: promotions.filter((p) => p.recommended_tier === 'S').length,
      toA: promotions.filter((p) => p.recommended_tier === 'A').length,
      sampleTop15: promotions.slice(0, 15).map((p) => `${p.vendor}:${p.token} (${p.company_name}) ${p.current_tier}->${p.recommended_tier} jobs=${p.posting_count} us=${p.us_approvals} [${p.countries}]`),
    },
    sampleTop40GapEmployers: top2000.slice(0, 40).map((x, idx) =>
      `#${idx + 1} ${x.displayName} [${x.countries}] filings=${x.usFilings} appr=${x.usApprovals} score=${x.sponsorScore} (${x.existingStatus})`,
    ),
  };

  await fs.writeFile(path.join(X2_DIR, 'x2-1-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
