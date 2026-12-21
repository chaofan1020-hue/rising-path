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
 * Ordering matters more than any single pattern. Key precedence invariants:
 *  - "Human Resource Manager - Benefits & Payroll" is HR, not finance, so HR is
 *    matched before payroll/finance.
 *  - "Data Engineer" / "Machine Learning Engineer" are engineering, before data.
 *  - "Media Planner & Buyer" is marketing, before operations' generic buyer/planner.
 *  - "Personal Banker" / "Relationship Banker" / "Financial Advisor" stay in sales;
 *    investment/wealth/commercial/risk/accounting stay in finance.
 *  - "Product Marketing" lands in marketing, never stolen by product_design.
 *  - "Data Entry Clerk" is admin, not data.
 */
const RULES: Rule[] = [
  // --- healthcare & life sciences
  {
    jobFunction: 'healthcare',
    confidence: 'high',
    reason: 'clinical role',
    pattern:
      /\b(?:nurse|nurse practitioner|nursing|r\.?n\b|lpn\b|cna\b|therapist|physical therapy|occupational therapy|speech[- ]language|physician|doctor|clinical|patient|medical|pharmac|dentist|dental|optometrist|radiolog|sonograph|caregiver|home health|behavior technician|bcba|hospice|surgical|veterinary|health economics|medical science liaison|biostatistician|epidemiologist|biologist|chemist|microbiologist|biochemist|toxicologist|regulatory affairs|dietitian|nutritionist|paramedic|phlebotomist|psychologist|psychiatrist|social worker|counselor)\b/i,
  },

  // --- trades / hands-on technicians / shift & retail floor
  {
    jobFunction: 'trades',
    confidence: 'high',
    reason: 'skilled trade',
    pattern:
      /\b(?:forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl|driver|warehouse associate|warehouse worker|order selector|material handler|machine operator|cnc operator|plant operator|production operator|equipment operator|maintenance technician|mechatronics|(?:field|service|lab|laboratory|manufacturing|production|robotics|calibration|electronics|automotive|diesel|aircraft|aviation|biomedical|equipment|process|engineering|test)\s+technician|production associate|manufacturing associate|assembler|pipefitter|ironworker|roofer|installer|quality inspector|janitor|custodian|custodial|housekeeper|groundskeeper|landscap|cook|chef|barista|bartender|security guard|security officer|keyholder|retail associate|sales associate|store associate|cashier)\b/i,
  },

  // --- HR before finance: payroll/benefits wording appears in people roles
  {
    jobFunction: 'hr',
    confidence: 'high',
    reason: 'people title',
    pattern:
      /\b(?:recruiter|recruiting|talent acquisition|talent partner|talent management|human resources|human resource|\bhr\b|hrbp|hris|people operations|people partner|people manager|employee relations|total rewards|compensation and benefits|compensation manager|benefits specialist|onboarding specialist|learning and development|hr business partner|personalreferent)\b|人事|인사/i,
  },

  // --- engineering / IT / security before data: "Data Engineer" is engineering
  {
    jobFunction: 'engineering',
    confidence: 'high',
    reason: 'engineering title',
    pattern:
      /\b(?:software|backend|back end|frontend|front end|full[ -]?stack|devops|sre\b|site reliability|platform engineer|infrastructure engineer|cloud engineer|embedded|firmware|semiconductor|asic|fpga|vlsi|mechanical|electrical|civil|structural|chemical engineer|aerospace|manufacturing engineer|quality engineer|test engineer|qa engineer|sdet|security engineer|network engineer|systems engineer|hardware engineer|engineering manager|(?:vp|vice president|head|director)\s+of\s+engineering|\bengineering\b|\bengr\b|cybersecurity|cyber security|infosec|information security|information technology|director of it|it manager|it specialist|it support|it administrator|systems? administrator|network administrator|database administrator|\bdba\b|architect|developer|programmer|scrum master|release manager|ingenieur|ingénieur|entwickler|développeur)\b|エンジニア|개발자|엔지니어/i,
  },
  { jobFunction: 'engineering', confidence: 'medium', reason: 'generic engineer', pattern: /\bengineer\b/i },

  // --- data / science / ML. `AI`/`ML` are case-sensitive on purpose: "C1.ai" in
  //     a company name otherwise reads as an AI role.
  {
    jobFunction: 'data',
    confidence: 'high',
    reason: 'data title',
    pattern:
      /\b(?:data scientist|data analyst|data engineer|machine learning|ml engineer|ai engineer|analytics engineer|analytics manager|business intelligence|bi analyst|bi developer|data warehouse|data governance|data modeler|statistician|quantitative researcher|quantitative analyst|research scientist|applied scientist|decision scientist|economist|deep learning|computer vision|\bnlp\b)\b/i,
  },
  { jobFunction: 'data', confidence: 'medium', reason: 'analytics wording', pattern: /\banalytics?\b|machine learning/i },
  // Separate rule without the `i` flag: with it, "\bAI\b" matched "C1.ai" in a
  // company name and filed a sales role under data.
  { jobFunction: 'data', confidence: 'medium', reason: 'AI/ML acronym', pattern: /\bAI\b|\bML\b/ },

  // --- product marketing stays in marketing before product_design
  { jobFunction: 'marketing', confidence: 'high', reason: 'product marketing title', pattern: /\bproduct marketing\b/i },

  // --- product / design
  {
    jobFunction: 'product_design',
    confidence: 'high',
    reason: 'product or design title',
    pattern:
      /\b(?:product manager|product management|product owner|product designer|product strategist|product specialist|product analyst|(?:head|director|vp|vice president)(?:,|\s+of)\s+product\b|ux|ui designer|user experience|ux researcher|user researcher|interaction designer|visual designer|graphic designer|industrial designer|interior designer|motion designer|3d artist|illustrator|art director|creative director|brand designer)\b/i,
  },
  { jobFunction: 'product_design', confidence: 'medium', reason: 'design wording', pattern: /\bdesigner\b/i },

  // --- finance / accounting / corporate & institutional banking / risk
  {
    jobFunction: 'finance',
    confidence: 'high',
    reason: 'finance title',
    pattern:
      /\b(?:accountant|accounting|accounts payable|accounts receivable|auditor|audit|tax|treasury|controller|bookkeep|payroll|billing specialist|financial analyst|financial controller|financial planner|financial reporting|financial operations|finance|fp&a|investment banking|investment banker|investment analyst|investment associate|corporate development|private equity|hedge fund|asset management|wealth management|equity research|portfolio manager|portfolio analyst|fund manager|credit analyst|credit officer|loan officer|loan consultant|mortgage|underwrit|actuar|risk analyst|risk manager|risk management|credit risk|market risk|operational risk|manager[;,]?\s*risk|quant|actuary|trader|trading|associate banker|premier banker|commercial banker|private banker|corporate banker|corporate banking|banking|chief financial officer|(?<!office of the )cfo|buchhalter|finanz|comptable)\b|経理|財務|재무|회계/i,
  },

  // --- legal & compliance
  {
    jobFunction: 'legal',
    confidence: 'high',
    reason: 'legal title',
    pattern:
      /\b(?:attorney|lawyer|paralegal|counsel|legal|compliance officer|compliance manager|compliance analyst|compliance specialist|regulatory compliance|data privacy|privacy officer|contracts? manager|contracts? specialist|patent|solicitor|barrister|jurist|notary|rechtsanwalt)\b|法務/i,
  },

  // --- marketing & communications
  {
    jobFunction: 'marketing',
    confidence: 'high',
    reason: 'marketing title',
    pattern:
      /\b(?:marketing|growth|seo|sem\b|content strategy|content strategist|content writer|copywriter|social media|brand manager|brand strategist|public relations|pr manager|public affairs|communications|demand generation|email marketing|media planner|media buyer|event manager|events manager|merchandising)\b|マーケティング|마케팅/i,
  },

  // --- sales / client advisory / revenue & partnerships
  {
    jobFunction: 'sales',
    confidence: 'high',
    reason: 'sales title',
    pattern:
      /\b(?:sales|account executive|account manager|account director|account representative|key account|business development|partner development|partnerships|channel manager|inside sales|outside sales|territory manager|solutions engineer|solutions consultant|sales engineer|pre-?sales|revenue operations|revops|sales development|\bbdr\b|\bsdr\b|customer success|client relations|client partner|client advisor|client onboarding|teller|personal banker|relationship banker|wealth relationship|financial advisor|insurance agent|real estate agent|broker|specialty representative|commercial manager|commercial lead|vertrieb)\b|営業|영업/i,
  },

  // --- education. `principal` and bare `trainer` are deliberately absent
  //     ("Principal Consultant", "Personal Trainer").
  {
    jobFunction: 'education',
    confidence: 'high',
    reason: 'education title',
    pattern:
      /\b(?:teacher|instructor|tutor|professor|lecturer|curriculum|school|academic advisor|academic|faculty|teaching assistant|head of school|educator|dean|registrar|admissions|librarian|instructional designer|early childhood|childcare)\b/i,
  },

  // --- operations / supply chain / program management / quality / site leadership
  {
    jobFunction: 'operations',
    confidence: 'high',
    reason: 'operations title',
    pattern:
      /\b(?:operations|operation\s+(?:specialist|manager|lead|coordinator|analyst|associate)|logistics|supply chain|procurement|purchasing|buyer|inventory|fulfillment|dispatch|production supervisor|plant manager|facilities|manufacturing manager|quality assurance|quality control|quality management|site quality|qualit[äa]tssicherung|ehs|environmental health|continuous improvement|six sigma|project manager|project management|program manager|program management|demand planner|production planner|material planner|supply planner|product planner|store manager|retail manager|restaurant manager|general manager|branch manager|shift manager|shift supervisor|fleet manager|warehouse manager)\b|물류|운영/i,
  },

  // --- admin & customer support: deliberately narrow so bare "specialist"/"associate"
  //     do not sweep unrelated strategy/leadership roles.
  {
    jobFunction: 'admin',
    confidence: 'medium',
    reason: 'administrative title',
    pattern:
      /\b(?:administrative assistant|administrative|executive assistant|team assistant|office manager|office administrator|branch administrator|receptionist|front desk|data entry|clerk|customer service|customer support|technical support|support specialist|client support|call center|contact cent(?:er|re)|help desk|service desk|support agent|member services|client services representative|customer experience|coordinator)\b/i,
  },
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
