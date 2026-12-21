/**
 * Prompt text and version constants for grounded JD extraction.
 *
 * Split out of `job-llm-extraction.ts` so that module stays inside the 400-line
 * budget. Two prompts share one evidence contract:
 *
 * - `full` (default, `jd-llm-v1`): summary + four sections + skills + 6 meta
 *   fields, up to 4,000 output tokens. Long JDs take 60-180s per call.
 * - `meta` (`jd-meta-v1`): summary + skills + 6 meta fields, no sections, 600
 *   output tokens. The paragraph parser already covers most sections, so this
 *   mode pays only for the fields that are still missing.
 *
 * Version strings are the idempotency key together with the body hash: a row
 * extracted under one mode is re-extracted under the other, and neither pass
 * overwrites the other's `llm` block silently.
 */
export const LLM_EXTRACTION_VERSION = 'jd-llm-v1';
export const LLM_META_VERSION = 'jd-meta-v1';
export const LLM_EXTRACTION_V2_VERSION = 'jd-llm-v2';
export type LlmMode = 'full' | 'meta' | 'v2';
const HARD_RULES = `【硬规则】
1. 每个字段都必须给出 evidence：从 JD 原文中逐字复制的连续片段。禁止改写、翻译、拼接或用省略号。
2. 找不到原文依据的字段，整个字段输出 null（不要写 {"value":null,"evidence":null}）。
3. 薪资、截止日期、经验年限、工作地点、签证/身份结论，JD 没有明确写出就一律 null。禁止用常识、公司惯例或职位级别推断。
4. salary_quote 只能复制包含具体金额的原文（必须含数字）；只有 "competitive salary" 之类没有金额的表述时输出 null。
5. min_years_exp 只能是 JD 明确写出的最低年限数字；"senior"、"experienced" 不能换算成年限。
6. visa_statement 只在 JD 明确表态时填写：sponsor（明确提供签证担保）、no_sponsorship（明确不提供担保，或要求 U.S. Person / U.S. Citizen / ITAR / EAR / 8 U.S.C. 身份限制）、clearance（需安全许可）；态度不明或没提就 null。严禁把 "U.S. Person" / "lawful permanent resident" / ITAR / 安全许可误判为 sponsor。
7. summary 用 JD 原文语言写一句不超过 40 词的事实性概括，evidence 用支撑该概括的原文句。`;
const META_SCHEMA = `  "meta": {
    "workplace_mode": {"value": "onsite|hybrid|remote", "evidence": "string"},
    "experience_band": {"value": "new_grad|intern|mid|senior", "evidence": "string"},
    "min_years_exp": {"value": 0, "evidence": "string"},
    "salary_quote": {"value": "string", "evidence": "string"},
    "start_term": {"value": "string", "evidence": "string"},
    "visa_statement": {"value": "sponsor|no_sponsorship|clearance|unknown", "evidence": "string"}
  }`;
/**
 * Chinese instruction block. The schema is deliberately redundant with the
 * TypeScript types: the model only sees this text, so every field name, enum
 * value and the "no evidence -> null" rule is spelled out here.
 */
export const EXTRACTION_PROMPT = `你是岗位描述（JD）的结构化抽取器。只做抽取，不做推测。

${HARD_RULES}
8. 每个 sections 数组最多 12 条，skills 最多 20 个，每条只放一个要点；重复项合并。
9. 只输出一个 JSON 对象，不要 Markdown 围栏，不要解释文字。

【输出 JSON schema】
{
  "summary": {"value": "string", "evidence": "string"},
  "sections": {
    "responsibilities": [{"value": "string", "evidence": "string"}],
    "requirements": [{"value": "string", "evidence": "string"}],
    "preferred": [{"value": "string", "evidence": "string"}],
    "physical": [{"value": "string", "evidence": "string"}]
  },
  "skills": [{"value": "string", "evidence": "string"}],
${META_SCHEMA}
}

没有任何内容的 section 输出空数组或 null。`;
/**
 * Lightweight prompt: scoped to what the paragraph parser cannot produce. It
 * says "no sections" three times on purpose — an explicit exclusion in the
 * schema plus a rule, because the model otherwise mirrors the full prompt and
 * burns the token budget on sections the parser already owns.
 */
export const META_EXTRACTION_PROMPT = `你是岗位描述（JD）的元数据抽取器。只抽取摘要、技能和六维元数据，不做段落切分，不做推测。

${HARD_RULES}
8. skills 最多 20 个，每个只放一个技能/工具名；重复项合并。JD 没写出的技能不要补。
9. 不要输出 responsibilities / requirements / preferred / physical 等段落字段，也不要把段落实体塞进 summary。
10. 只输出一个 JSON 对象，不要 Markdown 围栏，不要解释文字。

【输出 JSON schema】
{
  "summary": {"value": "string", "evidence": "string"},
  "skills": [{"value": "string", "evidence": "string"}],
${META_SCHEMA}
}

没有内容的字段输出 null，skills 没有内容输出空数组。`;

/**
 * V2 readable + strict hard-skills prompt: summarizes each bullet concisely
 * (<=20 words, max 7 per section) while enforcing verbatim evidence quotes,
 * drops ATS noise / boilerplate, rejects vague filler skills, and requires
 * multi-option workplace modes to stay null.
 */
export const EXTRACTION_V2_PROMPT = `你是岗位描述（JD）的严谨结构化提炼器。只基于 JD 事实提炼，严禁编造或推测。

${HARD_RULES}
8. 【高可读短句提炼】responsibilities / requirements / preferred / physical 每段只保留最核心的 4–7 条（最多 7 条），每条 value 提炼为清晰可读的完整短句（建议 ≤20 个英文词或 ≤35 个汉字），避免把 50 词以上冗长整段原封不动搬进条目；仍必须保证每条附带的 evidence 是 JD 原文逐字连续子串。
9. 【段落纯净度】严禁将公司宣传简介、EEO/残障免责声明、URL 链接或 ATS 内部元数据（如 SkillId/SectionId）放入任何 section；学历和最低工作年限放入 requirements，仅在 JD 明确标注 "preferred / nice to have / bonus" 时才放入 preferred。
10. 【严格硬技能】skills 最多 8 个，只抽取具体的技术栈、工具、平台、编程语言或专业硬技能（如 Python、SQL、AWS、React、Kubernetes、Financial Modeling）。严禁抽取空泛词或软技能（如 processes、tooling、startup、tech company、communication、programming languages、production issues、engineering standards）。
11. 【工作模式冲突保护】如果 JD 同时列出多种可选办公模式（如 "Onsite/Hybrid/Remote depending on location" 或 "Hybrid or Remote"），meta.workplace_mode 必须输出 null，禁止硬选其中一个。
12. 只输出一个 JSON 对象，不要 Markdown 围栏，不要解释文字。

【输出 JSON schema】
{
  "summary": {"value": "string", "evidence": "string"},
  "sections": {
    "responsibilities": [{"value": "string", "evidence": "string"}],
    "requirements": [{"value": "string", "evidence": "string"}],
    "preferred": [{"value": "string", "evidence": "string"}],
    "physical": [{"value": "string", "evidence": "string"}]
  },
  "skills": [{"value": "string", "evidence": "string"}],
${META_SCHEMA}
}

没有任何内容的 section 输出空数组或 null。`;
