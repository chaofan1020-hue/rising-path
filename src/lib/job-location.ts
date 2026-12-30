/**
 * Canonical job location cleaning, parsing, and bilingual formatting (T4).
 *
 * Keeps card lists, detail headers, related jobs, JSON-LD, and filters on a
 * single location pipeline:
 *   1) Placeholder tokens ("未注明", "unknown", "N/A", ...) collapse to empty / null.
 *   2) Repeated segments such as "Melbourne, Melbourne" or "Toronto, Toronto, Canada"
 *      are deduplicated.
 *   3) Standalone country codes/names ("US", "United States", "美国") format
 *      consistently across zh-CN, zh-TW, and en without stripping US state abbreviations
 *      like "San Francisco, CA".
 */

import { decodeHtmlEntitiesDeep } from './job-content';

export type JobLocationLocale = 'zh-CN' | 'zh-TW' | 'en';

const LOCATION_HTML_TAG_RE = /<\/?(?:span|div|p|br|a|b|strong|em|i|small|font|label|li|ul|ol|sup|sub)\b[^>]*>/gi;
const BOGUS_LOCATION_PREFIX_RE = /^\s*(?:posted|date\s*posted|updated|requisition|req(?:\s*id)?|job\s*id|apply\s*by)\s*[:#]/i;
const BARE_DATE_LOCATION_RE = /^\s*(?:\d{1,2}[-/\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})\s*$/i;

/**
 * Strip leaked HTML tags (e.g. `Resende</span> - <span class="region">RJ, BR, Brazil`),
 * reject bogus date/metadata strings (e.g. Avature `Posted: Mar 17, 2026` or MetLife `31-Oct-2026`),
 * and decode HTML entities (`&amp;`, `&#x27;`, `&nbsp;`) from a raw location string.
 */
export function stripLocationHtml(value: string | null | undefined): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  const decoded = decodeHtmlEntitiesDeep(raw);
  const cleaned = decoded
    .replace(LOCATION_HTML_TAG_RE, ' ')
    .replace(/[\u00a0\u200b\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;:])/g, '$1')
    .trim();
  if (BOGUS_LOCATION_PREFIX_RE.test(cleaned) || BARE_DATE_LOCATION_RE.test(cleaned)) return '';
  return cleaned;
}

const MISSING_LOCATION_TOKENS = new Set([
  '未注明',
  '未知',
  'unknown',
  'not specified',
  'unspecified',
  'n/a',
  'na',
  'none',
  'null',
  '—',
  '-',
]);

const BULK_LOCATIONS_RE = /^\d+\s*locations?$/i;
const MULTI_SITE_SPLIT_RE = /[;；|]+/;

type LocalizedEntry = Record<JobLocationLocale, string>;

const EXACT_LOCATION_LABELS: Record<string, LocalizedEntry> = {
  us: { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  usa: { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  'u.s.': { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  'united states': { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  'united states of america': { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  美国: { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },
  美國: { en: 'United States', 'zh-CN': '美国', 'zh-TW': '美國' },

  gb: { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },
  uk: { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },
  'u.k.': { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },
  'united kingdom': { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },
  英国: { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },
  英國: { en: 'United Kingdom', 'zh-CN': '英国', 'zh-TW': '英國' },

  ca: { en: 'Canada', 'zh-CN': '加拿大', 'zh-TW': '加拿大' },
  canada: { en: 'Canada', 'zh-CN': '加拿大', 'zh-TW': '加拿大' },
  加拿大: { en: 'Canada', 'zh-CN': '加拿大', 'zh-TW': '加拿大' },

  au: { en: 'Australia', 'zh-CN': '澳大利亚', 'zh-TW': '澳洲' },
  australia: { en: 'Australia', 'zh-CN': '澳大利亚', 'zh-TW': '澳洲' },
  澳大利亚: { en: 'Australia', 'zh-CN': '澳大利亚', 'zh-TW': '澳洲' },
  澳洲: { en: 'Australia', 'zh-CN': '澳大利亚', 'zh-TW': '澳洲' },
  澳大利亞: { en: 'Australia', 'zh-CN': '澳大利亚', 'zh-TW': '澳洲' },

  sg: { en: 'Singapore', 'zh-CN': '新加坡', 'zh-TW': '新加坡' },
  singapore: { en: 'Singapore', 'zh-CN': '新加坡', 'zh-TW': '新加坡' },
  新加坡: { en: 'Singapore', 'zh-CN': '新加坡', 'zh-TW': '新加坡' },

  hk: { en: 'Hong Kong', 'zh-CN': '香港', 'zh-TW': '香港' },
  'hong kong': { en: 'Hong Kong', 'zh-CN': '香港', 'zh-TW': '香港' },
  香港: { en: 'Hong Kong', 'zh-CN': '香港', 'zh-TW': '香港' },

  cn: { en: 'China', 'zh-CN': '中国', 'zh-TW': '中國' },
  china: { en: 'China', 'zh-CN': '中国', 'zh-TW': '中國' },
  中国: { en: 'China', 'zh-CN': '中国', 'zh-TW': '中國' },
  中國: { en: 'China', 'zh-CN': '中国', 'zh-TW': '中國' },

  jp: { en: 'Japan', 'zh-CN': '日本', 'zh-TW': '日本' },
  japan: { en: 'Japan', 'zh-CN': '日本', 'zh-TW': '日本' },
  日本: { en: 'Japan', 'zh-CN': '日本', 'zh-TW': '日本' },

  kr: { en: 'South Korea', 'zh-CN': '韩国', 'zh-TW': '韓國' },
  'south korea': { en: 'South Korea', 'zh-CN': '韩国', 'zh-TW': '韓國' },
  韩国: { en: 'South Korea', 'zh-CN': '韩国', 'zh-TW': '韓國' },
  韓國: { en: 'South Korea', 'zh-CN': '韩国', 'zh-TW': '韓國' },

  de: { en: 'Germany', 'zh-CN': '德国', 'zh-TW': '德國' },
  germany: { en: 'Germany', 'zh-CN': '德国', 'zh-TW': '德國' },
  德国: { en: 'Germany', 'zh-CN': '德国', 'zh-TW': '德國' },
  德國: { en: 'Germany', 'zh-CN': '德国', 'zh-TW': '德國' },

  fr: { en: 'France', 'zh-CN': '法国', 'zh-TW': '法國' },
  france: { en: 'France', 'zh-CN': '法国', 'zh-TW': '法國' },
  法国: { en: 'France', 'zh-CN': '法国', 'zh-TW': '法國' },
  法國: { en: 'France', 'zh-CN': '法国', 'zh-TW': '法國' },

  nl: { en: 'Netherlands', 'zh-CN': '荷兰', 'zh-TW': '荷蘭' },
  netherlands: { en: 'Netherlands', 'zh-CN': '荷兰', 'zh-TW': '荷蘭' },
  荷兰: { en: 'Netherlands', 'zh-CN': '荷兰', 'zh-TW': '荷蘭' },
  荷蘭: { en: 'Netherlands', 'zh-CN': '荷兰', 'zh-TW': '荷蘭' },

  ie: { en: 'Ireland', 'zh-CN': '爱尔兰', 'zh-TW': '愛爾蘭' },
  ireland: { en: 'Ireland', 'zh-CN': '爱尔兰', 'zh-TW': '愛爾蘭' },
  爱尔兰: { en: 'Ireland', 'zh-CN': '爱尔兰', 'zh-TW': '愛爾蘭' },
  愛爾蘭: { en: 'Ireland', 'zh-CN': '爱尔兰', 'zh-TW': '愛爾蘭' },

  in: { en: 'India', 'zh-CN': '印度', 'zh-TW': '印度' },
  india: { en: 'India', 'zh-CN': '印度', 'zh-TW': '印度' },
  印度: { en: 'India', 'zh-CN': '印度', 'zh-TW': '印度' },

  ch: { en: 'Switzerland', 'zh-CN': '瑞士', 'zh-TW': '瑞士' },
  switzerland: { en: 'Switzerland', 'zh-CN': '瑞士', 'zh-TW': '瑞士' },
  瑞士: { en: 'Switzerland', 'zh-CN': '瑞士', 'zh-TW': '瑞士' },

  'north america': { en: 'North America', 'zh-CN': '北美', 'zh-TW': '北美' },
  北美: { en: 'North America', 'zh-CN': '北美', 'zh-TW': '北美' },
  'south america': { en: 'South America', 'zh-CN': '南美', 'zh-TW': '南美' },
  南美: { en: 'South America', 'zh-CN': '南美', 'zh-TW': '南美' },
  europe: { en: 'Europe', 'zh-CN': '欧洲', 'zh-TW': '歐洲' },
  欧洲: { en: 'Europe', 'zh-CN': '欧洲', 'zh-TW': '歐洲' },
  歐洲: { en: 'Europe', 'zh-CN': '欧洲', 'zh-TW': '歐洲' },
  asia: { en: 'Asia', 'zh-CN': '亚洲', 'zh-TW': '亞洲' },
  亚洲: { en: 'Asia', 'zh-CN': '亚洲', 'zh-TW': '亞洲' },
  亞洲: { en: 'Asia', 'zh-CN': '亚洲', 'zh-TW': '亞洲' },
  oceania: { en: 'Oceania', 'zh-CN': '大洋洲', 'zh-TW': '大洋洲' },
  大洋洲: { en: 'Oceania', 'zh-CN': '大洋洲', 'zh-TW': '大洋洲' },
  africa: { en: 'Africa', 'zh-CN': '非洲', 'zh-TW': '非洲' },
  非洲: { en: 'Africa', 'zh-CN': '非洲', 'zh-TW': '非洲' },
};

// Keys that are safe to translate even when trailing a city/prefix, excluding
// two-letter codes like "CA" that collide with US state abbreviations.
const UNAMBIGUOUS_TRAILING_COUNTRIES = new Set([
  'us',
  'usa',
  'u.s.',
  'united states',
  'united states of america',
  '美国',
  '美國',
  'gb',
  'uk',
  'u.k.',
  'united kingdom',
  '英国',
  '英國',
  'canada',
  'australia',
  'singapore',
  'hong kong',
]);

const displayNamesCache = new Map<JobLocationLocale, Intl.DisplayNames | null>();

function normalizeLocale(locale?: string | null): JobLocationLocale {
  if (locale === 'zh-CN' || locale === 'zh-TW') return locale;
  return 'en';
}

function isoCountryDisplayName(code: string, locale: JobLocationLocale): string | null {
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const staticEntry = EXACT_LOCATION_LABELS[code.toLowerCase()];
  if (staticEntry) return staticEntry[locale];
  let formatter = displayNamesCache.get(locale);
  if (formatter === undefined) {
    try {
      formatter = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
        ? new Intl.DisplayNames([locale], { type: 'region' })
        : null;
    } catch {
      formatter = null;
    }
    displayNamesCache.set(locale, formatter);
  }
  try {
    const formatted = formatter?.of(code);
    return formatted && formatted !== code ? formatted : null;
  } catch {
    return null;
  }
}

export function isMissingLocationText(value: string | null | undefined): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return !normalized || MISSING_LOCATION_TOKENS.has(normalized);
}

const ISO3_COUNTRY_NAMES: Record<string, string> = {
  USA: 'United States',
  GBR: 'United Kingdom',
  CAN: 'Canada',
  AUS: 'Australia',
  NZL: 'New Zealand',
  SGP: 'Singapore',
  HKG: 'Hong Kong',
  CHN: 'China',
  JPN: 'Japan',
  KOR: 'South Korea',
  DEU: 'Germany',
  FRA: 'France',
  NLD: 'Netherlands',
  IRL: 'Ireland',
  CHE: 'Switzerland',
  SWE: 'Sweden',
  NOR: 'Norway',
  DNK: 'Denmark',
  FIN: 'Finland',
  ESP: 'Spain',
  ITA: 'Italy',
  POL: 'Poland',
  IND: 'India',
  ISR: 'Israel',
  MEX: 'Mexico',
  BRA: 'Brazil',
  ZAF: 'South Africa',
};

const SUBDIVISION_KEEP_COUNTRIES = new Set(['US', 'CA', 'AU']);
const WORKDAY_SITE_CODE_RE =
  /^(?:\d[\w\s]*|[A-Z]{1,4}\d[\w\s]*|\d+[A-Z][\w\s]*|[A-Z]{2,5}(?:\s+[A-Z0-9]{1,8})?|(?:WEST|NORTH|SOUTH|EAST|CENTRAL|MAIN|HQ|NORTHGATE|CORRIDOR|CAMPUS|PLANT|FAB|BLDG|SITE|RTRC|MPC)(?:\s+[\w-]+)*)$/;
const WORKDAY_CODED_PREFIX_RE = /^([A-Z]{2})-([A-Z0-9]{2,3})-([^~,\n]+)(?:\s*~[^\n]*)?$/;
const ISO2_DASH_PREFIX_RE = /^([A-Z]{2})\s+-\s+(.+)$/;
const PLANT_SUFFIX_RE =
  /\s+-\s+(?:fab|bldg|building|plant|campus|site|main\s+site|facility|workshop|tower|annex|warehouse|depot|lab|hub|center|centre)\b[^,]*$/i;

function toTitleCaseIfAllCaps(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Preserve already mixed-case city names ("New York", "McLean", "La Jolla").
  if (/[a-z]/.test(trimmed)) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(/(^|[\s.'/-])([a-z])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

function stripWorkdaySiteCode(cityWithCode: string, hadTilde: boolean): string {
  const trimmed = cityWithCode.trim();
  const dashIdx = trimmed.indexOf('-');
  if (dashIdx <= 0) return trimmed;
  const head = trimmed.slice(0, dashIdx).trim();
  const tail = trimmed.slice(dashIdx + 1).trim();
  if (!head || !tail) return trimmed;
  if (hadTilde || WORKDAY_SITE_CODE_RE.test(tail)) return head;
  return trimmed;
}

/**
 * Normalize Workday / corporate-ATS internal site codes into clean candidate-facing
 * place strings:
 *   - "US-CT-EAST HARTFORD-RTRC H ~ 411 Silver Ln ~ RTRC H, United States" -> "East Hartford, CT, United States"
 *   - "NZ-CAN-CHRISTCHURCH-115-1 ~ 115 Orchard Rd ~ V2500 WORKSHOP, New Zealand" -> "Christchurch, New Zealand"
 *   - "US-NY-New York, United States" -> "New York, NY, United States"
 *   - "US-CA-Campbell-254, United States" -> "Campbell, CA, United States"
 *   - "ZA - Johannesburg, South Africa" -> "Johannesburg, South Africa"
 *   - "Manassas, VA - Fab 6, United States" -> "Manassas, VA, United States"
 */
export function cleanWorkdaySiteCodeLocation(chunk: string): string {
  const trimmed = chunk.trim();
  if (!trimmed) return '';

  // Pattern A0: HKEX / Hong Kong Exchange Square office codes ("HK-ONE ES 49/F" -> "Hong Kong")
  if (/^HK-(?:ONE\s+ES|TWO\s+ES|THREE\s+ES|IFC|CENTRAL|ADMIRALTY|TAIKOO|KOWLOON|TSEUNG|EXCHANGE|HKEX)\b/i.test(trimmed)) {
    return 'Hong Kong';
  }

  // Pattern A: ISO2-SUB-CITY[-SITECODE][ ~ street ~ building][, Country]
  const hadTilde = trimmed.includes('~');
  const firstSegment = hadTilde ? trimmed.split('~')[0].trim() : trimmed.split(',')[0].trim();
  const codedMatch = WORKDAY_CODED_PREFIX_RE.exec(firstSegment);
  if (codedMatch) {
    const cc = codedMatch[1].toUpperCase();
    const sub = codedMatch[2].toUpperCase();
    const rawCity = stripWorkdaySiteCode(codedMatch[3], hadTilde);
    const city = toTitleCaseIfAllCaps(rawCity);
    const country = isoCountryDisplayName(cc, 'en') ?? cc;
    const parts: string[] = [];
    if (city) parts.push(city);
    if (SUBDIVISION_KEEP_COUNTRIES.has(cc) && /^[A-Z]{2,3}$/.test(sub)) {
      parts.push(sub);
    }
    if (country && country.toLowerCase() !== city.toLowerCase()) {
      parts.push(country);
    }
    return parts.join(', ');
  }

  // Pattern B: "ZA - Johannesburg, South Africa" or "SG - Singapore, Singapore"
  let normalized = trimmed;
  const dashPrefix = ISO2_DASH_PREFIX_RE.exec(normalized);
  if (dashPrefix && isoCountryDisplayName(dashPrefix[1], 'en')) {
    normalized = dashPrefix[2].trim();
  }

  // Pattern C: inline tilde building address without ISO prefix
  if (normalized.includes('~')) {
    normalized = normalized
      .split(',')
      .map((seg) => seg.split('~')[0].trim())
      .filter(Boolean)
      .join(', ');
  }

  // Pattern D: strip explicit plant/fab/building suffixes and Workday _EXC tags
  // Pattern E: expand standalone ISO-3 country tokens ("Singapore,SGP", "Guangzhou,CHN, China")
  const segments = normalized
    .split(',')
    .map((seg) => {
      const stripped = seg
        .trim()
        .replace(PLANT_SUFFIX_RE, '')
        .replace(/_(?:EXC|EXT|INT|SITE|LOC)$/i, '')
        .trim();
      const upper = stripped.toUpperCase();
      if (/^[A-Z]{3}$/.test(upper) && ISO3_COUNTRY_NAMES[upper]) {
        return ISO3_COUNTRY_NAMES[upper];
      }
      return stripped;
    })
    .filter(Boolean);

  // Deduplicate "Korea, South Korea" when both appear in the same location.
  const hasSouthKorea = segments.some((s) => s.toLowerCase() === 'south korea');
  const deduped = hasSouthKorea
    ? segments.filter((s) => s.toLowerCase() !== 'korea')
    : segments;

  return deduped.join(', ');
}

/**
 * Strip an employer-specific building/campus suffix after a verified structured `city`
 * (e.g. city="Hyderabad" + region="Hyderabad - Phoenix Aquila, India" -> "Hyderabad, India").
 * Never strips real sub-regions or alters strings when `city` itself contains coded junk.
 */
export function stripCityBuildingSuffix(location: string, city: string | null | undefined): string {
  const cleanCity = (city ?? '').trim();
  if (!location || !cleanCity || cleanCity.length < 2) return location;
  if (/^[A-Z]{2}-[A-Z0-9]{2,3}-/.test(cleanCity) || cleanCity.includes('~')) return location;
  const escaped = cleanCity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(${escaped})\\s+[-–—]\\s+[^,]+`, 'i');
  const replaced = location.replace(re, '$1');
  return cleanCommaSegments(replaced);
}

function cleanCommaSegments(chunk: string): string {
  const trimmed = cleanWorkdaySiteCodeLocation(stripLocationHtml(chunk));
  if (isMissingLocationText(trimmed)) return '';
  if (BULK_LOCATIONS_RE.test(trimmed)) return trimmed;

  const seen = new Set<string>();
  const out: string[] = [];
  for (const segment of trimmed.split(',')) {
    const part = segment.trim();
    if (isMissingLocationText(part)) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(part);
  }
  return out.join(', ');
}

/**
 * Clean one location field (locale-neutral): drops placeholder tokens like
 * "未注明"/"unknown", strips leaked HTML tags/entities, and deduplicates
 * repeated fragments ("Melbourne, Melbourne" -> "Melbourne").
 */
export function cleanJobLocation(value: string | null | undefined): string {
  const text = stripLocationHtml(value);
  if (isMissingLocationText(text)) return '';
  if (!MULTI_SITE_SPLIT_RE.test(text)) return cleanCommaSegments(text);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(MULTI_SITE_SPLIT_RE)) {
    const cleaned = cleanCommaSegments(part);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out.join('; ');
}

const SINGLE_ADDR_LEADING_ISO2_RE = /^(?:US|CA|GB|UK|DE|FR|NL|ES|IT|SE|PL|IE|CH|AT|BE|NO|DK|FI|PT|CZ|HU|RO|AU|NZ|JP|KR|SG|HK|TW)$/i;
const SINGLE_ADDR_FULL_COUNTRY_RE =
  /^(?:united\s+states(?:\s+of\s+america)?|usa|canada|united\s+kingdom|england|scotland|wales|germany|deutschland|france|netherlands|spain|italy|sweden|poland|ireland|switzerland|austria|belgium|norway|denmark|finland|portugal|czech\s+republic|czechia|hungary|romania|australia|new\s+zealand|japan|south\s+korea|singapore|hong\s+kong|taiwan|china|india|mexico|brazil)$/i;

function looksLikeSingleHierarchicalAddress(segments: string[]): boolean {
  if (segments.length !== 4) return false;
  // Pattern 1: "JP, 13, Tokyo, Japan" or "US, FL, Temple Terrace, United States"
  if (SINGLE_ADDR_LEADING_ISO2_RE.test(segments[0])) return true;
  // Pattern 2: "Toronto, ON, CA, Canada" or "123 Main St, Austin, TX, United States"
  if (SINGLE_ADDR_FULL_COUNTRY_RE.test(segments[3])) return true;
  // Pattern 3: "City, NumericPrefecture/Postal, City, Country"
  if (/^\d{1,6}$/.test(segments[1])) return true;
  return false;
}

/**
 * Split multi-site job locations ("Seattle, WA; Bellevue, WA" or paired comma lists),
 * cleaning each item so card lists never keep "Melbourne, Melbourne" or "未注明".
 */
export function parseJobLocations(raw: string | null | undefined): string[] {
  const text = stripLocationHtml(raw);
  if (isMissingLocationText(text)) return [];

  let parts = text.split(MULTI_SITE_SPLIT_RE).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 1 && !parts[0].includes('~') && !WORKDAY_CODED_PREFIX_RE.test(parts[0].split(',')[0].trim()) && (text.match(/,/g)?.length ?? 0) >= 3) {
    const segments = text.split(',').map((part) => part.trim()).filter(Boolean);
    if (segments.length % 2 === 0 && !looksLikeSingleHierarchicalAddress(segments)) {
      const paired: string[] = [];
      for (let index = 0; index < segments.length; index += 2) {
        paired.push(`${segments[index]}, ${segments[index + 1]}`);
      }
      parts = paired;
    }
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const cleaned = cleanCommaSegments(part);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

/**
 * Clean + localize a location string for candidate-facing UI (`zh-CN` / `zh-TW` / `en`).
 * Only pass `fallbackCountryCode` when fallback to the verified country level is intended;
 * leave omitted when location provenance has hidden `raw`.
 */
export function formatJobLocation(
  raw: string | null | undefined,
  locale: string = 'en',
  fallbackCountryCode?: string | null,
): string | null {
  const targetLocale = normalizeLocale(locale);
  const cleaned = cleanJobLocation(raw);
  const candidate = cleaned || cleanJobLocation(fallbackCountryCode);
  if (!candidate) return null;

  const exact = EXACT_LOCATION_LABELS[candidate.toLowerCase()];
  if (exact) return exact[targetLocale];

  if (/^[A-Za-z]{2}$/.test(candidate)) {
    const byIso = isoCountryDisplayName(candidate.toUpperCase(), targetLocale);
    if (byIso) return byIso;
  }

  const remoteDash = /^(Remote)\s*[-–—]\s*(.+)$/i.exec(candidate);
  if (remoteDash) {
    const suffix = remoteDash[2].trim();
    const suffixEntry = EXACT_LOCATION_LABELS[suffix.toLowerCase()];
    if (suffixEntry && UNAMBIGUOUS_TRAILING_COUNTRIES.has(suffix.toLowerCase())) {
      return `${remoteDash[1]} - ${suffixEntry[targetLocale]}`;
    }
  }

  if (candidate.includes(',')) {
    const segments = candidate.split(',').map((segment) => segment.trim()).filter(Boolean);
    if (segments.length >= 2) {
      const last = segments[segments.length - 1];
      const trailingKey = last.toLowerCase();
      if (UNAMBIGUOUS_TRAILING_COUNTRIES.has(trailingKey)) {
        segments[segments.length - 1] = EXACT_LOCATION_LABELS[trailingKey][targetLocale];
        return segments.join(', ');
      }
    }
  }

  return candidate;
}

const CITY_STATE_COUNTRIES = new Set(['singapore', 'hong kong', 'luxembourg', 'monaco']);

const NON_CITY_GEO_TOKENS = new Set([
  // Continents, macro regions & remote placeholders
  'remote', 'hybrid', 'on-site', 'onsite', 'in-office', 'virtual', 'anywhere', 'global', 'worldwide', 'international', 'distributed',
  'various', 'multiple', 'multiple cities', 'multiple locations', 'flexible', 'home', 'home based', 'home-based',
  'field', 'field based', 'field-based', 'nationwide', 'national', 'regional', 'telecommute', 'work from home',
  'north america', 'south america', 'latin america', 'latam', 'emea', 'apac', 'europe', 'asia', 'oceania', 'africa',
  'americas', 'middle east', 'nordics', 'benelux', 'dach', 'uk & ireland', 'united states', 'united kingdom',
  'usa', 'us', 'uk', 'gb', 'canada', 'australia', 'new zealand', 'germany', 'france', 'netherlands', 'the netherlands',
  'ireland', 'switzerland', 'sweden', 'norway', 'denmark', 'finland', 'spain', 'italy', 'poland', 'portugal',
  'belgium', 'austria', 'czech republic', 'czechia', 'romania', 'hungary', 'greece', 'bulgaria', 'croatia',
  'india', 'china', 'japan', 'south korea', 'korea', 'taiwan', 'israel', 'mexico', 'brazil', 'argentina',
  'colombia', 'chile', 'south africa', 'uae', 'united arab emirates', 'saudi arabia', 'philippines', 'vietnam',
  'thailand', 'malaysia', 'indonesia', 'estonia', 'latvia', 'lithuania', 'slovakia', 'slovenia', 'ukraine', 'turkey',
  // Full US/CA/AU state & province names (must not be stored as `city`)
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida',
  'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine',
  'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri', 'montana', 'nebraska', 'nevada',
  'new hampshire', 'new jersey', 'new mexico', 'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon',
  'pennsylvania', 'rhode island', 'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont',
  'virginia', 'washington', 'west virginia', 'wisconsin', 'wyoming', 'puerto rico',
  'ontario', 'quebec', 'québec', 'british columbia', 'alberta', 'manitoba', 'saskatchewan', 'nova scotia',
  'new brunswick', 'newfoundland', 'new south wales', 'victoria', 'queensland', 'western australia', 'south australia',
  'england', 'scotland', 'wales', 'northern ireland', 'bavaria', 'bayern', 'hesse', 'hessen', 'ile-de-france',
  'île-de-france', 'catalonia', 'lombardy',
]);

const WORKPLACE_PREFIX_RE = /^(?:(?:100%\s+|fully\s+)?(?:remote|hybrid|on[- ]?site|onsite|in[- ]?office|virtual)\s*[-–—:/|,]\s*)+/i;
const WORKPLACE_PAREN_SUFFIX_RE = /\s*\((?:[^()]*\b(?:remote|hybrid|on[- ]?site|onsite|hq|headquarters|office)\b[^()]*)\)\s*$/i;
const WORKPLACE_DASH_SUFFIX_RE = /\s*[-–—]\s*(?:remote|hybrid|on[- ]?site|onsite|in[- ]?office|hq|headquarters|office)\s*$/i;
const ISO_OR_STATE_CODE_RE = /^[A-Za-z]{2,3}$/;
const POSTAL_PREFIX_RE = /^\d{3,6}(?:-\d{3,4})?\s+/;
const POSTAL_SUFFIX_RE = /\s+\d{4,6}(?:-\d{4})?$/;

/**
 * Deterministically extract a clean canonical city name from a raw `region`
 * string (zero AI). Reuses Workday site-code cleaning and rejects countries,
 * states/provinces, continents, multi-location placeholders, and remote-only tokens.
 */
export function extractCityFromLocation(raw: string | null | undefined): string | null {
  const sites = parseJobLocations(raw);
  if (sites.length === 0) return null;

  for (const site of sites) {
    if (!site || BULK_LOCATIONS_RE.test(site)) continue;
    let head = site.split(',')[0]?.trim() ?? '';
    if (!head) continue;

    // Strip leading "Remote - ", trailing "(Hybrid)" / "- HQ", and postal codes.
    head = head
      .replace(WORKPLACE_PREFIX_RE, '')
      .replace(WORKPLACE_PAREN_SUFFIX_RE, '')
      .replace(WORKPLACE_DASH_SUFFIX_RE, '')
      .replace(POSTAL_PREFIX_RE, '')
      .replace(POSTAL_SUFFIX_RE, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!head || head.length < 2 || head.length > 60) continue;
    if (BULK_LOCATIONS_RE.test(head)) continue;
    if (/^\d/.test(head) || /[~|;<>]/.test(head)) continue;

    const lower = head.toLowerCase();
    if (CITY_STATE_COUNTRIES.has(lower)) {
      return EXACT_LOCATION_LABELS[lower]?.en ?? head;
    }
    if (ISO_OR_STATE_CODE_RE.test(head) && lower !== 'nyc') continue;
    if (lower === 'nyc') return 'New York';
    // "Washington" is ambiguous alone (state vs DC), allow only if site explicitly mentions DC.
    if (lower === 'washington') {
      if (/\b(?:d\.?c\.?|district of columbia)\b/i.test(site)) return 'Washington, DC';
      continue;
    }
    if (NON_CITY_GEO_TOKENS.has(lower)) continue;
    if (/\b(?:locations?|offices?|cities|states|countries|regions?|nationwide|anywhere|multiple|various|remote|hybrid|on-?site|network|tbd)\b/i.test(lower)) {
      continue;
    }
    // Reject single-segment strings that match a known country or bare state without comma context
    if (!site.includes(',') && EXACT_LOCATION_LABELS[lower]) continue;

    return head;
  }

  return null;
}

const PLACEHOLDER_BULK_RE = /^(?:\d+\s*locations?|multiple\s+(?:locations?|cities|offices)|various\s+locations?|location\s+tbd|tbd|unknown|not\s+specified|unspecified|job|jobs)$/i;

export function isBulkOrPlaceholderLocation(raw: string | null | undefined): boolean {
  const text = stripLocationHtml(raw);
  if (!text) return true;
  return isMissingLocationText(text) || PLACEHOLDER_BULK_RE.test(text);
}

const WORKDAY_MULTI_WORD_PLACES: ReadonlyArray<[RegExp, string]> = [
  [/\bUnited States of America\b/gi, ', United States'],
  [/\bUnited States\b/gi, ', United States'],
  [/\bUnited Kingdom\b/gi, ', United Kingdom'],
  [/\bUnited Arab Emirates\b/gi, ', United Arab Emirates'],
  [/\bRepublic of Korea\b/gi, ', South Korea'],
  [/\bSouth Korea\b/gi, ', South Korea'],
  [/\bNew Zealand\b/gi, ', New Zealand'],
  [/\bHong Kong\b/gi, ', Hong Kong'],
  [/\bPuerto Rico\b/gi, ', Puerto Rico'],
  [/\bSaudi Arabia\b/gi, ', Saudi Arabia'],
  [/\bSouth Africa\b/gi, ', South Africa'],
  [/\bCzech Republic\b/gi, ', Czech Republic'],
  [/\bCosta Rica\b/gi, ', Costa Rica'],
  [/\bNew South Wales\b/gi, ', New South Wales'],
  [/\bWestern Australia\b/gi, ', Western Australia'],
  [/\bNorth Rhine Westphalia\b/gi, ', North Rhine-Westphalia'],
  [/\bBritish Columbia\b/gi, ', British Columbia'],
  [/\bNew York\b/gi, 'New York'],
  [/\bSan Francisco\b/gi, 'San Francisco'],
  [/\bLos Angeles\b/gi, 'Los Angeles'],
  [/\bBuenos Aires\b/gi, ', Buenos Aires'],
  [/\bSao Paulo\b/gi, ', Sao Paulo'],
  [/\bTamil Nadu\b/gi, ', Tamil Nadu'],
  [/\bAbu Dhabi\b/gi, 'Abu Dhabi'],
  [/\bNorth Carolina\b/gi, ', North Carolina'],
  [/\bSouth Carolina\b/gi, ', South Carolina'],
  [/\bNew Jersey\b/gi, ', New Jersey'],
  [/\bNew Mexico\b/gi, ', New Mexico'],
  [/\bNew Hampshire\b/gi, ', New Hampshire'],
  [/\bWest Virginia\b/gi, ', West Virginia'],
  [/\bRhode Island\b/gi, ', Rhode Island'],
];

const WORKDAY_TRAILING_STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS',
  'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC',
  'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
  'ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB', 'NSW', 'VIC', 'QLD', 'WA', 'SA',
]);

const WORKDAY_COUNTRY_SUFFIX_RE = /\s+(Australia|Austria|Belgium|Brazil|Bulgaria|Canada|Chile|China|Colombia|Croatia|Cyprus|Czechia|Denmark|Egypt|Estonia|Finland|France|Germany|Greece|Hungary|India|Indonesia|Ireland|Israel|Italy|Japan|Kenya|Korea|Latvia|Lithuania|Luxembourg|Malaysia|Mexico|Netherlands|Nigeria|Norway|Pakistan|Peru|Philippines|Poland|Portugal|Romania|Russia|Serbia|Singapore|Slovakia|Slovenia|Spain|Sweden|Switzerland|Taiwan|Thailand|Turkey|Ukraine|Vietnam|USA|UK)$/i;
const WORKDAY_LEADING_COUNTRY_RE = /^(Australia|Austria|Belgium|Brazil|Bulgaria|Canada|Chile|China|Colombia|Croatia|Denmark|Egypt|Estonia|Finland|France|Germany|Greece|Hungary|India|Indonesia|Ireland|Israel|Italy|Japan|Korea|Malaysia|Mexico|Netherlands|Norway|Philippines|Poland|Portugal|Romania|Singapore|Spain|Sweden|Switzerland|Taiwan|Thailand|Turkey|Ukraine|Vietnam|USA|US|UK|GB)\s+(.+)$/i;
const WORKDAY_US_STATE_FULL_RE = /\s+(Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|Ohio|Oklahoma|Oregon|Pennsylvania|Tennessee|Texas|Utah|Vermont|Virginia|Washington|Wisconsin|Wyoming)(?:,|$)/i;
const WORKDAY_SKIP_SLUG_RE = /^(?:remote|multiple[-_\s]*locations?|various[-_\s]*locations?|flexible|virtual|field|home[-_\s]*office|tbd|any[-_\s]*location|global|worldwide|national|nationwide|\d+)$/i;

function titleCaseIfAllCaps(text: string): string {
  if (!/[A-Z]/.test(text) || /[a-z]/.test(text)) return text;
  return text.toLowerCase().replace(/\b([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Deterministically extract the primary location embedded in a Workday job URL
 * path (`/job/<location-slug>/<title-slug>`) when the feed only reports
 * `"2 Locations"` / `"10 Locations"`.
 *
 * Examples:
 * - `.../job/Baton-Rouge-LA/...` -> `"Baton Rouge, LA"`
 * - `.../job/Aachen-North-Rhine-Westphalia-Germany/...` -> `"Aachen, North Rhine-Westphalia, Germany"`
 * - `.../job/Australia-Amberley/...` -> `"Amberley, Australia"`
 * - `.../job/AU-NSW-MACQUARIE-PARK-12--1/...` -> `"Macquarie Park, NSW, Australia"`
 * - `.../job/Bengaluru-India/...` -> `"Bengaluru, India"`
 */
export function extractWorkdayUrlLocation(jobUrl: string | null | undefined): string | null {
  const raw = String(jobUrl ?? '').trim();
  if (!raw || !/myworkday(?:jobs|site)\.com/i.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  // Prefer the exact `/job/<location-slug>/<title-slug>` segment so tenants
  // whose site name is `/Jobs/` or `/jobs/` (e.g. DuPont, Amadeus, Carrier,
  // Red Hat) do not capture the literal token `'job'` as the location.
  let jobIdx = -1;
  for (let i = segments.length - 3; i >= 0; i -= 1) {
    if (segments[i].toLowerCase() === 'job') {
      jobIdx = i;
      break;
    }
  }
  if (jobIdx < 0) {
    jobIdx = segments.findIndex((seg) => seg.toLowerCase() === 'jobs');
  }
  if (jobIdx < 0 || jobIdx + 2 >= segments.length) return null;

  let slug = '';
  try {
    slug = decodeURIComponent(segments[jobIdx + 1]).trim();
  } catch {
    slug = segments[jobIdx + 1].trim();
  }
  if (!slug || slug.length < 2 || slug.length > 90) return null;
  if (/^(?:job|jobs)$/i.test(slug) || WORKDAY_SKIP_SLUG_RE.test(slug)) return null;

  // Handle coded site prefixes like `AU-NSW-MACQUARIE-PARK-12--1` or `US-CT-EAST-HARTFORD-...`
  const codedPrefix = slug.match(/^([A-Z]{2})-([A-Z0-9]{2,3})-(.+)$/);
  if (codedPrefix) {
    const cityRest = codedPrefix[3]
      .replace(/--+\d*$/, '')
      .replace(/-+/g, ' ')
      .replace(/\s+\d+$/, '')
      .trim();
    const cleaned = cleanWorkdaySiteCodeLocation(`${codedPrefix[1]}-${codedPrefix[2]}-${cityRest}`);
    if (cleaned && !isBulkOrPlaceholderLocation(cleaned)) return cleaned;
  }

  // Strip leading street-number/building codes like `10160-Washington-DC` or `1EW-LEMOORE-CA`
  let normalized = slug
    .replace(/^(?:\d{3,6}|[0-9][A-Z]{1,3})[-_]+/, '')
    .replace(/---+/g, ', ')
    .replace(/--+/g, ', ')
    .replace(/[_]+/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized || WORKDAY_SKIP_SLUG_RE.test(normalized)) return null;

  // Handle trailing 2-letter US/CA/AU state code (e.g. `Baton Rouge LA`, `ABINGTON PA`, `Arlington VA`)
  const trailingStateMatch = normalized.match(/^(.+?)\s+([A-Z]{2})$/);
  if (trailingStateMatch && WORKDAY_TRAILING_STATES.has(trailingStateMatch[2])) {
    const cityPart = titleCaseIfAllCaps(trailingStateMatch[1].trim());
    if (cityPart.length >= 2) {
      normalized = `${cityPart}, ${trailingStateMatch[2]}`;
    }
  } else {
    normalized = titleCaseIfAllCaps(normalized);
  }

  // Insert commas around well-known multi-word countries/states
  for (const [re, repl] of WORKDAY_MULTI_WORD_PLACES) {
    normalized = normalized.replace(re, repl);
  }
  normalized = normalized.replace(/\s+,/g, ',');

  // Insert comma before trailing single-word country (`Bengaluru India` -> `Bengaluru, India`,
  // `Aachen, North Rhine-Westphalia Germany` -> `Aachen, North Rhine-Westphalia, Germany`)
  const countryTail = normalized.match(WORKDAY_COUNTRY_SUFFIX_RE);
  if (countryTail) {
    const idx = normalized.length - countryTail[0].length;
    const prefix = normalized.slice(0, idx).trim();
    if (prefix.length >= 2 && !prefix.endsWith(',')) {
      normalized = `${prefix}, ${countryTail[1]}`;
    }
  }

  // Insert comma before US state full name (`Allentown Pennsylvania, United States` -> `Allentown, Pennsylvania, United States`)
  normalized = normalized.replace(WORKDAY_US_STATE_FULL_RE, ', $1,');

  // Reorder leading-country slugs (`Australia Amberley` -> `Amberley, Australia`; `Israel Haifa` -> `Haifa, Israel`)
  if (!normalized.includes(',')) {
    const leadMatch = normalized.match(WORKDAY_LEADING_COUNTRY_RE);
    if (leadMatch) {
      const country = leadMatch[1];
      const rest = leadMatch[2].trim();
      if (rest.length >= 2) {
        normalized = `${rest}, ${country}`;
      }
    }
  }

  let finalCleaned = cleanJobLocation(normalized.replace(/^,\s*/, '').replace(/,\s*,+/g, ', ').replace(/,\s*$/, ''));
  if (!finalCleaned || finalCleaned.length < 2 || isBulkOrPlaceholderLocation(finalCleaned)) return null;
  // Bank of America's dedicated US Workday career portals (`/lateral-us/`, `/campus-us/`)
  // only list US offices; append United States when the URL slug is city-only.
  if (
    /\/(?:lateral|campus)-us\//i.test(parsed.pathname)
    && !/\b(?:united states|usa|us)\b/i.test(finalCleaned)
  ) {
    finalCleaned = `${finalCleaned}, United States`;
  }
  return finalCleaned;
}

const DESC_HEADER_LOC_RE = /(?:^|\n)\s*(?:primary\s+)?location\s*[:：]\s*([^\n|]{3,90})/i;
const DESC_HEADER_STOP_RE = /\s+(?:job\s+id|requisition|req\s+id|date\s+posted|company\s+name|profession|job\s+schedule|department|work\s+model|remote\s*:)\b.*$/i;
// Official Avature banner emitted by MetLife: "<Title> - <City, Country> - <ReqId> - MetLife"
const METLIFE_BANNER_LOC_RE = /^\s*[^\n]{2,140}?\s+-\s+([A-Za-zÀ-ÿ][^-\n]{2,65})\s+-\s+\d{4,7}\s+-\s+MetLife\b/;

/**
 * Conservatively extract an explicit labelled `Location: ...` header (or
 * MetLife's structured Avature banner) near the top of a job description when
 * the structured location is `"N Locations"`, a bare date, or unknown.
 */
export function extractDescriptionHeaderLocation(description: string | null | undefined): string | null {
  const head = stripLocationHtml(String(description ?? '').slice(0, 900));
  if (!head) return null;
  const match = head.match(DESC_HEADER_LOC_RE) || head.match(METLIFE_BANNER_LOC_RE);
  if (!match) return null;
  const candidate = match[1].replace(DESC_HEADER_STOP_RE, '').trim().replace(/[.;,:\s]+$/, '');
  if (!candidate || candidate.length < 3 || candidate.length > 80) return null;
  if (isBulkOrPlaceholderLocation(candidate)) return null;
  if (/\b(?:we are|you will|responsibilities|experience|apply|salary|benefits)\b/i.test(candidate)) return null;
  return cleanJobLocation(candidate) || null;
}

/**
 * Detect known closed-job ATS redirect URLs that return HTTP 200 instead of 404/410
 * (e.g. Greenhouse `https://job-boards.greenhouse.io/<board>?error=true` or custom
 * Greenhouse wrappers redirecting to `?unavailable=true&gh_jid=...`).
 */
export function isDeadJobRedirectUrl(rawUrl: string | null | undefined): boolean {
  const value = String(rawUrl ?? '').trim();
  if (!value) return false;
  try {
    const parsed = new URL(value);
    const errParam = (parsed.searchParams.get('error') || '').trim().toLowerCase();
    const unavailParam = (parsed.searchParams.get('unavailable') || '').trim().toLowerCase();
    if (errParam === 'true' || errParam === '1' || unavailParam === 'true' || unavailParam === '1') {
      return true;
    }
    return false;
  } catch {
    return /[?&](?:error|unavailable)=(?:true|1)(?:&|$)/i.test(value);
  }
}

const TALENT_POOL_EXACT_RE = /^(?:general\s+application|open\s+application|unsolicited\s+application|speculative\s+application|spontanbewerbung|candidature\s+spontan[ée]e|join\s+our\s+talent\s+(?:community|network|pool)|talent\s+(?:community|pool|network)|future\s+opportunities|expression\s+of\s+interest|candidate\s+pool)(?:\s*[!！.。]*)$/i;
const TALENT_POOL_PHRASE_RE = /\b(?:join\s+our\s+talent\s+(?:community|network|pool)|general\s+application|open\s+application|unsolicited\s+application|speculative\s+application|spontanbewerbung|candidature\s+spontan[ée]e|don['’]t\s+see\s+(?:your|the\s+right)\s+(?:role|job|position)|future\s+opportunities\s*$)|(?:^|\s)[-–—(]\s*(?:future\s+opportunities|expression\s+of\s+interest|talent\s+pool|talent\s+community)\s*[)]?\s*$/i;

/**
 * Identify evergreen non-job "Talent Pool / General Application" placeholders
 * that are not real open requisitions.
 */
export function isTalentPoolPlaceholderTitle(title: string | null | undefined): boolean {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  return TALENT_POOL_EXACT_RE.test(clean) || TALENT_POOL_PHRASE_RE.test(clean);
}
