/**
 * Zero-AI Job Detail Intelligence Engine (Stage U7-1).
 *
 * Computes verifiable, deterministic career intelligence signals for `GET /api/jobs/[id]`
 * purely from existing ATS metadata, official JD text, structured facets, statutory 2026
 * government visa salary thresholds, and live employer volume/velocity statistics.
 *
 * Design rules:
 * - Zero LLM calls, zero fabricated metrics, zero cross-currency comparisons.
 * - Locale-neutral codes/numbers only (UI renders EN / zh-TW / zh-CN via i18n keys)
 *   so English UI never leaks CJK strings.
 */

import { parseSalaryRangeDetailed } from '@/lib/salary-parse';
import {
  isCurrencyCompatibleWithCountry,
  primaryCurrencyForCountry,
} from '@/lib/salary-currency';
import { isMarqueeSTierBrand } from '@/lib/company-quality-tier';
import type { SalaryBenchmark } from '@/lib/salary-benchmark';
import type { JobLinkCheckSummary } from '@/lib/job-link-verify';
import type { UsVisaFourPieceProfile } from '@/lib/company-sponsorship-service';
import type { DolWageIntelligence } from '@/lib/dol-wage-service';
import type { IntlGovWageIntelligence } from '@/lib/intl-gov-wage-service';

export type PostingFreshness = 'fresh_req' | 'active' | 'aging' | 'evergreen' | 'unknown';

export interface PostingIntelligence {
  freshness: PostingFreshness;
  ageDays: number | null;
  ageBasis: 'posted_at' | 'first_seen_at' | null;
  isDirectEmployer: true;
  verifiedLink: boolean;
  lastCheckedAt: string | null;
}

export type AtsFriction = 'fast' | 'account' | 'standard';

export interface AtsChannelInfo {
  vendor: string;
  label: string;
  friction: AtsFriction;
}

export type CohortSeason = 'summer' | 'fall' | 'spring' | 'winter' | 'coop' | 'off_cycle' | 'grad';

export interface JobCohortSignal {
  year: number | null;
  season: CohortSeason | null;
  label: string;
}

export interface ExplicitLevelSignal {
  code: string;
  band: 'intern' | 'entry' | 'mid' | 'senior' | 'staff';
  noteKey: 'ib_associate' | 'tech_level' | 'standard';
}

export interface JobRoleSignals {
  cohort: JobCohortSignal | null;
  certifications: string[];
  explicitLevel: ExplicitLevelSignal | null;
}

export interface PublishedSalarySnapshot {
  min: number;
  max: number;
  mid: number;
  currency: string;
  interval: 'year' | 'month' | 'hour';
  annualMin: number;
  annualMax: number;
  annualMid: number;
  /** True when the published currency belongs to another country in a multi-region JD. */
  isNonLocalCurrency?: boolean;
  /** Expected primary currency of the job's country when `isNonLocalCurrency` is true. */
  expectedLocalCurrency?: string | null;
}

export interface SalaryComparisonSignal {
  deltaPctVsP50: number;
  bandPosition: 'below_p25' | 'p25_p50' | 'p50_p75' | 'above_p75';
}

export type VisaThresholdProgram = 'uk_skilled_worker' | 'de_blue_card' | 'nl_hsm' | 'sg_ep' | 'fr_blue_card';
export type VisaThresholdStatus = 'meets_standard' | 'meets_graduate' | 'below_standard';

export interface VisaSalaryCheck {
  countryCode: 'GB' | 'DE' | 'NL' | 'SG' | 'FR';
  programKey: VisaThresholdProgram;
  policyYear: 2026;
  status: VisaThresholdStatus;
  standardThreshold: number;
  graduateThreshold: number | null;
  currency: string;
  period: 'year' | 'month';
  comparedAmount: number;
  shortageOccupationEligible?: boolean;
  sourceUrl: string;
}

export type JpEnglishStatus = 'english_ok_no_jp' | 'english_jd_no_jp_req' | 'jp_required';

export interface JpEnglishSignal {
  status: JpEnglishStatus;
  jlptLevel: 'N1' | 'N2' | 'N3' | null;
  evidenceQuote: string | null;
}

export type IntlVisaPathwayKey = 'de_blue_card' | 'fr_passeport_talent' | 'sg_ep_compass' | 'hk_iang_ttps_gep';
export type HkLangSignal = 'cantonese_req' | 'mandarin_ok' | 'english_only';

export interface IntlVisaPathwaySignal {
  countryCode: 'DE' | 'FR' | 'SG' | 'HK';
  pathwayKey: IntlVisaPathwayKey;
  policyYear: 2026;
  standardThreshold: number | null;
  reducedThreshold: number | null;
  currency: 'EUR' | 'SGD' | 'HKD' | null;
  period: 'year' | 'month' | null;
  shortageTrack: boolean;
  finservTrack: boolean;
  govMedianStatus: 'meets_standard' | 'meets_reduced' | 'below_standard' | null;
  hkLangSignal: HkLangSignal | null;
  sourceUrl: string;
}

export interface CompensationIntelligence {
  published: PublishedSalarySnapshot | null;
  benchmark: SalaryBenchmark | null;
  comparison: SalaryComparisonSignal | null;
  visaSalaryCheck: VisaSalaryCheck | null;
}

export interface CompanyHiringMomentum {
  activeJobs: number;
  new14d: number;
  new30d: number;
  internNewgradJobs: number;
  countriesCount: number;
  pace: 'surging' | 'active' | 'steady' | 'quiet';
}

export type CuratedDnaKey =
  | 'google'
  | 'amazon'
  | 'meta'
  | 'microsoft'
  | 'apple'
  | 'nvidia'
  | 'openai'
  | 'anthropic'
  | 'stripe'
  | 'bytedance'
  | 'goldman'
  | 'jpmorgan'
  | 'morgan_stanley'
  | 'jane_street'
  | 'mckinsey'
  | 'bcg'
  | 'bain'
  | 'pwc'
  | 'png'
  | 'unilever'
  | 'tencent'
  | 'alibaba';

export type RegionIntelCode = 'US' | 'GB' | 'DE' | 'NL' | 'SG' | 'CA' | 'AU' | 'HK' | 'JP' | 'CH' | 'FR' | 'IE';

export interface HiringIntelBrief {
  companyTier: 'S' | 'A' | 'B' | 'C' | null;
  dnaKey: CuratedDnaKey | null;
  regionCode: RegionIntelCode | null;
}

export interface JobDetailIntelligence {
  posting: PostingIntelligence;
  ats: AtsChannelInfo;
  roleSignals: JobRoleSignals;
  compensation: CompensationIntelligence;
  companyMomentum: CompanyHiringMomentum | null;
  hiringIntel: HiringIntelBrief;
  usVisaProfile?: UsVisaFourPieceProfile | null;
  dolWage?: DolWageIntelligence | null;
  intlGovWage?: IntlGovWageIntelligence | null;
  jpEnglishSignal?: JpEnglishSignal | null;
  intlVisaPathway?: IntlVisaPathwaySignal | null;
}

/* ----------------------------------------------------- 1. Posting Freshness */

export function computePostingIntelligence(
  input: {
    posted_at?: string | null;
    first_seen_at?: string | null;
  },
  linkCheck: JobLinkCheckSummary | null | undefined,
  nowMs: number = Date.now(),
): PostingIntelligence {
  const postedTs = input.posted_at ? Date.parse(input.posted_at) : Number.NaN;
  const firstSeenTs = input.first_seen_at ? Date.parse(input.first_seen_at) : Number.NaN;

  let refTs = Number.NaN;
  let ageBasis: PostingIntelligence['ageBasis'] = null;
  if (Number.isFinite(postedTs)) {
    refTs = postedTs;
    ageBasis = 'posted_at';
  } else if (Number.isFinite(firstSeenTs)) {
    refTs = firstSeenTs;
    ageBasis = 'first_seen_at';
  }

  let ageDays: number | null = null;
  let freshness: PostingFreshness = 'unknown';
  if (Number.isFinite(refTs)) {
    const rawDays = Math.max(0, Math.floor((nowMs - refTs) / 86_400_000));
    ageDays = rawDays;
    if (rawDays <= 3) freshness = 'fresh_req';
    else if (rawDays <= 30) freshness = 'active';
    else if (rawDays <= 60) freshness = 'aging';
    else freshness = 'evergreen';
  }

  const verifiedLink = Boolean(
    linkCheck
    && (linkCheck.availability === 'valid'
      || linkCheck.health === 'healthy'
      || (typeof linkCheck.status === 'number' && linkCheck.status >= 200 && linkCheck.status < 400)),
  );

  return {
    freshness,
    ageDays,
    ageBasis,
    isDirectEmployer: true,
    verifiedLink,
    lastCheckedAt: linkCheck?.checkedAt ?? null,
  };
}

/* ----------------------------------------------------- 2. ATS Channel & Friction */

const ATS_RULES: ReadonlyArray<{ pattern: RegExp; vendor: string; label: string; friction: AtsFriction }> = [
  { pattern: /greenhouse\.io|gh_jid=/i, vendor: 'greenhouse', label: 'Greenhouse', friction: 'fast' },
  { pattern: /jobs\.lever\.co|lever\.co\//i, vendor: 'lever', label: 'Lever', friction: 'fast' },
  { pattern: /ashbyhq\.com/i, vendor: 'ashby', label: 'Ashby', friction: 'fast' },
  { pattern: /smartrecruiters\.com/i, vendor: 'smartrecruiters', label: 'SmartRecruiters', friction: 'fast' },
  { pattern: /teamtailor\.com/i, vendor: 'teamtailor', label: 'Teamtailor', friction: 'fast' },
  { pattern: /recruitee\.com/i, vendor: 'recruitee', label: 'Recruitee', friction: 'fast' },
  { pattern: /breezy\.hr/i, vendor: 'breezy', label: 'Breezy', friction: 'fast' },
  { pattern: /jobs\.personio\.(?:de|com)/i, vendor: 'personio', label: 'Personio', friction: 'fast' },
  { pattern: /apply\.workable\.com/i, vendor: 'workable', label: 'Workable', friction: 'fast' },
  { pattern: /pinpointhq\.com/i, vendor: 'pinpoint', label: 'Pinpoint', friction: 'fast' },
  { pattern: /ats\.rippling\.com/i, vendor: 'rippling', label: 'Rippling', friction: 'fast' },
  { pattern: /herp\.careers/i, vendor: 'herp', label: 'HERP Hire', friction: 'fast' },
  { pattern: /myworkdayjobs\.com|workday/i, vendor: 'workday', label: 'Workday', friction: 'account' },
  { pattern: /oraclecloud\.com/i, vendor: 'oracle_hcm', label: 'Oracle HCM', friction: 'account' },
  { pattern: /successfactors|jobs\.sap\.com/i, vendor: 'successfactors', label: 'SuccessFactors', friction: 'account' },
  { pattern: /icims\.com/i, vendor: 'icims', label: 'iCIMS', friction: 'account' },
  { pattern: /taleo\.net/i, vendor: 'taleo', label: 'Taleo', friction: 'account' },
  { pattern: /eightfold\.ai/i, vendor: 'eightfold', label: 'Eightfold', friction: 'account' },
  { pattern: /avature\.net/i, vendor: 'avature', label: 'Avature', friction: 'account' },
];

export function classifyAtsChannel(
  applyUrl?: string | null,
  jobUrl?: string | null,
  sourceKey?: string | null,
): AtsChannelInfo {
  const haystack = `${applyUrl ?? ''} ${jobUrl ?? ''} ${sourceKey ?? ''}`.trim();
  if (haystack) {
    for (const rule of ATS_RULES) {
      if (rule.pattern.test(haystack)) {
        return { vendor: rule.vendor, label: rule.label, friction: rule.friction };
      }
    }
    const sk = String(sourceKey ?? '').toLowerCase();
    if (sk.startsWith('greenhouse:')) return { vendor: 'greenhouse', label: 'Greenhouse', friction: 'fast' };
    if (sk.startsWith('lever:')) return { vendor: 'lever', label: 'Lever', friction: 'fast' };
    if (sk.startsWith('ashby:')) return { vendor: 'ashby', label: 'Ashby', friction: 'fast' };
    if (sk.startsWith('teamtailor:')) return { vendor: 'teamtailor', label: 'Teamtailor', friction: 'fast' };
    if (sk.startsWith('recruitee:')) return { vendor: 'recruitee', label: 'Recruitee', friction: 'fast' };
    if (sk.startsWith('breezy:')) return { vendor: 'breezy', label: 'Breezy', friction: 'fast' };
    if (sk.startsWith('personio:')) return { vendor: 'personio', label: 'Personio', friction: 'fast' };
    if (sk.startsWith('workable:')) return { vendor: 'workable', label: 'Workable', friction: 'fast' };
    if (sk.startsWith('pinpoint:')) return { vendor: 'pinpoint', label: 'Pinpoint', friction: 'fast' };
    if (sk.startsWith('rippling:')) return { vendor: 'rippling', label: 'Rippling', friction: 'fast' };
    if (sk.startsWith('herp:')) return { vendor: 'herp', label: 'HERP Hire', friction: 'fast' };
    if (sk.startsWith('smartrecruiters:')) return { vendor: 'smartrecruiters', label: 'SmartRecruiters', friction: 'fast' };
  }
  return { vendor: 'direct', label: 'Direct', friction: 'standard' };
}

/* ----------------------------------------------------- 3. Cohort, Certs & Level */

const SEASON_PATTERNS: ReadonlyArray<[CohortSeason, RegExp, string]> = [
  ['summer', /\bsummer\b/i, 'Summer'],
  ['fall', /\b(?:fall|autumn)\b/i, 'Fall'],
  ['spring', /\bspring\b/i, 'Spring'],
  ['winter', /\bwinter\b/i, 'Winter'],
  ['off_cycle', /\boff[- ]cycle\b/i, 'Off-Cycle'],
  ['coop', /\bco-?op\b/i, 'Co-op'],
];

const CERT_SPECS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'CFA', pattern: /\bCFA\b(?:\s+(?:Level\s+[I1-3]|Charterholder|charter|candidate))?/ },
  { label: 'CPA', pattern: /\bCPA\b(?:\s+(?:license|licensed|eligible|certification|certified))?/ },
  { label: 'FRM', pattern: /\bFRM\b(?:\s+(?:certified|certification|holder))?/ },
  { label: 'ACCA', pattern: /\bACCA\b/ },
  { label: 'ACA', pattern: /\bACA\b(?=\s*(?:[,/&|]|qualified|chartered|accountant|or\s+ACCA|or\s+CPA))/ },
  { label: 'Series 7', pattern: /\bSeries\s+7\b/i },
  { label: 'Series 63', pattern: /\bSeries\s+63\b/i },
  { label: 'Series 79', pattern: /\bSeries\s+79\b/i },
  { label: 'AWS Certified', pattern: /\bAWS\s+Certified(?:\s+[A-Za-z]+){0,3}\b/i },
  { label: 'GCP Certified', pattern: /\b(?:GCP|Google\s+Cloud)\s+Certified\b/i },
  { label: 'Azure Certified', pattern: /\b(?:Microsoft\s+)?Azure\s+Certified\b/i },
  { label: 'CISSP', pattern: /\bCISSP\b/ },
  { label: 'CISM', pattern: /\bCISM\b/ },
  { label: 'CISA', pattern: /\bCISA\b/ },
  { label: 'PMP', pattern: /\bPMP\b(?:\s+(?:certified|certification))?/ },
  { label: 'CKA / CKAD', pattern: /\bCKAD?\b/ },
  { label: 'PE License', pattern: /\b(?:P\.E\.|PE)\s+(?:license|licensed|registration|certification)\b|\bProfessional\s+Engineer\s+\(PE\)\b/i },
  { label: 'Bar Admission', pattern: /\b(?:bar\s+admission|admitted\s+to\s+(?:the\s+)?(?:state\s+)?bar|active\s+bar\s+license|licensed\s+attorney)\b/i },
  { label: 'SOA / Actuarial', pattern: /\b(?:ASA|FSA|FCAS|ACAS)\b(?=\s*(?:[,/&|]|designation|actuar|or\s+FSA|or\s+ASA))|\bSOA\s+exams?\b/ },
  { label: 'Scrum Master', pattern: /\b(?:Certified\s+Scrum\s*Master|CSM\s+certif)/i },
];

export function extractCohortSignal(
  title: string | null | undefined,
  description: string | null | undefined,
  employmentKind: string | null | undefined,
): JobCohortSignal | null {
  const titleStr = String(title ?? '').trim();
  const isEarlyCareer =
    employmentKind === '实习'
    || employmentKind === '校招'
    || /\b(?:intern(?:ship)?|co-?op|new\s+grad(?:uate)?|graduate\s+(?:program|scheme|role|analyst|engineer)|campus|early\s+career|off[- ]cycle|werkstudent|alternance|stage)\b/i.test(titleStr);

  const inspect = (text: string, requireStrongContext: boolean): JobCohortSignal | null => {
    if (!text) return null;
    const yearMatch = text.match(/\b(202[5-9])\b/);
    const year = yearMatch ? Number(yearMatch[1]) : null;
    let season: CohortSeason | null = null;
    let seasonLabel = '';
    for (const [key, re, label] of SEASON_PATTERNS) {
      if (re.test(text)) {
        season = key;
        seasonLabel = label;
        break;
      }
    }
    const gradCohort = /\b(?:class\s+of\s+202[5-9]|202[5-9]\s+(?:new\s+grad|graduate|campus|intake|cohort)|(?:new\s+grad|graduate|campus)\s+202[5-9])\b/i.test(text);
    if (!season && gradCohort) {
      season = 'grad';
      seasonLabel = 'New Grad';
    }
    if (requireStrongContext && !(year && (season || gradCohort))) return null;
    if (!year && !season) return null;
    if (year && !season && !isEarlyCareer) return null;

    const label = seasonLabel && year
      ? `${seasonLabel} ${year}`
      : seasonLabel
        ? seasonLabel
        : `${year} Cohort`;
    return { year, season, label };
  };

  const fromTitle = inspect(titleStr, false);
  if (fromTitle) return fromTitle;
  if (isEarlyCareer && description) {
    return inspect(String(description).slice(0, 900), true);
  }
  return null;
}

export function extractCertifications(
  description: string | null | undefined,
  existingFacetsCerts?: unknown,
  limit = 6,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (label: string) => {
    const clean = label.trim();
    if (!clean || clean.length > 40) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push(clean);
  };

  if (Array.isArray(existingFacetsCerts)) {
    for (const raw of existingFacetsCerts) {
      if (typeof raw === 'string') push(raw);
    }
  }

  const text = String(description ?? '').trim();
  if (text && out.length < limit) {
    for (const spec of CERT_SPECS) {
      if (spec.pattern.test(text)) {
        push(spec.label);
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

const FINANCE_COMPANY_OR_DIR_RE =
  /\b(?:goldman|morgan\s+stanley|jpmorgan|jp\s+morgan|bank\s+of\s+america|citigroup|citi|barclays|ubs|deutsche\s+bank|hsbc|jefferies|evercore|lazard|centerview|moelis|pjt|rothschild|blackrock|blackstone|kkr|apollo|carlyle|bain\s+capital|tpg|mckinsey|bcg|boston\s+consulting|bain\s+&\s+company|point72|citadel|millennium|ibd|investment\s+banking|private\s+equity|m&a)\b/i;

export function extractExplicitLevel(
  title: string | null | undefined,
  company: string | null | undefined,
  direction: string | null | undefined,
): ExplicitLevelSignal | null {
  const t = String(title ?? '').trim();
  if (!t) return null;

  const techCode = t.match(/\b((?:L|E|P|IC)[1-8]|SDE\s*(?:I{1,3}|[1-3])|SWE\s*(?:I{1,3}|[1-3]))\b/);
  if (techCode) {
    const code = techCode[1].replace(/\s+/g, ' ').toUpperCase();
    const numMatch = code.match(/(\d)$/);
    const roman = code.endsWith('III') ? 3 : code.endsWith('II') ? 2 : code.endsWith('I') ? 1 : null;
    const n = numMatch ? Number(numMatch[1]) : roman;
    let band: ExplicitLevelSignal['band'] = 'mid';
    if (code.startsWith('SDE') || code.startsWith('SWE')) {
      band = n === 1 ? 'entry' : n === 2 ? 'mid' : 'senior';
    } else if (n != null) {
      band = n <= 3 ? 'entry' : n === 4 ? 'mid' : n === 5 ? 'senior' : 'staff';
    }
    return { code, band, noteKey: 'tech_level' };
  }

  if (/\b(?:distinguished|fellow|principal|staff)\b/i.test(t)) {
    const m = t.match(/\b(Distinguished|Fellow|Principal|Staff)\b/i);
    return { code: m ? m[1] : 'Staff+', band: 'staff', noteKey: 'standard' };
  }
  if (/\b(?:vice\s+president|svp|evp|managing\s+director|director)\b/i.test(t) || /\bVP\b/.test(t)) {
    const m = t.match(/\b(Managing\s+Director|Director|SVP|EVP|VP|Vice\s+President)\b/i);
    return { code: m ? m[1] : 'Director+', band: 'staff', noteKey: 'standard' };
  }
  if (/\b(?:senior|sr\.?|lead)\b/i.test(t)) {
    const m = t.match(/\b(Senior|Sr\.?|Lead)\b/i);
    const label = m ? (m[1].toLowerCase().startsWith('sr') ? 'Senior' : m[1]) : 'Senior';
    return { code: label, band: 'senior', noteKey: 'standard' };
  }
  if (/\bassociate\b/i.test(t) && !/\b(?:retail|store|sales|warehouse|delivery)\s+associate\b/i.test(t)) {
    const isIbLike = FINANCE_COMPANY_OR_DIR_RE.test(`${company ?? ''} ${direction ?? ''} ${t}`);
    return {
      code: 'Associate',
      band: isIbLike ? 'mid' : 'entry',
      noteKey: isIbLike ? 'ib_associate' : 'standard',
    };
  }
  return null;
}

export function extractJobRoleSignals(input: {
  title?: string | null;
  company?: string | null;
  direction?: string | null;
  description?: string | null;
  employment_kind?: string | null;
  requirements_structured?: unknown;
}): JobRoleSignals {
  const facets =
    input.requirements_structured
    && typeof input.requirements_structured === 'object'
    && !Array.isArray(input.requirements_structured)
    && 'facets' in input.requirements_structured
      ? (input.requirements_structured as { facets?: { certifications?: unknown } }).facets
      : null;

  return {
    cohort: extractCohortSignal(input.title, input.description, input.employment_kind),
    certifications: extractCertifications(input.description, facets?.certifications),
    explicitLevel: extractExplicitLevel(input.title, input.company, input.direction),
  };
}

/* ----------------------------------------------------- 4. Compensation & 2026 Visa Thresholds */

export function evaluateVisaSalaryThreshold(input: {
  countryCode?: string | null;
  published: PublishedSalarySnapshot | null;
  direction?: string | null;
  jobFunction?: string | null;
}): VisaSalaryCheck | null {
  const cc = String(input.countryCode ?? '').trim().toUpperCase();
  const pub = input.published;
  if (!pub || !pub.annualMax || pub.annualMax <= 0) return null;

  // Use the upper published bound when evaluating eligibility (employers offer within range).
  const annualRef = Math.round(pub.annualMax);

  if (cc === 'GB' && pub.currency === 'GBP') {
    const std = 41_700;
    const grad = 33_400;
    const status: VisaThresholdStatus =
      annualRef >= std ? 'meets_standard' : annualRef >= grad ? 'meets_graduate' : 'below_standard';
    return {
      countryCode: 'GB',
      programKey: 'uk_skilled_worker',
      policyYear: 2026,
      status,
      standardThreshold: std,
      graduateThreshold: grad,
      currency: 'GBP',
      period: 'year',
      comparedAmount: annualRef,
      sourceUrl: 'https://www.gov.uk/skilled-worker-visa/your-job',
    };
  }

  if (cc === 'DE' && pub.currency === 'EUR') {
    const std = 50_700;
    const grad = 45_934;
    const shortage = isDeShortageOccupation(input.direction, input.jobFunction);
    const status: VisaThresholdStatus =
      annualRef >= std ? 'meets_standard' : annualRef >= grad ? 'meets_graduate' : 'below_standard';
    return {
      countryCode: 'DE',
      programKey: 'de_blue_card',
      policyYear: 2026,
      status,
      standardThreshold: std,
      graduateThreshold: grad,
      currency: 'EUR',
      period: 'year',
      comparedAmount: annualRef,
      shortageOccupationEligible: shortage,
      sourceUrl: 'https://www.make-it-in-germany.com/en/visa-residence/types/eu-blue-card',
    };
  }

  if (cc === 'FR' && pub.currency === 'EUR') {
    const std = 59_373;
    const grad = 39_582;
    const status: VisaThresholdStatus =
      annualRef >= std ? 'meets_standard' : annualRef >= grad ? 'meets_graduate' : 'below_standard';
    return {
      countryCode: 'FR',
      programKey: 'fr_blue_card',
      policyYear: 2026,
      status,
      standardThreshold: std,
      graduateThreshold: grad,
      currency: 'EUR',
      period: 'year',
      comparedAmount: annualRef,
      sourceUrl: 'https://www.service-public.fr/particuliers/vosdroits/F16922',
    };
  }

  if (cc === 'NL' && pub.currency === 'EUR') {
    const monthlyRef = Math.round(annualRef / 12);
    const stdMonthly = 5_942;
    const under30Monthly = 4_357;
    const status: VisaThresholdStatus =
      monthlyRef >= stdMonthly
        ? 'meets_standard'
        : monthlyRef >= under30Monthly
          ? 'meets_graduate'
          : 'below_standard';
    return {
      countryCode: 'NL',
      programKey: 'nl_hsm',
      policyYear: 2026,
      status,
      standardThreshold: stdMonthly,
      graduateThreshold: under30Monthly,
      currency: 'EUR',
      period: 'month',
      comparedAmount: monthlyRef,
      sourceUrl: 'https://ind.nl/en/required-amounts-income-requirements',
    };
  }

  if (cc === 'SG' && pub.currency === 'SGD') {
    const monthlyRef = Math.round(annualRef / 12);
    const isFinance =
      /\b(?:finance|ibd|quant|risk|banking)\b/i.test(`${input.direction ?? ''} ${input.jobFunction ?? ''}`);
    const stdMonthly = isFinance ? 6_200 : 5_600;
    const status: VisaThresholdStatus = monthlyRef >= stdMonthly ? 'meets_standard' : 'below_standard';
    return {
      countryCode: 'SG',
      programKey: 'sg_ep',
      policyYear: 2026,
      status,
      standardThreshold: stdMonthly,
      graduateThreshold: null,
      currency: 'SGD',
      period: 'month',
      comparedAmount: monthlyRef,
      sourceUrl: 'https://www.mom.gov.sg/passes-and-permits/employment-pass/eligibility',
    };
  }

  return null;
}

export function buildCompensationIntelligence(input: {
  salary_range?: string | null;
  country_code?: string | null;
  direction?: string | null;
  job_function?: string | null;
  salaryBenchmark: SalaryBenchmark | null;
}): CompensationIntelligence {
  let published: PublishedSalarySnapshot | null = null;
  if (input.salary_range && input.salary_range.trim()) {
    const { parsed } = parseSalaryRangeDetailed(input.salary_range, {
      inferHourly: true,
      countryCode: input.country_code,
    });
    if (parsed && parsed.currency && (parsed.annualMin != null || parsed.annualMax != null)) {
      const min = parsed.min ?? parsed.max ?? 0;
      const max = parsed.max ?? parsed.min ?? min;
      const annualMin = Math.round(parsed.annualMin ?? parsed.annualMax ?? 0);
      const annualMax = Math.round(parsed.annualMax ?? parsed.annualMin ?? annualMin);
      if (annualMin > 0 && annualMax >= annualMin) {
        const interval =
          parsed.period === 'hour' ? 'hour' : parsed.period === 'month' ? 'month' : 'year';
        const currency = parsed.currency.toUpperCase();
        const isNonLocalCurrency = !isCurrencyCompatibleWithCountry(currency, input.country_code);
        const expectedLocalCurrency = isNonLocalCurrency
          ? primaryCurrencyForCountry(input.country_code)
          : null;
        published = {
          min,
          max,
          mid: Math.round((min + max) / 2),
          currency,
          interval,
          annualMin,
          annualMax,
          annualMid: Math.round((annualMin + annualMax) / 2),
          ...(isNonLocalCurrency ? { isNonLocalCurrency: true, expectedLocalCurrency } : {}),
        };
      }
    }
  }

  let comparison: SalaryComparisonSignal | null = null;
  const bench = input.salaryBenchmark;
  if (
    published
    && !published.isNonLocalCurrency
    && bench
    && bench.p50 > 0
    && published.currency === String(bench.currency || '').toUpperCase()
  ) {
    const deltaPctVsP50 = Math.round(((published.annualMid - bench.p50) / bench.p50) * 100);
    let bandPosition: SalaryComparisonSignal['bandPosition'];
    if (published.annualMid < bench.p25) bandPosition = 'below_p25';
    else if (published.annualMid < bench.p50) bandPosition = 'p25_p50';
    else if (published.annualMid <= bench.p75) bandPosition = 'p50_p75';
    else bandPosition = 'above_p75';
    comparison = { deltaPctVsP50, bandPosition };
  }

  const visaSalaryCheck = published?.isNonLocalCurrency
    ? null
    : evaluateVisaSalaryThreshold({
      countryCode: input.country_code,
      published,
      direction: input.direction,
      jobFunction: input.job_function,
    });

  return {
    published,
    benchmark: bench,
    comparison,
    visaSalaryCheck,
  };
}

/* ----------------------------------------------------- 5. Employer Momentum */

export function classifyHiringPace(
  activeJobs: number,
  new14d: number,
  new30d: number,
): CompanyHiringMomentum['pace'] {
  if (activeJobs <= 0) return 'quiet';
  const ratio14 = new14d / activeJobs;
  if ((new14d >= 15 && ratio14 >= 0.15) || new14d >= 60) return 'surging';
  if (new30d >= 5 || ratio14 >= 0.08) return 'active';
  if (new30d >= 1) return 'steady';
  return 'quiet';
}

/* ----------------------------------------------------- 6. Curated DNA & Region Intel */

const DNA_MATCHERS: ReadonlyArray<[CuratedDnaKey, RegExp]> = [
  ['google', /\b(?:google|alphabet|deepmind|waymo|youtube)\b/i],
  ['amazon', /\b(?:amazon|aws)\b/i],
  ['meta', /\b(?:meta|facebook)\b/i],
  ['microsoft', /\b(?:microsoft|github|linkedin)\b/i],
  ['apple', /\bapple\b/i],
  ['nvidia', /\bnvidia\b/i],
  ['openai', /\bopenai\b/i],
  ['anthropic', /\banthropic\b/i],
  ['stripe', /\bstripe\b/i],
  ['bytedance', /\b(?:bytedance|tiktok)\b|字节/i],
  ['goldman', /\bgoldman\s+sachs\b|高盛/i],
  ['jpmorgan', /\b(?:jpmorgan|jp\s+morgan)\b/i],
  ['morgan_stanley', /\bmorgan\s+stanley\b/i],
  ['jane_street', /\bjane\s+street\b/i],
  ['mckinsey', /\bmckinsey\b|麦肯锡/i],
  ['bcg', /\b(?:bcg|boston\s+consulting)\b/i],
  ['bain', /\bbain\s+&\s+company\b|\bbain\b/i],
  ['pwc', /\b(?:pwc|pricewaterhousecoopers)\b|普华永道/i],
  ['png', /\b(?:procter\s*&\s*gamble|p&g)\b|宝洁/i],
  ['unilever', /\bunilever\b|联合利华/i],
  ['tencent', /\btencent\b|腾讯/i],
  ['alibaba', /\balibaba\b|阿里/i],
];

const SUPPORTED_REGION_INTEL = new Set<RegionIntelCode>([
  'US', 'GB', 'DE', 'NL', 'SG', 'CA', 'AU', 'HK', 'JP', 'CH', 'FR', 'IE',
]);

export function buildHiringIntelBrief(input: {
  company?: string | null;
  qualityTier?: string | null;
  countryCode?: string | null;
}): HiringIntelBrief {
  const company = String(input.company ?? '').trim();
  let dnaKey: CuratedDnaKey | null = null;
  if (company) {
    for (const [key, pattern] of DNA_MATCHERS) {
      if (pattern.test(company)) {
        dnaKey = key;
        break;
      }
    }
  }

  const rawTier = String(input.qualityTier ?? '').trim().toUpperCase();
  let companyTier: HiringIntelBrief['companyTier'] =
    rawTier === 'S' || rawTier === 'A' || rawTier === 'B' || rawTier === 'C'
      ? rawTier
      : null;
  if (!companyTier && company && isMarqueeSTierBrand(company)) {
    companyTier = 'S';
  }

  const cc = String(input.countryCode ?? '').trim().toUpperCase() as RegionIntelCode;
  const regionCode = SUPPORTED_REGION_INTEL.has(cc) ? cc : null;

  return {
    companyTier,
    dnaKey,
    regionCode,
  };
}

/* ----------------------------------------------------- 7. JP English-Friendly & DE/FR/SG/HK Visa Pathways (U8-3) */

function isDeShortageOccupation(direction?: string | null, jobFunction?: string | null): boolean {
  const hay = `${direction ?? ''} ${jobFunction ?? ''}`.toLowerCase();
  return /\b(?:sde|ml_ai|ml\/ai|data|engineering|healthcare|software|quant)\b/.test(hay);
}

function isSgFinservRole(direction?: string | null, jobFunction?: string | null): boolean {
  const hay = `${direction ?? ''} ${jobFunction ?? ''}`.toLowerCase();
  return /\b(?:finance|ibd|ibd_st|quant|risk|banking)\b/.test(hay);
}

function snippetAround(source: string, idx: number, len: number): string {
  const start = Math.max(0, idx - 32);
  const end = Math.min(source.length, idx + len + 48);
  let raw = source.slice(start, end).replace(/\s+/g, ' ').trim();
  if (raw.length > 110) raw = raw.slice(0, 107).trimEnd() + '…';
  return raw;
}

const JP_NO_JP_REQUIRED_RE =
  /\b(?:no\s+japanese(?:\s+(?:language|skills?|proficiency|fluency))?\s+(?:is\s+|are\s+)?(?:required|needed|necessary)|japanese(?:\s+(?:language|skills?|proficiency|fluency))?\s+(?:is|are)\s+not\s+(?:required|needed|necessary|mandatory)|japanese(?:\s+(?:language|skills?|proficiency))?\s+(?:is\s+a\s+|is\s+)?(?:plus|bonus|preferred|nice\s+to\s+have|optional|advantage|not\s+a\s+must)|(?:working|company|office|team|official|internal|corporate)\s+language\s+(?:is|:)\s+english|english[- ]speaking\s+(?:team|workplace|environment|office|company)|business[- ]level\s+english\s*(?:\(|,|\band\b|;)\s*(?:no\s+japanese|japanese\s+(?:is\s+)?(?:not\s+required|a\s+plus|optional|preferred)))\b|日本語(?:力|スキル|能力)?(?:は)?(?:不要|不問|なくても可|求めません)|英語のみ(?:で可|でOK|の環境)|英語(?:が)?公用語/i;

const JP_MANDATORY_RE =
  /\b(?:(?:fluent|fluency|native(?:[- ]level)?|business[- ]level|professional\s+working\s+proficiency|strong|excellent|full\s+professional)\s+(?:in\s+)?(?:written\s+and\s+(?:spoken|verbal)\s+)?japanese|japanese\s+(?:fluency|proficiency|language)\s+(?:is\s+)?(?:required|mandatory|essential|a\s+must)|(?:required|mandatory|must\s+have)\s*[:\-]?\s*(?:business[- ]level|fluent|native)\s+japanese|jlpt\s*n[12]\b(?:\s*(?:or\s+(?:equivalent|above|higher)|required|certified|level))?|bilingual\s+in\s+(?:english\s+and\s+japanese|japanese\s+and\s+english))\b|日本語(?:力|スキル|能力)?(?:[：:\s]+)?(?:ビジネスレベル(?:以上)?|ネイティブ(?:レベル)?|必須|堪能|N1|N2)|(?:ビジネスレベル|ネイティブレベル|流暢な)(?:以上)?(?:の)?日本語|JLPT\s*N[12]|日本語での(?:業務|コミュニケーション)(?:が|に)(?:必須|支障がない)/i;

const JP_JLPT_RE = /\bJLPT\s*(N[1-3])\b|日本語能力試験\s*(N[1-3])/i;

/**
 * Deterministic zero-AI Japan English-friendly hiring signal (Stage U8-3).
 * Distinguishes:
 *  - `english_ok_no_jp`: Employer explicitly states Japanese is not required / English workplace / JP is only a plus
 *  - `english_jd_no_jp_req`: Full English JD (<5% Kana/Kanji) with zero Japanese fluency requirement stated
 *  - `jp_required`: Explicitly requires JLPT N1/N2 / Business or Native Japanese, or predominantly Japanese JD
 */
export function extractJpEnglishSignal(
  countryCode: string | null | undefined,
  title: string | null | undefined,
  description: string | null | undefined,
): JpEnglishSignal | null {
  if (String(countryCode ?? '').trim().toUpperCase() !== 'JP') return null;
  const desc = String(description ?? '').trim();
  const ttl = String(title ?? '').trim();
  const combined = `${ttl}\n${desc}`.trim();
  if (!combined) return null;

  const jlptMatch = JP_JLPT_RE.exec(combined);
  const jlptLevel = jlptMatch ? ((jlptMatch[1] || jlptMatch[2]).toUpperCase() as 'N1' | 'N2' | 'N3') : null;

  const noJpMatch = JP_NO_JP_REQUIRED_RE.exec(combined);
  const mandMatch = JP_MANDATORY_RE.exec(combined);

  // Explicit "no Japanese required / English working environment / Japanese is a plus"
  // wins unless there is a direct explicit N1/N2 or mandatory Japanese clause.
  if (noJpMatch && !mandMatch) {
    return {
      status: 'english_ok_no_jp',
      jlptLevel: null,
      evidenceQuote: snippetAround(combined, noJpMatch.index, noJpMatch[0].length),
    };
  }

  if (mandMatch) {
    return {
      status: 'jp_required',
      jlptLevel: jlptLevel === 'N1' || jlptLevel === 'N2' ? jlptLevel : null,
      evidenceQuote: snippetAround(combined, mandMatch.index, mandMatch[0].length),
    };
  }

  // Script-composition check on the official JD body (zero guessing)
  if (desc.length >= 160) {
    const compact = desc.replace(/\s+/g, '');
    const jpChars = (compact.match(/[\u3040-\u30ff\u4e00-\u9faf]/g) || []).length;
    const latinChars = (compact.match(/[A-Za-z]/g) || []).length;
    const jpRatio = compact.length > 0 ? jpChars / compact.length : 0;
    const latinRatio = compact.length > 0 ? latinChars / compact.length : 0;

    if (jpRatio < 0.05 && latinRatio >= 0.55) {
      return {
        status: 'english_jd_no_jp_req',
        jlptLevel: null,
        evidenceQuote: null,
      };
    }
    if (jpRatio >= 0.2) {
      return {
        status: 'jp_required',
        jlptLevel,
        evidenceQuote: null,
      };
    }
  }

  return null;
}

const HK_CANTONESE_REQ_RE =
  /\b(?:(?:fluent|proficiency|proficient|native|strong|excellent|good\s+command\s+of)\s+(?:in\s+)?(?:written\s+and\s+(?:spoken|verbal)\s+)?(?:english\s+and\s+)?cantonese|cantonese\s+(?:is\s+)?(?:required|essential|mandatory|a\s+must)|spoken\s+cantonese(?:\s+and\s+english)?\s+(?:is\s+)?(?:required|essential))\b|流利廣東話|流利粵語|粵語(?:必須|流利)/i;

const HK_CANTONESE_PLUS_RE =
  /\b(?:cantonese\s+(?:is\s+)?(?:a\s+)?(?:plus|advantage|preferred|bonus|nice\s+to\s+have|not\s+required)|no\s+cantonese\s+required)\b/i;

const HK_MANDARIN_OK_RE =
  /\b(?:mandarin|putonghua|chinese)\b|普通話|普通话|中文/i;

function detectHkLangSignal(description: string | null | undefined): HkLangSignal | null {
  const d = String(description ?? '').trim();
  if (d.length < 100) return null;
  if (HK_CANTONESE_REQ_RE.test(d) && !HK_CANTONESE_PLUS_RE.test(d)) {
    return 'cantonese_req';
  }
  if (HK_MANDARIN_OK_RE.test(d)) {
    return 'mandarin_ok';
  }
  if (/\benglish\b/i.test(d)) {
    return 'english_only';
  }
  return null;
}

/**
 * Deterministic 2026 international work-visa pathway brief for DE / FR / SG / HK
 * (Stage U8-3). Surfaces statutory eligibility thresholds and compares against
 * official government occupation medians when available in the same currency.
 */
export function buildIntlVisaPathway(input: {
  countryCode?: string | null;
  direction?: string | null;
  jobFunction?: string | null;
  description?: string | null;
  intlGovWage?: IntlGovWageIntelligence | null;
}): IntlVisaPathwaySignal | null {
  const cc = String(input.countryCode ?? '').trim().toUpperCase();
  const gov = input.intlGovWage;

  if (cc === 'DE') {
    const std = 50_700;
    const red = 45_934;
    const shortage = isDeShortageOccupation(input.direction, input.jobFunction);
    let govMedianStatus: IntlVisaPathwaySignal['govMedianStatus'] = null;
    if (gov && gov.currency === 'EUR' && gov.annualP50 > 0) {
      govMedianStatus =
        gov.annualP50 >= std
          ? 'meets_standard'
          : gov.annualP50 >= red
            ? 'meets_reduced'
            : 'below_standard';
    }
    return {
      countryCode: 'DE',
      pathwayKey: 'de_blue_card',
      policyYear: 2026,
      standardThreshold: std,
      reducedThreshold: red,
      currency: 'EUR',
      period: 'year',
      shortageTrack: shortage,
      finservTrack: false,
      govMedianStatus,
      hkLangSignal: null,
      sourceUrl: 'https://www.make-it-in-germany.com/en/visa-residence/types/eu-blue-card',
    };
  }

  if (cc === 'FR') {
    return {
      countryCode: 'FR',
      pathwayKey: 'fr_passeport_talent',
      policyYear: 2026,
      standardThreshold: 59_373,
      reducedThreshold: 39_582,
      currency: 'EUR',
      period: 'year',
      shortageTrack: false,
      finservTrack: false,
      govMedianStatus: null,
      hkLangSignal: null,
      sourceUrl: 'https://www.service-public.fr/particuliers/vosdroits/F16922',
    };
  }

  if (cc === 'SG') {
    const finserv = isSgFinservRole(input.direction, input.jobFunction);
    const stdMonthly = finserv ? 6_200 : 5_600;
    let govMedianStatus: IntlVisaPathwaySignal['govMedianStatus'] = null;
    if (gov && gov.currency === 'SGD' && gov.annualP50 > 0) {
      const govMonthly = Math.round(gov.annualP50 / 12);
      govMedianStatus = govMonthly >= stdMonthly ? 'meets_standard' : 'below_standard';
    }
    return {
      countryCode: 'SG',
      pathwayKey: 'sg_ep_compass',
      policyYear: 2026,
      standardThreshold: stdMonthly,
      reducedThreshold: null,
      currency: 'SGD',
      period: 'month',
      shortageTrack: false,
      finservTrack: finserv,
      govMedianStatus,
      hkLangSignal: null,
      sourceUrl: 'https://www.mom.gov.sg/passes-and-permits/employment-pass/eligibility',
    };
  }

  if (cc === 'HK') {
    return {
      countryCode: 'HK',
      pathwayKey: 'hk_iang_ttps_gep',
      policyYear: 2026,
      standardThreshold: null,
      reducedThreshold: null,
      currency: 'HKD',
      period: null,
      shortageTrack: false,
      finservTrack: false,
      govMedianStatus: null,
      hkLangSignal: detectHkLangSignal(input.description),
      sourceUrl: 'https://www.immd.gov.hk/eng/services/visas/TTPS.html',
    };
  }

  return null;
}

export function buildJobDetailIntelligence(params: {
  job: Record<string, unknown>;
  companyRow: Record<string, unknown> | null;
  salaryBenchmark: SalaryBenchmark | null;
  linkCheck: JobLinkCheckSummary | null;
  companyMomentum: CompanyHiringMomentum | null;
  usVisaProfile?: UsVisaFourPieceProfile | null;
  dolWage?: DolWageIntelligence | null;
  intlGovWage?: IntlGovWageIntelligence | null;
  nowMs?: number;
}): JobDetailIntelligence {
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
  const { job, companyRow, salaryBenchmark, linkCheck, companyMomentum, usVisaProfile, dolWage, intlGovWage, nowMs } = params;

  const posting = computePostingIntelligence(
    {
      posted_at: str(job.posted_at),
      first_seen_at: str(job.first_seen_at),
    },
    linkCheck,
    nowMs,
  );

  const ats = classifyAtsChannel(str(job.apply_url), str(job.job_url), str(job.source_key));

  const roleSignals = extractJobRoleSignals({
    title: str(job.title),
    company: str(job.company),
    direction: str(job.direction),
    description: str(job.description),
    employment_kind: str(job.employment_kind),
    requirements_structured: job.requirements_structured,
  });

  const compensation = buildCompensationIntelligence({
    salary_range: str(job.salary_range),
    country_code: str(job.country_code),
    direction: str(job.direction),
    job_function: str(job.job_function),
    salaryBenchmark,
  });

  const hiringIntel = buildHiringIntelBrief({
    company: str(job.company),
    qualityTier: str(companyRow?.quality_tier),
    countryCode: str(job.country_code),
  });

  const jpEnglishSignal = extractJpEnglishSignal(
    str(job.country_code),
    str(job.title),
    str(job.description),
  );

  const intlVisaPathway = buildIntlVisaPathway({
    countryCode: str(job.country_code),
    direction: str(job.direction),
    jobFunction: str(job.job_function),
    description: str(job.description),
    intlGovWage: intlGovWage ?? null,
  });

  return {
    posting,
    ats,
    roleSignals,
    compensation,
    companyMomentum,
    hiringIntel,
    ...(usVisaProfile ? { usVisaProfile } : {}),
    ...(dolWage ? { dolWage } : {}),
    ...(intlGovWage ? { intlGovWage } : {}),
    ...(jpEnglishSignal ? { jpEnglishSignal } : {}),
    ...(intlVisaPathway ? { intlVisaPathway } : {}),
  };
}
