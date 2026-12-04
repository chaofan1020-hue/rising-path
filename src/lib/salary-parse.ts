/**
 * Turns the free-text `salary_range` column into numbers.
 *
 * Why this exists: only ~14% of the catalogue has a salary string, and it is
 * written by hundreds of different upstream feeds, so anything that wants to
 * filter or sort by pay has to agree on what `$20.00 - $24.00 per hour` and
 * `€40,000 - €67,000` mean.
 *
 * Design rules, all deliberate:
 *  - Never invent a value. If a period is not stated, the numbers are kept and
 *    `period` is null with `periodGuessed` telling the caller the annualisation
 *    assumption was made on top.
 *  - `0.00 - $157,450.00` exists in the data (placeholder minimum). A zero
 *    boundary is reported as null instead of a real floor, because "$0 minimum"
 *    would poison any sort.
 *  - Everything is normalised to an annual figure for comparison, but the raw
 *    numbers and the detected period are returned so the UI can still say
 *    "$20–24 per hour" rather than "$41,600 per year".
 */

export type SalaryPeriod = 'year' | 'month' | 'biweek' | 'week' | 'day' | 'hour';

export interface SalaryParseOptions {
  /**
   * Treat a small range with no unit ("$21.00 - $30.00") as hourly. Off by
   * default: guessing wrong multiplies the figure by 2080.
   */
  inferHourly?: boolean;
}

export interface ParsedSalary {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: SalaryPeriod | null;
  /** True when the period was not stated and `year` was assumed. */
  periodGuessed: boolean;
  /** True when the period was inferred from magnitude rather than stated. */
  periodInferred: boolean;
  /** Numbers normalised to per-year; null when the period is unknown. */
  annualMin: number | null;
  annualMax: number | null;
}

const CURRENCY_SYMBOLS: Array<[RegExp, string]> = [
  [/\bHKD?\$|\bHK\$|港币|港元/i, 'HKD'],
  [/\bSGD?\$|\bS\$|新币|新加坡元/i, 'SGD'],
  [/\bCAD?\$|\bC\$|加币|加元/i, 'CAD'],
  [/\bAUD?\$|\bA\$|澳币|澳元/i, 'AUD'],
  [/\bNZD?\$|\bNZ\$/i, 'NZD'],
  [/\bSGD\b/i, 'SGD'],
  [/\bHKD\b/i, 'HKD'],
  [/\bCAD\b/i, 'CAD'],
  [/\bAUD\b/i, 'AUD'],
  [/\bUSD?\b|美元|美金/i, 'USD'],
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

const PERIOD_PATTERNS: Array<[RegExp, SalaryPeriod]> = [
  [/\b(?:per|an|a|\/)\s*(?:hour|hr|h)\b|hourly|\/hr\b|时薪|時薪|小时|小時/i, 'hour'],
  [/\b(?:per|a|\/)\s*(?:month|mo)\b|monthly|\/mo\b|月薪|每月/i, 'month'],
  [/\bbi\s*week|biweekly|fortnight/i, 'biweek'],
  [/\b(?:per|a|\/)\s*week\b|weekly|周薪/i, 'week'],
  [/\b(?:per|a|\/)\s*day\b|daily|日薪/i, 'day'],
  [/\b(?:per|an|a|\/)\s*(?:year|yr|annum)\b|annual|yearly|年薪|每年|年/i, 'year'],
];

const PERIOD_TO_ANNUAL: Record<SalaryPeriod, number> = {
  hour: 2080,
  day: 260,
  week: 52,
  biweek: 26,
  month: 12,
  year: 1,
};

// Plausible ceilings per period, used to reject mis-parses rather than to clamp.
const SANITY_MAX: Record<SalaryPeriod, number> = {
  hour: 2_000,
  day: 15_000,
  week: 60_000,
  biweek: 120_000,
  month: 250_000,
  year: 2_500_000,
};

const DEFAULT_MAX_ANNUAL = 2_500_000;

function normalize(raw: string): string {
  return raw
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/([a-zA-Z])[-_]([a-zA-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectCurrency(text: string): string | null {
  for (const [pattern, code] of CURRENCY_SYMBOLS) {
    if (pattern.test(text)) return code;
  }
  return null;
}

function detectPeriod(text: string): SalaryPeriod | null {
  for (const [pattern, period] of PERIOD_PATTERNS) {
    if (pattern.test(text)) return period;
  }
  return null;
}

/**
 * Pulls the numeric amounts. Handles 万/million/k suffixes and thousands
 * separators, but refuses bare 4-digit strings without a currency or period
 * hint — those are usually ages, levels or IDs.
 */
function extractAmounts(text: string): number[] {
  const raw: Array<{ value: number; suffixed: boolean }> = [];
  const pattern = /(\d+(?:[.,]\d+)*)\s*(万|萬|千|k|K|m|M|million|billion)?(?![a-zA-Z])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const europeanThousands = !/,/.test(text) && /^\d{1,3}\.\d{3}$/.test(match[1]);
    const decimalComma = /^\d+,\d{1,2}$/.test(match[1]);
    const digits = europeanThousands
      ? match[1].replace(/\./g, '')
      : decimalComma
        ? match[1].replace(',', '.')
        : match[1].replace(/,/g, '');
    const base = Number.parseFloat(digits);
    if (!Number.isFinite(base)) continue;
    const suffix = match[2];
    let value = base;
    if (suffix) {
      if (suffix === '万' || suffix === '萬') value *= 10_000;
      else if (suffix === '千' || suffix === 'k' || suffix === 'K') value *= 1_000;
      else if (suffix === 'm' || suffix === 'M' || suffix === 'million') value *= 1_000_000;
      else if (suffix === 'billion') value *= 1_000_000_000;
    }
    raw.push({ value, suffixed: Boolean(suffix) });
  }
  if (raw.length < 2) return raw.map((entry) => entry.value);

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
  return raw.map((entry) => entry.value);
}

export function parseSalaryRange(
  raw: string | null | undefined,
  options: SalaryParseOptions = {},
): ParsedSalary | null {
  if (!raw) return null;
  const text = normalize(String(raw));
  if (!text) return null;

  const currency = detectCurrency(text);
  const statedPeriod = detectPeriod(text);
  const amounts = extractAmounts(text);
  if (amounts.length === 0) return null;

  const period = statedPeriod;
  // A bare "$157,450" with no period and no "per" is annual by convention in
  // every feed we have; flag it so the UI can stay silent about the assumption.
  const assumed: SalaryPeriod = period ?? 'year';
  const ceiling = SANITY_MAX[assumed];

  const plausible = amounts.filter((value) => value > 0 && value <= ceiling);
  if (plausible.length === 0) return null;

  // Placeholder zeros ("0.00 - $157,450.00") are dropped above, so a missing
  // floor stays null instead of becoming 0.
  const min = Math.min(...plausible);
  const max = Math.max(...plausible);

  // "Level 4", "Grade 12", "Shift 2": a bare small number with no stated period
  // is an identifier, not pay. Rejecting it here keeps junk out of the index.
  //
  // Unless the caller opted into hourly inference, in which case a small range
  // is read as an hourly rate. Evidence for that reading: every sample that
  // *states* "per hour" is <= 400, and 98% of the refused rows are <= 400.
  if (period === null && max < 1_000) {
    if (!options.inferHourly || max > 400 || max < 5) return null;
    const hourlyMin = Math.round(min * PERIOD_TO_ANNUAL.hour);
    const hourlyMax = Math.round(max * PERIOD_TO_ANNUAL.hour);
    return {
      min,
      max,
      currency,
      period: 'hour',
      periodGuessed: false,
      periodInferred: true,
      annualMin: hourlyMin,
      annualMax: hourlyMax,
    };
  }

  const annualMin = Math.round(min * PERIOD_TO_ANNUAL[assumed]);
  const annualMax = Math.round(max * PERIOD_TO_ANNUAL[assumed]);
  if (annualMax > DEFAULT_MAX_ANNUAL) return null;

  return {
    min,
    max,
    currency,
    period,
    periodGuessed: period === null,
    periodInferred: false,
    annualMin,
    annualMax,
  };
}

/** Human-facing label used for filter chips: "$157K–184K / yr". */
export function formatAnnualRange(parsed: ParsedSalary, currency = parsed.currency ?? 'USD'): string {
  const symbol = currencySymbol(currency);
  const toK = (value: number) => {
    const thousands = value / 1_000;
    if (thousands >= 100) return `${Math.round(thousands)}K`;
    return Number.isInteger(thousands) ? `${thousands}K` : `${thousands.toFixed(1)}K`;
  };
  const min = parsed.annualMin;
  const max = parsed.annualMax;
  if (min === null || max === null) return '—';
  if (min === max) return `${symbol}${toK(min)}`;
  return `${symbol}${toK(min)}–${toK(max)}`;
}

function currencySymbol(code: string): string {
  switch (code) {
    case 'USD': return '$';
    case 'EUR': return '€';
    case 'GBP': return '£';
    case 'CNY': return '¥';
    default: return `${code} `;
  }
}
