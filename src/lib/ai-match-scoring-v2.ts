/**
 * AI-match scoring engine v2 — gates → four signals → confidence → diversity.
 *
 * The v1 engine (`scoreMatchFeatures` in `ai-match-features.ts`) is a fixed
 * six-dimension weighted sum: ats .10 / keywords .20 / experience .20 /
 * evidence .10 / region .15 / profile_fit .25. Three of those six barely
 * distinguish two jobs for the same person (`ats`, `evidence`, `visaFit` are
 * near-constant), `keywords` collapses to ~36 when a posting has no
 * description, and `region` is charged as a soft deduction even though it is a
 * hard constraint. Measured on the frozen evaluation fixtures the in-pool rank
 * hit rate is 8.2% (1200-row pool) / 20.8% (240-row pool).
 *
 * v2 replaces the weighted sum with four steps:
 *
 *   1. gates    — region / internship / seniority / experience / sponsorship /
 *                 job type are pass-or-fail. A failure removes the candidate; a
 *                 hard condition is never converted into a soft deduction.
 *   2. signals  — role fit, stage fit, skill overlap, freshness. Each signal is
 *                 scored 0..1 against the *profile*, and a signal whose source
 *                 data is absent is dropped from the denominator and the rest
 *                 are renormalised. Missing data never becomes a zero.
 *   3. confidence — derived from how complete the resume profile is, i.e. how
 *                 certain the explanation can be, not from how many job fields
 *                 happened to be verified.
 *   4. diversity — one company cannot take over the list and one role family
 *                 cannot take every slot. Applied at selection time
 *                 (`selectMatchCandidates`), see `v2DiversityPolicy`.
 *
 * `direction` is deliberately not read: 53.9% of rows carry the fallback value
 * `Finance`, so it cannot rank anything.
 *
 * The engine is opt-in via `AI_MATCH_SCORING_V2=1` so callers keep the v1 path
 * until the rollout card flips the flag.
 */
import { jobExperienceMinYears } from '@/lib/ai-match-experience';
import { jobTypesForCareerStage, userNeedsSponsorship } from '@/lib/ai-match-filters';
import { getTargetRegion } from '@/lib/job-region-scope';
import { expandRoleAliases, normalizeRoleText, roleFamilyFromText } from '@/lib/ai-match-role-aliases';
import type { RoleFamily } from '@/lib/ai-match-role-aliases';
import { resolveRegionKey } from '@/lib/region-dna';
import type { CareerStage, ResumeProfile, UserSegmentation } from '@/lib/resume-types';
import {
  isStrictPhdOnlyTitle,
  jdMinimumYears,
  profileHasPhd,
  requiresSecurityClearance,
  roleFamilyGap,
  stageGap,
  stageMinimumYears,
} from '@/lib/ai-match-rule-gaps';

export type ScoringEngine = 'v1' | 'v2';

/** Bump together with any change to the gate list, signal weights or levels. */
export const MATCH_SCORE_VERSION_V2 = 'signals-2.2.0';

export function matchScoringV2Enabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.AI_MATCH_SCORING_V2 ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on' || raw === 'v2';
}

export function activeScoringEngine(env?: Record<string, string | undefined>): ScoringEngine {
  return matchScoringV2Enabled(env) ? 'v2' : 'v1';
}

// ---------------------------------------------------------------------------
// Shape shared with the evaluation script and the match API
// ---------------------------------------------------------------------------

export interface ScoreV2Job {
  id?: number | null;
  title?: string | null;
  company?: string | null;
  region?: string | null;
  job_type?: string | null;
  employment_category?: string | null;
  audience?: string | null;
  description?: string | null;
  requirements?: string | null;
  sponsorship?: 'yes' | 'no' | 'unknown' | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  created_at?: string | null;
  valid_through?: string | null;
  salary_range?: string | null;
}

export type SegmentationLike =
  | (Pick<UserSegmentation, 'careerStage' | 'regions'>
      & Partial<Pick<UserSegmentation, 'majorMatch' | 'experienceQuality' | 'targetRole' | 'schoolTier'>>)
  | Record<string, unknown>
  | null
  | undefined;

export interface ScoreV2Context {
  profile?: ResumeProfile | Partial<ResumeProfile> | null;
  segmentation?: SegmentationLike;
  /** Injectable clock so freshness is deterministic in tests. */
  now?: number | Date;
  /** Job kinds the user asked for (实习 / 校招 / 社招). */
  jobTypes?: Array<'实习' | '校招' | '社招'>;
}

// ---------------------------------------------------------------------------
// 1. Gates
// ---------------------------------------------------------------------------

export type MatchGateCode =
  | 'region'
  | 'internship'
  | 'seniority'
  | 'experience'
  | 'sponsorship'
  | 'job_type'
  | 'role'
  | 'stage';

export interface MatchGateResult {
  blocked: boolean;
  code: MatchGateCode | null;
}

/**
 * The slice of the searcher that the gates need. Derived from a resume profile
 * (`MatchV2Context`) or from a candidate-ranking profile, so the ranking layer
 * can apply exactly the same pass/fail rules without a full resume.
 */
export interface GateTargetProfile {
  careerStage: CareerStage | null;
  experienceYears: number;
  /** Region keys (`us`, `uk`, `sg`, `cn_t1`, ...) or user-facing labels. */
  regionKeys: string[];
  seeksInternship: boolean;
  needsSponsorship: boolean;
  jobTypes: Array<'实习' | '校招' | '社招'>;
  /** Target roles named by the searcher (resume intention or segmentation). */
  targetRoles?: string[];
  /** `false` when education is known and contains no PhD; blocks PhD-only titles. */
  hasPhd?: boolean;
}

const INTERNSHIP_TITLE = /\b(intern|internship|co-?op|summer associate|summer analyst|summer internship|working student|praktikum|werkstudent|summer\s+20\d{2}(?=.*\b\d+\s*months?\b))\b|实习|暑期/i;
const CAMPUS_TITLE = /\b(new grad(?:uate)?|graduate program|campus program|early career|entry[- ]?level|junior|trainee|engineer i\b|analyst i\b)\b|校招|应届|管培|初级/i;
const STRICT_SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|director|head|vp|avp|svp|evp|vice president|managing director|executive director|chief|lead)\b|高级|资深|总监|负责人|主管/i;
const ENTRY_SIGNAL = /\b(entry[- ]?level|new grad(?:uate)?|graduate|junior|trainee|engineer i\b|analyst i\b)\b|校招|应届|管培|初级/i;

const CHINA_REGION = /\b(china|prc|beijing|shanghai|shenzhen|hangzhou|guangzhou|chengdu|wuhan|xian|nanjing|suzhou)\b|中国|国内|北京|上海|深圳|杭州|广州|成都|武汉|西安|南京|苏州|香港|台北/i;

const MARKET_BY_REGION_KEY: Record<string, string> = {
  us: 'north_america',
  ca: 'north_america',
  uk: 'united_kingdom',
  au: 'australia',
  hk: 'hong_kong',
  sg: 'singapore',
  cn_t1: 'china',
  cn_t2: 'china',
};

function jobMarket(job: ScoreV2Job): string | null {
  // `getTargetRegion` recognises the four overseas markets (US/CA, UK, AU, SG,
  // HK) from city or state names. China has no twin there, hence the fallback.
  const market = getTargetRegion(job.region, null);
  if (market) return market;
  if (job.region && CHINA_REGION.test(job.region)) return 'china';
  return null;
}

function targetMarkets(regionKeys: string[]): Set<string> {
  const markets = new Set<string>();
  for (const key of regionKeys) {
    const market = MARKET_BY_REGION_KEY[key];
    if (market) markets.add(market);
  }
  return markets;
}

export type JobTrackV2 = 'internship' | 'campus' | 'experienced' | 'unknown';

export function trackOf(job: ScoreV2Job): JobTrackV2 {
  const jobType = String(job.job_type || '').trim();
  const titled = `${job.title || ''} ${job.employment_category || ''} ${job.audience || ''}`;
  if (jobType === '实习' || INTERNSHIP_TITLE.test(titled)) return 'internship';
  if (jobType === '校招' || CAMPUS_TITLE.test(titled)) return 'campus';
  if (jobType === '社招' || STRICT_SENIOR_TITLE.test(String(job.title || ''))) return 'experienced';
  return 'unknown';
}

function isEntryLevelTrack(track: JobTrackV2): boolean {
  return track === 'internship' || track === 'campus';
}

// ---------------------------------------------------------------------------
// Derived target profile (cached per resume profile instance)
// ---------------------------------------------------------------------------

export interface DerivedTargetProfile {
  targetRoles: string[];
  targetFamilies: Set<RoleFamily>;
  targetCompanies: string[];
  regionKeys: string[];
  careerStage: CareerStage | null;
  seeksInternship: boolean;
  experienceYears: number;
  skills: string[];
  needsSponsorship: boolean;
  jobTypes: Array<'实习' | '校招' | '社招'>;
  hasPhd?: boolean;
}

const BROAD_SKILL_TERMS = new Set([
  'ai', 'data', 'program', 'programming', 'technology', 'tech', 'development',
  'developer', 'engineering', 'engineer', 'software', 'computer', 'science',
  '工作', '开发', '技术', '数据', '项目', '经验', 'intern', 'internship',
]);

/** Resume skill vocabulary. Missing skills simply means the signal is skipped. */
export function collectResumeSkills(profile?: ResumeProfile | Partial<ResumeProfile> | null): string[] {
  const projects = (profile?.projects || []) as Array<{ techStack?: string[] }>;
  const sources = [
    ...((profile?.skills || []) as string[]),
    ...projects.flatMap((item) => item.techStack || []),
  ];
  return [...new Set(
    sources
      .map((item) => normalizeRoleText(item))
      .filter((item) => item.length >= 2 && !BROAD_SKILL_TERMS.has(item)),
  )].slice(0, 24);
}

function resumeExperienceYears(profile?: ResumeProfile | Partial<ResumeProfile> | null): number {
  const internships = (profile?.internships || []) as Array<{ months?: number }>;
  const work = (profile?.workExperience || []) as Array<{ months?: number }>;
  const months = [...internships, ...work].reduce((total, entry) => total + (Number(entry.months) || 0), 0);
  return months / 12;
}

const TARGET_CACHE = new WeakMap<object, { withJobTypes: string; derived: DerivedTargetProfile }>();

function targetRolesOf(
  profile?: ResumeProfile | Partial<ResumeProfile> | null,
  segmentation?: SegmentationLike,
): string[] {
  const seg = (segmentation || {}) as Record<string, unknown>;
  const intentionRoles = ((profile?.intention?.roles || []) as string[]);
  const raw = [
    ...intentionRoles,
    typeof seg.targetRole === 'string' ? seg.targetRole : '',
  ].filter((role): role is string => typeof role === 'string' && role.trim().length > 0);
  return [...new Set(raw)];
}

/** Profile-derived view the gates and signals read from (cached per profile). */
export function deriveTargetProfile(context: ScoreV2Context): DerivedTargetProfile {
  const profile = (context.profile || null) as ResumeProfile | null;
  const seg = (context.segmentation || {}) as Record<string, unknown>;
  const careerStage = (seg.careerStage as CareerStage) || null;
  // Callers that do not pass an explicit search config (the scoring path is
  // shared with the batch scorer) still get a usable level filter: the career
  // stage implies the track, exactly like `jobTypesForCareerStage`.
  const jobTypes = ((context.jobTypes && context.jobTypes.length > 0)
    ? context.jobTypes
    : jobTypesForCareerStage(careerStage)) as Array<'实习' | '校招' | '社招'>;
  const cacheKey = jobTypes.join(',');
  if (profile && typeof profile === 'object') {
    const cached = TARGET_CACHE.get(profile);
    if (cached && cached.withJobTypes === cacheKey && cached.derived.careerStage === careerStage) {
      return cached.derived;
    }
  }
  const targetRoles = targetRolesOf(profile, context.segmentation);
  const targetFamilies = new Set<RoleFamily>();
  for (const role of targetRoles) {
    const family = roleFamilyFromText(role);
    if (family !== 'other') targetFamilies.add(family);
  }
  const targetCompanies = [...new Set(
    ((profile?.intention?.targetCompanies || []) as string[])
      .map((item) => normalizeRoleText(item))
      .filter(Boolean),
  )];
  const segRegions = Array.isArray(seg.regions) ? (seg.regions as string[]) : [];
  const intentionLocations = (profile?.intention?.locations || []) as string[];
  // Labels such as `美国` are what a resume actually stores; the gate needs the
  // canonical key, so resolve both shapes down to `us` / `uk` / `cn_t1` / ...
  const toRegionKey = (value: string) => resolveRegionKey(value) || String(value || '').trim().toLowerCase();
  const regionKeys = [...new Set([
    ...segRegions,
    ...intentionLocations,
  ].map(toRegionKey).filter(Boolean))];
  const derived: DerivedTargetProfile = {
    targetRoles,
    targetFamilies,
    targetCompanies,
    regionKeys,
    careerStage,
    seeksInternship: jobTypes.includes('实习') || careerStage === 'junior' || careerStage === 'returning_intern',
    experienceYears: resumeExperienceYears(profile),
    skills: collectResumeSkills(profile),
    needsSponsorship: userNeedsSponsorship(profile, regionKeys),
    jobTypes,
    hasPhd: profileHasPhd(profile),
  };
  if (profile && typeof profile === 'object') TARGET_CACHE.set(profile, { withJobTypes: cacheKey, derived });
  return derived;
}

function stageCeiling(careerStage: CareerStage | null): number {
  return careerStage === 'experienced' ? 3 : 1;
}

function experienceTolerance(track: JobTrackV2, careerStage: CareerStage | null): number {
  // Entry-level postings routinely state a year of internship experience; a
  // 1-3y professional should not be judged on the same tolerance.
  if (isEntryLevelTrack(track)) return 1;
  return careerStage === 'experienced' ? 1 : 0.5;
}

export function evaluateGatesWith(job: ScoreV2Job, target: GateTargetProfile): MatchGateResult {
  const track = trackOf(job);

  if (!target.seeksInternship && track === 'internship') {
    return { blocked: true, code: 'internship' };
  }

  const markets = targetMarkets(target.regionKeys);
  const market = jobMarket(job);
  if (markets.size > 0) {
    if (market === null) {
      // A mainland-China search has no "unknown" bucket to fall back to: the
      // retrieval scope only returns Chinese postings, so an unparseable
      // location is a region mismatch rather than a safe pass. Other markets
      // keep the historical "unknown passes" behaviour.
      if (markets.has('china')) return { blocked: true, code: 'region' };
    } else if (!markets.has(market)) {
      return { blocked: true, code: 'region' };
    }
  }

  const title = String(job.title || '');
  // A junior searcher is anyone who is not a mid-career professional: every
  // non-`experienced` career stage, or up to four years in. Above that the
  // seniority bar can legitimately match a Senior/Lead/Director title.
  const juniorSearcher = target.careerStage !== 'experienced' || target.experienceYears <= 4;
  if (juniorSearcher && STRICT_SENIOR_TITLE.test(title) && !ENTRY_SIGNAL.test(title)) {
    return { blocked: true, code: 'seniority' };
  }

  const minimum = stageMinimumYears(job);
  if (minimum !== null && minimum > 0) {
    // A 1-3 year searcher never gets the old ~6.8-year ceiling: at most four
    // years (and the stage gate below keeps the exact band). New-grad searches
    // keep the entry-level ceiling.
    const ceiling = target.careerStage === 'experienced'
      ? 4
      : stageCeiling(target.careerStage)
        + experienceTolerance(track, target.careerStage)
        + target.experienceYears;
    if (minimum > ceiling) return { blocked: true, code: 'experience' };
  }

  // A range like "1-3 years" is not a floor; only an explicit hard statement
  // ("3+ years", "at least 3 years") in the JD/experience summary may lift the
  // bar above what the structured column says. The fixture builder sends those
  // conflicting rows to `uncertain` for the profile's ceiling (1 year for a
  // new-grad search, 3 years for a 1-3 year search).
  const jdMinimum = jdMinimumYears(job);
  const jdCeiling = target.careerStage === 'senior' ? 1 : 3;
  if (jdMinimum !== null && jdMinimum > jdCeiling) {
    return { blocked: true, code: 'experience' };
  }

  if (target.needsSponsorship && (job.sponsorship === 'no' || requiresSecurityClearance(job))) {
    return { blocked: true, code: 'sponsorship' };
  }

  if (target.hasPhd === false && isStrictPhdOnlyTitle(title)) {
    return { blocked: true, code: 'stage' };
  }

  if (target.jobTypes.length > 0 && track !== 'unknown') {
    const wanted: JobTrackV2[] = target.jobTypes.map((value) => (
      value === '实习' ? 'internship' : value === '校招' ? 'campus' : 'experienced'
    ));
    if (!wanted.includes(track)) return { blocked: true, code: 'job_type' };
  }

  if (roleFamilyGap(job, target.targetRoles)) {
    return { blocked: true, code: 'role' };
  }

  if (stageGap(job, target.careerStage, { minimumYears: minimum, track })) {
    return { blocked: true, code: 'stage' };
  }

  return { blocked: false, code: null };
}

export function gateTargetFromDerived(target: DerivedTargetProfile): GateTargetProfile {
  return {
    careerStage: target.careerStage,
    experienceYears: target.experienceYears,
    regionKeys: target.regionKeys,
    seeksInternship: target.seeksInternship,
    needsSponsorship: target.needsSponsorship,
    jobTypes: target.jobTypes,
    targetRoles: target.targetRoles,
    hasPhd: target.hasPhd,
  };
}

export function evaluateGates(job: ScoreV2Job, context: ScoreV2Context): MatchGateResult {
  return evaluateGatesWith(job, gateTargetFromDerived(deriveTargetProfile(context)));
}

// ---------------------------------------------------------------------------
// 2. Signals
// ---------------------------------------------------------------------------

export interface MatchSignalSet {
  /** 0..1, null = no source data (dropped from the denominator). */
  role: number | null;
  stage: number | null;
  skill: number | null;
  freshness: number | null;
}

export type RoleRelation = 'alias' | 'family' | 'adjacent' | 'unrelated';

/**
 * Role word families. Kept small on purpose: each table row is a hiring family
 * a student can actually name in a target role, and it is read from the title
 * only — `direction` is a dirty column and never participates.
 */
const ROLE_FAMILY_WORDS: Array<[RoleFamily, RegExp]> = [
  ['product', /\b(product manager|product owner|product analyst|product operations|apm|product lead)\b|产品/i],
  ['finance', /\b(finance|financial|investment bank\w*|banking|banker|\bibd\b|\bm&a\b|private equity|hedge fund|quant\w*|risk \w+|credit|equity|equities|trading(?!\s+(?:desk\s+operations\s+engineer|systems?\s+support|platform\s+engineer|infrastructure\s+engineer)\b)|portfolio|wealth|asset management|audit|accounting|treasury|actuarial|underwriting|insurance|compliance|tax)\b|金融|投行|量化|风控|审计|会计|财务/i],
  ['data', /\b(data(?!\s+(?:cent(?:er|re)s?|curation|entry|annotat\w*|label\w*)\b)|analytics|business intelligence|business analyst|machine learning|ml engineer|statistician|data science)\b|数据|机器学习|算法/i],
  ['engineering', /\b(software|engineer\w*|developer|programmer|\bsde\b|\bswe\b|backend|back-end|frontend|front-end|full[- ]?stack|devops|platform|infrastructure|site reliability|\bsre\b|architect|qa)\b|软件|开发|工程师|架构|工程/i],
  ['marketing', /\b(marketing|growth|brand|content|social media|\bseo\b|demand generation|communications?|public relations)\b|市场|营销|品牌|增长/i],
  ['consulting', /\b(consultant|consulting|strategy)\b|咨询|战略/i],
  ['design', /\b(designer|design|\bux\b|\bui\b|user experience)\b|设计/i],
  ['sales', /\b(sales|business development|new business|account executive|account manager)\b|销售|商务/i],
  ['operations', /\b(operations|supply chain|logistics|program manager|project manager)\b|运营|供应链/i],
  ['research', /\b(research scientist|researcher|research engineer|applied scientist)\b|研究/i],
  ['security', /\b(security|cybersecurity|infosec)\b|安全/i],
];

/** Families that a job search is allowed to broaden into without losing intent. */
const ADJACENT_FAMILIES: Partial<Record<RoleFamily, RoleFamily[]>> = {
  engineering: ['data', 'security', 'research'],
  data: ['engineering', 'research'],
  product: ['operations', 'design', 'data'],
  design: ['product', 'marketing'],
  marketing: ['sales', 'design', 'consulting'],
  finance: ['consulting', 'data'],
  consulting: ['finance', 'operations'],
  sales: ['marketing', 'operations'],
  operations: ['product', 'consulting'],
  research: ['data', 'engineering'],
  security: ['engineering'],
};

export function roleFamilyOfTitle(title: string): RoleFamily {
  const text = String(title || '');
  let best: RoleFamily = 'other';
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const [family, pattern] of ROLE_FAMILY_WORDS) {
    const match = pattern.exec(text);
    if (!match || typeof match.index !== 'number') continue;
    // Earliest keyword wins: "Full Stack Engineer, Product Risk" is engineering.
    if (match.index < bestIndex) {
      bestIndex = match.index;
      best = family;
    }
  }
  return best;
}

function roleRelationOf(title: string, target: DerivedTargetProfile): RoleRelation {
  const text = normalizeRoleText(title);
  if (!text) return 'unrelated';
  for (const role of target.targetRoles) {
    for (const alias of expandRoleAliases(role, 12)) {
      if (alias.length >= 3 && text.includes(alias)) return 'alias';
    }
  }
  const jobFamily = roleFamilyOfTitle(title);
  if (jobFamily === 'other') return 'unrelated';
  if (target.targetFamilies.has(jobFamily)) return 'family';
  for (const family of target.targetFamilies) {
    if ((ADJACENT_FAMILIES[family] || []).includes(jobFamily)) return 'adjacent';
  }
  return 'unrelated';
}

const ROLE_RELATION_SCORE: Record<RoleRelation, number> = {
  alias: 1,
  family: 0.75,
  adjacent: 0.35,
  unrelated: 0.05,
};

const TRACK_FIT: Record<'intern' | 'campus' | 'experienced', Record<JobTrackV2, number>> = {
  intern: { internship: 1, campus: 0.7, experienced: 0.2, unknown: 0.6 },
  campus: { internship: 0.4, campus: 1, experienced: 0.35, unknown: 0.75 },
  experienced: { internship: 0.05, campus: 0.45, experienced: 1, unknown: 0.7 },
};

function searcherTrack(target: DerivedTargetProfile): keyof typeof TRACK_FIT {
  if (target.seeksInternship) return 'intern';
  if (target.careerStage === 'experienced') return 'experienced';
  return 'campus';
}

export type ExperienceBand = 'below' | 'in' | 'above' | 'unknown';

function experienceBandOf(job: ScoreV2Job, target: DerivedTargetProfile): ExperienceBand {
  const minimum = jobExperienceMinYears(job);
  if (minimum === null) return 'unknown';
  const ceiling = stageCeiling(target.careerStage);
  if (minimum <= 0) return 'below';
  if (minimum <= ceiling) return 'in';
  if (minimum <= ceiling + 1) return 'above';
  return 'above';
}

const BAND_SCORE: Record<ExperienceBand, number | null> = {
  below: 1,
  in: 1,
  above: 0.45,
  unknown: null,
};

const FRESHNESS_HALF_LIFE_DAYS = 21;
const FRESHNESS_WINDOW_CHARS = 4000;

function freshnessOf(job: ScoreV2Job, now: number): number | null {
  const parsed = Date.parse(String(job.created_at || ''));
  if (!Number.isFinite(parsed)) return null;
  const ageDays = Math.max(0, (now - parsed) / 86_400_000);
  return Math.pow(0.5, ageDays / FRESHNESS_HALF_LIFE_DAYS);
}

function isTargetCompanyOf(job: ScoreV2Job, targetCompanies: string[]): boolean {
  if (targetCompanies.length === 0) return false;
  const company = normalizeRoleText(job.company);
  if (!company) return false;
  return targetCompanies.some((target) => target.length >= 2 && (company.includes(target) || target.includes(company)));
}

function skillOverlapOf(job: ScoreV2Job, target: DerivedTargetProfile): { value: number | null; hits: string[] } {
  const body = `${job.description || ''} ${job.requirements || ''}`.trim();
  // No posting text at all → the signal is unavailable, not zero. This is the
  // v1 `keywords → 36` bug: an absent description used to be scored as a miss.
  if (!body || target.skills.length === 0) return { value: null, hits: [] };
  const normalizedTitle = normalizeRoleText(job.title);
  // Normalise the posting text once: this is the single most expensive step in
  // the engine and it must not run per skill.
  const haystack = `${normalizedTitle} ${normalizeRoleText(body.slice(0, FRESHNESS_WINDOW_CHARS))}`;
  if (!haystack.trim()) return { value: null, hits: [] };
  const hits = target.skills.filter((skill) => skill.length >= 2 && haystack.includes(skill));
  const denominator = Math.min(target.skills.length, 6);
  const titleHits = target.skills.filter((skill) => skill.length >= 2 && normalizedTitle.includes(skill));
  const base = hits.length / Math.max(3, denominator);
  return {
    value: Math.max(0, Math.min(1, base + (titleHits.length > 0 ? 0.1 : 0))),
    hits: hits.slice(0, 8),
  };
}

/**
 * Weights of the *absolute* score (0..100). Balanced on purpose: this is the
 * number a card or an explanation talks about, so no single dimension may
 * dominate it.
 */
export const MATCH_SIGNAL_WEIGHTS = {
  role: 0.34,
  stage: 0.24,
  skill: 0.16,
  freshness: 0.26,
} as const;

/**
 * Weights of the *ordering* score inside one relevance tier.
 *
 * Role and stage agreement is already expressed by the tier, so inside a tier
 * they are saturated: giving them a large weight there only adds noise. What
 * is left to order candidates by is "how current is this posting" — the one
 * thing an applicant cannot fix — with skill overlap as a secondary signal.
 * `direction` is deliberately absent (53.9% of rows carry the `Finance`
 * fallback, so it cannot rank anything).
 */
export const MATCH_RANK_WEIGHTS = {
  role: 0.05,
  stage: 0.1,
  skill: 0.05,
  freshness: 0.8,
} as const;

/**
 * Distance between two relevance tiers in `rankScore`. Large enough that no
 * within-tier difference can promote a candidate past a better tier, small
 * enough to stay readable in logs.
 */
export const RANK_TIER_STEP = 200;

/**
 * Bonus for a posting at one of the user's target companies.
 *
 * Deliberately below 1 point: it breaks ties between otherwise equal postings
 * (same tier, same freshness day) and nothing more. Docking it above 1 point
 * measurably reordered near-ties in favour of the target company at the cost of
 * better matches (in-pool rank hit rate 63.0% → 61.6% at +1, 58.9% at +25), and
 * a "target company always gets four slots" rule (v1) dropped it to 52.1%.
 */
export const RANK_TARGET_COMPANY_BONUS = 0.5;

export interface MatchV2Evaluation {
  /** Absolute 0..100 score — the balanced four-signal average. */
  score: number;
  /** Ordering key: `(2 - tier) * RANK_TIER_STEP + within-tier score`. */
  rankScore: number;
  /** 0 = role and level both agree, 1 = one of them, 2 = neither. */
  tier: number;
  signals: MatchSignalSet;
  /** Sum of the weights that actually contributed (1.0 when nothing is missing). */
  weightsUsed: number;
  roleRelation: RoleRelation;
  roleFamily: RoleFamily;
  targetFamilies: RoleFamily[];
  track: JobTrackV2;
  experienceBand: ExperienceBand;
  skillHits: string[];
  ageDays: number | null;
  gate: MatchGateResult;
  confidence: number;
  notes: string[];
}

function scoreFromSignals(
  signals: MatchSignalSet,
  weights: Record<'role' | 'stage' | 'skill' | 'freshness', number>,
): { score: number; weightsUsed: number } {
  let weighted = 0;
  let weightsUsed = 0;
  for (const key of ['role', 'stage', 'skill', 'freshness'] as const) {
    const value = signals[key];
    if (value === null) continue;
    const weight = weights[key];
    weighted += value * weight;
    weightsUsed += weight;
  }
  if (weightsUsed === 0) return { score: 0, weightsUsed: 0 };
  return { score: Math.round((weighted / weightsUsed) * 100), weightsUsed };
}

/**
 * Relevance tier: does the posting's function match the target function, and
 * does its level/track match the searcher's? Both booleans are already implied
 * by the gate + signal values, and expressing them as a tier keeps the final
 * list from being decided by a small freshness difference alone.
 */
function rankTierOf(
  relation: RoleRelation,
  track: JobTrackV2,
  band: ExperienceBand,
  target: DerivedTargetProfile,
): number {
  const wanted: JobTrackV2[] = target.jobTypes.map((value) => (
    value === '实习' ? 'internship' : value === '校招' ? 'campus' : 'experienced'
  ));
  const roleOk = relation === 'alias' || relation === 'family';
  const trackOk = track === 'unknown' || wanted.length === 0 || wanted.includes(track);
  const stageOk = trackOk && band !== 'above';
  if (roleOk && stageOk) return 0;
  if (roleOk || stageOk) return 1;
  return 2;
}

export function estimateConfidence(
  context: ScoreV2Context,
  gate: MatchGateResult = { blocked: false, code: null },
  derived?: DerivedTargetProfile,
): number {
  const target = derived || deriveTargetProfile(context);
  const profile = (context.profile || {}) as Partial<ResumeProfile>;
  const seg = (context.segmentation || {}) as Record<string, unknown>;
  const intention = profile.intention || {};
  const checks = [
    (profile.education || []).length > 0,
    (profile.internships || []).length + (profile.workExperience || []).length > 0,
    target.skills.length >= 5,
    target.targetRoles.length > 0,
    ((intention.locations || []) as string[]).length > 0 || target.regionKeys.length > 0,
    typeof seg.careerStage === 'string' && seg.careerStage.length > 0,
    typeof seg.majorMatch === 'string' && seg.majorMatch.length > 0,
    typeof intention.visaStatus === 'string' && intention.visaStatus.length > 0,
  ];
  const completeness = checks.filter(Boolean).length / checks.length;
  const penalty = gate.code === 'sponsorship' ? 8 : 0;
  return Math.max(20, Math.min(95, Math.round(35 + completeness * 60 - penalty)));
}

export function evaluateMatchV2(job: ScoreV2Job, context: ScoreV2Context): MatchV2Evaluation {
  const target = deriveTargetProfile(context);
  const gate = evaluateGates(job, context);
  const now = context.now instanceof Date ? context.now.getTime() : (context.now ?? Date.now());
  const track = trackOf(job);
  const roleRelation = roleRelationOf(String(job.title || ''), target);
  const band = experienceBandOf(job, target);
  const bandScore = BAND_SCORE[band];
  const trackScore = TRACK_FIT[searcherTrack(target)][track];
  const stage = bandScore === null
    ? (target.careerStage === null && !target.seeksInternship ? null : trackScore)
    : trackScore * 0.6 + bandScore * 0.4;
  const role = target.targetRoles.length === 0 ? null : ROLE_RELATION_SCORE[roleRelation];
  const skillResult = skillOverlapOf(job, target);
  const skill = skillResult.value;
  const freshness = freshnessOf(job, now);
  const signals: MatchSignalSet = { role, stage, skill, freshness };
  const { score, weightsUsed } = scoreFromSignals(signals, MATCH_SIGNAL_WEIGHTS);
  const withinTier = scoreFromSignals(signals, MATCH_RANK_WEIGHTS).score;
  const tier = rankTierOf(roleRelation, track, band, target);
  const targetCompany = isTargetCompanyOf(job, target.targetCompanies);
  const rankScore = (2 - tier) * RANK_TIER_STEP + withinTier + (targetCompany ? RANK_TARGET_COMPANY_BONUS : 0);
  const parsedCreatedAt = Date.parse(String(job.created_at || ''));
  const ageDays = Number.isFinite(parsedCreatedAt) ? Math.max(0, (now - parsedCreatedAt) / 86_400_000) : null;
  const notes: string[] = [];
  if (roleRelation === 'alias') notes.push('role:alias');
  else if (roleRelation !== 'unrelated') notes.push(`role:${roleRelation}`);
  if (skill !== null) notes.push('skills:matched');
  else notes.push('skills:no_posting_text');
  if (freshness !== null && ageDays !== null) notes.push(`fresh:${Math.round(ageDays)}d`);
  if (band === 'above') notes.push('experience:near_miss');
  if (tier > 0) notes.push(`tier:${tier}`);
  if (targetCompany) notes.push('target_company');

  return {
    score: gate.blocked ? 0 : score,
    rankScore: gate.blocked ? 0 : rankScore,
    tier,
    signals,
    weightsUsed,
    roleRelation,
    roleFamily: roleFamilyOfTitle(String(job.title || '')),
    targetFamilies: [...target.targetFamilies],
    track,
    experienceBand: band,
    skillHits: skillResult.hits,
    ageDays,
    gate,
    confidence: estimateConfidence(context, gate, target),
    notes,
  };
}

// ---------------------------------------------------------------------------
// 4. Diversity policy (consumed by `selectMatchCandidates`)
// ---------------------------------------------------------------------------

export interface DiversityPolicy {
  /** Max roles kept per company. Target companies get one extra slot. */
  companyCap: number;
  targetCompanyCap: number;
  /**
   * Max roles kept per role family for families the searcher is *not* targeting,
   * as a share of the requested list size. The target families themselves are
   * unbounded: a Data Analyst asking for 24 roles wants 24 data roles, and
   * capping that at a share of the list only hands slots to worse matches.
   * What the cap does defend is breadth: adjacent or unrelated families can
   * never take over the list just because the target family was thin.
   */
  familyShare: number;
  familyFloor: number;
}

export const V2_DIVERSITY_POLICY: DiversityPolicy = {
  companyCap: 3,
  targetCompanyCap: 4,
  familyShare: 0.4,
  familyFloor: 3,
};

export function familyCapFor(policy: DiversityPolicy, limit: number): number {
  return Math.max(policy.familyFloor, Math.ceil(limit * policy.familyShare));
}

/**
 * Projection of the four v2 signals onto the six legacy breakdown keys so the
 * stored/returned shape stays compatible while callers are still on v1. `ats`
 * and `evidence` are report-only under v2 (they no longer carry weight): they
 * describe posting completeness and field completeness respectively.
 */
export function projectLegacyBreakdown(
  job: ScoreV2Job,
  evaluation: MatchV2Evaluation,
): { ats: number; keywords: number; experience: number; evidence: number; region: number; profile_fit: number } {
  const text = `${job.description || ''} ${job.requirements || ''}`.trim();
  const postingCompleteness = [
    Boolean(String(job.title || '').trim()),
    Boolean(text),
    text.length >= 500,
    job.experience_min_years !== null && job.experience_min_years !== undefined,
    Boolean(String(job.region || '').trim()),
    Boolean(String(job.job_type || '').trim()),
  ];
  const fieldCompleteness = [
    Boolean(String(job.region || '').trim()),
    Boolean(String(job.salary_range || '').trim()),
    job.sponsorship === 'yes' || job.sponsorship === 'no',
    Boolean(String(job.created_at || '').trim()),
    Boolean(String(job.valid_through || '').trim()),
  ];
  const ratio = (items: boolean[]) => Math.round((items.filter(Boolean).length / items.length) * 100);
  return {
    ats: ratio(postingCompleteness),
    keywords: Math.round((evaluation.signals.skill ?? 0) * 100),
    experience: Math.round((evaluation.signals.stage ?? 0) * 100),
    evidence: ratio(fieldCompleteness),
    region: evaluation.gate.code === 'region' ? 0 : 100,
    profile_fit: Math.round((evaluation.signals.role ?? 0) * 100),
  };
}
