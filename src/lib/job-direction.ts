/**
 * Canonical job direction vocabulary and provenance-aware classifier (T2 / D1-2).
 *
 * Replaces the legacy `inferDirection()` fallback that labeled every unmatched
 * posting (53.9% of the active catalogue) as `'Finance'`. Unmatched roles now
 * resolve explicitly to `'unknown'` with `origin = 'unknown'` and
 * `confidence = 0`.
 *
 * L1: `jobs_v3.direction` (human-readable label such as 'SDE', 'Finance', 'unknown')
 * L2: `jobs_v3.direction_code` (stable lowercase slug in job_taxonomy)
 * L3: `jobs_v3.direction_origin` ('official' | 'rule' | 'unknown') + `direction_confidence` (0..1)
 */

export const DIRECTION_CODES = [
  'sde',
  'ml_ai',
  'data',
  'pm',
  'quant',
  'finance',
  'ibd_st',
  'consulting',
  'risk',
  'mkt',
  'legal',
  'unknown',
] as const;

export type DirectionCode = (typeof DIRECTION_CODES)[number];
export type DirectionOrigin = 'official' | 'rule' | 'unknown';

export const DERIVE_DIRECTION_FLAG = 'JOBS_DERIVE_DIRECTION';
export const CANONICAL_DIRECTION_FILTER_FLAG = 'JOBS_CANONICAL_DIRECTION';

export function deriveDirectionFieldsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[DERIVE_DIRECTION_FLAG] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
}

export function canonicalDirectionFilterEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[CANONICAL_DIRECTION_FILTER_FLAG] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
}

export const LEGACY_DIRECTION_BY_CODE: Record<DirectionCode, string> = {
  sde: 'SDE',
  ml_ai: 'ML/AI',
  data: 'Data',
  pm: 'PM',
  quant: 'Quant',
  finance: 'Finance',
  ibd_st: 'IBD/S&T',
  consulting: 'Consulting',
  risk: 'Risk',
  mkt: 'MKT',
  legal: 'Legal',
  unknown: 'unknown',
};

export const DIRECTION_LABEL_KEYS: Record<DirectionCode, string> = {
  sde: 'jobs.direction.sde',
  ml_ai: 'jobs.direction.ml_ai',
  data: 'jobs.direction.data',
  pm: 'jobs.direction.pm',
  quant: 'jobs.direction.quant',
  finance: 'jobs.direction.finance',
  ibd_st: 'jobs.direction.ibd_st',
  consulting: 'jobs.direction.consulting',
  risk: 'jobs.direction.risk',
  mkt: 'jobs.direction.mkt',
  legal: 'jobs.direction.legal',
  unknown: 'jobs.enum.notSpecified',
};

function taxonomyKey(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const EXACT_DIRECTION_MAP: Record<string, DirectionCode> = {
  // SDE / Engineering
  sde: 'sde',
  'tech/sde': 'sde',
  fullstack: 'sde',
  'full-stack': 'sde',
  'full stack': 'sde',
  frontend: 'sde',
  'front-end': 'sde',
  'front end': 'sde',
  backend: 'sde',
  'back-end': 'sde',
  'back end': 'sde',
  mobile: 'sde',
  software: 'sde',
  'software engineering': 'sde',
  'software engineer': 'sde',
  engineering: 'sde',
  swe: 'sde',
  devops: 'sde',
  infrastructure: 'sde',
  hardware: 'sde',
  security: 'sde',

  // ML / AI
  'ml/ai': 'ml_ai',
  ml_ai: 'ml_ai',
  'ai/ml': 'ml_ai',
  mle: 'ml_ai',
  ml: 'ml_ai',
  ai: 'ml_ai',
  'machine learning': 'ml_ai',
  'artificial intelligence': 'ml_ai',
  research: 'ml_ai',

  // Data
  data: 'data',
  'data science': 'data',
  analytics: 'data',
  'data & analytics': 'data',
  'business intelligence': 'data',

  // PM
  pm: 'pm',
  product: 'pm',
  'product management': 'pm',
  'product manager': 'pm',
  'program management': 'pm',
  'program manager': 'pm',

  // Quant
  quant: 'quant',
  quantitative: 'quant',
  'quantitative research': 'quant',
  'quant & trading': 'quant',
  trading: 'quant',

  // Finance
  finance: 'finance',
  financial: 'finance',
  accounting: 'finance',
  'corporate finance': 'finance',
  'fp&a': 'finance',
  treasury: 'finance',
  tax: 'finance',
  audit: 'finance',

  // IBD / S&T
  'ibd/s&t': 'ibd_st',
  ibd_st: 'ibd_st',
  ibd: 'ibd_st',
  'investment banking': 'ibd_st',
  'sales and trading': 'ibd_st',
  'sales & trading': 'ibd_st',
  'capital markets': 'ibd_st',
  markets: 'ibd_st',

  // Consulting
  consulting: 'consulting',
  consultant: 'consulting',
  strategy: 'consulting',
  'strategy consulting': 'consulting',
  'management consulting': 'consulting',

  // Risk
  risk: 'risk',
  compliance: 'risk',
  'risk & compliance': 'risk',
  fraud: 'risk',
  regulatory: 'risk',

  // Marketing
  mkt: 'mkt',
  marketing: 'mkt',
  communications: 'mkt',
  brand: 'mkt',
  'growth marketing': 'mkt',
  'public relations': 'mkt',

  // Legal
  legal: 'legal',
  attorney: 'legal',
  lawyer: 'legal',
  counsel: 'legal',
  'general counsel': 'legal',
  paralegal: 'legal',

  // Explicit unknown
  unknown: 'unknown',
  未知: 'unknown',
  未注明: 'unknown',
  未註明: 'unknown',
  other: 'unknown',
  'n/a': 'unknown',
  na: 'unknown',
  'not specified': 'unknown',
  general: 'unknown',
};

export function normalizeDirectionCode(raw: string | null | undefined): DirectionCode | null {
  const key = taxonomyKey(raw);
  if (!key) return null;
  return EXACT_DIRECTION_MAP[key] ?? null;
}

interface DirectionRule {
  code: Exclude<DirectionCode, 'unknown'>;
  pattern: RegExp;
  caseSensitivePattern?: RegExp;
  confidence: number;
  specificity: 'high' | 'medium';
}

const DIRECTION_RULES: DirectionRule[] = [
  {
    code: 'quant',
    pattern: /\b(?:quant(?:itative)?|trading|trader)\b/i,
    confidence: 0.85,
    specificity: 'high',
  },
  {
    code: 'ibd_st',
    pattern: /\b(?:investment banking|ibd|sales\s*(?:&|and)\s*trading|capital markets|equity research|fixed income|mergers\s*(?:&|and)\s*acquisitions)\b/i,
    confidence: 0.85,
    specificity: 'high',
  },
  {
    code: 'risk',
    pattern: /\b(?:risk|compliance|fraud|regulatory)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
  {
    code: 'ml_ai',
    pattern: /\b(?:machine learning|artificial intelligence|ml engineer|ai engineer|deep learning|computer vision|nlp|research scientist)\b/i,
    caseSensitivePattern: /\b(?:AI|ML)\b/,
    confidence: 0.85,
    specificity: 'high',
  },
  {
    code: 'data',
    pattern: /\b(?:data scientist|data analyst|data engineer|analytics engineer|business intelligence|bi analyst|data science|analytics|statistic(?:s|ian)?)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
  {
    code: 'sde',
    pattern: /\b(?:software|developer|swe|devops|sre|site reliability|full[- ]?stack|front[- ]?end|back[- ]?end|platform engineer|infrastructure engineer|cloud engineer|systems engineer|network engineer|security engineer|embedded|firmware|mobile engineer|ios engineer|android engineer)\b/i,
    confidence: 0.85,
    specificity: 'high',
  },
  {
    code: 'sde',
    pattern: /\b(?:engineering|engineer)\b/i,
    confidence: 0.65,
    specificity: 'medium',
  },
  {
    code: 'pm',
    pattern: /\b(?:product manager|product management|product owner|program manager|technical program manager|tpm|product lead)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
  {
    code: 'consulting',
    pattern: /\b(?:management consult(?:ant|ing)|strategy consult(?:ant|ing)|consult(?:ant|ing))\b/i,
    confidence: 0.75,
    specificity: 'medium',
  },
  {
    code: 'mkt',
    pattern: /\b(?:marketing|growth marketing|brand manager|brand marketing|public relations|communications|copywriter|seo|sem|demand generation)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
  {
    code: 'legal',
    pattern: /\b(?:legal|attorney|lawyer|general counsel|corporate counsel|legal counsel|associate counsel|senior counsel|counsel|paralegal|patent)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
  {
    code: 'finance',
    pattern: /\b(?:finance|financial|accountant|accounting|auditor|audit|tax|treasury|controller|fp&a|corporate finance|private equity|venture capital|hedge fund|asset management|wealth management|portfolio manager|credit analyst|actuar(?:y|ial)|underwrit(?:er|ing)|investment analyst|fund accounting)\b/i,
    confidence: 0.80,
    specificity: 'high',
  },
];

// Explicit non-target roles that used to get swept into `Finance` (or leaked via
// department name / weak keyword). Unless the title also explicitly states a
// target role (e.g., "Software Engineer, Healthcare"), classify as `unknown`.
const EXPLICIT_TARGET_OVERRIDE =
  /\b(?:software engineer|software developer|full[- ]?stack|front[- ]?end|back[- ]?end|devops|site reliability|sre|platform engineer|cloud engineer|security engineer|embedded|firmware|data scientist|data analyst|data engineer|machine learning|ml engineer|ai engineer|product manager|quantitative|investment banking|financial analyst|accountant|attorney|legal counsel)\b/i;

const NON_TARGET_TITLE =
  /\b(?:nurse|nurse practitioner|r\.?n\.?|lpn|cna|physician|therapist|pharmacist|pharmacy technician|dental|hygienist|caregiver|home health|phlebotomist|radiolog|sonographer|paramedic|emt|medical assistant|veterinar|social worker|counselor|forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl|driver|warehouse|material handler|machine operator|maintenance technician|assembler|pipefitter|ironworker|roofer|janitor|custodian|housekeeper|housekeeping|cashier|barista|bartender|server|cook|chef|dishwasher|security guard|flight attendant|retail associate|store associate|sales associate|merchandiser|crew member|recruiter|recruiting|talent acquisition|human resources|hr business partner|\bhr\b|people partner|sourcer|data entry|receptionist|administrative assistant|executive assistant|office manager|customer service representative|call center|account executive|sales representative|sales development|business development representative|\bsdr\b|\bbdr\b|inside sales|outside sales|territory manager|real estate agent|insurance agent|loan officer|bank teller|personal banker|teacher|tutor|instructor|professor|teaching assistant|(?:retail|beauty|fashion|bridal|store|sales)\s+consult(?:ant|ing)|(?:stationary|operating|maintenance|field\s+service|civil|structural|mechanical|chemical|petroleum|mining|geotechnical|environmental|facilities|hvac|marine|biomedical|clinical|industrial|manufacturing|packaging|agricultural|piping|welding|building|plant|water|wastewater|traffic|transportation|fire\s+protection|acoustic|commissioning|construction|site|project|sales|pre-?sales)\s+engineer(?:ing)?)\b/i;

const NON_TARGET_DEPARTMENT = new Set([
  'healthcare',
  'trades',
  'hr',
  'sales',
  'operations',
  'education',
  'admin',
]);

function matchDirectionRules(text: string): DirectionRule | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  for (const rule of DIRECTION_RULES) {
    if (rule.pattern.test(cleaned)) return rule;
    if (rule.caseSensitivePattern && rule.caseSensitivePattern.test(cleaned)) return rule;
  }
  return null;
}

export interface DirectionClassificationInput {
  title?: string | null;
  department?: string | null;
  job_function?: string | null;
  explicit_direction?: string | null;
}

export interface DirectionClassificationResult {
  /** Legacy L1 value stored in `jobs_v3.direction` ('SDE', 'Finance', 'unknown', ...). */
  direction: string;
  /** Canonical L2 slug stored in `jobs_v3.direction_code`. */
  directionCode: DirectionCode;
  /** L3 provenance: official | rule | unknown. */
  directionOrigin: DirectionOrigin;
  /** L3 confidence score 0..1. */
  directionConfidence: number;
}

function unknownResult(): DirectionClassificationResult {
  return {
    direction: 'unknown',
    directionCode: 'unknown',
    directionOrigin: 'unknown',
    directionConfidence: 0,
  };
}

/**
 * Resolve direction with L3 provenance. Never falls back to `'Finance'`:
 * unrecognized roles explicitly return `'unknown'`.
 */
export function classifyDirection(
  input: DirectionClassificationInput,
): DirectionClassificationResult {
  const explicitRaw = (input.explicit_direction ?? '').trim();
  if (explicitRaw) {
    const explicitCode = normalizeDirectionCode(explicitRaw);
    if (explicitCode && explicitCode !== 'unknown') {
      return {
        direction: LEGACY_DIRECTION_BY_CODE[explicitCode],
        directionCode: explicitCode,
        directionOrigin: 'official',
        directionConfidence: 1,
      };
    }
  }

  const title = (input.title ?? '').trim();
  const jobFunction = (input.job_function ?? '').trim();
  const department = (input.department ?? '').trim();

  // Guard against false positives (Recruiter in Engineering dept, Nurse, etc.).
  if (title && NON_TARGET_TITLE.test(title) && !EXPLICIT_TARGET_OVERRIDE.test(title)) {
    return unknownResult();
  }

  // Evaluate official upstream `job_function` / `department` first.
  const exactFunction = normalizeDirectionCode(jobFunction);
  const exactDepartment = normalizeDirectionCode(department);
  let officialCode: Exclude<DirectionCode, 'unknown'> | null = null;
  let officialConfidence = 0;

  if (exactFunction && exactFunction !== 'unknown') {
    officialCode = exactFunction;
    officialConfidence = 0.9;
  } else if (exactDepartment && exactDepartment !== 'unknown') {
    officialCode = exactDepartment;
    officialConfidence = 0.9;
  } else {
    const structuredText = [jobFunction, department].filter(Boolean).join(' ');
    const structuredRule = matchDirectionRules(structuredText);
    if (structuredRule) {
      officialCode = structuredRule.code;
      officialConfidence = 0.85;
    }
  }

  const titleRule = matchDirectionRules(title);
  if (titleRule) {
    if (officialCode && officialCode === titleRule.code) {
      return {
        direction: LEGACY_DIRECTION_BY_CODE[titleRule.code],
        directionCode: titleRule.code,
        directionOrigin: 'official',
        directionConfidence: 0.95,
      };
    }
    // Role title beats a conflicting cost-center department (e.g. Software Engineer in Finance).
    const confidence = officialCode && titleRule.specificity === 'high'
      ? Math.max(0.75, titleRule.confidence - 0.05)
      : titleRule.confidence;
    return {
      direction: LEGACY_DIRECTION_BY_CODE[titleRule.code],
      directionCode: titleRule.code,
      directionOrigin: 'rule',
      directionConfidence: Number(confidence.toFixed(2)),
    };
  }

  // If the title did not match any target rule and the upstream function is an
  // explicit non-target bucket (e.g., job_function='hr' or 'healthcare'), stay unknown.
  if (NON_TARGET_DEPARTMENT.has(taxonomyKey(jobFunction))) {
    return unknownResult();
  }

  if (officialCode) {
    return {
      direction: LEGACY_DIRECTION_BY_CODE[officialCode],
      directionCode: officialCode,
      directionOrigin: 'official',
      directionConfidence: officialConfidence,
    };
  }

  return unknownResult();
}

export function formatDirectionCode(
  raw: string | null | undefined,
  t: (key: string) => string,
): string | null {
  const code = normalizeDirectionCode(raw);
  if (!code) return null;
  return t(DIRECTION_LABEL_KEYS[code]);
}
