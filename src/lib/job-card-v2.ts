/**
 * Job card v2 view model — the "refined posting" contract.
 *
 * Background: the v1 card (`job-card.ts`) answers "what is this job" with five
 * facts. The 2026-12 benchmark against Jobright showed that users decide with a
 * wider set: who the employer *is* (one-liner, industry, size), how the work is
 * arranged (remote/hybrid/onsite, seniority), and whether the money and the visa
 * are actually there. This module turns whatever the catalogue has into that
 * wider model.
 *
 * Rules kept from v1, because they are what keeps the card honest:
 *   - every formatter returns null rather than guessing;
 *   - a missing field is a *state* ("not listed"), not an absent row — the UI
 *     says so explicitly instead of quietly dropping the line;
 *   - sponsorship is only ever "explicit", "likely" (company history) or
 *     "unknown"; never a fabricated "no".
 *
 * Everything here is pure and side-effect free so it can be unit tested without
 * a browser, and so the same model can feed the list, the detail page and the
 * SEO payload.
 */

import {
  titleCaseSkill,
  type CardJobInput,
} from './job-card';
import { parseSalaryRangeDetailed } from './salary-parse';
import { isCurrencyCompatibleWithCountry } from './salary-currency';
import {
  resolveEmploymentKindForDisplay,
  type EmploymentKindCode,
} from './job-employment-kind';
import { parseJobLocations, stripCityBuildingSuffix } from './job-location';

/* ------------------------------------------------------------------- types */

export type WorkModel = 'remote' | 'hybrid' | 'onsite';

export type SeniorityLevel = 'intern' | 'entry' | 'mid' | 'senior' | 'lead';

export type SponsorKind = 'explicit' | 'likely' | 'no' | 'unknown';

export type SponsorBasis = 'jd' | 'company_history' | null;

export type SalaryInterval = 'year' | 'month' | 'hour';

/**
 * Listing status as the employer master stores it (0183). `unknown` is a real
 * state, not a missing value: most companies simply are not listed anywhere and
 * a private company must not be rendered as "not listed".
 */
export type ListedStatus = 'public' | 'private' | 'unknown';

export interface SalaryView {
  min: number;
  max: number | null;
  currency: string;
  interval: SalaryInterval;
}

export interface CompanyMeta {
  /** Stable slug used for links and monogram colours. */
  id: string;
  name: string;
  logoUrl: string | null;
  logoFallbackUrl: string | null;
  /** One sentence: what the company does. */
  oneLiner: string | null;
  industry: string[];
  headquarters: string | null;
  employeeRange: string | null;
  fundingStage: string | null;
  /** 0183 employer profile: public/private/unknown, never guessed. */
  listedStatus: ListedStatus;
  /** Stock code as filed (e.g. "GOOGL"); null when not listed or not known. */
  ticker: string | null;
  /** Exchange the ticker trades on (e.g. "NASDAQ"). */
  exchange: string | null;
  /** Employer homepage, exactly as stored (no scheme invented). */
  website: string | null;
  /** Head count as an integer; null when the source has only a size band. */
  employees: number | null;
}

export interface SkillSignal {
  name: string;
  /** True when the posting lists it under hard requirements. */
  must: boolean;
}

export interface SponsorshipSignal {
  kind: SponsorKind;
  basis: SponsorBasis;
  sponsorshipTier?: 'strong' | 'limited' | null;
  reason?: string | null;
  quote?: string | null;
  program?: string | null;
  filings3yr?: number | null;
  initialApprovals3yr?: number | null;
  approvalRate?: number | null;
  licenseRating?: string | null;
  fiscalYears?: string[] | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  countryScope?: string | null;
  notApplicable?: boolean;
}

export interface JobCardV2Model {
  id: string;
  title: string;
  company: CompanyMeta;
  location: {
    label: string | null;
    /** Additional distinct locations ("+2"). */
    extra: number;
    /** Set when the source only says "3 Locations" instead of naming them. */
    count: number | null;
    workModel: WorkModel | null;
  };
  level: SeniorityLevel | null;
  employment: EmploymentKindCode | null;
  /** null means "not listed" — render it, do not hide it. */
  salary: SalaryView | null;
  postedAt: string | null;
  sponsorship: SponsorshipSignal;
  skills: SkillSignal[];
  applyUrl: string | null;
  detailHref: string;
  isActive: boolean;
}

export interface CompanyMetaInput {
  name?: string | null;
  id?: string | null;
  logo_url?: string | null;
  logo_fallback_url?: string | null;
  short_desc?: string | null;
  one_liner?: string | null;
  industry?: string | string[] | null;
  headquarters?: string | null;
  employee_range?: string | null;
  funding_stage?: string | null;
  // 0183 company profile columns, snake_case as PostgREST returns them. Every
  // caller that predates the migration can omit them; the reader fills the
  // documented defaults instead of failing.
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  website?: string | null;
  /**
   * JSON number only. A numeric string is *not* coerced: the API contract says
   * integer-or-null, and silently turning "about 500" into 500 would fabricate
   * a head count the employer never stated.
   */
  employees?: number | string | null;
}

export interface CompanySponsorshipHistory {
  /** Similar-role LCAs filed by this employer in the last three years. */
  similarRolesLastThreeYears?: number | null;
  lastYear?: number | null;
  sponsorshipTier?: 'strong' | 'limited' | null;
  program?: string | null;
  filings3yr?: number | null;
  initialApprovals3yr?: number | null;
  approvalRate?: number | null;
  licenseRating?: string | null;
  fiscalYears?: string[] | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
}

export interface JobCardV2Input extends CardJobInput {
  workplace_type?: string | null;
  /** Structured city parsed upstream (0191); used to strip campus/building suffixes without dropping state/country. */
  city?: string | null;
  /** Canonical value once 0181 has backfilled the column. */
  employment_kind?: string | null;
  /**
   * Legacy spelling. Kept in the contract because most rows still only carry
   * `job_type`; the resolver folds it into the same code the filter uses.
   */
  job_type?: string | null;
  /** Pre-resolved logo candidates; the fallback path when no company_meta is joined. */
  logo_url?: string | null;
  logo_fallback_url?: string | null;
  company_meta?: CompanyMetaInput | null;
  company_sponsorship_history?: CompanySponsorshipHistory | null;
  country_code?: string | null;
  is_active?: boolean | null;
}

/* --------------------------------------------------------------- utilities */

export function slugifyCompany(raw: string | null | undefined): string {
  const value = (raw ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(incorporated|corporation|company|limited|holdings|group)\b/g, '')
    .replace(/\b(inc|corp|co|ltd|llc)\.?\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
  return value || 'company';
}

function toFinite(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/* -------------------------------------------------------------- work model */

const NOT_REMOTE_PATTERN = /\b(?:not|no|non)[\s-]+(?:a\s+)?(?:remote|work\s*from\s*home|wfh|telecommut\w*)\b|\bremote(?:\s+work)?(?:\s+available|\s+eligible|\s+option)?\s*[:=-]\s*(?:no|false|n\/a|none|not\s+available)\b|\bunable\s+to\s+support\s+remote\b/i;
const HYBRID_PATTERN = /\bhybrid\b|\bpartially\s+remote\b|\bflex(ible)?\s+(office|work)\b|混合|弹性办公/i;
const REMOTE_PATTERN = /\bremote\b|\bwork\s*from\s*home\b|\bwfh\b|\bhome[\s-]?office\b|\banywhere\b|远程|遠端|居家/i;
const ONSITE_PATTERN = /\bon[\s-]?site\b|\bin[\s-]?office\b|\boffice[\s-]based\b|\bin[\s-]?person\b|\bfield[\s-]?based\b|坐班|现场办公/i;

/**
 * Work arrangement is stated in whichever field the source happened to fill:
 * `workplace_type` for connector rows, the location text for feed rows, the
 * employment category for a few hand-entered ones.
 */
export function readWorkModel(
  ...values: Array<string | null | undefined>
): WorkModel | null {
  for (const value of values) {
    const text = (value ?? '').trim();
    if (!text) continue;
    // Hybrid always takes precedence over remote ("Hybrid / Remote", "Hybrid (2 days remote)").
    if (HYBRID_PATTERN.test(text)) return 'hybrid';
    const remoteNegated = NOT_REMOTE_PATTERN.test(text);
    if (!remoteNegated && REMOTE_PATTERN.test(text)) return 'remote';
    if (ONSITE_PATTERN.test(text) || remoteNegated) return 'onsite';
  }
  return null;
}

/* --------------------------------------------------------------- seniority */

const TITLE_RULES: Array<[SeniorityLevel, RegExp]> = [
  ['intern', /\bintern(ship)?\b|\bco-?op\b|\bplacement\b|实习|實習/i],
  ['lead', /\bprincipal\b|\bstaff\b|\blead\b|\bhead\s+of\b|\bdirector\b|\bvp\b|\bvice\s+president\b|\bpartner\b|\bchief\b|\bgeneral\s+counsel\b|负责人|負責人/i],
  ['senior', /\bsenior\b|\bsr\.?\b|-iii\b|\biii\b|\biv\b|高级|高級/i],
  ['entry', /\bnew\s*grad(uate)?\b|\bgraduate\b|\bentry[\s-]?level\b|\bjunior\b|\bjr\.?\b|校招|应届|應屆/i],
];

const ENTRY_ASSOCIATE_ROLE_RE = /\bassociate\s+(?:software|product|data|research|systems?|network|security|qa|test|support|operations?|marketing|sales|retail|store|analyst|engineer|developer|designer|scientist|consultant|accountant)\b|\b(?:sales|retail|store|research|operations?)\s+associate\b/i;
const SENIOR_ASSOCIATE_GUARD_RE = /\b(?:director|vp|vice\s+president|partner|counsel|manager|principal|staff|lead|senior|sr\.?|executive)\b/i;

/**
 * Title beats years: postings routinely say "Senior" while the body asks for
 * three years, and a title is what the candidate self-selects on.
 */
export function readSeniority(
  title: string | null | undefined,
  minYears?: number | string | null,
  maxYears?: number | string | null,
): SeniorityLevel | null {
  const text = (title ?? '').trim();
  const min = toFinite(minYears);
  const max = toFinite(maxYears);
  if (text) {
    for (const [level, pattern] of TITLE_RULES) {
      if (pattern.test(text)) return level;
    }
    if (
      /\bassociate\b/i.test(text)
      && !SENIOR_ASSOCIATE_GUARD_RE.test(text)
      && ENTRY_ASSOCIATE_ROLE_RE.test(text)
      && (min === null || min < 3)
    ) {
      return 'entry';
    }
  }
  if (min === null && max === null) return null;
  const floor = min ?? max ?? 0;
  if (floor >= 8) return 'lead';
  if (floor >= 5) return 'senior';
  if (floor >= 2) return 'mid';
  return 'entry';
}

/* ------------------------------------------------------------------ salary */

export interface ReadSalaryViewOptions {
  countryCode?: string | null;
  /** When true, returns null if the resolved currency does not belong to `countryCode`. */
  hideNonLocalCurrency?: boolean;
}

export function readSalaryView(
  raw: string | null | undefined,
  options: ReadSalaryViewOptions = {},
): SalaryView | null {
  const { parsed } = parseSalaryRangeDetailed(raw, {
    inferHourly: true,
    countryCode: options.countryCode,
  });
  if (!parsed || parsed.min == null) return null;
  const currency = (parsed.currency ?? 'USD').toUpperCase();
  if (
    options.hideNonLocalCurrency
    && options.countryCode
    && !isCurrencyCompatibleWithCountry(currency, options.countryCode)
  ) {
    return null;
  }
  const interval: SalaryInterval =
    parsed.period === 'hour' ? 'hour' : parsed.period === 'month' ? 'month' : 'year';
  const needsAnnual = interval === 'year' && parsed.period !== null && parsed.period !== 'year';
  const lo = needsAnnual ? (parsed.annualMin ?? parsed.min) : parsed.min;
  const rawHi = needsAnnual ? (parsed.annualMax ?? parsed.max) : parsed.max;
  const hi = rawHi != null && rawHi > lo ? rawHi : null;
  return {
    min: lo,
    max: hi,
    currency,
    interval,
  };
}

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  SGD: 'S$',
  HKD: 'HK$',
  AUD: 'A$',
  CAD: 'CA$',
  NZD: 'NZ$',
  TWD: 'NT$',
  CHF: 'CHF ',
  CNY: '¥',
  RMB: '¥',
  JPY: '¥',
  KRW: '₩',
};

function compactAmount(value: number, interval: SalaryInterval): string {
  if (interval === 'hour') {
    return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
  }
  if (value >= 1000) {
    const thousands = value / 1000;
    return Number.isInteger(thousands) ? `${thousands}K` : `${thousands.toFixed(1)}K`;
  }
  return String(Math.round(value));
}

/**
 * "$157K–184K/yr" / "¥25K–35K/月". A single symbol for the range keeps the line
 * short enough to sit beside location and seniority.
 */
export function formatSalaryView(
  salary: SalaryView | null,
  locale: string = 'zh-CN',
): string | null {
  if (!salary) return null;
  const zh = locale.toLowerCase().startsWith('zh');
  const symbol = CURRENCY_SYMBOL[salary.currency] ?? '$';
  const unit = salary.interval === 'year' ? (zh ? '/年' : '/yr')
    : salary.interval === 'month' ? (zh ? '/月' : '/mo')
      : (zh ? '/时' : '/hr');
  const low = `${symbol}${compactAmount(salary.min, salary.interval)}`;
  if (salary.max === null || salary.max === salary.min) return `${low}${unit}`;
  return `${low}–${compactAmount(salary.max, salary.interval)}${unit}`;
}

/* ------------------------------------------------------------------- time */

/**
 * Minute-level freshness is a product signal, so this is deliberately more
 * granular than v1's formatter: "15 分钟前" is what makes the board feel live.
 */
export function formatRelativeTime(
  iso: string | null | undefined,
  locale: string = 'zh-CN',
  now: number = Date.now(),
): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const diff = then - now;
  const abs = Math.abs(diff);
  const zh = locale.toLowerCase().startsWith('zh');
  if (abs < 60_000) return zh ? '刚刚' : 'just now';
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 365 * 24 * 3600_000],
    ['month', 30 * 24 * 3600_000],
    ['day', 24 * 3600_000],
    ['hour', 3600_000],
    ['minute', 60_000],
  ];
  for (const [unit, ms] of units) {
    if (abs >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return zh ? '刚刚' : 'just now';
}

/* ----------------------------------------------------------------- skills */

interface StructuredWithSections {
  sections?: Partial<Record<string, unknown>>;
  facets?: {
    skills?: unknown;
    education_level?: unknown;
    education_preferred?: unknown;
    education_field?: unknown;
  };
}

/* ------------------------------------------------------------- education */

export type DegreeLevel = 'high_school' | 'associate' | 'bachelor' | 'master' | 'doctorate';

export interface EducationSignal {
  level: DegreeLevel | null;
  preferred?: DegreeLevel | null;
  field: string | null;
}

const DEGREE_RULES: Array<[DegreeLevel, RegExp]> = [
  ['bachelor', /\b(bachelor'?s?|b\.?s\.?c\.?|b\.a\.|b\.?eng|undergraduate\s+degree|university\s+degree)\b/i],
  ['master', /\b(master'?s?(?:\s+degree)?|^master$|m\.?s\.?c\.?|mba|m\.?eng|m\.a\.)\b/i],
  ['doctorate', /\b(ph\.?\s?d|doctora(te|l)|d\.?phil)\b/i],
  ['associate', /\b(^associate$|associate'?s?\s+degree|a\.a\.s\.?)\b/i],
  ['high_school', /\b(high[_\s]+school|ged)\b/i],
];

function matchNormalizedDegree(raw: string): DegreeLevel | null {
  if (!raw) return null;
  const exact = raw.toLowerCase();
  if (exact === 'phd' || exact === 'doctorate') return 'doctorate';
  if (exact === 'master') return 'master';
  if (exact === 'bachelor') return 'bachelor';
  if (exact === 'associate') return 'associate';
  if (exact === 'high_school') return 'high_school';
  for (const [candidate, pattern] of DEGREE_RULES) {
    if (pattern.test(raw)) return candidate;
  }
  return null;
}

/**
 * Degree level as the parser wrote it ("master", "Bachelor's degree", "PhD"),
 * normalised to one of five buckets. Anything else is left null rather than
 * guessed — the posting simply did not say.
 */
export function readEducation(structured: unknown): EducationSignal {
  if (!structured || typeof structured !== 'object') return { level: null, field: null };
  const facets = (structured as StructuredWithSections).facets;
  const rawLevel = typeof facets?.education_level === 'string' ? facets.education_level.trim() : '';
  const rawPref = typeof facets?.education_preferred === 'string' ? facets.education_preferred.trim() : '';
  const rawField = typeof facets?.education_field === 'string' ? facets.education_field.trim() : '';

  const level = matchNormalizedDegree(rawLevel);
  const preferred = matchNormalizedDegree(rawPref);

  return {
    level,
    ...(preferred ? { preferred } : {}),
    field: rawField && rawField.length <= 80 ? rawField : null,
  };
}

/* ---------------------------------------------------------- section sizes */

export interface SectionCounts {
  responsibilities: number;
  requirements: number;
  preferred: number;
  benefits: number;
}

/**
 * How much substance the posting actually carries. Used by the detail page's
 * "at a glance" block, which stands in for `overview` (that column is empty for
 * essentially every feed row).
 */
export function readSectionCounts(structured: unknown): SectionCounts {
  const counts: SectionCounts = { responsibilities: 0, requirements: 0, preferred: 0, benefits: 0 };
  if (!structured || typeof structured !== 'object') return counts;
  const sections = (structured as StructuredWithSections).sections;
  if (!sections) return counts;
  for (const key of Object.keys(counts) as Array<keyof SectionCounts>) {
    const items = sections[key];
    counts[key] = Array.isArray(items)
      ? items.filter((item) => typeof item === 'string' && item.trim().length > 0).length
      : 0;
  }
  return counts;
}

/**
 * Skills as signals, not decoration: `must` is true when the term also appears
 * in the hard-requirements section, which is what the "你能投吗" scan needs.
 */
export function readSkillSignals(
  structured: unknown,
  limit = 6,
): SkillSignal[] {
  if (!structured || typeof structured !== 'object') return [];
  const payload = structured as StructuredWithSections;
  const raw = payload.facets?.skills;
  if (!Array.isArray(raw)) return [];

  const requirementText = Array.isArray(payload.sections?.requirements)
    ? (payload.sections?.requirements as unknown[])
      .filter((item): item is string => typeof item === 'string')
      .join(' ')
      .toLowerCase()
    : '';

  const seen = new Set<string>();
  const out: SkillSignal[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const name = titleCaseSkill(entry.trim());
    if (!name || name.length < 2 || name.length > 32) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, must: requirementText.length > 0 && requirementText.includes(key) });
    if (out.length >= limit) break;
  }
  return out;
}

/* ------------------------------------------------------------ sponsorship */

/**
 * Two informative states, one absence:
 *   explicit — the posting itself says it sponsors (quoted from the JD);
 *   likely   — it does not say, but the employer has a sponsorship record;
 *   no       — the posting says it does not;
 *   unknown  — nothing. Never rendered as "no".
 */
export function readSponsorshipV2(
  state: string | null | undefined,
  evidence: CardJobInput['field_evidence'],
  history?: CompanySponsorshipHistory | null,
  countryCode?: string | null,
): SponsorshipSignal {
  const normalised = (state ?? '').trim().toLowerCase();
  const entry = evidence?.fields?.sponsorship;
  const inferred = entry?.status === 'pending_recheck' || entry?.source === 'official_description_inferred';
  const quote = typeof entry?.quote === 'string' && entry.quote.trim() ? entry.quote.trim() : null;
  const reason = typeof entry?.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : null;
  const cc = (countryCode ?? '').trim().toUpperCase() || null;
  const historical = (history?.similarRolesLastThreeYears ?? 0) > 0 || (history?.filings3yr ?? 0) > 0 || Boolean(history?.licenseRating);

  const historyMeta = history
    ? {
      ...(history.sponsorshipTier ? { sponsorshipTier: history.sponsorshipTier } : {}),
      ...(history.program ? { program: history.program } : {}),
      ...(history.filings3yr != null ? { filings3yr: history.filings3yr } : {}),
      ...(history.initialApprovals3yr != null ? { initialApprovals3yr: history.initialApprovals3yr } : {}),
      ...(history.approvalRate != null ? { approvalRate: history.approvalRate } : {}),
      ...(history.licenseRating ? { licenseRating: history.licenseRating } : {}),
      ...(history.fiscalYears && history.fiscalYears.length > 0 ? { fiscalYears: history.fiscalYears } : {}),
      ...(history.sourceName ? { sourceName: history.sourceName } : {}),
      ...(history.sourceUrl ? { sourceUrl: history.sourceUrl } : {}),
      ...(cc ? { countryScope: cc } : {}),
    }
    : {};

  if (normalised === 'no') {
    return {
      kind: 'no',
      basis: 'jd',
      ...(reason ? { reason } : {}),
      ...(quote ? { quote } : {}),
    };
  }
  if (normalised === 'yes') {
    if (inferred) {
      return {
        kind: 'likely',
        basis: 'company_history',
        ...(reason ? { reason } : {}),
        ...(quote ? { quote } : {}),
        ...historyMeta,
      };
    }
    return {
      kind: 'explicit',
      basis: 'jd',
      ...(reason ? { reason } : {}),
      ...(quote ? { quote } : {}),
    };
  }
  if (historical) {
    return {
      kind: 'likely',
      basis: 'company_history',
      ...historyMeta,
    };
  }
  if (cc === 'CN') {
    return { kind: 'unknown', basis: null, notApplicable: true, countryScope: 'CN' };
  }
  return { kind: 'unknown', basis: null };
}

/* ----------------------------------------------------------------- overview */

const BULLET_START = /^\s*(?:[-*•·▪◦–—]|\d+[.)]|[a-z][.)])\s+/i;
const HEADING_END = /:\s*$/;

function stripMarkup(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    // Keep list structure: a stripped <li> would otherwise read as a sentence.
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function looksLikeProse(block: string): boolean {
  if (block.length < 40) return false;
  if (HEADING_END.test(block) && block.length < 80) return false;
  const lines = block.split('\n').filter(Boolean);
  const bullets = lines.filter((line) => BULLET_START.test(line)).length;
  // A wall of bullets is a list, not a summary; a couple of bullets inside a
  // paragraph is fine ("We offer: …" style intros).
  return bullets <= Math.max(1, Math.floor(lines.length * 0.3));
}

/**
 * The first readable paragraph of the posting, verbatim.
 *
 * `jobs.overview` is empty for essentially every feed row, so the detail page
 * has no summary to show. Rather than generating one, take the opening prose of
 * the description the employer actually wrote — it is a quote, not an inference,
 * and the UI labels it as such.
 */
export function readOverview(description: string | null | undefined, limit = 420): string | null {
  const text = stripMarkup((description ?? '').trim());
  if (text.length < 40) return null;

  const blocks = text.split(/\n\s*\n|\n(?=\s*(?:[-*•·▪◦]|\d+[.)]))/).map((block) => block.trim()).filter(Boolean);
  const paragraph = blocks.find(looksLikeProse);
  if (!paragraph) return null;

  const flat = paragraph.replace(/\s*\n\s*/g, ' ').trim();
  if (flat.length <= limit) return flat;

  // Cut on a sentence boundary so the quote never ends mid-word.
  const window = flat.slice(0, limit);
  const lastStop = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '), window.lastIndexOf('。'), window.lastIndexOf('！'));
  const cut = lastStop > limit * 0.6 ? window.slice(0, lastStop + 1) : window;
  return `${cut.trimEnd()}…`;
}

/* --------------------------------------------------------------- company */

const INDUSTRY_SPLIT = /[,，/|、;；]+/;

export function readIndustry(raw: string | string[] | null | undefined, limit = 3): string[] {
  if (!raw) return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(INDUSTRY_SPLIT);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const value = String(part ?? '').trim();
    if (!value || value.length > 32) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Exactly three states. Values arrive from the master table, an old row, or a
 * hand-curated list, so anything unrecognised (including casing variants such
 * as "PUBLIC") collapses to `unknown` rather than leaking a fifth value into
 * the UI's switch.
 */
export function readListedStatus(raw: string | null | undefined): ListedStatus {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'public' || value === 'private') return value;
  return 'unknown';
}

/** Trimmed text, or null for blank/whitespace-only/non-string values. */
function readOptionalText(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value === '' ? null : value;
}

/**
 * Head count is only ever a positive integer. `0` means "not captured" in the
 * extraction pipeline, negatives are parse artifacts, and strings are not
 * coerced (see `CompanyMetaInput.employees`).
 */
export function readEmployees(raw: number | string | null | undefined): number | null {
  if (typeof raw !== 'number') return null;
  if (!Number.isInteger(raw) || raw <= 0) return null;
  return raw;
}

export function readCompanyMeta(
  company: string | null | undefined,
  meta: CompanyMetaInput | null | undefined,
  fallbackLogoUrl?: string | null,
  fallbackLogoBackupUrl?: string | null,
): CompanyMeta {
  const name = (meta?.name || company || '').trim();
  const oneLiner = (meta?.one_liner || meta?.short_desc || '').trim() || null;
  return {
    id: (meta?.id || '').trim() || slugifyCompany(name),
    name: name || '未知公司',
    logoUrl: meta?.logo_url?.trim() || fallbackLogoUrl?.trim() || null,
    logoFallbackUrl: meta?.logo_fallback_url?.trim() || fallbackLogoBackupUrl?.trim() || null,
    oneLiner: oneLiner && oneLiner.length > 160 ? `${oneLiner.slice(0, 158).trimEnd()}…` : oneLiner,
    industry: readIndustry(meta?.industry),
    headquarters: (meta?.headquarters || '').trim() || null,
    employeeRange: (meta?.employee_range || '').trim() || null,
    fundingStage: (meta?.funding_stage || '').trim() || null,
    listedStatus: readListedStatus(meta?.listed_status),
    ticker: readOptionalText(meta?.ticker),
    exchange: readOptionalText(meta?.exchange),
    website: readOptionalText(meta?.website),
    employees: readEmployees(meta?.employees),
  };
}

/* ------------------------------------------------------------------ model */

/**
 * Split "Seattle, WA; Bellevue, WA" into distinct locations. A comma alone is
 * part of one location ("Seattle, WA"), so only the real multi-location
 * separators split; a long comma run such as "Seattle, WA, Bellevue, WA" is
 * paired back up instead of yielding four fragments.
 */
export function readLocations(raw: string | null | undefined): string[] {
  return parseJobLocations(raw);
}

export function buildJobCardV2(job: JobCardV2Input): JobCardV2Model {
  const rawLocations = readLocations(job.region);
  const locations = job.city
    ? rawLocations.map((loc) => stripCityBuildingSuffix(loc, job.city))
    : rawLocations;
  // Feeds collapse multi-site postings to "3 Locations"; keep the count, but let
  // the UI localise it instead of printing the raw English label.
  const bulkLocations = /^(\d+)\s*locations?$/i.exec((job.region ?? '').trim());
  // One resolver for the list card and the detail page: the DB canonical column
  // first (after 0181), then the legacy `job_type`, then the raw employment
  // fields. `unknown` is hidden here because the chip has nothing to say.
  const employment = resolveEmploymentKindForDisplay(
    job.employment_kind,
    job.job_type,
    job.employment_type,
    job.employment_category,
  );
  const salary = readSalaryView(job.salary_range, {
    countryCode: job.country_code,
    hideNonLocalCurrency: true,
  });
  const id = job.id === null || job.id === undefined ? '' : String(job.id);

  return {
    id,
    title: (job.title ?? '').trim() || '未命名岗位',
    company: readCompanyMeta(job.company, job.company_meta, job.logo_url, job.logo_fallback_url),
    location: {
      label: bulkLocations ? null : locations[0] ?? null,
      extra: bulkLocations ? 0 : Math.max(0, locations.length - 1),
      count: bulkLocations ? Number(bulkLocations[1]) : null,
      workModel: readWorkModel(job.workplace_type, job.region, job.employment_category, job.employment_type),
    },
    level: readSeniority(job.title, job.experience_min_years, job.experience_max_years),
    employment,
    salary,
    postedAt: job.posted_at ?? job.first_seen_at ?? job.created_at ?? null,
    sponsorship: readSponsorshipV2(job.sponsorship, job.field_evidence, job.company_sponsorship_history, job.country_code),
    skills: readSkillSignals(job.requirements_structured, 6),
    applyUrl: (job.apply_url ?? job.job_url ?? job.source_url ?? '').trim() || null,
    detailHref: id ? `/jobs/${id}` : '#',
    isActive: job.is_active !== false,
  };
}
