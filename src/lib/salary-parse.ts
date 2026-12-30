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
import {
  isCurrencyCompatibleWithCountry,
  minExplicitAnnualForCurrency,
  minGuessedAnnualForCurrency,
  minHourlyForCurrency,
  normalizeCountryCode,
  resolveCurrencyForCountry,
} from './salary-currency';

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
  /**
   * Optional ISO-2 country code (e.g. `US`, `CA`, `GB`, `JP`). When supplied:
   *  - Multi-band `;` strings prefer the band matching this country's local currency.
   *  - Bare `$` and bare `¥` disambiguate to the country's local currency (`CA->CAD`,
   *    `AU->AUD`, `SG->SGD`, `NZ->NZD`, `HK->HKD`, `TW->TWD`, `JP->JPY`).
   */
  countryCode?: string | null;
}

export interface ParsedSalary {
  min: number | null;
  max: number | null;
  currency: string | null;
  /** True when bare `$`/`¥` was resolved to a non-default local currency via `countryCode`. */
  currencyInferred?: boolean;
  period: SalaryPeriod | null;
  /** True when the period was not stated and `year` was assumed. */
  periodGuessed: boolean;
  /** True when the period was inferred from magnitude rather than stated. */
  periodInferred: boolean;
  /** Numbers normalised to per-year; null when the period is unknown. */
  annualMin: number | null;
  annualMax: number | null;
  /** Source listed several `;`-separated bands; only the chosen one is used. */
  multiBand?: boolean;
  /** How many bands the source listed (>= 2 whenever `multiBand` is true). */
  bandCount?: number;
  /** A later band was used instead of band 1 (fallback or country-currency match). */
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
  CZK: 50_000_000,
  HUF: 500_000_000,
  RON: 10_000_000,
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
  if (entries[0].value > entries[1].value) return true;
  // Asymmetric leading-digit truncation ("0.70 to $28.00", "1.20 to $59.16",
  // "5.13 - $53.69", "9 to $115,680", "$1 to $250,000", "$100.00 to $117.000"):
  // no genuine pay range has max >= 10x min.
  if (entries[0].value > 0 && entries[1].value / entries[0].value >= 10) return true;
  return false;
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
  if (looksLikeBudget(entries)) return { parsed: null, refusal: 'budget' };
  if (looksTruncated(text, entries)) return { parsed: null, refusal: 'truncated' };

  const periods = detectPeriods(text);
  if (periods.length >= 2) return { parsed: null, refusal: 'ambiguous_period' };

  const detectedCurrency = detectCurrency(text) ?? detectCurrency(context);
  const currencySourceText = detectCurrency(text) ? text : context;
  const resolvedCurrency = resolveCurrencyForCountry(
    detectedCurrency,
    currencySourceText,
    options.countryCode,
  );
  const currency = resolvedCurrency.currency;
  const currencyInferred = resolvedCurrency.inferred;
  const period = periods[0] ?? (context === text ? null : detectPeriod(context));

  // Bare calendar years in non-salary prose ("Competitive salary, reviewed in 2026")
  // have no currency and no pay period — reject them explicitly.
  if (
    !currency
    && period === null
    && entries.every((entry) => !entry.suffixed && Number.isInteger(entry.value) && entry.value >= 1900 && entry.value <= 2100)
  ) {
    return { parsed: null, refusal: 'no_amount' };
  }

  const assumed: SalaryPeriod = period ?? 'year';
  const maxAnnual = maxAnnualForCurrency(currency);
  const ceiling = assumed === 'year'
    ? Math.max(SANITY_MAX[assumed], maxAnnual)
    : Math.max(SANITY_MAX[assumed], Math.ceil(maxAnnual / PERIOD_TO_ANNUAL[assumed]));
  const plausible = entries.map((entry) => entry.value).filter((value) => value > 0 && value <= ceiling);
  if (plausible.length === 0) return { parsed: null, refusal: 'out_of_range' };

  // Placeholder zeros ("0.00 - $157,450.00") represent an omitted floor, NOT a
  // floor equal to the ceiling: keep `min = null` so "$237,350 max" never inflates
  // `salary_annual_min` to $237,350 (Stage S12-4).
  const hasPlaceholderZeroFloor = entries.length >= 2 && entries[0].value === 0 && plausible.length >= 1;
  const min = hasPlaceholderZeroFloor ? null : Math.min(...plausible);
  const max = Math.max(...plausible);

  // Guard extreme placeholder / truncated ranges on structured `min: 1; max: 250000` forms too.
  if (min != null && min > 0 && max / min >= 10) {
    return { parsed: null, refusal: 'truncated' };
  }

  // "Level 4", "Grade 12", "Shift 2": a bare small number with no stated period
  // is an identifier, not pay. Rejecting it here keeps junk out of the index.
  //
  // R1: the exceptions are a *written* currency code plus a decimal amount
  // ("USD 27 - USD 48.8"), and the caller's explicit opt-in for the rest.
  if (period === null && max < 1_000) {
    const explicitCurrency = EXPLICIT_CURRENCY.test(text) || EXPLICIT_CURRENCY.test(context);
    const hasDecimal = entries.some((entry) => !Number.isInteger(entry.value));
    const hourlyFloor = Math.max(HOURLY_FLOOR, minHourlyForCurrency(currency));
    const hourlyShaped = max <= HOURLY_CEILING && (min ?? max) >= hourlyFloor;
    const allowed =
      explicitCurrency && hasDecimal ? hourlyShaped : options.inferHourly === true && hourlyShaped;
    if (!allowed) return { parsed: null, refusal: 'unstated_period' };
    return {
      parsed: {
        min,
        max,
        currency,
        ...(currencyInferred ? { currencyInferred: true } : {}),
        period: 'hour',
        periodGuessed: false,
        periodInferred: true,
        annualMin: min == null ? null : Math.round(min * PERIOD_TO_ANNUAL.hour),
        annualMax: Math.round(max * PERIOD_TO_ANNUAL.hour),
      },
      refusal: null,
    };
  }

  // Guard truncated / sub-legal hourly rates ("0.70 to $28.00 per hour", "$3.95/hr").
  if (period === 'hour' && (min ?? max) < minHourlyForCurrency(currency)) {
    return { parsed: null, refusal: 'out_of_range' };
  }

  const annualMin = min == null ? null : Math.round(min * PERIOD_TO_ANNUAL[assumed]);
  const annualMax = Math.round(max * PERIOD_TO_ANNUAL[assumed]);
  if (annualMax > maxAnnual) return { parsed: null, refusal: 'out_of_range' };

  // Guard annual stipends/allowances ("€1,000 annually", "USD 2,000 per year") and
  // corrupt ATS entries ("min: 20; max: 30; interval: per-year-salary").
  if (period === 'year' && annualMax < minExplicitAnnualForCurrency(currency)) {
    return { parsed: null, refusal: 'out_of_range' };
  }
  if (period === null && annualMax < minGuessedAnnualForCurrency(currency)) {
    return { parsed: null, refusal: 'out_of_range' };
  }

  return {
    parsed: {
      min,
      max,
      currency,
      ...(currencyInferred ? { currencyInferred: true } : {}),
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

  // R2 + U8-5: when a job lists multiple currency bands (`€135,260 - €163,904; $193,150 - $234,057`)
  // and `countryCode` is known, prefer the first valid band whose currency matches the job's country.
  // Otherwise fall back to the first valid band (preserving existing R2 semantics).
  const cc = normalizeCountryCode(options.countryCode);
  let firstRefusal: SalaryRefusal | null = null;
  let firstValid: { parsed: ParsedSalary; index: number } | null = null;

  for (let index = 0; index < bands.length; index += 1) {
    // Parse each band using its own currency first (never inheriting band 0's EUR onto band 1's USD).
    const bandContext = detectCurrency(bands[index]) ? bands[index] : text;
    const result = parseSingleRange(bands[index], options, bandContext);
    if (result.parsed) {
      if (!firstValid) firstValid = { parsed: result.parsed, index };
      if (cc && isCurrencyCompatibleWithCountry(result.parsed.currency, cc)) {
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
      if (!cc) break;
    } else {
      firstRefusal = firstRefusal ?? result.refusal;
    }
  }

  if (firstValid) {
    return {
      parsed: {
        ...firstValid.parsed,
        multiBand: true,
        bandCount: bands.length,
        ...(firstValid.index > 0 ? { fallbackBand: true } : {}),
      },
      refusal: null,
    };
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
