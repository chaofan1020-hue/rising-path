/**
 * Zero-AI Single Source of Truth for Job Education Requirement Extraction (Stage U8-10).
 *
 * Solves the 8 systemic failure modes of naive regex-first degree matching:
 *   1. Minimum-accepted floor: "Bachelor's, Master's, or PhD", "BS/MS", and
 *      multi-bullet experience ladders ("Bachelor's + 6 yrs / Master's + 4 yrs / PhD + 2 yrs")
 *      resolve to the LOWEST accepted required degree (`bachelor`), never `phd`.
 *   2. Required vs Preferred separation: `preferred` sections and clauses marked
 *      "preferred / a plus / bonus / desired / 优先 / 尤佳 / 歓迎 / 우대" populate
 *      `education_preferred` instead of inflating `education_level`.
 *   3. Section isolation: `responsibilities`, `benefits` (tuition reimbursement),
 *      `physical`, company/university intros ("offering Bachelor's, MBA, Doctorate"),
 *      and team/mentoring lines ("collaborate with PhDs", "teach undergraduate courses")
 *      never leak into candidate requirements.
 *   4. Lexical false-positive immunity: "Scrum Master", "Master Technician",
 *      "Security Master", "Master the menu", "Integrated Master Schedule",
 *      "master plan", "MS Office", "100 ms", "Multiple Sclerosis (MS)", "BA"
 *      (Business Analyst), "MA" (Massachusetts), "LLM" (Large Language Model),
 *      and "JD" (Job Description) never trigger degree matches.
 *   5. Multilingual parity across all 4 target theaters: EN (US/UK/CA/AU/IE),
 *      ZH-CN & ZH-TW (`學士`/`碩士`/`大學`, `本硕`/`硕博`, `学历不限`), JA (`博士前期` -> master,
 *      `大卒`, `学歴不問`), KO (`학사`/`석사`/`박사`, `학력무관`), DE (`Studium`/`Hochschulabschluss`/
 *      `Promotion`), FR (`Bac+3`/`Bac+5`/`École d'ingénieur`/`Doctorat`).
 *   6. Clean `education_field` extraction without trailing experience/clause fragments.
 */

export type CanonicalEducationLevel =
  | 'high_school'
  | 'associate'
  | 'bachelor'
  | 'master'
  | 'phd';

export interface ExtractedJobEducation {
  /** Hard minimum required degree floor (lowest accepted degree). Undefined when no degree is required or only preferred. */
  education_level?: CanonicalEducationLevel;
  /** Higher degree explicitly mentioned as preferred / bonus / a plus. */
  education_preferred?: CanonicalEducationLevel;
  /** Clean academic major / discipline (e.g. "Computer Science", "Electrical Engineering"). */
  education_field?: string;
}

export interface ExtractJobEducationInput {
  title?: string | null;
  requirementsItems?: readonly string[];
  preferredItems?: readonly string[];
  /** Only inspected with strict candidate-qualification sentence gating when structured sections had no degree. */
  fullCleanText?: string | null;
}

const DEGREE_RANK: Record<CanonicalEducationLevel, number> = {
  high_school: 1,
  associate: 2,
  bachelor: 3,
  master: 4,
  phd: 5,
};

const RANK_TO_DEGREE: Record<number, CanonicalEducationLevel> = {
  1: 'high_school',
  2: 'associate',
  3: 'bachelor',
  4: 'master',
  5: 'phd',
};

const NO_DEGREE_REQUIRED_RE =
  /\b(?:no\s+(?:college\s+|university\s+|formal\s+|academic\s+)?degree\s+(?:is\s+)?(?:required|necessary|needed)|degree\s+(?:is\s+)?not\s+required|without\s+a\s+(?:college\s+|university\s+)?degree(?!\s*,?\s*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:additional\s+|more\s+)?years?))\b|(?:学历不限|學歷不限|學歷不拘|不限学历|不限學歷|学歴不問|학력\s*무관)/i;

// Sentences describing tuition perks, working alongside PhDs, teaching students, or university catalogs.
const NON_CANDIDATE_CONTEXT_RE =
  /\b(?:tuition\s+(?:reimbursement|assistance|support|waiver|coverage)|education(?:al)?\s+(?:reimbursement|stipend|allowance|budget)|student\s+loan\s+repayment|(?:collaborat\w+|work(?:ing)?\s+(?:closely\s+)?(?:with|alongside)|partner(?:ing)?\s+with|team\s+of|led\s+by|founded\s+by|co-?founded\s+by|built\s+by|mentor(?:ed|ing)?(?:\s+by)?|supervis(?:e|ed|ing)(?:\s+by)?|teach(?:ing)?|instruct(?:ing)?|lectur(?:e|ing))\b[^.;\n]{0,55}\b(?:ph\.?\s?d\.?s?|doctoral\s+(?:students?|candidates?|researchers?)|post-?doc\w*|master['’]?s?\s+students?|undergraduate\s+students?|graduate\s+students?)|(?:offers?|offering|delivers?)\s+[^.;\n]{0,60}\b(?:bachelors?|mbas?|mscs?|executive\s+education))\b/i;

// Strip non-degree collocations & undergraduate-GPA references before degree matching.
const NON_DEGREE_SCRUB_PATTERNS: readonly RegExp[] = [
  /\b(?:undergraduate|bachelor['’]?s?)\s+(?:gpa|grades?|transcripts?|coursework|academic\s+record)\b/gi,
  /\b(?:scrum|agile|kanban|lean)\s*[- ]?masters?\b/gi,
  /\bmasters?\s+(?:data|plan\w*|schedul\w*|services?\s+agreements?|agreements?|leases?|franchises?|records?|files?|lists?|branch(?:es)?|nodes?|keys?|class(?:es)?|minds?|black\s+belts?|technicians?|electricians?|plumbers?|mechanics?|carpenters?|craftsm[ae]n|mariners?|captains?|sergeants?|instructors?|train(?:ers?|ing)\b|builders?|operators?|controllers?|gardeners?|sommeliers?|brewers?|distillers?|chefs?|tournaments?)\b/gi,
  /\b(?:security|item|vendor|customer|material|product|account|client|asset|pricing|golden|reference|enterprise|system|project|program|integrated|digital|automation|production|station|harbou?r|web|post|quarter|toast|grand|head|task|game|guild|brew|pit|grill|dungeon)\s+masters?\b/gi,
  /\bmasters?\s+of\s+(?:multitasking|ceremonies|your\s+craft|the\s+craft|their\s+craft|none|all|disguise)\b/gi,
  /\b(?:to\s+master|ability\s+to\s+master|quickly\s+master|master\s+(?:new|the|complex|our|multiple|various|modern|all|every|key|core))\b/gi,
  /\bm\.?s\.?\s+(?:office|word|excel|powerpoint|outlook|access|project|visio|teams|sql|dynamics|windows|azure|exchange|sharepoint|dos|paint|suite|365)\b/gi,
  /\bmultiple\s+sclerosis\s*\(\s*m\.?s\.?\s*\)/gi,
  /\bmortgage\s+bankers\s+association\s*\(\s*mba\s*\)/gi,
  /\bbritish\s+standards?\s*\(\s*bs\s*\)|\bbs\s+\d{3,5}\b/gi,
  /\b\d+(?:\.\d+)?\s*ms\b/gi,
];

function scrubNonDegreeTerms(raw: string): string {
  let out = raw;
  for (const re of NON_DEGREE_SCRUB_PATTERNS) {
    out = out.replace(re, ' ');
  }
  return out;
}

const ACADEMIC_MAJOR_HEAD =
  '(?:computer|computing|electrical|electronics?|mechanical|chemical|civil|aerospace|aeronautical|industrial|biomedical|bioengineering|materials?|nuclear|environmental|structural|mechatronics?|robotics|optical|photonics?|petroleum|software|systems?|network|telecommunications?|data|statistics|statistical|biostatistics|mathematics|mathematical|applied|physics|chemistry|biochemistry|biology|biological|molecular|microbiology|genetics|neuroscience|pharmacology|pharmaceutical|pharmacy|nursing|public\\s+health|epidemiology|medicine|health(?:care)?|economics|econometrics|finance|financial|accounting|accountancy|actuarial|business|commerce|management|marketing|communications?|journalism|psychology|sociology|human\\s+resources|operations|supply\\s+chain|logistics|information|informatics|cyber\\s*security|security|artificial\\s+intelligence|machine\\s+learning|analytics|quantitative|architecture|design|graphic|ux|law|legal|political|international|education|linguistics|english|history|philosophy|arts|science|engineering|stem|a\\s+related|an?\\s+relevant|a\\s+quantitative|a\\s+technical|a\\s+scientific|a\\s+stem|an?\\s+engineering)';

const PHD_PATTERN = new RegExp(
  [
    '\\b(?:ph\\.?\\s?d\\.?|d\\.?phil\\.?|doctorate|doctoral\\s+(?:degree|candidate|program|level|studies|research|student|qualification)|doctor\\s+of\\s+(?:philosophy|science|engineering|public\\s+health|business\\s+administration|education)|post-?doc(?:toral)?\\s+(?:fellow|researcher|scholar|scientist|associate|position|appointment))\\b',
    '\\b(?:abgeschlossene\\s+promotion|doktortitel|promotion\\s+(?:in|im)\\b|doctorat(?:\\s+en)?\\b|th[èe]se\\s+de\\s+doctorat|dottorato\\s+di\\s+ricerca|doctorado)\\b',
    '博士(?!\\s*(?:前期|課程前期|（前期）|\\(前期\\)))',
    '박사(?:\\s*(?:학위|이상|과정|수료|졸업))?',
  ].join('|'),
  'i',
);

const MASTER_PATTERN = new RegExp(
  [
    "\\b(?:master['’]s(?:\\s+degree)?|masters\\s+degree|master\\s+degree)\\b",
    `\\bmasters\\s+(?:\\+|plus\\b|required\\b|preferred\\b|desired\\b|or\\s+(?:ph\\.?\\s?d|doctorate|higher|above|equivalent)\\b|and\\/or\\s+ph\\.?\\s?d\\b|in\\s+${ACADEMIC_MAJOR_HEAD}\\b)`,
    '\\bMaster\\s+of\\s+(?:Science|Arts|Engineering|Business\\s+Administration|Laws|Public\\s+(?:Health|Policy|Administration|Affairs)|Finance|Financial\\s+Engineering|Quantitative\\s+Finance|Account(?:ing|ancy)|Taxation|Education|Architecture|Social\\s+Work|Fine\\s+Arts|Computer\\s+Science|Data\\s+Science|Information(?:\\s+Systems|\\s+Technology|\\s+Management|\\s+Science)?|Analytics|Statistics|Economics|Mathematics|Bioinformatics|Biostatistics|Nursing|Health\\s+Administration|Design|Technology|Management|Applied\\s+Science|International\\s+(?:Affairs|Business))\\b',
    '\\b(?:m\\.?s\\.?c\\.?|m\\.?eng\\.?|m\\.?phil\\.?|mba|ll\\.m\\.?)\\b',
    '\\bm\\.s\\.(?!\\s*(?:office|word|excel|project|teams|sql|dynamics|windows|azure))',
    `\\bms\\s*(?:\\/\\s*ph\\.?\\s?d\\b|or\\s+ph\\.?\\s?d\\b|degree\\b|\\+\\s*(?:at\\s+least\\s+)?\\d+\\s*(?:years?|yrs?)\\b|\\(\\s*\\d+\\+?\\s*(?:years?|yrs?)|in\\s+${ACADEMIC_MAJOR_HEAD}\\b)`,
    '\\b(?:bs|ba|b\\.s\\.|b\\.a\\.)\\s*\\/\\s*(?:ms|ma|m\\.s\\.|m\\.a\\.|mba)\\b',
    '\\b(?:graduate|post-?graduate|advanced)\\s+degree\\b',
    "\\b(?:master(?:-|\\s+)?(?:abschluss|studium)|diplom-?ingenieur\\w*|dipl\\.-\\s*ing\\.?|master\\s+[12]\\b|bac\\s*\\+\\s*5\\b|[ée]cole\\s+d['’]ing[ée]nieurs?|dipl[ôo]me\\s+d['’]ing[ée]nieur|[ée]cole\\s+de\\s+commerce|laurea\\s+magistrale|m[áa]ster\\s+universitario)\\b",
    '(?:硕士|碩士|本硕|本碩|硕博|碩博|研究生(?:及以上|以上)?(?:学历|學歷|学位|學位|毕业|畢業)|修士(?:課程|号|以上|卒)?|博士前期(?:課程)?|大学院(?:卒|修了)|석사|석[·/]박사)',
  ].join('|'),
  'i',
);

const BACHELOR_PATTERN = new RegExp(
  [
    "\\b(?:bachelor['’]?s?(?:\\s+degree)?|b\\.?s\\.?c\\.?|b\\.?eng\\.?|b\\.?tech\\.?|b\\.?b\\.?a\\.?|b\\.?s\\.?n\\.?|ll\\.?b\\.?)\\b",
    '\\b(?:ba\\s*\\/\\s*bs|bs\\s*\\/\\s*ba|b\\.a\\.\\s*\\/\\s*b\\.s\\.|b\\.s\\.\\s*\\/\\s*b\\.a\\.|bs\\s*\\/\\s*ms|ba\\s*\\/\\s*ma|b\\.s\\.\\s*\\/\\s*m\\.s\\.|b\\.a\\.\\s*\\/\\s*m\\.a\\.)\\b',
    '\\b(?:b\\.s\\.|b\\.a\\.)\\s*(?:degree\\b|or\\s+(?:m\\.?s\\.?|m\\.?a\\.?|mba|higher|above|equivalent)\\b|in\\s+[A-Za-z])',
    `\\b(?:bs|ba)\\s+(?:degree\\b|or\\s+(?:ms|ma|mba|higher|above|equivalent)\\b|\\+\\s*\\d+\\s*(?:years?|yrs?)\\b|\\(\\s*\\d+\\+?\\s*(?:years?|yrs?)|in\\s+${ACADEMIC_MAJOR_HEAD}\\b)`,
    '\\b(?:undergraduate\\s+degree|university\\s+degree|college\\s+degree|(?:4|four)[- ]year\\s+(?:college\\s+|university\\s+|undergraduate\\s+)?degree|(?:first[- ]class\\s+|2[:.]1\\s+|upper\\s+second[- ]class\\s+)?honou?rs\\s+degree|tertiary\\s+(?:degree|qualification))\\b',
    '\\b(?:completing|pursuing|enrolled\\s+in|working\\s+towards?)\\s+(?:an?\\s+)?(?:undergraduate|four[- ]year|4[- ]year)\\b',
    '\\b(?:bachelor(?:-|\\s+)?(?:abschluss|studium)|(?:abgeschlossenes\\s+)?(?:hochschul|universit[äa]ts|fachhochschul)(?:studium|abschluss)|abgeschlossenes\\s+studium|bac\\s*\\+\\s*[34]\\b|(?:dipl[ôo]me|niveau)\\s+(?:de\\s+)?licence\\b|laurea\\s+triennale|grado\\s+universitario|(?:hbo|wo)\\s+(?:werk-?\\s*en\\s*denkniveau|opleiding|bachelor))\\b',
    '(?:本科|学士|學士|本硕|本碩|大学本科|大學本科|(?:全日制|统招|國內外)?(?:大学|大學)(?:及以上|以上|／碩士|\\/碩士|\\/硕士)?(?:学历|學歷|学位|學位|毕业|畢業)|大學[／/]碩士|大卒(?:以上)?|大学卒(?:業)?|四大卒|4年制大学卒|학사|(?:4년제\\s*)?대졸(?:\\s*이상)?)',
  ].join('|'),
  'i',
);

const ASSOCIATE_PATTERN = new RegExp(
  [
    "\\b(?:associate['’]?s?\\s+degree|associates\\s+degree|associate['’]?s?\\s*(?:\\+\\s*\\d+|with\\s+\\d+|or\\s+(?:bachelor|higher|above|equivalent)|and\\/or\\s+bachelor)|a\\.a\\.s\\.?\\s*(?:degree)?|a\\.s\\.\\s+degree|a\\.a\\.\\s+degree|(?:a\\.?s\\.?|a\\.?a\\.?)\\s*(?:\\/|\\bor\\b)\\s*(?:b\\.?s\\.?|b\\.?a\\.?)\\s+degree|(?:an?\\s+|with\\s+(?:an?\\s+)?|earning\\s+(?:an?\\s+)?)(?:as|aa)\\s+degree|(?:2|two)[- ]year\\s+(?:college\\s+|post-?secondary\\s+|technical\\s+|associates?\\s+)?degree|(?:2|two)\\s+year\\s+post-?secondary\\/aa\\s+degree|college\\s+diploma\\s+in\\b)\\b",
    '\\b(?:bac\\s*\\+\\s*2\\b|(?:dipl[ôo]me|niveau|formation)\\s+(?:bts|dut|but)\\b|bts\\s*\\/\\s*dut\\b)\\b',
    '(?:大专|大專|专科(?:及以上|以上|学历|學歷|毕业|畢業)|專科(?:及以上|以上|學歷|畢業)|副学士|副學士|高級文憑|高専(?:卒|以上)?|短大(?:卒|以上)?|専門(?:学校)?卒|초대졸|전문학사)',
  ].join('|'),
  'i',
);

const HIGH_SCHOOL_PATTERN = new RegExp(
  [
    '\\b(?:high\\s+school\\s*(?:diploma|degree|equivalen\\w*|graduate|or\\s+g\\.?e\\.?d\\.?|or\\s+equivalent|\\/\\s*(?:g\\.?e\\.?d\\.?|college|university|equivalent|diploma))|h\\.?s\\.?\\s+(?:diploma|degree|equivalen\\w*|graduate|or\\s+g\\.?e\\.?d\\.?)|h\\.?s\\.?\\s*\\/\\s*g\\.?e\\.?d\\.?|general\\s+education(?:al)?\\s+(?:development|degree|diploma)|(?:diploma\\s+or\\s+)?(?:\\(\\s*)?g\\.?e\\.?d\\.?(?:\\s*\\))?\\s*(?:required|preferred|equivalent|diploma|certificate|or\\s+(?:higher|above|equivalent)|\\+\\s*\\d+)|(?:currently\\s+)?(?:enrolled\\s+in|attending)\\s+high\\s+school|secondary\\s+school\\s*(?:diploma|certificate|graduation|degree|education|or\\s+(?:college|university|technical|equivalent|higher)))\\b',
    '(?:^|;|\\bdegree\\b[^.;\\n]{0,140})\\s*(?:,\\s*)?\\bor\\s+high\\s+school\\b(?=\\s*(?:$|[.,;)]|\\+|(?:with|and)\\s+\\d+))',
    '(?:高中(?:及以上|以上|学历|學歷|毕业|畢業|文凭|文憑)|中专|中專|高卒(?:以上)?|高校卒(?:業)?(?:以上)?|고졸(?:\\s*이상)?)',
  ].join('|'),
  'i',
);

const LEVEL_DETECTORS: ReadonlyArray<readonly [CanonicalEducationLevel, RegExp]> = [
  ['high_school', HIGH_SCHOOL_PATTERN],
  ['associate', ASSOCIATE_PATTERN],
  ['bachelor', BACHELOR_PATTERN],
  ['master', MASTER_PATTERN],
  ['phd', PHD_PATTERN],
];

export function detectDegreesInClause(rawClause: string): CanonicalEducationLevel[] {
  if (!rawClause || NON_CANDIDATE_CONTEXT_RE.test(rawClause)) return [];
  const cleaned = scrubNonDegreeTerms(rawClause);
  const found: CanonicalEducationLevel[] = [];
  for (const [level, pattern] of LEVEL_DETECTORS) {
    if (pattern.test(cleaned)) found.push(level);
  }
  return found;
}

const PREFERRED_CUE_RE =
  /\b(?:preferred|recommended|desirable|desired|highly\s+desired|(?:is|are|would\s+be)\s+(?:a\s+)?(?:plus|bonus|advantage|asset)|a\s+plus\b|bonus(?:\s+points?)?\b|nice[- ]to[- ]have|good\s+to[- ]have|great\s+to[- ]have|not\s+required|optional|ideally|advantageous|w[üu]nschenswert|von\s+vorteil|souhait[ée]|atout)\b|(?:优先|優先|尤佳|加分|更佳|更好|尚可|歓迎|우대)/i;

const EXPLICIT_REQUIRED_CUE_RE =
  /\b(?:required|must\s+(?:have|hold|possess|be)|minimum\s+(?:of\s+)?(?:a|an|high\s+school|h\.?s\.?|associate|bachelor|master|ph\.?d)|essential|mandatory)\b|(?:必须|必須|必备|必備|要求(?:具有|具备|拥有)|必須要件|필수)/i;

const PROSE_CANDIDATE_QUALIFICATION_CUE_RE =
  /\b(?:must\s+(?:have|hold|possess|be\s+pursuing|be\s+enrolled)|candidates?\s+(?:must|should|will\s+have)|you\s+(?:have|bring|hold|possess|are\s+pursuing|are\s+completing)|requires?\s+(?:a|an)|required\s*:|qualifications?\s*:|education(?:\s*&\s*experience|\s+requirements?)?\s*:|minimum\s+of\s+(?:a|an)|hold(?:s|ing)?\s+(?:a|an)\s+(?:bachelor|master|ph\.?d|doctoral|university|college|associate|high\s+school)|(?:currently\s+)?(?:pursuing|completing|enrolled\s+in)\s+(?:a|an|high\s+school)|degree\s+(?:is\s+)?(?:required|preferred)|(?:bachelor['’]?s?|master['’]?s?|associate['’]?s?|doctoral|undergraduate|graduate|university|college)\s+degree\b|high\s+school\s*(?:diploma|degree|\/\s*g\.?e\.?d\.?|or\s+g\.?e\.?d\.?)|h\.?s\.?\s+diploma\b|general\s+education(?:al)?\s+(?:degree|development|diploma)|(?:bs|ba|b\.s\.|b\.a\.)\s*\/\s*(?:ba|bs|ms|ma|b\.s\.|b\.a\.|m\.s\.|m\.a\.)\b|(?:formation\s+|niveau\s+)?bac\s*\+\s*[2345]\b)\b|(?:学历|學歷|学位|學位|科系|相关专业|相關專業|相關科系|応募資格|必須要件|歓迎要件|자격요건|지원자격|abgeschlossenes\s+(?:studium|hochschul)|dipl[ôo]m[ée]\s+d)/i;

interface ClauseAnalysis {
  intent: 'required' | 'preferred';
  degrees: CanonicalEducationLevel[];
  text: string;
}

/**
 * Split a bullet/sentence into independent degree clauses so mixed statements like
 *   "Bachelor's degree required; advanced degree (MBA, PhD) preferred."
 *   "Bachelor's degree in CS (Master's or PhD preferred)"
 * attribute `bachelor` to `required` and `master`/`phd` to `preferred`.
 */
function analyzeItemClauses(item: string, defaultIntent: 'required' | 'preferred'): ClauseAnalysis[] {
  const results: ClauseAnalysis[] = [];
  let working = item.trim();
  if (!working) return results;

  // Pull out parenthetical sub-clauses that carry BOTH their own degree AND a preferred cue:
  // e.g. "(Master's or PhD preferred)", "（硕士及以上优先）".
  working = working.replace(/[(\uff08]([^()\uff08\uff09]{4,140})[)\uff09]/g, (full, inner: string) => {
    if (!PREFERRED_CUE_RE.test(inner)) return full;
    const innerDegrees = detectDegreesInClause(inner);
    if (innerDegrees.length === 0) return full;
    results.push({ intent: 'preferred', degrees: innerDegrees, text: inner });
    return ' ';
  });

  // Split remaining text on semicolons, sentence boundaries, or ", <degree> ... preferred / 优先 / 更好"
  const rawClauses = working
    .split(
      /\s*[;；]\s*|(?<=[.!?。！？])\s+(?=[A-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af•\-])|[,，]\s*(?=(?:while\s+|whereas\s+|and\s+|but\s+|with\s+)?(?:(?:an?\s+)?(?:master|ph\.?\s?d|mba|doctor|advanced|graduate|post-?graduate|bachelor|associate)[^,，;.]{0,80}\b(?:preferred|plus|bonus|desired|desirable)\b|[^,，;。.\n]{0,24}(?:硕士|碩士|博士|硕博|碩博|研究生)[^,，;。.\n]{0,20}(?:优先|優先|尤佳|更佳|更好|加分)))/i,
    )
    .map((s) => s.trim())
    .filter(Boolean);

  for (const clause of rawClauses) {
    const degrees = detectDegreesInClause(clause);
    if (degrees.length === 0) continue;

    // Strip non-degree parentheticals like "(Computer Science preferred)" when testing outer requiredness
    const withoutMinorParens = clause.replace(/[(\uff08][^()\uff08\uff09]{1,80}[)\uff09]/g, (p) =>
      /\b(?:required|preferred|optional|plus|bonus|desirable)\b/i.test(p) && p.trim().split(/\s+/).length <= 4
        ? p
        : ' ',
    );

    const hasPreferred = PREFERRED_CUE_RE.test(withoutMinorParens);
    const hasRequired = EXPLICIT_REQUIRED_CUE_RE.test(withoutMinorParens);

    let intent: 'required' | 'preferred' = defaultIntent;
    if (hasPreferred && !hasRequired) {
      intent = 'preferred';
    } else if (hasRequired && !hasPreferred) {
      intent = 'required';
    } else if (hasRequired && hasPreferred) {
      // If both appear in one clause (rare after `;` split), check which cue appears closer/first
      const reqIdx = withoutMinorParens.search(EXPLICIT_REQUIRED_CUE_RE);
      const prefIdx = withoutMinorParens.search(PREFERRED_CUE_RE);
      intent = reqIdx >= 0 && (prefIdx < 0 || reqIdx < prefIdx) ? 'required' : 'preferred';
    }

    results.push({ intent, degrees, text: clause });
  }

  return results;
}

const NON_PHD_TITLE_ALT_RE =
  /\b(?:bachelor['’]?s?|master['’]?s?|b\.?s\.?c?\.?|m\.?s\.?c?\.?|b\.a\.|m\.a\.|mba|m\.?eng|b\.?eng|undergrad\w*)\b|(?:本硕|本碩|硕博|碩博|本科|学士|學士|硕士|碩士|修士|석사|학사)/i;

const PHD_TITLE_RE =
  /\b(?:ph\.?\s?d\.?|doctoral|post-?doc(?:toral)?)\b|博士(?!\s*(?:前期|課程前期))/i;

/**
 * True ONLY when a job title explicitly targets PhD / Postdoctoral candidates
 * WITHOUT offering Master's or Bachelor's as an alternative (so "AI Engineer (Master / PhD)"
 * or "Intern (BS/MS/PhD)" returns `false`).
 */
export function isPhdOnlyJobTitle(title?: string | null): boolean {
  const t = (title || '').trim();
  if (!t) return false;
  return PHD_TITLE_RE.test(t) && !NON_PHD_TITLE_ALT_RE.test(t);
}

// ------------------------------------------------------------------ major / field

const DEGREE_IN_FIELD_RE =
  /(?<!\b(?:to\s+(?:a|an|the|some|any|what)|high|large|great|greater|lesser|same|certain|significant)\s+)\b(?:degree|bachelor['’]?s?|masters?\s+degree|master['’]s|b\.?s\.?c?\.?|b\.a\.|m\.?s\.?c?\.?|mba|m\.?eng\.?|b\.?eng\.?|ph\.?\s?d\.?|doctorate|doctoral(?:\s+degree)?|major(?:ing)?)\s+(?:required\s+)?(?:preferably\s+)?in\s+([A-Za-z][A-Za-z ,/&()\-]{2,180})/i;

const FIELD_STOP_START_RE =
  /^(?:which|what|that|this|the|our|your|their|his|her|its|order|addition|accordance|conjunction|charge|support|line|parallel|partnership|collaboration|any|all|various|multiple|one|two|three|(?:(?:a|an|any|another|other)\s+)?(?:closely\s+)?(?:related|relevant|similar|equivalent|applicable|appropriate))\b/i;

function cleanEducationField(rawField: string): string | undefined {
  let f = rawField.replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim();
  if (FIELD_STOP_START_RE.test(f)) return undefined;
  // Cut off at "or a/another related/relevant/similar/equivalent...", "and/or minimum...", "with X years...", "preferred/required", or next degree
  f = f
    .replace(
      /(?:,|\s+)+(?:or|and\/or)\s+(?:a\s+|an\s+|any\s+|another\s+|other\s+)?(?:closely\s+)?(?:related|relevant|similar|equivalent|comparable|applicable|appropriate)\b.*$/i,
      '',
    )
    .replace(/(?:,|\s+)+or\s+equivalent\b.*$/i, '')
    .replace(
      /(?:,|\s+)+(?:and\/or|and|with|plus|having|including|requiring)\s+(?:a\s+)?(?:minimum|at\s+least|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b.*$/i,
      '',
    )
    .replace(
      /(?:,|\s+)+(?:minimum|at\s+least)\s+(?:of\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b.*$/i,
      '',
    )
    .replace(
      /(?:,|\s+)+(?:or|and)\s+(?:a\s+|an\s+)?(?:master['’]?s?|bachelor['’]?s?|ph\.?\s?d|mba|doctor\w*|associate['’]?s?|advanced|graduate)\b.*$/i,
      '',
    )
    .replace(
      /(?:,|\s+)+(?:is\s+)?(?:required|preferred|desired|desirable|recommended|strongly\s+preferred|highly\s+preferred|a\s+plus|plus)\b.*$/i,
      '',
    )
    .replace(/\s*\([^)]*$/g, '')
    .replace(/^(?:a|an)\s+/i, '')
    .replace(/\s+(?:discipline|field|major|area|degree|subject|program|background)s?$/i, '')
    .replace(/^[ ,;/&\-]+|[ ,;/&(\-]+$/g, '')
    .replace(/\s*,\s*(?:or|and)\s*$/i, '')
    .replace(/\s+\b(?:with|and|or|in|for|of|from|to)\s*$/i, '')
    .trim();

  // If a long comma-separated list of majors exceeds 54 chars, keep leading complete majors cleanly
  if (f.length > 54 && f.includes(',')) {
    const parts = f.split(',').map((p) => p.replace(/^(?:or|and)\s+/i, '').trim()).filter(Boolean);
    const kept: string[] = [];
    for (const part of parts) {
      const next = kept.length === 0 ? part : `${kept.join(', ')}, ${part}`;
      if (next.length > 54) break;
      kept.push(part);
    }
    if (kept.length > 0) f = kept.join(', ');
  }

  if (f.length < 3 || f.length > 56) return undefined;
  if (FIELD_STOP_START_RE.test(f)) return undefined;
  if (/^(?:related|relevant|equivalent|similar|applicable|technical|quantitative|scientific)$/i.test(f)) {
    return undefined;
  }
  // Capitalize leading lowercase word ("computer science" -> "Computer science" / title-friendly)
  if (/^[a-z]/.test(f)) {
    f = f[0].toUpperCase() + f.slice(1);
  }
  return f;
}

function extractFieldFromClauses(clauses: readonly string[]): string | undefined {
  for (const raw of clauses) {
    if (!raw || NON_CANDIDATE_CONTEXT_RE.test(raw)) continue;
    const scrubbed = scrubNonDegreeTerms(raw);
    const match = DEGREE_IN_FIELD_RE.exec(scrubbed);
    if (!match) continue;
    const cleaned = cleanEducationField(match[1]);
    if (cleaned) return cleaned;
  }
  return undefined;
}

// ------------------------------------------------------------------ main entry

const NON_QUAL_SECTION_HEADER_RE =
  /^(?:responsibilities|key responsibilities|what you['’]?ll do|what you will do|duties|about the role|about us|about the company|who we are|benefits|perks|what we offer|what we can offer you|compensation|total rewards|physical requirements|working conditions|deine aufgaben|ihre aufgaben|aufgaben|was wir bieten|missions|vos missions|業務内容|仕事内容|福利厚生|주요업무|복리후생|岗位职责|工作职责|福利待遇)\s*[:：]?$/i;

const QUAL_SECTION_HEADER_RE =
  /\b(?:requirements?|qualifications?|what\s+you['’]?ll\s+(?:need|bring)|what\s+you\s+(?:will\s+)?(?:need|bring|have)|you['’]?ll\s+need|you\s+(?:need|have|bring)|what\s+we['’]?re\s+looking\s+for|what\s+we\s+(?:are\s+)?look(?:ing)?\s+for|who\s+you\s+are|about\s+you|your\s+(?:profile|background)|ideal\s+candidate|candidate\s+profile|must[- ]haves?|minimum\s+education|education\s*(?:&|and|,)\s*experience|education\s+requirements?|skills?\s*(?:&|and)\s*(?:experience|qualifications?)|\(required\)|dein\s+profil|ihr\s+profil|anforderungen|was\s+(?:du|sie)\s+mitbring\w*|profil\s+recherch[ée]|comp[ée]tences\s+requises)\b|(?:応募資格|応募要件|必須要件|歓迎要件|求める人物像|자격요건|지원자격|任职要求|任职资格|职位要求|資格經歷)/i;

function collectProseQualificationLines(fullText: string): string[] {
  const lines = fullText.split(/\r?\n/);
  const out: string[] = [];
  let inNonQualSection = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.replace(/^[\s•*\-\u2022]+/, '').trim();
    if (!trimmed) continue;
    if (trimmed.length <= 70 && NON_QUAL_SECTION_HEADER_RE.test(trimmed)) {
      inNonQualSection = true;
      continue;
    }
    if (trimmed.length <= 70 && QUAL_SECTION_HEADER_RE.test(trimmed)) {
      inNonQualSection = false;
      continue;
    }
    if (inNonQualSection) continue;
    if (PROSE_CANDIDATE_QUALIFICATION_CUE_RE.test(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

export function extractJobEducation(input: ExtractJobEducationInput): ExtractedJobEducation {
  const reqItems = input.requirementsItems ?? [];
  const prefItems = input.preferredItems ?? [];
  const fullText = (input.fullCleanText || '').trim();

  const reqTextCombined = reqItems.join('\n');
  const explicitNoDegree = NO_DEGREE_REQUIRED_RE.test(reqTextCombined)
    || (reqItems.length === 0 && NO_DEGREE_REQUIRED_RE.test(fullText));

  const analyses: ClauseAnalysis[] = [];
  for (const item of reqItems) {
    analyses.push(...analyzeItemClauses(item, 'required'));
  }
  for (const item of prefItems) {
    analyses.push(...analyzeItemClauses(item, 'preferred'));
  }

  // Surgical prose fallback ONLY when structured requirement/preferred items yielded no degree
  if (analyses.length === 0 && fullText) {
    for (const line of collectProseQualificationLines(fullText)) {
      analyses.push(...analyzeItemClauses(line, 'required'));
    }
  }

  const requiredRanks: number[] = [];
  const preferredRanks: number[] = [];
  const degreeClauses: string[] = [];

  for (const entry of analyses) {
    degreeClauses.push(entry.text);
    const minInClause = Math.min(...entry.degrees.map((d) => DEGREE_RANK[d]));
    if (entry.intent === 'required' && !explicitNoDegree) {
      requiredRanks.push(minInClause);
    } else {
      preferredRanks.push(minInClause);
    }
  }

  // Title fallback for explicit "PhD Intern" / "Postdoctoral Researcher" titles when body had no contradictory lower floor
  if (requiredRanks.length === 0 && !explicitNoDegree && isPhdOnlyJobTitle(input.title)) {
    requiredRanks.push(DEGREE_RANK.phd);
  }

  const out: ExtractedJobEducation = {};

  if (requiredRanks.length > 0) {
    const minReqRank = Math.min(...requiredRanks);
    out.education_level = RANK_TO_DEGREE[minReqRank];

    const higherPrefRanks = preferredRanks.filter((r) => r > minReqRank);
    if (higherPrefRanks.length > 0) {
      out.education_preferred = RANK_TO_DEGREE[Math.min(...higherPrefRanks)];
    }
  } else if (preferredRanks.length > 0) {
    out.education_preferred = RANK_TO_DEGREE[Math.min(...preferredRanks)];
  }

  const field = extractFieldFromClauses(degreeClauses);
  if (field && (out.education_level || out.education_preferred)) {
    out.education_field = field;
  }

  return out;
}
