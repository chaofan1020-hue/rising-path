/**
 * Job card view model: the handful of facts a seeker needs at a glance.
 *
 * The product decision (2026-12-02) is that the site shows a small, dense card and
 * sends people to the company's own posting for everything else, so this module owns
 * the whole "what does the card say" contract:
 *
 *   title, company, location
 *   sponsorship (always rendered, three states incl. 未注明)
 *   experience, employment kind, posted age, top skills, salary
 *
 * Everything here is pure so it can be unit tested without a browser, and every
 * formatter returns null rather than guessing: a card with fewer chips is better
 * than a card with a wrong chip.
 */

export type SponsorshipState = 'yes' | 'no' | 'unknown';

export type EmploymentKind = 'full_time' | 'part_time' | 'contract' | 'internship';

export interface SalaryRange {
  min: number;
  max: number | null;
  currency: string;
  interval: 'year' | 'month' | 'hour';
}

export interface CardJobInput {
  id?: number | string | null;
  title?: string | null;
  company?: string | null;
  region?: string | null;
  sponsorship?: string | null;
  employment_type?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | string | null;
  experience_max_years?: number | string | null;
  experience_requirement?: string | null;
  salary_range?: string | null;
  posted_at?: string | null;
  first_seen_at?: string | null;
  created_at?: string | null;
  job_url?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
  requirements_structured?: { facets?: { skills?: unknown } } | null;
  field_evidence?: { fields?: Record<string, { status?: string | null; source?: string | null; quote?: string | null; reason?: string | null }> } | null;
}

export interface JobCardModel {
  id: number | string | null;
  title: string;
  company: string;
  location: string | null;
  sponsorship: { state: SponsorshipState; inferred: boolean };
  experience: string | null;
  employment: EmploymentKind | null;
  posted: string | null;
  skills: string[];
  salary: string | null;
  applyUrl: string | null;
}

/* ------------------------------------------------------------------ employment */

const EMPLOYMENT_PATTERNS: Array<[EmploymentKind, RegExp]> = [
  ['internship', /intern|internship|placement|trainee|graduate\s+programme/i],
  ['part_time', /part[\s_-]?time|parttime|casual|%\s*of\s*full/i],
  ['contract', /contract|contractor|temporary|temp\b|locum|fixed[\s_-]?term|freelance|consultant|agency/i],
  ['full_time', /full[\s_-]?time|fulltime|regular|permanent|indefinite|standard\s+hours/i],
];

export function normaliseEmploymentType(raw: string | null | undefined): EmploymentKind | null {
  const value = (raw ?? '').trim();
  // Feeds leak UI labels into this field ("Remote Work Available: No", "Job Descr").
  if (!value || value.length > 40 || /[:;{}]/.test(value)) return null;
  for (const [kind, pattern] of EMPLOYMENT_PATTERNS) {
    if (pattern.test(value)) return kind;
  }
  return null;
}

/* ---------------------------------------------------------------- experience */

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(parsed) && parsed >= 0 && parsed < 60 ? parsed : null;
}

export function formatExperience(
  min: number | string | null | undefined,
  max: number | string | null | undefined,
): string | null {
  const lo = toNumber(min);
  const hi = toNumber(max);
  if (lo === null && hi === null) return null;
  if (lo === null) return `${Math.round(hi as number)}+ 年`;
  const low = Math.round(lo);
  if (low === 0) return '应届可投';
  if (hi !== null && Math.round(hi) > low) return `${low}–${Math.round(hi)} 年`;
  return `${low}+ 年`;
}

/* -------------------------------------------------------------------- salary */

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$', EUR: '€', GBP: '£', SGD: 'S$', HKD: 'HK$', AUD: 'A$', CAD: 'C$', CNY: '¥', RMB: '¥',
};

function currencyFromText(text: string): string {
  const code = text.match(/\b(USD|EUR|GBP|SGD|HKD|AUD|CAD|CNY|RMB)\b/i);
  if (code) return code[1].toUpperCase();
  if (/€/.test(text)) return 'EUR';
  if (/£/.test(text)) return 'GBP';
  return 'USD';
}

function intervalFromText(text: string, max: number): 'year' | 'month' | 'hour' {
  if (/per\s*year|annual|annually|\/yr|\/year|p\.?a\.?\b/i.test(text)) return 'year';
  if (/per\s*month|monthly|\/mo(nth)?\b/i.test(text)) return 'month';
  if (/per\s*hour|hourly|\/hr|\/hour/i.test(text)) return 'hour';
  // No unit stated: small numbers can only be hourly, large ones yearly.
  return max <= 500 ? 'hour' : 'year';
}

function salaryNumbers(segment: string): number[] {
  return Array.from(segment.matchAll(/(\d[\d,.]*)/g))
    .map((match) => Number(match[1].replace(/,/g, '')))
    .filter((value) => Number.isFinite(value) && value >= 1);
}

export function parseSalaryRange(raw: string | null | undefined): SalaryRange | null {
  let text = (raw ?? '').trim();
  if (!text) return null;

  // Structured flavour: "min: 200000; max: 350000; currency: USD; interval: per-year-"
  const minKey = text.match(/min\s*[:=]\s*([\d,.]+)/i);
  const maxKey = text.match(/max\s*[:=]\s*([\d,.]+)/i);
  if (minKey || maxKey) {
    const min = minKey ? Number(minKey[1].replace(/,/g, '')) : NaN;
    const max = maxKey ? Number(maxKey[1].replace(/,/g, '')) : NaN;
    if (!Number.isFinite(min) && !Number.isFinite(max)) return null;
    const lo = Number.isFinite(min) ? min : (max as number);
    const hi = Number.isFinite(max) ? max : null;
    const currency = currencyFromText(text);
    const interval = /hour/i.test(text) ? 'hour' : /month/i.test(text) ? 'month' : 'year';
    return { min: lo, max: hi, currency, interval };
  }

  // Pay bands are sometimes listed per level in one cell:
  // "$145,311 - $196,597; $158,931 - $215,025". Taking the min and max of the
  // whole string invents a range nobody posted, so keep the first band.
  const bands = text
    .split(/[;；]/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .filter((segment) => salaryNumbers(segment).length >= 2);
  if (bands.length >= 2) text = bands[0];

  // Common flavour: "USD $119,800 - $234,700 per year", "$22.00 - $27.50"
  const numbers = salaryNumbers(text);
  if (numbers.length === 0) return null;
  // "per year" mentions and years such as 2025 must not be read as an amount.
  const plausible = numbers.filter((value) => !(value >= 1900 && value <= 2100 && Number.isInteger(value)));
  if (plausible.length === 0) return null;
  const lo = Math.min(...plausible);
  const hi = plausible.length > 1 ? Math.max(...plausible) : null;
  return {
    min: lo,
    max: hi,
    currency: currencyFromText(text),
    interval: intervalFromText(text, hi ?? lo),
  };
}

function compactAmount(value: number, interval: SalaryRange['interval']): string {
  if (interval === 'hour') return value % 1 === 0 ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
  // Round to whole thousands once we are past 10k: "$119,800" reads better as "$120k".
  if (value >= 10000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) {
    const thousands = value / 1000;
    return Number.isInteger(thousands) ? `${thousands}k` : `${thousands.toFixed(1)}k`;
  }
  return String(Math.round(value));
}

const INTERVAL_SUFFIX: Record<SalaryRange['interval'], string> = {
  year: '/年',
  month: '/月',
  hour: '/时',
};

export function formatSalary(raw: string | null | undefined): string | null {
  const parsed = parseSalaryRange(raw);
  if (!parsed) return null;
  const symbol = CURRENCY_SYMBOLS[parsed.currency] ?? '$';
  const suffix = INTERVAL_SUFFIX[parsed.interval];
  const low = `${symbol}${compactAmount(parsed.min, parsed.interval)}`;
  if (parsed.max === null || parsed.max === parsed.min) {
    return `${low}${suffix}`;
  }
  return `${low}–${compactAmount(parsed.max, parsed.interval)}${suffix}`;
}

/* ---------------------------------------------------------------- posted age */

export function formatRelativeAge(iso: string | null | undefined, now: number = Date.now()): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const minutes = Math.floor((now - then) / 60000);
  if (minutes < 0) return null;
  if (minutes < 60) return '刚刚';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

/* -------------------------------------------------------------- sponsorship */

export function readSponsorship(
  state: string | null | undefined,
  evidence: CardJobInput['field_evidence'],
): { state: SponsorshipState; inferred: boolean } {
  const normalised = (state ?? '').trim().toLowerCase();
  const value: SponsorshipState = normalised === 'yes' ? 'yes' : normalised === 'no' ? 'no' : 'unknown';
  const entry = evidence?.fields?.sponsorship;
  const inferred = value !== 'unknown'
    && (entry?.status === 'pending_recheck' || entry?.source === 'official_description_inferred');
  return { state: value, inferred };
}

/* -------------------------------------------------------------------- skills */

const SKILL_ACRONYMS = new Set([
  'sql', 'aws', 'gcp', 'ai', 'ml', 'api', 'apis', 'rest', 'graphql', 'js', 'ts',
  'css', 'html', 'bi', 'etl', 'elt', 'ci', 'cd', 'ux', 'ui', 'qa', 'seo', 'sem',
  'crm', 'erp', 'sap', 'sas', 'sdk', 'jvm', 'orm', 'nlp', 'llm', 'llms', 'saas',
  'sso', 'db', 'dba', 'php', 'k8s', 'aws', 'gcp', 'hris', 'gdpr', 'soc2', 'iso',
]);

export function titleCaseSkill(skill: string): string {
  // The facet extractor emits canonical keys such as "machine_learning"; on a card
  // that must read as "Machine Learning".
  const spaced = skill.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return skill;
  if (SKILL_ACRONYMS.has(spaced.toLowerCase())) return spaced.toUpperCase();
  const lower = spaced.toLowerCase();
  if (!/^[a-z][a-z0-9 .+#]*$/.test(lower)) return spaced;
  return lower.replace(/\b[a-z]/g, (character) => character.toUpperCase());
}

export function readTopSkills(job: CardJobInput, limit = 3): string[] {
  const raw = job.requirements_structured?.facets?.skills;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const skill = entry.trim();
    if (skill.length < 2 || skill.length > 24) continue;
    const key = skill.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(titleCaseSkill(skill));
    if (out.length >= limit) break;
  }
  return out;
}

/* --------------------------------------------------------------------- model */

export function buildJobCardModel(job: CardJobInput, now: number = Date.now()): JobCardModel {
  const employment = normaliseEmploymentType(job.employment_type)
    ?? normaliseEmploymentType(job.employment_category);
  return {
    id: job.id ?? null,
    title: (job.title ?? '').trim() || '未命名岗位',
    company: (job.company ?? '').trim() || '未知公司',
    location: (job.region ?? '').trim() || null,
    sponsorship: readSponsorship(job.sponsorship, job.field_evidence),
    experience: formatExperience(job.experience_min_years, job.experience_max_years),
    employment,
    posted: formatRelativeAge(job.posted_at ?? job.first_seen_at ?? job.created_at, now),
    skills: readTopSkills(job),
    salary: formatSalary(job.salary_range),
    applyUrl: (job.apply_url ?? job.job_url ?? job.source_url ?? '').trim() || null,
  };
}
