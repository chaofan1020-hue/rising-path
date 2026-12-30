import { parseExperience, type ParsedExperience } from '@/lib/job-connectors/utils';
import { hasConflictingWorkplaceModes, isGenericNoiseSkill } from '@/lib/job-jd-cleaner';
import { parseSalaryRangeDetailed, type ParsedSalary } from '@/lib/salary-parse';
import {
  detectLocalJurisdictionCue,
  doesCueMatchCountry,
  hasExplicitCurrencyMarker,
  inferCountryCodeFromLocation,
  isCurrencyCompatibleWithCountry,
  normalizeCountryCode,
} from '@/lib/salary-currency';

export interface SalaryExtractionOptions {
  countryCode?: string | null;
  region?: string | null;
}

export interface ExtractedSalary {
  rawText: string;
  parsed: ParsedSalary;
}

export interface ExtractedJobFields {
  salary: ExtractedSalary | null;
  experience: ParsedExperience;
  workplaceType: 'Remote' | 'Hybrid' | 'On-site' | null;
  employmentType: 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary' | null;
  skills: string[];
}

const SALARY_LABEL_RE = /\b(?:base\s+salary(?:\s+range)?|salary\s+range|annual\s+(?:base\s+)?salary|base\s+annual\s+salary|annual\s+base|pay\s+range|pay\s+band|salary\s+band|compensation(?:\s+range)?|hourly\s+(?:rate|pay|range)|pay\s+scale|estimated\s+pay|target\s+base|total\s+cash|remuneration|base\s+pay|starting\s+(?:salary|pay)|us\s+remote\s+range|individual\s+pay\s+is\s+determined|salary\s+for\s+this\s+(?:role|position)|pay\s+for\s+this\s+(?:role|position)|salary\s+is|salary\s+of)\b|\b(?:salary|compensation)\s*[:：]/gi;

const CURRENCY_TOKEN = '(?:\\b(?:USD|CAD|AUD|NZD|HKD|SGD|NTD)\\s*\\$|\\b(?:US|CA|AU|NZ|HK|NT|S|C|A)\\$|\\$|€|£|¥|\\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|HKD|SGD|CNY|RMB|JPY|KRW)\\b)';
const SUFFIX_CURRENCY_TOKEN = '(?:\\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|HKD|SGD|CNY|RMB|JPY|KRW)\\b|€|£)';
const AMOUNT_TOKEN = '(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d{1,3}(?:\\.\\d{3})+(?!\\d)|\\d{4,8}(?:\\.\\d{1,2})?|\\d{1,3}(?:\\.\\d{1,2})?\\s*[kK]|\\d{2,3}(?:\\.\\d{1,2})?)(?!\\d)';
const RANGE_SEP = '\\s*(?:-|–|—|~|to)\\s*';
const PERIOD_SUFFIX = '(?:(?:\\s*(?:per\\s*(?:year|yr|annum|month|mo|week|wk|day|hour|hr)|\\/\\s*(?:yr|year|mo|month|wk|week|day|hr|hour)|a\\s+year|an\\s+hour))|(?:(?:\\s*[-–—]\\s*|\\s+)(?:hourly|annually|yearly|monthly|weekly|daily)))?';
const EXPLICIT_PERIOD_ONLY = '(?:\\s*(?:per\\s*(?:year|annum|month|hour)|\\/\\s*(?:yr|year|mo|month|hr|hour)|annually|per\\s+annum|an\\s+hour))';

const PREFIX_SALARY_CORE = `${CURRENCY_TOKEN}\\s*(?:${AMOUNT_TOKEN})(?:\\s*\\(?${SUFFIX_CURRENCY_TOKEN}\\)?)?(?:(?:${RANGE_SEP}(?:${CURRENCY_TOKEN})?|\\s+and\\s+${CURRENCY_TOKEN})\\s*(?:${AMOUNT_TOKEN}))?(?:\\s*\\(?${SUFFIX_CURRENCY_TOKEN}\\)?)?`;
const SUFFIX_SALARY_RANGE_CORE = `(?:${AMOUNT_TOKEN})(?:\\s*${SUFFIX_CURRENCY_TOKEN})?${RANGE_SEP}(?:${AMOUNT_TOKEN})\\s*${SUFFIX_CURRENCY_TOKEN}`;
const SUFFIX_SALARY_SINGLE_CORE = `(?:${AMOUNT_TOKEN})\\s*${SUFFIX_CURRENCY_TOKEN}`;

const LABELED_SALARY_RE = new RegExp(
  `((?:${PREFIX_SALARY_CORE}|${SUFFIX_SALARY_RANGE_CORE}|${SUFFIX_SALARY_SINGLE_CORE})${PERIOD_SUFFIX})`,
  'gi',
);

const EXPLICIT_PERIOD_SALARY_RE = new RegExp(
  `((?:${PREFIX_SALARY_CORE}|${SUFFIX_SALARY_RANGE_CORE}|${SUFFIX_SALARY_SINGLE_CORE})${EXPLICIT_PERIOD_ONLY})`,
  'gi',
);

// Matches jurisdiction-prefixed pay lines in multi-country JDs even without an
// explicit "Salary:" header immediately above (e.g. Google `US: $124000 - $177000 (USD)`
// or Black Forest Labs `SF $275,000–$345,000`).
const COUNTRY_LINE_SALARY_RE = new RegExp(
  `(?:^|\\r?\\n)\\s*(?:US|U\\.S\\.|USA|United\\s+States|SF|San\\s+Francisco|NYC|New\\s+York|California|Canada|Ontario|UK|U\\.K\\.|United\\s+Kingdom|London|Ireland|Dublin|EU|Europe|Germany|Berlin|France|Paris|Netherlands|Amsterdam|Switzerland|Zurich|Australia|Sydney|Singapore|Japan|Tokyo)\\s*(?::|-|–)?\\s*((?:${PREFIX_SALARY_CORE}|${SUFFIX_SALARY_RANGE_CORE})${PERIOD_SUFFIX})`,
  'gim',
);

const NON_SALARY_CONTEXT_RE = /\b(?:revenue|funding|raised|valuation|arr|gmv|series\s+[a-f]|aum|assets\s+under\s+management|market\s+cap|stipend|relocation|sign-?on\s+bonus|signing\s+bonus|reimbursement|401k|401\(k\)|deductible|copay|match\s+up\s+to|tuition|wellness)\b/i;

const CURRENCY_MIN_ANNUAL: Record<string, number> = {
  JPY: 1_500_000,
  KRW: 18_000_000,
  TWD: 250_000,
  HKD: 80_000,
  SEK: 120_000,
  NOK: 120_000,
  DKK: 100_000,
  PLN: 40_000,
  CZK: 220_000,
  HUF: 2_500_000,
  RON: 30_000,
};

// Detect mixed-currency range typos like "$240,000 CAD - $300,000 USD" (Brex):
// split into two separate candidates so each currency is scored honestly.
const MIXED_CURRENCY_RANGE_RE =
  /^([^\n–—-]+?\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b)\s*(?:-|–|—|to)\s*(.+\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b.*)$/i;

function validateSalaryCandidate(
  rawCandidate: string,
  surroundingContext: string,
  effectiveCountryCode: string | null,
): ExtractedSalary | null {
  if (NON_SALARY_CONTEXT_RE.test(surroundingContext)) return null;
  const cleaned = rawCandidate.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 120) return null;

  const { parsed } = parseSalaryRangeDetailed(cleaned, {
    inferHourly: true,
    countryCode: effectiveCountryCode,
  });
  if (!parsed || !parsed.currency) return null;
  if (parsed.min == null && parsed.max == null) return null;
  // Reject bare single small numbers inferred as hourly (e.g., "USD 124") without a range or explicit /hr unit.
  if (parsed.periodInferred === true && parsed.min === parsed.max) return null;
  const low = parsed.annualMin ?? parsed.annualMax ?? 0;
  const minFloor = CURRENCY_MIN_ANNUAL[parsed.currency.toUpperCase()] ?? 15_000;
  if (low < minFloor) return null;
  return { rawText: cleaned, parsed };
}

interface ScoredCandidate {
  extracted: ExtractedSalary;
  score: number;
  position: number;
}

function scoreAndCollectCandidate(
  candidates: ScoredCandidate[],
  seenKeys: Set<string>,
  rawMatch: string,
  matchPos: number,
  matchLen: number,
  source: string,
  targetCountryCode: string | null,
  sourceBoost: number,
  guardMinPos: number,
): void {
  const pieces: Array<{ text: string; offset: number }> = [];
  const mixed = MIXED_CURRENCY_RANGE_RE.exec(rawMatch.trim());
  if (mixed) {
    const leftCur = /\b(USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b/i.exec(mixed[1])?.[1]?.toUpperCase();
    const rightCur = /\b(USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b/i.exec(mixed[2])?.[1]?.toUpperCase();
    if (leftCur && rightCur && leftCur !== rightCur) {
      pieces.push({ text: mixed[1].trim(), offset: 0 });
      pieces.push({ text: mixed[2].trim(), offset: Math.max(0, rawMatch.indexOf(mixed[2].trim())) });
    }
  }
  if (pieces.length === 0) {
    pieces.push({ text: rawMatch, offset: 0 });
  }

  for (const piece of pieces) {
    const pos = matchPos + piece.offset;
    const len = piece.text.length;
    const guardContext = source.slice(Math.max(guardMinPos, pos - 45), pos + len + 35);
    // Keep beforeSnippet tight to the same clause so an earlier range's suffix
    // ("CAD$125K for Canadian locations and between USD$140K for U.S. locations")
    // or prior line ("Ireland: €94000\nUS: $124000") never bleeds onto this range.
    const rawBefore = source.slice(Math.max(0, pos - 140), pos);
    const lastLineBreak = Math.max(rawBefore.lastIndexOf('\n'), rawBefore.lastIndexOf('\r'));
    const sameLineBefore = lastLineBreak >= 0 ? rawBefore.slice(lastLineBreak + 1) : rawBefore;
    let beforeCueSnippet = sameLineBefore.trim().length > 0 ? sameLineBefore : rawBefore.slice(-80);
    const clauseSplit = beforeCueSnippet.split(/(?:[.;]\s+|\band\s+between\b|\bor\s+between\b)/i);
    if (clauseSplit.length > 1) {
      beforeCueSnippet = clauseSplit[clauseSplit.length - 1];
    }
    const rawAfter = source.slice(pos + len, pos + len + 90);
    const afterLineBreak = rawAfter.search(/[\r\n.;]/);
    const afterCueSnippet = afterLineBreak >= 0 ? rawAfter.slice(0, afterLineBreak) : rawAfter;

    const cue = detectLocalJurisdictionCue(beforeCueSnippet, afterCueSnippet);
    // When the raw text uses bare `$` or `¥`, use the local cue's country if present
    // (e.g. `SF $275,000` -> US/USD, `Ontario: $120,000` -> CA/CAD) before targetCountryCode.
    const disambigCountry =
      !hasExplicitCurrencyMarker(piece.text) && cue && cue.countryCode !== 'EU'
        ? cue.countryCode
        : targetCountryCode;

    const validated = validateSalaryCandidate(piece.text, guardContext, disambigCountry);
    if (!validated) continue;

    const dedupeKey = `${Math.floor(pos / 8)}|${validated.parsed.currency}|${validated.parsed.min}|${validated.parsed.max}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    let score = sourceBoost;
    const hasRange = validated.parsed.min != null && validated.parsed.max != null && validated.parsed.min !== validated.parsed.max;
    if (hasRange) score += 60;
    if (validated.parsed.period !== null) score += 20;

    if (targetCountryCode) {
      const curCompatible = isCurrencyCompatibleWithCountry(validated.parsed.currency, targetCountryCode);
      if (curCompatible) score += 1_000;
      else score -= 400;

      if (cue) {
        if (doesCueMatchCountry(cue, targetCountryCode)) {
          score += 500;
        } else {
          score -= 600;
        }
      }
    }

    candidates.push({ extracted: validated, score, position: pos });
  }
}

/**
 * Extract an explicit salary/pay range from official JD text using strict context
 * gating and the shared `salary-parse` validator (never guesses revenue or budgets).
 *
 * When `options.countryCode` (or `options.region`) is supplied, all valid salary
 * candidates in the JD are collected and scored against the job's country so
 * multi-country postings (e.g. Google `Ireland: €94K` + `US: $124K-$177K`) pick
 * the matching local-country band instead of blindly returning the first line.
 */
export function extractSalaryFromDescription(
  text: string,
  options?: SalaryExtractionOptions,
): ExtractedSalary | null {
  const source = String(text || '').trim();
  if (!source) return null;

  const targetCountryCode =
    normalizeCountryCode(options?.countryCode)
    ?? inferCountryCodeFromLocation(options?.region, null);

  const candidates: ScoredCandidate[] = [];
  const seenKeys = new Set<string>();

  // Pass 1: all salary ranges inside windows following explicit salary/pay labels.
  SALARY_LABEL_RE.lastIndex = 0;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = SALARY_LABEL_RE.exec(source)) !== null) {
    const start = labelMatch.index + labelMatch[0].length;
    const rawWindow = source.slice(start, start + 800);
    // Allow up to 12 lines for multi-country / multi-state pay transparency blocks
    // (Google, Black Forest Labs, Okta, Accenture, EY, Salesforce).
    const lines = rawWindow.split(/\r?\n/).slice(0, 12);
    const bounded = lines.join('\n');
    LABELED_SALARY_RE.lastIndex = 0;
    let amountMatch: RegExpExecArray | null;
    while ((amountMatch = LABELED_SALARY_RE.exec(bounded)) !== null) {
      const matchPos = start + (amountMatch.index || 0);
      scoreAndCollectCandidate(
        candidates,
        seenKeys,
        amountMatch[1],
        matchPos,
        amountMatch[0].length,
        source,
        targetCountryCode,
        120,
        labelMatch.index,
      );
    }
  }

  // Pass 2: jurisdiction-prefixed pay lines (`US: $124000 - $177000 (USD)`).
  COUNTRY_LINE_SALARY_RE.lastIndex = 0;
  let countryLineMatch: RegExpExecArray | null;
  while ((countryLineMatch = COUNTRY_LINE_SALARY_RE.exec(source)) !== null) {
    const captured = countryLineMatch[1];
    const rel = countryLineMatch[0].indexOf(captured);
    const matchPos = countryLineMatch.index + (rel >= 0 ? rel : 0);
    scoreAndCollectCandidate(
      candidates,
      seenKeys,
      captured,
      matchPos,
      captured.length,
      source,
      targetCountryCode,
      110,
      countryLineMatch.index,
    );
  }

  // Pass 3: explicit-period salary expressions anywhere in the JD.
  EXPLICIT_PERIOD_SALARY_RE.lastIndex = 0;
  let explicitMatch: RegExpExecArray | null;
  while ((explicitMatch = EXPLICIT_PERIOD_SALARY_RE.exec(source)) !== null) {
    scoreAndCollectCandidate(
      candidates,
      seenKeys,
      explicitMatch[1],
      explicitMatch.index,
      explicitMatch[0].length,
      source,
      targetCountryCode,
      80,
      Math.max(0, explicitMatch.index - 80),
    );
  }

  if (candidates.length === 0) return null;
  if (!targetCountryCode) {
    // Preserve original document-order preference for pass 1 > pass 2 > pass 3 when country is unknown.
    candidates.sort((a, b) => (b.score - a.score) || (a.position - b.position));
    // Actually when country is unknown, keep first pass-1 match before pass-3 match (exact backwards-compat).
    const firstLabeled = candidates
      .filter((c) => c.score >= 120)
      .sort((a, b) => a.position - b.position)[0];
    return (firstLabeled ?? candidates[0]).extracted;
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.position - b.position));
  return candidates[0].extracted;
}

/**
 * Extract candidate work-experience years using the shared connector parser.
 */
export function extractExperienceFromDescription(text: string): ParsedExperience {
  if (!text || !text.trim()) return { min: null, max: null, text: null };
  const parsed = parseExperience([text]);
  if (parsed.min == null && parsed.max == null) return parsed;
  const label = parsed.min != null && parsed.max != null
    ? (parsed.min === parsed.max ? `${parsed.min} years` : `${parsed.min}-${parsed.max} years`)
    : parsed.min != null
      ? (parsed.min === 0 ? 'No experience required' : `${parsed.min}+ years`)
      : `Up to ${parsed.max} years`;
  return { min: parsed.min, max: parsed.max, text: label };
}

const REMOTE_EXPLICIT_RE =
  /\b(?:100%\s+remote|fully\s+remote|remote[- ]first|remote[- ]only|remote[- ]eligible|eligible\s+for\s+remote\s+work|work\s+from\s+anywhere|work\s+from\s+home|remote\s+(?:(?:[a-z]+\s+)?(?:role|position|opportunity|job)|friendly|work\s+option|within\s+(?:the\s+)?(?:us|u\.s\.|uk|u\.k\.|eu|canada|europe|north\s+america|australia))|(?:role|position|job)\s+(?:is|will\s+be)\s+(?:fully\s+|100%\s+)?remote|(?:full|part)[- ]?time\s+and\s+remote|telecommut(?:e|ing)\s+(?:role|position|opportunity|eligible)|fully\s+distributed\s+(?:team|company|role))\b|\(\s*remote(?:\s*[,/|][^)]{0,30})?\s*\)|(?:100%\s+homeoffice|télétravail\s+complet)/i;
const HYBRID_EXPLICIT_RE =
  /\b(?:hybrid\s+(?:work(?:ing)?(?:\s+environment)?|(?:[a-z]+\s+)?(?:role|position)|schedule|model|office|arrangement|setting|policy|basis|eligible)|eligible\s+for\s+hybrid|work(?:ing)?\s+in\s+a\s+hybrid|(?:role|position|job)\s+(?:is|will\s+be)\s+hybrid|(?:full|part)[- ]?time\s+and\s+hybrid|(?:in[- ]office|on[- ]?site|in\s+(?:the|our)\s+office)\s+(?:at\s+least\s+)?(?:[1-4]|one|two|three|four)\s*(?:(?:[-–]|to)\s*(?:[2-4]|two|three|four)\s*)?days?\s*(?:a|per)\s*week|(?:[1-4]|one|two|three|four)\s*(?:(?:[-–]|to)\s*(?:[2-4]|two|three|four)\s*)?days?\s*(?:a|per)\s*week\s+(?:in[- ]office|on[- ]?site|in\s+(?:the|our)\s+office)|flex(?:ible)?\s+hybrid)\b|\(\s*hybrid(?:\s*[,/|][^)]{0,30})?\s*\)|(?:télétravail\s+partiel|hybrides?\s+arbeiten)/i;
const ONSITE_EXPLICIT_RE =
  /\b(?:on[- ]?site\s+(?:(?:[a-z]+\s+)?(?:role|position)|work(?:ing)?(?:\s+environment)?|attendance|presence|only|required|basis|at\s+our|in\s+[A-Z])|100%\s+on[- ]?site|fully\s+on[- ]?site|in[- ]?office\s+(?:role|position|attendance|presence|5\s+days)|(?:role|position|job)\s+(?:is|will\s+be)\s+(?:based\s+|located\s+)?(?:on[- ]?site|in[- ]?office|in[- ]?person)|work(?:ing)?\s+(?:full[- ]?time\s+)?(?:on[- ]?site|in[- ]?office)\b|(?:full|part)[- ]?time\s+and\s+(?:on[- ]?site|in[- ]?person)|(?:full|part)[- ]?time\s*,\s*in[- ]?person|on[- ]?site,?\s+(?:five|5)\s+days?\s*(?:a|per)\s*week|office[- ]first\s+(?:company|culture|team|environment)|(?:five|5)\s+days?\s*(?:a|per)\s*week\s+(?:in[- ]office|on[- ]?site|in\s+(?:the|our)\s+office)|(?:expected|required)\s+to\s+work\s+(?:on[- ]?site|in[- ]?person|in\s+(?:the|our)\s+office))\b|\(\s*(?:on[- ]?site|in[- ]?person)(?:\s*[,/|][^)]{0,30})?\s*\)|\|\s*in[- ]?person\b/i;
const REMOTE_NEGATION_RE = /\b(?:not|non|no)\s+(?:a\s+)?(?:fully\s+|100%\s+)?$/i;

const LINKEDIN_WORKPLACE_TAG_RE = /#li[-_]?(remote|hybrid|on[-_]?site)\b/gi;
const REGION_WORKPLACE_RE = /\b(remote|hybrid|on[- ]?site|onsite|in[- ]?office)\b/gi;

const TITLE_REMOTE_RE = /\(\s*(?:100%\s+|fully\s+)?remote(?:\s*[,/|][^)]{0,24})?\s*\)|(?:\s[-–—|]\s*)(?:100%\s+|fully\s+)?remote\s*$/i;
const TITLE_HYBRID_RE = /\(\s*hybrid(?:\s*[,/|][^)]{0,24})?\s*\)|(?:\s[-–—|]\s*)hybrid\s*$/i;
const TITLE_ONSITE_RE = /\(\s*(?:100%\s+|fully\s+)?(?:on[- ]?site|in[- ]?person)(?:\s*[,/|][^)]{0,24})?\s*\)|(?:\s[-–—|]\s*)(?:100%\s+|fully\s+)?(?:on[- ]?site|in[- ]?person)\s*$/i;

const STRUCTURED_WORKPLACE_LABEL_RE =
  /^\s*(?:work(?:place)?\s*(?:type|mode|arrangement|setting|location|policy|schedule)|location\s+type|remote\s+type|onsite\s*\/\s*hybrid\s*\/\s*remote)\s*[:：]\s*(?:\r?\n\s*)?([^\n]{1,80})$/gim;
const STANDALONE_WORKPLACE_HEADING_RE =
  /^\s*(remote|hybrid|on[- ]?site)\s*(?::\s+[^\n]{5,240}|$)/gim;

function canonicalSingleWorkplaceToken(raw: string): 'Remote' | 'Hybrid' | 'On-site' | null {
  const value = raw.trim();
  if (!value) return null;
  if (/\b(?:not|non|no)\s+remote\b/i.test(value)) return null;
  if (hasConflictingWorkplaceModes(value)) return null;
  if (/^\s*(?:100%\s+|fully\s+)?remote\b/i.test(value)) return 'Remote';
  if (/^\s*hybrid\b/i.test(value)) return 'Hybrid';
  if (/^\s*(?:100%\s+|fully\s+)?(?:on[- ]?site|in[- ]?office|in[- ]?person)\b/i.test(value)) return 'On-site';
  return null;
}

function extractWorkplaceFromTitle(title: string | null | undefined): 'Remote' | 'Hybrid' | 'On-site' | null {
  const source = String(title || '').trim();
  if (!source) return null;
  if (/\b(?:not|non|no)\s+remote\b/i.test(source)) return null;
  const hits = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  if (TITLE_REMOTE_RE.test(source)) hits.add('Remote');
  if (TITLE_HYBRID_RE.test(source)) hits.add('Hybrid');
  if (TITLE_ONSITE_RE.test(source)) hits.add('On-site');
  return hits.size === 1 ? [...hits][0] : null;
}

function extractWorkplaceFromRegion(region: string | null | undefined): 'Remote' | 'Hybrid' | 'On-site' | null {
  const source = String(region || '').trim();
  if (!source) return null;
  if (/\b(?:not|non|no)\s+remote\b/i.test(source)) return null;
  const hits = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  REGION_WORKPLACE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REGION_WORKPLACE_RE.exec(source)) !== null) {
    const token = (m[1] || '').toLowerCase();
    if (token === 'remote') hits.add('Remote');
    else if (token === 'hybrid') hits.add('Hybrid');
    else hits.add('On-site');
  }
  return hits.size === 1 ? [...hits][0] : null;
}

/**
 * Conservatively extract workplace mode from explicit title markers, region labels,
 * structured JD workplace metadata lines, or unambiguous narrative statements.
 * Returns null if multiple distinct modes conflict.
 */
export function extractWorkplaceFromDescription(
  text: string,
  title?: string | null,
  region?: string | null,
): 'Remote' | 'Hybrid' | 'On-site' | null {
  const fromTitle = extractWorkplaceFromTitle(title);
  if (fromTitle) return fromTitle;

  const fromRegion = extractWorkplaceFromRegion(region);
  if (fromRegion) return fromRegion;

  const source = String(text || '').trim();
  if (!source) return null;

  // 0. Official ATS LinkedIn workplace hashtags (#LI-Onsite, #LI-Hybrid, #LI-Remote).
  const liTags = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  LINKEDIN_WORKPLACE_TAG_RE.lastIndex = 0;
  let liMatch: RegExpExecArray | null;
  while ((liMatch = LINKEDIN_WORKPLACE_TAG_RE.exec(source)) !== null) {
    const token = (liMatch[1] ?? '').toLowerCase();
    if (token === 'remote') liTags.add('Remote');
    else if (token === 'hybrid') liTags.add('Hybrid');
    else liTags.add('On-site');
  }
  if (liTags.size === 1) return [...liTags][0];
  if (liTags.size > 1) return null;

  // 1. Explicit structured metadata lines (e.g. "Work Arrangement: Hybrid" or "Work Schedule:\nOnsite").
  const labeledModes = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  STRUCTURED_WORKPLACE_LABEL_RE.lastIndex = 0;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = STRUCTURED_WORKPLACE_LABEL_RE.exec(source)) !== null) {
    const parsed = canonicalSingleWorkplaceToken(labelMatch[1] ?? '');
    if (parsed) labeledModes.add(parsed);
  }
  if (labeledModes.size === 1) return [...labeledModes][0];
  if (labeledModes.size > 1) return null;

  // 2. Standalone metadata or Workday-style definition lead-in lines
  //    (e.g. "Hybrid: Employees who are working in Hybrid roles...").
  //    If a JD contains a multi-mode glossary (e.g. both "Onsite:" and "Hybrid:"),
  //    `headingModes.size > 1` rejects it cleanly so we never guess.
  const headingModes = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  STANDALONE_WORKPLACE_HEADING_RE.lastIndex = 0;
  let headingMatch: RegExpExecArray | null;
  while ((headingMatch = STANDALONE_WORKPLACE_HEADING_RE.exec(source)) !== null) {
    const token = (headingMatch[1] ?? '').toLowerCase();
    if (token === 'remote') headingModes.add('Remote');
    else if (token === 'hybrid') headingModes.add('Hybrid');
    else headingModes.add('On-site');
  }
  if (headingModes.size === 1) return [...headingModes][0];

  // 3. Explicit narrative phrases with negation + conflict guards.
  const hits: Array<{ mode: 'Remote' | 'Hybrid' | 'On-site'; match: RegExpExecArray }> = [];
  const r = REMOTE_EXPLICIT_RE.exec(source);
  if (r) {
    const before = source.slice(Math.max(0, r.index - 24), r.index);
    if (!REMOTE_NEGATION_RE.test(before)) hits.push({ mode: 'Remote', match: r });
  }
  const h = HYBRID_EXPLICIT_RE.exec(source);
  if (h) hits.push({ mode: 'Hybrid', match: h });
  const o = ONSITE_EXPLICIT_RE.exec(source);
  if (o) hits.push({ mode: 'On-site', match: o });

  if (hits.length !== 1) return null;
  const hit = hits[0];
  const snippet = source.slice(Math.max(0, hit.match.index - 60), hit.match.index + hit.match[0].length + 60);
  if (hasConflictingWorkplaceModes(snippet)) return null;
  return hit.mode;
}

interface SkillSpec {
  label: string;
  pattern: RegExp;
  /** Optional whole-document context predicate (e.g., disambiguate dbt / AML / GCP / PLC / Spark). */
  contextGuard?: (source: string) => boolean;
}

const RAW_CASE_INSENSITIVE_SKILLS: Array<[string, string?]> = [
  ['Python'], ['TypeScript'], ['JavaScript'], ['Java'], ['C\\+\\+', 'C++'], ['C#'],
  ['SQL'], ['PostgreSQL'], ['MySQL'], ['MongoDB'], ['Redis'], ['Elasticsearch'],
  ['Snowflake'], ['BigQuery'], ['Redshift'], ['Databricks'], ['PySpark', 'Apache Spark'],
  ['Apache Spark'], ['Kafka', 'Apache Kafka'], ['Airflow'], ['Looker'], ['Tableau'], ['Power BI'],
  ['VBA'], ['SAS'], ['MATLAB'], ['Stata'], ['SPSS'],
  ['Next\\.js', 'Next.js'], ['Vue\\.js', 'Vue.js'], ['Angular'], ['Node\\.js', 'Node.js'],
  ['GraphQL'], ['REST API'], ['gRPC'], ['HTML'], ['CSS'], ['Tailwind CSS'],
  ['AWS'], ['Google Cloud(?:\\s+Platform)?', 'GCP'], ['Azure'], ['Kubernetes'], ['Docker'],
  ['Terraform'], ['Ansible'], ['Jenkins'], ['GitHub Actions'], ['CI/CD'], ['Linux'],
  ['PyTorch'], ['TensorFlow'], ['Scikit-learn'], ['Hugging Face'], ['LangChain'], ['LLMs?', 'LLM'],
  ['Machine Learning'], ['Deep Learning'], ['NLP'], ['Computer Vision'],
  ['Figma'], ['Adobe XD'], ['Photoshop'], ['Illustrator'],
  ['SolidWorks'], ['AutoCAD'], ['CATIA'], ['Creo'], ['ANSYS'], ['GD&T'],
  ['Verilog'], ['SystemVerilog'], ['VHDL'], ['FPGA'], ['PCB'], ['Altium'],
  ['Salesforce'], ['HubSpot'], ['SAP'], ['NetSuite'], ['ServiceNow'],
  ['Jira'], ['Confluence'], ['Zendesk'],
  ['GAAP'], ['IFRS'], ['FP&A'], ['Financial Model(?:l)?ing', 'Financial Modeling'],
  ['Three[- ]Statement\\s+Model(?:l)?ing', 'Financial Modeling'],
  ['DCF'], ['Discounted\\s+Cash\\s+Flow', 'DCF'], ['LBO'], ['M&A'],
  ['Bloomberg(?:\\s+Terminal)?', 'Bloomberg'],
  ['Capital IQ'], ['CapIQ', 'Capital IQ'],
  ['QuickBooks'], ['Hyperion'], ['Anaplan'],
  ['SEO'], ['SEM'], ['Google Analytics'], ['SQL Server'], ['Oracle'],
  ['Ruby'], ['Ruby on Rails'], ['PHP'], ['Laravel'], ['Kotlin'], ['Scala'],
  ['\\.NET', '.NET'], ['Spring Boot'], ['Django'], ['FastAPI'], ['Flask'],
  ['Hadoop'], ['Flink'], ['ClickHouse'], ['DuckDB'], ['Prometheus'], ['Grafana'],
  ['Datadog'], ['Splunk'], ['Git'], ['Pandas'], ['NumPy'],
  // QA & Test Automation frameworks (Stage S12-3)
  ['Playwright'], ['Selenium'], ['Cypress'], ['Pytest'], ['JUnit'], ['Jest'],
  ['Postman'], ['Appium'], ['TestNG'], ['RestAssured'], ['JMeter'],
  // Q3.5-2 expanded cross-industry concrete skills (tech, security, finance, product, ops, healthcare)
  ['React Native'], ['Svelte'], ['Express\\.js', 'Express.js'], ['OpenAPI'], ['Microservices'],
  ['Istio'], ['ArgoCD'], ['CloudFormation'], ['Pulumi'], ['GitLab CI'], ['CircleCI'],
  ['PowerShell'], ['Nginx'], ['RabbitMQ'], ['OpenTelemetry'], ['New Relic'], ['Sentry'],
  ['DynamoDB'], ['Cassandra'], ['MariaDB'], ['SQLite'], ['Neo4j'], ['CUDA'], ['TensorRT'],
  ['MLflow'], ['Kubeflow'], ['OpenCV'], ['Embedded C'], ['RTOS'], ['CAN Bus'],
  ['SIEM'], ['SOC 2'], ['ISO 27001'], ['HIPAA'], ['GDPR'], ['CCPA'], ['NIST'], ['OWASP'],
  ['Zero Trust'], ['Okta'], ['Active Directory'], ['Entra ID'], ['CrowdStrike'], ['Palo Alto Networks'],
  ['TCP/IP'], ['VMware'],
  ['A/B Testing'], ['Amplitude'], ['Mixpanel'], ['Marketo'], ['Pardot'], ['Google Ads'],
  ['Meta Ads'], ['Braze'], ['Klaviyo'], ['Webflow'], ['WordPress'], ['Shopify'],
  ['InDesign'], ['After Effects'], ['Premiere Pro'], ['Blender'], ['Revit'], ['ArcGIS'],
  ['PowerPoint'], ['SOX'], ['ASC\\s*606', 'ASC 606'], ['SAP S/4HANA'], ['Workiva'], ['BlackLine'],
  ['Coupa'], ['Ariba'], ['FactSet'], ['PitchBook'], ['Refinitiv'], ['KYC'],
  ['FINRA'], ['SEC Reporting'], ['Transfer Pricing'], ['Credit Risk'], ['Market Risk'],
  ['Fixed Income'], ['Derivatives'], ['Contract Negotiation'],
  ['Six Sigma'], ['Lean Manufacturing'], ['Demand Planning'], ['S&OP'], ['WMS'], ['TMS'],
  ['SalesLoft'], ['CPQ'], ['Cerner'], ['HL7'], ['FHIR'],
  ['Clinical Trials'], ['GMP'], ['FDA'],
];

const DATA_STACK_CONTEXT_RE =
  /\b(?:sql|snowflake|bigquery|redshift|databricks|airflow|warehouse|etl|elt|analytics|data\s+(?:engineer|pipeline|model|stack|warehouse|platform)|looker|tableau|spark|fivetran|python|hadoop|kafka|scala)\b/i;
const CLINICAL_DBT_RE = /\bdialectical\s+behavio(?:u)?r\s+therapy\b|\btherapist\b|\bcounselor\b|\bpsychotherap/i;
const NON_FINANCE_AML_RE = /\bapplied\s+machine\s+learning\b|\baml[- ]ark\b|\bacute\s+myeloid\s+leukemia\b|\bleukemia\b/i;
const FINANCE_AML_CONTEXT_RE =
  /\b(?:kyc|anti[- ]money\s+laundering|money\s+laundering|financial\s+crime|sanctions|bsa\b|ofac\b|fincen|compliance|fraud|transaction\s+monitoring|due\s+diligence|cdd\b|edd\b|bank(?:ing)?|payment|fintech)\b/i;
const CLOUD_CONTEXT_RE =
  /\b(?:aws|azure|cloud|kubernetes|docker|terraform|bigquery|devops|sre|microservices|infrastructure|data\s+engineer|software\s+engineer|python|sql|ci\/cd)\b/i;
const CLINICAL_GCP_RE = /\bgood\s+clinical\s+practice\b|\bich[- ]?gcp\b|\bclinical\s+trial/i;
const INDUSTRIAL_PLC_CONTEXT_RE =
  /\b(?:scada|hmi|siemens|allen[- ]bradley|rockwell|ladder\s+logic|automation|control\s+systems?|instrumentation|electrical|manufacturing|mechatronics|factory|robotics)\b/i;

const SKILL_SPECS: SkillSpec[] = [
  ...RAW_CASE_INSENSITIVE_SKILLS.map(([raw, display]) => ({
    label: display ?? raw,
    // Allow sentence-ending periods ("...and Python.") while still blocking
    // dotted identifiers/domains ("Node.js", "foo.sql").
    pattern: new RegExp(`(?<![A-Za-z0-9_+#.])(?:${raw})(?![A-Za-z0-9_+#]|\\.[A-Za-z0-9])`, 'i'),
  })),
  // Context-guarded / case-sensitive rules (Stage S12-3: eliminate English verbs,
  // UK PLC corporate suffixes, clinical DBT/GCP, and ByteDance Applied Machine Learning AML)
  {
    label: 'React',
    pattern: /(?<![A-Za-z0-9_+#.])React(?:\.?js)?(?![A-Za-z0-9_+#]|\.[A-Za-z0-9])(?!\s+(?:quickly|rapidly|fast|promptly|effectively|appropriately|to\b|with\b|under\b|when\b|in\b|by\b))/,
  },
  {
    label: 'Apache Spark',
    pattern: /\bSpark\b/,
    contextGuard: (src) => DATA_STACK_CONTEXT_RE.test(src),
  },
  {
    label: 'dbt',
    pattern: /(?<![A-Za-z0-9_+#.])dbt(?![A-Za-z0-9_+#.])/i,
    contextGuard: (src) => DATA_STACK_CONTEXT_RE.test(src) && !CLINICAL_DBT_RE.test(src),
  },
  {
    label: 'AML',
    pattern: /\bAML\b/,
    contextGuard: (src) => FINANCE_AML_CONTEXT_RE.test(src) && !NON_FINANCE_AML_RE.test(src),
  },
  {
    label: 'GCP',
    pattern: /\bGCP\b/,
    contextGuard: (src) => !CLINICAL_GCP_RE.test(src) || CLOUD_CONTEXT_RE.test(src),
  },
  {
    label: 'PLC',
    pattern: /(?<!(?:Group|Holdings|Bank|UK|Limited|Ltd|Company|Corp|International|Global|Services|Energy|Foods|Retail|Brands|Motors|Industries|Capital|Partners|Financial|Insurance|Airways|Systems|Technologies|Solutions|Pharma|Healthcare|Media|Communications|Properties|Estates|Mining|Resources|Logistics|Hotels|Resorts)\s+)(?<!,\s*)\bPLC\b/,
    contextGuard: (src) => INDUSTRIAL_PLC_CONTEXT_RE.test(src),
  },
  // Case-sensitive rules for short ambiguous English words
  { label: 'Go', pattern: /\bGolang\b|(?<![A-Za-z0-9_])Go(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Python|Java|Rust|C\+\+|TypeScript|Kubernetes)|\s+(?:services|backend|microservices|language))\b/ },
  { label: 'Rust', pattern: /\bRust\b(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Go|C\+\+|Python|TypeScript|Java)|\s+(?:programming|developer|engineer|services))/ },
  { label: 'Swift', pattern: /\bSwift\b(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Objective-C|Kotlin|iOS|SwiftUI)|\s+(?:iOS|UI|developer))/ },
  // Brand names that are also ordinary English words. Match the capitalised
  // product form (or reject the verb usage) so "excel in this role",
  // "throughout the workday" and "sketch an idea" are not stored as skills.
  { label: 'Excel', pattern: /(?<![A-Za-z0-9_+#.])[Ee]xcel(?![A-Za-z0-9_+#.])(?!\s+(?:at|in|as)\b)/ },
  {
    label: 'Workday',
    pattern: /\bWorkday\b(?!\s+(?:Global Grade|Job Requisition|Job ID|Req ID|Grade|Job Family|Job Profile|Job Code|Job Posting|Job Title))/,
  },
  { label: 'Sketch', pattern: /\bSketch\b/ },
  { label: 'Notion', pattern: /\bNotion\b/ },
];

export interface SkillExtractionOptions {
  /** Job title: matched skills get highest priority (never truncated past limit). */
  title?: string | null;
  /** Structured qualifications / requirements text: ranked ahead of generic intro prose. */
  priorityText?: string | null;
  /** Employer name: suppresses self-tagging employer's own product name when only in company intro. */
  company?: string | null;
}

const EMPLOYER_BRAND_SKILL_TOKENS: ReadonlySet<string> = new Set([
  'oracle',
  'salesforce',
  'sap',
  'databricks',
  'snowflake',
  'workday',
  'servicenow',
  'hubspot',
  'crowdstrike',
  'palo alto networks',
  'okta',
  'datadog',
  'splunk',
  'grafana',
  'new relic',
  'sentry',
  'shopify',
  'webflow',
  'zendesk',
  'braze',
  'klaviyo',
  'factset',
  'bloomberg',
  'anaplan',
  'blackline',
  'workiva',
  'coupa',
  'netsuite',
  'mongodb',
  'redis',
  'elastic',
  'figma',
  'notion',
  'tableau',
  'looker',
]);

function isEmployerSelfBrand(label: string, company: string | null | undefined): boolean {
  const co = String(company ?? '').trim().toLowerCase();
  if (!co) return false;
  const key = label.toLowerCase();
  if (!EMPLOYER_BRAND_SKILL_TOKENS.has(key)) return false;
  // Match exact or leading employer brand name (e.g. "Oracle", "Oracle Corporation", "SAP SE", "Salesforce, Inc.")
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`).test(co);
}

/**
 * Extract concrete technical/functional skills from JD text using exact boundary matching.
 * Supports title + qualifications priority ranking and employer self-tagging suppression (S12-3).
 */
export function extractSkillsFromDescription(
  text: string,
  limit = 16,
  options?: SkillExtractionOptions,
): string[] {
  const source = String(text || '').trim();
  const titleStr = String(options?.title || '').trim();
  const priorityStr = String(options?.priorityText || '').trim();
  if ((!source && !titleStr && !priorityStr) || limit <= 0) return [];

  const fullContext = [titleStr, priorityStr, source].filter(Boolean).join('\n');
  const matches = new Map<string, { tier: number; index: number; label: string }>();

  for (const spec of SKILL_SPECS) {
    if (isGenericNoiseSkill(spec.label)) continue;
    if (spec.contextGuard && !spec.contextGuard(fullContext)) continue;

    const selfBrand = isEmployerSelfBrand(spec.label, options?.company);
    let tier = -1;
    let idx = -1;

    const titleMatch = titleStr ? spec.pattern.exec(titleStr) : null;
    if (titleMatch) {
      tier = 0;
      idx = titleMatch.index;
    } else if (priorityStr) {
      const prioMatch = spec.pattern.exec(priorityStr);
      if (prioMatch) {
        tier = 1;
        idx = prioMatch.index;
      }
    }

    if (tier === -1 && source && !selfBrand) {
      const bodyMatch = spec.pattern.exec(source);
      if (bodyMatch) {
        tier = 2;
        idx = bodyMatch.index;
      }
    }

    if (tier === -1) continue;
    const key = spec.label.toLowerCase();
    const prev = matches.get(key);
    if (!prev || tier < prev.tier || (tier === prev.tier && idx < prev.index)) {
      matches.set(key, { tier, index: idx, label: spec.label });
    }
  }

  return [...matches.values()]
    .sort((a, b) => (a.tier - b.tier) || (a.index - b.index))
    .slice(0, limit)
    .map((item) => item.label);
}

export type ExtractedEmploymentType = 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary';

const STRUCTURED_EMPLOYMENT_LABEL_RE =
  /^\s*(?:employment\s+type|job\s+type|work\s+type|contract\s+type|position\s+type|schedule|commitment|type\s+de\s+contrat|vertragsart)\s*[:：]\s*([^\n]{1,80})$/gim;

function parseEmploymentToken(raw: string): ExtractedEmploymentType | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const hits = new Set<ExtractedEmploymentType>();
  if (/\b(?:intern|internship|co-?op|stage|praktikum)\b/.test(s)) hits.add('Internship');
  if (/\b(?:part[- _]?time|prn|temps\s+partiel|teilzeit)\b/.test(s)) hits.add('Part-time');
  if (/\b(?:contract(?:or)?|freelance|fixed[- ]?term|contingent|cdd)\b/.test(s)) hits.add('Contract');
  if (/\b(?:temporary|temp|seasonal)\b/.test(s)) hits.add('Temporary');
  if (/\b(?:full[- _]?time|permanent|regular|salaried|cdi|temps\s+plein|vollzeit|unbefristet)\b/.test(s)) hits.add('Full-time');
  return hits.size === 1 ? [...hits][0] : null;
}

/**
 * Conservatively extract employment type from explicit title markers,
 * structured metadata lines, or unambiguous narrative statements.
 * Returns null if multiple conflicting types appear.
 */
export function extractEmploymentTypeFromText(
  text: string | null | undefined,
  title?: string | null,
): ExtractedEmploymentType | null {
  const titleStr = String(title || '').trim();
  if (titleStr) {
    const titleHits = new Set<ExtractedEmploymentType>();
    if (/\b(?:intern|internship|co-?op)\b/i.test(titleStr)) titleHits.add('Internship');
    if (/\b(?:part[- ]?time|temps\s+partiel|teilzeit)\b/i.test(titleStr)) titleHits.add('Part-time');
    if (/\b(?:contractor|fixed[- ]?term|cdd)\b|\(\s*contract\s*\)/i.test(titleStr)) titleHits.add('Contract');
    if (/\b(?:seasonal|temporary)\b|\(\s*temp\s*\)/i.test(titleStr)) titleHits.add('Temporary');
    if (/\b(?:full[- ]?time|temps\s+plein|vollzeit|cdi)\b/i.test(titleStr)) titleHits.add('Full-time');
    if (titleHits.size === 1) return [...titleHits][0];
    if (titleHits.size > 1) return null;
  }

  const source = String(text || '').trim();
  if (!source) return null;

  const labeledHits = new Set<ExtractedEmploymentType>();
  STRUCTURED_EMPLOYMENT_LABEL_RE.lastIndex = 0;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = STRUCTURED_EMPLOYMENT_LABEL_RE.exec(source)) !== null) {
    const parsed = parseEmploymentToken(labelMatch[1] ?? '');
    if (parsed) labeledHits.add(parsed);
  }
  if (labeledHits.size === 1) return [...labeledHits][0];
  if (labeledHits.size > 1) return null;

  const narrativeHits = new Set<ExtractedEmploymentType>();
  if (/\b(?:this\s+is\s+an?\s+(?:full[- ]?time|permanent)|full[- ]?time\s+(?:permanent\s+)?(?:position|role|opportunity|employment|employee|job)|permanent\s+full[- ]?time|contrat\s+[àa]\s+dur[ée]e\s+ind[ée]termin[ée]e|unbefristet(?:e|en)?\s+(?:stelle|anstellung)\s+in\s+vollzeit)\b/i.test(source)) {
    narrativeHits.add('Full-time');
  }
  if (/\b(?:this\s+is\s+a\s+part[- ]?time|part[- ]?time\s+(?:position|role|opportunity|employment|schedule|job))\b/i.test(source)) {
    narrativeHits.add('Part-time');
  }
  if (/\b(?:this\s+is\s+a\s+(?:fixed[- ]?term|contract)\s+(?:position|role|opportunity)|fixed[- ]?term\s+contract\s+(?:role|position|of)|contrat\s+[àa]\s+dur[ée]e\s+d[ée]termin[ée]e)\b/i.test(source)) {
    narrativeHits.add('Contract');
  }
  if (/\b(?:this\s+is\s+a\s+(?:temporary|seasonal)\s+(?:position|role|opportunity))\b/i.test(source)) {
    narrativeHits.add('Temporary');
  }
  if (/\b(?:this\s+is\s+an?\s+(?:paid\s+|summer\s+|fall\s+|spring\s+)?internship\b|internship\s+(?:position|role|program|opportunity))\b/i.test(source)) {
    narrativeHits.add('Internship');
  }

  return narrativeHits.size === 1 ? [...narrativeHits][0] : null;
}

/**
 * Extract missing salary, experience, workplace mode, employment type, and skills from clean JD text (zero AI).
 */
export function extractFieldsFromDescription(
  text: string,
  title?: string | null,
  region?: string | null,
  countryCode?: string | null,
): ExtractedJobFields {
  return {
    salary: extractSalaryFromDescription(text, { countryCode, region }),
    experience: extractExperienceFromDescription(text),
    workplaceType: extractWorkplaceFromDescription(text, title, region),
    employmentType: extractEmploymentTypeFromText(text, title),
    skills: extractSkillsFromDescription(text, 16, { title }),
  };
}
