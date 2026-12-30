/**
 * The text layer of the salary parser: normalisation, currency/period markers,
 * amount extraction and `;`-separated pay-band splitting.
 *
 * Split out of `salary-parse.ts` so both files stay readable (the decision layer
 * — refusals, hourly inference, annualisation — lives there). Everything here is
 * pure and side-effect free.
 */

export type SalaryPeriod = 'year' | 'month' | 'biweek' | 'week' | 'day' | 'hour';

/**
 * R1 needs a currency that was *written*, not a bare "$": "$21.00 - $30.00" is
 * either hourly or a short yearly range, while "USD 27 - USD 48.8" is the usual
 * hourly-with-decimals writing.
 */
export const EXPLICIT_CURRENCY = /\b(?:USD|EUR|GBP|CAD|AUD|SGD|HKD|NZD|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|CNY|RMB|JPY|KRW|INR)\b/i;

const CURRENCY_SYMBOLS: Array<[RegExp, string]> = [
  [/\bHKD?\$|\bHK\$|港币|港元/i, 'HKD'],
  [/\bSGD?\$|\bS\$|新币|新加坡元/i, 'SGD'],
  [/\bCAD?\$|\bCA\$|\bC\$|加币|加元/i, 'CAD'],
  [/\bAUD?\$|\bAU\$|\bA\$|澳币|澳元/i, 'AUD'],
  [/\bNZD?\$|\bNZ\$/i, 'NZD'],
  [/\bNTD?\$|\bNT\$|\bTWD\b|新台幣|新台币/i, 'TWD'],
  [/\bCHF\b/i, 'CHF'],
  [/\bSEK\b/i, 'SEK'],
  [/\bNOK\b/i, 'NOK'],
  [/\bDKK\b/i, 'DKK'],
  [/\bPLN\b|zł/i, 'PLN'],
  [/\bCZK\b/i, 'CZK'],
  [/\bHUF\b/i, 'HUF'],
  [/\bRON\b/i, 'RON'],
  [/\bSGD\b/i, 'SGD'],
  [/\bHKD\b/i, 'HKD'],
  [/\bCAD\b/i, 'CAD'],
  [/\bAUD\b/i, 'AUD'],
  [/\bNZD\b/i, 'NZD'],
  [/\bUSD?\b|US\$|美元|美金/i, 'USD'],
  [/\bEUR?\b|欧元/i, 'EUR'],
  [/\bGBP?\b|英镑|英鎊/i, 'GBP'],
  [/円|日元|日圓/i, 'JPY'],
  // 万 is ambiguous between CNY and JPY; it is treated as CNY unless 円/円
  // appears above, which matches the feed mix in this catalogue.
  [/\bCNY\b|\bRMB\b|人民币|人民幣|元\/|万/i, 'CNY'],
  [/\bJPY\b|日元|日圓/i, 'JPY'],
  [/\bKRW\b|韩元|韓元/i, 'KRW'],
  [/\bINR\b|卢比|盧比/i, 'INR'],
  [/€/, 'EUR'],
  [/£/, 'GBP'],
  [/¥/, 'CNY'],
  [/\$/, 'USD'],
];

// NOTE: `/` is non-word (`\W`), so putting `\b` before `/` fails whenever a space
// precedes the slash (e.g. "EUR 2,500 - 2,568 / month", "CAD 21 - 23 / hour").
// Always separate `\/\s*` from `\b(?:per|an|a)\s+`.
const PERIOD_PATTERNS: Array<[RegExp, SalaryPeriod]> = [
  [/(?:\b(?:per|an|a)\s+|\/\s*)(?:hour|hr|h)\b|hourly|时薪|時薪|小时|小時/i, 'hour'],
  [/(?:\b(?:per|a)\s+|\/\s*)(?:month|mo)\b|monthly|月薪|每月/i, 'month'],
  [/\bbi\s*week|biweekly|fortnight/i, 'biweek'],
  [/(?:\b(?:per|a)\s+|\/\s*)(?:week|wk)\b|weekly|周薪/i, 'week'],
  [/(?:\b(?:per|a)\s+|\/\s*)day\b|daily|日薪/i, 'day'],
  [/(?:\b(?:per|an|a)\s+|\/\s*)(?:year|yr|annum)\b|p\.?a\.?\b|annual(?:ly)?|yearly|年薪|每年|年/i, 'year'],
];

export interface AmountEntry {
  value: number;
  /** The amount carried an explicit scale suffix (k/m/万/千/...). */
  suffixed: boolean;
  /** Digits as written, used to spot truncated strings ("000 - $31"). */
  literal: string;
}

export function normalize(raw: string): string {
  return raw
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00a0/g, ' ')
    // Full-width semicolon separates bands in some CJK feeds the same way ";"
    // does in the English ones.
    .replace(/；/g, ';')
    .replace(/([a-zA-Z])[-_]([a-zA-Z])/g, '$1 $2')
    // R5: a unit glued to the number ("$19.15per hour", "$19.15perhour",
    // "$19.15hourly") has to be split before the amount regex can see the
    // digits: its `(?!\w)` guard would refuse "19.15" outright, which is how
    // these rows ended up in the rejection bucket.
    .replace(/(\d)(per|an|each)(?=[a-zA-Z])/gi, '$1 $2 ')
    .replace(
      /(\d)(?=(?:per|an|each|hour|hourly|hr|month|monthly|mo|year|yearly|annual|annum|yr|week|weekly|biweekly|day|daily)\b)/gi,
      '$1 ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectCurrency(text: string): string | null {
  for (const [pattern, code] of CURRENCY_SYMBOLS) {
    if (pattern.test(text)) return code;
  }
  return null;
}

/** Every distinct period stated in the text, in priority order. */
export function detectPeriods(text: string): SalaryPeriod[] {
  const found: SalaryPeriod[] = [];
  for (const [pattern, period] of PERIOD_PATTERNS) {
    if (pattern.test(text) && !found.includes(period)) found.push(period);
  }
  return found;
}

export function detectPeriod(text: string): SalaryPeriod | null {
  return detectPeriods(text)[0] ?? null;
}

/**
 * Pulls the numeric amounts. Handles 万/million/k suffixes and thousands
 * separators, but refuses bare 4-digit strings without a currency or period
 * hint — those are usually ages, levels or IDs.
 */
export function extractEntries(text: string): AmountEntry[] {
  const raw: AmountEntry[] = [];
  const pattern = /(\d+(?:[.,]\d+)*)\s*(万|萬|千|k|K|m|M|million|billion)?(?![a-zA-Z])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    // Stage S12-4: European full format with dot-thousands AND comma-decimal
    // (e.g. "€ 3.802,93" -> 3802.93) must be detected BEFORE stripping commas.
    const europeanFull = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(match[1]);
    const europeanThousands = !/,/.test(text) && /^\d{1,3}(?:\.\d{3})+$/.test(match[1]);
    const decimalComma = /^\d+,\d{1,2}$/.test(match[1]);
    const digits = europeanFull
      ? match[1].replace(/\./g, '').replace(',', '.')
      : europeanThousands
        ? match[1].replace(/\./g, '')
        : decimalComma
          ? match[1].replace(',', '.')
          : match[1].replace(/,/g, '');
    const base = Number.parseFloat(digits);
    if (!Number.isFinite(base)) continue;
    const suffix = match[2];
    // A scale letter written after a number that is already in the thousands
    // ("$70,000-$80,000 M") is a stray unit, not 80,000 million: pay is never
    // eight digits. Only a scale glued to a small base multiplies.
    const strayScale =
      Boolean(suffix) && /^(?:m|M|million|billion)$/.test(suffix ?? '') && base >= 10_000;
    let value = base;
    if (suffix && !strayScale) {
      if (suffix === '万' || suffix === '萬') value *= 10_000;
      else if (suffix === '千' || suffix === 'k' || suffix === 'K') value *= 1_000;
      else if (suffix === 'm' || suffix === 'M' || suffix === 'million') value *= 1_000_000;
      else if (suffix === 'billion') value *= 1_000_000_000;
    }
    raw.push({ value, suffixed: Boolean(suffix) && !strayScale, literal: match[1] });
  }
  if (raw.length < 2) return raw;

  // A range usually writes the unit once ("30-40万", "$157K - 184K"), so any
  // bare number in the same string inherits it. Without this the range reads as
  // 30 vs 400,000 and every downstream comparison collapses.
  const hasWan = /万|萬/.test(text);
  const hasKilo = /(?:^|[^a-zA-Z])\d[\d.,]*\s*k\b/i.test(text);
  const scale = hasWan ? 10_000 : hasKilo ? 1_000 : 1;
  const threshold = scale === 10_000 ? 1_000 : scale === 1_000 ? 1_000 : 0;
  if (scale > 1) {
    for (const entry of raw) {
      if (!entry.suffixed && entry.value > 0 && entry.value < threshold) entry.value *= scale;
    }
  }
  return raw;
}

export function extractAmounts(text: string): number[] {
  return extractEntries(text).map((entry) => entry.value);
}

/**
 * A segment of a `;`-separated string is a real pay band when it carries its own
 * range, or its own currency/period. That keeps the structured flavour
 * ("min: 14; max: 16; currency: USD") from being mistaken for two bands — those
 * keys are two halves of one range, not two bands.
 */
export function isBandSegment(segment: string): boolean {
  const amounts = extractAmounts(segment);
  if (amounts.length >= 2) return true;
  if (amounts.length === 0) return false;
  return /[$€£¥]/.test(segment) || EXPLICIT_CURRENCY.test(segment) || detectPeriod(segment) !== null;
}

/**
 * R2. Returns the bands when the source listed several, otherwise null so the
 * caller parses the string as one range.
 */
export function splitBands(text: string): string[] | null {
  if (!text.includes(';')) return null;
  const segments = text
    .split(';')
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length < 2) return null;
  const bands = segments.filter(isBandSegment);
  return bands.length >= 2 ? bands : null;
}
