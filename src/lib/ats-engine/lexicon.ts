// Symbol-aware term matching used in both directions of the engine:
// resume ← job-description keywords, and job-description ← lexicon terms.
// Guards follow the spirit of CV-Tailor (MIT): "C" never hits "C++", "Go" never hits "good",
// "Node.js" / "NodeJS" / "Node" are one family, "Vue3" satisfies "Vue", ".NET" never hits "example.net".

import type { MatchKind } from './types';

const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_GLOBAL = new RegExp(CJK_CHAR.source, 'g');

/** Bases whose trailing version number is optional when matching ("Python 3.11" satisfies "Python"). */
const VERSIONED_BASES = new Set([
  'python', 'java', 'c++', 'c#', 'go', 'react', 'vue', 'node', 'angular', 'next', 'nuxt', 'typescript',
  'javascript', 'es', 'ecmascript', 'swift', 'kotlin', 'php', 'ruby', 'scala', 'dart', 'http', 'html', 'css',
  'tls', 'ipv', 'oauth', 'wcag', 'webpack', 'vite', 'tailwind', 'django', 'flask', 'spring', 'tensorflow',
  'pytorch', 'postgresql', 'postgres', 'mysql', 'redis', 'kafka', 'spark', 'flink', 'mongodb', 'elasticsearch',
  'windows', 'linux', 'ubuntu', 'ios', 'android', 'aws', 'gcp', 'azure', 'excel', 'word', 'powerpoint', 'tableau',
  'looker', 'git', 'docker', 'solidity', 'rust', 'matlab', 'flutter', 'react native',
]);

/** Curated equivalence groups: a keyword is satisfied by any variant of its group (an alias hit). */
export const SYNONYM_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['Kubernetes', 'K8s'],
  ['PostgreSQL', 'Postgres', 'PG'],
  ['JavaScript', 'JS'],
  ['TypeScript', 'TS'],
  ['Go', 'Golang', 'Go语言'],
  ['Node.js', 'NodeJS', 'Node'],
  ['Next.js', 'NextJS'],
  ['React', 'React.js', 'ReactJS'],
  ['Vue', 'Vue.js', 'VueJS'],
  ['.NET', 'DotNet', '.NET Core', 'ASP.NET'],
  ['C#', 'CSharp'],
  ['C++', 'CPP'],
  ['MongoDB', 'Mongo'],
  ['Elasticsearch', 'ES'],
  ['Git', 'GitHub'],
  ['Machine Learning', 'ML', '机器学习'],
  ['Deep Learning', 'DL', '深度学习'],
  ['Natural Language Processing', 'NLP', '自然语言处理'],
  ['Large Language Model', 'LLM', '大模型', '大语言模型'],
  ['Retrieval-Augmented Generation', 'RAG', '检索增强生成'],
  ['Fine-tuning', 'Fine Tuning', 'Finetuning', 'SFT', '微调', '模型微调'],
  ['Computer Vision', '计算机视觉'],
  ['CI/CD', 'CICD', '持续集成', '持续交付'],
  ['Microservices', '微服务', '微服务架构'],
  ['Distributed Systems', '分布式系统', '分布式架构'],
  ['Distributed Training', 'Distributed Training', '分布式训练'],
  ['Unit Testing', 'Unit Test', '单元测试'],
  ['A/B Testing', 'A/B Test', 'AB Testing', 'AB Test', 'A/B实验', 'AB实验'],
  ['Power BI', 'PowerBI'],
  ['Google Cloud Platform', 'GCP', 'Google Cloud'],
  ['Amazon Web Services', 'AWS'],
  ['Microsoft Excel', 'MS Excel', 'Excel'],
  ['Data Visualization', '数据可视化'],
  ['Data Analysis', '数据分析'],
  ['Data Structures', '数据结构'],
  ['Algorithms', '算法'],
  ['Object-Oriented Programming', 'OOP', '面向对象编程', '面向对象'],
  ['Prompt Engineering', '提示工程', '提示词工程'],
  ['REST API', 'RESTful API', 'RESTful', 'HTTP API'],
  ['API Design', 'API 开发', '接口设计'],
  ['System Design', '系统设计', '架构设计'],
  ['Database Design', '数据库设计', '表结构设计'],
  ['High Availability', '高可用', '高可用架构'],
  ['Concurrency', '高并发', '并发编程'],
  ['Multithreading', '多线程'],
  ['Caching', '缓存', '缓存优化'],
  ['Scalability', '可扩展性', '高扩展'],
  ['Test Automation', '自动化测试'],
  ['Integration Testing', '集成测试'],
  ['End-to-End Testing', 'E2E Testing', '端到端测试'],
  ['Code Review', '代码审查', 'Code Reviews'],
  ['Data Pipeline', '数据管道', '数据链路'],
  ['Data Warehouse', '数据仓库', '数仓'],
  ['Data Modeling', '数据建模'],
  ['Statistical Analysis', '统计分析'],
  ['Feature Engineering', '特征工程'],
  ['Model Evaluation', '模型评估', '模型评测'],
  ['Recommendation System', 'Recommender System', '推荐系统'],
  ['Agile', '敏捷开发'],
  ['Financial Modeling', '财务建模'],
  ['Market Research', '市场调研', '行业研究'],
  ['Business Analysis', '商业分析'],
  ['User Research', '用户研究', '用研'],
  ['Digital Marketing', '数字营销'],
  ['Content Marketing', '内容营销'],
  ['Social Media', '社交媒体', '社媒运营'],
  ['Communication', '沟通能力', '沟通'],
  ['Teamwork', 'Team Work', '团队协作', '团队合作', '团队精神'],
  ['Collaboration', '协作', '跨团队协作'],
  ['Problem Solving', 'Problem-Solving', '解决问题能力', '解决问题的能力'],
  ['Leadership', '领导力', '领导能力'],
  ['Cross-functional', '跨部门', '跨职能'],
  ['Project Management', '项目管理'],
  ['Stakeholder Management', 'Stakeholder', '利益相关方'],
  ['Time Management', '时间管理'],
  ['Adaptability', '适应能力', '适应性强'],
  ['Attention to Detail', '注重细节', '细心'],
  ['Critical Thinking', '批判性思维'],
  ['English', '英语', '英文'],
  ['Mandarin', 'Chinese', '普通话', '中文'],
];

const groupIndex = new Map<string, ReadonlyArray<string>>();
SYNONYM_GROUPS.forEach((group) => {
  group.forEach((variant) => groupIndex.set(normalizeKey(variant), group));
});

/** Ambiguous short tokens only count when the surrounding text is technical. */
const AMBIGUOUS: Record<string, { technical: RegExp; blocked: RegExp }> = {
  agent: {
    technical: /\b(?:AI|LLM|RAG|multi-?agent|autonomous|agentic)\b|智能体|大(?:语言)?模型/i,
    blocked: /\b(?:sales|real estate|insurance|customer service|travel|support)\s+agents?|客服|房产|保险|中介/i,
  },
  es: {
    technical: /elasticsearch|kibana|full[- ]text search|倒排索引|全文检索/i,
    blocked: /engineering samples?/i,
  },
  sse: {
    technical: /server[- ]sent events|eventsource|text\/event-stream|流式/i,
    blocked: /shanghai securities|stock exchange|上交所|证券交易所/i,
  },
  spark: {
    technical: /\b(?:apache\s+)?spark\b|pyspark|sparksql|spark streaming/i,
    blocked: /sparkling|spark(?:s|ed)?\s+(?:the|a|an|joy|curiosity|interest|conversation|debate|innovation)/i,
  },
};

const LANGUAGE_CONTEXT = /\b(?:languages?|programming|coded?|written|developed|built|proficient|skilled)\b|语言|编程/i;

export function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Line-preserving normalisation. `normalizeText` collapses every whitespace run — including
 * newlines — into a single space, which is right for matching a keyword but destroys the
 * structure the section splitter and the JD section-heading detector depend on.
 */
export function normalizeLines(value: string): string[] {
  return value
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim());
}

/** Case / space / punctuation-insensitive key for de-duplication. */
export function normalizeKey(value: string): string {
  return normalizeText(value).toLowerCase()
    .replace(/[\u2019']/g, '')
    .replace(/[\s\-_/.,:()]+/g, ' ')
    .trim();
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsCjk(value: string): boolean {
  return CJK_CHAR.test(value);
}

export function detectLanguage(text: string): 'zh' | 'en' | 'mixed' {
  const cjk = (text.match(CJK_GLOBAL) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (cjk === 0) return 'en';
  return latin < cjk * 0.15 ? 'zh' : 'mixed';
}

export function countWords(text: string): number {
  const latin = (text.match(/[A-Za-z0-9]+/g) || []).length;
  const cjk = (text.match(CJK_GLOBAL) || []).length;
  return latin + Math.round(cjk / 1.6);
}

export interface TermMatch {
  matched: boolean;
  kind: MatchKind;
  /** The resume wording that satisfied the match (differs from the keyword on alias / version hits). */
  matchedText: string | null;
}

function splitVersion(term: string): { base: string; version: string | null } {
  const match = term.match(/^(.+?)[\s/v]*(\d+(?:\.\d+)*)$/);
  if (match && VERSIONED_BASES.has(normalizeKey(match[1]))) return { base: match[1].trim(), version: match[2] };
  return { base: term, version: null };
}

/** Glued product names that people also write with a space or hyphen ("Java Script", "Py Torch"). */
const GLUED_NAMES: Record<string, string[]> = {
  javascript: ['java', 'script'], typescript: ['type', 'script'], nodejs: ['node', 'js'], nextjs: ['next', 'js'],
  vuejs: ['vue', 'js'], reactjs: ['react', 'js'], powerbi: ['power', 'bi'], pytorch: ['py', 'torch'],
  tensorflow: ['tensor', 'flow'], opencv: ['open', 'cv'], github: ['git', 'hub'], gitlab: ['git', 'lab'],
  springboot: ['spring', 'boot'], fastapi: ['fast', 'api'], langchain: ['lang', 'chain'], pyspark: ['py', 'spark'],
  salesforce: ['sales', 'force'], wordpress: ['word', 'press'], quickbooks: ['quick', 'books'],
};

/** Words of a multi-word term, joined loosely: "fine-tuning" ≈ "fine tuning" ≈ "finetuning". */
function tokenPattern(base: string): string {
  const leadingDot = base.startsWith('.');
  const body = leadingDot ? base.slice(1) : base;
  const separators = body.match(/[\s./-]+/g) || [];
  const words = body.split(/[\s./-]+/).filter(Boolean);
  const joined = words.map((word, index) => {
    const glued = GLUED_NAMES[normalizeKey(word)];
    let token = glued ? glued.map(escapeRegex).join('[\\s-]?') : escapeRegex(word);
    if (!glued && index === words.length - 1 && /^[A-Za-z]{4,}$/.test(word) && !word.endsWith('s')) token += '(?:s|es)?';
    if (index < words.length - 1) {
      const separator = separators[index] || ' ';
      token += separator === '.' ? '\\.?\\s*' : separator === '/' ? '[\\s/]?' : '[\\s-]*';
    }
    return token;
  }).join('');
  return (leadingDot ? '\\.\\s*' : '') + joined;
}

// Keyword matching runs a few hundred terms over a few hundred lines; compiling the
// same pattern again per line dominated the cost (measured: ~250ms per diagnosis).
// Only non-global regexes are cached — a global one carries `lastIndex` state.
const patternCache = new Map<string, RegExp>();

function buildPattern(term: string, flags: string): RegExp {
  const cacheKey = flags.includes('g') ? null : `${flags}\u0000${term}`;
  if (cacheKey) {
    const cached = patternCache.get(cacheKey);
    if (cached) return cached;
  }
  const { base } = splitVersion(term.trim());
  const version = '(?:[\\s/v]*\\d+(?:\\.\\d+)*)?';
  const left = base.startsWith('.') ? '(?<![A-Za-z0-9])' : '(?<![A-Za-z0-9+#])';
  const right = '(?![A-Za-z0-9+#])';
  const pattern = new RegExp(`${left}(?:${tokenPattern(base)})${version}${right}`, flags);
  if (cacheKey) patternCache.set(cacheKey, pattern);
  return pattern;
}

const GO_BLOCKLIST = /\bGo\s+(?:to|for|through|live|forward|beyond|from|into|on|with|by|and|or|in|at|up|down|out|back|ahead|over|off|straight)\b/i;
const NODE_IN_PROSE = /(?<!\b(?:cluster|worker|master|data|storage|compute|edge|leaf|root|parent|child|dom|vdom|tree|graph|single)\s+)(?<![A-Za-z0-9-])Node(?![a-z0-9+#.-])/i;

function matchSpecial(lower: string, text: string): string | null {
  if (lower === 'go') {
    for (const match of text.matchAll(/(?<![A-Za-z0-9.])Go(?![A-Za-z0-9+#-])/g)) {
      if (!GO_BLOCKLIST.test(text.slice(match.index, match.index + 18))) return match[0];
    }
    return null;
  }
  if (lower === 'node') {
    if (/(?<![A-Za-z0-9-])Node(?:\.js|JS)(?![A-Za-z0-9+#.-])/i.test(text)) return 'Node';
    return NODE_IN_PROSE.test(text) ? 'Node' : null;
  }
  if (lower === 'c' || lower === 'r') {
    const letter = lower === 'c' ? 'C' : 'R';
    const trailing = lower === 'c'
      ? '(?![A-Za-z0-9+#.&-]|\\s*(?:端|轮|证|照|套|度|位|区|类|级|科|杯|语|盘|线|档))'
      : '(?![A-Za-z0-9+#.&-]|\\s*and\\s+D\\b)';
    const leading = lower === 'c' ? '(?<![A-Za-z0-9+#.-])(?<![Vv]itamin\\s|[Gg]rade\\s|[Pp]lan\\s)' : '(?<![A-Za-z0-9+#.-])';
    const regex = new RegExp(`${leading}${letter}${trailing}`, 'g');
    for (const match of text.matchAll(regex)) {
      const index = match.index ?? 0;
      const before = text.slice(Math.max(0, index - 30), index);
      const after = text.slice(index + 1, index + 32);
      const inList = /[,;([/|:]\s*$/.test(before) || /^[\s,;)/|]*(?:and|or)\b/i.test(after);
      if (inList || LANGUAGE_CONTEXT.test(before.slice(-30) + after.slice(0, 30))) return letter;
    }
    return null;
  }
  const rule = AMBIGUOUS[lower];
  if (!rule) return null;
  const regex = buildPattern(lower, 'gi');
  for (const match of text.matchAll(regex)) {
    const index = match.index ?? 0;
    const context = text.slice(Math.max(0, index - 40), index + 40);
    if (!rule.blocked.test(context) && rule.technical.test(context)) return match[0];
  }
  return null;
}

function matchLiteral(text: string, term: string): string | null {
  const trimmed = term.trim();
  const lower = trimmed.toLowerCase();
  if (containsCjk(trimmed)) return text.toLowerCase().includes(lower) ? trimmed : null;
  const special = /^[A-Za-z]$/.test(trimmed) || lower === 'go' || lower === 'node' || Object.hasOwn(AMBIGUOUS, lower);
  if (special) return matchSpecial(lower, text);
  // Short all-caps acronyms stay case-sensitive so "IT" never hits "it" and "ML" never hits "ml".
  const caseSensitive = /^[A-Z]{2,4}$/.test(trimmed);
  const match = text.match(buildPattern(trimmed, caseSensitive ? '' : 'i'));
  return match ? match[0] : null;
}

/** Does `text` contain the keyword, or an equivalent wording of it? */
export function matchTerm(text: string, keyword: string): TermMatch {
  const source = normalizeText(text);
  const trimmed = keyword.trim();
  if (!source || !trimmed) return { matched: false, kind: 'none', matchedText: null };
  const direct = matchLiteral(source, trimmed);
  if (direct !== null) {
    const same = normalizeKey(direct) === normalizeKey(trimmed);
    return { matched: true, kind: same ? 'exact' : 'version', matchedText: direct };
  }
  for (const variant of groupIndex.get(normalizeKey(trimmed)) || []) {
    if (normalizeKey(variant) === normalizeKey(trimmed)) continue;
    const hit = matchLiteral(source, variant);
    if (hit !== null) return { matched: true, kind: 'alias', matchedText: hit };
  }
  return { matched: false, kind: 'none', matchedText: null };
}

export function synonymVariants(keyword: string): string[] {
  return [...(groupIndex.get(normalizeKey(keyword)) || [])];
}

/** Blanks clauses where a skill is mentioned but not claimed ("eager to learn Kubernetes", "计划学习 Spark"). */
export function maskNonHeldClauses(text: string): string {
  return text
    .replace(/\b(?:eager|hoping|looking|wanting|wishing|planning|interested)\b[^.;,\n]{0,24}\b(?:to\s+)?(?:learn|use|gain|explore|work with|try)\b[^.;\n]*/gi, ' ')
    .replace(/\b(?:no|without|limited|minimal)\s+(?:prior\s+)?(?:experience|exposure|knowledge)\s+(?:with|of|in)\b[^.;\n]*/gi, ' ')
    .replace(/(?:希望|想要|打算|计划|期待|正在)(?:学习|接触|了解|尝试|使用)[^。；，\n]*/g, ' ');
}
