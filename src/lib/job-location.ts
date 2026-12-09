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

export type JobLocationLocale = 'zh-CN' | 'zh-TW' | 'en';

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

function cleanCommaSegments(chunk: string): string {
  const trimmed = chunk.trim();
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
 * "未注明"/"unknown" and deduplicates repeated fragments ("Melbourne, Melbourne" -> "Melbourne").
 */
export function cleanJobLocation(value: string | null | undefined): string {
  const text = (value ?? '').trim();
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

/**
 * Split multi-site job locations ("Seattle, WA; Bellevue, WA" or paired comma lists),
 * cleaning each item so card lists never keep "Melbourne, Melbourne" or "未注明".
 */
export function parseJobLocations(raw: string | null | undefined): string[] {
  const text = (raw ?? '').trim();
  if (isMissingLocationText(text)) return [];

  let parts = text.split(MULTI_SITE_SPLIT_RE).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 1 && (text.match(/,/g)?.length ?? 0) >= 3) {
    const segments = text.split(',').map((part) => part.trim()).filter(Boolean);
    if (segments.length % 2 === 0) {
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
