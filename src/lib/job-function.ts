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
      /\b(?:nurse|nurse practitioner|nursing|r\.?n\b|lpn\b|cna\b|therapist|physical therapy|occupational therapy|speech[- ]language|physician|doctor|surgeon|clinical|clinician|patient|medical|pharmac\w*|dentist|dental|optometrist|optician|radiolog\w*|radiographer|sonograph\w*|caregiver|home health|behavior technician|behavior analyst|bcba|\brbt\b|hospice|surgical|veterinary|vet tech|health economics|medical science liaison|biostatistician|epidemiologist|biologist|chemist|microbiologist|biochemist|toxicologist|regulatory affairs|dietitian|nutritionist|paramedic|\bemt\b|phlebotom\w*|psychologist|psychiatrist|social worker|counselor|midwife|physiotherapist|behavioral health|mental health|care assistant|support worker|healthcare assistant|health information|case manager|direct support professional|personal care specialist|lab(?:oratory)?\s+assistant|(?:ct|mri|ultrasound|nuclear\s+medicine|cardiovascular|medical|laboratory|lab|sterile\s+processing|surgical)\s+technologist|augenoptiker\w*|krankenpfleger\w*|pflegefachkraft|apotheker\w*|tierarzt|auxiliaire de vie|aide [àa] domicile|aide aux personnes|assistant de vie|aide[- ]soignant|infirmier|infirmi[èe]re)\b/i,
  },

  // --- trades / hands-on technicians / shift & retail floor
  {
    jobFunction: 'trades',
    confidence: 'high',
    reason: 'skilled trade',
    pattern:
      /\b(?:forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl|driver|warehouse associate|warehouse worker|warehouse operator|order selector|material handler|machine operator|cnc operator|plant operator|production operator|manufacturing operator|equipment operator|loader operator|crane operator|packaging operator|chemical operator|maintenance (?:technician|supervisor|manager|lead|specialist|worker|mechanic)|mechatronics|(?:field|service|lab|laboratory|manufacturing|production|robotics|calibration|electronics|automotive|auto|brake|tire|diesel|aircraft|aviation|avionics|biomedical|equipment|process|engineering|test|testing|quality|data\s*center|installation|install|infra(?:structure)?|yard|network|hardware|low\s+voltage|electrical|mechanical|hvac|refrigeration|building|facilities|solar|wind|telecom|fiber|cable|broadband|alarm|fire|security|utility|water|boiler|elevator|lift|fleet|marine|rail|signal|track|instrument(?:ation)?|controls?|metering|inspection|cnc|smt|cleanroom|fabrication|wafer|packaging|assembly|body|collision|lube|glass|av|audio[- ]visual|pool|pest)\s+tech(?:nician)?s?|^technicians?$|production associate|manufacturing associate|assembler|pipefitter|ironworker|roofer|installer|quality inspector|janitor|custodian|custodial|housekeeper|groundskeeper|landscap\w*|cook|chef|baker|barista|bartender|security guard|security officer|key\s*holder|shift\s+lead(?:er)?|floor\s+lead|retail associate|sales associate|store associate|cashier|crew member|cookie crew|delivery associate|stock associate|stocker|picker|packer|sorter|loss prevention|asset protection|cleaner|porter|courier|ground handler|ramp agent|baggage handler|detailer|lot attendant|cosmetologist|barber|stylist|flight attendant|handyman|technicien\w*|contr[ôo]leur\s+technique|diagnostiqueur\s+immobilier|second\s+de\s+cuisine|cuisinier|boulanger|p[âa]tissier|chauffeur|cariste|magasinier|pr[ée]parateur\s+de\s+commandes|mechatroniker\w*|elektroniker\w*|elektriker\w*|industriemechaniker\w*|anlagenmechaniker\w*|berufskraftfahrer\w*|lkw[- ]?fahrer\w*|zusteller\w*|fachkraft\s+(?:für\s+)?(?:lagerlogistik|kurier|metalltechnik|veranstaltungstechnik|lebensmitteltechnik)|monteur\w*|schlosser\w*|schwei[ßs]er\w*|tischler\w*|hausmeister\w*|techniker\w*)\b/i,
  },

  // --- HR before finance: payroll/benefits wording appears in people roles
  {
    jobFunction: 'hr',
    confidence: 'high',
    reason: 'people title',
    pattern:
      /\b(?:recruiter|recruiting|recruitment|sourcer|talent acquisition|talent partner|talent management|talent specialist|talent manager|talent director|talent lead|talent coordinator|talent advisor|talent scout|talent development|talent operations|human resources|human resource|\bhr\b|hrbp|hris|people operations|people partner|people manager|people specialist|people advisor|people director|people lead|people experience|employee relations|total rewards|compensation and benefits|compensation manager|compensation analyst|benefits specialist|benefits analyst|onboarding specialist|learning and development|learning specialist|learning partner|hr business partner|organizational development|workforce management|personalreferent\w*|personalberater\w*|personalmanager\w*|personalsachbearbeiter\w*|personalentwickler\w*|charg[ée]\s+de\s+recrutement|responsable\s+rh|assistant\s+rh|ressources\s+humaines)\b|人事|인사/i,
  },

  // --- engineering / IT / security before data: "Data Engineer" is engineering
  {
    jobFunction: 'engineering',
    confidence: 'high',
    reason: 'engineering title',
    pattern:
      /\b(?:software|backend|back end|frontend|front end|full[ -]?stack|devops|devsecops|mlops|aiops|dataops|netops|sre\b|site reliability|platform engineer|infrastructure engineer|cloud engineer|embedded|firmware|semiconductor|asic|fpga|vlsi|mechanical|electrical|civil|structural|chemical engineer|aerospace|manufacturing engineer|quality engineer|test engineer|qa engineer|qa analyst|qa lead|qa specialist|automation tester|sdet|security engineer|security analyst|soc analyst|appsec|penetration tester|network engineer|systems engineer|systems analyst|hardware engineer|field engineer|application(?:s)? engineer|support engineer|engineering manager|(?:vp|vice president|head|director)\s+of\s+engineering|\bengineering\b|\bengr\b|cybersecurity|cyber security|infosec|information security|information technology|director of it|it manager|it specialist|it analyst|it support|it administrator|it director|it lead|it architect|desktop support|systems? administrator|sysadmin|network administrator|database administrator|\bdba\b|architects?|developers?|programmers?|scrum master|agile coach|release manager|drafter|tech lead|technical\s+(?:specialist|lead|manager|director|architect|consultant|advisor|analyst)|systems?\s+(?:specialist|consultant|integrator|manager)|infrastructure\s+(?:specialist|manager|lead|analyst)|application(?:s)?\s+(?:specialist|analyst|consultant|manager|support)|(?:it|software|cloud|sap|salesforce|workday|servicenow|erp|crm|oracle|cybersecurity|security|network|devops|platform|data|ai|ml)\s+consultant|fachinformatiker\w*|systemadministrator\w*|netzwerkadministrator\w*|it[- ]?(?:berater|spezialist|projektmanager|systemelektroniker|administrator|support|leiter)\w*|chef\s+de\s+projet\s+(?:it|informatique|technique)|administrateur\s+(?:syst[èe]mes|r[ée]seaux|base\s+de\s+donn[ée]es)|ingenieur\w*|ing[ée]nieur\w*|entwickler\w*|d[ée]veloppeur\w*)\b|エンジニア|개발자|엔지니어/i,
  },
  { jobFunction: 'engineering', confidence: 'medium', reason: 'generic engineer', pattern: /\bengineers?\b/i },

  // --- data / science / ML. `AI`/`ML` are case-sensitive on purpose: "C1.ai" in
  //     a company name otherwise reads as an AI role.
  {
    jobFunction: 'data',
    confidence: 'high',
    reason: 'data title',
    pattern:
      /\b(?:data scientist|data analyst|business analyst|data engineer|data management|data steward|data specialist|data lead|data manager|data director|data operations|data quality|data visualization|machine learning|ml engineer|ai engineer|analytics engineer|analytics manager|business intelligence|bi analyst|bi developer|data warehouse|data governance|data modeler|statistician|quantitative researcher|quantitative analyst|quantitative trader|quantitative strategist|research scientist|research analyst|research associate|research fellow|applied scientist|decision scientist|economist|econometrician|bioinformatic\w*|deep learning|computer vision|\bnlp\b|insights?\s+(?:analyst|manager|lead|director)|market research|pricing analyst|intelligence analyst|operations research)\b/i,
  },
  { jobFunction: 'data', confidence: 'medium', reason: 'analytics wording', pattern: /\banalytics?\b|machine learning|\bscientist\b/i },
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
      /\b(?:product manager|product management|product owner|product designer|product strategist|product specialist|product analyst|product lead|product director|product operations|(?:head|director|vp|vice president)(?:,|\s+of)\s+product\b|ux|ui designer|ux\/ui|ui\/ux|user experience|ux researcher|user researcher|interaction designer|visual designer|graphic designer|industrial designer|interior designer|motion designer|3d artist|illustrator|art director|creative director|brand designer|design lead|design manager|design director|design strategist|design researcher|design systems|photographer|videographer|animator|game artist|concept artist|technical artist|ergonome|graphiste|webdesigner)\b/i,
  },
  { jobFunction: 'product_design', confidence: 'medium', reason: 'design wording', pattern: /\bdesigners?\b/i },

  // --- finance / accounting / corporate & institutional banking / risk
  {
    jobFunction: 'finance',
    confidence: 'high',
    reason: 'finance title',
    pattern:
      /\b(?:accountant|accounting|accounts payable|accounts receivable|auditor|audit|tax|treasury|controller|bookkeep\w*|payroll|billing specialist|billing analyst|billing manager|billing coordinator|financial analyst|financial controller|financial planner|financial reporting|financial operations|financial services representative|financial consultant|financial specialist|financial manager|financial director|financial associate|finance|fp&a|investment banking|investment banker|investment analyst|investment associate|investment officer|investment advisor|investment consultant|investment director|investment manager|corporate development|private equity|hedge fund|asset management|wealth management|equity research|portfolio manager|portfolio analyst|fund manager|fund accountant|fund administrator|credit analyst|credit officer|credit specialist|credit manager|credit controller|credit risk|collections specialist|loan officer|loan consultant|loan processor|mortgage|underwrit\w*|claims adjuster|claims specialist|actuar\w*|risk analyst|risk manager|risk management|risk officer|risk specialist|risk director|risk lead|market risk|operational risk|manager[;,]?\s*risk|quant|trader|trading|associate banker|premier banker|commercial banker|private banker|private client banker|corporate banker|corporate banking|business banker|banking|cost accountant|cost analyst|cost estimator|cost controller|estimator|quantity surveyor|pricing manager|pricing specialist|pricing lead|investor relations|valuation|brokerage|chief financial officer|(?<!office of the )cfo|buchhalter\w*|bankkaufmann\w*|versicherungskaufmann\w*|finanz\w*|wirtschaftspr[üu]fer\w*|steuerberater\w*|steuerfachangestellte\w*|comptable|contr[ôo]leur\s+de\s+gestion|gestionnaire\s+(?:de\s+paie|comptable|financier|sinistres|patrimoine)|conseiller\s+(?:financier|bancaire|patrimonial))\b|経理|財務|재무|회계/i,
  },

  // --- legal & compliance
  {
    jobFunction: 'legal',
    confidence: 'high',
    reason: 'legal title',
    pattern:
      /\b(?:attorney|lawyer|paralegal|counsel|legal|litigation\s+(?:assistant|manager|specialist|support)|compliance (?:officer|manager|analyst|specialist|director|lead|associate|advisor|coordinator|consultant)|regulatory (?:compliance|specialist|manager|director|analyst|consultant|lead|advisor)|data privacy|privacy officer|contracts? (?:manager|specialist|administrator|analyst|negotiator|advisor|coordinator|officer|lead)|patent|solicitor|barrister|jurist|juriste\w*|avocat\w*|notary|notaire\w*|rechtsanwalt\w*|syndikus\w*|datenschutz\w*|anti[- ]money\s+laundering|\baml\b|\bkyc\b|sanctions (?:analyst|officer|specialist|manager)|financial crime|intellectual property|trademark|process server)\b|法務/i,
  },

  // --- marketing & communications
  {
    jobFunction: 'marketing',
    confidence: 'high',
    reason: 'marketing title',
    pattern:
      /\b(?:marketing\w*|growth|seo|sem\b|content strategy|content strategist|content writer|content manager|content creator|content producer|content moderator|copywriter|social media|brand manager|brand strategist|brand ambassador|brand specialist|brand director|brand lead|brand coordinator|community manager|community lead|community specialist|public relations|pr manager|public affairs|communications|demand generation|email marketing|media planner|media buyer|media manager|media director|media specialist|media strategist|event manager|events manager|merchandising|campaign manager|campaign specialist|go[- ]to[- ]market|developer advocate|developer relations|devrel|creative producer|executive producer|line producer|^producer$|managing editor|senior editor|journalist|reporter|redakteur\w*|charg[ée]\s+de\s+communication)\b|マーケティング|마케팅/i,
  },

  // --- sales / client advisory / revenue & partnerships
  {
    jobFunction: 'sales',
    confidence: 'high',
    reason: 'sales title',
    pattern:
      /\b(?:sales|account executive|account manager|account director|account representative|account coordinator|account specialist|account supervisor|account lead|key account|business development|partner development|partnerships|channel manager|inside sales|outside sales|territory manager|solutions engineer|solutions consultant|solutions advisor|sales engineer|pre-?sales|revenue operations|revops|revenue manager|revenue director|deal desk|sales development|\bbdr\b|\bsdr\b|customer success|client success|client relations|client partner|client advisor|client manager|client director|client onboarding|client associate|client engagement|client executive|relationship manager|relationship director|relationship officer|teller|personal banker|relationship banker|wealth relationship|financial advisor|insurance agent|real estate|acquisition(?:s)? consultant|leasing consultant|leasing agent|leasing specialist|leasing manager|broker|specialty representative|commercial manager|commercial lead|commercial director|commercial officer|commercial analyst|commercial specialist|commercial advisor|mobile expert|style advisor|seed advisor|merchandiser|vendeur|vendeuse|associ[ée]\s+des\s+ventes|conseiller\s+(?:de\s+vente|commercial)|responsable\s+(?:commercial|des\s+ventes|grand\s+compte)|charg[ée]\s+d'affaires|vertrieb\w*|verk[äa]ufer\w*|kundenberater\w*|au[ßs]endienst\w*)\b|営業|영업/i,
  },

  // --- education. `principal` and bare `trainer` are deliberately absent
  //     ("Principal Consultant", "Personal Trainer").
  {
    jobFunction: 'education',
    confidence: 'high',
    reason: 'education title',
    pattern:
      /\b(?:teacher|instructor|tutor|professor|lecturer|curriculum|school|academic advisor|academic|faculty|teaching assistant|instructional aide|intervention specialist|head of school|educator|dean|registrar|admissions|librarian|instructional designer|early childhood|childcare|child development|special education|postdoctoral|postdoc|student advisor|student services|erzieher\w*|lehrer\w*|dozent\w*|enseignant\w*|formateur\w*)\b/i,
  },

  // --- operations / supply chain / program management / quality / site leadership
  {
    jobFunction: 'operations',
    confidence: 'high',
    reason: 'operations title',
    pattern:
      /\b(?:operations|operation\s+(?:specialist|manager|lead|coordinator|analyst|associate)|bizops|chief of staff|logistics|supply chain|procurement|purchasing|sourcing (?:manager|specialist|analyst|lead|director)|vendor manager|category (?:manager|lead|specialist|buyer)|buyer|inventory|fulfillment|dispatch(?:er)?|scheduler|scheduling coordinator|production (?:supervisor|manager|lead|director|planner|scheduler)|plant (?:manager|supervisor|director|superintendent)|facilities|facility manager|manufacturing (?:manager|supervisor|lead|director)|construction (?:manager|superintendent|supervisor|director|coordinator)|property (?:manager|supervisor|administrator|coordinator|director)|service (?:manager|delivery manager|director|supervisor)|quality (?:assurance|control|management|manager|director|lead|specialist|supervisor|auditor)|site quality|qualit[äa]tssicherung|qualit[äa]tsmanager\w*|ehs\b|hse\b|qhse\b|environmental health|health and safety|safety (?:manager|specialist|officer|director|coordinator|advisor|supervisor|inspector|engineer|lead)|continuous improvement|six sigma|deployment strategist|project (?:manager|management|coordinator|lead|director|controller|controls|planner|scheduler)|program (?:manager|management|coordinator|director|lead)|delivery manager|implementation manager|engagement manager|package consultant|(?:management|strategy|business|operations|supply chain|transformation|change management|sustainability|esg|advisory)\s+consultant|(?:demand|production|material|supply|product|merchandise|inventory|logistics|transport|freight|capacity|workforce|resource|event)\s+planner|planning (?:manager|specialist|analyst|lead|director)|store (?:manager|director|lead|leader|supervisor)|retail (?:manager|lead|leader|supervisor)|restaurant manager|hotel manager|general manager|assistant manager|area manager|district manager|regional manager|branch manager|site (?:manager|supervisor|director|superintendent)|shift manager|shift supervisor|fleet (?:manager|supervisor|coordinator)|warehouse (?:manager|supervisor|lead|coordinator)|fitness manager|kids club manager|responsable\s+(?:d'exploitation|logistique|production|qualit[ée]|achats|maintenance|magasin|boutique|site|atelier|op[ée]rations)|chef\s+(?:de\s+chantier|d'[ée]quipe|d'atelier|de\s+projet|de\s+secteur|de\s+rayon)|betriebsleiter\w*|projektleiter\w*|projektmanager\w*|bauleiter\w*|filialleiter\w*|schichtleiter\w*|teamleiter\w*|eink[äa]ufer\w*|disponent\w*|logistik\w*)\b|물류|운영/i,
  },

  // --- admin & customer support: deliberately narrow so bare "specialist"/"associate"
  //     do not sweep unrelated strategy/leadership roles.
  {
    jobFunction: 'admin',
    confidence: 'medium',
    reason: 'administrative title',
    pattern:
      /\b(?:administrative assistant|administrative|executive assistant|personal assistant|team assistant|office manager|office administrator|office coordinator|office assistant|branch administrator|receptionist|front desk|front office|concierge|data entry|clerk|secretary|secr[ée]taire|customer service|customer support|customer care|customer relations|customer advisor|customer representative|customer specialist|technical support|support specialist|support representative|support coordinator|support agent|client support|client care|call cent(?:er|re)|contact cent(?:er|re)|help ?desk|service desk|member services|member experience|member advisor|guest services|guest experience|guest relations|service associate|kids club associate|client services|customer experience|coordinator|document control|records specialist|sachbearbeiter\w*|b[üu]rokaufmann\w*|empfangsmitarbeiter\w*|assistant\s+(?:de\s+direction|administratif|commercial|gestion))\b/i,
  },
];

export function classifyJobFunction(
  title: string | null | undefined,
  department?: string | null,
): JobFunctionResult {
  const text = (title ?? '').trim();
  if (text) {
    for (const rule of RULES) {
      if (rule.pattern.test(text)) {
        return { jobFunction: rule.jobFunction, confidence: rule.confidence, reason: rule.reason };
      }
    }
  }
  const dept = (department ?? '').trim();
  if (dept) {
    for (const rule of RULES) {
      if (rule.confidence === 'high' && rule.pattern.test(dept)) {
        return {
          jobFunction: rule.jobFunction,
          confidence: 'medium',
          reason: `department: ${rule.reason}`,
        };
      }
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
