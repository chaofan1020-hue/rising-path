/**
 * Zero-AI deterministic extraction of employer-stated compensation perks
 * and spoken-language requirements from official JD text (`U6-1`).
 *
 * Rules:
 * - High-precision patterns only; never guesses from company name or region.
 * - Strict anti-false-positive guards (e.g., DEI "diversity, equity, and inclusion"
 *   or "private equity" must never trigger the `equity` compensation perk;
 *   "German is not required" must never trigger `de: required`).
 */

export type JobPerkSlug =
  | 'equity'
  | 'sign_on_bonus'
  | 'performance_bonus'
  | 'relocation'
  | 'retirement'
  | 'health_insurance'
  | 'parental_leave'
  | 'learning_stipend'
  | 'pto'
  | 'wellness'
  | 'free_meals';

export type JobLanguageCode =
  | 'en'
  | 'de'
  | 'fr'
  | 'ja'
  | 'ko'
  | 'zh'
  | 'nl'
  | 'es'
  | 'it'
  | 'sv'
  | 'pl'
  | 'pt'
  | 'da'
  | 'no';

export type JobLanguageLevel = 'required' | 'preferred' | 'english_only';

export interface JobLanguageRequirement {
  code: JobLanguageCode;
  level: JobLanguageLevel;
}

const CLAUSE_NEGATION_RE =
  /\b(?:no|not|without|never|unable\s+to|cannot|can't|can\s+not|does\s+not|do\s+not|doesn't|don't|will\s+not|won't|not\s+eligible\s+for|ineligible\s+for)\b/i;

const CLAUSE_CONTRAST_RE = /\b(?:but|however|though|although|except|while)\b/i;

const POST_NEGATION_RE =
  /^\s*(?:(?:skills?|assistance|support|package|bonus)\s+)?(?:is\s+not|are\s+not|will\s+not\s+be|not)\s+(?:available|offered|provided|included|supported|required|mandatory|necessary|needed)\b/i;

function isNegatedMatch(source: string, matchIndex: number, matchLen: number): boolean {
  const beforeStart = Math.max(0, matchIndex - 65);
  const rawBefore = source.slice(beforeStart, matchIndex);
  const clauseBreak = Math.max(
    rawBefore.lastIndexOf('\n'),
    rawBefore.lastIndexOf('. '),
    rawBefore.lastIndexOf(';'),
    rawBefore.lastIndexOf('! '),
    rawBefore.lastIndexOf('? '),
  );
  let clauseBefore = clauseBreak >= 0 ? rawBefore.slice(clauseBreak + 1) : rawBefore;
  const contrastMatch = CLAUSE_CONTRAST_RE.exec(clauseBefore);
  if (contrastMatch) {
    clauseBefore = clauseBefore.slice(contrastMatch.index + contrastMatch[0].length);
  }
  if (CLAUSE_NEGATION_RE.test(clauseBefore)) return true;

  const rawAfter = source.slice(matchIndex + matchLen, Math.min(source.length, matchIndex + matchLen + 45));
  if (POST_NEGATION_RE.test(rawAfter)) return true;
  return false;
}

interface PerkRule {
  slug: JobPerkSlug;
  pattern: RegExp;
  negationGuard?: boolean;
}

const PERK_RULES: readonly PerkRule[] = [
  {
    // Strictly compensation equity (RSUs, stock options, ESPP, equity grant/package).
    // Deliberately excludes DEI ("diversity, equity, inclusion"), "pay equity",
    // "health equity", "private equity", "equity research/trading/capital".
    slug: 'equity',
    pattern:
      /\b(?:rsus?|restricted\s+stock\s+units?|stock\s+options?|employee\s+stock\s+purchase(?:\s+plan)?|espp|stock\s+grants?|equity\s+(?:grant|grants|package|award|awards|compensation|ownership|refresher|refreshers|stake|incentive|incentives)|(?:meaningful|competitive|generous|company)\s+equity)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'sign_on_bonus',
    pattern: /\b(?:sign[- ]?on\s+bonus(?:es)?|signing\s+bonus(?:es)?|joining\s+bonus(?:es)?)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'performance_bonus',
    pattern:
      /\b(?:annual\s+(?:performance\s+|discretionary\s+)?bonus(?:es)?|performance[- ]based\s+bonus(?:es)?|discretionary\s+bonus(?:es)?|target\s+bonus|bonus\s+eligib(?:le|ility)|quarterly\s+bonus(?:es)?|profit[- ]?sharing)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'relocation',
    pattern:
      /\b(?:relocation\s+(?:assistance|support|package|allowance|benefits?|bonus|stipend|reimbursement)|(?:provide|offer|include)s?\s+relocation(?:\s+(?:assistance|support|package))?)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'retirement',
    pattern:
      /\b(?:401\s*\(?k\)?(?:\s+(?:plan|match(?:ing)?|contribution))?|rrsp\s+match(?:ing)?|company\s+pension|pension\s+(?:plan|scheme|contribution|match(?:ing)?)|superannuation|betriebliche\s+altersvorsorge)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'health_insurance',
    pattern:
      /\b(?:medical,?\s+dental(?:,?\s+and\s+vision)?|health,?\s+dental(?:,?\s+and\s+vision)?|comprehensive\s+(?:health|medical)(?:\s+(?:insurance|coverage|benefits?))?|health\s+insurance|medical\s+insurance|private\s+(?:medical|health(?:care)?)(?:\s+(?:insurance|coverage))?)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'parental_leave',
    pattern: /\b(?:paid\s+)?(?:parental|maternity|paternity|family)\s+leave\b/gi,
    negationGuard: true,
  },
  {
    slug: 'learning_stipend',
    pattern:
      /\b(?:tuition\s+(?:reimbursement|assistance)|learning\s+(?:and\s+development\s+)?(?:budget|stipend|allowance)|education\s+(?:reimbursement|stipend|allowance|assistance)|professional\s+development\s+(?:budget|stipend|allowance)|l&d\s+(?:budget|stipend|allowance)|training\s+budget)\b/gi,
    negationGuard: true,
  },
  {
    slug: 'pto',
    pattern:
      /\b(?:unlimited\s+(?:pto|paid\s+time\s+off|vacation)|flexible\s+(?:pto|paid\s+time\s+off|vacation)|generous\s+(?:pto|paid\s+time\s+off|vacation)|(?:2[5-9]|3[0-5])\s+days?\s+(?:of\s+)?(?:paid\s+)?(?:annual\s+leave|vacation|holiday|urlaub))\b/gi,
    negationGuard: true,
  },
  {
    slug: 'wellness',
    pattern:
      /\b(?:wellness\s+(?:stipend|allowance|reimbursement|program|benefit)|home[- ]?office\s+(?:stipend|allowance|budget|setup)|wfh\s+stipend|commuter\s+(?:benefits?|stipend|allowance)|gym\s+(?:membership|reimbursement|subsidy)|fitness\s+(?:stipend|allowance|reimbursement)|mental\s+health\s+(?:support|benefits?))\b/gi,
    negationGuard: true,
  },
  {
    slug: 'free_meals',
    pattern:
      /\b(?:free\s+(?:meals|lunch|breakfast|food|snacks)|catered\s+(?:lunch|lunches|meals)|complimentary\s+(?:meals|lunch|breakfast|snacks)|meal\s+(?:vouchers?|allowance|stipend)|tickets?\s+restaurant|lunch\s+vouchers?)\b/gi,
    negationGuard: true,
  },
];

/**
 * Extract canonical employer-stated compensation & benefit perk slugs (zero AI).
 */
export function extractPerksFromDescription(text: string | null | undefined, limit = 8): JobPerkSlug[] {
  const source = String(text || '').trim();
  if (!source || limit <= 0) return [];

  const found: JobPerkSlug[] = [];
  for (const rule of PERK_RULES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(source)) !== null) {
      if (rule.negationGuard && isNegatedMatch(source, m.index, m[0].length)) {
        continue;
      }
      found.push(rule.slug);
      break;
    }
    if (found.length >= limit) break;
  }
  return found;
}

// ------------------------------------------------------------------ languages

const ENGLISH_ONLY_RE =
  /\b(?:(?:our\s+)?(?:company|office|working|corporate|business|team|primary)\s+language\s+is\s+english|english\s+is\s+(?:our|the)\s+(?:company|office|working|corporate|business|primary)\s+language|english[- ]speaking\s+(?:work\s+)?(?:environment|workplace|company|office|team)|all\s+(?:internal\s+)?communication\s+is\s+in\s+english|no\s+(?:german|french|dutch|japanese|korean|spanish|italian|swedish|polish|local\s+language)\s+(?:skills?\s+)?(?:required|needed|necessary)|(?:german|french|dutch|japanese|korean|spanish|italian|swedish|polish|local\s+language)\s+(?:skills?\s+)?(?:is|are)\s+not\s+(?:required|needed|necessary))\b/i;

const LANG_NAME_PATTERNS: ReadonlyArray<[JobLanguageCode, string]> = [
  ['en', 'english|englisch|anglais|英語'],
  ['de', 'german|deutsch|allemand|ドイツ語'],
  ['fr', 'french|français|francais|französisch|フランス語'],
  ['ja', 'japanese|日本語|nihongo'],
  ['ko', 'korean|한국어|韓国語'],
  ['zh', 'mandarin|cantonese|chinese|中文|普通话|普通話|粵語|粤语'],
  ['nl', 'dutch|nederlands|néerlandais'],
  ['es', 'spanish|español|espanol|espagnol|spanisch'],
  ['it', 'italian|italiano|italien|italienisch'],
  ['sv', 'swedish|svenska|schwedisch'],
  ['pl', 'polish|polski|polnisch'],
  ['pt', 'portuguese|português|portugues'],
  ['da', 'danish|dansk'],
  ['no', 'norwegian|norsk'],
];

const ALL_LANG_ALT = LANG_NAME_PATTERNS.map(([, pat]) => pat).join('|');

function resolveLangCode(token: string): JobLanguageCode | null {
  const low = token.trim().toLowerCase();
  for (const [code, pat] of LANG_NAME_PATTERNS) {
    if (new RegExp(`^(?:${pat})$`, 'i').test(low)) return code;
  }
  return null;
}

// Prefix fluency/proficiency patterns (English + EU + CJK)
const REQ_PREFIX_RE = new RegExp(
  `\\b(?:fluent|fluency|proficient|proficiency|native(?:[- ]level)?|business[- ]level|professional\\s+working\\s+proficiency|full\\s+professional\\s+proficiency|bilingual|strong\\s+(?:written\\s+and\\s+verbal\\s+)?(?:communication\\s+)?skills?|excellent\\s+(?:written\\s+and\\s+(?:verbal|spoken)\\s+)?)\\s+(?:in\\s+)?(?:written\\s+and\\s+(?:spoken|verbal)\\s+)?(${ALL_LANG_ALT})(?:\\s*(?:,|/|and|or|&)\\s*(${ALL_LANG_ALT}))?\\b`,
  'gi',
);

const REQ_SUFFIX_RE = new RegExp(
  `\\b(${ALL_LANG_ALT})\\s+(?:fluency|proficiency|(?:is\\s+)?(?:required|mandatory|essential)|at\\s+(?:a\\s+)?(?:native|fluent|business|c1|c2|b2)\\s+level|(?:c1|c2|b2)\\s+level)\\b`,
  'gi',
);

const PREF_RE = new RegExp(
  `\\b(${ALL_LANG_ALT})\\s+(?:(?:skills?\\s+)?(?:is|are)\\s+(?:an?\\s+)?(?:plus|bonus|asset|advantage|preferred|desirable)|preferred|nice\\s+to\\s+have|von\\s+vorteil|wünschenswert)\\b`,
  'gi',
);

// Non-English native expressions (German / French / Japanese / Korean)
const NATIVE_LANG_RULES: ReadonlyArray<{ code: JobLanguageCode; level: 'required' | 'preferred'; re: RegExp }> = [
  { code: 'de', level: 'required', re: /\b(?:verhandlungssicher\w*|fließend\w*|sehr\s+gut\w*)\s+(?:in\s+)?deutsch(?:kenntnisse)?\b|\bdeutsch\w*\s+(?:auf\s+)?(?:c1|c2|b2|muttersprachlich\w*|verhandlungssicher\w*)\b/i },
  { code: 'fr', level: 'required', re: /\b(?:ma[iî]trise\s+(?:parfaite\s+)?du\s+fran[cç]ais|fran[cç]ais\s+(?:courant|bilingue|natif|c1|c2)|parfaitement\s+francophone)\b/i },
  { code: 'ja', level: 'required', re: /(?:ビジネスレベル|ネイティブレベル|流暢な)\s*(?:の)?\s*日本語|日本語\s*(?:ビジネスレベル|ネイティブ|堪能|必須|N1|N2)|\bJLPT\s*N[12]\b/i },
  { code: 'ja', level: 'preferred', re: /日本語\s*(?:歓迎|尚可|あれば尚可)|\bJLPT\s*N3\b/i },
  { code: 'ko', level: 'required', re: /한국어\s*(?:능통|필수|원어민|비즈니스)|비즈니스\s*레벨\s*한국어/i },
  { code: 'zh', level: 'required', re: /(?:流利|精通|母语级别?)\s*(?:的)?\s*(?:中文|普通话|汉语|粤语)/i },
  { code: 'nl', level: 'required', re: /\b(?:vloeiend|uitstekende\s+beheersing\s+van\s+(?:de\s+)?)\s*nederlands\b/i },
];

const LEVEL_RANK: Record<JobLanguageLevel, number> = {
  english_only: 3,
  required: 2,
  preferred: 1,
};

/**
 * Extract structured spoken-language requirements from official JD text (zero AI).
 * Never matches programming languages (Java, Go, Python) or office tools (Excel).
 */
export function extractLanguagesFromDescription(
  text: string | null | undefined,
  limit = 4,
): JobLanguageRequirement[] {
  const source = String(text || '').trim();
  if (!source || limit <= 0) return [];

  const byCode = new Map<JobLanguageCode, JobLanguageLevel>();
  const add = (code: JobLanguageCode, level: JobLanguageLevel) => {
    const prev = byCode.get(code);
    if (!prev || LEVEL_RANK[level] > LEVEL_RANK[prev]) {
      byCode.set(code, level);
    }
  };

  if (ENGLISH_ONLY_RE.test(source)) {
    add('en', 'english_only');
  }

  // Preferred matches first (so a clause like "English is an asset" won't be misread as required)
  PREF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PREF_RE.exec(source)) !== null) {
    if (isNegatedMatch(source, m.index, m[0].length)) continue;
    const code = resolveLangCode(m[1] ?? '');
    if (code) add(code, 'preferred');
  }

  // Required prefix matches
  REQ_PREFIX_RE.lastIndex = 0;
  while ((m = REQ_PREFIX_RE.exec(source)) !== null) {
    if (isNegatedMatch(source, m.index, m[0].length)) continue;
    // Check if the same clause right after says "is a plus / preferred / asset" (stop at comma/period/newline)
    const tailRaw = source.slice(m.index + m[0].length, Math.min(source.length, m.index + m[0].length + 28));
    const tail = tailRaw.split(/[,;.\n]/)[0] ?? '';
    const level: JobLanguageLevel = /\b(?:is|are)\s+(?:an?\s+)?(?:plus|bonus|asset|advantage|preferred|helpful|nice)\b/i.test(tail)
      ? 'preferred'
      : 'required';
    const c1 = resolveLangCode(m[1] ?? '');
    if (c1) add(c1, level);
    const c2 = resolveLangCode(m[2] ?? '');
    if (c2) add(c2, level);
  }

  // Required suffix matches
  REQ_SUFFIX_RE.lastIndex = 0;
  while ((m = REQ_SUFFIX_RE.exec(source)) !== null) {
    if (isNegatedMatch(source, m.index, m[0].length)) continue;
    const code = resolveLangCode(m[1] ?? '');
    if (code) add(code, 'required');
  }

  // Native multilingual rules
  for (const rule of NATIVE_LANG_RULES) {
    const nm = rule.re.exec(source);
    if (nm && !isNegatedMatch(source, nm.index, nm[0].length)) {
      add(rule.code, rule.level);
    }
  }

  // Sort: english_only first, then non-English required (highest impact for international students),
  // then English required, then preferred.
  return [...byCode.entries()]
    .map(([code, level]) => ({ code, level }))
    .sort((a, b) => {
      if (a.level === 'english_only' && b.level !== 'english_only') return -1;
      if (b.level === 'english_only' && a.level !== 'english_only') return 1;
      if (a.level !== b.level) return LEVEL_RANK[b.level] - LEVEL_RANK[a.level];
      if (a.code === 'en' && b.code !== 'en') return 1;
      if (b.code === 'en' && a.code !== 'en') return -1;
      return a.code.localeCompare(b.code);
    })
    .slice(0, limit);
}
