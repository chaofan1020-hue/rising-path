/**
 * Derives a *function* (what the job actually is) from a job title.
 *
 * Why a separate column instead of fixing `direction`: `direction` is an
 * investment-banking department list (IBD/S&T, Quant, Risk). Everything that
 * does not match a bank department was dumped into `Finance`, so 94% of that
 * bucket is not finance — forklift operators, tellers, survey participants.
 * Rewriting `direction` would destroy the bank taxonomy that is actually
 * correct for ~5% of the catalogue, so this column is additive instead.
 *
 * Rules are ordered: the first match wins, and each rule carries the confidence
 * the caller should record. Anything that does not match is `unknown` with
 * confidence `none` — that is a real answer ("the title does not say"), not a
 * failure to be papered over with a fallback bucket.
 */

export type JobFunction =
  | 'engineering'
  | 'data'
  | 'product_design'
  | 'marketing'
  | 'sales'
  | 'operations'
  | 'healthcare'
  | 'education'
  | 'finance'
  | 'legal'
  | 'hr'
  | 'trades'
  | 'admin'
  | 'unknown';

export type JobFunctionConfidence = 'high' | 'medium' | 'none';

export interface JobFunctionResult {
  jobFunction: JobFunction;
  confidence: JobFunctionConfidence;
  /** The rule that fired, kept for auditing why a row was classified. */
  reason: string | null;
}

interface Rule {
  jobFunction: JobFunction;
  confidence: JobFunctionConfidence;
  reason: string;
  pattern: RegExp;
}

/**
 * Ordering matters more than any single pattern. Two rules learned the hard way:
 *  - "Human Resource Manager - Benefits & Payroll" is HR, not finance, so HR is
 *    matched before the payroll keyword.
 *  - "Data Entry Clerk" is admin, not data, so data entry is claimed first.
 */
const RULES: Rule[] = [
  // --- healthcare: the largest non-finance block inside the Finance bucket
  { jobFunction: 'healthcare', confidence: 'high', reason: 'clinical role', pattern: /\b(?:nurse|nurse practitioner|r\.?n\b|lpn\b|cna\b|therapist|physician|clinical|patient|medical|pharmac|dental|radiolog|sonograph|caregiver|home health|behavior technician|bcba|hospice|surgical|veterinary)\b/i },

  // --- trades: physical / shift work that got swept into Finance
  { jobFunction: 'trades', confidence: 'high', reason: 'skilled trade', pattern: /\b(?:forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl|driver|warehouse associate|material handler|machine operator|maintenance technician|assembler|pipefitter|ironworker|roofer|janitor|custodian|groundskeeper|landscap)\b/i },

  // --- HR before finance: payroll/Benefits wording appears in people roles
  { jobFunction: 'hr', confidence: 'high', reason: 'people title', pattern: /\b(?:recruiter|recruiting|talent acquisition|human resources|human resource|\bhr\b|people operations|compensation and benefits|learning and development|hr business partner)\b/i },

  // --- engineering before data: "Data Engineer" is engineering
  { jobFunction: 'engineering', confidence: 'high', reason: 'engineering title', pattern: /\b(?:software|backend|back end|frontend|front end|full[ -]?stack|devops|sre\b|site reliability|platform engineer|infrastructure engineer|cloud engineer|embedded|firmware|mechanical|electrical|civil|structural|chemical engineer|aerospace|manufacturing engineer|quality engineer|test engineer|qa engineer|security engineer|network engineer|systems engineer|hardware engineer|architect|developer|programmer|software engineer)\b/i },
  { jobFunction: 'engineering', confidence: 'medium', reason: 'generic engineer', pattern: /\bengineer\b/i },

  // --- data / ML. `AI`/`ML` are case-sensitive on purpose: "C1.ai" in a company
  //     name otherwise reads as an AI role.
  { jobFunction: 'data', confidence: 'high', reason: 'data title', pattern: /\b(?:data scientist|data analyst|data engineer|machine learning|ml engineer|ai engineer|analytics engineer|business intelligence|bi analyst|data warehouse|statistician|quantitative researcher|research scientist)\b/i },
  { jobFunction: 'data', confidence: 'medium', reason: 'analytics wording', pattern: /\banalytics?\b|machine learning/i },
  // Separate rule without the `i` flag: with it, "\bAI\b" matched "C1.ai" in a
  // company name and filed a sales role under data.
  { jobFunction: 'data', confidence: 'medium', reason: 'AI/ML acronym', pattern: /\bAI\b|\bML\b/ },

  // --- product / design
  { jobFunction: 'product_design', confidence: 'high', reason: 'product or design title', pattern: /\b(?:product manager|product owner|product designer|ux|ui designer|user experience|interaction designer|visual designer|graphic designer|art director|creative director|brand designer)\b/i },
  { jobFunction: 'product_design', confidence: 'medium', reason: 'design wording', pattern: /\bdesigner\b/i },

  // --- finance / accounting (the only genuinely finance-ish subset of Finance)
  { jobFunction: 'finance', confidence: 'high', reason: 'finance title', pattern: /\b(?:accountant|accounting|auditor|audit|tax|treasury|controller|bookkeep|payroll|financial analyst|finance|fp&a|investment banking|private equity|hedge fund|portfolio manager|credit analyst|underwrit|actuar|risk analyst|quant|actuary)\b/i },

  // --- legal
  { jobFunction: 'legal', confidence: 'high', reason: 'legal title', pattern: /\b(?:attorney|lawyer|paralegal|counsel|legal|compliance officer|patent)\b/i },

  // --- marketing
  { jobFunction: 'marketing', confidence: 'high', reason: 'marketing title', pattern: /\b(?:marketing|growth|seo|sem\b|content strategy|content strategist|content writer|copywriter|social media|brand manager|public relations|communications|demand generation|email marketing|media planner|media buyer)\b/i },

  // --- sales
  { jobFunction: 'sales', confidence: 'high', reason: 'sales title', pattern: /\b(?:sales|account executive|account manager|business development|inside sales|outside sales|territory manager|solutions engineer|sales engineer|customer success manager|teller|personal banker|relationship banker|wealth relationship|financial advisor|insurance agent|real estate agent|broker|specialty representative)\b/i },

  // --- education. `principal` is deliberately absent: it is a seniority prefix
  //     in finance/consulting titles ("Principal Consultant").
  { jobFunction: 'education', confidence: 'high', reason: 'education title', pattern: /\b(?:teacher|instructor|tutor|professor|lecturer|curriculum|school|academic advisor|teaching assistant|head of school)\b/i },

  // --- operations / supply chain
  { jobFunction: 'operations', confidence: 'high', reason: 'operations title', pattern: /\b(?:operations|logistics|supply chain|procurement|inventory|production supervisor|plant manager|facilities|manufacturing manager|quality assurance|continuous improvement|six sigma|project manager|program manager|demand planner|production planner|material planner)\b/i },

  // --- admin: deliberately narrow. Bare "specialist"/"associate" matched things
  //     like "Enterprise Workforce Capacity Management Associate Director".
  { jobFunction: 'admin', confidence: 'medium', reason: 'administrative title', pattern: /\b(?:administrative assistant|executive assistant|office manager|receptionist|data entry|clerk|customer service|call center|support agent|coordinator)\b/i },
];

export function classifyJobFunction(title: string | null | undefined): JobFunctionResult {
  const text = (title ?? '').trim();
  if (!text) return { jobFunction: 'unknown', confidence: 'none', reason: null };
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return { jobFunction: rule.jobFunction, confidence: rule.confidence, reason: rule.reason };
    }
  }
  return { jobFunction: 'unknown', confidence: 'none', reason: null };
}

/** Localised labels for the rail; `unknown` is shown as "其他/未标注". */
export const JOB_FUNCTION_ORDER: JobFunction[] = [
  'engineering',
  'data',
  'product_design',
  'marketing',
  'sales',
  'finance',
  'operations',
  'healthcare',
  'education',
  'legal',
  'hr',
  'trades',
  'admin',
  'unknown',
];
