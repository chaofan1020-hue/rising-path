/**
 * Stage S9 · High-precision two-level job specialty taxonomy & classifier.
 *
 * Replaces the coarse 12-bucket `job_function` filter with a focused,
 * student-centric two-level taxonomy:
 *   - `tech`    (14 specialized CS & Tech tracks in 4 micro-groups)
 *   - `finance` (9 specialized Finance tracks in 4 micro-groups)
 *   - `other`   (6 lightweight flat white-collar business tracks, collapsed in UI)
 *
 * Key precision invariants (zero AI, 100% deterministic):
 *   1. Split core role segment (`coreTitle`) from department / business-unit
 *      suffix (`contextTitle`) while skipping pure corporate-rank / cohort
 *      prefixes ("VP", "AVP", "2027 Summer Intern", "Stage 2027", "VIE").
 *   2. Hard negative role guards reject non-target physical engineering
 *      (mechanical/civil/M&E/STP/aerospace/CAD), retail bank branches,
 *      trucking/property claims, clinical/healthcare, trades, and IT helpdesk
 *      BEFORE any Tech or Finance rule can fire.
 *   3. Department-leak isolation: "Customer Success Manager - AI Solution" or
 *      "Management Accounting Analyst - AI & Data Division" classify strictly
 *      by their core role, never by the department suffix.
 *   4. Multi-label `tracks: SpecialtyTrack[]` supports genuine cross-specialty
 *      roles (e.g., C++ Quant Developer -> ['cs_backend', 'fin_quant']) while
 *      leaving unrelated roles empty (`[]`) — never guessing a fallback bucket.
 */

export const SPECIALTY_DOMAINS = ['tech', 'finance', 'other'] as const;
export type SpecialtyDomain = (typeof SPECIALTY_DOMAINS)[number];

export const TECH_SPECIALTY_TRACKS = [
  'cs_swe',
  'cs_backend',
  'cs_frontend',
  'cs_fullstack',
  'cs_mobile',
  'cs_qa_sdet',
  'cs_ai_ml',
  'cs_data_science',
  'cs_data_eng',
  'cs_data_analyst',
  'cs_infra_cloud',
  'cs_security',
  'cs_embedded_chip',
  'cs_pm_design',
] as const;

export const FINANCE_SPECIALTY_TRACKS = [
  'fin_ibd_cm',
  'fin_pe_vc',
  'fin_quant',
  'fin_st_trading',
  'fin_am_research',
  'fin_corp_fpa',
  'fin_risk_actuary',
  'fin_corp_banking',
  'fin_acct_audit_tax',
] as const;

export const OTHER_SPECIALTY_TRACKS = [
  'other_consulting',
  'other_marketing',
  'other_sales',
  'other_operations',
  'other_legal',
  'other_hr',
] as const;

export const SPECIALTY_TRACK_VALUES = [
  ...TECH_SPECIALTY_TRACKS,
  ...FINANCE_SPECIALTY_TRACKS,
  ...OTHER_SPECIALTY_TRACKS,
] as const;

export type TechSpecialtyTrack = (typeof TECH_SPECIALTY_TRACKS)[number];
export type FinanceSpecialtyTrack = (typeof FINANCE_SPECIALTY_TRACKS)[number];
export type OtherSpecialtyTrack = (typeof OTHER_SPECIALTY_TRACKS)[number];
export type SpecialtyTrack = (typeof SPECIALTY_TRACK_VALUES)[number];

export const DOMAIN_TO_TRACKS: Record<SpecialtyDomain, readonly SpecialtyTrack[]> = {
  tech: TECH_SPECIALTY_TRACKS,
  finance: FINANCE_SPECIALTY_TRACKS,
  other: OTHER_SPECIALTY_TRACKS,
};

const TRACK_DOMAIN_MAP: Record<SpecialtyTrack, SpecialtyDomain> = {
  cs_swe: 'tech',
  cs_backend: 'tech',
  cs_frontend: 'tech',
  cs_fullstack: 'tech',
  cs_mobile: 'tech',
  cs_qa_sdet: 'tech',
  cs_ai_ml: 'tech',
  cs_data_science: 'tech',
  cs_data_eng: 'tech',
  cs_data_analyst: 'tech',
  cs_infra_cloud: 'tech',
  cs_security: 'tech',
  cs_embedded_chip: 'tech',
  cs_pm_design: 'tech',
  fin_ibd_cm: 'finance',
  fin_pe_vc: 'finance',
  fin_quant: 'finance',
  fin_st_trading: 'finance',
  fin_am_research: 'finance',
  fin_corp_fpa: 'finance',
  fin_risk_actuary: 'finance',
  fin_corp_banking: 'finance',
  fin_acct_audit_tax: 'finance',
  other_consulting: 'other',
  other_marketing: 'other',
  other_sales: 'other',
  other_operations: 'other',
  other_legal: 'other',
  other_hr: 'other',
};

export function specialtyDomainOfTrack(track: SpecialtyTrack): SpecialtyDomain {
  return TRACK_DOMAIN_MAP[track];
}

export function expandDomainsToTracks(
  domains: readonly SpecialtyDomain[],
  tracks: readonly SpecialtyTrack[],
): SpecialtyTrack[] {
  const out = new Set<SpecialtyTrack>(tracks);
  for (const domain of domains) {
    for (const track of DOMAIN_TO_TRACKS[domain] ?? []) {
      out.add(track);
    }
  }
  return SPECIALTY_TRACK_VALUES.filter((t) => out.has(t));
}

export interface JobSpecialtyInput {
  title?: string | null;
  department?: string | null;
  company?: string | null;
}

export interface JobSpecialtyResult {
  domain: SpecialtyDomain | null;
  tracks: SpecialtyTrack[];
  reason: string | null;
}

export interface ExtractedTitleParts {
  fullTitle: string;
  coreTitle: string;
  contextTitle: string;
}

// Pure corporate rank / program / cohort prefixes that contain no role noun of
// their own ("VP – Markets Trading", "2027 Summer Intern - Backend", "Stage 2027 - Data Scientist").
const PURE_PREFIX_SEGMENT =
  /^(?:(?:senior|junior|sr\.?|jr\.?|lead|staff|principal|assistant|associate|executive|managing|regional|global|group|head|chief|graduate|early\s+career|entry[- ]?level|experienced|campus|summer|fall|autumn|spring|winter|off[- ]?cycle|co-?op|202[4-9]|f\/m\/x|h\/f|m\/w\/d|w\/m\/d|m\/f\/d|d\/f\/m|f\/h)\b[\s,./()#-]*|(?:\b(?:vp|avp|svp|evp|ed|md|vice\s+president|director|associate|analyst|intern|internship|apprentice|trainee|fellow|working\s+student|werkstudent|stage|stagiaire|alternance|vie|program|programme|scheme|graduate\s+program|impact\s+graduate|#?core\s+digital\s+campus|new\s+grad(?:uate)?)\b[\s,./()#-]*))+$/i;

const REGION_OR_WORKMODE_ONLY_SEGMENT =
  /^(?:remote|hybrid|onsite|on[- ]?site|us|usa|uk|eu|apac|emea|americas|global|north\s+america|europe|london|new\s+york|singapore|tokyo|sydney|toronto|hong\s+kong|seattle|san\s+francisco|austin|boston|chicago|munich|berlin|paris|amsterdam|dublin|zurich|202[4-9]\s+start|start\s+202[4-9]|f\/m\/x|m\/w\/d|w\/m\/d|h\/f|f\/h|\d+\s+(?:months?|mois|monate?|weeks?|semaines?)|\d+\s+year\s+fixed\s+term|qualit[ée])$/i;

export function extractTitleParts(rawTitle: string | null | undefined, department?: string | null): ExtractedTitleParts {
  const fullTitle = (rawTitle ?? '').replace(/\s+/g, ' ').trim();
  const dept = (department ?? '').replace(/\s+/g, ' ').trim();
  if (!fullTitle) {
    return { fullTitle: '', coreTitle: '', contextTitle: dept };
  }

  // Strip trailing parenthetical gender/locale tags like "(m/w/d)", "(h/f)", "(Remote)"
  const stripped = fullTitle
    .replace(/\s*\((?:m\/w\/d|w\/m\/d|m\/f\/d|f\/m\/x|h\/f|f\/h|all\s+genders|remote|hybrid|onsite|on[- ]?site|us|uk|sg|hk|jp|kr|eu)\)\s*$/i, '')
    .trim();

  // Split on standard enterprise title separators (" - ", " | ", "; ", ": ", " – ", " — ")
  const rawSegments = stripped
    .split(/\s+(?:-|–|—|\|)\s+|;\s+|:\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSegments.length <= 1) {
    // Also handle "VP, Colleague Engagement & Programs" or "Associate, Application Support"
    const commaMatch = /^([^,]{2,36}),\s+(.+)$/.exec(stripped);
    if (commaMatch && PURE_PREFIX_SEGMENT.test(commaMatch[1].trim())) {
      return {
        fullTitle,
        coreTitle: commaMatch[2].trim(),
        contextTitle: dept,
      };
    }
    return { fullTitle, coreTitle: stripped, contextTitle: dept };
  }

  let coreIdx = 0;
  while (
    coreIdx < rawSegments.length - 1
    && (PURE_PREFIX_SEGMENT.test(rawSegments[coreIdx]) || REGION_OR_WORKMODE_ONLY_SEGMENT.test(rawSegments[coreIdx]))
  ) {
    coreIdx += 1;
  }

  let coreTitle = rawSegments[coreIdx];
  // If coreTitle starts with "VP, ..." or "Associate, ...", unwrap pure rank prefix.
  const innerComma = /^([^,]{2,36}),\s+(.+)$/.exec(coreTitle);
  if (innerComma && PURE_PREFIX_SEGMENT.test(innerComma[1].trim())) {
    coreTitle = innerComma[2].trim();
  }

  const contextParts: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    if (i !== coreIdx) contextParts.push(rawSegments[i]);
  }
  if (dept) contextParts.push(dept);

  return {
    fullTitle,
    coreTitle,
    contextTitle: contextParts.join(' | '),
  };
}

// ---------------------------------------------------------------------------
// Hard exclusion guards
// ---------------------------------------------------------------------------

/** Clinical, trades, manual labor, hospitality, school/training: never Tech/Finance/Other-Biz. */
const HARD_GLOBAL_NON_TARGET =
  /\b(?:nurse|nurse practitioner|nursing|r\.?n\b|lpn\b|cna\b|therapist|physical therapy|occupational therapy|speech[- ]language|physician|doctor|surgeon|clinician|patient\s+care|pharmacist|pharmacy\s+tech|dentist|dental|optometrist|optician|audiologist|radiolog\w*|radiographer|sonograph\w*|caregiver|home\s+health|behavior\s+technician|bcba|\brbt\b|hospice|veterinar\w*|vet\s+tech|phlebotom\w*|paramedic|\bemt\b|psychologist|psychiatrist|social\s+worker|counselor|midwife|physiotherapist|medical\s+assistant|clinical\s+research\s+associate|\bcra\b|clinical\s+trial|clinical\s+coordinator|forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl\b|truck\s+driver|delivery\s+driver|warehouse\s+(?:associate|worker|operator|clerk)|material\s+handler|machine\s+operator|cnc\s+operator|plant\s+operator|production\s+operator|manufacturing\s+operator|maintenance\s+(?:technician|mechanic|worker)|janitor|custodian|housekeeper|housekeeping|groundskeeper|landscap\w*|cook\b|chef\b|baker\b|barista|bartender|dishwasher|security\s+guard|security\s+officer|cashier|store\s+associate|retail\s+associate|sales\s+associate|crew\s+member|stocker|picker|packer|sorter|cleaner|porter|courier|baggage\s+handler|flight\s+attendant|handyman|barber|cosmetologist|teacher|professor|lecturer|postdoc(?:toral)?|teaching\s+assistant|school\s+(?:counselor|nurse|principal)|childcare|early\s+childhood|call\s+center|training\s+(?:specialist|manager|lead|coordinator|advisor)|delivery\s+trainer|krankenschwester|krankenpfleger|pflegefachkraft|infirmier|infirmi[èe]re|chauffeur|cuisinier|boulanger|lagerist|elektriker|mechaniker)\b/i;

/** Core-title physical / MEP / aerospace / industrial engineering guard. */
const PHYSICAL_ENG_CORE =
  /\b(?:mechanical|electrical|civil|structural|chemical|manufacturing|plant|process\s+engineer|commissioning|field\s+service|hvac|m&e|\bstp\b|cad\s+drafter|\bdrafter\b|piping|welding|construction|geotechnical|environmental|industrial\s+engineer|aerospace|propulsion|fluid\s+system|fluid\s+engineer|thermal|customer\s+quality|supplier\s+quality|facility|facilities|maintenance|packaging\s+engineer|nuclear|power\s+system|substation|grid\s+engineer|solar\s+engineer|wind\s+engineer|mining|petroleum|drilling|metallurg\w*|materials?\s+engineer|biomedical|automotive|chassis|powertrain|acoustic|fire\s+protection|water\s+engineer|wastewater|traffic\s+engineer|rail\s+engineer|marine\s+engineer|naval|legal\s+engineer|mechatronics|stationary\s+engineer|operating\s+engineer|building\s+engineer|commissioning\s+engineer|test\s+and\s+commissioning|testing\s+and\s+commissioning|reliability\s+engineer(?!.*site)|quality\s+engineer(?!.*(?:software|automation|qa|test\s+automation))|sales\s+engineer|pre-?sales\s+engineer|field\s+application(?:s)?\s+engineer|application(?:s)?\s+engineer(?!.*(?:software|web|cloud|java|python|backend|frontend|full[- ]?stack)))\b/i;

const EXPLICIT_CS_OVERRIDE =
  /\b(?:software|firmware|embedded|cloud|devops|devsecops|mlops|aiops|backend|back[- ]?end|frontend|front[- ]?end|full[- ]?stack|fullstack|site\s+reliability|\bsre\b|\bsdet\b|cybersecurity|cyber\s+security|appsec|infosec|machine\s+learning|deep\s+learning|computer\s+vision|\bnlp\b|\bllm\b|data\s+engineer|data\s+scien\w*|analytics\s+engineer|asic|fpga|vlsi|\brtl\b|silicon|chip\s+design|cryocmos|analog\s+ic|digital\s+ic|ios\b|android\b|mobile\s+(?:engineer|developer)|kubernetes|distributed\s+systems?)\b/i;

/** Non-R&D IT support / ERP functional / corporate non-tech roles in coreTitle. */
const NON_TECH_ROLE_CORE =
  /\b(?:customer\s+success|account\s+executive|account\s+manager|account\s+director|sales\s+(?:rep|representative|director|manager|lead|leader|specialist|executive|development)|\bsdr\b|\bbdr\b|business\s+development|recruiter|recruiting|talent\s+acquisition|human\s+resources|\bhrbp\b|\bhr\b|people\s+partner|colleague\s+engagement|help\s?desk|service\s+desk|desktop\s+support|application\s+support|it\s+support|technical\s+support|support\s+(?:specialist|representative|agent|associate|coordinator)|data\s+entry|administrative|executive\s+assistant|office\s+manager|receptionist|marketing|brand\s+manager|copywriter|content\s+(?:writer|manager|strategist|creator|editor)|social\s+media|public\s+relations|accountant|accounting|auditor(?!.*(?:cyber|ciberseguridad|security))|tax\s+(?:manager|analyst|associate|intern|specialist|director|project)|financial\s+analyst|finance\s+(?:manager|director|associate|intern|lead|specialist)|fp&a|investment\s+(?:analyst|associate|banker)|equity\s+research|credit\s+research|portfolio\s+manager|treasury\s+(?:analyst|manager)|actuar\w*|underwrit\w*|attorney|lawyer|counsel|paralegal|banking\s+center|financial\s+center|branch\s+manager|claims\s+adjuster|teller|loan\s+officer|workday\s+associate|salesforce\s+(?:cpq|clm|admin)|sap\s+functional|product\s+solution\s+architect|solutions?\s+architect|solutions?\s+consultant|technical\s+marketing|customer\s+experience|store\s+manager|ai\s+trainer|ai\s+research\s+contributor)\b/i;

/** Primary role (before first comma) that is unambiguously corporate finance, blocking Tech dept leakage (e.g. "Senior Financial Analyst, Technical Infrastructure"). */
const PRIMARY_FINANCE_ROLE_HEAD =
  /\b(?:financial\s+analyst|finance\s+(?:manager|director|associate|intern|lead|specialist)|fp&a|accountant|accounting|internal\s+auditor|tax\s+(?:manager|analyst|associate|intern|specialist|director)|equity\s+research|credit\s+research|investment\s+bank(?:er|ing)|underwrit\w*|actuar\w*|treasury\s+(?:analyst|manager|specialist))\b/i;

/** Retail bank branch, claims, estimator, payroll/AP/AR, IT-cyber/security/ERP/Trust&Safety: never Finance. */
const NON_FINANCE_ROLE_CORE =
  /\b(?:banking\s+center|financial\s+center|branch\s+(?:manager|leader|supervisor|administrator|associate)|personal\s+bank(?:er|ing)|relationship\s+banker|retail\s+bank(?:er|ing)|teller|claims\s+(?:adjuster|specialist|representative|handler)|property\s+claims|auto\s+claims|loan\s+(?:processor|officer|originator|consultant)|mortgage\s+(?:loan|originator|processor|advisor|consultant)|collections?\s+(?:specialist|agent|representative|analyst)|billing\s+(?:specialist|clerk|coordinator|analyst)|cost\s+estimator|quantity\s+surveyor|\bestimator\b|ciberseguridad|cybersecurity|cyber\s+security|information\s+security|it\s+audit|quality\s+audit|safety\s+audit|energy\s+audit|supplier\s+audit|health\s+and\s+safety\s+audit|supply\s+chain\s+(?:risk|audit|quality)|security\s+(?:risk|assurance|audit|analyst|industry)|account\s+security|adc\s+security|studios?\s+risk|production\s+risk|quality\s+assurance|trust\s+(?:&|and)\s+safety|platform\s+responsibility|frontier\s+risk|product\s+risk|solutions?\s+architect|\bsr\.?\s+sa\b|erp\s+controls|sap\s+(?:finance|fi-|analytics|group\s+reporting|transformation|functional)|workday\s+financials|ibm\s+maximo|sustaining\s+engineering|ai\s+trainer|ai\s+research\s+contributor|clinical|ehs\b|environmental\s+health|payroll\s+(?:specialist|clerk|coordinator|administrator)|accounts\s+payable|accounts\s+receivable|bookkeep\w*|insurance\s+agent|financial\s+advisor|wealth\s+relationship|regional\s+brokerage\s+consultant|brokerage\s+consultant|business\s+banking\s+sales|colleague\s+engagement|director\s+analyst)\b/i;

/** Pure software/AI/PM/Security/Infra roles stay in Tech unless explicitly Quant/Algo/Trading Dev. */
const PURE_SOFTWARE_ROLE_CORE =
  /\b(?:software\s+engineer|software\s+developer|software\s+development\s+engineer|\bswe\b|\bsde\b|full[- ]?stack|front[- ]?end|back[- ]?end|devops|site\s+reliability|\bsre\b|cloud\s+engineer|infrastructure\s+engineer|platform\s+engineer|security\s+(?:engineer|analyst|architect|specialist|manager|director|lead)|cloud\s+security|appsec|cyber\/?technology|it\s+security|mobile\s+engineer|ios\s+engineer|android\s+engineer|qa\s+engineer|\bsdet\b|data\s+engineer|data\s+scientist|data\s+architect|data\s+architecture|data\s+infra|database\s+administrator|\bdba\b|ux\s+designer|product\s+designer|product\s+manager|product\s+mgr|product\s+owner|technical\s+program\s+manager|technical\s+infrastructure|technical\s+architecture|solutions?\s+architect|applied\s+machine\s+learning|machine\s+learning|deep\s+learning|applied\s+scientist|research\s+scientist|computer\s+vision|natural\s+language\s+processing|\bllm\b|visual\s+generation|multimodal\s+(?:evaluation|generation|model)|agent\s+evaluation|ai\s+engineer(?:ing)?|ml\s+engineer(?:ing)?|engineering\s+(?:lead|manager|director))\b/i;

const EXPLICIT_QUANT_DEV_BRIDGE =
  /\b(?:quant(?:itative)?\s+(?:developer|engineer|software|programmer|c\+\+|python|research)|real[- ]?time\s+trading|low[- ]?latency\s+trading|electronic\s+trading|algorithmic\s+trading|algo\s+trading|high[- ]?frequency\s+trading|\bhft\b|systematic\s+trading|strats?\s+(?:developer|engineer))\b/i;

// ---------------------------------------------------------------------------
// Tech & CS Sub-Track Rules (14 specialized tracks)
// ---------------------------------------------------------------------------

interface TrackRule {
  track: SpecialtyTrack;
  reason: string;
  /** Match against `coreTitle` (primary). */
  corePattern?: RegExp;
  /** Case-sensitive match against `coreTitle` (e.g., AI / ML / LLM acronyms). */
  coreCasePattern?: RegExp;
  /** Optional match against fullTitle (only when coreTitle passes domain guard). */
  fullPattern?: RegExp;
  /** Optional exclusion on coreTitle or fullTitle. */
  excludeCore?: RegExp;
  excludeFull?: RegExp;
}

const TECH_SPECIFIC_RULES: TrackRule[] = [
  // 1. Backend
  {
    track: 'cs_backend',
    reason: 'backend role',
    corePattern:
      /\b(?:back[- ]?end|backend|server[- ]?side|distributed\s+systems?|microservices?\s+(?:engineer|developer)|api\s+(?:engineer|developer)|systems?\s+software\s+engineer|golang\s+(?:engineer|developer)|go\s+(?:engineer|developer)|java\s+(?:software\s+)?(?:engineer|developer)|python\s+(?:software\s+)?(?:engineer|developer)|c\+\+\s+(?:software\s+)?(?:engineer|developer)|rust\s+(?:software\s+)?(?:engineer|developer)|node\.?js\s+(?:engineer|developer)|ruby\s+(?:on\s+rails\s+)?(?:engineer|developer)|php\s+(?:engineer|developer)|spring\s+boot\s+(?:engineer|developer)|core\s+infrastructure\s+software|storage\s+systems?\s+engineer|database\s+engine\s+engineer)\b|(?<![a-z0-9])\.net\s+(?:software\s+)?(?:engineer|developer)\b/i,
    excludeCore: /\b(?:front[- ]?end|frontend|full[- ]?stack|fullstack|qa|test|sdet)\b/i,
  },
  // 2. Frontend
  {
    track: 'cs_frontend',
    reason: 'frontend role',
    corePattern:
      /\b(?:front[- ]?end\s+(?:software\s+)?(?:engineer|developer|architect|lead|intern)|frontend\s+(?:software\s+)?(?:engineer|developer|architect|lead|intern)|ui\s+(?:software\s+)?(?:engineer|developer)|web\s+(?:software\s+)?(?:engineer|developer)|react(?:\.?js)?\s+(?:engineer|developer)|angular\s+(?:engineer|developer)|vue(?:\.?js)?\s+(?:engineer|developer)|javascript\s+(?:engineer|developer)|typescript\s+(?:engineer|developer)|next\.?js\s+(?:engineer|developer))\b/i,
    excludeCore: /\b(?:full[- ]?stack|fullstack|back[- ]?end|backend|process\s+engineering|wafer|semiconductor|fab\b|hardware|rtl|asic|signal|power\s+integrity|data\s+center|technician)\b/i,
    excludeFull: /\b(?:process\s+engineering|wafer|semiconductor|rtl\s+design|hardware|signal\/?\s*power)\b/i,
  },
  // 3. Full-Stack
  {
    track: 'cs_fullstack',
    reason: 'fullstack role',
    corePattern: /\b(?:full[- ]?stack|fullstack)\b/i,
    fullPattern: /\b(?:software\s+engineer|developer)\b.*(?:(?<![a-z0-9])\.net\/react|\b(?:react\/node|java\/react|python\/react|typescript\/python))\b/i,
  },
  // 4. Mobile
  {
    track: 'cs_mobile',
    reason: 'mobile role',
    corePattern:
      /\b(?:(?:ios|android|mobile|react\s+native|flutter|swift|kotlin)\s+(?:software\s+)?(?:engineer|developer|architect|lead|intern)|(?:software\s+)?(?:engineer|developer)\s*[-–,(]\s*(?:ios|android|mobile|flutter|react\s+native))\b/i,
  },
  // 5. QA / SDET (software testing only)
  {
    track: 'cs_qa_sdet',
    reason: 'software qa/sdet role',
    corePattern:
      /\b(?:sdet|software\s+(?:development\s+)?engineer\s+in\s+test|software\s+test\s+(?:development\s+)?engineer|qa\s+automation|test\s+automation\s+engineer|automation\s+test\s+engineer|qa\s+(?:engineer|analyst|lead|manager|specialist)|quality\s+assurance\s+(?:engineer|analyst|lead)|software\s+quality\s+(?:engineer|assurance)|automation\s+tester)\b/i,
    excludeFull: /\b(?:manufacturing|clinical|plant|supplier|food|pharma|customer\s+quality|commissioning|aerospace|mechanical|electrical|civil|warehouse|shift\s+\d|qa\s+compliance)\b/i,
  },
  // 6. AI / ML / LLM
  {
    track: 'cs_ai_ml',
    reason: 'ai/ml role',
    corePattern:
      /\b(?:applied\s+machine\s+learning|machine\s+learning|ml\s+(?:engineer|scientist|researcher|architect|developer|intern|infra)|ai\s+(?:engineer(?:ing)?|software\s+engineer|scientist|researcher|research\s+engineer|research\s+intern|architect|platform\s+engineer|infrastructure\s+engineer|systems?\s+engineer|agent\s+(?:engineer|project\s+intern)|automation\s+engineer|developer)|deep\s+learning|computer\s+vision|\bnlp\b|natural\s+language\s+processing|\bllm\b\s+(?:engineer|scientist|researcher|intern|infra)|generative\s+ai\s+(?:engineer|scientist|developer|architect)|genai\s+(?:engineer|scientist|developer)|visual\s+generation|multimodal\s+(?:evaluation|generation|model)|agent\s+evaluation|research\s+scientist|applied\s+scientist|applied\s+science|ai\s+research(?!\s+contributor)|mlops|aiops|foundation\s+model|reinforcement\s+learning|student\s+researcher|(?:ml|machine\s+learning|deep\s+learning|nlp|llm|computer\s+vision|robotics|multimodal)\s+research\s+intern)\b/i,
    fullPattern:
      /\b(?:member\s+of\s+technical\s+staff|mts\s*\d*|software\s+(?:systems?\s+)?engineer|research\s+intern|student\s+researcher)\b.*\b(?:ai\s+software|ai\s+platform|ai\s+frameworks?|agentic\s+ai|agent\s+engine|foundation\s+model|multimodal|machine\s+learning|deep\s+learning|llm|computer\s+vision|nlp)\b/i,
    excludeCore:
      /\b(?:quant(?:itative)?\s+research|product\s+manager|product\s+owner|program\s+manager|customer\s+success|sales|account|marketing|accounting|recruiter|hr|legal|counsel|clinical|biology|chemist|biochemist|pharmac|investigator|ux\s+researcher|market\s+research|equity\s+research|credit\s+research|investment\s+research|macro\s+research|fixed\s+income\s+research|commodity|solutions?\s+architect|consulting\s+practice|ai\s+research\s+contributor|ai\s+trainer)\b/i,
    excludeFull: /\b(?:quant(?:itative)?\s+research|clinical\s+research|drug\s+discovery\s+chemist|wet\s+lab|ux\s+research|market\s+research|credit\s+research|equity\s+research|investment\s+research|ai\s+research\s+contributor|ai\s+trainer)\b/i,
  },
  // 7. Data Science
  {
    track: 'cs_data_science',
    reason: 'data science role',
    corePattern:
      /\b(?:data\s+scientist|data\s+science|decision\s+scientist|applied\s+statistician|quantitative\s+ux\s+researcher|statistical\s+model(?:er|ler))\b/i,
    excludeCore: /\b(?:clinical|marketing\s+sales|recruiter)\b/i,
  },
  // 8. Data Engineering
  {
    track: 'cs_data_eng',
    reason: 'data engineering role',
    corePattern:
      /\b(?:data\s+engineer|analytics\s+engineer|data\s+platform\s+engineer|data\s+warehouse\s+(?:engineer|developer|architect)|etl\s+(?:engineer|developer)|big\s+data\s+(?:engineer|developer)|spark\s+(?:engineer|developer)|databricks\s+(?:engineer|developer|architect)|snowflake\s+(?:engineer|developer|architect)|data\s+pipeline\s+engineer|data\s+architect|database\s+engineer|streaming\s+data\s+engineer)\b/i,
    excludeCore: /\b(?:sales|account|marketing|data\s+entry|data\s+steward|data\s+governance|data\s+quality|data\s+integrity)\b/i,
  },
  // 9. Data Analytics & BI
  {
    track: 'cs_data_analyst',
    reason: 'data/bi analyst role',
    corePattern:
      /\b(?:data\s+analyst|data\s+analytics|business\s+intelligence(?:\s+(?:analyst|engineer|developer|manager|lead|specialist))?|\bbi\s+(?:analyst|developer|engineer|lead|manager)|\bbie\b|product\s+analyst|product\s+analytics|analytics\s+(?:analyst|manager|lead|specialist)|insights?\s+analyst|sql\s+analyst|reporting\s+analyst|marketing\s+analytics|growth\s+analyst|commercial\s+&\s+data\s+analytics|modelling\s+and\s+data\s+analytics)\b/i,
    excludeCore:
      /\b(?:financial|credit|equity|investment|portfolio|treasury|risk|fraud|aml|kyc|clinical|financial\s+crimes|(?<!business\s)intelligence\s+analyst|pricing\s+analyst|workday|hris|master\s+data|data\s+integrity|data\s+entry|accounting|tax|audit)\b/i,
  },
  // 10. Infra / Cloud / DevOps / SRE
  {
    track: 'cs_infra_cloud',
    reason: 'infra/cloud/devops/sre role',
    corePattern:
      /\b(?:devops|devsecops|site\s+reliability|\bsre\b|cloud\s+(?:engineer|architect|infrastructure|platform|systems?)|infrastructure\s+(?:engineer|architect|specialist|lead)|platform\s+(?:engineer|architect)|kubernetes\s+(?:engineer|architect)|network\s+(?:engineer|architect|administrator)|systems?\s+administrator|sysadmin|linux\s+(?:engineer|administrator)|database\s+administrator|\bdba\b|release\s+engineer|build\s+engineer|production\s+engineer|traffic\s+architecture|technical\s+infrastructure)\b/i,
    fullPattern: /\b(?:software\s+engineer|backend\s+software\s+engineer)\b.*\b(?:\bsre\b|technical\s+infrastructure|cloud\s+infrastructure|kubernetes|devops|traffic\s+architecture)\b/i,
    excludeCore:
      /\b(?:aerospace|mechanical|electrical|civil|fluid|propulsion|weapon|radar|manufacturing|industrial|automotive|hvac|building|facility|facilities|sales|solutions?\s+architect|consulting)\b/i,
    excludeFull: /\b(?:government\s+consulting|water\s+infrastructure|transport\s+infrastructure|civil\s+infrastructure)\b/i,
  },
  // 11. Cybersecurity
  {
    track: 'cs_security',
    reason: 'cybersecurity role',
    corePattern:
      /\b(?:security\s+(?:engineer|architect|analyst|researcher|developer|lead|manager|director)|cybersecurity|cyber\s+security|infosec|information\s+security|appsec|application\s+security|cloud\s+security|product\s+security|offensive\s+security|penetration\s+tester|pentester|red\s+team|blue\s+team|soc\s+analyst|threat\s+(?:intelligence|hunter|analyst|researcher)|devsecops|cryptograph\w*|ciberseguridad|it\s+security|security\s+auditor|it\s+audit|technology\s+(?:internal\s+)?audit)\b/i,
    excludeCore: /\b(?:guard|patrol|physical\s+security|regional\s+security|corporate\s+security|campus\s+security|site\s+security|executive\s+protection|loss\s+prevention|asset\s+protection|securities|social\s+security|food\s+security|homeland\s+security|protective\s+intel)\b/i,
    excludeFull: /\b(?:regional\s+security\s+operations|physical\s+security|campus\s+security|\bdcs\b|global\s+security\s+operations\s+center)\b/i,
  },
  // 12. Embedded / Silicon / Chip / Robotics
  {
    track: 'cs_embedded_chip',
    reason: 'embedded/silicon/robotics role',
    corePattern:
      /\b(?:embedded(?:\s+software|\s+systems?|\s+linux|\s+firmware)?\s+(?:engineer|developer|architect|intern)|firmware\s+(?:engineer|developer|architect|intern)|asic\b|fpga\b|vlsi\b|\brtl\b|silicon\s+(?:engineer|architect|design|validation|verification)|chip\s+(?:design|architect|engineer)|soc\s+(?:design|verification|architect|engineer)|analog\s+ic\s+designer|digital\s+ic\s+designer|ic\s+design|cmos\b|cryocmos|device\s+modeling\s+engineer|design\s+verification\s+engineer|physical\s+design\s+engineer|gpu\s+(?:architect|engineer|verification)|cpu\s+(?:architect|engineer|verification)|hardware\s+(?:engineer|architect|verification|design)|robotics\s+(?:software\s+)?engineer|perception\s+engineer|autonomy\s+engineer|semiconductor\s+(?:engineer|process|device))\b/i,
    excludeCore: /\b(?:director\s+analyst|sales|marketing|recruiter|technician|operator|assembler)\b/i,
  },
  // 13. Tech PM / TPM / UX Design
  {
    track: 'cs_pm_design',
    reason: 'tech pm/tpm/ux role',
    corePattern:
      /\b(?:product\s+manager|product\s+mgr|product\s+management|product\s+owner|technical\s+program\s+manager|\btpm\b|product\s+designer|ux\s+designer|ui\/ux|ux\/ui|user\s+experience\s+designer|ux\s+researcher|user\s+researcher|interaction\s+designer|design\s+systems?\s+(?:designer|lead|manager)|product\s+lead|group\s+product\s+manager|head\s+of\s+product|vp\s+of\s+product|director\s+of\s+product)\b/i,
    excludeCore:
      /\b(?:product\s+marketing|product\s+sales|slsprsn|salesperson|deposit\s+product|loan\s+product|mortgage|credit\s+card|insurance|pharma|medical|clinical|photon-counting|analog\s+ic|ic\s+designer|interior\s+designer|fashion\s+designer|store|merchandis|fraud\s+and\s+disputes)\b/i,
    excludeFull:
      /\b(?:deposit\s+product|branch\s+banking|medical\s+device|photon-counting\s+ct|clinical\s+product|golf\s+business)\b/i,
  },
];

// 14. General SWE / SDE (applied when title is clearly Software Engineer / Developer / MTS
//     and didn't already narrow exclusively to backend/frontend/fullstack/mobile/qa/embedded,
//     OR when explicitly an AI SWE / general SWE).
const GENERAL_SWE_CORE =
  /\b(?:software\s+engineer|software\s+developer|software\s+development\s+engineer|software\s+systems?\s+engineer|\bswe\b|\bsde\b|member\s+of\s+technical\s+staff|\bmts\s*\d*\b|application\s+developer|systems?\s+developer|software\s+engineering(?:\s+manager)?|computer\s+programmer|principal\s+software|staff\s+software|senior\s+staff\s+engineer|software\s+architect|entwickler\w*|d[ée]veloppeur\w*|programista|ソフトウェアエンジニア)\b|\bengineering\s+manager\b(?=.*(?:software|backend|frontend|full[- ]?stack|platform|infra|cloud|agent|ai|ml|data|mobile|web|security|core|systems))/i;

const GENERAL_SWE_EXCLUDE_CORE =
  /\b(?:test|qa|sdet|front[- ]?end|frontend|back[- ]?end|backend|full[- ]?stack|fullstack|mobile|ios|android|embedded|firmware|hardware|security|devops|sre|data\s+engineer|sales|solutions|pre-?sales|support|sap|salesforce|workday|servicenow|erp|crm|drafter|mechanical|electrical|civil|chemical|aerospace|manufacturing|fluid|structural)\b/i;

// ---------------------------------------------------------------------------
// Finance Sub-Track Rules (9 specialized tracks)
// ---------------------------------------------------------------------------

const FINANCE_RULES: TrackRule[] = [
  // 1. IBD / M&A / Capital Markets
  {
    track: 'fin_ibd_cm',
    reason: 'investment banking / capital markets',
    corePattern:
      /\b(?:investment\s+banking|investment\s+banker|\bibd\b|m&a\b|mergers?\s*(?:&|and)\s*acquisitions?|equity\s+capital\s+markets?|\becm\b|debt\s+capital\s+markets?|\bdcm\b|leveraged\s+finance|\blevfin\b|restructuring\s+(?:analyst|associate|vp|director|advisory)|capital\s+markets?\s+(?:analyst|associate|vp|director|intern|advisory|origination|banker)|corporate\s+finance\s+advisory|debt\s+advisory|financial\s+sponsors?\s+(?:coverage|group|analyst|associate|banking)|investment\s+banking\s+division)\b/i,
    excludeCore: /\b(?:software|developer|engineer|qa|sdet|devops|technical\s+program|program\s+manager|accounting|accountant|tax\b|integration\s+manager|security|recruiter|hr|colleague\s+engagement|operations|settlement|middle\s+office|product\s+sales|compliance|legal|counsel|wholesaler|annuit\w*)\b/i,
    excludeFull: /\b(?:m&a\s+(?:security|accounting|tax|integration|it\b|hr\b|legal)|technical\s+program\s+manager|external\s+wholesaler|annuities)\b/i,
  },
  // 2. PE / VC / Corp Dev
  {
    track: 'fin_pe_vc',
    reason: 'private equity / vc / corp dev',
    corePattern:
      /\b(?:private\s+equity|venture\s+capital|corporate\s+development|corp\s+dev|growth\s+equity|buyout|principal\s+investments?|direct\s+lending|private\s+credit|infrastructure\s+investments?|real\s+estate\s+(?:private\s+equity|investments?)|associate,?\s+investments?|investment\s+team\s+(?:analyst|associate))\b/i,
    excludeCore: /\b(?:software|developer|engineer|accountant|accounting|fund\s+accountant|administration|fund\s+admin|operations|legal|counsel|recruiter|hr|admin|executive\s+assistant|investor\s+relations\s+coordinator|solutions?\s+architect|\bsr\.?\s+sa\b)\b/i,
    excludeFull: /\b(?:private\s+equity\s+administration|fund\s+administration|solution(?:s)?\s+architect|\bsr\.?\s+sa\b)\b/i,
  },
  // 3. Quant Finance
  {
    track: 'fin_quant',
    reason: 'quantitative finance',
    corePattern:
      /\b(?:quant(?:itative)?\s+(?:researcher|analyst|trader|developer|strategist|engineer|modeling|investment|finance|risk|associate|vp|intern|analytics)|algorithmic\s+trading|algo\s+trading|alpha\s+research(?:er)?|systematic\s+(?:trading|strategist|researcher)|front\s+office\s+.*quant|\bstrats?\b\s*(?:analyst|associate|vp|engineer|developer)|stochastic\s+modeling|derivatives\s+pricing|associate\s*[-–]\s*quant)\b|^quant$/i,
    fullPattern: EXPLICIT_QUANT_DEV_BRIDGE,
    excludeCore: /\b(?:biosciences|biology|bioinformatics|pharma|clinical|ux\b|user\s+research|survey|market\s+research|marketing|social\s+science|epidemiolog)\b/i,
    excludeFull: /\b(?:biosciences|spatial\s+omics|digital\s+pathology|clinical\s+trial|ux\s+research)\b/i,
  },
  // 4. Sales & Trading / Markets
  {
    track: 'fin_st_trading',
    reason: 'sales & trading / markets',
    corePattern:
      /\b(?:sales\s*(?:&|and)\s*trading|\bs&t\b|markets?\s+trading|equities\s+(?:trading|trader|sales|structuring)|fixed\s+income\s+(?:trading|trader|sales|structuring|pricing\s+associate)|rates\s+(?:trader|trading|sales|structuring)|fx\s+(?:trader|trading|sales|specialist|structuring)|credit\s+(?:trader|trading|sales|structuring)|commodities?\s+(?:trader|trading|sales)|derivatives\s+(?:trader|trading|sales|structuring)|structured\s+products?\s+(?:sales|trading|structuring|analyst|associate)|market\s+making|floor\s+trader|execution\s+trader|electronic\s+execution|prime\s+(?:brokerage|services)\s+(?:sales|analyst|associate|vp)|(?<!day\s)(?<!auto\s)trader\b|global\s+markets?\s+(?:analyst|associate|summer\s+analyst|intern|sales|trading))\b/i,
    excludeCore: /\b(?:software|developer|engineer|operations|settlement|trade\s+support|trading\s+operator|middle\s+office|back\s+office|compliance|forklift|retail|store|daycare|customer\s+service)\b/i,
    excludeFull: /\b(?:trade\s+management\s+and\s+settlement|wealth\s+management\s+operations|trading\s+services\s+associate)\b/i,
  },
  // 5. Asset Management / Hedge Fund / Equity & Credit Research / Private Wealth
  {
    track: 'fin_am_research',
    reason: 'asset management / buy-side / research',
    corePattern:
      /\b(?:asset\s+management|(?<!customer\s)(?<!workforce\s)(?<!project\s)(?<!product\s)(?<!program\s)(?<!it\s)(?<!sales\s)(?<!account\s)portfolio\s+(?:manager|analyst|strategist|specialist|associate|management)|equity\s+research|credit\s+research|fixed\s+income\s+research|macro\s+research|commodity\s+(?:research|analyst)|global\s+research.*analyst|investment\s+(?:analyst|associate|strategist|officer|director|manager)|fund\s+manager|hedge\s+fund|buy[- ]?side|multi[- ]?asset\s+(?:analyst|strategist|portfolio)|private\s+wealth\s+(?:analyst|associate|advisor|manager|management)|wealth\s+(?:management|planner|strategist)|wealth\s+manager|investment\s+research)\b/i,
    excludeCore:
      /\b(?:software|developer|engineer|ai\s+engineering|ml\s+engineering|solutions?\s+architect|product\s+manager|product\s+owner|operations|settlement|trade\s+management|fund\s+accountant|fund\s+accounting|administrator|client\s+service|customer\s+service|branch|banking\s+center|financial\s+center|premier\s+manager|retail|teller|brokerage\s+consultant|marketing|recruiter|workforce|customer\s+portfolio|project\s+portfolio|it\s+portfolio|strategic\s+asset\s+management|physical\s+asset|infrastructure\s+asset|consumer\s+banking|treasures\s+arm|subject\s+matter\s+expert|transformation\s+&\s+advisory|sustaining\s+engineering)\b/i,
    excludeFull:
      /\b(?:wealth\s+management\s+operations|trade\s+management\s+and\s+settlement|registered\s+wealth\s+management\s+client\s+associate|investments?\s+services?\s+platforms?|consumer\s+banking\s+group|workforce\s+and\s+portfolio|strategic\s+asset\s+management|ai\s+engineering\s+lead|transformation\s+&\s+advisory|capability\s+portfolio|enterprise\s+portfolio|solutions?\s+architect|ibm\s+maximo|sustaining\s+engineering|product\s*&\s*portfolio|sap\s+transformation|portfolio\s+management\s+engineering|product\s+manager)\b/i,
  },
  // 6. Corporate Finance / FP&A / Treasury / Strategic Finance
  {
    track: 'fin_corp_fpa',
    reason: 'corporate finance / fp&a / treasury',
    corePattern:
      /\b(?:fp&a|financial\s+planning\s*(?:&|and)\s*analysis|financial\s+planning|corporate\s+finance|strategic\s+finance|commercial\s+finance|finance\s+business\s+partner|\bfbp\b|financial\s+analyst|corporate\s+treasury|treasury\s+(?:analyst|manager|associate|director|specialist)|treasurer|investor\s+relations|capital\s+planning|finance\s+(?:manager|director|associate|intern|lead|specialist)|financial\s+services\s+project\s+intern)\b/i,
    excludeCore:
      /\b(?:branch|banking\s+center|financial\s+center|personal\s+bank|retail|advisor|sales|software|developer|engineer|solutions?\s+architect|architect|accounting|accountant|audit|tax|payroll|billing|collections|\bsap\b|\bworkday\b|ai\s+research\s+contributor)\b/i,
    excludeFull:
      /\b(?:\bsap\b|\bworkday\b|oracle\s+fusion|solution(?:s)?\s+architect|ai\s+research\s+contributor|ai\s+trainer)\b/i,
  },
  // 7. Financial Risk / Actuary / AML-KYC / Compliance
  {
    track: 'fin_risk_actuary',
    reason: 'financial risk / actuary / aml',
    corePattern:
      /\b(?:credit\s+risk|market\s+risk|operational\s+risk|liquidity\s+risk|model\s+risk|enterprise\s+risk|counterparty\s+(?:credit\s+)?risk|quantitative\s+risk|risk\s+(?:analyst|manager|officer|director|lead|specialist|management|reporting|modelling|modeling)|actuar\w*|underwrit\w*|fraud\s+(?:analyst|risk|strategy|investigator|operations)|financial\s+crimes?|\baml\b|\bkyc\b|anti[- ]money\s+laundering|sanctions\s+(?:analyst|officer|specialist|manager)|regulatory\s+compliance\s+(?:officer|manager|analyst|specialist))\b/i,
    excludeCore:
      /\b(?:software|developer|engineer|product\s+manager|product\s+owner|engineering\s+lead|engineering\s+manager|clinical|safety|ehs|environmental|security\s+guard|security\s+risk|security\s+assurance|security\s+analyst|account\s+security|cyber|information\s+security|it\s+risk|technology\s+risk|third[- ]party\s+it|supply\s+chain\s+risk|production\s+risk|studios?\s+risk|product\s+risk|frontier\s+risk|trust\s+(?:&|and)\s+safety|platform\s+responsibility|data\s+infra|data\s+architecture|technical\s+architecture|applied\s+machine\s+learning|machine\s+learning|deep\s+learning|visual\s+generation|multimodal|agent\s+evaluation|orchestration|ai\s+trainer|qa\s+compliance|shift\s+\d|corporate\s+responsibility|servicenow|sap\b|workday\b|salesforce\b)\b/i,
    excludeFull:
      /\b(?:applied\s+machine\s+learning|\baml[- ]ark\b|machine\s+learning|deep\s+learning|artificial\s+intelligence|visual\s+generation|multimodal|agent\s+evaluation|orchestration|ai\s+trainer|security\s+risk|account\s+security|information\s+security|cloud\s+security|cyber|aws\s+security|adc\s+security|supply\s+chain\s+risk|production\s+risk|studios?\s+risk|eng(?:ineering)?\s+risk|trust\s+(?:&|and)\s+safety|platform\s+responsibility|frontier\s+risk|product\s+risk|internal\s+product\s+risk|technical\s+architecture|data\s+architecture|data\s+infra|product\s+manager|product\s+owner|engineering\s+lead|engineering\s+manager|servicenow|integrated\s+risk\s+management.*servicenow|\bsap\b|\bworkday\b|\bsalesforce\b)\b/i,
  },
  // 8. Corporate & Commercial Banking / Institutional Credit
  {
    track: 'fin_corp_banking',
    reason: 'corporate / commercial banking',
    corePattern:
      /\b(?:corporate\s+bank(?:ing|er)|commercial\s+bank(?:ing|er)|institutional\s+bank(?:ing|er)|transaction\s+bank(?:ing|er)|credit\s+(?:analyst|officer|underwriter|associate|manager)|leveraged\s+lending|syndicated\s+(?:loans?|lending|finance)|project\s+finance|trade\s+finance|structured\s+finance|cash\s+management\s+(?:sales|banker|analyst|associate)|relationship\s+manager.*(?:corporate|commercial|institutional|middle\s+market)|wholesale\s+banking)\b/i,
    excludeCore: /\b(?:branch|personal\s+bank|retail|consumer|teller|mortgage|software|developer|engineer|product\s+manager|product\s+owner|collections|business\s+banking\s+sales\s+leader)\b/i,
  },
  // 9. Accounting / Audit / Tax
  {
    track: 'fin_acct_audit_tax',
    reason: 'accounting / audit / tax',
    corePattern:
      /\b(?:accountant|accounting|external\s+audit|internal\s+audit|financial\s+audit|audit\s+(?:analyst|associate|senior|manager|director|intern|specialist|interne)|auditor|tax\s+(?:analyst|associate|senior|manager|director|specialist|consultant|intern|project|advisor)|taxation|transfer\s+pricing|financial\s+controller|assistant\s+controller|business\s+controller|corporate\s+controller|fund\s+controller|fund\s+accountant|technical\s+accounting|financial\s+reporting|sec\s+reporting|financial\s+controls?|financial\s+assurance|audit\s*(?:&|and)\s*assurance|assurance\s+(?:associate|senior|intern|staff|partner)|cpa\b|buchhalter\w*|bilanzbuchhalter\w*|steuerberater\w*|wirtschaftspr[üu]fer\w*|comptable|contr[ôo]leur\s+(?:de\s+gestion|financier)|経理|会計|監査)\b/i,
    excludeCore:
      /\b(?:cybersecurity|ciberseguridad|information\s+security|cloud\s+security|security\s+assurance|quality\s+assurance|it\s+audit|technology\s+(?:internal\s+)?audit|cyber\/?technology|security\s+audit|quality\s+audit|safety\s+audit|health\s+and\s+safety|supply\s+chain\s+audit|energy\s+audit|supplier\s+audit|erp\s+controls|\bsap\b|\bworkday\b|software|developer|engineer|product\s+manager|applied\s+scientist|ai\s+research\s+contributor|payroll\s+clerk|accounts\s+payable\s+clerk|accounts\s+receivable\s+clerk|bookkeep)\b/i,
    excludeFull:
      /\b(?:global\s+technology\s+audit|it\s+internal\s+audit|adc\s+security|cyber|information\s+security|cloud\s+security|security\s+assurance|quality\s+assurance|health\s+and\s+safety|supply\s+chain\s+audit|erp\s+controls|\bsap\b|\bworkday\b|ai\s+technology|genai\s+engineering|technology\s+auditor|technology\s+risk|ai\s+assurance|ai\s+research\s+contributor|ai\s+trainer)\b/i,
  },
];

// ---------------------------------------------------------------------------
// Collapsed Lightweight Business / Other Tracks (6 flat tracks)
// ---------------------------------------------------------------------------

const OTHER_RULES: TrackRule[] = [
  {
    track: 'other_consulting',
    reason: 'consulting & strategy',
    corePattern:
      /\b(?:management\s+consult(?:ant|ing)|strategy\s+consult(?:ant|ing)|strategic\s+consult(?:ant|ing)|business\s+consult(?:ant|ing)|technical\s+consult(?:ant|ing)|technology\s+consult(?:ant|ing)|digital\s+consult(?:ant|ing)|implementation\s+consult(?:ant|ing)|associate\s+consultant|senior\s+consultant|principal\s+consultant|engagement\s+manager|corporate\s+strategy|business\s+strategy|strategy\s+(?:analyst|associate|manager|director|lead|intern)|chief\s+of\s+staff|transformation\s+(?:consultant|manager|lead|director)|advisory\s+(?:consultant|associate|manager)|deal\s+advisory|consulting\s+(?:analyst|associate|intern|practice))\b/i,
    excludeCore: /\b(?:software|developer|engineer|sap|salesforce|workday|servicenow|erp|cloud|security|support|help\s?desk|service\s+desk|solutions?\s+consultant|pre-?sales|retail|beauty|fashion|bridal|store|sales|leasing|brokerage|loan|mortgage|recruiting|travel|fitness|wedding|dental|medical|clinical|nursing|immigration|visa|admissions|insurance|solar|roofing|automotive)\b/i,
  },
  {
    track: 'other_marketing',
    reason: 'marketing & brand',
    corePattern:
      /\b(?:marketing|product\s+marketing|growth\s+marketing|performance\s+marketing|digital\s+marketing|brand\s+(?:manager|strategist|director|lead|specialist|marketing)|demand\s+generation|content\s+(?:marketing|strategist|manager|lead)|seo\b|sem\b|public\s+relations|communications?\s+(?:manager|director|specialist|lead)|go[- ]?to[- ]?market|developer\s+advocate|devrel|social\s+media\s+(?:manager|strategist|lead)|event(?:s)?\s+marketing|campaign\s+manager)\b/i,
    excludeCore: /\b(?:software\s+engineer|developer|sales\s+associate|store|retail|cashier|merchandising\s+associate)\b/i,
  },
  {
    track: 'other_sales',
    reason: 'sales & business development',
    corePattern:
      /\b(?:account\s+executive|enterprise\s+account|account\s+manager|account\s+director|key\s+account|business\s+development|\bbd\b|partnerships?\s+(?:manager|director|lead|associate)|partner\s+(?:manager|development|director)|sales\s+(?:manager|director|executive|lead|specialist|development|engineer|operations)|inside\s+sales|enterprise\s+sales|strategic\s+sales|\bsdr\b|\bbdr\b|customer\s+success|client\s+(?:partner|director|manager|executive|success)|solutions?\s+(?:engineer|consultant|architect)|pre-?sales|revenue\s+operations|revops|deal\s+desk|commercial\s+(?:manager|director|lead))\b/i,
    excludeCore: /\b(?:store\s+associate|retail\s+sales\s+associate|sales\s+associate|cashier|branch|teller|leasing\s+agent|real\s+estate\s+agent|canvasser|call\s+center)\b/i,
  },
  {
    track: 'other_operations',
    reason: 'operations & supply chain',
    corePattern:
      /\b(?:business\s+operations|bizops|operations\s+(?:manager|director|lead|analyst|associate|specialist|strategy)|supply\s+chain|procurement|strategic\s+sourcing|sourcing\s+(?:manager|specialist|analyst|lead)|logistics\s+(?:manager|analyst|director|specialist)|demand\s+planning|supply\s+planning|inventory\s+planning|program\s+manager|project\s+manager|pmo\b|vendor\s+manager|category\s+manager|implementation\s+manager|delivery\s+manager|wealth\s+management\s+operations|trade\s+management\s+and\s+settlement)\b/i,
    excludeCore: /\b(?:technical\s+program\s+manager|security\s+operations|branch\s+operations|warehouse\s+associate|warehouse\s+worker|shift\s+supervisor|store\s+manager|restaurant\s+manager|hotel\s+manager|branch\s+manager|plant\s+manager|construction|forklift|driver|dispatch|facilities|janitor)\b/i,
  },
  {
    track: 'other_legal',
    reason: 'legal & counsel',
    corePattern:
      /\b(?:attorney|lawyer|general\s+counsel|corporate\s+counsel|legal\s+counsel|associate\s+counsel|senior\s+counsel|in[- ]?house\s+counsel|legal\s+(?:director|manager|specialist|analyst|associate|operations|engineer)|paralegal|patent\s+(?:attorney|agent|counsel|engineer)|intellectual\s+property|privacy\s+(?:counsel|officer|manager)|data\s+privacy|contracts?\s+(?:counsel|manager|negotiator|specialist)|solicitor|barrister|avocat\w*|rechtsanwalt\w*|jurist\w*|法務)\b/i,
    excludeCore: /\b(?:software\s+engineer|developer)\b/i,
  },
  {
    track: 'other_hr',
    reason: 'hr & talent',
    corePattern:
      /\b(?:recruiter|recruiting|talent\s+acquisition|technical\s+sourcer|sourcer|human\s+resources|\bhrbp\b|hr\s+business\s+partner|hris\b|people\s+(?:operations|partner|business\s+partner|manager|specialist|director|lead|experience)|colleague\s+engagement|total\s+rewards|compensation\s+(?:analyst|manager|director|specialist)|organizational\s+development|talent\s+(?:partner|management|manager|specialist|director|lead|development|operations)|personalreferent\w*|charg[ée]\s+de\s+recrutement|人事|採用)\b/i,
    excludeCore: /\b(?:software\s+engineer|developer)\b/i,
  },
];

function ruleMatches(rule: TrackRule, parts: ExtractedTitleParts): boolean {
  if (rule.excludeCore && rule.excludeCore.test(parts.coreTitle)) return false;
  if (rule.excludeFull && rule.excludeFull.test(parts.fullTitle)) return false;
  if (rule.corePattern && rule.corePattern.test(parts.coreTitle)) return true;
  if (rule.coreCasePattern && rule.coreCasePattern.test(parts.coreTitle)) return true;
  if (rule.fullPattern && rule.fullPattern.test(parts.fullTitle)) return true;
  return false;
}

/**
 * Classify a job posting into zero, one, or multiple high-precision specialty
 * tracks. Unmatched or noisy roles return `{ domain: null, tracks: [], reason: null }`.
 */
export function classifyJobSpecialty(input: JobSpecialtyInput): JobSpecialtyResult {
  const parts = extractTitleParts(input.title, input.department);
  if (!parts.coreTitle) {
    return { domain: null, tracks: [], reason: null };
  }

  // Global hard exclusion (clinical, manual trades, school/training, call center)
  // unless an explicit CS/Tech role is directly named in coreTitle (e.g., "Software Engineer, Healthcare").
  if (HARD_GLOBAL_NON_TARGET.test(parts.coreTitle) && !EXPLICIT_CS_OVERRIDE.test(parts.coreTitle)) {
    return { domain: null, tracks: [], reason: null };
  }

  const tracks: SpecialtyTrack[] = [];
  let firstReason: string | null = null;
  const addTrack = (track: SpecialtyTrack, reason: string) => {
    if (!tracks.includes(track)) {
      tracks.push(track);
      if (!firstReason) firstReason = reason;
    }
  };

  // --- 1. Tech & CS evaluation (strictly guarded against physical eng, non-tech & primary finance roles)
  const primaryRoleHead = parts.coreTitle.split(',')[0]?.trim() ?? parts.coreTitle;
  const isPrimaryFinanceHead = PRIMARY_FINANCE_ROLE_HEAD.test(primaryRoleHead) && !EXPLICIT_CS_OVERRIDE.test(primaryRoleHead);
  const blockedPhysicalEng = PHYSICAL_ENG_CORE.test(parts.coreTitle) && !EXPLICIT_CS_OVERRIDE.test(parts.coreTitle);
  const blockedNonTechRole = (NON_TECH_ROLE_CORE.test(parts.coreTitle) && !EXPLICIT_CS_OVERRIDE.test(parts.coreTitle)) || isPrimaryFinanceHead;
  const allowTech = !blockedPhysicalEng && !blockedNonTechRole;

  if (allowTech) {
    for (const rule of TECH_SPECIFIC_RULES) {
      if (ruleMatches(rule, parts)) {
        addTrack(rule.track, rule.reason);
      }
    }

    // General SWE: fires when title is clearly SWE/Developer/MTS and did not
    // already specialize into a specific non-general SWE bucket (backend/frontend/fullstack/mobile/qa/embedded/infra/security).
    const hasSpecificSweTrack = tracks.some(
      (t) =>
        t === 'cs_backend'
        || t === 'cs_frontend'
        || t === 'cs_fullstack'
        || t === 'cs_mobile'
        || t === 'cs_qa_sdet'
        || t === 'cs_embedded_chip'
        || t === 'cs_infra_cloud'
        || t === 'cs_security',
    );
    if (!hasSpecificSweTrack && GENERAL_SWE_CORE.test(parts.coreTitle) && !GENERAL_SWE_EXCLUDE_CORE.test(parts.coreTitle)) {
      addTrack('cs_swe', 'general software engineering');
    }
  }

  // --- 2. Finance evaluation (strictly guarded against retail branch/claims/IT-audit & pure SWE/AI/PM)
  const blockedNonFinance = NON_FINANCE_ROLE_CORE.test(parts.coreTitle);
  const isPureSoftwareRole = !isPrimaryFinanceHead
    && PURE_SOFTWARE_ROLE_CORE.test(parts.coreTitle)
    && !EXPLICIT_QUANT_DEV_BRIDGE.test(parts.fullTitle);
  const allowFinance = !blockedNonFinance && !isPureSoftwareRole;

  if (allowFinance) {
    for (const rule of FINANCE_RULES) {
      // If title is a Software Engineer bridged via Quant Dev, ONLY allow `fin_quant`
      // so "C++ Software Engineer – Fixed Income Electronic Trading" does not spill into IBD/S&T.
      if (!isPrimaryFinanceHead && PURE_SOFTWARE_ROLE_CORE.test(parts.coreTitle) && rule.track !== 'fin_quant') {
        continue;
      }
      if (ruleMatches(rule, parts)) {
        addTrack(rule.track, rule.reason);
      }
    }
  }

  // --- 3. Collapsed Lightweight Business / Other Tracks (only when no Tech/Finance track matched)
  if (tracks.length === 0) {
    for (const rule of OTHER_RULES) {
      if (ruleMatches(rule, parts)) {
        addTrack(rule.track, rule.reason);
        break;
      }
    }
  }

  if (tracks.length === 0) {
    return { domain: null, tracks: [], reason: null };
  }

  // Keep canonical ordering and cap to at most 3 tags per row.
  const ordered = SPECIALTY_TRACK_VALUES.filter((t) => tracks.includes(t)).slice(0, 3);
  const hasTech = ordered.some((t) => TRACK_DOMAIN_MAP[t] === 'tech');
  const hasFinance = ordered.some((t) => TRACK_DOMAIN_MAP[t] === 'finance');
  const primaryDomain: SpecialtyDomain = hasTech
    ? (hasFinance && !PURE_SOFTWARE_ROLE_CORE.test(parts.coreTitle) ? 'finance' : 'tech')
    : hasFinance
      ? 'finance'
      : 'other';

  return {
    domain: primaryDomain,
    tracks: ordered,
    reason: firstReason,
  };
}

/**
 * Curated high-frequency skill chips aligned 1-to-1 with `jobs_search_v1.skill_tags`
 * (lowercase canonical tokens from `job-text-extractor.ts`). Used by the frontend
 * secondary specialty view to let students narrow results by concrete stack/tools.
 */
export const TRACK_POPULAR_SKILLS: Record<SpecialtyTrack, readonly string[]> = {
  cs_swe: ['python', 'java', 'c++', 'go', 'typescript', 'sql', 'aws', 'docker'],
  cs_backend: ['java', 'go', 'python', 'c++', 'rust', 'postgresql', 'redis', 'apache kafka', 'microservices'],
  cs_frontend: ['typescript', 'javascript', 'react', 'next.js', 'vue.js', 'angular', 'tailwind css', 'graphql'],
  cs_fullstack: ['typescript', 'react', 'node.js', 'python', 'java', 'postgresql', 'aws', 'docker'],
  cs_mobile: ['swift', 'kotlin', 'react native', 'typescript', 'java', 'c++', 'graphql', 'ci/cd'],
  cs_qa_sdet: ['python', 'java', 'typescript', 'ci/cd', 'docker', 'kubernetes', 'sql', 'github actions'],
  cs_ai_ml: ['python', 'pytorch', 'tensorflow', 'llm', 'machine learning', 'deep learning', 'cuda', 'langchain'],
  cs_data_science: ['python', 'sql', 'machine learning', 'pytorch', 'pandas', 'a/b testing', 'apache spark', 'tableau'],
  cs_data_eng: ['sql', 'python', 'apache spark', 'snowflake', 'databricks', 'airflow', 'dbt', 'apache kafka'],
  cs_data_analyst: ['sql', 'python', 'tableau', 'power bi', 'looker', 'excel', 'snowflake', 'dbt'],
  cs_infra_cloud: ['aws', 'kubernetes', 'docker', 'terraform', 'linux', 'gcp', 'azure', 'ci/cd'],
  cs_security: ['aws', 'linux', 'python', 'siem', 'zero trust', 'owasp', 'soc 2', 'kubernetes'],
  cs_embedded_chip: ['c++', 'embedded c', 'python', 'verilog', 'systemverilog', 'fpga', 'rtos', 'linux'],
  cs_pm_design: ['figma', 'sql', 'jira', 'a/b testing', 'amplitude', 'mixpanel', 'tableau', 'python'],
  fin_ibd_cm: ['financial modeling', 'm&a', 'dcf', 'excel', 'bloomberg', 'capital iq', 'pitchbook', 'powerpoint'],
  fin_pe_vc: ['financial modeling', 'm&a', 'dcf', 'excel', 'pitchbook', 'capital iq', 'factset', 'powerpoint'],
  fin_quant: ['python', 'c++', 'sql', 'machine learning', 'derivatives', 'fixed income', 'matlab', 'linux'],
  fin_st_trading: ['bloomberg', 'python', 'excel', 'vba', 'fixed income', 'derivatives', 'sql', 'market risk'],
  fin_am_research: ['bloomberg', 'financial modeling', 'excel', 'factset', 'python', 'fixed income', 'sql', 'dcf'],
  fin_corp_fpa: ['fp&a', 'excel', 'financial modeling', 'sql', 'anaplan', 'tableau', 'sap', 'gaap'],
  fin_risk_actuary: ['credit risk', 'market risk', 'sql', 'python', 'sas', 'kyc', 'aml', 'excel'],
  fin_corp_banking: ['credit risk', 'financial modeling', 'excel', 'bloomberg', 'kyc', 'aml', 'dcf', 'sql'],
  fin_acct_audit_tax: ['gaap', 'ifrs', 'sox', 'excel', 'sap', 'sec reporting', 'asc 606', 'netsuite'],
  other_consulting: ['excel', 'powerpoint', 'sql', 'tableau', 'financial modeling', 'python'],
  other_marketing: ['seo', 'google analytics', 'hubspot', 'salesforce', 'sql', 'a/b testing'],
  other_sales: ['salesforce', 'hubspot', 'cpq', 'excel', 'sql', 'powerpoint'],
  other_operations: ['sql', 'excel', 'sap', 'tableau', 'six sigma', 'demand planning'],
  other_legal: ['contract negotiation', 'gdpr', 'ccpa', 'hipaa', 'sox', 'finra'],
  other_hr: ['workday', 'excel', 'sql', 'tableau', 'jira'],
};
