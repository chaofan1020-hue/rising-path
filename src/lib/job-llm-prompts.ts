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
export type LlmMode = 'full' | 'meta';
const HARD_RULES = `【硬规则】
1. 每个字段都必须给出 evidence：从 JD 原文中逐字复制的连续片段。禁止改写、翻译、拼接或用省略号。
2. 找不到原文依据的字段，整个字段输出 null（不要写 {"value":null,"evidence":null}）。
3. 薪资、截止日期、经验年限、工作地点、签证/身份结论，JD 没有明确写出就一律 null。禁止用常识、公司惯例或职位级别推断。
4. salary_quote 只能复制包含具体金额的原文（必须含数字）；只有 "competitive salary" 之类没有金额的表述时输出 null。
5. min_years_exp 只能是 JD 明确写出的最低年限数字；"senior"、"experienced" 不能换算成年限。
6. visa_statement 只在 JD 明确表态时填写：sponsor（提供担保）、no_sponsorship（不提供）、clearance（需安全许可）；态度不明或没提就 null。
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
