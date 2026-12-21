import { parseExperience, type ParsedExperience } from '@/lib/job-connectors/utils';
import { hasConflictingWorkplaceModes, isGenericNoiseSkill } from '@/lib/job-jd-cleaner';
import { parseSalaryRangeDetailed, type ParsedSalary } from '@/lib/salary-parse';

export interface ExtractedSalary {
  rawText: string;
  parsed: ParsedSalary;
}

export interface ExtractedJobFields {
  salary: ExtractedSalary | null;
  experience: ParsedExperience;
  workplaceType: 'Remote' | 'Hybrid' | 'On-site' | null;
  skills: string[];
}

const SALARY_LABEL_RE = /\b(?:base\s+salary(?:\s+range)?|salary\s+range|annual\s+base(?:\s+salary)?|pay\s+range|compensation(?:\s+range)?|hourly\s+(?:rate|pay|range)|pay\s+scale|estimated\s+pay|target\s+base|total\s+cash|remuneration|base\s+pay)\b/gi;

const CURRENCY_TOKEN = '(?:US\\$|CA\\$|AU\\$|NZ\\$|HK\\$|S\\$|\\$|€|£|¥|\\b(?:USD|CAD|AUD|NZD|GBP|EUR|HKD|SGD|CNY|RMB|JPY)\\b)';
const SUFFIX_CURRENCY_TOKEN = '(?:\\b(?:USD|CAD|AUD|NZD|GBP|EUR|HKD|SGD|CNY|RMB|JPY)\\b|€|£)';
const AMOUNT_TOKEN = '(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d{4,7}(?:\\.\\d{1,2})?|\\d{1,3}(?:\\.\\d{1,2})?\\s*[kK]|\\d{2,3}(?:\\.\\d{1,2})?)(?!\\d)';
const RANGE_SEP = '\\s*(?:-|–|—|~|to)\\s*';
const PERIOD_SUFFIX = '(?:(?:\\s*(?:per\\s*(?:year|yr|annum|month|mo|week|wk|day|hour|hr)|\\/\\s*(?:yr|year|mo|month|wk|week|day|hr|hour)|a\\s+year|an\\s+hour))|(?:(?:\\s*[-–—]\\s*|\\s+)(?:hourly|annually|yearly|monthly|weekly|daily)))?';
const EXPLICIT_PERIOD_ONLY = '(?:\\s*(?:per\\s*(?:year|annum|month|hour)|\\/\\s*(?:yr|year|mo|month|hr|hour)|annually|per\\s+annum|an\\s+hour))';

const PREFIX_SALARY_CORE = `${CURRENCY_TOKEN}\\s*(?:${AMOUNT_TOKEN})(?:${RANGE_SEP}(?:${CURRENCY_TOKEN})?\\s*(?:${AMOUNT_TOKEN}))?`;
const SUFFIX_SALARY_RANGE_CORE = `(?:${AMOUNT_TOKEN})(?:\\s*${SUFFIX_CURRENCY_TOKEN})?${RANGE_SEP}(?:${AMOUNT_TOKEN})\\s*${SUFFIX_CURRENCY_TOKEN}`;
const SUFFIX_SALARY_SINGLE_CORE = `(?:${AMOUNT_TOKEN})\\s*${SUFFIX_CURRENCY_TOKEN}`;

const LABELED_SALARY_RE = new RegExp(
  `((?:${PREFIX_SALARY_CORE}|${SUFFIX_SALARY_RANGE_CORE}|${SUFFIX_SALARY_SINGLE_CORE})${PERIOD_SUFFIX})`,
  'i',
);

const EXPLICIT_PERIOD_SALARY_RE = new RegExp(
  `((?:${PREFIX_SALARY_CORE}|${SUFFIX_SALARY_RANGE_CORE}|${SUFFIX_SALARY_SINGLE_CORE})${EXPLICIT_PERIOD_ONLY})`,
  'gi',
);

const NON_SALARY_CONTEXT_RE = /\b(?:revenue|funding|raised|valuation|arr|gmv|series\s+[a-f]|aum|assets\s+under\s+management|market\s+cap|stipend|relocation|sign-?on\s+bonus|signing\s+bonus|reimbursement|401k|401\(k\)|deductible|copay|match\s+up\s+to|tuition|wellness)\b/i;

function validateSalaryCandidate(rawCandidate: string, surroundingContext: string): ExtractedSalary | null {
  if (NON_SALARY_CONTEXT_RE.test(surroundingContext)) return null;
  const cleaned = rawCandidate.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 120) return null;

  const { parsed } = parseSalaryRangeDetailed(cleaned, { inferHourly: true });
  if (!parsed || !parsed.currency) return null;
  if (parsed.min == null && parsed.max == null) return null;
  // Reject bare single small numbers inferred as hourly (e.g., "USD 124") without a range or explicit /hr unit.
  if (parsed.periodInferred === true && parsed.min === parsed.max) return null;
  const low = parsed.annualMin ?? parsed.annualMax ?? 0;
  if (low < 15_000) return null;
  return { rawText: cleaned, parsed };
}

/**
 * Extract an explicit salary/pay range from official JD text using strict context
 * gating and the shared `salary-parse` validator (never guesses revenue or budgets).
 */
export function extractSalaryFromDescription(text: string): ExtractedSalary | null {
  const source = String(text || '').trim();
  if (!source) return null;

  SALARY_LABEL_RE.lastIndex = 0;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = SALARY_LABEL_RE.exec(source)) !== null) {
    const start = labelMatch.index;
    const windowText = source.slice(start + labelMatch[0].length, start + labelMatch[0].length + 160);
    // Allow up to 5 short lines for multi-line ATS compensation blocks (e.g. SmartRecruiters).
    const bounded = windowText.split(/\r?\n/).slice(0, 5).join(' ');
    const amountMatch = LABELED_SALARY_RE.exec(bounded);
    if (!amountMatch) continue;
    const context = source.slice(Math.max(0, start - 60), start + labelMatch[0].length + (amountMatch.index || 0) + amountMatch[0].length + 40);
    const validated = validateSalaryCandidate(amountMatch[1], context);
    if (validated) return validated;
  }

  EXPLICIT_PERIOD_SALARY_RE.lastIndex = 0;
  let explicitMatch: RegExpExecArray | null;
  while ((explicitMatch = EXPLICIT_PERIOD_SALARY_RE.exec(source)) !== null) {
    const start = explicitMatch.index;
    const context = source.slice(Math.max(0, start - 80), start + explicitMatch[0].length + 60);
    const validated = validateSalaryCandidate(explicitMatch[1], context);
    if (validated) return validated;
  }

  return null;
}

/**
 * Extract candidate work-experience years using the shared connector parser.
 */
export function extractExperienceFromDescription(text: string): ParsedExperience {
  if (!text || !text.trim()) return { min: null, max: null, text: null };
  const parsed = parseExperience([text]);
  if (parsed.min == null && parsed.max == null) return parsed;
  const label = parsed.min != null && parsed.max != null
    ? (parsed.min === parsed.max ? `${parsed.min} years` : `${parsed.min}-${parsed.max} years`)
    : parsed.min != null
      ? (parsed.min === 0 ? 'No experience required' : `${parsed.min}+ years`)
      : `Up to ${parsed.max} years`;
  return { min: parsed.min, max: parsed.max, text: label };
}

const REMOTE_EXPLICIT_RE = /\b(?:100%\s+remote|fully\s+remote|remote[- ]first|work\s+from\s+anywhere|remote\s+(?:role|position|opportunity|job|friendly)|(?:role|position|job)\s+is\s+remote)\b|\(remote\)/i;
const HYBRID_EXPLICIT_RE = /\b(?:hybrid\s+(?:work|role|position|schedule|environment|model|office|arrangement|setting)|work\s+in\s+a\s+hybrid|in[- ]office\s+\d+\s+days?\s+(?:a|per)\s+week)\b|\(hybrid\)/i;
const ONSITE_EXPLICIT_RE = /\b(?:on[- ]?site\s+(?:role|position|work|environment|attendance|presence)|100%\s+on[- ]?site|fully\s+on[- ]?site|in[- ]office\s+(?:role|position|5\s+days))\b|\(on[- ]?site\)/i;
const REMOTE_NEGATION_RE = /\b(?:not|non|no)\s+(?:a\s+)?(?:fully\s+|100%\s+)?$/i;

const TITLE_REMOTE_RE = /\(\s*(?:100%\s+|fully\s+)?remote\s*\)|(?:\s[-–—|]\s*)(?:100%\s+|fully\s+)?remote\s*$/i;
const TITLE_HYBRID_RE = /\(\s*hybrid\s*\)|(?:\s[-–—|]\s*)hybrid\s*$/i;
const TITLE_ONSITE_RE = /\(\s*(?:100%\s+|fully\s+)?on[- ]?site\s*\)|(?:\s[-–—|]\s*)(?:100%\s+|fully\s+)?on[- ]?site\s*$/i;

const STRUCTURED_WORKPLACE_LABEL_RE =
  /^\s*(?:work(?:place)?\s*(?:type|mode|arrangement|setting|location|policy)|location\s+type|remote\s+type|onsite\s*\/\s*hybrid\s*\/\s*remote)\s*[:：]\s*([^\n]{1,80})$/gim;
const STANDALONE_WORKPLACE_HEADING_RE =
  /^\s*(remote|hybrid|on[- ]?site)\s*(?::\s+[^\n]{5,240}|$)/gim;

function canonicalSingleWorkplaceToken(raw: string): 'Remote' | 'Hybrid' | 'On-site' | null {
  const value = raw.trim();
  if (!value) return null;
  if (/\b(?:not|non|no)\s+remote\b/i.test(value)) return null;
  if (hasConflictingWorkplaceModes(value)) return null;
  if (/^\s*(?:100%\s+|fully\s+)?remote\b/i.test(value)) return 'Remote';
  if (/^\s*hybrid\b/i.test(value)) return 'Hybrid';
  if (/^\s*(?:100%\s+|fully\s+)?(?:on[- ]?site|in[- ]?office|in[- ]?person)\b/i.test(value)) return 'On-site';
  return null;
}

function extractWorkplaceFromTitle(title: string | null | undefined): 'Remote' | 'Hybrid' | 'On-site' | null {
  const source = String(title || '').trim();
  if (!source) return null;
  if (/\b(?:not|non|no)\s+remote\b/i.test(source)) return null;
  const hits = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  if (TITLE_REMOTE_RE.test(source)) hits.add('Remote');
  if (TITLE_HYBRID_RE.test(source)) hits.add('Hybrid');
  if (TITLE_ONSITE_RE.test(source)) hits.add('On-site');
  return hits.size === 1 ? [...hits][0] : null;
}

/**
 * Conservatively extract workplace mode from explicit title markers, structured
 * JD workplace metadata lines, or unambiguous narrative statements.
 * Returns null if multiple distinct modes conflict.
 */
export function extractWorkplaceFromDescription(
  text: string,
  title?: string | null,
): 'Remote' | 'Hybrid' | 'On-site' | null {
  const fromTitle = extractWorkplaceFromTitle(title);
  if (fromTitle) return fromTitle;

  const source = String(text || '').trim();
  if (!source) return null;

  // 1. Explicit structured metadata lines (e.g. "Work Arrangement: Hybrid").
  const labeledModes = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  STRUCTURED_WORKPLACE_LABEL_RE.lastIndex = 0;
  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = STRUCTURED_WORKPLACE_LABEL_RE.exec(source)) !== null) {
    const parsed = canonicalSingleWorkplaceToken(labelMatch[1] ?? '');
    if (parsed) labeledModes.add(parsed);
  }
  if (labeledModes.size === 1) return [...labeledModes][0];
  if (labeledModes.size > 1) return null;

  // 2. Standalone metadata or Workday-style definition lead-in lines
  //    (e.g. "Hybrid: Employees who are working in Hybrid roles...").
  //    If a JD contains a multi-mode glossary (e.g. both "Onsite:" and "Hybrid:"),
  //    `headingModes.size > 1` rejects it cleanly so we never guess.
  const headingModes = new Set<'Remote' | 'Hybrid' | 'On-site'>();
  STANDALONE_WORKPLACE_HEADING_RE.lastIndex = 0;
  let headingMatch: RegExpExecArray | null;
  while ((headingMatch = STANDALONE_WORKPLACE_HEADING_RE.exec(source)) !== null) {
    const token = (headingMatch[1] ?? '').toLowerCase();
    if (token === 'remote') headingModes.add('Remote');
    else if (token === 'hybrid') headingModes.add('Hybrid');
    else headingModes.add('On-site');
  }
  if (headingModes.size === 1) return [...headingModes][0];

  // 3. Explicit narrative phrases with negation + conflict guards.
  const hits: Array<{ mode: 'Remote' | 'Hybrid' | 'On-site'; match: RegExpExecArray }> = [];
  const r = REMOTE_EXPLICIT_RE.exec(source);
  if (r) {
    const before = source.slice(Math.max(0, r.index - 24), r.index);
    if (!REMOTE_NEGATION_RE.test(before)) hits.push({ mode: 'Remote', match: r });
  }
  const h = HYBRID_EXPLICIT_RE.exec(source);
  if (h) hits.push({ mode: 'Hybrid', match: h });
  const o = ONSITE_EXPLICIT_RE.exec(source);
  if (o) hits.push({ mode: 'On-site', match: o });

  if (hits.length !== 1) return null;
  const hit = hits[0];
  const snippet = source.slice(Math.max(0, hit.match.index - 60), hit.match.index + hit.match[0].length + 60);
  if (hasConflictingWorkplaceModes(snippet)) return null;
  return hit.mode;
}

interface SkillSpec {
  label: string;
  pattern: RegExp;
}

const RAW_CASE_INSENSITIVE_SKILLS: Array<[string, string?]> = [
  ['Python'], ['TypeScript'], ['JavaScript'], ['Java'], ['C\\+\\+', 'C++'], ['C#'],
  ['SQL'], ['PostgreSQL'], ['MySQL'], ['MongoDB'], ['Redis'], ['Elasticsearch'],
  ['Snowflake'], ['BigQuery'], ['Redshift'], ['Databricks'], ['Spark', 'Apache Spark'],
  ['Kafka', 'Apache Kafka'], ['Airflow'], ['dbt'], ['Looker'], ['Tableau'], ['Power BI'],
  ['VBA'], ['SAS'], ['MATLAB'], ['Stata'], ['SPSS'],  ['React'], ['Next\\.js', 'Next.js'], ['Vue\\.js', 'Vue.js'], ['Angular'], ['Node\\.js', 'Node.js'],
  ['GraphQL'], ['REST API'], ['gRPC'], ['HTML'], ['CSS'], ['Tailwind CSS'],
  ['AWS'], ['GCP'], ['Google Cloud'], ['Azure'], ['Kubernetes'], ['Docker'],
  ['Terraform'], ['Ansible'], ['Jenkins'], ['GitHub Actions'], ['CI/CD'], ['Linux'],
  ['PyTorch'], ['TensorFlow'], ['Scikit-learn'], ['Hugging Face'], ['LangChain'], ['LLM'],
  ['Machine Learning'], ['Deep Learning'], ['NLP'], ['Computer Vision'],
  ['Figma'], ['Adobe XD'], ['Photoshop'], ['Illustrator'],
  ['SolidWorks'], ['AutoCAD'], ['CATIA'], ['Creo'], ['ANSYS'], ['GD&T'], ['PLC'],
  ['Verilog'], ['SystemVerilog'], ['VHDL'], ['FPGA'], ['PCB'], ['Altium'],
  ['Salesforce'], ['HubSpot'], ['SAP'], ['NetSuite'], ['ServiceNow'],
  ['Jira'], ['Confluence'], ['Zendesk'],
  ['GAAP'], ['IFRS'], ['FP&A'], ['Financial Modeling'], ['DCF'], ['M&A'],
  ['Bloomberg'], ['Capital IQ'], ['QuickBooks'], ['Hyperion'], ['Anaplan'],
  ['SEO'], ['SEM'], ['Google Analytics'], ['SQL Server'], ['Oracle'],
  ['Ruby'], ['Ruby on Rails'], ['PHP'], ['Laravel'], ['Kotlin'], ['Scala'],
  ['\\.NET', '.NET'], ['Spring Boot'], ['Django'], ['FastAPI'], ['Flask'],
  ['Hadoop'], ['Flink'], ['ClickHouse'], ['DuckDB'], ['Prometheus'], ['Grafana'],
  ['Datadog'], ['Splunk'], ['Git'], ['Pandas'], ['NumPy'],
];

const SKILL_SPECS: SkillSpec[] = [
  ...RAW_CASE_INSENSITIVE_SKILLS.map(([raw, display]) => ({
    label: display ?? raw,
    pattern: new RegExp(`(?<![A-Za-z0-9_+#.])${raw}(?![A-Za-z0-9_+#.])`, 'i'),
  })),
  // Case-sensitive rules for short ambiguous English words
  { label: 'Go', pattern: /\bGolang\b|(?<![A-Za-z0-9_])Go(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Python|Java|Rust|C\+\+|TypeScript|Kubernetes)|\s+(?:services|backend|microservices|language))\b/ },
  { label: 'Rust', pattern: /\bRust\b(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Go|C\+\+|Python|TypeScript|Java)|\s+(?:programming|developer|engineer|services))/ },
  { label: 'Swift', pattern: /\bSwift\b(?=\s*[,/&|]|\s+(?:and|or)\s+(?:Objective-C|Kotlin|iOS|SwiftUI)|\s+(?:iOS|UI|developer))/ },
  // Brand names that are also ordinary English words. Match the capitalised
  // product form (or reject the verb usage) so "excel in this role",
  // "throughout the workday" and "sketch an idea" are not stored as skills.
  { label: 'Excel', pattern: /(?<![A-Za-z0-9_+#.])[Ee]xcel(?![A-Za-z0-9_+#.])(?!\s+(?:at|in|as)\b)/ },
  {
    label: 'Workday',
    pattern: /\bWorkday\b(?!\s+(?:Global Grade|Job Requisition|Job ID|Req ID|Grade|Job Family|Job Profile|Job Code|Job Posting|Job Title))/,
  },
  { label: 'Sketch', pattern: /\bSketch\b/ },
  { label: 'Notion', pattern: /\bNotion\b/ },
];

/**
 * Extract concrete technical/functional skills from JD text using exact boundary matching.
 */
export function extractSkillsFromDescription(text: string, limit = 10): string[] {
  const source = String(text || '').trim();
  if (!source || limit <= 0) return [];

  const matches: Array<{ index: number; label: string }> = [];
  const seen = new Set<string>();

  for (const spec of SKILL_SPECS) {
    if (isGenericNoiseSkill(spec.label)) continue;
    const m = spec.pattern.exec(source);
    if (!m) continue;
    const key = spec.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ index: m.index, label: spec.label });
  }

  matches.sort((a, b) => a.index - b.index);
  return matches.slice(0, limit).map((item) => item.label);
}

/**
 * Extract missing salary, experience, workplace mode, and skills from clean JD text (zero AI).
 */
export function extractFieldsFromDescription(text: string, title?: string | null): ExtractedJobFields {
  return {
    salary: extractSalaryFromDescription(text),
    experience: extractExperienceFromDescription(text),
    workplaceType: extractWorkplaceFromDescription(text, title),
    skills: extractSkillsFromDescription(text),
  };
}
