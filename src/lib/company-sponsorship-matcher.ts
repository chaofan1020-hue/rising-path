export type SponsorshipProgram = 'us_h1b' | 'uk_skilled_worker' | 'ca_lmia';
export type SponsorshipMatchConfidence = 'exact' | 'normalized' | 'manual';

export interface CompanyRef {
  id: number;
  name: string;
}

export interface UscisEmployerAggregate {
  key: string;
  initialApprovals: number;
  initialDenials: number;
  continuingApprovals: number;
  continuingDenials: number;
  filings: number;
  approvalRate: number | null;
  fiscalYears: string[];
  rawNames: string[];
}

export interface UkSponsorAggregate {
  key: string;
  licenseRating: string;
  rawNames: string[];
}

export interface CompanySponsorshipRecordInput {
  company_id: number;
  country_code: 'US' | 'GB';
  program: SponsorshipProgram;
  status: 'verified';
  filings_3yr: number;
  initial_approvals_3yr: number;
  continuing_approvals_3yr: number;
  approval_rate: number | null;
  license_rating: string | null;
  fiscal_years: string[];
  matched_employer_names: string[];
  match_confidence: SponsorshipMatchConfidence;
  source_name: string;
  source_url: string;
}

const LEGAL_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'llc',
  'llp',
  'lp',
  'ltd',
  'limited',
  'plc',
  'co',
  'company',
  'na',
  'gmbh',
  'ag',
  'sa',
  'bv',
  'nv',
  'pty',
  'pte',
  'ulc',
  'pc',
  'pa',
]);

const MULTI_WORD_LEGAL_SUFFIXES: ReadonlyArray<readonly string[]> = [
  ['l', 'l', 'c'],
  ['l', 'l', 'p'],
  ['n', 'a'],
];

const BASE_TRAILING_TOKENS = new Set([
  'usa',
  'us',
  'uk',
  'holdings',
  'group',
]);

const BASE_TRAILING_PAIRS: ReadonlyArray<readonly string[]> = [
  ['u', 's', 'a'],
  ['u', 's'],
  ['u', 'k'],
  ['north', 'america'],
];

const GENERIC_SINGLE_TOKENS = new Set([
  'bank',
  'capital',
  'consulting',
  'digital',
  'energy',
  'global',
  'health',
  'media',
  'network',
  'partners',
  'retail',
  'security',
  'software',
  'systems',
  'tech',
  'ventures',
  'labs',
  'one',
  'box',
  'ion',
  'arc',
  'ai',
  'cloud',
  'data',
  'finance',
  'solutions',
  'services',
]);

const SUBSIDIARY_SUFFIXES = new Set([
  'america',
  'services',
  'technologies',
  'technology',
  'systems',
  'solutions',
  'laboratories',
  'labs',
  'financial',
  'bank',
  'securities',
  'digital',
  'software',
  'semiconductor',
  'pharmaceuticals',
  'international',
  'global',
]);

export const CURATED_EMPLOYER_ALIASES: Record<string, string> = {
  'meta platforms': 'meta',
  'amazon com services': 'amazon',
  'amazon web services': 'amazon',
  'jpmorgan chase bank': 'jpmorgan chase',
  'jp morgan chase': 'jpmorgan chase',
  'jp morgan chase bank': 'jpmorgan chase',
  'goldman sachs and co': 'goldman sachs',
  'goldman sachs and': 'goldman sachs',
  'goldman sachs services': 'goldman sachs',
  'morgan stanley and co': 'morgan stanley',
  'morgan stanley and': 'morgan stanley',
  'morgan stanley services': 'morgan stanley',
  google: 'google',
  microsoft: 'microsoft',
  apple: 'apple',
  nvidia: 'nvidia',
  'salesforce com': 'salesforce',
  salesforce: 'salesforce',
  'uber technologies': 'uber',
  'deloitte consulting': 'deloitte',
  'deloitte and touche': 'deloitte',
  'deloitte and': 'deloitte',
  'ernst and young': 'ey',
  pricewaterhousecoopers: 'pwc',
  kpmg: 'kpmg',
  'bank of america': 'bank of america',
  citi: 'citigroup',
  citibank: 'citigroup',
  'citigroup global markets': 'citigroup',
  'citigroup technology': 'citigroup',
  citicorp: 'citigroup',
  'oracle america': 'oracle',
  'robert bosch': 'bosch',
  'wells fargo bank': 'wells fargo',
  'wells fargo securities': 'wells fargo',
  'wells fargo clearing services': 'wells fargo',
  'capital one services': 'capital one',
  'capital one bank': 'capital one',
  'capital one financial': 'capital one',
  'state street bank and trust': 'state street',
  'state street bank': 'state street',
  'abbott laboratories': 'abbott',
  'abbott diabetes care': 'abbott',
  'abbott vascular': 'abbott',
  'td bank': 'td bank',
  'td securities': 'td bank',
  'johnson and johnson services': 'johnson and johnson',
  'janssen research and development': 'johnson and johnson',
  'janssen pharmaceuticals': 'johnson and johnson',
  ethicon: 'johnson and johnson',
  'hitachi america': 'hitachi',
  'hitachi vantara': 'hitachi',
  'hitachi digital services': 'hitachi',
  'hitachi energy': 'hitachi',
  'laboratory corporation of america': 'labcorp',
  'labcorp early development laboratories': 'labcorp',
  'cisco systems': 'cisco',
  intel: 'intel',
  'qualcomm technologies': 'qualcomm',
  'sap america': 'sap',
  'sap labs': 'sap',
  'adobe systems': 'adobe',
  'visa u s a': 'visa',
  'visa technology and operations': 'visa',
  'visa usa': 'visa',
  'mastercard international': 'mastercard',
  'mastercard technologies': 'mastercard',
  fmr: 'fidelity',
  'fidelity management and research': 'fidelity',
  'fidelity technology group': 'fidelity',
  'charles schwab and co': 'charles schwab',
  'charles schwab and': 'charles schwab',
  'bank of new york mellon': 'bny',
  'bny mellon': 'bny',
  'blackrock financial management': 'blackrock',
  'blackrock institutional trust': 'blackrock',
  pfizer: 'pfizer',
  'merck sharp and dohme': 'merck',
  'eli lilly and': 'eli lilly',
  'novartis pharmaceuticals': 'novartis',
  'novartis institutes for biomedical research': 'novartis',
  genentech: 'roche',
  'sanofi us services': 'sanofi',
  'siemens industry': 'siemens',
  'siemens healthineers': 'siemens',
  'siemens digital industries software': 'siemens',
  'honeywell international': 'honeywell',
  'ford motor': 'ford',
  'general motors': 'general motors',
  target: 'target',
  'comcast cable communications': 'comcast',
  'verizon wireless': 'verizon',
  'cellco partnership': 'verizon',
  'verizon corporate resources': 'verizon',
  'at and t services': 'at and t',
  'att services': 'at and t',
  't mobile usa': 't mobile',
  servicenow: 'servicenow',
  workday: 'workday',
  doordash: 'doordash',
  airbnb: 'airbnb',
  coinbase: 'coinbase',
  'robinhood markets': 'robinhood',
  linkedin: 'linkedin',
  intuit: 'intuit',
  autodesk: 'autodesk',
  vmware: 'vmware',
  broadcom: 'broadcom',
  'texas instruments': 'texas instruments',
  'applied materials': 'applied materials',
  'lam research': 'lam research',
  synopsys: 'synopsys',
  'cadence design systems': 'cadence',
  'marvell semiconductor': 'marvell',
  'western digital technologies': 'western digital',
  'seagate technology': 'seagate',
  hp: 'hp',
  'hewlett packard': 'hp',
  'dell usa': 'dell technologies',
  'dell products': 'dell technologies',
  'dell technologies': 'dell technologies',
  'advanced micro devices': 'amd',
  'barclays services': 'barclays',
  'barclays capital': 'barclays',
  'barclays bank': 'barclays',
  'ubs business solutions': 'ubs',
  'ubs financial services': 'ubs',
  'ubs securities': 'ubs',
  'deutsche bank securities': 'deutsche bank',
  'db usa core': 'deutsche bank',
  'hsbc technology and services': 'hsbc',
  'hsbc bank usa': 'hsbc',
  'american express travel related services': 'american express',
  'discover products': 'discover',
  'mckinsey and': 'mckinsey',
  'boston consulting': 'bcg',
  'bain and': 'bain',
  'accenture federal services': 'accenture',
  'cognizant technology solutions': 'cognizant',
  'tata consultancy services': 'tata consultancy services',
  infosys: 'infosys',
  wipro: 'wipro',
  'capgemini america': 'capgemini',
  walmart: 'walmart',
  'wal mart associates': 'walmart',
  'wal mart stores': 'walmart',
  paypal: 'paypal',
  block: 'block',
  stripe: 'stripe',
  databricks: 'databricks',
  snowflake: 'snowflake',
  bytedance: 'bytedance',
  tiktok: 'tiktok',
};

function decodeBasicText(raw: string): string {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/&amp;/gi, '&')
    .replace(/&apos;|&#39;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&nbsp;/gi, ' ')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.,/\\()'"`\-:;!?*+~@#$%^{}\[\]|<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function endsWithTokens(tokens: string[], suffix: readonly string[]): boolean {
  if (tokens.length <= suffix.length) return false;
  const offset = tokens.length - suffix.length;
  for (let i = 0; i < suffix.length; i++) {
    if (tokens[offset + i] !== suffix[i]) return false;
  }
  return true;
}

function stripSuffixTokens(tokens: string[], suffixSet: Set<string>, multiWord: ReadonlyArray<readonly string[]>): string[] {
  const out = [...tokens];
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (const pair of multiWord) {
      if (endsWithTokens(out, pair)) {
        out.splice(out.length - pair.length, pair.length);
        changed = true;
        break;
      }
    }
    if (changed) continue;
    const last = out[out.length - 1];
    if (out.length > 1 && suffixSet.has(last)) {
      out.pop();
      changed = true;
    }
  }
  return out;
}

export function normalizeEmployerName(raw: string): string {
  const cleaned = decodeBasicText(raw);
  if (!cleaned) return '';
  const tokens = cleaned.split(' ').filter(Boolean);
  const stripped = stripSuffixTokens(tokens, LEGAL_SUFFIXES, MULTI_WORD_LEGAL_SUFFIXES);
  return stripped.join(' ');
}

export function isGenericSingleToken(key: string): boolean {
  const trimmed = key.trim().toLowerCase();
  if (!trimmed || trimmed.includes(' ')) return false;
  return GENERIC_SINGLE_TOKENS.has(trimmed);
}

export function normalizeEmployerBaseName(raw: string): string {
  const norm = normalizeEmployerName(raw);
  if (!norm) return '';
  const tokens = norm.split(' ').filter(Boolean);
  const stripped = stripSuffixTokens(tokens, BASE_TRAILING_TOKENS, BASE_TRAILING_PAIRS);
  const candidate = stripped.join(' ');
  if (candidate.length < 4 || isGenericSingleToken(candidate)) {
    return norm;
  }
  return candidate;
}

function resolveAlias(key: string): string {
  return Object.hasOwn(CURATED_EMPLOYER_ALIASES, key) ? CURATED_EMPLOYER_ALIASES[key] : key;
}

function resolveEmployerCanonicalKey(raw: string, useBase = false): string {
  const key = useBase ? normalizeEmployerBaseName(raw) : normalizeEmployerName(raw);
  if (!key) return '';
  return resolveAlias(key);
}

/**
 * RFC 4180 compliant single-line CSV parser supporting quoted commas and escaped quotes ("").
 */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

function splitCsvRows(csvText: string): string[] {
  const rows: string[] = [];
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  let start = 0;
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && i + 1 < text.length && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (i > start) {
        rows.push(text.slice(start, i));
      }
      if (ch === '\r' && i + 1 < text.length && text[i + 1] === '\n') {
        i++;
      }
      start = i + 1;
    }
  }
  if (start < text.length) {
    const tail = text.slice(start);
    if (tail.trim()) rows.push(tail);
  }
  return rows;
}

function parseIntCell(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,\s]/g, '').trim();
  if (!cleaned) return 0;
  const n = Number.parseInt(cleaned, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function findColumnIndex(headers: string[], candidates: RegExp[]): number {
  for (const re of candidates) {
    const idx = headers.findIndex((h) => re.test(h.trim()));
    if (idx >= 0) return idx;
  }
  return -1;
}

export function parseUscisH1bCsv(csvText: string): Map<string, UscisEmployerAggregate> {
  const result = new Map<string, UscisEmployerAggregate>();
  const lines = splitCsvRows(csvText);
  if (lines.length < 2) return result;

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const fiscalYearIdx = findColumnIndex(headers, [/^fiscal\s*year$/i, /^fy$/i]);
  const employerIdx = findColumnIndex(headers, [/^employer(?:\s*\(?petitioner\)?\s*name)?$/i, /^employer$/i]);
  const initAppIdx = findColumnIndex(headers, [/^initial\s*approvals?$/i]);
  const initDenIdx = findColumnIndex(headers, [/^initial\s*denials?$/i]);
  const contAppIdx = findColumnIndex(headers, [/^continuing\s*approvals?$/i]);
  const contDenIdx = findColumnIndex(headers, [/^continuing\s*denials?$/i]);

  if (employerIdx < 0 || initAppIdx < 0 || contAppIdx < 0) {
    throw new Error(`USCIS CSV missing required headers. Found: ${headers.join(', ')}`);
  }

  interface Bucket {
    initialApprovals: number;
    initialDenials: number;
    continuingApprovals: number;
    continuingDenials: number;
    fiscalYears: Set<string>;
    rawNames: Set<string>;
  }
  const buckets = new Map<string, Bucket>();

  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const rawEmployer = (row[employerIdx] ?? '').trim();
    if (!rawEmployer) continue;

    const key = resolveEmployerCanonicalKey(rawEmployer, false);
    if (!key) continue;

    const fy = fiscalYearIdx >= 0 ? (row[fiscalYearIdx] ?? '').trim() : '';
    const initApp = parseIntCell(row[initAppIdx]);
    const initDen = initDenIdx >= 0 ? parseIntCell(row[initDenIdx]) : 0;
    const contApp = parseIntCell(row[contAppIdx]);
    const contDen = contDenIdx >= 0 ? parseIntCell(row[contDenIdx]) : 0;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        initialApprovals: 0,
        initialDenials: 0,
        continuingApprovals: 0,
        continuingDenials: 0,
        fiscalYears: new Set<string>(),
        rawNames: new Set<string>(),
      };
      buckets.set(key, bucket);
    }
    bucket.initialApprovals += initApp;
    bucket.initialDenials += initDen;
    bucket.continuingApprovals += contApp;
    bucket.continuingDenials += contDen;
    if (fy) bucket.fiscalYears.add(fy);
    if (bucket.rawNames.size < 10) bucket.rawNames.add(rawEmployer);
  }

  for (const [key, b] of buckets.entries()) {
    const filings = b.initialApprovals + b.continuingApprovals;
    const totalDecisions = filings + b.initialDenials + b.continuingDenials;
    result.set(key, {
      key,
      initialApprovals: b.initialApprovals,
      initialDenials: b.initialDenials,
      continuingApprovals: b.continuingApprovals,
      continuingDenials: b.continuingDenials,
      filings,
      approvalRate: totalDecisions > 0 ? Number((filings / totalDecisions).toFixed(4)) : null,
      fiscalYears: [...b.fiscalYears].sort(),
      rawNames: [...b.rawNames],
    });
  }

  return result;
}

export function mergeUscisAggregates(maps: ReadonlyArray<Map<string, UscisEmployerAggregate>>): Map<string, UscisEmployerAggregate> {
  const merged = new Map<string, UscisEmployerAggregate>();
  for (const map of maps) {
    for (const [key, item] of map.entries()) {
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, {
          ...item,
          fiscalYears: [...item.fiscalYears],
          rawNames: [...item.rawNames],
        });
        continue;
      }
      existing.initialApprovals += item.initialApprovals;
      existing.initialDenials += item.initialDenials;
      existing.continuingApprovals += item.continuingApprovals;
      existing.continuingDenials += item.continuingDenials;
      existing.filings = existing.initialApprovals + existing.continuingApprovals;
      const total = existing.filings + existing.initialDenials + existing.continuingDenials;
      existing.approvalRate = total > 0 ? Number((existing.filings / total).toFixed(4)) : null;
      existing.fiscalYears = [...new Set([...existing.fiscalYears, ...item.fiscalYears])].sort();
      const rawSet = new Set(existing.rawNames);
      for (const r of item.rawNames) {
        if (rawSet.size >= 10) break;
        rawSet.add(r);
      }
      existing.rawNames = [...rawSet];
    }
  }
  return merged;
}

function normalizeUkRating(raw: string): string {
  const trimmed = raw.trim();
  if (/A\s*\(\s*Premium\s*\)/i.test(trimmed)) return 'A (Premium)';
  if (/\bA\b[\s-]*rating/i.test(trimmed)) return 'A rating';
  if (/\bB\b[\s-]*rating/i.test(trimmed)) return 'B rating';
  return trimmed || 'Licensed';
}

export function parseUkSponsorCsv(csvText: string): Map<string, UkSponsorAggregate> {
  const result = new Map<string, UkSponsorAggregate>();
  const lines = splitCsvRows(csvText);
  if (lines.length < 2) return result;

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const orgIdx = findColumnIndex(headers, [/^organisation\s*name$/i, /^organization\s*name$/i]);
  const ratingIdx = findColumnIndex(headers, [/^type\s*&\s*rating$/i, /^rating$/i]);
  const routeIdx = findColumnIndex(headers, [/^route$/i]);

  if (orgIdx < 0 || routeIdx < 0) {
    throw new Error(`UK Sponsor CSV missing required headers. Found: ${headers.join(', ')}`);
  }

  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const route = (row[routeIdx] ?? '').trim();
    if (!/skilled\s+worker/i.test(route)) continue;

    const rawOrg = (row[orgIdx] ?? '').trim();
    if (!rawOrg) continue;

    const key = resolveEmployerCanonicalKey(rawOrg, false);
    if (!key) continue;

    const rating = normalizeUkRating(ratingIdx >= 0 ? (row[ratingIdx] ?? '') : '');
    const existing = result.get(key);
    if (!existing) {
      result.set(key, {
        key,
        licenseRating: rating,
        rawNames: [rawOrg],
      });
      continue;
    }

    if (rating === 'A (Premium)' && existing.licenseRating !== 'A (Premium)') {
      existing.licenseRating = 'A (Premium)';
    } else if (rating === 'A rating' && existing.licenseRating !== 'A (Premium)' && existing.licenseRating !== 'A rating') {
      existing.licenseRating = 'A rating';
    }
    if (existing.rawNames.length < 10 && !existing.rawNames.includes(rawOrg)) {
      existing.rawNames.push(rawOrg);
    }
  }

  return result;
}

function stripSubsidiaryCore(raw: string): string {
  const base = resolveEmployerCanonicalKey(raw, true);
  if (!base) return '';
  const tokens = base.split(' ').filter(Boolean);
  const stripped = stripSuffixTokens(tokens, SUBSIDIARY_SUFFIXES, []);
  const candidate = stripped.join(' ');
  if (candidate === base) return '';
  if ((candidate.length >= 6 || candidate.includes(' ')) && !isGenericSingleToken(candidate)) {
    return resolveAlias(candidate);
  }
  return '';
}

interface LookupIndexes<T extends { key: string; rawNames: string[] }> {
  byRawExact: Map<string, T>;
  byNorm: Map<string, T>;
  byBase: Map<string, T>;
  bySubsidiaryBase: Map<string, T>;
}

function buildLookupIndexes<T extends { key: string; rawNames: string[] }>(sourceMap: Map<string, T>): LookupIndexes<T> {
  const byRawExact = new Map<string, T>();
  const byNorm = new Map<string, T>();
  const byBase = new Map<string, T>();
  const bySubsidiaryBase = new Map<string, T>();
  const ambiguousSubsidiary = new Set<string>();

  for (const item of sourceMap.values()) {
    byNorm.set(item.key, item);
    const baseKey = resolveEmployerCanonicalKey(item.key, true);
    if (baseKey && baseKey !== item.key && !byBase.has(baseKey)) {
      byBase.set(baseKey, item);
    }
    const subKey = stripSubsidiaryCore(item.key);
    if (subKey && subKey !== item.key && subKey !== baseKey && !ambiguousSubsidiary.has(subKey)) {
      const prev = bySubsidiaryBase.get(subKey);
      if (prev && prev !== item) {
        bySubsidiaryBase.delete(subKey);
        ambiguousSubsidiary.add(subKey);
      } else if (!prev) {
        bySubsidiaryBase.set(subKey, item);
      }
    }
    for (const raw of item.rawNames) {
      const exactKey = raw.trim().toLowerCase().replace(/\s+/g, ' ');
      if (exactKey && !byRawExact.has(exactKey)) {
        byRawExact.set(exactKey, item);
      }
    }
  }

  return { byRawExact, byNorm, byBase, bySubsidiaryBase };
}

function matchEmployer<T extends { key: string; rawNames: string[] }>(
  companyName: string,
  indexes: LookupIndexes<T>,
): { entry: T; confidence: SponsorshipMatchConfidence } | null {
  const rawLower = companyName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!rawLower) return null;

  const exactHit = indexes.byRawExact.get(rawLower);
  if (exactHit) {
    return { entry: exactHit, confidence: 'exact' };
  }

  const normKey = resolveEmployerCanonicalKey(companyName, false);
  if (normKey.length >= 3 && !isGenericSingleToken(normKey)) {
    const normHit = indexes.byNorm.get(normKey);
    if (normHit) {
      const isExactNorm = normHit.rawNames.some((r) => r.trim().toLowerCase().replace(/\s+/g, ' ') === rawLower);
      return { entry: normHit, confidence: isExactNorm ? 'exact' : 'normalized' };
    }
  }

  const baseKey = resolveEmployerCanonicalKey(companyName, true);
  if (baseKey.length >= 4 && !isGenericSingleToken(baseKey)) {
    const baseHit = indexes.byNorm.get(baseKey) ?? indexes.byBase.get(baseKey);
    if (baseHit) {
      return { entry: baseHit, confidence: 'normalized' };
    }
  }

  const subKey = stripSubsidiaryCore(companyName) || ((normKey.length >= 6 || normKey.includes(' ')) && !isGenericSingleToken(normKey) ? normKey : '');
  if (subKey) {
    const subHit = indexes.bySubsidiaryBase.get(subKey);
    if (subHit) {
      return { entry: subHit, confidence: 'normalized' };
    }
  }

  return null;
}

export interface MatchSourcesMeta {
  uscisSourceUrl?: string;
  ukSourceUrl?: string;
}

const DEFAULT_USCIS_SOURCE_URL = 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub';
const DEFAULT_UK_SOURCE_URL = 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers';

export function matchCompaniesToSponsorship(
  companies: ReadonlyArray<CompanyRef>,
  uscisMap: Map<string, UscisEmployerAggregate>,
  ukMap: Map<string, UkSponsorAggregate>,
  meta: MatchSourcesMeta = {},
): CompanySponsorshipRecordInput[] {
  const uscisIndexes = buildLookupIndexes(uscisMap);
  const ukIndexes = buildLookupIndexes(ukMap);
  const records: CompanySponsorshipRecordInput[] = [];

  for (const company of companies) {
    const usMatch = matchEmployer(company.name, uscisIndexes);
    if (usMatch && usMatch.entry.filings >= 1) {
      records.push({
        company_id: company.id,
        country_code: 'US',
        program: 'us_h1b',
        status: 'verified',
        filings_3yr: usMatch.entry.filings,
        initial_approvals_3yr: usMatch.entry.initialApprovals,
        continuing_approvals_3yr: usMatch.entry.continuingApprovals,
        approval_rate: usMatch.entry.approvalRate,
        license_rating: null,
        fiscal_years: usMatch.entry.fiscalYears,
        matched_employer_names: usMatch.entry.rawNames,
        match_confidence: usMatch.confidence,
        source_name: 'USCIS H-1B Employer Data Hub',
        source_url: meta.uscisSourceUrl || DEFAULT_USCIS_SOURCE_URL,
      });
    }

    const ukMatch = matchEmployer(company.name, ukIndexes);
    if (ukMatch) {
      records.push({
        company_id: company.id,
        country_code: 'GB',
        program: 'uk_skilled_worker',
        status: 'verified',
        filings_3yr: 0,
        initial_approvals_3yr: 0,
        continuing_approvals_3yr: 0,
        approval_rate: null,
        license_rating: ukMatch.entry.licenseRating,
        fiscal_years: [],
        matched_employer_names: ukMatch.entry.rawNames,
        match_confidence: ukMatch.confidence,
        source_name: 'UK Home Office Register of Licensed Sponsors',
        source_url: meta.ukSourceUrl || DEFAULT_UK_SOURCE_URL,
      });
    }
  }

  return records;
}
