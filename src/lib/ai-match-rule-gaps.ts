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
  ['finance', /\b(finance|financial|investment bank(?:ing)?|investment|banking|banker|\bibd\b|\bm&a\b|private equity|hedge fund|quant|quantitative|risk analyst|risk management|risk framework|risk reporting|risk officer|credit|equity|equities|trading(?!\s+(?:desk\s+operations\s+engineer|systems?\s+support|platform\s+engineer|infrastructure\s+engineer)\b)|trader|portfolio|wealth|asset management|capital markets|securities|lending|audit|accounting|treasury|actuarial|underwriting|insurance|fund|reconciliation|sanctions|money laundering|\baml\b|\bkyc\b|compliance|tax|\bvat\b|financial crimes|high net worth|transaction services)\b|金融|投行|量化|风控|审计|会计|财务/i],
  ['data', /\b(data(?!\s+(?:cent(?:er|re)s?|curation|entry|annotat\w*|label\w*)\b)|analytics|data science|business analyst|business intelligence|machine learning|ml engineer|statistician)\b|数据|机器学习|算法/i],
  ['engineering', /\b(software|engineer|engineering|developer|\bsde\b|\bswe\b|backend|back-end|frontend|front-end|full[ -]?stack|devops|platform|infrastructure|site reliability|\bsre\b|architect)\b|软件|开发|工程师|架构|工程/i],
  ['marketing', /\b(marketing|growth|brand|content|social media|\bseo\b|demand generation|communications?)\b|市场|营销|品牌|增长/i],
  ['consulting', /\b(consultant|consulting|strategy)\b|咨询|战略/i],
  ['design', /\b(designer|design|\bux\b|\bui\b|user experience)\b|设计/i],
  ['operations', /\b(operations|supply chain|program manager|project manager)\b|运营|供应链/i],
  ['sales', /\b(sales|business development|new business|account executive|account manager)\b|销售|商务/i],
  ['research', /\b(research scientist|researcher|research engineer|applied scientist)\b|研究/i],
];

/** Software sub-family of `engineering` (title only, frozen order). */
const SOFTWARE_TITLE = /\b(software|sde|swe|developer|programmer|backend|back-end|frontend|front-end|full[ -]?stack|devops|site reliability|\bsre\b|platform engineer|cloud (?:engineer|architect)|forward[ -]deployed|api engineer|microservices|mobile engineer|ios|android|embedded|firmware|security engineer|security operations|detection and response|qa engineer|sdet|test automation)\b|软件|开发|后端|前端/i;
const HARDWARE_TITLE = /\b(electrical|electronic|\brf\b|radio[ -]?frequency|fpga|asic|silicon|physical design|analog|mixed[- ]signal|power electronics|avionics|\bradar\b|mission systems|mechanical|hardware|thermal|\bpcb\b|circuit|semiconductor|device engineer|process engineer|manufacturing engineer|field engineer|field service|controls? engineer|instrumentation|structural|\bcivil\b|chemical|industrial engineer|mechatronics?|optical|photonic)\b|电气|电子|射频|硬件|机械|结构/i;
const NON_ENGINEERING_TITLE = /\b(support|technician|lift\s*(?:&|and)\s*transport|liaison|purchasing|procurement|buyer|recruiter|administrative|coordinator)\b|支持|技术支持/i;

export const HARD_SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|director|head|vp|avp|svp|evp|vice president|managing director|executive director|chief|lead)\b|高级|资深|总监|负责人|主管/i;
export const ENTRY_EVIDENCE = /\b(intern|internship|co-?op|new grad(?:uate)?|graduate|entry[- ]?level|junior|analyst|associate|engineer i|analyst i|trainee)\b|实习|校招|应届|初级|管培/i;
export const INTERN_TITLE = /\b(intern|internship|co-?op|summer associate|summer analyst|summer internship|working student|praktikum|werkstudent|summer\s+20\d{2}(?=.*\b\d+\s*months?\b))\b|实习|暑期/i;
export const GRAD_PROGRAM_TITLE = /\b(new grad|graduate program|campus program)\b|校园招聘|校招/i;
export const MANAGER_TITLE = /\bmanager\b|经理/i;
export const PHD_ONLY_TITLE = /\b(ph\.?d\.?|doctoral|postdoc(?:toral)?)\b|博士(?!\s*(?:前期|課程前期))/i;
const PHD_TITLE_LOWER_DEGREE_ALT =
  /\b(bachelor'?s?|master'?s?|b\.?s\.?c?\.?|m\.?s\.?c?\.?|b\.a\.|m\.a\.|mba|m\.?eng|b\.?eng|undergrad\w*)\b|本硕|本碩|硕博|碩博|本科|学士|學士|硕士|碩士|修士|석사|학사/i;

/**
 * True when a job title explicitly targets PhD/postdoctoral candidates WITHOUT
 * offering Master's or Bachelor's as an accepted alternative (e.g. "Senior AI
 * Engineer (Master / PhD)" or "ML Intern (BS/MS/PhD)" returns `false`).
 */
export function isStrictPhdOnlyTitle(title: string): boolean {
  return PHD_ONLY_TITLE.test(title) && !PHD_TITLE_LOWER_DEGREE_ALT.test(title);
}

/**
 * Non-target corporate side-tracks caught by the R-1g blind cross-audit
 * (bootcamp instructors, freelance AI trainers, admin assistants, IT support,
 * data-center facilities, data curation/labeling, sportsbook betting, part-time
 * roles, clinical study coordinators). Ignored when the searcher's own
 * targetRoles explicitly asks for that category.
 */
export const NON_TARGET_ROLE_TITLE = /\b(instructor|lecturer|adjunct|tutor|teacher|training specialist|ai trainer|data trainer|freelance|part[- ]?time|administrative business partner|administrative assistant|executive assistant|receptionist|event volunteer|volunteer|systems? support|technical support|desktop support|it support|data cent(?:er|re)|data curation|data collection\s+operator|study coordinator|sportsbook)\b/i;

const CLEARANCE_TITLE_PATTERN = /(?<!\bno\s)(?<!\bwithout\s)\b(clearance required|security clearance|top secret|ts\/sci|secret clearance|u\.?s\.?\s+citizens?\s+only)\b/i;
const CLEARANCE_BODY_PATTERN = /\b(active\s+(?:u\.?s\.?\s+)?(?:security|secret|top secret|ts\/sci)\s+clearance|must\s+(?:hold|possess|obtain|be eligible for)\s+(?:an?\s+)?(?:active\s+)?(?:u\.?s\.?\s+)?(?:security|secret|top secret|ts\/sci)\s+clearance|(?<!\bno\s)(?<!\bwithout\s)clearance\s+required|u\.?s\.?\s+citizenship\s+(?:is\s+)?required|u\.?s\.?\s+citizens?\s+only)\b/i;

/** True when the posting explicitly requires a security clearance or US citizenship. */
export function requiresSecurityClearance(job: {
  title?: string | null;
  description?: string | null;
  requirements?: string | null;
}): boolean {
  const title = String(job.title || '');
  if (title && CLEARANCE_TITLE_PATTERN.test(title)) return true;
  const body = `${job.description || ''}\n${job.requirements || ''}`.trim();
  if (!body) return false;
  return CLEARANCE_BODY_PATTERN.test(body.slice(0, 4000));
}

/**
 * Returns `true` if the resume lists a PhD/doctoral degree, `false` if education
 * is listed without any PhD, and `undefined` when education is absent/unknown.
 */
export function profileHasPhd(
  profile?: { education?: Array<{ degree?: string | null; major?: string | null }> | null } | null,
): boolean | undefined {
  const education = Array.isArray(profile?.education) ? profile.education : [];
  if (education.length === 0) return undefined;
  return education.some((entry) => PHD_ONLY_TITLE.test(`${entry?.degree || ''} ${entry?.major || ''}`));
}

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

export type DataSubfamily = 'analytics' | 'engineering' | 'science' | 'ml' | 'other';
export type FinanceSubfamily = 'ib_corporate' | 'quant' | 'compliance_risk' | 'accounting_audit' | 'other';

const DATA_ML_TITLE = /\b(machine learning|ml engineer|deep learning|nlp engineer|computer vision|ai engineer)\b|机器学习|算法工程师/i;
const DATA_ENGINEERING_TITLE = /\b(data engineer|analytics engineer|data developer|data architect|data modell?er|data modelling|data lineage|data governance|data migration|data platform|etl\b|warehouse engineer|bi engineer)\b|数据工程|数据开发|数据架构/i;
const DATA_SCIENCE_TITLE = /\b(data scientist|data science|statistician|applied scientist|decision scientist)\b|数据科学/i;
const DATA_ANALYTICS_TITLE = /\b(data analyst|business analyst|bi analyst|business intelligence|product analyst|marketing analyst|commercial analyst|reporting analyst|insights analyst|analytics analyst|data analytics)\b|数据分析|商业分析|业务分析/i;

const FINANCE_QUANT_TITLE = /\b(quant|quantitative|algo\s+quant|algorithmic\s+trad\w*|systematic\s+(?:credit\s+)?trader)\b|量化/i;
const FINANCE_COMPLIANCE_RISK_TITLE = /\b(compliance|financial crime|anti[- ]?money laundering|\baml\b|\bkyc\b|sanctions|regulatory reporting|risk analyst|risk\s*(?:&|and)\s*compliance|risk officer|operational risk|credit risk)\b|合规|反洗钱|风控/i;
const FINANCE_ACCOUNTING_AUDIT_TITLE = /\b(accounting|accountant|audit|auditor|tax|\bvat\b|bookkeep\w*|payroll|accounts payable|accounts receivable)\b|审计|会计|税务/i;
const FINANCE_IB_CORPORATE_TITLE = /\b(investment bank\w*|\bibd\b|\bm&a\b|private equity|venture capital|financial analyst|finance analyst|corporate finance|fp&a|treasury|markets? analyst|capital markets|equity research|equities|wealth management|asset management|portfolio|credit strategy|trading operations|trading services|valuation|structured finance)\b|投行|财务分析|金融分析|资产管理|私募|基金/i;

export function dataSubfamilyOfTitle(title?: string | null): DataSubfamily {
  const text = String(title || '');
  if (DATA_ML_TITLE.test(text)) return 'ml';
  if (DATA_ENGINEERING_TITLE.test(text)) return 'engineering';
  if (DATA_SCIENCE_TITLE.test(text)) return 'science';
  if (DATA_ANALYTICS_TITLE.test(text)) return 'analytics';
  return 'other';
}

export function financeSubfamilyOfTitle(title?: string | null): FinanceSubfamily {
  const text = String(title || '');
  if (FINANCE_QUANT_TITLE.test(text)) return 'quant';
  if (FINANCE_COMPLIANCE_RISK_TITLE.test(text)) return 'compliance_risk';
  if (FINANCE_ACCOUNTING_AUDIT_TITLE.test(text)) return 'accounting_audit';
  if (FINANCE_IB_CORPORATE_TITLE.test(text)) return 'ib_corporate';
  return 'other';
}

function targetDataSubfamilies(targetRoles?: string[] | null): Set<DataSubfamily> {
  const set = new Set<DataSubfamily>();
  for (const role of targetRoles || []) {
    if (goldRoleFamilyOfTitle(role) !== 'data') continue;
    const sub = dataSubfamilyOfTitle(role);
    if (sub !== 'other') set.add(sub);
  }
  return set;
}

function targetFinanceSubfamilies(targetRoles?: string[] | null): Set<FinanceSubfamily> {
  const set = new Set<FinanceSubfamily>();
  for (const role of targetRoles || []) {
    if (goldRoleFamilyOfTitle(role) !== 'finance') continue;
    const sub = financeSubfamilyOfTitle(role);
    if (sub !== 'other') set.add(sub);
  }
  return set;
}

/**
 * Role-family hard condition. A posting in a different family never enters the
 * shortlist; an engineering target that names software rejects hardware /
 * electrical / mechanical / support engineering and unclassified engineering;
 * specific `data` (analytics vs engineering vs science vs ml) and `finance`
 * (ib_corporate vs quant vs compliance_risk vs accounting_audit) targets keep
 * their own hiring sub-family unless the searcher only named the umbrella word.
 */
export function roleFamilyGap(
  job: { title?: string | null },
  targetRoles?: string[] | null,
): 'role' | null {
  const families = targetRoleFamilies(targetRoles);
  if (families.size === 0) return null;
  const title = String(job.title || '');
  if (NON_TARGET_ROLE_TITLE.test(title)) {
    const userExplicitlyWants = (targetRoles || []).some((role) => NON_TARGET_ROLE_TITLE.test(String(role || '')));
    if (!userExplicitlyWants) return 'role';
  }
  const jobFamily = goldRoleFamilyOfTitle(title);
  if (jobFamily === 'other' || !families.has(jobFamily)) return 'role';
  if (jobFamily === 'engineering' && families.has('engineering') && targetsSoftwareEngineering(targetRoles)) {
    if (engineeringSubfamilyOfTitle(title) !== 'software') return 'role';
  }
  if (jobFamily === 'data' && families.has('data')) {
    const wantedSubs = targetDataSubfamilies(targetRoles);
    if (wantedSubs.size > 0) {
      const jobSub = dataSubfamilyOfTitle(title);
      if (jobSub === 'other' || !wantedSubs.has(jobSub)) return 'role';
    }
  }
  if (jobFamily === 'finance' && families.has('finance')) {
    const wantedSubs = targetFinanceSubfamilies(targetRoles);
    if (wantedSubs.size > 0) {
      const jobSub = financeSubfamilyOfTitle(title);
      if (jobSub === 'other' || !wantedSubs.has(jobSub)) return 'role';
    }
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
