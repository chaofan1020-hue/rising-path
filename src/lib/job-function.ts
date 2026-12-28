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
      /\b(?:nurse|nurse practitioner|nursing|r\.?n\b|lpn\b|cna\b|therapist|physical therapy|occupational therapy|speech[- ]language|speech patholog\w*|physician|doctor|surgeon|clinical|clinician|patient|medical|pharmac\w*|dentist|dental|optometrist|optician|audiologist|hearing instrument|radiolog\w*|radiographer|sonograph\w*|x[- ]?ray\s+tech\w*|mammography\s+tech\w*|caregiver|home health|behavior technician|behavior analyst|bcba|\brbt\b|hospice|surgical|veterinar\w*|vet tech|health economics|medical science liaison|biostatistician|epidemiologist|biologist|chemist|microbiologist|biochemist|toxicologist|regulatory affairs|dietitian|nutritionist|paramedic|\bemt\b|phlebotom\w*|psychologist|psychiatrist|social worker|counselor|midwife|physiotherapist|behavioral health|mental health|care assistant|support worker|healthcare assistant|health information|case manager|direct support professional|personal care specialist|lab(?:oratory)?\s+assistant|(?:ct|mri|ultrasound|nuclear\s+medicine|cardiovascular|medical|laboratory|lab|sterile\s+processing|surgical|pharmacy)\s+tech(?:nician|nologist)?s?|augenoptiker\w*|krankenpfleger\w*|pflegefachkraft|apotheker\w*|tierarzt|auxiliaire de vie|aide [àa] domicile|aide aux personnes|assistant de vie|aide[- ]soignant|infirmier|infirmi[èe]re|m[ée]decin|pharmacien\w*|kin[ée]sith[ée]rapeute|sjuksk[öo]terska|l[äa]kare|tandl[äa]kare|verpleegkundige|fysiotherapeut|enfermer[oa]|m[ée]dico|farmac[ée]utic[oa]|infermier[ea]|piel[ęe]gniark\w*|lekarz)\b|看護師?|薬剤師|医師|医療|臨床/i,
  },

  // --- trades / hands-on technicians / shift & retail floor
  {
    jobFunction: 'trades',
    confidence: 'high',
    reason: 'skilled trade',
    pattern:
      /\b(?:forklift|welder|electrician|plumber|hvac|mechanic|millwright|carpenter|machinist|cdl|driver|warehouse associate|warehouse worker|warehouse operator|order selector|material handler|machine operator|cnc operator|plant operator|production operator|manufacturing operator|equipment operator|loader operator|crane operator|packaging operator|chemical operator|maintenance (?:technician|supervisor|manager|lead|specialist|worker|mechanic)|mechatronics|(?:field|field\s+service|service|lab|laboratory|manufacturing|production|robotics|calibration|electronics|automotive|auto|brake|tire|wheel|repair|diesel|aircraft|aviation|avionics|biomedical|equipment|process|engineering|test|testing|quality|data\s*center(?:\s+support\s+services)?|installation|install|infra(?:structure)?|yard|network|hardware|low\s+voltage|electrical|mechanical|hvac|refrigeration|building|facilities|solar|wind|power\s+generation|telecom|fiber|cable|broadband|alarm|fire|security|utility|water|boiler|elevator|lift|fleet|marine|rail|signal|track|instrument(?:ation)?|controls?|metering|inspection|cnc|smt|cleanroom|fabrication|wafer|packaging|assembly|body|collision|lube|glass|av|audio[- ]visual|pool|pest)\s+tech(?:nician)?s?|^technicians?$|production associate|manufacturing associate|automotive parts associate|parts associate|transportation associate|assembler|pipefitter|ironworker|roofer|installer|quality inspector|construction inspector|cycle counter|janitor|custodian|custodial|housekeeper|groundskeeper|landscap\w*|cook|chef|baker|barista|bartender|security guard|security officer|key\s*holder|shift\s+lead(?:er)?|floor\s+lead|retail associate|sales associate|store associate|cashier|crew member|cookie crew|delivery associate|stock associate|stocker|picker|packer|sorter|loss prevention|asset protection|cleaner|porter|courier|ground handler|ramp agent|baggage handler|detailer|lot attendant|cosmetologist|barber|stylist|flight attendant|handyman|technicien\w*|contr[ôo]leur\s+technique|diagnostiqueur\s+immobilier|second\s+de\s+cuisine|cuisinier|boulanger|p[âa]tissier|chauffeur|cariste|magasinier|pr[ée]parateur\s+de\s+commandes|op[ée]rateur\w*|conducteur\w*|mechatroniker\w*|elektroniker\w*|elektriker\w*|industriemechaniker\w*|anlagenmechaniker\w*|berufskraftfahrer\w*|lkw[- ]?fahrer\w*|zusteller\w*|fachkraft\s+(?:für\s+)?(?:lagerlogistik|kurier|metalltechnik|veranstaltungstechnik|lebensmitteltechnik)|fachlagerist\w*|lagerist\w*|monteur\w*|automonteur\w*|servicemonteur\w*|schlosser\w*|schwei[ßs]er\w*|tischler\w*|hausmeister\w*|techniker\w*|t[ée]cnic[oa]\w*|operario\w*|operaio|manutentore|chauff[öo]r|lagerarbetare|magazynier|kierowca|monter\b|technik\b)\b|製造|整備|施工|保全/i,
  },

  // --- HR before finance: payroll/benefits wording appears in people roles
  {
    jobFunction: 'hr',
    confidence: 'high',
    reason: 'people title',
    pattern:
      /\b(?:recruiter|recruiting|recruitment|sourcer|talent acquisition|talent partner|talent management|talent specialist|talent manager|talent director|talent lead|talent coordinator|talent advisor|talent scout|talent development|talent operations|human resources|human resource|\bhr\b|hrbp|hris|people operations|people partner|people business partner|people manager|people specialist|people advisor|people director|people lead|people experience|employee relations|total rewards|compensation and benefits|compensation manager|compensation analyst|benefits specialist|benefits analyst|onboarding specialist|learning and development|learning specialist|learning partner|hr business partner|organizational development|workforce management|personalreferent\w*|personalberater\w*|personalmanager\w*|personalsachbearbeiter\w*|personalentwickler\w*|personalwesen|charg[ée]\s+de\s+recrutement|responsable\s+rh|assistant\s+rh|ressources\s+humaines|rekryter\w*|rekruter\w*|recursos\s+humanos|risorse\s+umane)\b|人事|採用|労務|인사/i,
  },

  // --- engineering / IT / security before data: "Data Engineer" is engineering
  {
    jobFunction: 'engineering',
    confidence: 'high',
    reason: 'engineering title',
    pattern:
      /\b(?:software|backend|back end|frontend|front end|full[ -]?stack|devops|devsecops|mlops|aiops|dataops|netops|infraops|dceo\b|sre\b|\bsde\b|\bswe\b|\btpm\b|site reliability|platform engineer|infrastructure engineer|cloud engineer|embedded|firmware|semiconductor|asic|fpga|vlsi|mechanical|electrical|civil|structural|chemical engineer|aerospace|manufacturing engineer|quality engineer|test engineer|qa engineer|qa analyst|qa lead|qa specialist|qa manager|qa director|test analyst|test lead|test manager|test specialist|automation tester|sdet|security engineer|security analyst|security specialist|security consultant|security architect|security manager|security director|security operations|soc analyst|appsec|penetration tester|network engineer|systems engineer|systems analyst|hardware engineer|field engineer|application(?:s)? engineer|support engineer|engineering manager|(?:vp|vice president|head|director)\s+of\s+engineering|\bengineering\b|\bengr\b|\bdev\s+eng\b|\bdevelopment\s+eng\b|cybersecurity|cyber security|infosec|information security|information technology|director of it|it manager|it specialist|it analyst|it support|it administrator|it director|it lead|it architect|it service|it operations|it security|data\s+center\s+(?:manager|director|lead|operations|engineer|specialist)|desktop support|systems? administrator|sysadmin|network administrator|database administrator|\bdba\b|architects?|developers?|programmers?|technical writer|scrum master|agile coach|release manager|drafter|tech lead|technical\s+(?:specialist|lead|manager|director|architect|consultant|advisor|analyst|program|project|product|operations|account|support)|technology\s+(?:consultant|manager|director|lead|specialist|architect|risk|officer|operations)|systems?\s+(?:specialist|consultant|integrator|manager|integration|design|lead|operations)|infrastructure\s+(?:specialist|manager|lead|analyst|architect|consultant|operations)|cloud\s+(?:specialist|consultant|manager|lead|operations|platform)|platform\s+(?:lead|manager|architect|specialist|operations)|integration\s+(?:specialist|consultant|developer|lead|architect)|application(?:s)?\s+(?:specialist|analyst|consultant|manager|support)|(?:it|software|cloud|sap|salesforce|workday|servicenow|erp|crm|oracle|cybersecurity|security|network|devops|platform|data|ai|ml)\s+consultant|\bsap\b.*(?:developer|analyst|architect|specialist|lead|manager|sa\b)|fachinformatiker\w*|systemadministrator\w*|netzwerkadministrator\w*|it[- ]?(?:berater|spezialist|projektmanager|systemelektroniker|administrator|support|leiter)\w*|chef\s+de\s+projet\s+(?:it|informatique|technique)|administrateur\s+(?:syst[èe]mes|r[ée]seaux|base\s+de\s+donn[ée]es)|ingenieur\w*|ing[ée]nieur\w*|entwickler\w*|d[ée]veloppeur\w*|ontwikkelaar\w*|systeembeheerder\w*|beheerder\w*|utvecklare|systemutvecklare|ingenj[öo]r\w*|desarrollador\w*|ingeniero\w*|sviluppatore|ingegnere|in[żz]ynier\w*|programista)\b|エンジニア|開発|インフラ|セキュリティ|社内SE|개발자|엔지니어/i,
  },
  { jobFunction: 'engineering', confidence: 'medium', reason: 'generic engineer', pattern: /\bengineers?\b|\beng\s+(?:i{1,3}|iv|[1-5])\b/i },

  // --- data / science / ML. `AI`/`ML` are case-sensitive on purpose: "C1.ai" in
  //     a company name otherwise reads as an AI role.
  {
    jobFunction: 'data',
    confidence: 'high',
    reason: 'data title',
    pattern:
      /\b(?:data scientist|data science|data analyst|business analyst|data engineer|data management|data steward|data specialist|data lead|data manager|data director|data operations|data quality|data visualization|data consultant|data product|data officer|data strategist|data platform|data intelligence|data insights|machine learning|ml engineer|ai engineer|analytics engineer|analytics manager|analytics consultant|analytics specialist|analytics lead|analytics director|business intelligence|\bbie\b|bi analyst|bi developer|bi consultant|bi lead|bi manager|data warehouse|data governance|data model(?:er|ler)|statistician|quantitative researcher|quantitative analyst|quantitative trader|quantitative strategist|research scientist|applied science|research science|research analyst|research associate|research fellow|researcher|applied scientist|decision scientist|economist|econometrician|bioinformatic\w*|deep learning|computer vision|\bnlp\b|insights?\s+(?:analyst|manager|lead|director)|measurement|forecasting|market research|pricing analyst|intelligence analyst|operations research|analityk\w*|analista|analyste)\b|データ|アナリスト|リサーチャー|研究/i,
  },
  { jobFunction: 'data', confidence: 'medium', reason: 'analytics wording', pattern: /\banalytics?\b|machine learning|\bscientist\b|\bscience\s+(?:manager|director|lead)\b/i },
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
      /\b(?:product manager|product mgr|product management|product owner|product designer|product strategist|product strategy|product specialist|product analyst|product lead|product director|product operations|product associate|product coordinator|product consultant|product development|\bpmt(?:-es)?\b|\bmaterials?\s+pm\b|(?:head|director|vp|vice president)(?:,|\s+of)\s+product\b|ux|ui designer|ux\/ui|ui\/ux|user experience|ux researcher|user researcher|interaction designer|visual designer|graphic designer|industrial designer|interior designer|motion designer|3d artist|illustrator|art director|creative director|creative lead|creative strategist|brand designer|design lead|design manager|design director|design strategist|design researcher|design systems|design consultant|design ops|photographer|videographer|animator|game artist|concept artist|technical artist|ergonome|graphiste|webdesigner|produktmanager\w*|produktdesigner\w*|chef\s+de\s+produit|dise[ñn]ador\w*)\b|デザイナー|プロダクトマネージャー/i,
  },
  { jobFunction: 'product_design', confidence: 'medium', reason: 'design wording', pattern: /\bdesigners?\b|\bdesign\s+(?:specialist|associate|coordinator|manager|director|lead)\b/i },

  // --- finance / accounting / corporate & institutional banking / risk
  {
    jobFunction: 'finance',
    confidence: 'high',
    reason: 'finance title',
    pattern:
      /\b(?:accountant|accounting|accounts payable|accounts receivable|auditor|audit|tax|treasury|treasurer|controller|bookkeep\w*|payroll|billing specialist|billing analyst|billing manager|billing coordinator|financial analyst|financial controller|financial planner|financial reporting|financial operations|financial services representative|financial consultant|financial specialist|financial manager|financial director|financial associate|financial management|financial planning|finance|fp&a|investment banking|investment banker|investment analyst|investment associate|investment officer|investment advisor|investment consultant|investment director|investment manager|corporate development|private equity|hedge fund|asset management|wealth management|wealth advisor|wealth manager|wealth planner|equity research|portfolio manager|portfolio analyst|portfolio specialist|fund manager|fund accountant|fund administrator|fund controller|credit analyst|credit officer|credit specialist|credit manager|credit controller|credit risk|collections specialist|loan officer|loan consultant|loan processor|lending|mortgage|underwrit\w*|claims adjuster|claims specialist|actuar\w*|risk analyst|risk manager|risk management|risk officer|risk specialist|risk director|risk lead|risk\s+&\s+\w+|market risk|operational risk|manager[;,]?\s*risk|quant|trader|trading|associate banker|premier banker|commercial banker|private banker|private client banker|corporate banker|corporate banking|business banker|(?<!personal\s)(?<!relationship\s)banker|banking|cost accountant|cost analyst|cost estimator|cost controller|cost manager|estimator|quantity surveyor|pricing manager|pricing specialist|pricing lead|investor relations|valuation|brokerage|chief financial officer|(?<!office of the )cfo|buchhalter\w*|bilanzbuchhalter\w*|bankkaufmann\w*|versicherungskaufmann\w*|finanz\w*|wirtschaftspr[üu]fer\w*|steuerberater\w*|steuerfachangestellte\w*|comptable|contr[ôo]leur\s+(?:de\s+gestion|financier)|gestionnaire\s+(?:de\s+paie|comptable|financier|sinistres|patrimoine)|conseiller\s+(?:financier|bancaire|patrimonial)|ekonom\b|redovisning\w*|boekhouder|financieel|contable|contabile|ksi[ęe]gow\w*|finans\w*)\b|経理|財務|会計|監査|재무|회계/i,
  },

  // --- legal & compliance
  {
    jobFunction: 'legal',
    confidence: 'high',
    reason: 'legal title',
    pattern:
      /\b(?:attorney|lawyer|paralegal|counsel|legal|litigation\s+(?:assistant|manager|specialist|support)|compliance(?:\s+(?:officer|manager|analyst|specialist|director|lead|associate|advisor|coordinator|consultant))?|regulatory (?:compliance|specialist|manager|director|analyst|consultant|lead|advisor|officer)|data privacy|privacy (?:officer|counsel|manager|specialist|analyst)|contracts? (?:manager|specialist|administrator|analyst|negotiator|advisor|coordinator|officer|lead|counsel)|subcontract\s+administration|patent|solicitor|barrister|jurist\w*|juriste\w*|avocat\w*|advocaat|abogad[oa]|avvocat[oa]|prawnik|radca\s+prawny|notary|notaire\w*|rechtsanwalt\w*|syndikus\w*|datenschutz\w*|anti[- ]money\s+laundering|\baml\b|\bkyc\b|sanctions (?:analyst|officer|specialist|manager)|financial crime|intellectual property|trademark|process server)\b|法務|コンプライアンス|知財/i,
  },

  // --- marketing & communications
  {
    jobFunction: 'marketing',
    confidence: 'high',
    reason: 'marketing title',
    pattern:
      /\b(?:marketing\w*|marketeer|martech|growth|seo|sem\b|content strategy|content strategist|content writer|content manager|content creator|content producer|content moderator|content editor|content lead|content specialist|copywriter|proofreader|social media|brand manager|brand strategist|brand ambassador|brand specialist|brand director|brand lead|brand coordinator|brand executive|brand\s+partner|community manager|community lead|community specialist|public relations|pr manager|pr specialist|pr director|public affairs|communications|demand generation|email marketing|media planner|media buyer|media manager|media director|media specialist|media strategist|media executive|digital strategist|digital media|event manager|events manager|event coordinator|events coordinator|event\s+specialist|market manager|merchandising|campaign manager|campaign specialist|go[- ]to[- ]market|developer advocate|developer relations|devrel|creative producer|executive producer|line producer|^producer$|managing editor|senior editor|journalist|reporter|ambassador|redakteur\w*|charg[ée]\s+de\s+communication|marknadsf[öo]r\w*|kommunikat[öo]r|mercadeo|comunicaci[óo]n|comunicazione)\b|マーケティング|マーケター|広報|宣伝|마케팅/i,
  },

  // --- sales / client advisory / revenue & partnerships
  {
    jobFunction: 'sales',
    confidence: 'high',
    reason: 'sales title',
    pattern:
      /\b(?:sales|account executive|account manager|accountmanager|account director|account representative|account coordinator|account specialist|account supervisor|account lead|account partner|key account|business development|\bbd\b|\bgtm\b|partner development|partner manager|partner director|partner lead|partner enablement|partnerships|channel manager|inside sales|outside sales|territory manager|solutions? engineer|solutions? consultant|solutions? advisor|solutions? specialist|solutions? architect|advisory solution|sales engineer|pre-?sales|revenue operations|revops|revenue enablement|revenue manager|revenue director|deal desk|sales development|\bbdr\b|\bsdr\b|customer success|client success|client relations|client partner|client advisor|client manager|client director|client onboarding|client associate|client engagement|client executive|client specialist|relationship manager|relationship director|relationship officer|teller|personal banker|relationship banker|wealth relationship|financial advisor|insurance agent|real estate|acquisition(?:s)? consultant|leasing consultant|leasing agent|leasing specialist|leasing manager|broker|specialty representative|field service representative|canvasser|commercial manager|commercial lead|commercial director|commercial officer|commercial analyst|commercial specialist|commercial advisor|commercial executive|commercial partner|commercial representative|mobile expert|style advisor|seed advisor|merchandiser|vendeur|vendeuse|associ[ée]\s+des\s+ventes|conseiller\s+(?:de\s+vente|commercial)|responsable\s+(?:commercial|des\s+ventes|grand\s+compte)|charg[ée]\s+d'affaires|vertrieb\w*|verk[äa]ufer\w*|kundenberater\w*|au[ßs]endienst\w*|s[äa]ljare|f[öo]rs[äa]ljning|verkoop\w*|comercial\b|vendedor\w*|venditore|commerciale\b|handlowiec|sprzedawca|przedstawiciel\s+handlowy)\b|営業|セールス|カスタマーサクセス|事業開発|영업/i,
  },

  // --- education. `principal` and bare `trainer` are deliberately absent
  //     ("Principal Consultant", "Personal Trainer").
  {
    jobFunction: 'education',
    confidence: 'high',
    reason: 'education title',
    pattern:
      /\b(?:teacher|instructor|tutor|professor|lecturer|curriculum|school|academic advisor|academic|faculty|teaching assistant|instructional aide|instructional designer|intervention specialist|head of school|educator|dean|registrar|admissions|librarian|early childhood|childcare|child development|special education|postdoctoral|postdoc|student advisor|student services|training\s+(?:manager|specialist|coordinator|lead|director|advisor)|delivery\s+trainer|erzieher\w*|lehrer\w*|dozent\w*|enseignant\w*|formateur\w*|l[äa]rare|docent\b|profesor\w*|insegnante|nauczyciel)\b|講師|教員|研修/i,
  },

  // --- operations / supply chain / program management / quality / site leadership / consulting
  {
    jobFunction: 'operations',
    confidence: 'high',
    reason: 'operations title',
    pattern:
      /\b(?:operations|operation\s+(?:specialist|manager|lead|coordinator|analyst|associate)|bizops|chief of staff|logistics|supply chain|procurement|purchasing|sourcing (?:manager|specialist|analyst|lead|director|principal)|vendor manager|category (?:manager|lead|specialist|buyer)|buyer|inventory|fulfillment|dispatch(?:er)?|scheduler|scheduling coordinator|production (?:supervisor|manager|lead|director|planner|scheduler|specialist|coordinator)|plant (?:manager|supervisor|director|superintendent)|facilities|facility manager|manufacturing (?:manager|supervisor|supv|lead|director|specialist)|construction (?:manager|superintendent|supervisor|director|coordinator|lead)|property (?:manager|supervisor|administrator|coordinator|director)|service (?:manager|delivery manager|director|supervisor)|quality (?:assurance|control|management|manager|director|lead|specialist|supervisor|auditor|officer|coordinator)|site quality|qualit[äa]tssicherung|qualit[äa]tsmanager\w*|ehs\b|hse\b|qhse\b|environmental (?:health|specialist|manager|consultant|advisor|intern)|sustainability (?:manager|specialist|lead|director|analyst)|injury prevention|health and safety|safety (?:manager|specialist|officer|director|coordinator|advisor|supervisor|inspector|engineer|lead)|continuous improvement|six sigma|deployment strategist|project (?:manager|management|coordinator|lead|director|controller|controls|planner|scheduler|specialist|officer|advisor|analyst|administrator|delivery)|program(?:me)? (?:manager|management|coordinator|director|lead|specialist|officer|analyst|associate)|pgm\s+mgr|manager programs?|delivery (?:manager|lead|consultant|director|specialist|coordinator)|implementation (?:manager|consultant|specialist|lead)|engagement manager|transformation (?:manager|lead|director|consultant)|process (?:manager|specialist|analyst|lead|improvement|owner|assistant)|package consultant|(?:management|strategy|strategic|business|operations|supply chain|transformation|change management|sustainability|esg|advisory|senior|principal|managing|associate)\s+consultant|strategy\s+(?:manager|director|lead|analyst|associate|advisor|partner|officer)|strategic\s+(?:sourcing|planning|initiatives|operations|programs?)|(?:demand|production|material|supply|product|merchandise|inventory|logistics|transport|freight|capacity|workforce|resource|event)\s+planner|planning (?:manager|specialist|analyst|lead|director)|store (?:manager|director|lead|leader|supervisor)|retail (?:manager|lead|leader|supervisor)|restaurant manager|hotel manager|general manager|country manager|unit manager|station manager|controls manager|assistant manager|area manager|district manager|regional manager|branch manager|site (?:manager|supervisor|director|superintendent|lead)|shift manager|shift supervisor|fleet (?:manager|supervisor|coordinator)|warehouse (?:manager|supervisor|lead|coordinator)|transportation\s+(?:specialist|manager|coordinator|lead|planner)|investigation\s+specialist|protective\s+intel|fitness manager|kids club manager|team\s+lead(?:er)?|responsable\s+(?:d'exploitation|logistique|production|qualit[ée]|achats|maintenance|magasin|boutique|site|atelier|op[ée]rations)|chef\s+(?:de\s+chantier|d'[ée]quipe|d'atelier|de\s+projet|de\s+secteur|de\s+rayon)|betriebsleiter\w*|projektleiter\w*|projektmanager\w*|bauleiter\w*|filialleiter\w*|schichtleiter\w*|teamleiter\w*|eink[äa]ufer\w*|disponent\w*|logistik\w*|projektledare|projectleider|werkvoorbereider|uitvoerder|inkoper|kierownik|koordynator|jefe\s+de)\b|コンサルタント|プロジェクトマネージャー|PMO|オペレーション|品質管理|生産管理|経営企画|事業企画|調達|購買|物流|プロセスアシスタント|물류|운영/i,
  },

  // --- admin & customer support: deliberately narrow so bare "specialist"/"associate"
  //     do not sweep unrelated strategy/leadership roles.
  {
    jobFunction: 'admin',
    confidence: 'medium',
    reason: 'administrative title',
    pattern:
      /\b(?:administrative assistant|administrative|executive assistant|personal assistant|team assistant|operations assistant|office manager|office administrator|office coordinator|office assistant|office specialist|branch administrator|receptionist|front desk|front office|concierge|data entry|clerk|secretary|secr[ée]taire|customer service|customer support|customer care|customer relations|customer advisor|customer representative|customer specialist|customer operations|technical support|support specialist|support representative|support coordinator|support agent|support associate|support advisor|client support|client care|call cent(?:er|re)|contact cent(?:er|re)|help ?desk|service desk|member services|member experience|member advisor|guest services|guest experience|guest relations|service associate|kids club associate|client services|customer experience|coordinator|document control|records specialist|sachbearbeiter\w*|b[üu]rokaufmann\w*|b[üu]romanagement|kaufmann|kauffrau|empfangsmitarbeiter\w*|assistant\s+(?:de\s+direction|administratif|commercial|gestion)|kundtj[äa]nst|handl[äa]ggare|administrativo|impiegato|addetto|medewerker)\b|事務|総務|秘書|カスタマーサポート|受付/i,
  },

  // --- medium-confidence structured domain fallbacks (strictly after all high-precision
  //     rules ran, preserving invariants for Personal Trainer / P&C Manager / bare words).
  {
    jobFunction: 'engineering',
    confidence: 'medium',
    reason: 'technical domain fallback',
    pattern: /\b(?:cyber|infosec|security|network|cloud|infrastructure|architecture|systems?|software|hardware|semiconductor|firmware|platform|integration|technical|technology|tech)\b/i,
  },
  {
    jobFunction: 'product_design',
    confidence: 'medium',
    reason: 'product or design domain fallback',
    pattern: /\b(?:product|design|ux|ui)\b/i,
  },
  {
    jobFunction: 'data',
    confidence: 'medium',
    reason: 'data or research domain fallback',
    pattern: /\b(?:data|research|science|analytics?|quant)\b/i,
  },
  {
    jobFunction: 'finance',
    confidence: 'medium',
    reason: 'finance domain fallback',
    pattern: /\b(?:financial(?!\s+advisor)|risk|cost|credit|audit|tax|treasury|insurance|underwrit\w*|billing|collections|investment|wealth|capital\s+markets)\b/i,
  },
  {
    jobFunction: 'sales',
    confidence: 'medium',
    reason: 'sales or client domain fallback',
    pattern: /\b(?:account|client|commercial|solutions?|enablement|partnerships?|business\s+development|sales|advisor)\b/i,
  },
  {
    jobFunction: 'marketing',
    confidence: 'medium',
    reason: 'marketing or media domain fallback',
    pattern: /\b(?:brand|media|social|community|events?|communications?|digital|creative|editorial|editor|producer|campaign|market\s+manager)\b/i,
  },
  {
    jobFunction: 'trades',
    confidence: 'medium',
    reason: 'generic technician, operator or field role',
    pattern: /\b(?:technicians?|tech\s+(?:i{1,3}|iv|v|[1-5])\b|operators?|inspectors?|maintenance|repair|field\s+service|lead\s+associate|warehouse|manufacturing|construction|production)\b/i,
  },
  {
    jobFunction: 'operations',
    confidence: 'medium',
    reason: 'generic consultant, strategy, project or European lead',
    pattern: /\b(?:consultants?|consulting|consultor\w*|consulente|berater\w*|strategy|strategic|strategist|supervisors?|project|program(?:me)?|planning|planner|quality|safety|delivery|practice|site|responsable|gestionnaire)\b/i,
  },
  {
    jobFunction: 'admin',
    confidence: 'medium',
    reason: 'generic support, administrator or representative',
    pattern: /\b(?:support|administrator|representative|customer|office|agent)\b/i,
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
