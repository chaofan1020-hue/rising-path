/**
 * R-1a evaluation fixture builder — gold set v2.
 *
 * Produces:
 *   scripts/fixtures/ai-match-eval/snapshot.json   retrieval pool per profile
 *   scripts/fixtures/ai-match-eval/gold-set.json   rule-seeded-v2 gold + review queue
 *
 * What changed in v2 (see docs/ai-match-retrieval-gap.md §6 / §8):
 *   1. the annotation universe is no longer "official 240-row pool + direction
 *      pages". It is: direction filter → region verdict → newest 6,000 rows by
 *      `created_at` desc (the window R-1b will actually retrieve from). Every
 *      gold row records `recency_rank` and `in_universe_window` (rank ≤ 1200).
 *   2. region matching is "country name / state code first + non-US city
 *      blacklist"; `CA`/`DE`-style ambiguous codes are never forced, they go to
 *      the uncertain queue instead.
 *   3. role family is derived from `title` only; `direction` is no longer a
 *      signal (it used to make every SDE-labelled posting "engineering gold").
 *   4. the software sub-family is explicit, so RF/FPGA/silicon/electrical
 *      engineering roles are `rejected` with a written reason instead of gold.
 *   5. `careerStage=senior` excludes internships / summer associates.
 *   6. rows whose `experience_min_years` contradicts the JD text ("5 or more
 *      years" in the body, 2 in the column) are `uncertain`, not gold.
 *   7. disputed / uncertain / rejected rows never enter the Recall denominator;
 *      every decision is written to `review_queue`.
 *
 * The gold set is *rule-seeded*, not human-annotated: `annotation` stays
 * `rule-seeded-v2`. A human still has to re-check `review_queue` before the
 * numbers are final (see docs/ai-match-eval-lite.md §8).
 *
 * Usage:
 *   pnpm tsx scripts/build-ai-match-eval-fixtures.ts \
 *     --env-file=.env.production.local --write
 *
 * Read-only: this script issues PostgREST SELECTs and calls the existing
 * search_ai_match_candidates_v7 RPC. It never writes to the database.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import dotenv from 'dotenv';

import { buildMatchRetrievalTerms, classifyJobTrack } from '../src/lib/ai-match-features';
import type { MatchJobType, SponsorshipFilter } from '../src/lib/ai-match-filters';
import {
  configuredAiMatchRegionScopeKeys,
  configuredRegionSearchPatterns,
} from '../src/lib/job-region-scope';
import type { ResumeProfile, UserSegmentation } from '../src/lib/resume-types';

type JsonRecord = Record<string, unknown>;

interface EvalProfileFixture {
  id: string;
  label: string;
  profile: ResumeProfile;
  segmentation: UserSegmentation;
  execution: {
    regionLabels: string[];
    jobTypes: MatchJobType[];
    sponsorship: SponsorshipFilter;
    directions: string[];
    goldRegionPatterns?: string[];
    goldScanPages?: number;
    goldPageSize?: number;
  };
}

interface ProfileFixtureFile {
  version: number;
  profiles: EvalProfileFixture[];
}

interface CandidateJob {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  direction: string | null;
  audience: string | null;
  job_type: string | null;
  employment_category: string | null;
  salary_range: string | null;
  sponsorship: 'yes' | 'no' | 'unknown' | null;
  valid_through: string | null;
  deadline_source: string | null;
  salary_source: string | null;
  location_source: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  experience_text: string | null;
  description: string | null;
  requirements: string | null;
  created_at: string | null;
  is_closed: boolean | null;
  description_length: number;
  lexical_score: number | null;
}

interface RetrievalSnapshot {
  terms: string[];
  scopes: string[];
  directions: string[];
  limit: number;
  rows_returned: number;
  duration_ms: number;
  error?: string;
}

interface SnapshotProfile {
  label: string;
  retrieval: RetrievalSnapshot;
  candidates: Array<{ id: number; lexical_score: number | null }>;
}

interface SnapshotFile {
  version: number;
  generation_id: string;
  generated_at: string;
  source: {
    env_file: string;
    endpoint: string;
    jobs_table: string;
    rpc: string;
    note: string;
  };
  profiles: Record<string, SnapshotProfile>;
  jobs: Record<string, CandidateJob>;
}

export type GoldVerdict = 'gold' | 'disputed' | 'uncertain' | 'rejected';

interface GoldJob {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  direction: string | null;
  job_type: string | null;
  experience_min_years: number | null;
  created_at: string | null;
  role_family: string;
  role_subfamily: string;
  reasons: string[];
  sparse: boolean;
  description_length: number;
  /** 1-based position in the direction + target-market stream ordered by created_at desc. */
  recency_rank: number;
  /** recency_rank <= universe.window_size (1,200). */
  in_universe_window: boolean;
  /** Verdict of the *deployed* ai_match_region_scope() replica (A mechanism ③). */
  deployed_scope: string | null;
  /** deployed_scope equals one of the profile's target scopes. */
  scope_correct: boolean | null;
  /** Present only when the experience column contradicts the JD text. */
  experience_conflict?: string;
}

interface DisputedJob extends GoldJob {
  dispute_reason: string;
}

interface UncertainJob extends GoldJob {
  uncertain_reason: string;
}

interface ReviewRow {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  verdict: GoldVerdict;
  region_match: boolean;
  region_market: string | null;
  region_evidence: string;
  stage_match: boolean;
  stage_track: string;
  role_match: boolean;
  role_family: string;
  role_subfamily: string;
  deployed_scope: string | null;
  scope_correct: boolean | null;
  recency_rank: number | null;
  in_universe_window: boolean | null;
  reason: string;
}

interface UniverseMeta {
  definition: string;
  target_size: number;
  size: number;
  reached_target: boolean;
  scanned_rows: number;
  scan_pages: number;
  window_size: number;
  in_window_count: number;
  directions: string[];
  markets: string[];
  newest_created_at: string | null;
  oldest_created_at: string | null;
  coverage_days: number | null;
  region_ambiguous_seen: number;
}

interface GoldProfile {
  label: string;
  gold: GoldJob[];
  disputed: DisputedJob[];
  uncertain: UncertainJob[];
  insufficient: boolean;
  insufficient_reason?: string;
  data_gap?: string;
  /** Rows that satisfied region + stage + role before cap selection. */
  eligible_count: number;
  effective_gold_count: number;
  disputed_count: number;
  /** Full id list (not just the review_queue sample) so noise_rate can be exact. */
  disputed_ids: number[];
  uncertain_ids: number[];
  company_cap_used: number;
  gold_source: 'direction_universe_v2';
  gold_region_patterns: string[];
  universe: UniverseMeta;
  review_queue: ReviewRow[];
  review_queue_truncated: { kept: number; dropped: number };
}

interface GoldFile {
  version: number;
  annotation: 'rule-seeded-v2';
  generation_id: string;
  generated_at: string;
  universe_definition: string;
  window_size: number;
  note: string;
  profiles: Record<string, GoldProfile>;
}

type CareerStageValue = 'junior' | 'senior' | 'experienced' | 'returning_intern';

const HARD_SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|director|head|vp|chief|lead)\b|高级|资深|总监|负责人|主管/i;
const ENTRY_SIGNAL = /\b(intern|internship|co-?op|new grad(?:uate)?|graduate|entry[- ]?level|junior|analyst|associate|engineer i|analyst i|trainee)\b|实习|校招|应届|初级|管培/i;
const INTERN_TITLE = /\b(intern|internship|co-?op|summer associate|summer analyst|summer internship|working student|praktikum|werkstudent)\b|实习|暑期/i;
const GRAD_PROGRAM = /\b(new grad|graduate program|campus program)\b|校园招聘|校招/i;

/**
 * Role word families. v2 only looks at `title`: the old implementation fed
 * `direction` into the same haystack, and because every SDE-labelled posting
 * carried `direction=SDE` the engineering regex matched buyers, liaisons and
 * field-service technicians as well.
 */
const GOLD_FAMILIES: Array<[string, RegExp]> = [
  ['product', /\b(product manager|product owner|product analyst|product operations|product lead|apm)\b|产品经理|产品运营|产品分析|产品实习/i],
  ['finance', /\b(finance|financial|investment bank(?:ing)?|investment|banking|banker|\bibd\b|\bm&a\b|private equity|hedge fund|quant|quantitative|risk analyst|risk management|risk framework|risk reporting|risk officer|credit|equity|equities|trading|trader|portfolio|wealth|asset management|capital markets|securities|lending|audit|accounting|treasury|actuarial|underwriting|insurance|fund|reconciliation|sanctions|money laundering|\baml\b|\bkyc\b|compliance|tax|\bvat\b|financial crimes|high net worth|transaction services)\b|金融|投行|量化|风控|审计|会计|财务/i],
  ['data', /\b(data|analytics|data science|business analyst|business intelligence|machine learning|ml engineer|statistician)\b|数据|机器学习|算法/i],
  ['engineering', /\b(software|engineer|engineering|developer|\bsde\b|\bswe\b|backend|back-end|frontend|front-end|full[ -]?stack|devops|platform|infrastructure|site reliability|\bsre\b|architect)\b|软件|开发|工程师|架构|工程/i],
  ['marketing', /\b(marketing|growth|brand|content|social media|\bseo\b|demand generation|communications?)\b|市场|营销|品牌|增长/i],
  ['consulting', /\b(consultant|consulting|strategy)\b|咨询|战略/i],
  ['design', /\b(designer|design|\bux\b|\bui\b|user experience)\b|设计/i],
  ['operations', /\b(operations|supply chain|program manager|project manager)\b|运营|供应链/i],
  ['sales', /\b(sales|business development|account executive|account manager)\b|销售|商务/i],
  ['research', /\b(research scientist|researcher|research engineer|applied scientist)\b|研究/i],
];

/**
 * Software sub-family of the `engineering` family. Only the title is read.
 * `hardware` = engineering, but not the software engineering the P1 profile
 * targets; `support` = support/technician roles that the old `\bsde\b` match
 * used to swallow; `other` = engineering title without a recognisable sub-family.
 */
const SOFTWARE_TITLE = /\b(software|sde|swe|developer|programmer|backend|back-end|frontend|front-end|full[ -]?stack|devops|site reliability|\bsre\b|platform engineer|cloud (?:engineer|architect)|forward[ -]deployed|api engineer|microservices|mobile engineer|ios|android|embedded|firmware|security engineer|security operations|detection and response|qa engineer|sdet|test automation)\b|软件|开发|后端|前端/i;
const HARDWARE_TITLE = /\b(electrical|electronic|\brf\b|radio[ -]?frequency|fpga|asic|silicon|physical design|analog|mixed[- ]signal|power electronics|avionics|\bradar\b|mission systems|mechanical|hardware|thermal|\bpcb\b|circuit|semiconductor|device engineer|process engineer|manufacturing engineer|field engineer|field service|controls? engineer|instrumentation|structural|\bcivil\b|chemical|industrial engineer|mechatronics?|optical|photonic)\b|电气|电子|射频|硬件|机械|结构/i;
const NON_ENGINEERING_TITLE = /\b(support|technician|lift\s*(?:&|and)\s*transport|liaison|purchasing|procurement|buyer|recruiter|administrative|coordinator)\b|支持|技术支持/i;

const FAMILY_BY_PROFILE: Record<string, string> = {
  'p1-us-swe-newgrad': 'engineering',
  'p2-uk-finance-newgrad': 'finance',
  'p3-cn-product-newgrad': 'product',
  'p4-sg-data-1to3y': 'data',
  'p5-us-marketing-1to3y': 'marketing',
};

/** Profile ids whose engineering family additionally requires the software sub-family. */
const SOFTWARE_SUBFAMILY_PROFILES = new Set(['p1-us-swe-newgrad']);

const CATALOG_FIELDS = [
  'id', 'title', 'company', 'region', 'direction', 'audience', 'job_type',
  'employment_category', 'experience_min_years', 'experience_max_years',
  'experience_text', 'created_at',
].join(',');

const HYDRATE_FIELDS = [
  ...CATALOG_FIELDS.split(','),
  'salary_range', 'sponsorship', 'valid_through', 'deadline_source', 'salary_source',
  'location_source', 'is_closed',
].join(',');

const UNIVERSE_TARGET_DEFAULT = 6_000;
const WINDOW_SIZE_DEFAULT = 1_200;
const PAGE_SIZE_DEFAULT = 1_000;
// The universe definition is "the newest 6,000 rows that match direction +
// market". Narrow markets need a deeper direction scan to reach that: P2 (UK
// finance) needs ~40k rows to collect 1.5k in-market rows. The cap keeps a
// single fixture build bounded; `universe.reached_target` records whether the
// 6,000 target was actually reached, so a truncated universe is never silent.
const MAX_SCAN_ROWS_DEFAULT = 40_000;
const REVIEW_REJECT_SAMPLE = 600;
const REVIEW_REGION_SAMPLE = 120;
const REGION_AMBIGUOUS_SAMPLE = 40;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  return null;
}

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Region verdicts (annotation ground truth)
// ---------------------------------------------------------------------------

type Market = string; // 'us' | 'canada' | 'uk' | 'singapore' | 'hong_kong' | 'australia' | 'cn' | 'other:<cc>'

interface RegionClass {
  market: Market | null;
  ambiguous: boolean;
  evidence: string;
}

const US_STATE_CODES_UNAMBIGUOUS = new Set(
  'ak ct dc fl hi ia ks ky me mi mn nc nd nh nj nm nv ny oh ok or ri tx ut vt wa wi wv wy pr gu vi as mp'.split(' '),
);
// Codes that are also ISO-3166-1 alpha-2 country codes (AL, AR, AZ, CA, CO, DE,
// GA, ID, IL, IN, LA, MA, MD, MO, MT, NE, PA, SC, SD, TN, VA). A bare
// `City, CA` is never forced to California — that is exactly the bug that put
// `Markham, CA` (Ontario) and `Montreal, QC, ca` into the US gold set.
const US_STATE_CODES_AMBIGUOUS = new Set(
  'al ar az ca co de ga id il in la ma md mo mt ne pa sc sd tn va'.split(' '),
);

const COUNTRY_CODES: Record<string, Market> = {
  us: 'us', ca: 'canada', gb: 'uk', uk: 'uk', ie: 'other:ie', de: 'other:de',
  fr: 'other:fr', es: 'other:es', it: 'other:it', nl: 'other:nl', be: 'other:be',
  ch: 'other:ch', at: 'other:at', se: 'other:se', no: 'other:no', dk: 'other:dk',
  fi: 'other:fi', pl: 'other:pl', cz: 'other:cz', hu: 'other:hu', ro: 'other:ro',
  gr: 'other:gr', pt: 'other:pt', tr: 'other:tr', ru: 'other:ru', ua: 'other:ua',
  il: 'other:il', in: 'other:in', cn: 'cn', jp: 'other:jp', kr: 'other:kr',
  tw: 'other:tw', hk: 'hong_kong', sg: 'singapore', my: 'other:my', th: 'other:th',
  vn: 'other:vn', id: 'other:id', ph: 'other:ph', au: 'australia', nz: 'other:nz',
  br: 'other:br', mx: 'other:mx', ar: 'other:ar', cl: 'other:cl', co: 'other:co',
  pe: 'other:pe', za: 'other:za', ng: 'other:ng', ke: 'other:ke', pk: 'other:pk',
  bd: 'other:bd', lk: 'other:lk', np: 'other:np', ae: 'other:ae', sa: 'other:sa',
  qa: 'other:qa', eg: 'other:eg',
  // ISO-3166-1 alpha-3, as used by several ATS feeds ("London, ON, CAN").
  usa: 'us', can: 'canada', gbr: 'uk', sgp: 'singapore', hkg: 'hong_kong',
  aus: 'australia', nzl: 'other:nz', deu: 'other:de', fra: 'other:fr',
  nld: 'other:nl', bel: 'other:be', che: 'other:ch', aut: 'other:at',
  swe: 'other:se', dnk: 'other:dk', nor: 'other:no', fin: 'other:fi',
  pol: 'other:pl', cze: 'other:cz', hun: 'other:hu', rou: 'other:ro',
  grc: 'other:gr', prt: 'other:pt', irl: 'other:ie', esp: 'other:es',
  ita: 'other:it', tur: 'other:tr', rus: 'other:ru', ukr: 'other:ua',
  isr: 'other:il', ind: 'other:in', chn: 'cn', jpn: 'other:jp',
  kor: 'other:kr', twn: 'other:tw', mys: 'other:my', tha: 'other:th',
  vnm: 'other:vn', idn: 'other:id', phl: 'other:ph', bra: 'other:br',
  mex: 'other:mx', arg: 'other:ar', chl: 'other:cl', col: 'other:co',
  per: 'other:pe', zaf: 'other:za', nga: 'other:ng', ken: 'other:ke',
  pak: 'other:pk', bgd: 'other:bd', lka: 'other:lk', npl: 'other:np',
  are: 'other:ae', sau: 'other:sa', qat: 'other:qa', egy: 'other:eg',
};

// Canadian provinces / Australian states are not ISO country codes, but they
// read as one next to a city ("London, ON, CAN"). Only used as a trailing code.
const CA_PROVINCE_CODES = new Set('on qc bc ab mb sk ns nb pe nl yt nt nu'.split(' '));

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function namePattern(names: string[]): RegExp {
  const sorted = [...names].sort((left, right) => right.length - left.length);
  return new RegExp(`(^|[^a-z])(${sorted.map(escapeRegex).join('|')})([^a-z]|$)`, 'i');
}

// Multi-word country names. `georgia` is deliberately absent (US state vs
// country); the `GA` state code and the Tbilisi guard below cover both.
const COUNTRY_NAME_PATTERNS: Array<[RegExp, Market]> = [
  [namePattern(['united states of america', 'united states', 'u.s.a', 'usa', 'u.s']), 'us'],
  [namePattern(['united kingdom', 'great britain', 'england', 'scotland', 'wales', 'northern ireland']), 'uk'],
  [namePattern(['canada', 'ontario', 'quebec', 'british columbia', 'alberta', 'manitoba', 'saskatchewan', 'nova scotia']), 'canada'],
  [namePattern(['australia', 'new south wales', 'victoria (au)']), 'australia'],
  [namePattern(['hong kong', 'kowloon']), 'hong_kong'],
  [namePattern(['singapore']), 'singapore'],
  [namePattern(['china', '中国']), 'cn'],
  [namePattern(['india']), 'other:in'],
  [namePattern(['germany', 'deutschland']), 'other:de'],
  [namePattern(['france']), 'other:fr'],
  [namePattern(['netherlands', 'the netherlands']), 'other:nl'],
  [namePattern(['belgium']), 'other:be'],
  [namePattern(['spain']), 'other:es'],
  [namePattern(['italy']), 'other:it'],
  [namePattern(['poland']), 'other:pl'],
  [namePattern(['portugal']), 'other:pt'],
  [namePattern(['ireland']), 'other:ie'],
  [namePattern(['austria']), 'other:at'],
  [namePattern(['switzerland']), 'other:ch'],
  [namePattern(['sweden']), 'other:se'],
  [namePattern(['denmark']), 'other:dk'],
  [namePattern(['norway']), 'other:no'],
  [namePattern(['finland']), 'other:fi'],
  [namePattern(['czech', 'czechia']), 'other:cz'],
  [namePattern(['hungary']), 'other:hu'],
  [namePattern(['romania']), 'other:ro'],
  [namePattern(['greece']), 'other:gr'],
  [namePattern(['israel']), 'other:il'],
  [namePattern(['japan']), 'other:jp'],
  [namePattern(['south korea', 'korea']), 'other:kr'],
  [namePattern(['taiwan']), 'other:tw'],
  [namePattern(['malaysia']), 'other:my'],
  [namePattern(['indonesia']), 'other:id'],
  [namePattern(['philippines']), 'other:ph'],
  [namePattern(['vietnam', 'viet nam']), 'other:vn'],
  [namePattern(['thailand']), 'other:th'],
  [namePattern(['turkey', 'turkiye']), 'other:tr'],
  [namePattern(['united arab emirates', 'uae']), 'other:ae'],
  [namePattern(['saudi arabia']), 'other:sa'],
  [namePattern(['qatar']), 'other:qa'],
  [namePattern(['egypt']), 'other:eg'],
  [namePattern(['nigeria']), 'other:ng'],
  [namePattern(['kenya']), 'other:ke'],
  [namePattern(['pakistan']), 'other:pk'],
  [namePattern(['bangladesh']), 'other:bd'],
  [namePattern(['sri lanka']), 'other:lk'],
  [namePattern(['nepal']), 'other:np'],
  [namePattern(['new zealand']), 'other:nz'],
  [namePattern(['south africa']), 'other:za'],
  [namePattern(['russia']), 'other:ru'],
  [namePattern(['ukraine']), 'other:ua'],
  [namePattern(['mexico']), 'other:mx'],
  [namePattern(['brazil', 'brasil']), 'other:br'],
  [namePattern(['argentina']), 'other:ar'],
  [namePattern(['chile']), 'other:cl'],
  [namePattern(['colombia']), 'other:co'],
  [namePattern(['peru']), 'other:pe'],
];

const US_STATE_NAMES = namePattern([
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado',
  'connecticut', 'delaware', 'florida', 'hawaii', 'idaho', 'illinois',
  'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland',
  'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri',
  'montana', 'nebraska', 'nevada', 'new hampshire', 'new jersey',
  'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio',
  'oklahoma', 'oregon', 'pennsylvania', 'rhode island', 'south carolina',
  'south dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia',
  'washington', 'west virginia', 'wisconsin', 'wyoming',
  'district of columbia', 'puerto rico',
]);

const US_MARKER = /(united states|united states of america|(^|[^a-z])(usa|u\.?s\.?)([^a-z]|$)|(^|[^a-z])us([^a-z]|$)|(^|[^a-z])remote[ -]?(?:us|usa)([^a-z]|$))/i;

// "York, SC 29745" / "Bastrop, TX 78602": an uppercase, unambiguous state code
// followed by a ZIP or any non-letter is a US address even when the city name
// also exists abroad. Only uppercase counts, so prose like "..., or" is ignored.
const US_STATE_CODE_ANYWHERE = new RegExp(
  `,\\s*(${[...US_STATE_CODES_UNAMBIGUOUS].map((code) => code.toUpperCase()).join('|')})(?![A-Za-z])`,
);

const US_CITIES = [
  'new york', 'new york city', 'brooklyn', 'manhattan', 'queens', 'bronx',
  'san francisco', 'los angeles', 'seattle', 'chicago', 'boston', 'austin',
  'dallas', 'houston', 'atlanta', 'denver', 'miami', 'philadelphia',
  'washington', 'jersey city', 'newark', 'palo alto', 'mountain view',
  'arlington', 'raleigh', 'charlotte', 'tampa', 'orlando', 'columbus',
  'wilmington', 'fort lauderdale', 'milwaukee', 'colorado springs',
  'baton rouge', 'fresno', 'san antonio', 'jacksonville', 'san diego',
  'cambridge', 'cupertino', 'sunnyvale', 'santa clara', 'san jose',
  'menlo park', 'redmond', 'bellevue', 'kirkland', 'starbase', 'hawthorne',
  'el segundo', 'costa mesa', 'irvine', 'pleasanton', 'boulder', 'portland',
  'sacramento', 'phoenix', 'boise', 'salt lake city', 'nashville', 'memphis',
  'louisville', 'cincinnati', 'cleveland', 'pittsburgh', 'detroit',
  'minneapolis', 'st. louis', 'saint louis', 'kansas city', 'omaha',
  'indianapolis', 'richmond', 'norfolk', 'baltimore', 'bethesda', 'rockville',
  'reston', 'mclean', 'gaithersburg', 'ann arbor', 'madison', 'grand rapids',
  'buffalo', 'rochester', 'hartford', 'providence', 'new haven', 'stamford',
  'princeton', 'hoboken', 'brookhaven', 'parsimus', 'parmus', 'parsippany',
  'tempe', 'scottsdale', 'chandler', 'plano', 'richardson', 'irving',
  'frisco', 'allen', 'mckinney', 'bastrop', 'herndon', 'chantilly',
  'leesburg', 'ashburn', 'durham', 'cary', 'chapel hill', 'greensboro',
  'winston-salem', 'charleston', 'columbia', 'greenville', 'savannah',
  'birmingham', 'huntsville', 'montgomery', 'mobile', 'new orleans',
  'little rock', 'oklahoma city', 'tulsa', 'des moines', 'cedar rapids',
  'davenport', 'lincoln', 'wichita', 'dayton', 'toledo', 'akron',
  'allentown', 'harrisburg', 'erie', 'scranton', 'albany', 'syracuse',
  'yonkers', 'white plains', 'tarrytown', 'princeton junction', 'edison',
  'trenton', 'cranbury', 'bridgewater', 'basking ridge', 'berkeley heights',
  'florham park', 'mettawa', 'north chicago', 'deerfield', 'round lake',
  'waukee', 'madison heights', 'novi', 'dearborn', 'warren', 'troy',
  'east hartford', 'windsor', 'westford', 'chippewa falls', 'wilton',
  'boise city', 'beaverton', 'hillsboro', 'eugene', 'spokane', 'tacoma',
  'oak ridge', 'andrews', 'charlotte', 'glendale', 'pasadena', 'oakland',
  'berkeley', 'san mateo', 'foster city', 'san bruno', 'milpitas',
  'campbell', 'los gatos', 'walnut creek', 'el dorado hills', 'folsom',
  'roseville', 'rancho cordova', 'stockton', 'bakersfield', 'long beach',
  'anaheim', 'santa ana', 'huntington beach', 'thousand oaks', 'ventura',
  'goleta', 'santa barbara', 'sunnyvale', 'carlsbad', 'poway', 'escondido',
  'austin', 'round rock', 'georgetown', 'san marcos', 'college station',
  'corpus christi', 'el paso', 'lubbock', 'amarillo', 'mcallen',
  'brian', 'cambridge', 'quincy', 'sylmar', 'iowa city', 'mount pleasant',
  'chicago', 'northbrook', 'lincolnshire', 'schaumburg', 'naperville',
  'lombard', 'oak brook', 'downers grove', 'bolingbrook', 'joliet',
  'new york mills', 'minneapolis', 'saint paul', 'eden prairie',
  'brooklyn park', 'bloomington', 'chaska', 'shoreview', 'woodbury',
  // Added in R-1a to keep `City, <ambiguous code>` rows (AZ/CO/GA/IL/IN/…
  // whose 2-letter code is also an ISO country code) out of the human queue
  // when the city is unambiguously American.
  'tucson', 'mesa', 'gilbert', 'las vegas', 'reno', 'henderson',
  'albuquerque', 'knoxville', 'chattanooga', 'jackson', 'shreveport',
  'fort worth', 'lubbock', 'amarillo', 'fort collins', 'provo', 'ogden',
  'spokane', 'tacoma', 'eugene', 'bakersfield', 'riverside',
  'san bernardino', 'santa ana', 'anaheim', 'modesto', 'fremont',
  'redwood city', 'san ramon', 'livermore', 'elk grove', 'rocklin',
  'redding', 'chico', 'santa maria', 'san luis obispo', 'oxnard',
  'simi valley', 'lancaster', 'palmdale', 'pomona', 'torrance',
  'fullerton', 'orange', 'garden grove', 'newport beach', 'oceanside',
  'temecula', 'corona', 'chino', 'chula vista', 'el cajon', 'tysons',
  'tysons corner', 'mclean', 'ashburn', 'chantilly', 'hershey',
  'harrisburg', 'allentown', 'reading', 'lancaster', 'york',
];

const NON_US_CITIES: Record<string, Market> = {
  // Canada
  toronto: 'canada', vancouver: 'canada', ottawa: 'canada', montreal: 'canada',
  'montreal-est': 'canada', mississauga: 'canada', 'quebec city': 'canada',
  'quebec': 'canada', calgary: 'canada', edmonton: 'canada', winnipeg: 'canada',
  halifax: 'canada', waterloo: 'canada', kitchener: 'canada', oakville: 'canada',
  burnaby: 'canada', gatineau: 'canada', sherbrooke: 'canada', saskatoon: 'canada',
  regina: 'canada', kelowna: 'canada', laval: 'canada', vaughan: 'canada',
  brampton: 'canada', 'richmond hill': 'canada', 'north york': 'canada',
  // United Kingdom
  london: 'uk', manchester: 'uk', birmingham_uk: 'uk', leeds: 'uk', bristol: 'uk',
  edinburgh: 'uk', glasgow: 'uk', oxford: 'uk', southampton: 'uk', guildford: 'uk',
  crawley: 'uk', aberdeen: 'uk', sheffield: 'uk', liverpool: 'uk', belfast: 'uk',
  cardiff: 'uk', bournemouth: 'uk', slough: 'uk', maidenhead: 'uk',
  basingstoke: 'uk', warrington: 'uk', nottingham: 'uk', leicester: 'uk',
  coventry: 'uk', swansea: 'uk', 'milton keynes': 'uk', 'st albans': 'uk',
  // NOTE: UK city names that are also common US place names (York, Bath,
  // Gloucester, Cardiff, Reading, Warrington, Nottingham, Leicester, Coventry,
  // Swansea) are deliberately NOT listed: "York, SC 29745" must not become UK.
  watford: 'uk', cheltenham: 'uk',
  // India
  bangalore: 'other:in', bengaluru: 'other:in', hyderabad: 'other:in',
  pune: 'other:in', mumbai: 'other:in', chennai: 'other:in', delhi: 'other:in',
  'new delhi': 'other:in', noida: 'other:in', gurgaon: 'other:in',
  gurugram: 'other:in', kolkata: 'other:in', ahmedabad: 'other:in',
  kochi: 'other:in', coimbatore: 'other:in', jaipur: 'other:in',
  indore: 'other:in', chandigarh: 'other:in', lucknow: 'other:in',
  surat: 'other:in', vadodara: 'other:in', nagpur: 'other:in',
  bhopal: 'other:in', mysore: 'other:in', mysuru: 'other:in',
  trivandrum: 'other:in', visakhapatnam: 'other:in',
  // Germany
  berlin: 'other:de', munich: 'other:de', munchen: 'other:de',
  hamburg: 'other:de', frankfurt: 'other:de', stuttgart: 'other:de',
  dusseldorf: 'other:de', cologne: 'other:de', koln: 'other:de', ulm: 'other:de',
  nuremberg: 'other:de', karlsruhe: 'other:de', darmstadt: 'other:de',
  'lohr am main': 'other:de', wiesbaden: 'other:de', leinfelden: 'other:de',
  essen: 'other:de', dortmund: 'other:de', hannover: 'other:de',
  leipzig: 'other:de', dresden: 'other:de', bonn: 'other:de',
  bielefeld: 'other:de', 'eschborn': 'other:de', ingolstadt: 'other:de',
  // France
  paris: 'other:fr', lyon: 'other:fr', toulouse: 'other:fr', nantes: 'other:fr',
  nice: 'other:fr', rungis: 'other:fr', marseille: 'other:fr', lille: 'other:fr',
  bordeaux: 'other:fr', grenoble: 'other:fr',
  // Netherlands / Belgium / Switzerland / Austria
  amsterdam: 'other:nl', rotterdam: 'other:nl', utrecht: 'other:nl',
  eindhoven: 'other:nl', nieuwegein: 'other:nl', 'the hague': 'other:nl',
  brussels: 'other:be', antwerp: 'other:be', zurich: 'other:ch',
  geneva: 'other:ch', basel: 'other:ch', vienna: 'other:at',
  // Spain / Italy / Portugal
  madrid: 'other:es', barcelona: 'other:es', valencia: 'other:es',
  sevilla: 'other:es', bilbao: 'other:es', milan: 'other:it',
  milano: 'other:it', rome: 'other:it', roma: 'other:it', turin: 'other:it',
  torino: 'other:it', bologna: 'other:it', lisbon: 'other:pt', porto: 'other:pt',
  // Nordics / Poland / CEE
  stockholm: 'other:se', gothenburg: 'other:se', copenhagen: 'other:dk',
  oslo: 'other:no', helsinki: 'other:fi', warsaw: 'other:pl',
  krakow: 'other:pl', wroclaw: 'other:pl', poznan: 'other:pl',
  prague: 'other:cz', budapest: 'other:hu', bucharest: 'other:ro',
  athens: 'other:gr', dublin: 'other:ie', cork: 'other:ie',
  // Middle East / Africa
  'tel aviv': 'other:il', haifa: 'other:il', jerusalem: 'other:il',
  herzliya: 'other:il', dubai: 'other:ae', 'abu dhabi': 'other:ae',
  riyadh: 'other:sa', jeddah: 'other:sa', doha: 'other:qa', cairo: 'other:eg',
  lagos: 'other:ng', nairobi: 'other:ke', johannesburg: 'other:za',
  'cape town': 'other:za', istanbul: 'other:tr', ankara: 'other:tr',
  // Asia
  shanghai: 'cn', beijing: 'cn', shenzhen: 'cn', guangzhou: 'cn',
  hangzhou: 'cn', chengdu: 'cn', nanjing: 'cn', wuhan: 'cn', xian: 'cn',
  suzhou: 'cn', tianjin: 'cn', tokyo: 'other:jp', osaka: 'other:jp',
  kyoto: 'other:jp', nagoya: 'other:jp', yokohama: 'other:jp',
  seoul: 'other:kr', busan: 'other:kr', incheon: 'other:kr',
  taipei: 'other:tw', hsinchu: 'other:tw', kaohsiung: 'other:tw',
  'hong kong': 'hong_kong', kowloon: 'hong_kong', singapore: 'singapore',
  'kuala lumpur': 'other:my', jakarta: 'other:id', manila: 'other:ph',
  hanoi: 'other:vn', 'ho chi minh city': 'other:vn', bangkok: 'other:th',
  // Oceania / Americas
  sydney: 'australia', melbourne: 'australia', brisbane: 'australia',
  perth: 'australia', adelaide: 'australia', canberra: 'australia',
  auckland: 'other:nz', wellington: 'other:nz', 'mexico city': 'other:mx',
  guadalajara: 'other:mx', monterrey: 'other:mx', 'sao paulo': 'other:br',
  'rio de janeiro': 'other:br', curitiba: 'other:br', 'porto alegre': 'other:br',
  lahore: 'other:pk', karachi: 'other:pk', islamabad: 'other:pk',
  dhaka: 'other:bd', colombo: 'other:lk', kathmandu: 'other:np',
  moscow: 'other:ru', kyiv: 'other:ua', kiev: 'other:ua',
};

const NON_US_CITY_PATTERNS: Array<[RegExp, Market]> = Object.entries(NON_US_CITIES)
  .filter(([city]) => !city.includes('_'))
  .sort((left, right) => right[0].length - left[0].length)
  .map(([city, market]) => [new RegExp(`(^|[^a-z])${escapeRegex(city)}([^a-z]|$)`, 'i'), market]);

// Cities that are genuinely undecidable under a `City, XX` format. Markham is
// in Ontario, but `CA` is both the California state code and the ISO country
// code for Canada, so it goes to the human queue instead of being forced.
const AMBIGUOUS_TRAILING_CITIES: Record<string, string> = {
  markham: 'markham 位于安大略（加拿大），但 CA 既是加州州码又是加拿大国家码',
};

function findUsCity(value: string): string | null {
  const padded = ` ${value} `;
  for (const city of US_CITIES) {
    if (padded.includes(` ${city} `)) return city;
  }
  return null;
}

function findNonUsCity(value: string): { market: Market; city: string } | null {
  for (const [pattern, market] of NON_US_CITY_PATTERNS) {
    const match = pattern.exec(value);
    if (match) {
      const city = match[2].toLowerCase();
      return { market, city };
    }
  }
  return null;
}

function classifyMarket(rawRegion: string | null): RegionClass {
  const raw = (rawRegion || '').trim();
  if (!raw) return { market: null, ambiguous: true, evidence: 'region:null' };
  const value = fold(raw);
  const segments = value.split(/[,;|>]|\s+-\s+|\//).map((part) => part.trim()).filter(Boolean);
  const last = segments[segments.length - 1] || '';
  const prev = segments[segments.length - 2] || '';
  const trailingCode = /^[a-z]{2,3}$/.test(last) ? last : null;

  // 0) Explicit country names win over everything else. Two different
  //    countries in one posting ("Remote, Canada; Remote, United States") are a
  //    multi-market posting: no single target market is provable.
  const named = new Set<Market>();
  for (const [pattern, market] of COUNTRY_NAME_PATTERNS) {
    if (pattern.test(value)) named.add(market);
  }
  if (named.size > 1) {
    return { market: null, ambiguous: true, evidence: `country:multi(${[...named].join(' / ')})` };
  }
  if (named.size === 1) {
    const market = [...named][0];
    return { market, ambiguous: false, evidence: `country:${market}` };
  }

  if (trailingCode) {
    // 1) Trailing US country code / unambiguous state code.
    if (trailingCode === 'us' || trailingCode === 'usa') {
      return { market: 'us', ambiguous: false, evidence: 'code:us' };
    }
    if (US_STATE_CODES_UNAMBIGUOUS.has(trailingCode)) {
      return { market: 'us', ambiguous: false, evidence: `state:${trailingCode.toUpperCase()}` };
    }
    // 2) Ambiguous code: `City, CA` may be California or Canada; `City, QC, ca`
    //    is Canada because QC is not a US state code.
    if (US_STATE_CODES_AMBIGUOUS.has(trailingCode)) {
      const countryFromCode = COUNTRY_CODES[trailingCode];
      const prevIsForeignRegionCode = /^[a-z]{2}$/.test(prev)
        && !US_STATE_CODES_UNAMBIGUOUS.has(prev)
        && !US_STATE_CODES_AMBIGUOUS.has(prev);
      if (prevIsForeignRegionCode && countryFromCode && countryFromCode !== 'us') {
        return {
          market: countryFromCode,
          ambiguous: false,
          evidence: `country-code:${trailingCode}(${prev.toUpperCase()})`,
        };
      }
      const head = segments.slice(0, -1).join(' ');
      const usCity = findUsCity(head);
      if (usCity) return { market: 'us', ambiguous: false, evidence: `city:${usCity}+state:${trailingCode.toUpperCase()}` };
      const foreign = findNonUsCity(head);
      if (foreign) return { market: foreign.market, ambiguous: false, evidence: `city:${foreign.city}` };
      for (const [city, why] of Object.entries(AMBIGUOUS_TRAILING_CITIES)) {
        if (head.includes(city)) return { market: null, ambiguous: true, evidence: `ambiguous:${why}` };
      }
      return {
        market: null,
        ambiguous: true,
        evidence: `ambiguous:${trailingCode.toUpperCase()} 既可能是美国州码也可能是国家码（${segments.slice(0, -1).join(', ') || '无城市'}）`,
      };
    }
    // Canadian province code ("London, ON").
    if (CA_PROVINCE_CODES.has(trailingCode)) {
      return { market: 'canada', ambiguous: false, evidence: `province-code:${trailingCode.toUpperCase()}` };
    }
    // 3) Trailing non-US country code (`Bangalore, IN`).
    if (COUNTRY_CODES[trailingCode]) {
      return { market: COUNTRY_CODES[trailingCode], ambiguous: false, evidence: `country-code:${trailingCode}` };
    }
  }

  // 4) Whole-string fallbacks.
  if (US_MARKER.test(value)) return { market: 'us', ambiguous: false, evidence: 'marker:us' };
  if (US_STATE_NAMES.test(value)) return { market: 'us', ambiguous: false, evidence: 'state-name:us' };
  if (US_STATE_CODE_ANYWHERE.test(raw)) return { market: 'us', ambiguous: false, evidence: 'state-code:us' };
  const foreign = findNonUsCity(value);
  if (foreign) return { market: foreign.market, ambiguous: false, evidence: `city:${foreign.city}` };
  const usCity = findUsCity(value);
  if (usCity) return { market: 'us', ambiguous: false, evidence: `city:${usCity}` };
  for (const segment of segments) {
    if (/^[a-z]{2}$/.test(segment) && COUNTRY_CODES[segment] && COUNTRY_CODES[segment] !== 'us') {
      return { market: COUNTRY_CODES[segment], ambiguous: false, evidence: `segment:${segment}` };
    }
  }
  return { market: null, ambiguous: true, evidence: `unknown:${raw.slice(0, 60)}` };
}

function sqlTextArray(values: string[]): string {
  return `array[${values.map((value) => `'${value.replace(/'/g, "''")}'`).join(',')}]::text[]`;
}

/**
 * R-1c-window: read-only SQL for the 6000-tier eval pool export that does NOT
 * call `search_ai_match_candidates_v8_light` on the database it runs against.
 *
 * Why: 0194 (the light function + 6000 cap) has to be validated locally and
 * approved by the main session before any production DDL. The eval export must
 * still be a read-only SELECT, so this emits the light function's four branches
 * with literal arguments and the SAME quota arithmetic (0192/0194):
 *   result_limit = clamp(p_limit, 1, 6000)
 *   per_scope_quota = max(1, result_limit / scope_count)
 *   per_branch_quota = max(1, per_scope_quota / direction_count)
 *   scan_cap = max(2400, result_limit * 2)
 *   scope_scan = scope_count==1 ? per_scope_quota : min(per_scope_quota*2, scan_cap)
 *   branch_scan = scope_count*direction_count==1 ? per_branch_quota
 *                : min(per_branch_quota*2, scan_cap)
 *
 * Phase 1 (pool/rank/quota) and phase 2 (bodies) are in one statement per
 * profile, but the bodies are only read for the rows the pool actually chose
 * (<= result_limit) and are truncated server-side to `bodyLimit` chars — the
 * eval's keyword scoring needs description + requirements for every pool row,
 * while the full JD would dominate the slow transfer.
 *
 * Equivalence with the function is asserted on local liorvix-dev by
 * scripts/verify-ai-match-light-export-sql.mjs (id, lexical_score, created_at,
 * row count and order, at 1200 and 6000).
 */
function lightPoolStatement(
  profileId: string,
  terms: string[],
  directions: string[],
  scopes: string[],
  limit: number,
  bodyLimit: number,
  scopeV2: boolean,
): string {
  const scopeList = scopes.filter((scope) => typeof scope === 'string' && scope.length > 0);
  const directionList = directions.filter((dir) => typeof dir === 'string' && dir.length > 0);
  const resultLimit = Math.max(1, Math.min(Math.trunc(limit), 6000));
  const scopeCount = Math.max(scopeList.length, 1);
  const directionCount = Math.max(directionList.length, 1);
  const perScopeQuota = Math.max(1, Math.floor(resultLimit / scopeCount));
  const perBranchQuota = Math.max(1, Math.floor(perScopeQuota / directionCount));
  const scanCap = Math.max(2400, resultLimit * 2);
  const scopeScan = scopeCount === 1
    ? perScopeQuota
    : Math.min(perScopeQuota * 2, scanCap);
  const branchScan = scopeCount * directionCount === 1
    ? perBranchQuota
    : Math.min(perBranchQuota * 2, scanCap);
  const queryExpr = `websearch_to_tsquery('simple', array_to_string(${sqlTextArray(terms)}, ' OR '))`;
  const scopeArray = scopeList.length > 0 ? sqlTextArray(scopeList) : 'array[]::text[]';
  const directionArray = directionList.length > 0 ? sqlTextArray(directionList) : 'array[]::text[]';
  const body = Math.max(0, Math.trunc(bodyLimit));
  // 0195 adds ai_match_region_scope_v2(region, country_code) so CN rows map to
  // `china`. Default stays on the old 1-arg function because the production
  // export has to run before 0195 is deployed there; dev builds opt in.
  const scopeExpr = (alias: string): string => (scopeV2
    ? `public.ai_match_region_scope_v2(${alias}.region::text, ${alias}.country_code::text)`
    : `public.ai_match_region_scope(${alias}.region::text)`);
  const projection = (alias: string) => [
    `${alias}.id`,
    `${alias}.title::text as title`,
    `${alias}.company::text as company`,
    `${alias}.region::text as region`,
    `${alias}.direction::text as direction`,
    `${alias}.job_type::text as job_type`,
    `${alias}.experience_min_years as experience_min_years`,
    `${alias}.created_at as created_at`,
    `case when numnode(${queryExpr}) = 0 then 0::real else ts_rank_cd(${alias}.ai_match_search, ${queryExpr})::real end as lexical_score`,
    `case when ${alias}.description is null then 0 when pg_column_size(${alias}.description) <= 2048 then length(${alias}.description) else pg_column_size(${alias}.description) end as description_length`,
    `case when ${alias}.description is null then null else left(${alias}.description, ${body}) end as description`,
    `case when ${alias}.requirements is null then null else left(${alias}.requirements, ${body}) end as requirements`,
  ].join(',\n           ');
  const prefix = `select '${profileId.replace(/'/g, "''")}' || E'\\t' || row_to_json(t)::text\nfrom (\n`;
  const suffix = `\n) t;`;

  if (directionList.length === 0 && scopeList.length > 0) {
    return `${prefix}  with scope_source as (
    select distinct s.scope as scope from unnest(${scopeArray}) as s(scope)
  ),
  pool as materialized (
    select j.id, ss.scope, j.created_at
    from scope_source ss
    cross join lateral (
      select v.id, v.created_at from public.jobs_v3 v
      where v.is_active = true and v.is_closed is not true
        and v.display_status in ('listed', 'enriched')
        and ${scopeExpr('v')} = ss.scope
      order by v.created_at desc, v.id desc
      limit ${scopeScan}
    ) as j
  ),
  ranked as (
    select p.id, p.created_at,
           row_number() over (partition by p.scope order by p.created_at desc, p.id desc) as recency_rank
    from pool p
  ),
  windowed as (
    select r.id, r.created_at,
           case when r.recency_rank <= ${perScopeQuota} then 0 else 1 end as fill_rank
    from ranked r
  ),
  chosen as (
    select w.id, w.created_at from windowed w
    order by w.fill_rank, w.created_at desc, w.id desc
    limit ${resultLimit}
  )
  select ${projection('v')}
  from chosen c join public.jobs_v3 v on v.id = c.id
  order by lexical_score desc, v.created_at desc, v.id desc${suffix}`;
  }
  if (directionList.length === 0) {
    return `${prefix}  with pool as materialized (
    select v.id, v.created_at from public.jobs_v3 v
    where v.is_active = true and v.is_closed is not true
      and v.display_status in ('listed', 'enriched')
    order by v.created_at desc, v.id desc
    limit ${scopeScan}
  )
  select ${projection('v')}
  from pool c join public.jobs_v3 v on v.id = c.id
  order by lexical_score desc, v.created_at desc, v.id desc${suffix}`;
  }
  if (scopeList.length > 0) {
    return `${prefix}  with scope_source as (
    select distinct s.scope as scope from unnest(${scopeArray}) as s(scope)
  ),
  direction_source as (
    select distinct d.dir as dir from unnest(${directionArray}) as d(dir)
  ),
  pool as materialized (
    select j.id, ss.scope, ds.dir as direction, j.created_at
    from scope_source ss
    cross join direction_source ds
    cross join lateral (
      select v.id, v.created_at from public.jobs_v3 v
      where v.is_active = true and v.is_closed is not true
        and v.display_status in ('listed', 'enriched')
        and v.direction = ds.dir
        and ${scopeExpr('v')} = ss.scope
      order by v.created_at desc, v.id desc
      limit ${branchScan}
    ) as j
  ),
  ranked as (
    select p.id, p.created_at,
           row_number() over (partition by p.scope, p.direction order by p.created_at desc, p.id desc) as recency_rank
    from pool p
  ),
  windowed as (
    select r.id, r.created_at,
           case when r.recency_rank <= ${perBranchQuota} then 0 else 1 end as fill_rank
    from ranked r
  ),
  chosen as (
    select w.id, w.created_at from windowed w
    order by w.fill_rank, w.created_at desc, w.id desc
    limit ${resultLimit}
  )
  select ${projection('v')}
  from chosen c join public.jobs_v3 v on v.id = c.id
  order by lexical_score desc, v.created_at desc, v.id desc${suffix}`;
  }
  return `${prefix}  with direction_source as (
    select distinct d.dir as dir from unnest(${directionArray}) as d(dir)
  ),
  pool as materialized (
    select j.id, ds.dir as direction, j.created_at
    from direction_source ds
    cross join lateral (
      select v.id, v.created_at from public.jobs_v3 v
      where v.is_active = true and v.is_closed is not true
        and v.display_status in ('listed', 'enriched')
        and v.direction = ds.dir
      order by v.created_at desc, v.id desc
      limit ${branchScan}
    ) as j
  ),
  ranked as (
    select p.id, p.created_at,
           row_number() over (partition by p.direction order by p.created_at desc, p.id desc) as recency_rank
    from pool p
  ),
  windowed as (
    select r.id, r.created_at,
           case when r.recency_rank <= ${perBranchQuota} then 0 else 1 end as fill_rank
    from ranked r
  ),
  chosen as (
    select w.id, w.created_at from windowed w
    order by w.fill_rank, w.created_at desc, w.id desc
    limit ${resultLimit}
  )
  select ${projection('v')}
  from chosen c join public.jobs_v3 v on v.id = c.id
  order by lexical_score desc, v.created_at desc, v.id desc${suffix}`;
}

/**
 * Parser for the TSV printed by `--emit-pool-sql` (one `profileId \t row_json`
 * line per RPC row). The pool has to be exported through psql because
 * `search_ai_match_candidates_v7` is SECURITY DEFINER and not granted to the
 * PostgREST roles — the REST call returns 42501 permission denied.
 */
function parsePoolExport(content: string): Map<string, JsonRecord[]> {
  const result = new Map<string, JsonRecord[]>();
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const profileId = line.slice(0, tab).trim();
    const json = line.slice(tab + 1).trim();
    if (!json.startsWith('{') || !json.endsWith('}')) continue;
    try {
      const row = JSON.parse(json) as JsonRecord;
      const list = result.get(profileId) || [];
      list.push(row);
      result.set(profileId, list);
    } catch {
      // A truncated/garbled line must not discard the rest of the export.
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Stage / role rules
// ---------------------------------------------------------------------------

/**
 * Role family from the title only, decided by the *earliest* keyword match.
 * "Full Stack Engineer, Product Risk & Compliance" is engineering because
 * `full stack` starts at 0 while `compliance` starts later; "Portfolio Banker
 * Associate — Asset-Based Lending" is finance for the same reason. Ties keep
 * the frozen family order, so behaviour only changes where a title genuinely
 * names two families.
 */
function goldRoleFamily(job: { title?: unknown }): string {
  const title = text(job.title);
  let bestFamily = 'other';
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const [family, pattern] of GOLD_FAMILIES) {
    const match = pattern.exec(title);
    if (!match || typeof match.index !== 'number') continue;
    if (match.index < bestIndex) {
      bestIndex = match.index;
      bestFamily = family;
    }
  }
  return bestFamily;
}

function engineeringSubfamily(title: string): 'software' | 'hardware' | 'support' | 'other' {
  if (HARDWARE_TITLE.test(title)) return 'hardware';
  if (NON_ENGINEERING_TITLE.test(title)) return 'support';
  if (SOFTWARE_TITLE.test(title)) return 'software';
  return 'other';
}

function stageTrack(job: {
  title?: unknown;
  job_type?: unknown;
  employment_category?: unknown;
  audience?: unknown;
  description?: unknown;
  requirements?: unknown;
  experience_min_years?: unknown;
  experience_max_years?: unknown;
  experience_text?: unknown;
}): string {
  return classifyJobTrack({
    title: text(job.title),
    job_type: nullableText(job.job_type),
    employment_category: nullableText(job.employment_category),
    audience: nullableText(job.audience),
    description: nullableText(job.description),
    requirements: nullableText(job.requirements),
    experience_min_years: numberOrNull(job.experience_min_years),
    experience_max_years: numberOrNull(job.experience_max_years),
    experience_text: nullableText(job.experience_text),
  });
}

function minimumYears(job: { experience_min_years?: unknown; experience_text?: unknown }): number | null {
  const explicit = numberOrNull(job.experience_min_years);
  if (explicit !== null) return explicit;
  const match = text(job.experience_text).match(/(\d+(?:\.\d+)?)\s*(?:\+)?\s*(?:years?|yrs?|年)/i);
  return match ? Number(match[1]) : null;
}

function stageMatches(
  job: Parameters<typeof stageTrack>[0],
  careerStage: CareerStageValue,
): boolean {
  const title = text(job.title);
  const track = stageTrack(job);
  const min = minimumYears(job);
  // v2: an internship / summer associate never matches a new-grad (or a 1-3y)
  // profile, regardless of the track column. 226016 was the v1 counter-example:
  // `2027 Applied Research Associate - Summer Associate` (job_type=实习).
  if (track === 'internship') return false;
  if (INTERN_TITLE.test(title)) return false;
  if (careerStage === 'senior') {
    if (HARD_SENIOR_TITLE.test(title)) return false;
    if (track === 'experienced') return false;
    const entry = ENTRY_SIGNAL.test(`${title} ${text(job.job_type)} ${text(job.audience)}`);
    return entry || (min !== null && min <= 1) || text(job.job_type) === '校招';
  }
  if (HARD_SENIOR_TITLE.test(title)) return false;
  if (GRAD_PROGRAM.test(title)) return false;
  if (min === null) return !/\bmanager\b|经理/i.test(title);
  return min >= 0.5 && min <= 3;
}

/**
 * The `experience_min_years` column is unreliable: the three Visa rows
 * (229738 / 220472 / 220511) say 2 while the JD body says "5 or more years".
 * Any candidate gold row whose JD states a higher hard minimum than the
 * profile's ceiling is moved to `uncertain` instead of being decided here.
 */
const JD_MIN_YEARS_PATTERNS: RegExp[] = [
  /(\d+(?:\.\d+)?)\s*\+\s*(?:years?|yrs?)/i,
  /(\d+(?:\.\d+)?)\s*(?:or more|or greater|or above)\s*(?:years?|yrs?)/i,
  /at least\s+(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i,
  /minimum\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i,
];

function jdMinimumYears(description: string | null): number | null {
  if (!description) return null;
  let maximum: number | null = null;
  for (const pattern of JD_MIN_YEARS_PATTERNS) {
    const global = new RegExp(pattern.source, 'gi');
    let match = global.exec(description);
    while (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && (maximum === null || value > maximum)) maximum = value;
      match = global.exec(description);
    }
  }
  return maximum;
}

function experienceCeiling(careerStage: CareerStageValue): number {
  return careerStage === 'senior' ? 1 : 3;
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const [key, raw] = arg.slice(2).split('=');
    args[key] = raw === undefined ? true : raw;
  }
  return args;
}

function normalizeJob(row: JsonRecord, descriptionLength?: number): CandidateJob {
  const description = nullableText(row.description);
  const requirements = nullableText(row.requirements);
  return {
    id: Number(row.id),
    title: text(row.title),
    company: nullableText(row.company),
    region: nullableText(row.region),
    direction: nullableText(row.direction),
    audience: nullableText(row.audience),
    job_type: nullableText(row.job_type),
    employment_category: nullableText(row.employment_category),
    salary_range: nullableText(row.salary_range),
    sponsorship: row.sponsorship === 'yes' || row.sponsorship === 'no' || row.sponsorship === 'unknown'
      ? row.sponsorship
      : null,
    valid_through: nullableText(row.valid_through),
    deadline_source: nullableText(row.deadline_source),
    salary_source: nullableText(row.salary_source),
    location_source: nullableText(row.location_source),
    experience_min_years: numberOrNull(row.experience_min_years),
    experience_max_years: numberOrNull(row.experience_max_years),
    experience_text: nullableText(row.experience_text),
    description: description ? description.slice(0, 2500) : null,
    requirements: requirements ? requirements.slice(0, 1200) : null,
    created_at: isoOrNull(row.created_at),
    is_closed: row.is_closed === true ? true : row.is_closed === false ? false : null,
    description_length: descriptionLength ?? (Number(row.description_length ?? description?.length ?? 0) || 0),
    lexical_score: null,
  };
}

function toGoldJob(
  row: JsonRecord,
  family: string,
  subfamily: string,
  reasons: string[],
  rank: number,
  windowSize: number,
): GoldJob {
  const region = nullableText(row.region);
  return {
    id: Number(row.id),
    title: text(row.title),
    company: nullableText(row.company),
    region,
    direction: nullableText(row.direction),
    job_type: nullableText(row.job_type),
    experience_min_years: numberOrNull(row.experience_min_years),
    created_at: isoOrNull(row.created_at),
    role_family: family,
    role_subfamily: subfamily,
    reasons,
    sparse: (Number(row.description_length ?? 0) || 0) < 500,
    description_length: Number(row.description_length ?? 0) || 0,
    recency_rank: rank,
    in_universe_window: rank <= windowSize,
    // Filled in after judging, from the deployed region function's output
    // (`jobs_listing_v3.region_market`), so `--offline` can score scope_recall.
    deployed_scope: null,
    scope_correct: null,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const envFile = typeof args['env-file'] === 'string' ? args['env-file'] : '.env.local';
  const write = args.write === true;
  const merge = args.merge === true;
  const retrievalLimit = Number(args['retrieval-limit'] || 240);
  const universeTarget = Number(args['universe-size'] || UNIVERSE_TARGET_DEFAULT);
  const windowSize = Number(args['window-size'] || WINDOW_SIZE_DEFAULT);
  const pageSize = Number(args['page-size'] || PAGE_SIZE_DEFAULT);
  const maxScanRows = Number(args['max-scan-rows'] || MAX_SCAN_ROWS_DEFAULT);
  const debugSamples = Number(args['debug-samples'] || 0);
  const onlyProfile = typeof args.profile === 'string' ? args.profile : null;
  const poolExportPath = typeof args['pool-export'] === 'string' ? args['pool-export'] : null;
  const emitPoolSqlPath = typeof args['emit-pool-sql'] === 'string' ? args['emit-pool-sql'] : null;
  // R-1c-window: inline (function-free) read-only SQL for the light 6000 pool.
  // Used while 0194 is still local-only (production DDL awaits approval); see
  // lightPoolStatement() for the guarantees.
  const emitLightPoolSqlPath = typeof args['emit-light-pool-sql'] === 'string'
    ? args['emit-light-pool-sql']
    : null;
  // Server-side truncation of description + requirements in the light export.
  // 1200 for the 6000-tier snapshot (the eval scores keywords only; the full JD
  // would blow up the slow link). Ignored by --emit-pool-sql.
  const bodyLimit = Number(args['body-limit'] || 1200);
  // Retrieval RPC under test. Defaults to v7 so every existing invocation keeps
  // its behaviour; `--rpc-name=search_ai_match_candidates_v8` is what the
  // post-v8 rollout snapshots (snapshot-v8-240 / snapshot-v8-1200) are built
  // with, and it is stamped into `snapshot.source.rpc` so the artefact can never
  // claim provenance it does not have.
  const rpcName = typeof args['rpc-name'] === 'string' ? args['rpc-name'] : 'search_ai_match_candidates_v7';
  // Optional output overrides. Without them the script writes the two baseline
  // fixtures, which the v8 rollout must not touch; with them a v8 snapshot can
  // be produced next to `snapshot.json` while the v7 baseline stays byte-identical.
  const outSnapshotArg = typeof args['out-snapshot'] === 'string' ? args['out-snapshot'] : null;
  const outGoldArg = typeof args['out-gold'] === 'string' ? args['out-gold'] : null;
  // R-1c-window: build ONLY the candidate-pool snapshot (retrieval + hydrate).
  // Skips the universe scan / gold annotation, which is frozen in gold-set.json
  // and does not need to be regenerated for a pool-depth comparison; the gold
  // output file is not written at all in this mode.
  const snapshotOnly = args['snapshot-only'] === true;
  // Inline light SQL normally mirrors the pre-0195 1-arg scope function. Pass
  // --scope-v2 when exporting against a database where 0195 is applied
  // (local dev), otherwise CN rows resolve to nothing and p3 comes back empty.
  const scopeV2 = args['scope-v2'] === true;

  const fixturePath = join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as ProfileFixtureFile;
  const profiles = fixture.profiles.filter((item) => !onlyProfile || item.id === onlyProfile);
  if (profiles.length === 0) throw new Error(`没有匹配的画像: ${onlyProfile}`);

  // `search_ai_match_candidates_v7` is SECURITY DEFINER and is not granted to
  // the PostgREST roles, so the official 240-row pool has to be exported with
  // psql once. This mode writes the exact RPC calls for the selected profiles;
  // the TSV they print is read back through `--pool-export`.
  if (emitLightPoolSqlPath) {
    if (!Number.isFinite(bodyLimit) || bodyLimit < 0) {
      throw new Error(`--body-limit 必须是非负数字，收到 ${bodyLimit}`);
    }
    const statements = profiles.map((item) => {
  const scopes = configuredAiMatchRegionScopeKeys(item.execution.regionLabels);
      const terms = buildMatchRetrievalTerms(item.profile, item.segmentation, item.execution.jobTypes, 8);
      return lightPoolStatement(
        item.id,
        terms,
        item.execution.directions,
        scopes,
        retrievalLimit,
        bodyLimit,
        scopeV2,
      );
    });
    const sql = `-- generated by scripts/build-ai-match-eval-fixtures.ts --emit-light-pool-sql --retrieval-limit=${retrievalLimit} --body-limit=${bodyLimit}${scopeV2 ? ' --scope-v2' : ''}
-- read-only: SELECT only, no DDL/DML; inline equivalent of search_ai_match_candidates_v8_light (0194)
-- region scope: public.${scopeV2 ? 'ai_match_region_scope_v2(region, country_code) (0195)' : 'ai_match_region_scope(region) (pre-0195)'}
-- plus description/requirements truncated to ${bodyLimit} chars server-side
${statements.join('\n\n')}
`;
    mkdirSync(dirname(emitLightPoolSqlPath), { recursive: true });
    writeFileSync(emitLightPoolSqlPath, sql, 'utf8');
    console.log(`[eval] wrote ${emitLightPoolSqlPath} (${profiles.length} × inline light pool, limit=${retrievalLimit}, body_limit=${bodyLimit}); run it with psql, then pass --pool-export=<tsv>`);
    return;
  }
  if (emitPoolSqlPath) {
    const statements = profiles.map((item) => {
  const scopes = configuredAiMatchRegionScopeKeys(item.execution.regionLabels);
      const terms = buildMatchRetrievalTerms(item.profile, item.segmentation, item.execution.jobTypes, 8);
      return `select '${item.id}' || E'\\t' || row_to_json(t)::text\n  from public.${rpcName}(\n    ${sqlTextArray(terms)},\n    ${sqlTextArray(item.execution.directions)},\n    ${sqlTextArray(scopes)},\n    ${retrievalLimit}\n  ) t;`;
    });
    const sql = `-- generated by scripts/build-ai-match-eval-fixtures.ts --emit-pool-sql --rpc-name=${rpcName} --retrieval-limit=${retrievalLimit}\n-- read-only: SELECT only, no DDL/DML\n${statements.join('\n\n')}\n`;
    mkdirSync(dirname(emitPoolSqlPath), { recursive: true });
    writeFileSync(emitPoolSqlPath, sql, 'utf8');
    console.log(`[eval] wrote ${emitPoolSqlPath} (${profiles.length} × ${rpcName}, limit=${retrievalLimit}); run it with psql, then pass --pool-export=<tsv>`);
    return;
  }

  // R-1f generation contract: snapshot and gold from one build carry the same
  // generation_id. A full build may auto-generate it; --snapshot-only must be
  // explicit, because a new pool paired with a frozen gold set is a different
  // generation and must not be stamped as the old one.
  if (args['generation-id'] !== undefined && typeof args['generation-id'] !== 'string') {
    throw new Error('--generation-id 需要带值：--generation-id=<id>');
  }
  const generationArg = typeof args['generation-id'] === 'string' ? args['generation-id'].trim() : null;
  if (generationArg !== null && (generationArg.length === 0 || /\s/.test(generationArg) || generationArg.length > 200)) {
    throw new Error('--generation-id 必须是非空、无空白、长度 ≤200 的字符串');
  }
  if (snapshotOnly && !generationArg) {
    throw new Error('--snapshot-only 必须显式提供 --generation-id=<id>，不会自动生成一代 id');
  }
  let generationId = generationArg;

  dotenv.config({ path: envFile, quiet: true });
  const apiKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  const explicitEndpoint = typeof args.endpoint === 'string' ? args.endpoint : null;
  const primaryEndpoint = (explicitEndpoint || process.env.SUPABASE_REST_URL || process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const fallbackEndpoint = (process.env.UPSTREAM_SUPABASE_URL || '').replace(/\/$/, '');
  if (!apiKey) {
    throw new Error(`缺少 SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY（${envFile}）。请指定 --env-file。`);
  }
  if (!primaryEndpoint && !fallbackEndpoint) {
    throw new Error(`缺少 SUPABASE_URL / UPSTREAM_SUPABASE_URL（${envFile}）。请指定 --env-file 或 --endpoint。`);
  }
  const headers = { apikey: apiKey, Authorization: `Bearer ${apiKey}` };
  const canReach = async (base: string): Promise<boolean> => {
    if (!base) return false;
    try {
      const response = await fetch(`${base}/rest/v1/jobs_v3?select=id&limit=1`, {
        headers,
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
  let baseUrl = primaryEndpoint;
  if (!(await canReach(baseUrl))) {
    if (fallbackEndpoint && (await canReach(fallbackEndpoint))) {
      console.warn(`[eval] ${baseUrl || '(none)'} 不可达，改用 UPSTREAM_SUPABASE_URL=${fallbackEndpoint}`);
      baseUrl = fallbackEndpoint;
    } else {
      throw new Error(`REST 端点不可达：${primaryEndpoint || '(none)'}${fallbackEndpoint ? ` / ${fallbackEndpoint}` : ''}。检查 .env.local 的 5439 代理或 UPSTREAM_SUPABASE_URL。`);
    }
  }

  const restGet = async (table: string, params: URLSearchParams): Promise<JsonRecord[]> => {
    const response = await fetch(`${baseUrl}/rest/v1/${table}?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) {
      throw new Error(`GET ${table} ${response.status}: ${(await response.text()).slice(0, 180)}`);
    }
    return (await response.json()) as JsonRecord[];
  };
  const restRpc = async (name: string, body: unknown): Promise<JsonRecord[]> => {
    const response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) {
      throw new Error(`RPC ${name} ${response.status}: ${(await response.text()).slice(0, 180)}`);
    }
    return (await response.json()) as JsonRecord[];
  };

  // Detect the active catalogue table. The deployed v7 RPC still targets
  // `jobs`; after the C6 cutover the same endpoint exposes `jobs_v3`.
  let jobsTable = 'jobs';
  try {
    const probe = await restGet('jobs_v3', new URLSearchParams({ select: 'id', limit: '1' }));
    if (Array.isArray(probe)) jobsTable = 'jobs_v3';
  } catch {
    jobsTable = 'jobs';
  }
  console.log(`[eval] endpoint=${baseUrl} jobs_table=${jobsTable}`);

  const poolExport = poolExportPath
    ? parsePoolExport(readFileSync(poolExportPath, 'utf8'))
    : new Map<string, JsonRecord[]>();
  if (poolExportPath) {
    const counts = [...poolExport.entries()].map(([id, rows]) => `${id}=${rows.length}`).join(' ');
    console.log(`[eval] pool export ${poolExportPath}: ${counts || '(empty)'}`);
  }

  /**
   * Region verdict for the annotation side. Markets with a real RPC scope use
   * it; profiles whose market has no scope (P3 国内一线) fall back to the
   * profile's frozen `goldRegionPatterns`, exactly like v1 did.
   */
  const matchesTargetMarket = (
    regionClass: RegionClass,
    rawRegion: string | null,
    scopes: string[],
    patterns: string[],
  ): boolean => {
    if (regionClass.market !== null) {
      // 0195 changed the mainland-China retrieval scope to `china`, while the
      // classifier keeps the ISO key `cn`. Without this alias every P3 row
      // returned by the RPC under scopes=[china] fails the region gate and the
      // universe comes back empty even though the pool is non-empty.
      const marketScopes = regionClass.market === 'cn'
        ? ['cn', 'china']
        : [regionClass.market];
      if (marketScopes.some((scope) => scopes.includes(scope))) return true;
    }
    if (scopes.length > 0 || patterns.length === 0) return false;
    const value = (rawRegion || '').toLowerCase();
    return patterns.some((pattern) => {
      const keyword = pattern.replace(/%/g, '').replace(/\\/g, '').toLowerCase().trim();
      return keyword.length > 0 && value.includes(keyword);
    });
  };

  const snapshotPath = join(process.cwd(), 'scripts/fixtures/ai-match-eval/snapshot.json');
  const goldPath = join(process.cwd(), 'scripts/fixtures/ai-match-eval/gold-set.json');
  const outSnapshotPath = outSnapshotArg ? resolve(process.cwd(), outSnapshotArg) : snapshotPath;
  const outGoldPath = outGoldArg ? resolve(process.cwd(), outGoldArg) : goldPath;
  let snapshot: SnapshotFile | null = null;
  let gold: GoldFile | null = null;
  if (merge && onlyProfile) {
    try {
      snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as SnapshotFile;
      gold = JSON.parse(readFileSync(goldPath, 'utf8')) as GoldFile;
      console.log(`[eval] merge mode: updating ${onlyProfile} in place`);
    } catch {
      snapshot = null;
      gold = null;
    }
  }
  if (merge && onlyProfile && snapshot && gold) {
    // Merge updates one profile of an existing pair; the pair must already be
    // same-generation and the id must not drift. Refuse instead of silently
    // forking snapshot and gold into two generations.
    const snapGen = typeof snapshot.generation_id === 'string' ? snapshot.generation_id.trim() : '';
    const goldGen = typeof gold.generation_id === 'string' ? gold.generation_id.trim() : '';
    if (!snapGen || !goldGen || snapGen !== goldGen) {
      throw new Error('--merge 需要已存在的 snapshot 与 gold 带相同非空 generation_id；当前配对不满足，请先全量重建');
    }
    if (generationId && generationId !== snapGen) {
      throw new Error(`--merge 不能改 generation_id：现有配对为 ${snapGen}，传入了 ${generationId}`);
    }
    generationId = snapGen;
  }
  // Full builds (and merges of a legacy pair) mint exactly one id for both
  // outputs. --snapshot-only never reaches here without an explicit id.
  if (!generationId) {
    generationId = `r1f-${new Date().toISOString().replace(/[-:.]/g, '')}-${randomUUID().slice(0, 8)}`;
  }
  const universeDefinition = `方向过滤（direction in execution.directions）→ 地区判定（国家名/州码优先 + 非美国城市黑名单）→ 按 created_at 倒序的最新 ${universeTarget} 条；recency_rank 为该序列中的 1-based 名次，窗口 = 最近 ${windowSize} 条`;
  snapshot ||= {
    version: 1,
    generation_id: generationId,
    generated_at: new Date().toISOString(),
    source: {
      env_file: envFile,
      endpoint: new URL(baseUrl).hostname,
      jobs_table: jobsTable,
      rpc: rpcName,
      note: rpcName.includes('_light')
        ? `候选池来自真实岗位（${rpcName}，p_limit=${retrievalLimit}）；light 导出已在 SQL 层把 description / requirements 各截断到 ${bodyLimit} 字以控制快照体积。gold ${snapshotOnly ? '未在本轮重建（snapshot-only）' : '与 snapshot 同代重建（同一 generation_id）'}。`
        : `候选池来自真实岗位（${rpcName}，p_limit=${retrievalLimit}）；描述字段按 2500 字截断以控制快照体积。gold 由「方向过滤 + 地区判定 + 最新 6000 条」标注宇宙生成（v2），${snapshotOnly ? '本轮未重建（snapshot-only）' : '与 snapshot 同代重建'}。`,
    },
    profiles: {},
    jobs: {},
  };
  gold = {
    version: 2,
    annotation: 'rule-seeded-v2',
    generation_id: generationId,
    generated_at: new Date().toISOString(),
    universe_definition: universeDefinition,
    window_size: windowSize,
    note: 'rule-seeded-v2：只按地区 / 职级 / 角色词族三条规则机械标注，未读取任何模型分数。role 只看 title，direction 不再参与命中；地区歧义、JD 经验年限与字段冲突一律进 uncertain，不进 Recall 分母。gold / disputed / uncertain 全部仍需人工复核（见 review_queue 与 docs/ai-match-eval-lite.md §8）。',
    profiles: gold?.profiles || {},
  };

  const hydrate = async (ids: number[]): Promise<Map<number, JsonRecord>> => {
    const result = new Map<number, JsonRecord>();
    for (let index = 0; index < ids.length; index += 150) {
      const chunk = ids.slice(index, index + 150);
      const rows = await restGet(jobsTable, new URLSearchParams({
        select: HYDRATE_FIELDS,
        id: `in.(${chunk.join(',')})`,
      }));
      for (const row of rows) result.set(Number(row.id), row);
    }
    return result;
  };

  const fetchDescriptions = async (ids: number[]): Promise<Map<number, string>> => {
    const result = new Map<number, string>();
    for (let index = 0; index < ids.length; index += 50) {
      const chunk = ids.slice(index, index + 50);
      const rows = await restGet(jobsTable, new URLSearchParams({
        select: 'id,description',
        id: `in.(${chunk.join(',')})`,
      }));
      for (const row of rows) result.set(Number(row.id), text(row.description));
    }
    return result;
  };

  /**
   * Real verdict of the *deployed* `ai_match_region_scope()`: the `jobs_v3`
   * listing view exposes it as `region_market`. Using the view instead of a
   * local replica is what makes `scope_recall` trustworthy — production runs
   * the 0160 definition (state codes), which a 0041-era replica would get
   * wrong. When the view is missing (older deployments) every verdict stays
   * `null` and the metric reports `n/a` instead of silently passing.
   */
  const fetchDeployedScopes = async (ids: number[]): Promise<Map<number, string | null>> => {
    const result = new Map<number, string | null>();
    const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
    for (let index = 0; index < unique.length; index += 100) {
      const chunk = unique.slice(index, index + 100);
      try {
        const rows = await restGet('jobs_listing_v3', new URLSearchParams({
          select: 'id,region_market',
          id: `in.(${chunk.join(',')})`,
        }));
        for (const row of rows) {
          result.set(Number(row.id), nullableText(row.region_market));
        }
      } catch (error) {
        console.warn(`[eval] jobs_listing_v3 查询失败（scope_recall 将记 n/a）: ${error instanceof Error ? error.message : String(error)}`);
        return result;
      }
    }
    return result;
  };

  /**
   * Direction-filtered stream, newest first. Rows whose region belongs to the
   * target market go to `universe` (hard capped at `universeTarget`); rows that
   * fail the region test but pass stage + role are kept as a small review
   * sample, because those are exactly the "looks like a target job, wrong
   * country" cases the review queue must show.
   */
  const scanDirectionStream = async (
    item: EvalProfileFixture,
    scopes: string[],
    patterns: string[],
    targetFamily: string,
    requireSoftwareSubfamily: boolean,
  ): Promise<{
    universe: JsonRecord[];
    scanned: number;
    pages: number;
    ambiguousPriority: JsonRecord[];
    ambiguousOther: JsonRecord[];
    regionMissRows: JsonRecord[];
    ambiguousSeen: number;
  }> => {
    const universe: JsonRecord[] = [];
    const ambiguousPriority: JsonRecord[] = [];
    const ambiguousOther: JsonRecord[] = [];
    const regionMissRows: JsonRecord[] = [];
    let scanned = 0;
    let pages = 0;
    let ambiguousSeen = 0;
    let cursor: string | null = null;

    const marketOf = new Map<string, RegionClass>();

    while (scanned < maxScanRows && universe.length < universeTarget) {
      const params = new URLSearchParams({
        select: CATALOG_FIELDS,
        is_active: 'eq.true',
        order: 'created_at.desc',
        limit: String(pageSize),
      });
      if (item.execution.directions.length > 0) {
        params.set('direction', `in.(${item.execution.directions.join(',')})`);
      }
      if (cursor) params.set('created_at', `lt.${cursor}`);
      let pageRows: JsonRecord[] = [];
      let effectiveSize = pageSize;
      let lastError: unknown = null;
      // Deep pages occasionally hit the PostgREST statement timeout. Retry the
      // same cursor with a smaller page before giving up: a smaller LIMIT lets
      // the planner return index-ordered rows without sorting the whole match.
      for (const size of [pageSize, Math.max(500, Math.floor(pageSize / 2)), 250]) {
        const attempt = new URLSearchParams(params);
        attempt.set('limit', String(size));
        try {
          pageRows = await restGet(jobsTable, attempt);
          effectiveSize = size;
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (lastError) {
        // One slow page must not discard the rows already collected.
        console.warn(`[eval] ${item.id} universe page ${pages} 失败: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
        break;
      }
      pages += 1;
      scanned += pageRows.length;
      if (pageRows.length === 0) break;

      for (const row of pageRows) {
        const id = String(row.id);
        let regionClass = marketOf.get(id);
        if (!regionClass) {
          regionClass = classifyMarket(nullableText(row.region));
          marketOf.set(id, regionClass);
        }
        const regionOk = matchesTargetMarket(regionClass, nullableText(row.region), scopes, patterns);
        if (regionClass.ambiguous) {
          ambiguousSeen += 1;
        }
        if (regionOk) {
          if (universe.length < universeTarget) universe.push(row);
          continue;
        }
        // Keep a bounded sample of "right job, wrong country" rows and of
        // unresolved regions so the review queue can show them.
        if (regionClass.ambiguous) {
          const familyOk = goldRoleFamily(row) === targetFamily;
          const subfamilyOk = !requireSoftwareSubfamily
            || engineeringSubfamily(text(row.title)) === 'software';
          const plausible = familyOk && subfamilyOk
            && stageMatches(row, item.segmentation.careerStage as CareerStageValue);
          if (plausible) {
            if (ambiguousPriority.length < REGION_AMBIGUOUS_SAMPLE) ambiguousPriority.push(row);
          } else if (ambiguousOther.length < REGION_AMBIGUOUS_SAMPLE / 2) {
            ambiguousOther.push(row);
          }
          continue;
        }
        if (regionMissRows.length >= REVIEW_REGION_SAMPLE) continue;
        if (scopes.length === 0) continue;
        const family = goldRoleFamily(row);
        if (family !== targetFamily) continue;
        if (targetFamily === 'engineering' && requireSoftwareSubfamily && engineeringSubfamily(text(row.title)) !== 'software') continue;
        if (!stageMatches(row, item.segmentation.careerStage as CareerStageValue)) continue;
        regionMissRows.push(row);
      }

      const lastCreatedAt = isoOrNull(pageRows[pageRows.length - 1]?.created_at);
      if (lastCreatedAt) cursor = lastCreatedAt;
      if (pageRows.length < effectiveSize) break;
    }
    return { universe, scanned, pages, ambiguousPriority, ambiguousOther, regionMissRows, ambiguousSeen };
  };

  for (const item of profiles) {
    const family = FAMILY_BY_PROFILE[item.id];
    if (!family) throw new Error(`画像 ${item.id} 未登记 gold 角色词族`);
    const requireSoftwareSubfamily = SOFTWARE_SUBFAMILY_PROFILES.has(item.id);
    const scopes = configuredAiMatchRegionScopeKeys(item.execution.regionLabels);
    const patterns = item.execution.goldRegionPatterns
      || configuredRegionSearchPatterns(item.execution.regionLabels);
    const terms = buildMatchRetrievalTerms(
      item.profile,
      item.segmentation,
      item.execution.jobTypes,
      8,
    );
    const startedAt = performance.now();
    // Prefer the psql export of the official RPC (the REST call is denied);
    // fall back to the REST RPC for deployments that do grant it.
    let rpcRows: JsonRecord[] = poolExport.get(item.id) || [];
    let rpcError: string | undefined;
    if (rpcRows.length > 0) {
      console.log(`[eval] ${item.id} pool from export rows=${rpcRows.length} scopes=[${scopes.join(',')}]`);
    } else {
      console.log(`[eval] ${item.id} rpc start terms=${terms.length} scopes=[${scopes.join(',')}]`);
      try {
        rpcRows = await restRpc(rpcName, {
          p_terms: terms,
          p_directions: item.execution.directions,
          p_region_scopes: scopes,
          p_limit: retrievalLimit,
        });
      } catch (error) {
        rpcError = error instanceof Error ? error.message : String(error);
        console.warn(`[eval] ${item.id} RPC 失败: ${rpcError}`);
      }
    }
    const ids = rpcRows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
    console.log(`[eval] ${item.id} pool rows=${rpcRows.length}, hydrating ${ids.length} ids`);
    const hydrated = await hydrate(ids);
    console.log(`[eval] ${item.id} hydrate done rows=${hydrated.size}`);
    const candidates = rpcRows
      .map((row) => {
        const raw = hydrated.get(Number(row.id));
        if (!raw) return null;
        const job = normalizeJob({ ...row, ...raw });
        if (job.is_closed === true) return null;
        return { id: job.id, lexical_score: numberOrNull(row.lexical_score) };
      })
      .filter((row): row is { id: number; lexical_score: number | null } => Boolean(row));
    for (const row of rpcRows) {
      const raw = hydrated.get(Number(row.id));
      if (raw) snapshot.jobs[String(row.id)] = normalizeJob({ ...row, ...raw });
    }
    snapshot.profiles[item.id] = {
      label: item.label,
      retrieval: {
        terms,
        scopes,
        directions: item.execution.directions,
        limit: retrievalLimit,
        rows_returned: rpcRows.length,
        duration_ms: Math.round(performance.now() - startedAt),
        ...(rpcError ? { error: rpcError } : {}),
      },
      candidates,
    };
    console.log(`[eval] ${item.id} retrieval rows=${rpcRows.length} hydrated=${candidates.length} ${Math.round(performance.now() - startedAt)}ms`);
    if (snapshotOnly) {
      console.log(`[eval] ${item.id} snapshot-only: skipping universe scan / gold annotation`);
      continue;
    }

    // ---- annotation universe ------------------------------------------------
    const scanned = await scanDirectionStream(item, scopes, patterns, family, requireSoftwareSubfamily);
    const universe = scanned.universe;
    const rankById = new Map<number, number>();
    universe.forEach((row, index) => rankById.set(Number(row.id), index + 1));
    const newest = isoOrNull(universe[0]?.created_at);
    const oldest = isoOrNull(universe[universe.length - 1]?.created_at);
    const coverageDays = newest && oldest
      ? Math.round((Date.parse(newest) - Date.parse(oldest)) / 86_400_000 * 10) / 10
      : null;
    const universeMeta: UniverseMeta = {
      definition: universeDefinition,
      target_size: universeTarget,
      size: universe.length,
      reached_target: universe.length >= universeTarget,
      scanned_rows: scanned.scanned,
      scan_pages: scanned.pages,
      window_size: windowSize,
      in_window_count: Math.min(universe.length, windowSize),
      directions: item.execution.directions,
      markets: scopes.length > 0 ? scopes : ['pattern-based'],
      newest_created_at: newest,
      oldest_created_at: oldest,
      coverage_days: coverageDays,
      region_ambiguous_seen: scanned.ambiguousSeen,
    };
    console.log(`[eval] ${item.id} universe=${universe.length}/${universeTarget} scanned=${scanned.scanned} pages=${scanned.pages} ambiguous=${scanned.ambiguousSeen}`);

    // ---- judging -----------------------------------------------------------
    const reviewQueue: ReviewRow[] = [];
    const goldCandidates: Array<{ row: JsonRecord; reasons: string[]; rank: number; subfamily: string }> = [];
    const disputed: DisputedJob[] = [];
    const uncertain: UncertainJob[] = [];
    const rejectedSample: ReviewRow[] = [];
    const decidedIds = new Set<number>();
    const disputedIdsAll: number[] = [];
    const uncertainIdsAll: number[] = [];
    const rejectedTitleCounts = new Map<string, number>();
    let disputedSeen = 0;

    const judge = (
      row: JsonRecord,
      options: { rank: number | null; inUniverse: boolean },
    ): ReviewRow & { verdict: GoldVerdict } => {
      const regionClass = classifyMarket(nullableText(row.region));
      const regionOk = matchesTargetMarket(regionClass, nullableText(row.region), scopes, patterns);
      const stageOk = stageMatches(row, item.segmentation.careerStage as CareerStageValue);
      const roleFamily = goldRoleFamily(row);
      const subfamily = roleFamily === 'engineering' ? engineeringSubfamily(text(row.title)) : 'n/a';
      const roleOk = roleFamily === family
        && (!requireSoftwareSubfamily || subfamily === 'software');
      const track = stageTrack(row);

      let verdict: GoldVerdict;
      let reason: string;
      if (regionClass.ambiguous) {
        verdict = 'uncertain';
        reason = `地区无法判定（${regionClass.evidence}），进人工复核队列`;
      } else if (!roleOk) {
        verdict = 'rejected';
        reason = roleFamily !== family
          ? `角色词族不成立：title 识别为 ${roleFamily}，目标为 ${family}`
          : `engineering 词族成立，但不属 software 子族（识别为 ${subfamily}）`;
      } else if (!regionOk) {
        verdict = 'rejected';
        reason = `地区不成立：判定为 ${regionClass.market}，目标市场为 ${scopes.join('/')}`;
      } else if (!stageOk) {
        // region + role hold, only the career stage fails: keep it visible as a
        // stage-boundary row instead of silently dropping it.
        verdict = 'disputed';
        reason = `职级边界：识别为 ${track}`;
      } else {
        verdict = 'gold';
        reason = '地区 / 职级 / 角色词族三条同时满足';
      }
      return {
        id: Number(row.id),
        title: text(row.title),
        company: nullableText(row.company),
        region: nullableText(row.region),
        verdict,
        region_match: regionOk,
        region_market: regionClass.market,
        region_evidence: regionClass.evidence,
        stage_match: stageOk,
        stage_track: track,
        role_match: roleOk,
        role_family: roleFamily,
        role_subfamily: subfamily,
        deployed_scope: null,
        scope_correct: null,
        recency_rank: options.rank,
        in_universe_window: options.rank === null ? null : options.rank <= windowSize,
        reason,
      };
    };

    const pushDecided = (verdictRow: ReviewRow) => {
      reviewQueue.push(verdictRow);
      decidedIds.add(verdictRow.id);
    };

    for (let index = 0; index < universe.length; index += 1) {
      const row = universe[index];
      const rank = index + 1;
      const decision = judge(row, { rank, inUniverse: true });
      const subfamily = decision.role_subfamily;
      const reasons = [
        decision.region_match ? `region:${decision.region_market}:match` : `region:${decision.region_evidence}:miss`,
        decision.stage_match ? `stage:${decision.stage_track}:match` : `stage:${decision.stage_track}:miss`,
        decision.role_match ? `role:${decision.role_family}:match` : `role:${decision.role_family}:miss`,
      ];
      if (decision.verdict === 'gold') {
        goldCandidates.push({ row, reasons, rank, subfamily });
        reviewQueue.push(decision);
        decidedIds.add(decision.id);
      } else if (decision.verdict === 'disputed') {
        disputedSeen += 1;
        disputedIdsAll.push(decision.id);
        if (disputed.length >= 30) continue;
        disputed.push({
          ...toGoldJob(row, decision.role_family, subfamily, reasons, rank, windowSize),
          dispute_reason: decision.reason,
        });
        pushDecided(decision);
      } else if (decision.verdict === 'uncertain') {
        uncertainIdsAll.push(decision.id);
        uncertain.push({
          ...toGoldJob(row, decision.role_family, subfamily, reasons, rank, windowSize),
          uncertain_reason: decision.reason,
        });
        pushDecided(decision);
      } else if (rejectedSample.length < REVIEW_REJECT_SAMPLE) {
        // Keep the review sample readable: at most 2 rows per title, so one
        // 18-row "Installation Technician" posting cannot fill the queue.
        const titleKey = `${text(row.title).toLowerCase()}|${text(row.company).toLowerCase()}`;
        const seen = rejectedTitleCounts.get(titleKey) || 0;
        if (seen >= 2) continue;
        rejectedTitleCounts.set(titleKey, seen + 1);
        rejectedSample.push(decision);
      }
    }

    // Region-miss / ambiguous rows from outside the universe (bounded sample).
    for (const row of [...scanned.ambiguousPriority, ...scanned.ambiguousOther, ...scanned.regionMissRows]) {
      const id = Number(row.id);
      if (decidedIds.has(id)) continue;
      const decision = judge(row, { rank: null, inUniverse: false });
      if (universe.length > 0 && decision.verdict === 'gold') {
        // Cannot happen by construction, but never let a non-universe row in.
        continue;
      }
      if (decision.verdict === 'uncertain') {
        const subfamily = decision.role_subfamily;
        uncertainIdsAll.push(decision.id);
        uncertain.push({
          ...toGoldJob(row, decision.role_family, subfamily, [
            `region:${decision.region_evidence}:miss`,
            decision.stage_match ? `stage:${decision.stage_track}:match` : `stage:${decision.stage_track}:miss`,
            decision.role_match ? `role:${decision.role_family}:match` : `role:${decision.role_family}:miss`,
          ], 0, windowSize),
          uncertain_reason: decision.reason,
        });
      }
      reviewQueue.push(decision);
      decidedIds.add(id);
    }

    // ---- description-dependent checks (dirty experience field + sparse) ----
    const inspectWindow = goldCandidates.slice(0, 260);
    const descriptions = await fetchDescriptions(inspectWindow.map((entry) => Number(entry.row.id)));
    const ceiling = experienceCeiling(item.segmentation.careerStage as CareerStageValue);
    const demoted: Array<{ row: JsonRecord; reasons: string[]; rank: number; subfamily: string }> = [];
    const keptCandidates: typeof goldCandidates = [];
    for (const candidate of goldCandidates) {
      const description = descriptions.get(Number(candidate.row.id)) ?? null;
      const required = jdMinimumYears(description);
      if (required !== null && required > ceiling) {
        demoted.push(candidate);
        uncertainIdsAll.push(Number(candidate.row.id));
        const job = toGoldJob(
          { ...candidate.row, description_length: description?.length ?? 0 },
          family,
          candidate.subfamily,
          candidate.reasons,
          candidate.rank,
          windowSize,
        );
        uncertain.push({
          ...job,
          uncertain_reason: `经验年限字段与 JD 冲突：JD 写 ${required}+ 年，experience_min_years=${numberOrNull(candidate.row.experience_min_years) ?? 'null'}，画像上限 ${ceiling} 年`,
        });
        const existing = reviewQueue.find((entry) => entry.id === job.id);
        if (existing) {
          existing.verdict = 'uncertain';
          existing.reason = `经验年限字段与 JD 冲突（JD ${required}+ 年 vs 字段 ${numberOrNull(candidate.row.experience_min_years) ?? 'null'}），进人工复核队列`;
        }
      } else {
        keptCandidates.push(candidate);
      }
    }
    if (demoted.length > 0) {
      console.log(`[eval] ${item.id} 经验年限冲突降级 uncertain=${demoted.length}`);
    }

    // ---- cap selection -----------------------------------------------------
    const sortedCandidates = keptCandidates
      .sort((left, right) => left.rank - right.rank);
    const selectGold = (companyCap: number): GoldJob[] => {
      const selected: GoldJob[] = [];
      const companyCounts = new Map<string, number>();
      for (const candidate of sortedCandidates) {
        if (selected.length >= 30) break;
        const company = text(candidate.row.company).toLowerCase() || 'unknown';
        if ((companyCounts.get(company) || 0) >= companyCap) continue;
        companyCounts.set(company, (companyCounts.get(company) || 0) + 1);
        const job = toGoldJob(
          candidate.row,
          family,
          candidate.subfamily,
          candidate.reasons,
          candidate.rank,
          windowSize,
        );
        job.description_length = descriptions.get(job.id)?.length ?? 0;
        job.sparse = job.description_length < 500;
        selected.push(job);
      }
      return selected;
    };
    // Same ladder as v1: 3 per company first, then relax just enough to reach
    // the 20-row floor. The relaxation is recorded, never silent, and it only
    // changes *which* valid gold rows are selected — it never admits a
    // disputed/uncertain row.
    let companyCapUsed = 3;
    let goldRows = selectGold(companyCapUsed);
    if (goldRows.length < 20) {
      companyCapUsed = 5;
      goldRows = selectGold(companyCapUsed);
    }
    if (goldRows.length < 20) {
      companyCapUsed = Number.MAX_SAFE_INTEGER;
      goldRows = selectGold(companyCapUsed);
    }

    const decidedCount = goldRows.length + disputed.length + uncertain.length;
    const otherRejected = rejectedSample.filter((row) => !decidedIds.has(row.id))
      .slice(0, Math.max(0, REVIEW_REJECT_SAMPLE - decidedCount));
    const reviewQueueBounded = [...reviewQueue, ...otherRejected];
    const dropped = Math.max(0, rejectedSample.length - otherRejected.length);
    // `review_queue` keeps every valid gold candidate, including the ones the
    // per-company cap pushed out — say so, otherwise they look like gold rows
    // that mysteriously vanished from `gold[]`.
    const selectedGoldIds = new Set(goldRows.map((row) => row.id));
    for (const row of reviewQueueBounded) {
      if (row.verdict === 'gold' && !selectedGoldIds.has(row.id)) {
        row.reason = `地区 / 职级 / 角色词族三条同时满足，但超出同一公司 ${companyCapUsed} 条上限，未进入 gold[]`;
      }
    }
    // The description-based demotions (dirty `experience_min_years`) are the
    // most important review items, so they must survive the sample cap.
    const uncertainForReview = [...uncertain].sort((left, right) => {
      const leftPriority = left.uncertain_reason.includes('经验年限字段') ? 0 : 1;
      const rightPriority = right.uncertain_reason.includes('经验年限字段') ? 0 : 1;
      return leftPriority - rightPriority;
    });

    // ---- deployed scope verdicts (scope_recall input) ----------------------
    const scopeIds = [
      ...goldRows.map((row) => row.id),
      ...disputed.map((row) => row.id),
      ...uncertain.map((row) => row.id),
      ...reviewQueueBounded.map((row) => row.id),
    ];
    const deployedScopes = await fetchDeployedScopes(scopeIds);
    const scopeOf = (id: number): { deployed: string | null; correct: boolean | null } => {
      if (!deployedScopes.has(id)) return { deployed: null, correct: null };
      const deployed = deployedScopes.get(id) ?? null;
      return { deployed, correct: deployed !== null && scopes.includes(deployed) };
    };
    for (const job of [...goldRows, ...disputed, ...uncertain]) {
      const applied = scopeOf(job.id);
      job.deployed_scope = applied.deployed;
      job.scope_correct = applied.correct;
    }
    for (const row of reviewQueueBounded) {
      const applied = scopeOf(row.id);
      row.deployed_scope = applied.deployed;
      row.scope_correct = applied.correct;
    }

    const insufficient = goldRows.length < 20;
    const dataGap = goldRows.length === 0
      ? universe.length === 0
        ? `方向过滤后最新 ${universeTarget} 条里没有命中该市场的岗位（markets=${scopes.join('|') || 'pattern'}）`
        : `标注宇宙有 ${universe.length} 条岗位，但没有一条同时满足地区 / 职级 / 角色词族三条规则`
      : undefined;
    const insufficientReason = insufficient
      ? `按同一套规则从标注宇宙（方向过滤 + 地区判定 + 最新 ${universeTarget} 条）倒序补采后只有 ${goldRows.length} 条有效 gold（<20）；未用 disputed/uncertain/rejected 凑数`
      : undefined;

    gold.profiles[item.id] = {
      label: item.label,
      gold: goldRows,
      disputed: disputed.slice(0, 30),
      uncertain: uncertainForReview.slice(0, 40),
      insufficient,
      ...(insufficientReason ? { insufficient_reason: insufficientReason } : {}),
      ...(dataGap ? { data_gap: dataGap } : {}),
      eligible_count: keptCandidates.length,
      effective_gold_count: goldRows.length,
      company_cap_used: companyCapUsed,
      disputed_ids: disputedIdsAll,
      uncertain_ids: uncertainIdsAll,
      gold_source: 'direction_universe_v2',
      gold_region_patterns: patterns,
      universe: universeMeta,
      review_queue: reviewQueueBounded,
      review_queue_truncated: { kept: reviewQueueBounded.length, dropped },
      disputed_count: disputedSeen,
    };
    console.log(`[eval] ${item.id} gold=${goldRows.length} eligible=${keptCandidates.length} disputed=${disputedSeen} uncertain=${uncertain.length} cap=${companyCapUsed} insufficient=${insufficient}`);
    if (debugSamples > 0) {
      console.log(`[eval] ${item.id} 前 ${debugSamples} 条 universe 判定：`);
      for (const row of universe.slice(0, debugSamples)) {
        const decision = judge(row, { rank: rankById.get(Number(row.id)) ?? null, inUniverse: true });
        console.log(`  #${String(decision.recency_rank).padStart(4)} ${decision.verdict.padEnd(9)} ${String(row.id).padStart(6)} | ${text(row.title).slice(0, 58)} | ${text(row.region).slice(0, 40)} | ${decision.reason.slice(0, 60)}`);
      }
    }
  }

  if (write) {
    mkdirSync(dirname(outSnapshotPath), { recursive: true });
    writeFileSync(outSnapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    console.log(`[eval] wrote ${outSnapshotPath}${outSnapshotPath === snapshotPath ? '' : ' (baseline snapshot.json untouched)'}`);
    if (snapshotOnly) {
      console.log('[eval] snapshot-only: gold file NOT written (gold-set.json and the --out-gold target untouched)');
    } else {
      writeFileSync(outGoldPath, `${JSON.stringify(gold, null, 2)}\n`, 'utf8');
      console.log(`[eval] wrote ${outGoldPath}${outGoldPath === goldPath ? ' (baseline gold-set.json overwritten)' : ' (baseline gold-set.json untouched)'}`);
    }
  } else {
    console.log('[eval] dry-run only; pass --write to persist fixtures');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
