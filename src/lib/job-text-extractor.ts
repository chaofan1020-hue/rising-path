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

const CURRENCY_TOKEN = '(?:US\\$|CA\\$|AU\\$|HK\\$|S\\$|\\$|€|£|¥|\\b(?:USD|CAD|AUD|GBP|EUR|HKD|SGD|CNY|RMB)\\b)';
const AMOUNT_TOKEN = '(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d{4,7}(?:\\.\\d{1,2})?|\\d{1,3}(?:\\.\\d{1,2})?\\s*[kK]|\\d{2,3}(?:\\.\\d{1,2})?)(?!\\d)';
const RANGE_SEP = '\\s*(?:-|–|—|~|to)\\s*';
const PERIOD_SUFFIX = '(?:(?:\\s*(?:per\\s*(?:year|yr|annum|month|mo|week|wk|day|hour|hr)|\\/\\s*(?:yr|year|mo|month|wk|week|day|hr|hour)|a\\s+year|an\\s+hour))|(?:(?:\\s*[-–—]\\s*|\\s+)(?:hourly|annually|yearly|monthly|weekly|daily)))?';

const LABELED_SALARY_RE = new RegExp(
  `(${CURRENCY_TOKEN}\\s*(?:${AMOUNT_TOKEN})(?:${RANGE_SEP}(?:${CURRENCY_TOKEN})?\\s*(?:${AMOUNT_TOKEN}))?${PERIOD_SUFFIX})`,
  'i',
);

const EXPLICIT_PERIOD_SALARY_RE = new RegExp(
  `(${CURRENCY_TOKEN}\\s*(?:${AMOUNT_TOKEN})(?:${RANGE_SEP}(?:${CURRENCY_TOKEN})?\\s*(?:${AMOUNT_TOKEN}))?\\s*(?:per\\s*(?:year|annum|month|hour)|\\/\\s*(?:yr|year|mo|month|hr|hour)|annually|per\\s+annum|an\\s+hour))`,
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

/**
 * Conservatively extract workplace mode from explicit JD statements.
 * Returns null if multiple distinct modes conflict.
 */
export function extractWorkplaceFromDescription(text: string): 'Remote' | 'Hybrid' | 'On-site' | null {
  const source = String(text || '').trim();
  if (!source) return null;

  const hits: Array<{ mode: 'Remote' | 'Hybrid' | 'On-site'; match: RegExpExecArray }> = [];
  const r = REMOTE_EXPLICIT_RE.exec(source);
  if (r) hits.push({ mode: 'Remote', match: r });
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
export function extractFieldsFromDescription(text: string): ExtractedJobFields {
  return {
    salary: extractSalaryFromDescription(text),
    experience: extractExperienceFromDescription(text),
    workplaceType: extractWorkplaceFromDescription(text),
    skills: extractSkillsFromDescription(text),
  };
}
