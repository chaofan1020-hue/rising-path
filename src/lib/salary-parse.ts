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
 *    assumption was made on top. Anything that cannot be read for certain is
 *    refused with a reason (`parseSalaryRangeDetailed`), never guessed.
 *  - `0.00 - $157,450.00` exists in the data (placeholder minimum). A zero
 *    boundary is reported as null instead of a real floor, because "$0 minimum"
 *    would poison any sort.
 *  - Pay bands are sometimes listed per region/level in one cell
 *    ("$23.13 to $57.43; $24.42 to $51.15; $20.00 to $40.00"). Only the first
 *    band is used — folding them together invents a range nobody posted — and
 *    `multiBand` says so. See docs/jobs-audit/04-salary.md §4.2 R2.
 *  - Everything is normalised to an annual figure for comparison, but the raw
 *    numbers and the detected period are returned so the UI can still say
 *    "$20–24 per hour" rather than "$41,600 per year".
 *
 * The text layer (normalisation, currency/period markers, amount extraction,
 * band splitting) lives in `salary-parse-bands.ts`; this file owns the rules
 * (refusals, hourly inference, annualisation).
 */

import {
  detectCurrency,
  detectPeriod,
  detectPeriods,
  EXPLICIT_CURRENCY,
  extractEntries,
  normalize,
  splitBands,
  type AmountEntry,
  type SalaryPeriod,
} from './salary-parse-bands';

export type { SalaryPeriod };

/** Why a string produced no numbers. A refusal is an answer; it is never guessed. */
export type SalaryRefusal =
  /** No text at all (null/blank). */
  | 'no_text'
  /** Text, but no plausible number in it ("Competitive", "DOE", "Negotiable"). */
  | 'no_amount'
  /** Upstream cut a multi-band string: "000 - $31", "800 - $117". */
  | 'truncated'
  /** Company revenue/budget, not pay: "$90-120M". */
  | 'budget'
  /** Two different explicit periods in one string ("per hour ... per year"). */
  | 'ambiguous_period'
  /** Small range with no period hint; hourly inference was not asked for. */
  | 'unstated_period'
  /** Annualised figure is outside plausible pay (see SANITY_MAX). */
  | 'out_of_range';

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
  /** Source listed several `;`-separated bands; only the first one is used. */
  multiBand?: boolean;
  /** How many bands the source listed (>= 2 whenever `multiBand` is true). */
  bandCount?: number;
  /** The first band failed to parse and a later band was used instead. */
  fallbackBand?: boolean;
}

export interface SalaryParseResult {
  parsed: ParsedSalary | null;
  refusal: SalaryRefusal | null;
}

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

const CURRENCY_MAX_ANNUAL: Record<string, number> = {
  JPY: 200_000_000,
  KRW: 2_000_000_000,
  TWD: 30_000_000,
  HKD: 15_000_000,
  SEK: 15_000_000,
  NOK: 15_000_000,
  DKK: 15_000_000,
  PLN: 10_000_000,
};

function maxAnnualForCurrency(currency: string | null): number {
  return (currency && CURRENCY_MAX_ANNUAL[currency.toUpperCase()]) || DEFAULT_MAX_ANNUAL;
}

/** R4: an `M`-suffixed amount above this is revenue/budget, never pay. */
const BUDGET_SCALE = 10_000_000;

/** Evidence for hourly: every sample that *states* "per hour" is <= 400. */
const HOURLY_CEILING = 400;
const HOURLY_FLOOR = 5;

/**
 * R3. Two shapes reach us from upstream band splitting: a leading-zero fragment
 * ("000 - $31") and an inverted range ("800 - $117"). Both would otherwise be
 * read as a real 0–31 / 117–800 range.
 */
function looksTruncated(text: string, entries: AmountEntry[]): boolean {
  if (entries.length === 0) return false;
  if (/^0{2,}/.test(entries[0].literal)) return true;
  if (entries.length !== 2) return false;
  if (!/\d\s*(?:-|~|to)\s*[$€£¥]?\s*\d/i.test(text)) return false;
  return entries[0].value > entries[1].value;
}

/** R4: `$90-120M` is a company's revenue, not a salary. */
function looksLikeBudget(entries: AmountEntry[]): boolean {
  return entries.some((entry) => entry.suffixed && entry.value > BUDGET_SCALE);
}

/**
 * Parses a single range. `context` is the full original string: a band inherits
 * the currency (and, failing that, the period) written once for all bands.
 */
function parseSingleRange(
  text: string,
  options: SalaryParseOptions,
  context: string,
): SalaryParseResult {
  const entries = extractEntries(text);
  if (entries.length === 0) return { parsed: null, refusal: 'no_amount' };
  if (looksTruncated(text, entries)) return { parsed: null, refusal: 'truncated' };
  if (looksLikeBudget(entries)) return { parsed: null, refusal: 'budget' };

  const periods = detectPeriods(text);
  if (periods.length >= 2) return { parsed: null, refusal: 'ambiguous_period' };

  const currency = detectCurrency(text) ?? detectCurrency(context);
  const period = periods[0] ?? (context === text ? null : detectPeriod(context));

  const assumed: SalaryPeriod = period ?? 'year';
  const maxAnnual = maxAnnualForCurrency(currency);
  const ceiling = assumed === 'year'
    ? Math.max(SANITY_MAX[assumed], maxAnnual)
    : Math.max(SANITY_MAX[assumed], Math.ceil(maxAnnual / PERIOD_TO_ANNUAL[assumed]));
  const plausible = entries.map((entry) => entry.value).filter((value) => value > 0 && value <= ceiling);
  if (plausible.length === 0) return { parsed: null, refusal: 'out_of_range' };

  // Placeholder zeros ("0.00 - $157,450.00") are dropped above, so a missing
  // floor stays null instead of becoming 0.
  const min = Math.min(...plausible);
  const max = Math.max(...plausible);

  // "Level 4", "Grade 12", "Shift 2": a bare small number with no stated period
  // is an identifier, not pay. Rejecting it here keeps junk out of the index.
  //
  // R1: the exceptions are a *written* currency code plus a decimal amount
  // ("USD 27 - USD 48.8"), and the caller's explicit opt-in for the rest.
  if (period === null && max < 1_000) {
    const explicitCurrency = EXPLICIT_CURRENCY.test(text) || EXPLICIT_CURRENCY.test(context);
    const hasDecimal = entries.some((entry) => !Number.isInteger(entry.value));
    const hourlyShaped = max <= HOURLY_CEILING && max >= HOURLY_FLOOR;
    const allowed =
      explicitCurrency && hasDecimal ? hourlyShaped : options.inferHourly === true && hourlyShaped;
    if (!allowed) return { parsed: null, refusal: 'unstated_period' };
    return {
      parsed: {
        min,
        max,
        currency,
        period: 'hour',
        periodGuessed: false,
        periodInferred: true,
        annualMin: Math.round(min * PERIOD_TO_ANNUAL.hour),
        annualMax: Math.round(max * PERIOD_TO_ANNUAL.hour),
      },
      refusal: null,
    };
  }

  const annualMin = Math.round(min * PERIOD_TO_ANNUAL[assumed]);
  const annualMax = Math.round(max * PERIOD_TO_ANNUAL[assumed]);
  if (annualMax > maxAnnual) return { parsed: null, refusal: 'out_of_range' };

  return {
    parsed: {
      min,
      max,
      currency,
      period,
      periodGuessed: period === null,
      periodInferred: false,
      annualMin,
      annualMax,
    },
    refusal: null,
  };
}

/** `parseSalaryRange` plus the reason when there are no numbers. */
export function parseSalaryRangeDetailed(
  raw: string | null | undefined,
  options: SalaryParseOptions = {},
): SalaryParseResult {
  if (!raw) return { parsed: null, refusal: 'no_text' };
  const text = normalize(String(raw));
  if (!text) return { parsed: null, refusal: 'no_text' };

  const bands = splitBands(text);
  if (!bands) return parseSingleRange(text, options, text);

  // R2: the first band is the primary answer. Falling through to a later band is
  // allowed but recorded, so "we used band 2" is never silent.
  let firstRefusal: SalaryRefusal | null = null;
  for (let index = 0; index < bands.length; index += 1) {
    const result = parseSingleRange(bands[index], options, text);
    if (result.parsed) {
      return {
        parsed: {
          ...result.parsed,
          multiBand: true,
          bandCount: bands.length,
          ...(index > 0 ? { fallbackBand: true } : {}),
        },
        refusal: null,
      };
    }
    firstRefusal = firstRefusal ?? result.refusal;
  }
  return { parsed: null, refusal: firstRefusal ?? 'no_amount' };
}

export function parseSalaryRange(
  raw: string | null | undefined,
  options: SalaryParseOptions = {},
): ParsedSalary | null {
  return parseSalaryRangeDetailed(raw, options).parsed;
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
