/**
 * Canonical employment-kind vocabulary (T1, 2026-12-08).
 *
 * One list, one formatter and one raw-value normalizer for the whole app. The
 * six codes are what `job_employment_kind()` returns, what `?kind=` accepts and
 * what the filter panel offers. The legacy `job_type` column is only an input
 * spelling: it is folded into these codes and never compared with them directly.
 *
 * The storage codes stay Chinese because migration 0173 already shipped them and
 * `/api/jobs/facets` exposes `employment_kind='实习'`; renaming the stored values
 * would be a separate, data-rewriting change. `label_en` lives in i18n so the
 * English UI never renders the stored value.
 *
 * The mapping below is the TypeScript mirror of the SQL seed in
 * `supabase/migrations/0181_job_taxonomy.sql`. SQL remains authoritative for
 * filtering/writes; this mirror is what the read path uses to label a row before
 * the backfill has filled `jobs_v3.employment_kind`.
 */

export const EMPLOYMENT_KIND_CODES = ['实习', '校招', '社招', '兼职', '合同', 'unknown'] as const;

export type EmploymentKindCode = (typeof EMPLOYMENT_KIND_CODES)[number];

export const EMPLOYMENT_KIND_LABEL_KEYS: Record<EmploymentKindCode, string> = {
  实习: 'jobs.enum.internship',
  校招: 'jobs.enum.newGrad',
  社招: 'jobs.enum.experienced',
  兼职: 'jobs.enum.partTime',
  合同: 'jobs.enum.contract',
  unknown: 'jobs.enum.notSpecified',
};

/**
 * Lower-case, trim and collapse internal whitespace so `Full  Time` and
 * `full time` are the same vocabulary key. Underscores/hyphens are kept because
 * `FULL_TIME`, `full-time` and `full time` are three spellings seen in the
 * catalogue and all three must land on the same code.
 */
export function jobTaxonomyKey(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const EXACT_MAPPING: Record<string, EmploymentKindCode> = {
  // Internship
  实习: '实习',
  intern: '实习',
  interns: '实习',
  internship: '实习',
  internships: '实习',
  'co-op': '实习',
  'co op': '实习',
  coop: '实习',
  trainee: '实习',
  apprentice: '实习',
  'working student': '实习',
  'summer analyst': '实习',
  'summer associate': '实习',
  placement: '实习',
  werkstudent: '实习',
  werkstudentin: '实习',
  praktikum: '实习',
  praktikant: '实习',
  praktikantin: '实习',
  pflichtpraktikum: '实习',
  ausbildung: '实习',
  'duales studium': '实习',
  stage: '实习',
  stagiaire: '实习',
  alternance: '实习',
  alternant: '实习',
  alternante: '实习',
  apprentissage: '实习',
  apprenti: '实习',
  apprenticeship: '实习',
  'off-cycle intern': '实习',
  'winter intern': '实习',
  'インターン': '实习',
  'インターンシップ': '实习',
  '인턴': '实习',
  '實習': '实习',
  '實習生': '实习',

  // New grad / campus
  校招: '校招',
  '校园招聘': '校招',
  campus: '校招',
  'campus hire': '校招',
  'new grad': '校招',
  'new graduate': '校招',
  newgraduate: '校招',
  graduate: '校招',
  'graduate program': '校招',
  'graduate programme': '校招',
  'graduate scheme': '校招',
  'university grad': '校招',
  'entry level': '校招',
  'entry-level': '校招',
  'entry_level': '校招',
  'early career': '校招',
  traineeprogramm: '校招',
  berufseinsteiger: '校招',
  '新卒': '校招',
  '第二新卒': '校招',
  '신입': '校招',
  '應屆': '校招',

  // Experienced / full time
  社招: '社招',
  experienced: '社招',
  'experienced hire': '社招',
  professional: '社招',
  'full time': '社招',
  'full-time': '社招',
  full_time: '社招',
  fulltime: '社招',
  ft: '社招',
  fte: '社招',
  regular: '社招',
  'regular employee': '社招',
  permanent: '社招',
  indefinite: '社招',
  employee: '社招',
  'full time employee': '社招',

  // Part time
  兼职: '兼职',
  'part time': '兼职',
  'part-time': '兼职',
  part_time: '兼职',
  parttime: '兼职',
  teilzeit: '兼职',
  casual: '兼职',

  // Contract
  合同: '合同',
  外包: '合同',
  contract: '合同',
  contractor: '合同',
  contracting: '合同',
  temporary: '合同',
  temp: '合同',
  locum: '合同',
  freelance: '合同',
  consultant: '合同',
  agency: '合同',
  '1099': '合同',
  prn: '合同',
  seasonal: '合同',
  'fixed term': '合同',
  'fixed-term': '合同',
  fixed_term: '合同',

  // Explicit unknowns (still a real answer, not a missing one)
  未知: 'unknown',
  '未注明': 'unknown',
  unknown: 'unknown',
  'not specified': 'unknown',
  'n/a': 'unknown',
  na: 'unknown',
  other: 'unknown',
};

const PART_TIME = /part[ _-]?time|teilzeit/;
const CONTRACT = /contract|temporar|locum|freelance|1099|prn|seasonal|fixed[ _-]?term/;
const INTERN = /intern|trainee|apprentice|working student|co[ _-]?op|werkstudent|praktik|ausbildung|duales studium|stagiaire|alternan|apprenti|インターン|인턴|實習/;
const NEW_GRAD = /new[ _-]?grad|graduate|campus|entry[ _-]?level|early career|traineeprogramm|berufseinsteiger|新卒|신입|應屆/;
const FULL_TIME = /full[ _-]?time/;

/**
 * Fold one raw upstream spelling into a canonical code.
 *
 * Returns `null` for empty/junk values (the feed leaks UI labels such as
 * "Remote Work Available: No"); that lets the card omit the chip instead of
 * printing "Not specified" on a third of the catalogue.
 */
export function normalizeEmploymentKind(raw: string | null | undefined): EmploymentKindCode | null {
  const key = jobTaxonomyKey(raw);
  if (!key) return null;
  const exact = EXACT_MAPPING[key];
  if (exact) return exact;
  if (INTERN.test(key)) return '实习';
  if (PART_TIME.test(key)) return '兼职';
  if (CONTRACT.test(key)) return '合同';
  if (NEW_GRAD.test(key)) return '校招';
  if (FULL_TIME.test(key)) return '社招';
  return null;
}

/**
 * Canonical code from any of the stored spellings, in priority order. The DB
 * value wins when present; `job_type` is the legacy fallback.
 */
export function resolveEmploymentKind(
  ...values: Array<string | null | undefined>
): EmploymentKindCode | null {
  for (const value of values) {
    const code = normalizeEmploymentKind(value);
    if (code) return code;
  }
  return null;
}

/** Cards and detail headers hide `unknown`: there is nothing to tell the user. */
export function resolveEmploymentKindForDisplay(
  ...values: Array<string | null | undefined>
): EmploymentKindCode | null {
  const code = resolveEmploymentKind(...values);
  return code === 'unknown' ? null : code;
}

/**
 * The single label formatter used by both the list card and the detail page.
 * `unknown` is a valid filter option, so it is formatted here too; callers that
 * do not want to show it pass the display resolver instead.
 */
export function formatEmploymentKind(
  code: EmploymentKindCode | string | null | undefined,
  t: (key: string) => string,
): string | null {
  if (!code) return null;
  const key = EMPLOYMENT_KIND_LABEL_KEYS[code as EmploymentKindCode];
  return key ? t(key) : null;
}

// ------------------------------------------------------------------ U6-3 title-based early-career promotion

const TITLE_INTERN_EXCLUDE_RE =
  /\b(?:director|manager|head|vp|vice\s+president|lead|coordinator|recruiter|advisor)\s+(?:of\s+)?(?:intern(?:ship)?s?|campus|early\s+career|university|graduate\s+program|apprentice(?:ship)?)\b|\b(?:stage\s+(?:manager|hand|crew|tech|lighting|sound|design|production)|on[- ]stage|backstage|late[- ]stage|early[- ]stage|mid[- ]stage|multi[- ]stage|two[- ]stage|all[- ]stages|staging)\b/i;

const TITLE_INTERN_STRONG_RE =
  /\b(?:werkstudent(?:in)?|praktikum|praktikant(?:in)?|pflichtpraktikum|abschlussarbeit|bachelorarbeit|masterarbeit|duales\s+studium|ausbildung|stagiaire|alternance|alternant(?:e)?|apprentissage|apprenti(?:e)?|contrat\s+d['’]apprentissage|contrat\s+de\s+professionnalisation|intern(?:ship)?|co-?op|working\s+student|summer\s+(?:analyst|associate|intern)|winter\s+intern|fall\s+intern|spring\s+intern|off[- ]cycle\s+intern|placement\s+student|industrial\s+placement|apprentice(?:ship)?)\b|(?:^|[\s(\-\/])stage(?:\s+(?:de\s+fin|ing[ée]nieur|d[ée]veloppeur|analyste|marketing|finance|data|rh|juridique|commercial|audit|conseil|\d+\s*mois|h\/f|f\/h|m\/f)|\s*[-–—:]|\s*\(h\/f\))|インターン|인턴|實習生?|实习生?/i;

const TITLE_NEW_GRAD_EXCLUDE_RE =
  /\b(?:senior|sr\.?|principal|staff|director|vp|vice\s+president|chief|head\s+of|postgraduate|undergraduate|graduate\s+(?:school|studies|admissions|coordinator|advisor|director|recruiter|manager|faculty))\b/i;

const TITLE_NEW_GRAD_STRONG_RE =
  /\b(?:new\s+grad(?:uate)?|campus\s+hire|university\s+grad(?:uate)?|early\s+career|entry[- ]level|graduate\s+(?:program(?:me)?|scheme|engineer|analyst|developer|consultant|trainee|associate|software|data|scientist|accountant|auditor|architect|nurse|pharmacist|rotational|role|opportunity|track|cohort)|rotational\s+(?:program(?:me)?|analyst|engineer|associate)|traineeprogramm|berufseinsteiger(?:in)?)\b|新卒|第二新卒|신입|應屆|应届|校招/i;

/**
 * Deterministic title-only early-career classifier (Stage U6-3).
 * Rescues multilingual internships (`Werkstudent`, `Praktikum`, `Ausbildung`,
 * `Stage`, `Alternance`, `Apprentissage`, `インターン`, `인턴`, `Co-op`) and
 * new-grad / graduate-scheme roles whose ATS feed only reported `Full-time` or `unknown`.
 */
export function inferEarlyCareerKindFromTitle(
  title: string | null | undefined,
): '实习' | '校招' | null {
  const s = (title ?? '').trim();
  if (!s) return null;
  if (!TITLE_INTERN_EXCLUDE_RE.test(s) && TITLE_INTERN_STRONG_RE.test(s)) {
    return '实习';
  }
  if (!TITLE_NEW_GRAD_EXCLUDE_RE.test(s) && TITLE_NEW_GRAD_STRONG_RE.test(s)) {
    return '校招';
  }
  return null;
}
