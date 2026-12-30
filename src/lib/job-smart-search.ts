import type {
  ActiveCompanyEntry,
  CityEntry,
  JobSearchDirectory,
} from '@/lib/job-search-directory';
import { normalizeLookupKey } from '@/lib/job-search-directory';

export type JobSearchIntent = 'exact_company' | 'exact_city' | 'compound' | 'keyword';

export interface ParsedJobSearchPlan {
  raw: string;
  normalized: string;
  intent: JobSearchIntent;
  /** Authoritative company filter when intent is `exact_company` or company-scoped `compound`. */
  companyNames: string[];
  /** Candidate companies matched by prefix/exact (used for relevance boosting in `keyword` mode). */
  boostCompanyNames: string[];
  /** Authoritative city filter when intent is `exact_city` or city-scoped `compound`. */
  cityMatch: CityEntry | null;
  /** Remaining free-text tokens to match against title (or title/company in `keyword` mode). */
  keywords: string[];
  /** Whether a fallback broad ILIKE pass is allowed if strict word-boundary returns 0 rows. */
  allowBroadFallback: boolean;
}

// Generic job/role words that must never be locked into `exact_company` even if
// a company happens to share that single-word name.
const AMBIGUOUS_ROLE_OR_SKILL_WORDS = new Set([
  'ai', 'ml', 'data', 'cloud', 'design', 'product', 'sales', 'finance',
  'marketing', 'intern', 'internship', 'engineer', 'engineering', 'developer',
  'analyst', 'manager', 'director', 'lead', 'senior', 'staff', 'junior',
  'remote', 'hybrid', 'onsite', 'research', 'security', 'platform', 'mobile',
  'frontend', 'backend', 'fullstack', 'quant', 'quantitative', 'trading',
  'go', 'golang', 'rust', 'java', 'python', 'react', 'node', 'sql', 'swift',
  'kotlin', 'ios', 'android', 'devops', 'sre', 'qa', 'pm', 'sde', 'swe',
  'hr', 'legal', 'operations', 'ops', 'strategy', 'consulting', 'consultant',
  'hardware', 'software', 'embedded', 'robotics', 'biotech', 'clinical',
  'core', 'global', 'digital', 'group', 'solutions', 'systems', 'labs',
  'capital', 'ventures', 'partners', 'media', 'health', 'energy', 'scale',
  'block', 'box', 'target', 'unity', 'square', 'chase',
  // U7-2 role abbreviations that must never lock to a company name
  'mle', 'llm', 'genai', 'nlp', 'cv', 'ds', 'da', 'de', 'ba', 'bi',
  'tpm', 'apm', 'fe', 'be', 'fs', 'sdet', 'ib', 'ibd', 'pe', 'vc',
  's&t', 'fpa', 'fp&a', 'ux', 'ui', 'ng', 'newgrad', 'asic', 'rtl', 'fpga',
  // S12-2: Ubiquitous cloud/platform skill keywords that must never hijack exact_company
  'aws', 'gcp', 'azure', 'sap', 'kubernetes', 'k8s', 'docker', 'terraform', 'kafka', 'spark',
]);

// S12-2: Employers whose name is also a widely-hired enterprise tech stack / platform.
// When paired with a role/skill modifier (e.g. "salesforce developer", "workday analyst",
// "snowflake data engineer", "servicenow admin", "oracle dba"), treat as skill-keyword
// search (boosting the vendor) instead of locking `company IN (...)` and dropping 90% of matches.
const DUAL_SKILL_PLATFORM_WORDS = new Set([
  'aws', 'salesforce', 'sap', 'workday', 'servicenow', 'oracle', 'snowflake',
  'tableau', 'splunk', 'mulesoft', 'pega', 'netsuite', 'shopify', 'hubspot',
  'adobe', 'cisco', 'vmware', 'okta', 'crowdstrike', 'fortinet', 'mongodb',
  'elastic', 'cloudflare', 'twilio', 'datadog', 'figma', 'redhat',
]);

const ROLE_MODIFIER_WORDS = new Set([
  'developer', 'dev', 'engineer', 'engineering', 'architect', 'consultant', 'consulting',
  'admin', 'administrator', 'analyst', 'analytics', 'specialist', 'manager', 'lead',
  'dba', 'support', 'implementation', 'integration', 'migration', 'platform', 'cloud',
  'devops', 'sre', 'data', 'security', 'intern', 'internship', 'senior', 'staff',
  'principal', 'junior', 'associate', 'programmer', 'designer', 'scientist', 'qa',
  'tester', 'sdet', 'operations', 'ops', 'functional', 'technical', 'solutions',
]);

export interface ParseJobSearchOptions {
  /** True when the caller already applied an explicit `company` / `company_exact` filter. */
  hasExactCompanyFilter?: boolean;
}

interface RoleSynonymSpec {
  /** PostgreSQL POSIX regex (`~*`, `\m` / `\M` word boundaries). */
  pg: string;
  /** Equivalent JS regex for in-memory relevance scoring. */
  js: RegExp;
  /** Restrict match strictly to job title (avoids noisy company-name hits). */
  titleOnly?: boolean;
}

// Curated English abbreviations + Chinese career terms -> high-precision regexes (Stage U7-2).
// Every short English token uses strict word boundaries so `go` never hits `MongoDB`,
// `cv` never hits `CVS`, `de` never hits `de` (French/German), and `quant` excludes `Quantity Surveyor`.
const ROLE_SYNONYM_SPECS: Record<string, RoleSynonymSpec> = {
  // Core S8-1 short terms (preserved exact PG patterns where existing tests assert them)
  quant: { pg: '\\mquant(itative|s)?\\M', js: /(?:^|[^a-z0-9])quant(?:itative|s)?(?:$|[^a-z0-9])/i },
  go: { pg: '\\m(go|golang)\\M', js: /(?:^|[^a-z0-9])(?:go|golang)(?:$|[^a-z0-9])/i },
  golang: { pg: '\\m(go|golang)\\M', js: /(?:^|[^a-z0-9])(?:go|golang)(?:$|[^a-z0-9])/i, titleOnly: true },
  sde: { pg: '\\m(sde|swe|software\\s+(development\\s+)?engineer)\\M', js: /\b(?:sde|swe|software\s+(?:development\s+)?engineer)\b/i, titleOnly: true },
  swe: { pg: '\\m(swe|sde|software\\s+(development\\s+)?engineer)\\M', js: /\b(?:swe|sde|software\s+(?:development\s+)?engineer)\b/i, titleOnly: true },

  // English role abbreviations (U7-2)
  mle: { pg: '\\m(mle|ml\\s+engineer|machine\\s+learning\\s+engineer)\\M', js: /\b(?:mle|ml\s+engineer|machine\s+learning\s+engineer)\b/i, titleOnly: true },
  llm: { pg: '\\m(llm|large\\s+language\\s+model)\\M', js: /\b(?:llm|large\s+language\s+model)\b/i, titleOnly: true },
  genai: { pg: '\\m(genai|gen\\s*ai|generative\\s+ai)\\M', js: /\b(?:genai|gen\s*ai|generative\s+ai)\b/i, titleOnly: true },
  nlp: { pg: '\\m(nlp|natural\\s+language\\s+processing)\\M', js: /\b(?:nlp|natural\s+language\s+processing)\b/i, titleOnly: true },
  cv: { pg: '\\mcomputer\\s+vision\\M', js: /\bcomputer\s+vision\b/i, titleOnly: true },
  ds: { pg: '\\mdata\\s+scien(tist|ce)\\M', js: /\bdata\s+scien(?:tist|ce)\b/i, titleOnly: true },
  da: { pg: '\\mdata\\s+analy(st|tics)\\M', js: /\bdata\s+analy(?:st|tics)\b/i, titleOnly: true },
  de: { pg: '\\mdata\\s+engineer(ing)?\\M', js: /\bdata\s+engineer(?:ing)?\b/i, titleOnly: true },
  ba: { pg: '\\mbusiness\\s+analy(st|tics)\\M', js: /\bbusiness\s+analy(?:st|tics)\b/i, titleOnly: true },
  bi: { pg: '\\m(bi|business\\s+intelligence)\\M', js: /\b(?:bi|business\s+intelligence)\b/i, titleOnly: true },
  pm: { pg: '\\m(pm|product\\s+manager|product\\s+management)\\M', js: /\b(?:pm|product\s+manager|product\s+management)\b/i, titleOnly: true },
  tpm: { pg: '\\m(tpm|technical\\s+program\\s+manager)\\M', js: /\b(?:tpm|technical\s+program\s+manager)\b/i, titleOnly: true },
  apm: { pg: '\\m(apm|associate\\s+product\\s+manager)\\M', js: /\b(?:apm|associate\s+product\s+manager)\b/i, titleOnly: true },
  sre: { pg: '\\m(sre|site\\s+reliability)\\M', js: /\b(?:sre|site\s+reliability)\b/i, titleOnly: true },
  devops: { pg: '\\m(devops|devsecops|site\\s+reliability)\\M', js: /\b(?:devops|devsecops|site\s+reliability)\b/i, titleOnly: true },
  fe: { pg: '\\mfront[- ]?end\\M', js: /\bfront[- ]?end\b/i, titleOnly: true },
  be: { pg: '\\mback[- ]?end\\M', js: /\bback[- ]?end\b/i, titleOnly: true },
  fs: { pg: '\\mfull[- ]?stack\\M', js: /\bfull[- ]?stack\b/i, titleOnly: true },
  fullstack: { pg: '\\mfull[- ]?stack\\M', js: /\bfull[- ]?stack\b/i, titleOnly: true },
  qa: { pg: '\\m(qa|sdet|quality\\s+assurance|test\\s+engineer)\\M', js: /\b(?:qa|sdet|quality\s+assurance|test\s+engineer)\b/i, titleOnly: true },
  sdet: { pg: '\\m(sdet|qa|quality\\s+assurance|test\\s+engineer)\\M', js: /\b(?:sdet|qa|quality\s+assurance|test\s+engineer)\b/i, titleOnly: true },
  ib: { pg: '\\m(ibd|investment\\s+banking|m&a)\\M', js: /\b(?:ibd|investment\s+banking|m&a)\b/i, titleOnly: true },
  ibd: { pg: '\\m(ibd|investment\\s+banking|capital\\s+markets|m&a)\\M', js: /\b(?:ibd|investment\s+banking|capital\s+markets|m&a)\b/i, titleOnly: true },
  pe: { pg: '\\mprivate\\s+equity\\M', js: /\bprivate\s+equity\b/i, titleOnly: true },
  vc: { pg: '\\mventure\\s+capital\\M', js: /\bventure\s+capital\b/i, titleOnly: true },
  's&t': { pg: '\\m(sales\\s*(&|and)\\s*trading|global\\s+markets)\\M', js: /\b(?:sales\s*(?:&|and)\s*trading|global\s+markets)\b/i, titleOnly: true },
  fpa: { pg: '\\m(fp&a|financial\\s+planning)\\M', js: /\b(?:fp&a|financial\s+planning)\b/i, titleOnly: true },
  'fp&a': { pg: '\\m(fp&a|financial\\s+planning)\\M', js: /\b(?:fp&a|financial\s+planning)\b/i, titleOnly: true },
  ux: { pg: '\\m(ux|user\\s+experience|product\\s+design(er)?)\\M', js: /\b(?:ux|user\s+experience|product\s+design(?:er)?)\b/i, titleOnly: true },
  ui: { pg: '\\m(ui|user\\s+interface|ui/ux)\\M', js: /\b(?:ui|user\s+interface|ui\/ux)\b/i, titleOnly: true },
  newgrad: { pg: '\\m(new\\s+grad(uate)?|graduate\\s+(engineer|analyst|program|scheme|role))\\M', js: /\b(?:new\s+grad(?:uate)?|graduate\s+(?:engineer|analyst|program|scheme|role))\b/i, titleOnly: true },
  ng: { pg: '\\m(new\\s+grad(uate)?|graduate\\s+(engineer|analyst|program|scheme|role))\\M', js: /\b(?:new\s+grad(?:uate)?|graduate\s+(?:engineer|analyst|program|scheme|role))\b/i, titleOnly: true },

  // Chinese career terms & abbreviations (U7-2)
  '软件开发': { pg: '\\m(software\\s+engineer|software\\s+developer|sde|swe)\\M', js: /\b(?:software\s+engineer|software\s+developer|sde|swe)\b/i, titleOnly: true },
  '软件工程': { pg: '\\m(software\\s+engineer|software\\s+developer|sde|swe)\\M', js: /\b(?:software\s+engineer|software\s+developer|sde|swe)\b/i, titleOnly: true },
  '软件工程师': { pg: '\\m(software\\s+engineer|software\\s+developer|sde|swe)\\M', js: /\b(?:software\s+engineer|software\s+developer|sde|swe)\b/i, titleOnly: true },
  '码农': { pg: '\\m(software\\s+engineer|software\\s+developer|sde|swe)\\M', js: /\b(?:software\s+engineer|software\s+developer|sde|swe)\b/i, titleOnly: true },
  '开发': { pg: '\\m(software\\s+engineer|developer|sde|swe)\\M', js: /\b(?:software\s+engineer|developer|sde|swe)\b/i, titleOnly: true },
  '后端': { pg: '\\m(back[- ]?end|server[- ]?side)\\M', js: /\b(?:back[- ]?end|server[- ]?side)\b/i, titleOnly: true },
  '后端开发': { pg: '\\m(back[- ]?end|server[- ]?side)\\M', js: /\b(?:back[- ]?end|server[- ]?side)\b/i, titleOnly: true },
  '后端工程师': { pg: '\\m(back[- ]?end|server[- ]?side)\\M', js: /\b(?:back[- ]?end|server[- ]?side)\b/i, titleOnly: true },
  '前端': { pg: '\\m(front[- ]?end|web\\s+developer)\\M', js: /\b(?:front[- ]?end|web\s+developer)\b/i, titleOnly: true },
  '前端开发': { pg: '\\m(front[- ]?end|web\\s+developer)\\M', js: /\b(?:front[- ]?end|web\s+developer)\b/i, titleOnly: true },
  '前端工程师': { pg: '\\m(front[- ]?end|web\\s+developer)\\M', js: /\b(?:front[- ]?end|web\s+developer)\b/i, titleOnly: true },
  '全栈': { pg: '\\mfull[- ]?stack\\M', js: /\bfull[- ]?stack\b/i, titleOnly: true },
  '全栈开发': { pg: '\\mfull[- ]?stack\\M', js: /\bfull[- ]?stack\b/i, titleOnly: true },
  '全栈工程师': { pg: '\\mfull[- ]?stack\\M', js: /\bfull[- ]?stack\b/i, titleOnly: true },
  '算法': { pg: '\\m(machine\\s+learning|ml\\s+engineer|algorithm|deep\\s+learning)\\M', js: /\b(?:machine\s+learning|ml\s+engineer|algorithm|deep\s+learning)\b/i, titleOnly: true },
  '算法工程师': { pg: '\\m(machine\\s+learning|ml\\s+engineer|algorithm|deep\\s+learning)\\M', js: /\b(?:machine\s+learning|ml\s+engineer|algorithm|deep\s+learning)\b/i, titleOnly: true },
  '机器学习': { pg: '\\m(machine\\s+learning|ml\\s+engineer|mle|deep\\s+learning)\\M', js: /\b(?:machine\s+learning|ml\s+engineer|mle|deep\s+learning)\b/i, titleOnly: true },
  '人工智能': { pg: '\\m(artificial\\s+intelligence|machine\\s+learning|ai\\s+engineer|ai\\s+research)\\M', js: /\b(?:artificial\s+intelligence|machine\s+learning|ai\s+engineer|ai\s+research)\b/i, titleOnly: true },
  '大模型': { pg: '\\m(llm|large\\s+language\\s+model|generative\\s+ai|genai|foundation\\s+model)\\M', js: /\b(?:llm|large\s+language\s+model|generative\s+ai|genai|foundation\s+model)\b/i, titleOnly: true },
  '数据科学': { pg: '\\mdata\\s+scien(tist|ce)\\M', js: /\bdata\s+scien(?:tist|ce)\b/i, titleOnly: true },
  '数据科学家': { pg: '\\mdata\\s+scien(tist|ce)\\M', js: /\bdata\s+scien(?:tist|ce)\b/i, titleOnly: true },
  '数据分析': { pg: '\\m(data\\s+analy(st|tics)|business\\s+intelligence)\\M', js: /\b(?:data\s+analy(?:st|tics)|business\s+intelligence)\b/i, titleOnly: true },
  '数据分析师': { pg: '\\m(data\\s+analy(st|tics)|business\\s+intelligence)\\M', js: /\b(?:data\s+analy(?:st|tics)|business\s+intelligence)\b/i, titleOnly: true },
  '数分': { pg: '\\m(data\\s+analy(st|tics)|business\\s+intelligence)\\M', js: /\b(?:data\s+analy(?:st|tics)|business\s+intelligence)\b/i, titleOnly: true },
  '数据工程': { pg: '\\m(data\\s+engineer(ing)?|analytics\\s+engineer)\\M', js: /\b(?:data\s+engineer(?:ing)?|analytics\s+engineer)\b/i, titleOnly: true },
  '数据工程师': { pg: '\\m(data\\s+engineer(ing)?|analytics\\s+engineer)\\M', js: /\b(?:data\s+engineer(?:ing)?|analytics\s+engineer)\b/i, titleOnly: true },
  '数仓': { pg: '\\m(data\\s+engineer(ing)?|data\\s+warehouse|analytics\\s+engineer)\\M', js: /\b(?:data\s+engineer(?:ing)?|data\s+warehouse|analytics\s+engineer)\b/i, titleOnly: true },
  '商业分析': { pg: '\\mbusiness\\s+analy(st|tics)\\M', js: /\bbusiness\s+analy(?:st|tics)\b/i, titleOnly: true },
  '商分': { pg: '\\mbusiness\\s+analy(st|tics)\\M', js: /\bbusiness\s+analy(?:st|tics)\b/i, titleOnly: true },
  '产品经理': { pg: '\\m(product\\s+manager|product\\s+management|product\\s+owner)\\M', js: /\b(?:product\s+manager|product\s+management|product\s+owner)\b/i, titleOnly: true },
  '产品': { pg: '\\m(product\\s+manager|product\\s+management|product\\s+owner)\\M', js: /\b(?:product\s+manager|product\s+management|product\s+owner)\b/i, titleOnly: true },
  '量化': { pg: '\\mquant(itative|s)?\\M', js: /(?:^|[^a-z0-9])quant(?:itative|s)?(?:$|[^a-z0-9])/i, titleOnly: true },
  '量化研究': { pg: '\\mquant(itative)?\\s+(research(er)?|analyst)\\M', js: /\bquant(?:itative)?\s+(?:research(?:er)?|analyst)\b/i, titleOnly: true },
  '量化交易': { pg: '\\mquant(itative)?\\s+(trad(er|ing))\\M', js: /\bquant(?:itative)?\s+trad(?:er|ing)\b/i, titleOnly: true },
  '投行': { pg: '\\m(investment\\s+banking|ibd|capital\\s+markets|m&a)\\M', js: /\b(?:investment\s+banking|ibd|capital\s+markets|m&a)\b/i, titleOnly: true },
  '投资银行': { pg: '\\m(investment\\s+banking|ibd|capital\\s+markets|m&a)\\M', js: /\b(?:investment\s+banking|ibd|capital\s+markets|m&a)\b/i, titleOnly: true },
  '私募': { pg: '\\mprivate\\s+equity\\M', js: /\bprivate\s+equity\b/i, titleOnly: true },
  '行研': { pg: '\\m(equity\\s+research|investment\\s+research)\\M', js: /\b(?:equity\s+research|investment\s+research)\b/i, titleOnly: true },
  '金融': { pg: '\\m(finance|financial\\s+analyst|fp&a|treasury)\\M', js: /\b(?:finance|financial\s+analyst|fp&a|treasury)\b/i, titleOnly: true },
  '财务': { pg: '\\m(finance|financial\\s+analyst|fp&a|accounting|accountant)\\M', js: /\b(?:finance|financial\s+analyst|fp&a|accounting|accountant)\b/i, titleOnly: true },
  '审计': { pg: '\\m(audit(or|ing)?|assurance)\\M', js: /\b(?:audit(?:or|ing)?|assurance)\b/i, titleOnly: true },
  '精算': { pg: '\\mactuar(y|ial)\\M', js: /\bactuar(?:y|ial)\b/i, titleOnly: true },
  '风控': { pg: '\\m(risk|credit\\s+risk|market\\s+risk|fraud)\\M', js: /\b(?:risk|credit\s+risk|market\s+risk|fraud)\b/i, titleOnly: true },
  '合规': { pg: '\\m(compliance|regulatory)\\M', js: /\b(?:compliance|regulatory)\b/i, titleOnly: true },
  '咨询': { pg: '\\m(consult(ant|ing)|strategy)\\M', js: /\b(?:consult(?:ant|ing)|strategy)\b/i, titleOnly: true },
  '顾问': { pg: '\\mconsult(ant|ing)\\M', js: /\bconsult(?:ant|ing)\b/i, titleOnly: true },
  '市场': { pg: '\\m(marketing|brand|growth|communications)\\M', js: /\b(?:marketing|brand|growth|communications)\b/i, titleOnly: true },
  '营销': { pg: '\\m(marketing|brand|growth|demand\\s+generation)\\M', js: /\b(?:marketing|brand|growth|demand\s+generation)\b/i, titleOnly: true },
  '法务': { pg: '\\m(legal|counsel|attorney|lawyer|paralegal)\\M', js: /\b(?:legal|counsel|attorney|lawyer|paralegal)\b/i, titleOnly: true },
  '律师': { pg: '\\m(attorney|lawyer|counsel)\\M', js: /\b(?:attorney|lawyer|counsel)\b/i, titleOnly: true },
  '芯片': { pg: '\\m(hardware|asic|rtl|fpga|silicon|semiconductor|vlsi)\\M', js: /\b(?:hardware|asic|rtl|fpga|silicon|semiconductor|vlsi)\b/i, titleOnly: true },
  '硬件': { pg: '\\m(hardware|asic|rtl|fpga|silicon|electrical\\s+engineer)\\M', js: /\b(?:hardware|asic|rtl|fpga|silicon|electrical\s+engineer)\b/i, titleOnly: true },
  '半导体': { pg: '\\m(semiconductor|silicon|asic|rtl|vlsi|foundry)\\M', js: /\b(?:semiconductor|silicon|asic|rtl|vlsi|foundry)\b/i, titleOnly: true },
  '嵌入式': { pg: '\\m(embedded|firmware)\\M', js: /\b(?:embedded|firmware)\b/i, titleOnly: true },
  '网络安全': { pg: '\\m(security\\s+engineer|cybersecurity|infosec|appsec)\\M', js: /\b(?:security\s+engineer|cybersecurity|infosec|appsec)\b/i, titleOnly: true },
  '安全': { pg: '\\m(security\\s+engineer|cybersecurity|infosec|appsec)\\M', js: /\b(?:security\s+engineer|cybersecurity|infosec|appsec)\b/i, titleOnly: true },
  '运维': { pg: '\\m(devops|sre|site\\s+reliability|infrastructure)\\M', js: /\b(?:devops|sre|site\s+reliability|infrastructure)\b/i, titleOnly: true },
  '测试': { pg: '\\m(qa|sdet|quality\\s+assurance|test\\s+engineer)\\M', js: /\b(?:qa|sdet|quality\s+assurance|test\s+engineer)\b/i, titleOnly: true },
  '测开': { pg: '\\m(sdet|qa|test\\s+engineer|quality\\s+assurance)\\M', js: /\b(?:sdet|qa|test\s+engineer|quality\s+assurance)\b/i, titleOnly: true },
  '设计': { pg: '\\m(product\\s+design(er)?|ux|ui/ux|interaction\\s+design)\\M', js: /\b(?:product\s+design(?:er)?|ux|ui\/ux|interaction\s+design)\b/i, titleOnly: true },
  '供应链': { pg: '\\m(supply\\s+chain|procurement|logistics)\\M', js: /\b(?:supply\s+chain|procurement|logistics)\b/i, titleOnly: true },
  '运营': { pg: '\\m(operations|program\\s+manager|business\\s+operations)\\M', js: /\b(?:operations|program\s+manager|business\s+operations)\b/i, titleOnly: true },
  '实习': { pg: '\\m(intern(ship)?|co-?op|werkstudent|stage)\\M', js: /\b(?:intern(?:ship)?|co-?op|werkstudent|stage)\b/i, titleOnly: true },
  '实习生': { pg: '\\m(intern(ship)?|co-?op|werkstudent|stage)\\M', js: /\b(?:intern(?:ship)?|co-?op|werkstudent|stage)\b/i, titleOnly: true },
  '暑期实习': { pg: '\\m(summer\\s+intern(ship)?|summer\\s+analyst|summer\\s+associate)\\M', js: /\b(?:summer\s+intern(?:ship)?|summer\s+analyst|summer\s+associate)\b/i, titleOnly: true },
  '校招': { pg: '\\m(new\\s+grad(uate)?|graduate|campus|early\\s+career)\\M', js: /\b(?:new\s+grad(?:uate)?|graduate|campus|early\s+career)\b/i, titleOnly: true },
  '应届': { pg: '\\m(new\\s+grad(uate)?|graduate|campus|early\\s+career)\\M', js: /\b(?:new\s+grad(?:uate)?|graduate|campus|early\s+career)\b/i, titleOnly: true },
  '管培': { pg: '\\m(leadership\\s+development|rotational|management\\s+trainee|graduate\\s+program)\\M', js: /\b(?:leadership\s+development|rotational|management\s+trainee|graduate\s+program)\b/i, titleOnly: true },
  '生物医药': { pg: '\\m(clinical|biotech|biopharma|bioinformatics|pharmacovigilance)\\M', js: /\b(?:clinical|biotech|biopharma|bioinformatics|pharmacovigilance)\b/i, titleOnly: true },
  '临床': { pg: '\\m(clinical|pharmacovigilance|biostatistics)\\M', js: /\b(?:clinical|pharmacovigilance|biostatistics)\b/i, titleOnly: true },
};

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function escapeIlikePattern(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export function isShortAsciiToken(token: string): boolean {
  return /^[a-z0-9]{1,4}$/i.test(token);
}

/**
 * Builds a PostgreSQL `~*` (case-insensitive POSIX regex) word-boundary pattern
 * for short ASCII tokens so `amd` never matches `Camden`/`SaMD`, `meta` never
 * matches `Metal`/`Metabolic`, and `go` never matches `MongoDB`/`Chicago`.
 */
export function buildPostgresWordRegex(token: string): string | null {
  const lower = token.toLowerCase();
  if (ROLE_SYNONYM_SPECS[lower]) return ROLE_SYNONYM_SPECS[lower].pg;
  if (/^[a-z0-9]{1,4}$/i.test(lower)) {
    return `\\m${escapeRegexLiteral(lower)}\\M`;
  }
  return null;
}

export function isTitleOnlySynonym(token: string): boolean {
  const spec = ROLE_SYNONYM_SPECS[token.toLowerCase()];
  return Boolean(spec?.titleOnly);
}

/**
 * Splits unspaced CJK compound queries such as `谷歌后端`, `高盛量化`, `伦敦数据分析`,
 * `纽约投行实习` into `[entity, roleTokens...]` when the prefix matches a known
 * Chinese company/city alias and the suffix matches one or more role synonyms.
 */
function splitUnspacedCjkQuery(
  raw: string,
  directory: JobSearchDirectory,
): { companyNames: string[]; cityMatch: CityEntry | null; keywords: string[] } | null {
  if (!/[\u4e00-\u9fff]/.test(raw) || /\s/.test(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length < 4 || ROLE_SYNONYM_SPECS[trimmed]) return null;

  const parseRoleSuffix = (suffix: string): string[] | null => {
    if (!suffix) return null;
    if (ROLE_SYNONYM_SPECS[suffix]) return [suffix];
    // Try two-part Chinese role suffix (e.g. `投行实习`, `算法校招`, `量化暑期实习`)
    for (let split = suffix.length - 2; split >= 2; split -= 1) {
      const a = suffix.slice(0, split);
      const b = suffix.slice(split);
      if (ROLE_SYNONYM_SPECS[a] && ROLE_SYNONYM_SPECS[b]) return [a, b];
    }
    return null;
  };

  for (let len = Math.min(6, trimmed.length - 2); len >= 2; len -= 1) {
    const head = trimmed.slice(0, len);
    const tail = trimmed.slice(len);
    const roleTokens = parseRoleSuffix(tail);
    if (!roleTokens) continue;

    const companies = lookupExactCompany(head, directory, false);
    if (companies.length > 0) {
      return { companyNames: companies.map((c) => c.name), cityMatch: null, keywords: roleTokens };
    }
    const city = directory.citiesByAlias.get(normalizeLookupKey(head));
    if (city) {
      return { companyNames: [], cityMatch: city, keywords: roleTokens };
    }
  }
  return null;
}

// Stage S10-1: Legal / corporate entity suffixes that users type as part of an
// employer's formal name (e.g. "Apple Inc.", "Stripe LLC", "Amazon Technologies",
// "Veeva Systems Inc.", "Meta Platforms"). Deliberately excludes "systems" on its
// own so role queries like "Google Systems" still match Systems Engineer roles;
// known "* Systems" employers (Veeva Systems, Cisco Systems, Adobe Systems, etc.)
// are explicitly mapped in `CURATED_COMPANY_ALIASES`.
const QUERY_CORPORATE_SUFFIX_RE =
  /(?:,?\s+(?:inc\.?|incorporated|corp\.?|corporation|llc\.?|llp\.?|ltd\.?|limited|plc|gmbh|s\.a\.|b\.v\.|n\.v\.|co\.?|company|holdings|enterprises|technologies|technology|platforms|pharmaceuticals|therapeutics|biosciences|semiconductors?|bancorp))+$/i;

function stripQueryCorporateSuffix(norm: string): string {
  return norm.replace(QUERY_CORPORATE_SUFFIX_RE, '').trim();
}

function lookupExactCompany(
  phrase: string,
  directory: JobSearchDirectory,
  allowAmbiguous = false,
): ActiveCompanyEntry[] {
  const norm = normalizeLookupKey(phrase);
  if (!norm) return [];
  if (!allowAmbiguous && AMBIGUOUS_ROLE_OR_SKILL_WORDS.has(norm)) return [];
  const exact = directory.byExactName.get(norm);
  if (exact && exact.length > 0) return exact;
  const aliased = directory.byAlias.get(norm);
  if (aliased && aliased.length > 0) return aliased;

  // Retry after stripping corporate/legal entity suffixes (e.g. "Veeva Systems Inc." -> "veeva systems" -> Veeva)
  const stripped = stripQueryCorporateSuffix(norm);
  if (stripped && stripped !== norm) {
    if (!allowAmbiguous && AMBIGUOUS_ROLE_OR_SKILL_WORDS.has(stripped)) return [];
    const exactStripped = directory.byExactName.get(stripped);
    if (exactStripped && exactStripped.length > 0) return exactStripped;
    const aliasedStripped = directory.byAlias.get(stripped);
    if (aliasedStripped && aliasedStripped.length > 0) return aliasedStripped;
  }
  return [];
}

function lookupPrefixCompanies(phrase: string, directory: JobSearchDirectory, limit = 8): string[] {
  const norm = normalizeLookupKey(phrase);
  if (!norm || norm.length < 2) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (entry: ActiveCompanyEntry) => {
    if (seen.has(entry.name) || out.length >= limit) return;
    seen.add(entry.name);
    out.push(entry.name);
  };
  for (const e of directory.byExactName.get(norm) ?? []) add(e);
  for (const e of directory.byAlias.get(norm) ?? []) add(e);
  if (norm.length >= 3) {
    for (const e of directory.companies) {
      if (e.normalizedName.startsWith(norm)) add(e);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function splitTokens(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[,;|/]+|[,;|/]+$/g, ''))
    .filter(Boolean);
}

/**
 * Tries to peel a known company entity from the start or end of a multi-word
 * query (e.g. `amd software engineer`, `goldman sachs intern`, `intern google`).
 */
function extractCompanySpan(
  tokens: string[],
  directory: JobSearchDirectory,
): { companies: ActiveCompanyEntry[]; remaining: string[] } | null {
  if (tokens.length < 2) return null;
  const maxSpan = Math.min(3, tokens.length - 1);

  // Prefer longest prefix match first (e.g. "goldman sachs intern" -> "goldman sachs")
  for (let len = maxSpan; len >= 1; len -= 1) {
    const head = tokens.slice(0, len).join(' ');
    const matched = lookupExactCompany(head, directory, len >= 2);
    if (matched.length > 0) {
      return { companies: matched, remaining: tokens.slice(len) };
    }
  }

  // Then check longest suffix match (e.g. "software engineer amd", "quant jane street")
  for (let len = maxSpan; len >= 1; len -= 1) {
    const tail = tokens.slice(tokens.length - len).join(' ');
    const matched = lookupExactCompany(tail, directory, len >= 2);
    if (matched.length > 0) {
      return { companies: matched, remaining: tokens.slice(0, tokens.length - len) };
    }
  }

  return null;
}

/**
 * Tries to peel a known city entity from the start or end of a multi-word
 * query (e.g. `san francisco backend`, `quant london`, `nyc intern`).
 */
function extractCitySpan(
  tokens: string[],
  directory: JobSearchDirectory,
): { city: CityEntry; remaining: string[] } | null {
  if (tokens.length < 2) return null;
  const maxSpan = Math.min(3, tokens.length - 1);

  for (let len = maxSpan; len >= 1; len -= 1) {
    const head = normalizeLookupKey(tokens.slice(0, len).join(' '));
    const city = directory.citiesByAlias.get(head);
    if (city) {
      return { city, remaining: tokens.slice(len) };
    }
  }
  for (let len = maxSpan; len >= 1; len -= 1) {
    const tail = normalizeLookupKey(tokens.slice(tokens.length - len).join(' '));
    const city = directory.citiesByAlias.get(tail);
    if (city) {
      return { city, remaining: tokens.slice(0, tokens.length - len) };
    }
  }
  return null;
}

export function parseJobSearchQuery(
  rawQuery: string,
  directory: JobSearchDirectory,
  options: ParseJobSearchOptions = {},
): ParsedJobSearchPlan {
  const raw = rawQuery.trim();
  const normalized = normalizeLookupKey(raw);
  const skipCompanyLock = Boolean(options.hasExactCompanyFilter);
  if (!normalized) {
    return {
      raw: '',
      normalized: '',
      intent: 'keyword',
      companyNames: [],
      boostCompanyNames: [],
      cityMatch: null,
      keywords: [],
      allowBroadFallback: false,
    };
  }

  // 1. Whole query is an unambiguous employer name / alias / ticker (e.g. "amd", "meta", "nvda", "jpm")
  // Skipped when the caller already pinned `company_exact`/`company` (e.g. searching "salesforce" inside Barclays).
  if (!skipCompanyLock) {
    const exactCompanies = lookupExactCompany(normalized, directory, false);
    if (exactCompanies.length > 0) {
      const names = exactCompanies.map((c) => c.name);
      return {
        raw,
        normalized,
        intent: 'exact_company',
        companyNames: names,
        boostCompanyNames: names,
        cityMatch: null,
        keywords: [],
        allowBroadFallback: false,
      };
    }
  }

  // 2. Whole query is a known job hub city (e.g. "san francisco", "london", "nyc", "旧金山")
  const exactCity = directory.citiesByAlias.get(normalized);
  if (exactCity) {
    return {
      raw,
      normalized,
      intent: 'exact_city',
      companyNames: [],
      boostCompanyNames: [],
      cityMatch: exactCity,
      keywords: [],
      allowBroadFallback: false,
    };
  }

  const tokens = splitTokens(raw);

  // 3. Multi-word compound query: peel company and/or city + role tokens
  if (tokens.length >= 2) {
    let remaining = [...tokens];
    let companyNames: string[] = [];
    let boostCompanyNames: string[] = [];
    let cityMatch: CityEntry | null = null;

    if (!skipCompanyLock) {
      const peeledCompany = extractCompanySpan(remaining, directory);
      if (peeledCompany) {
        const peeledTokenCount = remaining.length - peeledCompany.remaining.length;
        const peeledHead = peeledTokenCount === 1
          ? normalizeLookupKey(
            remaining.find((tok) => !peeledCompany.remaining.includes(tok)) || '',
          )
          : '';
        const remainingHasRoleModifier = peeledCompany.remaining.some((tok) =>
          ROLE_MODIFIER_WORDS.has(normalizeLookupKey(tok)),
        );
        if (peeledTokenCount === 1 && DUAL_SKILL_PLATFORM_WORDS.has(peeledHead) && remainingHasRoleModifier) {
          // Tech-stack platform + role query (e.g. "salesforce developer", "workday analyst"):
          // boost the platform vendor without excluding all other employers hiring that stack.
          boostCompanyNames = peeledCompany.companies.map((c) => c.name);
        } else {
          companyNames = peeledCompany.companies.map((c) => c.name);
          boostCompanyNames = companyNames;
          remaining = peeledCompany.remaining;
        }
      }
    }

    // If remaining still has >=2 tokens, or remaining itself is a city (e.g. "amd austin" / "google london")
    if (remaining.length >= 2) {
      const peeledCity = extractCitySpan(remaining, directory);
      if (peeledCity) {
        cityMatch = peeledCity.city;
        remaining = peeledCity.remaining;
      }
    } else if (remaining.length === 1 && companyNames.length > 0) {
      const maybeCity = directory.citiesByAlias.get(normalizeLookupKey(remaining[0]));
      if (maybeCity) {
        cityMatch = maybeCity;
        remaining = [];
      }
    }

    if (companyNames.length > 0 || cityMatch) {
      return {
        raw,
        normalized,
        intent: 'compound',
        companyNames,
        boostCompanyNames,
        cityMatch,
        keywords: remaining.slice(0, 5),
        allowBroadFallback: remaining.length > 0,
      };
    }

    // Pure multi-word role query (e.g. "senior backend engineer", "salesforce developer", "sap consultant")
    const fallbackBoost = boostCompanyNames.length > 0
      ? boostCompanyNames
      : (() => {
        const whole = lookupPrefixCompanies(normalized, directory, 4);
        if (whole.length > 0) return whole;
        if (!skipCompanyLock && DUAL_SKILL_PLATFORM_WORDS.has(normalizeLookupKey(tokens[0] || ''))) {
          return lookupPrefixCompanies(tokens[0], directory, 4);
        }
        return [];
      })();
    return {
      raw,
      normalized,
      intent: 'compound',
      companyNames: [],
      boostCompanyNames: fallbackBoost,
      cityMatch: null,
      keywords: tokens.slice(0, 5),
      allowBroadFallback: true,
    };
  }

  // 3b. Unspaced CJK compound query (e.g. "谷歌后端", "高盛量化", "伦敦数据分析", "纽约投行实习")
  if (tokens.length === 1) {
    const cjkSplit = splitUnspacedCjkQuery(raw, directory);
    if (cjkSplit && (!skipCompanyLock || cjkSplit.companyNames.length === 0)) {
      return {
        raw,
        normalized,
        intent: 'compound',
        companyNames: cjkSplit.companyNames,
        boostCompanyNames: cjkSplit.companyNames,
        cityMatch: cjkSplit.cityMatch,
        keywords: cjkSplit.keywords,
        allowBroadFallback: false,
      };
    }
  }

  // 4. Single-token general keyword / ambiguous word / partial company prefix
  const token = tokens[0] || raw;
  const boostCompanies = skipCompanyLock ? [] : lookupPrefixCompanies(normalized, directory, 8);
  const wordRegex = buildPostgresWordRegex(token);

  return {
    raw,
    normalized,
    intent: 'keyword',
    companyNames: [],
    boostCompanyNames: boostCompanies,
    cityMatch: null,
    keywords: [token],
    // Short ambiguous tokens (`go`, `ai`, `quant`, `pm`, `aws`) stay word-bounded instead
    // of falling back to garbage substring matches (`MongoDB`, `Quantity Surveyor`, `Laws`).
    allowBroadFallback: !wordRegex,
  };
}

export interface SearchQueryApplyOptions {
  hasCityColumn: boolean;
  broadFallback?: boolean;
  /** True when the request already filtered `country` explicitly (do not override with city.countryCode). */
  hasExplicitCountryFilter?: boolean;
}

interface PostgrestFilterableQuery {
  in(column: string, values: readonly string[]): this;
  or(filters: string): this;
  ilike(column: string, pattern: string): this;
  filter(column: string, operator: string, value: string): this;
}

function applyCityFilter<T extends PostgrestFilterableQuery>(
  query: T,
  city: CityEntry,
  hasCityColumn: boolean,
  hasExplicitCountryFilter?: boolean,
): T {
  let next = query;
  // S12-2: Bind city.countryCode when no explicit country filter was set so "London" never
  // returns London, Ontario (CA) and "Boston" (including Cambridge) never returns Cambridge, UK.
  if (city.countryCode && !hasExplicitCountryFilter) {
    next = next.in('country_code', [city.countryCode]);
  }
  if (hasCityColumn && city.cities.length > 0) {
    return next.in('city', city.cities);
  }
  const regionParts = city.regionTerms.map(
    (term) => `region.ilike.${quotePostgrestValue(`%${escapeIlikePattern(term)}%`)}`,
  );
  return regionParts.length > 0 ? next.or(regionParts.join(',')) : next;
}

function buildTokenTitleOrCompanyClause(
  token: string,
  broadFallback: boolean,
  includeCityFallback = false,
): string {
  const wordRegex = !broadFallback ? buildPostgresWordRegex(token) : null;
  if (wordRegex) {
    const quotedRegex = quotePostgrestValue(wordRegex);
    if (isTitleOnlySynonym(token)) {
      return `title.imatch.${quotedRegex}`;
    }
    return `title.imatch.${quotedRegex},company.imatch.${quotedRegex}`;
  }
  const quotedPattern = quotePostgrestValue(`%${escapeIlikePattern(token)}%`);
  if (includeCityFallback) {
    return `title.ilike.${quotedPattern},company.ilike.${quotedPattern},city.ilike.${quotedPattern}`;
  }
  return `title.ilike.${quotedPattern},company.ilike.${quotedPattern}`;
}

function applyTitleTokenFilter<T extends PostgrestFilterableQuery>(
  query: T,
  token: string,
  broadFallback: boolean,
): T {
  const wordRegex = !broadFallback ? buildPostgresWordRegex(token) : null;
  if (wordRegex) {
    return query.filter('title', 'imatch', wordRegex);
  }
  return query.ilike('title', `%${escapeIlikePattern(token)}%`);
}

/**
 * Applies a parsed search plan onto a Supabase/PostgREST query builder.
 * Every PostgREST `.or()` clause quotes values safely to prevent PGRST100
 * syntax errors on commas, parentheses, or backslashes.
 */
export function applyJobSearchPlanToQuery<T extends PostgrestFilterableQuery>(
  query: T,
  plan: ParsedJobSearchPlan,
  options: SearchQueryApplyOptions,
): T {
  if (!plan.normalized) return query;
  const broad = Boolean(options.broadFallback);

  if (plan.intent === 'exact_company' && plan.companyNames.length > 0) {
    return query.in('company', plan.companyNames);
  }

  if (plan.intent === 'exact_city' && plan.cityMatch) {
    return applyCityFilter(query, plan.cityMatch, options.hasCityColumn, options.hasExplicitCountryFilter);
  }

  let next = query;
  if (plan.companyNames.length > 0) {
    next = next.in('company', plan.companyNames);
  }
  if (plan.cityMatch) {
    next = applyCityFilter(next, plan.cityMatch, options.hasCityColumn, options.hasExplicitCountryFilter);
  }

  if (plan.keywords.length > 0) {
    if (plan.companyNames.length > 0) {
      // Company already pinned -> match remaining keywords strictly on title
      for (const token of plan.keywords) {
        next = applyTitleTokenFilter(next, token, broad);
      }
    } else if (plan.cityMatch) {
      // City already pinned -> match remaining keywords on title or company
      for (const token of plan.keywords) {
        next = next.or(buildTokenTitleOrCompanyClause(token, broad));
      }
    } else if (plan.keywords.length === 1) {
      const includeCityFallback = broad
        && options.hasCityColumn
        && plan.keywords[0].length >= 4
        && !isTitleOnlySynonym(plan.keywords[0]);
      next = next.or(buildTokenTitleOrCompanyClause(plan.keywords[0], broad, includeCityFallback));
    } else {
      // Multi-word free query (e.g. "senior backend engineer"): every token must
      // appear in either title or company (AND across tokens, order-independent).
      for (const token of plan.keywords) {
        next = next.or(buildTokenTitleOrCompanyClause(token, broad));
      }
    }
  }

  return next;
}

export interface SearchRankableRow {
  title?: unknown;
  company?: unknown;
  city?: unknown;
  region?: unknown;
}

function hasJsWordBoundaryMatch(text: string, token: string): boolean {
  const lower = token.toLowerCase();
  const syn = ROLE_SYNONYM_SPECS[lower];
  if (syn) return syn.js.test(text);
  if (/^[a-z0-9+#.-]+$/i.test(lower)) {
    const escaped = escapeRegexLiteral(lower);
    const left = /^[a-z0-9]/i.test(lower) ? '(?:^|[^a-z0-9])' : '';
    const right = /[a-z0-9]$/i.test(lower) ? '(?:$|[^a-z0-9])' : '';
    return new RegExp(`${left}${escaped}${right}`, 'i').test(text);
  }
  return text.toLowerCase().includes(lower);
}

export function scoreJobSearchRelevance(
  row: SearchRankableRow,
  plan: ParsedJobSearchPlan,
): number {
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  const company = typeof row.company === 'string' ? row.company.trim() : '';
  const city = typeof row.city === 'string' ? row.city.trim() : '';
  const region = typeof row.region === 'string' ? row.region.trim() : '';

  const titleLower = title.toLowerCase();
  const companyLower = company.toLowerCase();
  const norm = plan.normalized;

  let score = 0;

  // Tier 1: Exact company match (or matched alias/ticker company)
  if (
    companyLower === norm
    || plan.companyNames.some((c) => c.toLowerCase() === companyLower)
  ) {
    score += 1000;
  } else if (plan.boostCompanyNames.some((c) => c.toLowerCase() === companyLower)) {
    // Tier 2: High-confidence company prefix / alias match (e.g. "goldman" -> "Goldman Sachs")
    score += companyLower.startsWith(norm) ? 880 : 820;
  } else if (norm.length >= 2 && companyLower.startsWith(norm)) {
    score += 800;
  } else if (hasJsWordBoundaryMatch(company, norm)) {
    score += 620;
  }

  // Tier 3: Exact phrase match in title with word boundary
  if (plan.keywords.length > 0) {
    const phrase = plan.keywords.join(' ').toLowerCase();
    if (titleLower === phrase) {
      score += 780;
    } else if (hasJsWordBoundaryMatch(title, phrase)) {
      score += 700;
    } else {
      let wordHits = 0;
      let subHits = 0;
      for (const tok of plan.keywords) {
        if (hasJsWordBoundaryMatch(title, tok)) wordHits += 1;
        else if (titleLower.includes(tok.toLowerCase())) subHits += 1;
      }
      if (wordHits === plan.keywords.length) {
        score += 600;
      } else if (wordHits > 0) {
        score += 360 + Math.round((wordHits / plan.keywords.length) * 160);
      } else if (subHits > 0) {
        score += 150;
      }
    }
  }

  // City signal boost
  if (plan.cityMatch) {
    const cityLower = city.toLowerCase();
    if (plan.cityMatch.cities.some((c) => c.toLowerCase() === cityLower)) {
      score += 320;
    } else if (plan.cityMatch.regionTerms.some((t) => region.toLowerCase().includes(t.toLowerCase()))) {
      score += 220;
    }
  }

  // Penalize known noisy non-quant titles if user searched "quant"
  if (plan.keywords.some((k) => k.toLowerCase() === 'quant') && /\bquantity\s+surveyor\b/i.test(title)) {
    score -= 500;
  }

  return score;
}

/**
 * Re-ranks search rows by relevance tier while preserving the database's
 * recency order within equal score bands. Never alters order when the user
 * explicitly selected `sort=posted` or `sort=salary`.
 */
export function rankJobSearchRows<T extends SearchRankableRow>(
  rows: T[],
  plan: ParsedJobSearchPlan,
  sort: string,
): T[] {
  if (!plan.normalized || rows.length <= 1) return rows;
  if (sort !== 'relevance') return rows;
  if (plan.intent === 'exact_company' || plan.intent === 'exact_city') return rows;

  const decorated = rows.map((row, index) => ({
    row,
    index,
    score: scoreJobSearchRelevance(row, plan),
  }));
  decorated.sort((a, b) => b.score - a.score || a.index - b.index);
  return decorated.map((item) => item.row);
}
