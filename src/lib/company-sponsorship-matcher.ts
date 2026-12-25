export type SponsorshipProgram =
  | 'us_h1b'
  | 'uk_skilled_worker'
  | 'ca_lmia'
  | 'nl_ind_sponsor'
  | 'ie_dete_permit'
  | 'au_accredited_sponsor'
  | 'nz_aewv_accredited';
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
  yearCounts?: Record<string, number>;
}

export interface UkSponsorAggregate {
  key: string;
  licenseRating: string;
  rawNames: string[];
}

export interface NlSponsorAggregate {
  key: string;
  licenseRating: string;
  rawNames: string[];
}

export interface CaLmiaAggregate {
  key: string;
  approvedPositions: number;
  fiscalYears: string[];
  rawNames: string[];
}

export interface IeDeteAggregate {
  key: string;
  permits: number;
  fiscalYears: string[];
  rawNames: string[];
}

export interface AuSponsorAggregate {
  key: string;
  licenseRating: string;
  rawNames: string[];
}

export interface NzSponsorAggregate {
  key: string;
  licenseRating: string;
  rawNames: string[];
}

export interface CompanySponsorshipRecordInput {
  company_id: number;
  country_code: 'US' | 'GB' | 'NL' | 'CA' | 'IE' | 'AU' | 'NZ';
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
  'proprietary',
  'unlimited',
  'dac',
  'uc',
  'ulc',
  'pc',
  'pa',
  'pbc',
]);

const MULTI_WORD_LEGAL_SUFFIXES: ReadonlyArray<readonly string[]> = [
  ['l', 'l', 'c'],
  ['l', 'l', 'p'],
  ['n', 'a'],
  ['n', 'v'],
  ['b', 'v'],
  ['s', 'a'],
  ['pty', 'ltd'],
  ['pty', 'limited'],
  ['proprietary', 'limited'],
];

const BASE_TRAILING_TOKENS = new Set([
  'usa',
  'us',
  'uk',
  'canada',
  'netherlands',
  'nederland',
  'ireland',
  'dublin',
  'australia',
  'australian',
  'australasia',
  'nz',
  'emea',
  'apac',
  'anz',
  'europe',
  'holdings',
  'group',
]);

const BASE_TRAILING_PAIRS: ReadonlyArray<readonly string[]> = [
  ['u', 's', 'a'],
  ['u', 's'],
  ['u', 'k'],
  ['united', 'kingdom'],
  ['north', 'america'],
  ['new', 'zealand'],
  ['n', 'z'],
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
  'quantum',
  'collective',
  'precision',
  'victory',
  'assured',
  'rise',
  'passion',
  'moment',
  'extend',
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
  'facebook uk': 'meta',
  'amazon com services': 'amazon',
  'amazon web services': 'amazon',
  'amazon uk services': 'amazon',
  'amazon development centre canada': 'amazon',
  'amazon web services canada': 'amazon',
  'amazon canada fulfillment services': 'amazon',
  'amazon development center netherlands': 'amazon',
  'amazon data services netherlands': 'amazon',
  'amazon cs netherlands': 'amazon',
  'jpmorgan chase bank': 'jpmorgan chase',
  'jpmorgan chase bank national association': 'jpmorgan chase',
  'jp morgan chase': 'jpmorgan chase',
  'jp morgan chase bank': 'jpmorgan chase',
  'goldman sachs and co': 'goldman sachs',
  'goldman sachs and': 'goldman sachs',
  'goldman sachs services': 'goldman sachs',
  'goldman sachs international': 'goldman sachs',
  'goldman sachs uk svc': 'goldman sachs',
  'morgan stanley and co': 'morgan stanley',
  'morgan stanley and': 'morgan stanley',
  'morgan stanley services': 'morgan stanley',
  'morgan stanley uk': 'morgan stanley',
  google: 'google',
  'google uk': 'google',
  'google netherlands': 'google',
  microsoft: 'microsoft',
  'microsoft datacenter netherlands': 'microsoft',
  'microsoft ireland operations': 'microsoft',
  'microsoft ireland research': 'microsoft',
  apple: 'apple',
  'apple europe': 'apple',
  'apple distribution': 'apple',
  'apple distribution international': 'apple',
  'amazon data services': 'amazon',
  'stripe payments': 'stripe',
  'stripe payments europe': 'stripe',
  'iqvia rds': 'iqvia',
  'australia and new zealand banking': 'anz bank',
  'zurich financial services': 'zurich insurance',
  bmw: 'bmw',
  'bmw group': 'bmw',
  dhl: 'dhl',
  abb: 'abb',
  nvidia: 'nvidia',
  'salesforce com': 'salesforce',
  'salesforce com canada': 'salesforce',
  salesforce: 'salesforce',
  'uber technologies': 'uber',
  'deloitte consulting': 'deloitte',
  'deloitte and touche': 'deloitte',
  'deloitte and': 'deloitte',
  'deloitte accountants': 'deloitte',
  'deloitte accountancy and advies': 'deloitte',
  'deloitte consultative services': 'deloitte',
  'anthropic pbc': 'anthropic',
  'go brands': 'gopuff',
  'equipmentshare com': 'equipmentshare',
  'ernst and young': 'ey',
  'ernst and young u s': 'ey',
  'ernst young us': 'ey',
  'ernst and young nederland': 'ey',
  'ernst and young accountants': 'ey',
  'ernst and young belastingadviseurs': 'ey',
  ey: 'ey',
  pricewaterhousecoopers: 'pwc',
  'pricewaterhousecoopers accountants': 'pwc',
  'pricewaterhousecoopers advisory': 'pwc',
  'pricewaterhousecoopers northern ireland': 'pwc',
  pwc: 'pwc',
  kpmg: 'kpmg',
  'kpmg staffing and facility services': 'kpmg',
  'bank of america': 'bank of america',
  citi: 'citigroup',
  citibank: 'citigroup',
  'citigroup global markets': 'citigroup',
  'citigroup technology': 'citigroup',
  citicorp: 'citigroup',
  'oracle america': 'oracle',
  'oracle corporation uk': 'oracle',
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
  'johnson and johnson medical': 'johnson and johnson',
  'janssen research and development': 'johnson and johnson',
  'janssen pharmaceuticals': 'johnson and johnson',
  'janssen biologics': 'johnson and johnson',
  'janssen cilag': 'johnson and johnson',
  ethicon: 'johnson and johnson',
  'hitachi america': 'hitachi',
  'hitachi vantara': 'hitachi',
  'hitachi digital services': 'hitachi',
  'hitachi energy': 'hitachi',
  'hitachi energie canada': 'hitachi',
  'hitachi solutions canada': 'hitachi',
  'hitachi rail gts canada': 'hitachi',
  'laboratory corporation of america': 'labcorp',
  'labcorp early development laboratories': 'labcorp',
  'cisco systems': 'cisco',
  'cisco international': 'cisco',
  intel: 'intel',
  'qualcomm technologies': 'qualcomm',
  'qualcomm canada': 'qualcomm',
  'sap america': 'sap',
  'sap labs': 'sap',
  'sap uk': 'sap',
  'sap canada': 'sap',
  sap: 'sap',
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
  'the bank of new york mellon': 'bny',
  'bny mellon': 'bny',
  'bny mellon government securities services': 'bny',
  'blackrock financial management': 'blackrock',
  'blackrock institutional trust': 'blackrock',
  'unitedhealth group': 'unitedhealth',
  'united healthcare services': 'unitedhealth',
  'optum services': 'unitedhealth',
  'optum care': 'unitedhealth',
  'rtx raytheon': 'rtx',
  rtx: 'rtx',
  'raytheon systems': 'rtx',
  'rockwell collins inc d b a collins aerospace': 'rtx',
  'dhl group': 'dhl',
  'dhl express': 'dhl',
  'dhl express usa': 'dhl',
  'exel inc dba dhl supply chain usa': 'dhl',
  'dhl ecommerce uk': 'dhl',
  'dhl air uk': 'dhl',
  'dhl aviation uk': 'dhl',
  'dhl ecommerce netherlands': 'dhl',
  'dhl freight netherlands': 'dhl',
  'dhl finance services': 'dhl',
  'jones lang lasalle': 'jll',
  'jones lang lasalle americas': 'jll',
  'jones lang lasalle services': 'jll',
  jll: 'jll',
  'hilton domestic operating': 'hilton',
  'hilton resorts': 'hilton',
  'takeda pharmaceutical': 'takeda',
  'takeda development center americas': 'takeda',
  'takeda pharmaceuticals usa': 'takeda',
  'takeda pharmaceuticals america': 'takeda',
  'wsp usa': 'wsp',
  'wsp usa buildings': 'wsp',
  'wsp canada': 'wsp',
  'wsp group': 'wsp',
  'wsp engineering': 'wsp',
  wsp: 'wsp',
  'keybank national association': 'keybank',
  'bmo financial group': 'bmo',
  'bmo financial': 'bmo',
  'bmo bank': 'bmo',
  'bmo capital markets': 'bmo',
  'bmo harris bank': 'bmo',
  'bank of montreal': 'bmo',
  'royal bank of canada': 'rbc',
  rbc: 'rbc',
  'bank of nova scotia': 'scotiabank',
  scotiabank: 'scotiabank',
  'caci international': 'caci',
  'caci inc federal': 'caci',
  'live nation entertainment': 'live nation',
  'live nation worldwide': 'live nation',
  'sgs nederland': 'sgs',
  'sgs canada': 'sgs',
  sgs: 'sgs',
  'sia partners': 'sia',
  sia: 'sia',
  'sopra steria nederland': 'sopra steria',
  'sopra steria benelux': 'sopra steria',
  'picnic technologies': 'picnic',
  'picnic international': 'picnic',
  'airbus operations': 'airbus',
  'airbus defence and space': 'airbus',
  'airbus helicopters uk': 'airbus',
  'société en commandite airbus canada': 'airbus',
  'airbus atlantique canada': 'airbus',
  'ubisoft divertissements': 'ubisoft',
  'ubisoft toronto': 'ubisoft',
  'ubisoft entertainment': 'ubisoft',
  'jane street europe': 'jane street',
  'tiktok information technologies uk': 'tiktok',
  'ing bank': 'ing',
  ing: 'ing',
  'shell asset management': 'shell',
  'shell chemicals europe': 'shell',
  'shell downstream services international': 'shell',
  'dura vermeer techniek': 'dura vermeer',
  'dura vermeer infra regionale projecten': 'dura vermeer',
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
  'sony interactive entertainment': 'playstation',
  playstation: 'playstation',
  'playstation global': 'playstation',
  'doordash high volume': 'doordash',
  crowdstrike: 'crowdstrike',
  'palo alto networks': 'palo alto networks',
  fortinet: 'fortinet',
  atlassian: 'atlassian',
  twilio: 'twilio',
  okta: 'okta',
  hubspot: 'hubspot',
  shopify: 'shopify',
  plaid: 'plaid',
  figma: 'figma',
  notion: 'notion',
  canva: 'canva',
  anthropic: 'anthropic',
  openai: 'openai',
  'scale ai': 'scale ai',
  waymo: 'waymo',
  rivian: 'rivian',
  'rivian automotive': 'rivian',
  bloomberg: 'bloomberg',
  'bloomberg lp': 'bloomberg',
  moodys: 'moodys',
  's and p global': 'sp global',
  'sp global': 'sp global',
  factset: 'factset',
  'factset research systems': 'factset',
  msci: 'msci',
  adyen: 'adyen',
  'booking com': 'booking.com',
  asml: 'asml',
  'asml netherlands': 'asml',
  philips: 'philips',
  'koninklijke philips': 'philips',
  shell: 'shell',
  unilever: 'unilever',
  astrazeneca: 'astrazeneca',
  glaxosmithkline: 'gsk',
  gsk: 'gsk',
  revolut: 'revolut',
  monzo: 'monzo',
  'monzo bank': 'monzo',
  wise: 'wise',
  deliveroo: 'deliveroo',
};

/**
 * Strip recruiting prefixes/suffixes and region qualifiers from noisy employer
 * titles (e.g. "Find your role: Open positions at Nebius", "Wolt - English",
 * "Joe & the Juice / United States", "DoorDash High Volume").
 */
export function cleanCompanyNameForMatching(raw: string): string {
  let text = String(raw || '').replace(/^\uFEFF/, '').trim();
  if (!text) return '';

  text = text
    .replace(/^find\s+your\s+role:\s*open\s+positions\s+at\s+/i, '')
    .replace(/^open\s+positions\s+at\s+/i, '')
    .replace(/^(?:careers?|jobs?)\s+at\s+/i, '');

  const trailingCleanups: RegExp[] = [
    /\s+\/\s*(?:united\s+states|u\.?s\.?a?\.?|united\s+kingdom|u\.?k\.?|canada|netherlands|europe|apac|emea|global|remote)\s*$/i,
    /\s+[-–—|]\s*(?:english|agent\s+opportunities|careers?|jobs?|recruiting|staffing|remote|high\s+volume)\s*$/i,
    /\s+(?:high\s+volume|careers?|jobs?|recruiting)\s*$/i,
  ];
  for (const re of trailingCleanups) {
    const candidate = text.replace(re, '').trim();
    if (candidate.length >= 2) text = candidate;
  }
  return text.trim();
}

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

const CURATED_CANONICAL_TARGETS = new Set<string>(Object.values(CURATED_EMPLOYER_ALIASES));

export function normalizeEmployerBaseName(raw: string): string {
  const norm = normalizeEmployerName(raw);
  if (!norm) return '';
  const tokens = norm.split(' ').filter(Boolean);
  const stripped = stripSuffixTokens(tokens, BASE_TRAILING_TOKENS, BASE_TRAILING_PAIRS);
  const candidate = stripped.join(' ');
  if ((candidate.length < 4 && !CURATED_CANONICAL_TARGETS.has(candidate)) || isGenericSingleToken(candidate)) {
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

function decodeHtmlCell(raw: string): string {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec) || 32))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse official Netherlands IND Public Register of Recognised Sponsors HTML table.
 */
export function parseNlIndHtml(html: string): Map<string, NlSponsorAggregate> {
  const result = new Map<string, NlSponsorAggregate>();
  const rowMatches = String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const cells = [...rowMatch[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => decodeHtmlCell(c[1]));
    if (cells.length === 0) continue;
    const rawOrg = cells[0];
    if (!rawOrg || /^(?:organisation|organization|name|kvk|status)\b/i.test(rawOrg)) continue;

    const key = resolveEmployerCanonicalKey(rawOrg, false);
    if (!key) continue;

    const existing = result.get(key);
    if (!existing) {
      result.set(key, {
        key,
        licenseRating: 'IND Recognised Sponsor',
        rawNames: [rawOrg],
      });
    } else if (existing.rawNames.length < 10 && !existing.rawNames.includes(rawOrg)) {
      existing.rawNames.push(rawOrg);
    }
  }
  return result;
}

function extractFiscalYearFromDol(rawFy: string, rawDecisionDate: string, rawReceivedDate: string): string {
  const fyMatch = rawFy.match(/(20\d{2})/);
  if (fyMatch) return fyMatch[1];
  const dateStr = rawDecisionDate || rawReceivedDate;
  const iso = dateStr.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    return String(month >= 10 ? year + 1 : year);
  }
  const us = dateStr.match(/(\d{1,2})[-/](\d{1,2})[-/](20\d{2})/);
  if (us) {
    const month = Number(us[1]);
    const year = Number(us[3]);
    return String(month >= 10 ? year + 1 : year);
  }
  return 'unknown';
}

/**
 * Parse US DOL OFLC LCA disclosure CSV, filtering strictly to Certified H-1B/H-1B1/E-3 filings.
 */
export function parseDolLcaCsv(csvText: string): Map<string, UscisEmployerAggregate> {
  const result = new Map<string, UscisEmployerAggregate>();
  const lines = splitCsvRows(csvText);
  if (lines.length < 2) return result;

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const statusIdx = findColumnIndex(headers, [/^case[_\s]*status$/i]);
  const visaIdx = findColumnIndex(headers, [/^visa[_\s]*class$/i]);
  const employerIdx = findColumnIndex(headers, [/^employer[_\s]*name$/i, /^employer$/i]);
  const fyIdx = findColumnIndex(headers, [/^fiscal[_\s]*year$/i, /^fy$/i]);
  const decisionIdx = findColumnIndex(headers, [/^decision[_\s]*date$/i]);
  const receivedIdx = findColumnIndex(headers, [/^received[_\s]*date$/i]);

  if (employerIdx < 0 || statusIdx < 0) {
    throw new Error(`DOL LCA CSV missing required headers. Found: ${headers.join(', ')}`);
  }

  const buckets = new Map<string, { yearCounts: Record<string, number>; rawNames: Set<string>; filings: number }>();
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const status = (row[statusIdx] ?? '').trim();
    if (!/^certified$/i.test(status)) continue;

    if (visaIdx >= 0) {
      const visa = (row[visaIdx] ?? '').trim();
      if (!/^(?:h-?1b1?|e-?3)/i.test(visa)) continue;
    }

    const rawEmployer = (row[employerIdx] ?? '').trim();
    if (!rawEmployer) continue;

    const key = resolveEmployerCanonicalKey(rawEmployer, false);
    if (!key) continue;

    const fy = extractFiscalYearFromDol(
      fyIdx >= 0 ? (row[fyIdx] ?? '') : '',
      decisionIdx >= 0 ? (row[decisionIdx] ?? '') : '',
      receivedIdx >= 0 ? (row[receivedIdx] ?? '') : '',
    );

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { yearCounts: {}, rawNames: new Set<string>(), filings: 0 };
      buckets.set(key, bucket);
    }
    bucket.filings += 1;
    if (fy !== 'unknown') {
      bucket.yearCounts[fy] = (bucket.yearCounts[fy] ?? 0) + 1;
    }
    if (bucket.rawNames.size < 10) bucket.rawNames.add(rawEmployer);
  }

  for (const [key, b] of buckets.entries()) {
    const years = Object.keys(b.yearCounts).sort();
    result.set(key, {
      key,
      initialApprovals: 0,
      initialDenials: 0,
      continuingApprovals: b.filings,
      continuingDenials: 0,
      filings: b.filings,
      approvalRate: null,
      fiscalYears: years,
      rawNames: [...b.rawNames],
      yearCounts: b.yearCounts,
    });
  }
  return result;
}

/**
 * Merge USCIS aggregates with DOL LCA aggregates without double-counting overlapping fiscal years.
 */
export function mergeUscisWithDol(
  uscisMap: Map<string, UscisEmployerAggregate>,
  dolMaps: ReadonlyArray<Map<string, UscisEmployerAggregate>>,
): Map<string, UscisEmployerAggregate> {
  const merged = mergeUscisAggregates([uscisMap]);
  for (const dolMap of dolMaps) {
    for (const [key, item] of dolMap.entries()) {
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, {
          ...item,
          fiscalYears: [...item.fiscalYears],
          rawNames: [...item.rawNames],
        });
        continue;
      }

      const existingYears = new Set(existing.fiscalYears);
      let addedFilings = 0;
      const newYears: string[] = [];
      if (item.yearCounts && Object.keys(item.yearCounts).length > 0) {
        for (const [fy, count] of Object.entries(item.yearCounts)) {
          if (!existingYears.has(fy)) {
            addedFilings += count;
            newYears.push(fy);
          }
        }
      } else if (item.fiscalYears.some((y) => !existingYears.has(y))) {
        addedFilings = item.filings;
        for (const y of item.fiscalYears) {
          if (!existingYears.has(y)) newYears.push(y);
        }
      }

      if (addedFilings > 0) {
        existing.filings += addedFilings;
        existing.continuingApprovals += addedFilings;
        existing.fiscalYears = [...new Set([...existing.fiscalYears, ...newYears])].sort();
        const rawSet = new Set(existing.rawNames);
        for (const r of item.rawNames) {
          if (rawSet.size >= 10) break;
          rawSet.add(r);
        }
        existing.rawNames = [...rawSet];
      }
    }
  }
  return merged;
}

/**
 * Parse official Canada ESDC Positive LMIA Employers CSV.
 */
export function parseCaLmiaCsv(csvText: string): Map<string, CaLmiaAggregate> {
  const result = new Map<string, CaLmiaAggregate>();
  const lines = splitCsvRows(csvText);
  if (lines.length < 2) return result;

  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, '').trim());
  const employerIdx = findColumnIndex(headers, [/^employer(?:\s*name)?$/i, /^business\s*name$/i]);
  const positionsIdx = findColumnIndex(headers, [/approved\s*positions?/i, /approved\s*lmias?/i, /^positions?$/i]);
  const yearIdx = findColumnIndex(headers, [/^year$/i, /^fiscal\s*year$/i, /^quarter$/i]);

  if (employerIdx < 0) {
    throw new Error(`Canada LMIA CSV missing Employer header. Found: ${headers.join(', ')}`);
  }

  const buckets = new Map<string, { positions: number; years: Set<string>; rawNames: Set<string> }>();
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    const rawEmployer = (row[employerIdx] ?? '').trim();
    if (!rawEmployer) continue;

    const key = resolveEmployerCanonicalKey(rawEmployer, false);
    if (!key) continue;

    const parsedPos = positionsIdx >= 0 ? parseIntCell(row[positionsIdx]) : 1;
    const pos = parsedPos > 0 ? parsedPos : 1;
    const yr = yearIdx >= 0 ? (row[yearIdx] ?? '').match(/(20\d{2})/)?.[1] ?? '' : '';

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { positions: 0, years: new Set<string>(), rawNames: new Set<string>() };
      buckets.set(key, bucket);
    }
    bucket.positions += pos;
    if (yr) bucket.years.add(yr);
    if (bucket.rawNames.size < 10) bucket.rawNames.add(rawEmployer);
  }

  for (const [key, b] of buckets.entries()) {
    result.set(key, {
      key,
      approvedPositions: b.positions,
      fiscalYears: [...b.years].sort(),
      rawNames: [...b.rawNames],
    });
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
  const normKeyAllowed = normKey.length >= 3 || (normKey.length >= 2 && CURATED_CANONICAL_TARGETS.has(normKey));
  if (normKeyAllowed && !isGenericSingleToken(normKey)) {
    const normHit = indexes.byNorm.get(normKey);
    if (normHit) {
      const isExactNorm = normHit.rawNames.some((r) => r.trim().toLowerCase().replace(/\s+/g, ' ') === rawLower);
      return { entry: normHit, confidence: isExactNorm ? 'exact' : 'normalized' };
    }
  }

  const baseKey = resolveEmployerCanonicalKey(companyName, true);
  const baseKeyAllowed = baseKey.length >= 4 || (baseKey.length >= 2 && CURATED_CANONICAL_TARGETS.has(baseKey));
  if (baseKeyAllowed && !isGenericSingleToken(baseKey)) {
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

export function parseIeDeteRows(
  rows: ReadonlyArray<{ name: string; year: string; permits: number }>,
): Map<string, IeDeteAggregate> {
  const buckets = new Map<string, { permits: number; years: Set<string>; rawNames: Set<string> }>();
  for (const row of rows) {
    const rawName = (row.name || '').trim();
    const permits = Math.max(0, Math.floor(Number(row.permits) || 0));
    if (!rawName || permits <= 0) continue;
    const key = resolveEmployerCanonicalKey(rawName, false);
    if (!key) continue;
    let b = buckets.get(key);
    if (!b) {
      b = { permits: 0, years: new Set(), rawNames: new Set() };
      buckets.set(key, b);
    }
    b.permits += permits;
    if (row.year) b.years.add(String(row.year));
    if (b.rawNames.size < 10) b.rawNames.add(rawName);
  }
  const result = new Map<string, IeDeteAggregate>();
  for (const [key, b] of buckets.entries()) {
    result.set(key, {
      key,
      permits: b.permits,
      fiscalYears: [...b.years].sort(),
      rawNames: [...b.rawNames],
    });
  }
  return result;
}

export function parseAuAccreditedNames(
  names: ReadonlyArray<string>,
  licenseRating = 'Accredited Sponsor',
): Map<string, AuSponsorAggregate> {
  const buckets = new Map<string, { rating: string; rawNames: Set<string> }>();
  for (const raw of names) {
    const clean = (raw || '').trim();
    if (!clean) continue;
    const key = resolveEmployerCanonicalKey(clean, false);
    if (!key) continue;
    let b = buckets.get(key);
    if (!b) {
      b = { rating: licenseRating, rawNames: new Set() };
      buckets.set(key, b);
    }
    if (b.rawNames.size < 10) b.rawNames.add(clean);
  }
  const result = new Map<string, AuSponsorAggregate>();
  for (const [key, b] of buckets.entries()) {
    result.set(key, {
      key,
      licenseRating: b.rating,
      rawNames: [...b.rawNames],
    });
  }
  return result;
}

export function parseNzAewvRows(
  rows: ReadonlyArray<{ name: string; rating?: string | null }>,
): Map<string, NzSponsorAggregate> {
  const buckets = new Map<string, { rating: string; rawNames: Set<string> }>();
  for (const row of rows) {
    const clean = (row.name || '').trim();
    if (!clean) continue;
    const key = resolveEmployerCanonicalKey(clean, false);
    if (!key) continue;
    const rating = (row.rating || '').trim() || 'Accredited Employer';
    let b = buckets.get(key);
    if (!b) {
      b = { rating, rawNames: new Set() };
      buckets.set(key, b);
    } else if (/high\s+volume/i.test(rating) && !/high\s+volume/i.test(b.rating)) {
      b.rating = rating;
    }
    if (b.rawNames.size < 10) b.rawNames.add(clean);
  }
  const result = new Map<string, NzSponsorAggregate>();
  for (const [key, b] of buckets.entries()) {
    result.set(key, {
      key,
      licenseRating: b.rating,
      rawNames: [...b.rawNames],
    });
  }
  return result;
}

export interface MatchSourcesMeta {
  uscisSourceUrl?: string;
  ukSourceUrl?: string;
  nlSourceUrl?: string;
  caSourceUrl?: string;
  ieSourceUrl?: string;
  auSourceUrl?: string;
  nzSourceUrl?: string;
}

export interface ExtraSponsorMaps {
  nlMap?: Map<string, NlSponsorAggregate>;
  caMap?: Map<string, CaLmiaAggregate>;
  ieMap?: Map<string, IeDeteAggregate>;
  auMap?: Map<string, AuSponsorAggregate>;
  nzMap?: Map<string, NzSponsorAggregate>;
}

const DEFAULT_USCIS_SOURCE_URL = 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub';
const DEFAULT_UK_SOURCE_URL = 'https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers';
const DEFAULT_NL_SOURCE_URL = 'https://ind.nl/en/public-register-recognised-sponsors/public-register-regular-labour-and-highly-skilled-migrants';
const DEFAULT_CA_SOURCE_URL = 'https://open.canada.ca/';
const DEFAULT_IE_SOURCE_URL = 'https://enterprise.gov.ie/en/publications/employment-permit-statistics-2026.html';
const DEFAULT_AU_SOURCE_URL = 'https://www.homeaffairs.gov.au/foi/files/2025/fa-250101229-document-released.PDF';
const DEFAULT_NZ_SOURCE_URL = 'https://www.immigration.govt.nz/new-zealand-visas/preparing-a-visa-application/working-in-nz/check-if-an-employer-is-accredited';

export function matchCompaniesToSponsorship(
  companies: ReadonlyArray<CompanyRef>,
  uscisMap: Map<string, UscisEmployerAggregate>,
  ukMap: Map<string, UkSponsorAggregate>,
  meta: MatchSourcesMeta = {},
  extraMaps: ExtraSponsorMaps = {},
): CompanySponsorshipRecordInput[] {
  const uscisIndexes = buildLookupIndexes(uscisMap);
  const ukIndexes = buildLookupIndexes(ukMap);
  const nlIndexes = extraMaps.nlMap ? buildLookupIndexes(extraMaps.nlMap) : null;
  const caIndexes = extraMaps.caMap ? buildLookupIndexes(extraMaps.caMap) : null;
  const ieIndexes = extraMaps.ieMap ? buildLookupIndexes(extraMaps.ieMap) : null;
  const auIndexes = extraMaps.auMap ? buildLookupIndexes(extraMaps.auMap) : null;
  const nzIndexes = extraMaps.nzMap ? buildLookupIndexes(extraMaps.nzMap) : null;
  const records: CompanySponsorshipRecordInput[] = [];

  for (const company of companies) {
    const cleanName = cleanCompanyNameForMatching(company.name) || company.name;

    const usMatch = matchEmployer(cleanName, uscisIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, uscisIndexes) : null);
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

    const ukMatch = matchEmployer(cleanName, ukIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, ukIndexes) : null);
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

    if (nlIndexes) {
      const nlMatch = matchEmployer(cleanName, nlIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, nlIndexes) : null);
      if (nlMatch) {
        records.push({
          company_id: company.id,
          country_code: 'NL',
          program: 'nl_ind_sponsor',
          status: 'verified',
          filings_3yr: 0,
          initial_approvals_3yr: 0,
          continuing_approvals_3yr: 0,
          approval_rate: null,
          license_rating: nlMatch.entry.licenseRating,
          fiscal_years: [],
          matched_employer_names: nlMatch.entry.rawNames,
          match_confidence: nlMatch.confidence,
          source_name: 'Netherlands IND Recognised Sponsors Register',
          source_url: meta.nlSourceUrl || DEFAULT_NL_SOURCE_URL,
        });
      }
    }

    if (caIndexes) {
      const caMatch = matchEmployer(cleanName, caIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, caIndexes) : null);
      if (caMatch && caMatch.entry.approvedPositions >= 1) {
        records.push({
          company_id: company.id,
          country_code: 'CA',
          program: 'ca_lmia',
          status: 'verified',
          filings_3yr: caMatch.entry.approvedPositions,
          initial_approvals_3yr: 0,
          continuing_approvals_3yr: 0,
          approval_rate: null,
          license_rating: null,
          fiscal_years: caMatch.entry.fiscalYears,
          matched_employer_names: caMatch.entry.rawNames,
          match_confidence: caMatch.confidence,
          source_name: 'Canada ESDC Positive LMIA Employers List',
          source_url: meta.caSourceUrl || DEFAULT_CA_SOURCE_URL,
        });
      }
    }

    if (ieIndexes) {
      const ieMatch = matchEmployer(cleanName, ieIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, ieIndexes) : null);
      if (ieMatch && ieMatch.entry.permits >= 1) {
        records.push({
          company_id: company.id,
          country_code: 'IE',
          program: 'ie_dete_permit',
          status: 'verified',
          filings_3yr: ieMatch.entry.permits,
          initial_approvals_3yr: 0,
          continuing_approvals_3yr: 0,
          approval_rate: null,
          license_rating: null,
          fiscal_years: ieMatch.entry.fiscalYears,
          matched_employer_names: ieMatch.entry.rawNames,
          match_confidence: ieMatch.confidence,
          source_name: 'Ireland DETE Employment Permits Register',
          source_url: meta.ieSourceUrl || DEFAULT_IE_SOURCE_URL,
        });
      }
    }

    if (auIndexes) {
      const auMatch = matchEmployer(cleanName, auIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, auIndexes) : null);
      if (auMatch) {
        records.push({
          company_id: company.id,
          country_code: 'AU',
          program: 'au_accredited_sponsor',
          status: 'verified',
          filings_3yr: 0,
          initial_approvals_3yr: 0,
          continuing_approvals_3yr: 0,
          approval_rate: null,
          license_rating: auMatch.entry.licenseRating,
          fiscal_years: ['2025'],
          matched_employer_names: auMatch.entry.rawNames,
          match_confidence: auMatch.confidence,
          source_name: 'Australia Home Affairs Accredited Sponsors (FA 25/01/01229)',
          source_url: meta.auSourceUrl || DEFAULT_AU_SOURCE_URL,
        });
      }
    }

    if (nzIndexes) {
      const nzMatch = matchEmployer(cleanName, nzIndexes) ?? (cleanName !== company.name ? matchEmployer(company.name, nzIndexes) : null);
      if (nzMatch) {
        records.push({
          company_id: company.id,
          country_code: 'NZ',
          program: 'nz_aewv_accredited',
          status: 'verified',
          filings_3yr: 0,
          initial_approvals_3yr: 0,
          continuing_approvals_3yr: 0,
          approval_rate: null,
          license_rating: nzMatch.entry.licenseRating,
          fiscal_years: ['2024'],
          matched_employer_names: nzMatch.entry.rawNames,
          match_confidence: nzMatch.confidence,
          source_name: 'Immigration New Zealand AEWV Accredited Employers',
          source_url: meta.nzSourceUrl || DEFAULT_NZ_SOURCE_URL,
        });
      }
    }
  }

  return records;
}
