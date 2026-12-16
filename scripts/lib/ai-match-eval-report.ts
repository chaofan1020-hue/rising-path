/**
 * Shared R-1f v2 evaluation report — pure computation.
 *
 * Both `scripts/audit-ai-match-top30.ts` (one-off audit) and
 * `scripts/test-ai-match-recall.ts` (the R-1f acceptance CLI) replay the same
 * frozen fixtures through the real v2 scoring + selection path and classify
 * every returned job as:
 *
 *   A  in the effective gold set
 *   B  passes the v2 gate AND the gold annotation rules (region / stage /
 *      role family) but is not in gold[] — "eligible, just not in the newest
 *      slice" (recency rank beyond gold, company cap, …)
 *   C  passes the v2 gate but deviates from the gold rules (role family /
 *      stage / region / JD conflict)
 *   D  should have been blocked by the v2 gate yet appears in Top-N (a real
 *      bug)
 *
 * The gold annotation rules are frozen copies of
 * `scripts/build-ai-match-eval-fixtures.ts` (same regexes) so the report can
 * judge Top-N rows that the builder's bounded review_queue did not keep. The
 * eval fixture builder itself is not imported or modified.
 *
 * The caller is responsible for enabling v2 scoring
 * (`AI_MATCH_SCORING_V2=1`) before calling `evaluateEvalProfiles`.
 */
import {
  classifyJobTrack,
  collectTargetCompanies,
  collectTargetRoles,
  profileExperienceYears,
  scoreMatchFeatures,
  type FeatureJob,
} from '../../src/lib/ai-match-features';
import {
  matchExclusionReason,
  selectMatchCandidates,
  type CandidateRankProfile,
} from '../../src/lib/ai-match-candidate-ranking';
import {
  evaluateMatchV2,
  roleFamilyOfTitle,
  trackOf,
} from '../../src/lib/ai-match-scoring-v2';
import { profileHasPhd } from '../../src/lib/ai-match-rule-gaps';
import type { MatchJobType, SponsorshipFilter } from '../../src/lib/ai-match-filters';
import type { CareerStage, ResumeProfile, UserSegmentation } from '../../src/lib/resume-types';

export type Sponsorship = 'yes' | 'no' | 'unknown' | null;

export interface EvalJob extends FeatureJob {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  direction: string | null;
  audience: string | null;
  job_type: string | null;
  employment_category: string | null;
  salary_range: string | null;
  sponsorship: Sponsorship;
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

export interface EvalProfileFixture {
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
  };
}

export interface ReviewRow {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  verdict: 'gold' | 'disputed' | 'uncertain' | 'rejected';
  region_match: boolean;
  region_market?: string | null;
  region_evidence?: string;
  stage_match: boolean;
  stage_track: string;
  role_match: boolean;
  role_family: string;
  role_subfamily?: string;
  recency_rank?: number | null;
  in_universe_window?: boolean | null;
  reason: string;
}

export interface GoldJob {
  id: number;
  title: string;
  company: string | null;
  region: string | null;
  direction: string | null;
  job_type: string | null;
  created_at: string | null;
  role_family: string;
  role_subfamily?: string;
  recency_rank?: number;
  reasons?: string[];
}

export interface GoldProfile {
  label: string;
  gold: GoldJob[];
  disputed: Array<GoldJob & { dispute_reason?: string }>;
  uncertain?: GoldJob[];
  effective_gold_count?: number;
  universe?: { window_size: number; size: number; reached_target: boolean; newest_created_at: string | null };
  review_queue: ReviewRow[];
}

export interface GoldFile {
  version: number;
  annotation: string;
  generated_at?: string;
  window_size?: number;
  universe_definition?: string;
  /** Set by build-ai-match-eval-fixtures.ts; must match the snapshot. */
  generation_id?: string;
  profiles: Record<string, GoldProfile>;
}

export interface EvalSnapshotProfile {
  candidates: Array<{ id: number; lexical_score: number | null }>;
}

export interface EvalSnapshotFile {
  generated_at?: string;
  /** Set by build-ai-match-eval-fixtures.ts; must match the gold file. */
  generation_id?: string;
  profiles: Record<string, EvalSnapshotProfile>;
  jobs: Record<string, EvalJob>;
}

export interface EvalProfilesFile {
  version?: number;
  profiles: EvalProfileFixture[];
}

export interface DistributionStats {
  n: number;
  min: number | null;
  median: number | null;
  p90: number | null;
  max: number | null;
}

export interface RecencyRankDistribution extends DistributionStats {
  missing: number;
}

export interface CategoryCounts {
  A: number;
  B: number;
  C: number;
  D: number;
}

export interface EvalProfileSummary {
  id: string;
  label: string;
  top_count: number;
  gold_total: number;
  recall_at_top: number | null;
  rule_pass_precision_at_top: number | null;
  category_counts: CategoryCounts;
  category_share: Record<string, number>;
  c_subtypes: Record<string, number>;
  top_recency_rank: RecencyRankDistribution;
  gold_recency_rank: DistributionStats;
  b_recency_rank: RecencyRankDistribution;
  newest_gold_created_at: string | null;
  created_after_newest_gold: number;
  vintage: {
    gold_universe_newest_created_at: string | null;
    newest_gold_created_at: string | null;
    top_created_after_gold_universe_newest: number;
    top_created_after_newest_gold: number;
    top_not_in_review_queue: number;
    top_in_review_queue_with_rank: number;
    b_from_frozen_universe_cap_excluded: number;
    b_created_after_gold_universe_newest: number;
    b_created_after_newest_gold: number;
  };
  non_gold: {
    total: number;
    same_direction: number;
    cross_family: number;
    c_role_failure: number;
    c_stage_failure: number;
    c_region_failure: number;
    c_stage_higher: number;
    c_stage_lower: number;
  };
  missing_review_queue: number;
  d_rows: Array<Record<string, unknown>>;
}

export interface EvalProfileResult {
  id: string;
  label: string;
  top: number;
  summary: EvalProfileSummary;
  rows: Array<Record<string, unknown>>;
}

export interface EvaluateEvalProfilesOptions {
  profiles: EvalProfileFixture[];
  snapshot: EvalSnapshotFile;
  gold: GoldFile;
  top: number;
}

// ---------------------------------------------------------------------------
// Gold annotation rules (frozen copies of build-ai-match-eval-fixtures.ts).
// Only the title/region/stage rules the audit needs are copied here.
// ---------------------------------------------------------------------------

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
const SOFTWARE_SUBFAMILY_PROFILES = new Set(['p1-us-swe-newgrad']);

const HARD_SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|director|head|vp|chief|lead)\b|高级|资深|总监|负责人|主管/i;
const ENTRY_SIGNAL = /\b(intern|internship|co-?op|new grad(?:uate)?|graduate|entry[- ]?level|junior|analyst|associate|engineer i|analyst i|trainee)\b|实习|校招|应届|初级|管培/i;
const INTERN_TITLE = /\b(intern|internship|co-?op|summer associate|summer analyst|summer internship|working student|praktikum|werkstudent)\b|实习|暑期/i;
const GRAD_PROGRAM = /\b(new grad|graduate program|campus program)\b|校园招聘|校招/i;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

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

function minimumYears(job: { experience_min_years?: unknown; experience_text?: unknown }): number | null {
  const explicit = numberOrNull(job.experience_min_years);
  if (explicit !== null) return explicit;
  const match = text(job.experience_text).match(/(\d+(?:\.\d+)?)\s*(?:\+)?\s*(?:years?|yrs?|年)/i);
  return match ? Number(match[1]) : null;
}

function stageMatches(job: EvalJob, careerStage: string): boolean {
  const title = text(job.title);
  const track = classifyJobTrack(job);
  const min = minimumYears(job);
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

function regionMatchesPatterns(region: string | null, patterns: string[]): boolean {
  const value = (region || '').toLowerCase();
  return patterns.some((pattern) => {
    const keyword = pattern.replace(/%/g, '').replace(/\\/g, '').toLowerCase().trim();
    return keyword.length > 0 && value.includes(keyword);
  });
}

// ---------------------------------------------------------------------------
// Eval-script-equivalent ranking (same sponsorship filter, scoring, selection).
// ---------------------------------------------------------------------------

function matchesSponsorship(job: EvalJob, filter: SponsorshipFilter): boolean {
  if (filter === 'require_yes') return job.sponsorship === 'yes';
  return filter !== 'exclude_no' || job.sponsorship !== 'no';
}

function candidateProfile(item: EvalProfileFixture): CandidateRankProfile {
  return {
    experienceYears: profileExperienceYears(item.profile),
    careerStage: item.segmentation.careerStage as CareerStage,
    targetRoles: collectTargetRoles(item.profile, item.segmentation),
    targetCompanies: collectTargetCompanies(item.profile),
    regions: item.segmentation.regions,
    needsSponsorship: item.execution.sponsorship !== 'any',
    sponsorshipFilter: item.execution.sponsorship,
    jobTypes: item.execution.jobTypes,
    hasPhd: profileHasPhd(item.profile),
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function distribution(values: number[]): DistributionStats {
  if (values.length === 0) return { n: 0, min: null, median: null, p90: null, max: null };
  return {
    n: values.length,
    min: Math.min(...values),
    median: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    max: Math.max(...values),
  };
}

// ---------------------------------------------------------------------------
// Generation-id consistency (snapshot ↔ gold).
// ---------------------------------------------------------------------------

export type GenerationIdCheck =
  | { ok: true; snapshotId: string; goldId: string; reason: null }
  | { ok: false; snapshotId: string | null; goldId: string | null; reason: string };

function normalizeGenerationId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Snapshot and gold are only comparable when both carry the same non-empty
 * top-level `generation_id`. Returns the normalized ids and a human-readable
 * reason when the check fails.
 */
export function checkGenerationIds(
  snapshot: { generation_id?: unknown },
  gold: { generation_id?: unknown },
): GenerationIdCheck {
  const snapshotId = normalizeGenerationId(snapshot.generation_id);
  const goldId = normalizeGenerationId(gold.generation_id);
  if (!snapshotId && !goldId) {
    return { ok: false, snapshotId, goldId, reason: 'snapshot 与 gold 均缺少 generation_id' };
  }
  if (!snapshotId) {
    return { ok: false, snapshotId, goldId, reason: 'snapshot 缺少 generation_id' };
  }
  if (!goldId) {
    return { ok: false, snapshotId, goldId, reason: 'gold 缺少 generation_id' };
  }
  if (snapshotId !== goldId) {
    return { ok: false, snapshotId, goldId, reason: 'snapshot 与 gold 的 generation_id 不一致' };
  }
  return { ok: true, snapshotId, goldId, reason: null };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export function evaluateEvalProfiles(options: EvaluateEvalProfilesOptions): EvalProfileResult[] {
  const { profiles, snapshot, gold, top } = options;
  const results: EvalProfileResult[] = [];

  for (const item of profiles) {
    const goldProfile = gold.profiles[item.id];
    const family = FAMILY_BY_PROFILE[item.id];
    const requireSoftware = SOFTWARE_SUBFAMILY_PROFILES.has(item.id);
    const patterns = item.execution.goldRegionPatterns || [];
    const verdictById = new Map<number, ReviewRow>();
    for (const row of goldProfile?.review_queue || []) verdictById.set(Number(row.id), row);
    const effectiveGoldIds = new Set<number>(
      (goldProfile?.gold || [])
        .filter((row) => {
          const verdict = verdictById.get(Number(row.id));
          return verdict === undefined || verdict.verdict === 'gold';
        })
        .map((row) => Number(row.id)),
    );
    const goldRankById = new Map<number, number | null>();
    for (const row of goldProfile?.gold || []) goldRankById.set(Number(row.id), row.recency_rank ?? null);

    const snapshotProfile = snapshot.profiles[item.id];
    if (!snapshotProfile) {
      throw new Error(`snapshot 缺少画像 ${item.id} 的排序候选`);
    }
    const jobs: EvalJob[] = snapshotProfile.candidates
      .map((candidate) => {
        const job = snapshot.jobs[String(candidate.id)];
        return job ? { ...job, lexical_score: candidate.lexical_score } : null;
      })
      .filter((job): job is EvalJob => Boolean(job));

    const rankProfile = candidateProfile(item);
    const filtered = jobs.filter((job) => matchesSponsorship(job, item.execution.sponsorship));
    const scored = filtered.map((job) => {
      const features = scoreMatchFeatures(job, {
        profile: item.profile,
        segmentation: item.segmentation,
        locale: 'zh-CN',
      });
      return {
        ...job,
        feature_score: features.score,
        rank_score: features.rankScore,
        feature_notes: features.notes,
        features,
      };
    });
    const selection = selectMatchCandidates(scored, rankProfile, top);

    const topJobs = selection.jobs;
    const rows = topJobs.map((job, index) => {
      const entry = verdictById.get(Number(job.id)) ?? null;
      const selectionGate = matchExclusionReason(job, rankProfile);
      const evaluation = evaluateMatchV2(job, {
        profile: item.profile,
        segmentation: item.segmentation,
      });
      const goldRole = goldRoleFamily({ title: job.title });
      const subfamily = goldRole === 'engineering' ? engineeringSubfamily(job.title) : 'n/a';
      const roleOk = goldRole === family && (!requireSoftware || subfamily === 'software');
      const stageOk = stageMatches(job, item.segmentation.careerStage);
      const regionOk = entry ? entry.region_match : regionMatchesPatterns(job.region, patterns);
      const recencyRank = entry?.recency_rank ?? goldRankById.get(Number(job.id)) ?? null;

      let category: 'A' | 'B' | 'C' | 'D';
      let reason: string;
      let cSubtype: string | null = null;
      const knownStageTrack = entry?.stage_track || classifyJobTrack(job);
      if (effectiveGoldIds.has(Number(job.id))) {
        category = 'A';
        reason = '有效 gold';
      } else if (selectionGate !== null) {
        category = 'D';
        reason = `v2 选择门拦截：${selectionGate}`;
      } else if (entry) {
        if (entry.verdict === 'gold') {
          category = 'B';
          reason = `gold 规则通过但未进 gold[]（${entry.reason}）`;
        } else {
          category = 'C';
          const fails: string[] = [];
          if (!entry.role_match) {
            fails.push(`role(${entry.role_family}${entry.role_subfamily ? `/${entry.role_subfamily}` : ''})`);
            cSubtype = entry.role_family === family
              ? 'C-role-same-family-wrong-subfamily'
              : 'C-role-cross-family';
          } else if (!entry.stage_match) {
            fails.push(`stage(${entry.stage_track})`);
            cSubtype = entry.stage_track === 'experienced'
              ? 'C-stage-higher'
              : entry.stage_track === 'internship'
                ? 'C-stage-lower'
                : 'C-stage-unproven';
          } else if (!entry.region_match) {
            fails.push(`region(${entry.region_market || 'unknown'})`);
            cSubtype = 'C-region';
          } else {
            cSubtype = 'C-uncertain-or-conflict';
          }
          reason = `gold verdict=${entry.verdict}：${fails.join(' ') || entry.reason}`;
        }
      } else if (roleOk && stageOk && regionOk) {
        category = 'B';
        reason = '按 gold 规则重算通过，但未进 gold[]（无 review_queue 条目）';
      } else {
        category = 'C';
        const fails: string[] = [];
        if (!roleOk) {
          fails.push(`role(${goldRole}${subfamily !== 'n/a' ? `/${subfamily}` : ''})`);
          cSubtype = goldRole === family ? 'C-role-same-family-wrong-subfamily' : 'C-role-cross-family';
        } else if (!stageOk) {
          fails.push(`stage(${knownStageTrack})`);
          cSubtype = knownStageTrack === 'experienced'
            ? 'C-stage-higher'
            : knownStageTrack === 'internship'
              ? 'C-stage-lower'
              : 'C-stage-unproven';
        } else if (!regionOk) {
          fails.push('region');
          cSubtype = 'C-region';
        } else {
          cSubtype = 'C-uncertain-or-conflict';
        }
        reason = `gold 规则重算失败：${fails.join(' ')}`;
      }

      const sameDirection = item.execution.directions.includes(job.direction || '');
      const crossFamily = goldRole !== family;
      const stageFailure = category === 'C' && !(entry ? entry.stage_match : stageOk);
      const stageTrack = entry?.stage_track || classifyJobTrack(job);

      return {
        position: index + 1,
        id: Number(job.id),
        title: job.title,
        company: job.company,
        region: job.region,
        direction: job.direction,
        job_type: job.job_type,
        experience_min_years: job.experience_min_years,
        created_at: job.created_at,
        category,
        c_subtype: cSubtype,
        reason,
        in_gold: effectiveGoldIds.has(Number(job.id)),
        review_verdict: entry?.verdict ?? null,
        gold_role_family: goldRole,
        gold_role_subfamily: subfamily,
        role_ok: entry ? entry.role_match : roleOk,
        stage_ok: entry ? entry.stage_match : stageOk,
        region_ok: entry ? entry.region_match : regionOk,
        stage_track: stageTrack,
        recency_rank: recencyRank,
        in_universe_window: recencyRank !== null ? recencyRank <= (goldProfile?.universe?.window_size || 1200) : null,
        same_direction: sameDirection,
        cross_family: crossFamily,
        v2_gate_blocked: evaluation.gate.blocked,
        v2_gate_code: evaluation.gate.code,
        v2_track: trackOf(job),
        v2_role_family: roleFamilyOfTitle(job.title),
        v2_role_relation: evaluation.roleRelation,
        v2_tier: evaluation.tier,
        v2_score: evaluation.score,
        v2_rank_score: evaluation.rankScore,
        v2_age_days: evaluation.ageDays,
        selection_gate: selectionGate,
        rank_score: job.rank_score,
      };
    });

    const count = (predicate: (row: (typeof rows)[number]) => boolean) => rows.filter(predicate).length;
    const categoryCounts: CategoryCounts = {
      A: count((row) => row.category === 'A'),
      B: count((row) => row.category === 'B'),
      C: count((row) => row.category === 'C'),
      D: count((row) => row.category === 'D'),
    };
    const nonGold = rows.filter((row) => row.category !== 'A');
    const cRows = rows.filter((row) => row.category === 'C');
    const recencyRanks = rows.map((row) => row.recency_rank).filter((value): value is number => value !== null);
    const missingRecency = rows.length - recencyRanks.length;
    const goldRanks = (goldProfile?.gold || [])
      .map((row) => row.recency_rank)
      .filter((value): value is number => typeof value === 'number');
    const bRanks = rows.filter((row) => row.category === 'B')
      .map((row) => row.recency_rank)
      .filter((value): value is number => value !== null);
    const missingReview = rows.filter((row) => row.review_verdict === null).length;
    const universeNewest = goldProfile?.universe?.newest_created_at || null;
    const newestGoldCreatedAt = (goldProfile?.gold || [])
      .map((row) => row.created_at)
      .filter((value): value is string => typeof value === 'string')
      .sort()
      .pop() || null;
    const createdAfter = (iso: string | null, pivot: string | null): boolean => {
      if (!iso || !pivot) return false;
      return Date.parse(iso) > Date.parse(pivot);
    };
    const bRows = rows.filter((row) => row.category === 'B');
    const subtypeCounts: Record<string, number> = {};
    for (const row of cRows) {
      const key = row.c_subtype || 'C-other';
      subtypeCounts[key] = (subtypeCounts[key] || 0) + 1;
    }

    const createdAfterNewestGold = rows.filter((row) => createdAfter(row.created_at, newestGoldCreatedAt)).length;

    const summary: EvalProfileSummary = {
      id: item.id,
      label: item.label,
      top_count: rows.length,
      gold_total: effectiveGoldIds.size,
      recall_at_top: effectiveGoldIds.size > 0 ? categoryCounts.A / effectiveGoldIds.size : null,
      rule_pass_precision_at_top: rows.length > 0 ? (categoryCounts.A + categoryCounts.B) / rows.length : null,
      category_counts: categoryCounts,
      category_share: Object.fromEntries(
        Object.entries(categoryCounts).map(([key, value]) => [key, rows.length > 0 ? value / rows.length : 0]),
      ),
      c_subtypes: subtypeCounts,
      top_recency_rank: { ...distribution(recencyRanks), missing: missingRecency },
      gold_recency_rank: distribution(goldRanks),
      b_recency_rank: { ...distribution(bRanks), missing: bRows.filter((row) => row.recency_rank === null).length },
      newest_gold_created_at: newestGoldCreatedAt,
      created_after_newest_gold: createdAfterNewestGold,
      vintage: {
        gold_universe_newest_created_at: universeNewest,
        newest_gold_created_at: newestGoldCreatedAt,
        top_created_after_gold_universe_newest: rows.filter((row) => createdAfter(row.created_at, universeNewest)).length,
        top_created_after_newest_gold: createdAfterNewestGold,
        top_not_in_review_queue: missingReview,
        top_in_review_queue_with_rank: recencyRanks.length,
        b_from_frozen_universe_cap_excluded: bRows.filter((row) => row.review_verdict === 'gold').length,
        b_created_after_gold_universe_newest: bRows.filter((row) => createdAfter(row.created_at, universeNewest)).length,
        b_created_after_newest_gold: bRows.filter((row) => createdAfter(row.created_at, newestGoldCreatedAt)).length,
      },
      non_gold: {
        total: nonGold.length,
        same_direction: nonGold.filter((row) => row.same_direction).length,
        cross_family: nonGold.filter((row) => row.cross_family).length,
        c_role_failure: cRows.filter((row) => !row.role_ok).length,
        c_stage_failure: cRows.filter((row) => row.role_ok && !row.stage_ok).length,
        c_region_failure: cRows.filter((row) => row.role_ok && row.stage_ok && !row.region_ok).length,
        c_stage_higher: cRows.filter((row) => row.role_ok && !row.stage_ok && row.stage_track === 'experienced').length,
        c_stage_lower: cRows.filter((row) => row.role_ok && !row.stage_ok && row.stage_track === 'internship').length,
      },
      missing_review_queue: missingReview,
      d_rows: rows.filter((row) => row.category === 'D'),
    };

    results.push({ id: item.id, label: item.label, top, summary, rows });
  }

  return results;
}
