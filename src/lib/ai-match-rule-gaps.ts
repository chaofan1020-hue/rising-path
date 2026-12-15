/**
 * Hard-condition rule gaps found by the R-1d Top-30 audit (R-1e).
 *
 * The v2 gate set decided whether a posting was *permitted* to appear in a
 * shortlist. It did not check whether the posting's role family / software
 * sub-family, or its stage evidence, agreed with the searcher's target. Those
 * are hard conditions, so they belong in the gate — never in a soft score.
 *
 * The helpers below mirror the frozen annotation rules used to build and audit
 * the evaluation fixtures (`scripts/build-ai-match-eval-fixtures.ts` and
 * `scripts/audit-ai-match-top30.ts`): same role families, same engineering
 * sub-family order, same stage/entry evidence test. Keep them in sync with the
 * fixture builder when the annotation rules change.
 */

export type RuleGapRoleFamily =
  | 'product'
  | 'finance'
  | 'data'
  | 'engineering'
  | 'marketing'
  | 'consulting'
  | 'design'
  | 'operations'
  | 'sales'
  | 'research'
  | 'other';

/**
 * Role families read from the title only, ordered exactly like the frozen
 * annotation table: the earliest keyword match wins. `direction` never
 * participates (it is a dirty column and 53.9% of rows carry `Finance`).
 */
const ROLE_FAMILIES: Array<[RuleGapRoleFamily, RegExp]> = [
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

/** Software sub-family of `engineering` (title only, frozen order). */
const SOFTWARE_TITLE = /\b(software|sde|swe|developer|programmer|backend|back-end|frontend|front-end|full[ -]?stack|devops|site reliability|\bsre\b|platform engineer|cloud (?:engineer|architect)|forward[ -]deployed|api engineer|microservices|mobile engineer|ios|android|embedded|firmware|security engineer|security operations|detection and response|qa engineer|sdet|test automation)\b|软件|开发|后端|前端/i;
const HARDWARE_TITLE = /\b(electrical|electronic|\brf\b|radio[ -]?frequency|fpga|asic|silicon|physical design|analog|mixed[- ]signal|power electronics|avionics|\bradar\b|mission systems|mechanical|hardware|thermal|\bpcb\b|circuit|semiconductor|device engineer|process engineer|manufacturing engineer|field engineer|field service|controls? engineer|instrumentation|structural|\bcivil\b|chemical|industrial engineer|mechatronics?|optical|photonic)\b|电气|电子|射频|硬件|机械|结构/i;
const NON_ENGINEERING_TITLE = /\b(support|technician|lift\s*(?:&|and)\s*transport|liaison|purchasing|procurement|buyer|recruiter|administrative|coordinator)\b|支持|技术支持/i;

export const HARD_SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|director|head|vp|chief|lead)\b|高级|资深|总监|负责人|主管/i;
export const ENTRY_EVIDENCE = /\b(intern|internship|co-?op|new grad(?:uate)?|graduate|entry[- ]?level|junior|analyst|associate|engineer i|analyst i|trainee)\b|实习|校招|应届|初级|管培/i;
export const INTERN_TITLE = /\b(intern|internship|co-?op|summer associate|summer analyst|summer internship|working student|praktikum|werkstudent)\b|实习|暑期/i;
export const GRAD_PROGRAM_TITLE = /\b(new grad|graduate program|campus program)\b|校园招聘|校招/i;
export const MANAGER_TITLE = /\bmanager\b|经理/i;

/**
 * Statements that state a *hard* minimum in free text. The structured
 * `experience_min_years` column is frequently lower than the JD body (the
 * fixture builder moves those rows to `uncertain` instead of gold), so the
 * hard gate must read both and keep the higher bar.
 */
const MIN_YEARS_PATTERNS: RegExp[] = [
  /(\d+(?:\.\d+)?)\s*\+\s*(?:years?|yrs?)/i,
  /(\d+(?:\.\d+)?)\s*(?:or more|or greater|or above)\s*(?:years?|yrs?)/i,
  /at least\s+(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i,
  /minimum\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(?:years?|yrs?)/i,
  // Approximate bars ("~5 years", "around 3 years") are also requirements;
  // a range ("3-5 years") is not matched here.
  /(?:~|approximately|approx\.?|around)\s*(\d+(?:\.\d+)?)\s*(?:\+)?\s*(?:years?|yrs?)/i,
];

/** Free-text experience bar, matching the frozen gold annotation rule. */
const EXPERIENCE_TEXT_PATTERN = /(\d+(?:\.\d+)?)\s*(?:\+)?\s*(?:years?|yrs?|年)/i;

/**
 * Minimum years used by the stage rule. This mirrors the frozen gold
 * annotation exactly: the structured column wins when present, otherwise the
 * first "N years" in `experience_text`. A range such as "1-3 years" therefore
 * yields 1, not its upper bound.
 */
export function stageMinimumYears(job: {
  experience_min_years?: number | null;
  experience_text?: string | null;
}): number | null {
  const stored = Number(job.experience_min_years);
  if (job.experience_min_years !== null && job.experience_min_years !== undefined
    && Number.isFinite(stored) && stored >= 0) {
    return stored;
  }
  const experienceText = typeof job.experience_text === 'string' ? job.experience_text : '';
  if (!experienceText) return null;
  const match = experienceText.match(EXPERIENCE_TEXT_PATTERN);
  return match ? Number(match[1]) : null;
}

/**
 * Hard years bar from explicit "N+ years / N or more years / at least N years
 * / minimum N years" statements. A range ("3-5 years") and a bare "N years"
 * in a JD body are *not* hard bars: the former is not a floor, and the latter
 * can be "founded 10 years ago". The fixture builder uses the same four
 * patterns to move conflicting rows to `uncertain`.
 *
 * `experience_text` is included because the snapshot truncates JD bodies while
 * retaining the structured experience summary.
 */
export function jdMinimumYears(job: {
  experience_min_years?: number | null;
  experience_text?: string | null;
  description?: string | null;
  requirements?: string | null;
}): number | null {
  const values: number[] = [];
  for (const field of [job.experience_text, job.description, job.requirements]) {
    if (typeof field !== 'string' || !field) continue;
    for (const pattern of MIN_YEARS_PATTERNS) {
      const global = new RegExp(pattern.source, 'gi');
      let match = global.exec(field);
      while (match) {
        const value = Number(match[1]);
        if (Number.isFinite(value) && value >= 0) values.push(value);
        match = global.exec(field);
      }
    }
  }
  return values.length > 0 ? Math.max(...values) : null;
}

export function goldRoleFamilyOfTitle(title?: string | null): RuleGapRoleFamily {
  const text = String(title || '');
  let best: RuleGapRoleFamily = 'other';
  let bestIndex = Number.POSITIVE_INFINITY;
  for (const [family, pattern] of ROLE_FAMILIES) {
    const match = pattern.exec(text);
    if (!match || typeof match.index !== 'number') continue;
    if (match.index < bestIndex) {
      bestIndex = match.index;
      best = family;
    }
  }
  return best;
}

export function engineeringSubfamilyOfTitle(title?: string | null): 'software' | 'hardware' | 'support' | 'other' {
  const text = String(title || '');
  if (HARDWARE_TITLE.test(text)) return 'hardware';
  if (NON_ENGINEERING_TITLE.test(text)) return 'support';
  if (SOFTWARE_TITLE.test(text)) return 'software';
  return 'other';
}

/** Families named by the searcher's target roles (unknown roles are ignored). */
export function targetRoleFamilies(targetRoles?: string[] | null): Set<RuleGapRoleFamily> {
  const families = new Set<RuleGapRoleFamily>();
  for (const role of targetRoles || []) {
    const family = goldRoleFamilyOfTitle(role);
    if (family !== 'other') families.add(family);
  }
  return families;
}

/** True when the searcher targets software engineering specifically. */
export function targetsSoftwareEngineering(targetRoles?: string[] | null): boolean {
  return (targetRoles || []).some((role) => (
    goldRoleFamilyOfTitle(role) === 'engineering'
    && engineeringSubfamilyOfTitle(role) === 'software'
  ));
}

/**
 * Role-family hard condition. A posting in a different family never enters the
 * shortlist; an engineering target that names software rejects hardware /
 * electrical / mechanical / support engineering and unclassified engineering.
 */
export function roleFamilyGap(
  job: { title?: string | null },
  targetRoles?: string[] | null,
): 'role' | null {
  const families = targetRoleFamilies(targetRoles);
  if (families.size === 0) return null;
  const jobFamily = goldRoleFamilyOfTitle(job.title);
  if (jobFamily === 'other' || !families.has(jobFamily)) return 'role';
  if (jobFamily === 'engineering' && families.has('engineering') && targetsSoftwareEngineering(targetRoles)) {
    if (engineeringSubfamilyOfTitle(job.title) !== 'software') return 'role';
  }
  return null;
}

export interface StageGapJob {
  title?: string | null;
  job_type?: string | null;
  audience?: string | null;
}

export interface StageGapInput {
  /** Resolved minimum years (structured column first, then posting text). */
  minimumYears: number | null;
  track: 'internship' | 'campus' | 'experienced' | 'unknown';
}

/**
 * Stage hard condition, mirroring the frozen annotation rule:
 *   - an internship never matches a non-internship search;
 *   - a new-grad (careerStage `senior`) search requires entry evidence, a
 *     minimum of at most one year, or a campus job type;
 *   - a 1-3 year (`experienced`) search rejects senior/manager-when-unknown
 *     titles, grad programs and minimums outside 0.5..3 years.
 */
export function stageGap(
  job: StageGapJob,
  careerStage: string | null | undefined,
  input: StageGapInput,
): 'stage' | null {
  if (!careerStage) return null;
  const title = String(job.title || '');
  if (input.track === 'internship') return 'stage';
  if (INTERN_TITLE.test(title)) return 'stage';

  if (careerStage === 'senior') {
    if (HARD_SENIOR_TITLE.test(title)) return 'stage';
    if (input.track === 'experienced') return 'stage';
    const entryText = `${title} ${String(job.job_type || '')} ${String(job.audience || '')}`;
    const entry = ENTRY_EVIDENCE.test(entryText);
    const campusType = String(job.job_type || '').trim() === '校招';
    if (entry || campusType || (input.minimumYears !== null && input.minimumYears <= 1)) return null;
    return 'stage';
  }

  if (HARD_SENIOR_TITLE.test(title)) return 'stage';
  if (GRAD_PROGRAM_TITLE.test(title)) return 'stage';
  if (input.minimumYears === null) {
    return MANAGER_TITLE.test(title) ? 'stage' : null;
  }
  return input.minimumYears >= 0.5 && input.minimumYears <= 3 ? null : 'stage';
}
