// Six-dimension scoring.
//
// Design constraints that shape this file:
//   * every dimension is computed from something the engine already measured — no model calls,
//     no random tie-breakers, so "same resume + same JD = same score" holds exactly;
//   * a dimension that cannot be evaluated is dropped and the remaining weights are renormalised
//     (scoring a missing JD as 0 would make the same resume swing 30 points for no reason);
//   * weights follow the candidate's career stage: a junior is judged on skills and project
//     evidence, a career changer on business impact.

import type {
  AtsGrade, AtsScore, DimensionKey, DimensionScore, FormatReport, ImpactReport, JdKeyword,
  KeywordReport,
} from './types';
import { keywordScore, listedOnlyKeywords } from './keywords';
import type { ResumeCorpus } from './corpus';

/** Only the career stage is read from segmentation; keeping the type narrow lets the score
 *  endpoint rebuild a score from a persisted snapshot without re-loading the resume row. */
export type StageContext = { careerStage?: string | null } | null | undefined;

export interface ScoreInput {
  corpus: ResumeCorpus;
  keywords: KeywordReport;
  format: FormatReport;
  impact: ImpactReport;
  jdKeywords: readonly JdKeyword[];
  targetPosition: string;
  targetRegion: string;
  jdText: string;
  segmentation?: StageContext;
}

type WeightMap = Record<DimensionKey, number>;

const BASE_WEIGHTS: Record<string, WeightMap> = {
  junior: { ats: 0.18, keywords: 0.3, experience: 0.16, evidence: 0.16, region: 0.12, profile_fit: 0.08 },
  senior: { ats: 0.18, keywords: 0.28, experience: 0.24, evidence: 0.18, region: 0.08, profile_fit: 0.04 },
  experienced: { ats: 0.15, keywords: 0.25, experience: 0.28, evidence: 0.22, region: 0.06, profile_fit: 0.04 },
  returning_intern: { ats: 0.18, keywords: 0.28, experience: 0.22, evidence: 0.2, region: 0.08, profile_fit: 0.04 },
};

const DIMENSION_META: Array<{ key: DimensionKey; label: string; labelEn: string }> = [
  { key: 'ats', label: '格式解析', labelEn: 'ATS Formatting' },
  { key: 'keywords', label: '关键词匹配', labelEn: 'Keyword Match' },
  { key: 'experience', label: '经历相关度', labelEn: 'Experience Relevance' },
  { key: 'evidence', label: '成果量化', labelEn: 'Impact Quantification' },
  { key: 'region', label: '地区适配', labelEn: 'Region Fit' },
  { key: 'profile_fit', label: '画像契合', labelEn: 'Profile Fit' },
];

const REGION_NAMES: Record<string, string> = {
  us: '美国', uk: '英国', sg: '新加坡', hk: '香港', au: '澳大利亚', ca: '加拿大',
  eu: '欧洲', cn: '中国内地', jp: '日本',
};

const US_STYLE = new Set(['us', 'ca', 'uk', 'au', 'sg', 'hk', 'eu']);

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'intern', 'internship', 'engineer', 'engineering', 'developer',
  'analyst', 'associate', 'assistant', 'junior', 'senior', 'lead', 'staff', 'principal', 'manager',
  'role', 'position', 'job', 'team', 'about', 'years', 'year', 'experience', '实习', '工程师', '岗位',
]);

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function tokens(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.\u4e00-\u9fff]+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

/** How much of the experience section actually speaks to the target role. */
function experienceRelevance(
  corpus: ResumeCorpus,
  jdKeywords: readonly JdKeyword[],
  targetPosition: string,
): { score: number; applied: boolean; note: string } {
  const entries = corpus.entries.filter((entry) => entry.section === 'experience');
  const targetTokens = tokens(targetPosition);
  const skillTokens = new Set(jdKeywords.filter((item) => item.category !== 'soft').map((item) => item.name.toLowerCase()));
  if (!entries.length) {
    return { score: 0, applied: false, note: '没有可评估的经历条目' };
  }
  const headingHit = entries.filter((entry) => {
    const haystack = `${entry.heading} ${entry.bullets.join(' ')}`.toLowerCase();
    return targetTokens.some((token) => haystack.includes(token));
  }).length;
  const bulletHit = entries.filter((entry) => entry.bullets.some((bullet) => {
    const haystack = bullet.toLowerCase();
    return targetTokens.some((token) => haystack.includes(token))
      || [...skillTokens].some((skill) => skill.length > 1 && haystack.includes(skill));
  })).length;

  const headingRatio = headingHit / entries.length;
  const bulletRatio = bulletHit / entries.length;
  const score = clamp((headingRatio * 0.45 + bulletRatio * 0.55) * 100);
  return {
    score,
    applied: true,
    note: entries.length
      ? `${entries.length} 段经历中 ${bulletHit} 段直接提到目标岗位方向`
      : '没有可评估的经历条目',
  };
}

/** Region conventions: a US/UK reader sees a photo or a birth date as a red flag, a CN reader may expect them. */
function regionFit(
  corpus: ResumeCorpus,
  targetRegion: string,
  format: FormatReport,
): { score: number; applied: boolean; note: string } {
  const region = String(targetRegion || '').toLowerCase();
  if (!REGION_NAMES[region]) {
    return { score: 0, applied: false, note: '未识别目标地区，本维度未参与评分' };
  }
  if (!US_STYLE.has(region)) {
    return { score: 100, applied: true, note: `按${REGION_NAMES[region]}惯例，本维度不做额外扣分` };
  }
  const text = corpus.plainText;
  const offenders: string[] = [];
  if (/(?:date\s+of\s+birth|dob\b|出生年月|出生日期|年龄[:：]|性别[:：]|婚姻状况|政治面貌)/i.test(text)) {
    offenders.push('含出生日期 / 性别 / 婚姻状况等个人信息');
  }
  if (/\b(?:photo|headshot)\b|证件照|照片/i.test(text)) {
    offenders.push('含照片说明');
  }
  const pages = format.file?.pages ?? null;
  const expected = region === 'us' || region === 'ca' ? 1 : 2;
  if (pages !== null && pages > expected + 1) offenders.push(`篇幅 ${pages} 页，超出${REGION_NAMES[region]}校招惯例`);
  const score = clamp(100 - offenders.length * 18);
  return {
    score,
    applied: true,
    note: offenders.length ? offenders.join('；') : `符合${REGION_NAMES[region]}简历惯例（无照片、无敏感个人信息）`,
  };
}

function jdSeniority(jdText: string): 'intern' | 'entry' | 'senior' | null {
  const text = String(jdText || '');
  if (/\bintern(?:ship)?\b|实习/i.test(text)) return 'intern';
  if (/\b(?:new\s+grad|graduate\s+program|entry[- ]level|junior)\b|应届|校招/i.test(text)) return 'entry';
  if (/\b(?:senior|staff|principal|lead|manager|director)\b|\d+\+?\s*years?\s+of\s+experience|资深|高级/i.test(text)) return 'senior';
  return null;
}

function profileFit(
  segmentation: StageContext,
  jdText: string,
): { score: number; applied: boolean; note: string } {
  const level = jdSeniority(jdText);
  const stage = segmentation?.careerStage;
  if (!level || !stage) {
    return { score: 0, applied: false, note: level ? '缺少求职阶段信息' : 'JD 未写明职级，本维度未参与评分' };
  }
  const matrix: Record<string, Record<string, number>> = {
    intern: { junior: 100, senior: 90, returning_intern: 95, experienced: 55 },
    entry: { junior: 90, senior: 100, returning_intern: 92, experienced: 70 },
    senior: { junior: 60, senior: 80, returning_intern: 75, experienced: 100 },
  };
  const score = matrix[level]?.[stage] ?? 70;
  const levelName = level === 'intern' ? '实习' : level === 'entry' ? '校招 / 初级' : '社招 / 高级';
  return { score, applied: true, note: `岗位职级为${levelName}，与你的求职阶段基本匹配` };
}

export function pickWeights(careerStage?: string | null): WeightMap {
  return BASE_WEIGHTS[String(careerStage || 'senior')] || BASE_WEIGHTS.senior;
}

function grade(overall: number): AtsGrade {
  if (overall >= 80) return 'pass';
  if (overall >= 60) return 'risk';
  return 'fail';
}

function gradeLabel(value: AtsGrade): string {
  if (value === 'pass') return '可投递';
  if (value === 'risk') return '待优化';
  return '高风险';
}

function verdictFor(
  value: AtsGrade,
  primary: DimensionKey | null,
  keywords: KeywordReport,
  impact: ImpactReport,
  format: FormatReport,
  targetPosition: string,
  targetRegion: string,
): string {
  if (!primary) return '各维度均未发现明显短板。';
  // A resume that already passes should not be told it is about to be filtered out; the same
  // weakest dimension becomes "what you can still improve" instead of "why you will fail".
  if (value === 'pass') {
    switch (primary) {
      case 'evidence':
        return `整体可投递，格式与关键词都过关；还能再提升的是成果量化（${impact.quantifiedCount}/${impact.bulletCount} 条要点带数字结果）。`;
      case 'keywords':
        return `整体可投递；仍可补齐 ${keywords.hard.missing.length} 个 JD 关键词以提高排序位置。`;
      case 'ats': {
        const soft = format.checks.find((check) => check.status !== 'pass');
        return soft
          ? `整体可投递；格式上还有一处可以更稳：${soft.label}（${soft.detail}）。`
          : '整体可投递，格式与内容都能过初筛。';
      }
      default:
        return '整体可投递，格式与内容都能过初筛。';
    }
  }
  switch (primary) {
    case 'keywords': {
      const missing = keywords.hard.missing.slice(0, 3).map((item) => item.name).join('、');
      return missing
        ? `被 ATS 初筛淘汰风险较高，主要原因是核心技能缺口：${missing}。`
        : '关键词覆盖不足，JD 里点名的技能没有在简历中出现。';
    }
    case 'evidence':
      return `经历要点缺少可验证的数字结果（${impact.quantifiedCount}/${impact.bulletCount} 条带数字），招聘方难以判断你的影响大小。`;
    case 'ats': {
      const failed = format.checks.find((check) => check.status === 'fail')
        || format.checks.find((check) => check.status === 'warn');
      return failed
        ? `文件格式会让部分 ATS 解析出错（${failed.label}：${failed.detail}），建议先改成单栏纯文本结构。`
        : '文件格式存在解析风险，建议压缩成单栏纯文本结构。';
    }
    case 'experience':
      return `经历内容与「${targetPosition || '目标岗位'}」的相关度不足，建议把最相关的项目提到最前面。`;
    case 'region':
      return `简历写法与${REGION_NAMES[String(targetRegion || '').toLowerCase()] || '目标地区'}的招聘惯例有出入。`;
    default:
      return '目标岗位的职级与你的当前求职阶段不太匹配，建议同时投递更贴近的阶段。';
  }
}

export function scoreResume(input: ScoreInput): AtsScore {
  const stage = input.segmentation?.careerStage || 'senior';
  const weights = pickWeights(stage);
  const relevance = experienceRelevance(input.corpus, input.jdKeywords, input.targetPosition);
  const region = regionFit(input.corpus, input.targetRegion, input.format);
  const fit = profileFit(input.segmentation, input.jdText);

  const raw: Array<{ key: DimensionKey; score: number; applied: boolean; note: string }> = [
    {
      key: 'ats',
      score: clamp(input.format.score),
      applied: input.format.checks.length > 0,
      note: input.format.checks.map((check) => `${check.label}${check.status === 'pass' ? '通过' : check.status === 'warn' ? '需注意' : '不通过'}`).join('，'),
    },
    {
      key: 'keywords',
      score: keywordScore(input.keywords),
      applied: input.keywords.hard.total > 0,
      note: input.keywords.hard.total
        ? `${input.keywords.hard.total} 个硬技能命中 ${input.keywords.hard.matchedCount} 个`
        : '没有可对照的 JD 关键词',
    },
    { key: 'experience', score: relevance.score, applied: relevance.applied, note: relevance.note },
    {
      key: 'evidence',
      score: clamp(input.impact.score),
      applied: input.impact.bulletCount > 0,
      note: input.impact.bulletCount
        ? `${input.impact.bulletCount} 条要点中 ${input.impact.quantifiedCount} 条带数字结果`
        : '没有可评估的经历要点',
    },
    { key: 'region', score: region.score, applied: region.applied, note: region.note },
    { key: 'profile_fit', score: fit.score, applied: fit.applied, note: fit.note },
  ];

  const appliedKeys = raw.filter((item) => item.applied);
  const weightSum = appliedKeys.reduce((sum, item) => sum + (weights[item.key] || 0), 0);
  const dimensions: DimensionScore[] = DIMENSION_META.map((meta) => {
    const found = raw.find((item) => item.key === meta.key);
    const entry = found || { key: meta.key, score: 0, applied: false, note: '未参与评分' };
    return {
      key: meta.key,
      label: meta.label,
      labelEn: meta.labelEn,
      score: entry.score,
      weight: entry.applied && weightSum ? Math.round(((weights[meta.key] || 0) / weightSum) * 100) / 100 : 0,
      applied: entry.applied,
      note: entry.note,
    };
  });

  const overall = appliedKeys.length
    ? clamp(appliedKeys.reduce(
      (sum, item) => sum + item.score * ((weights[item.key] || 0) / weightSum),
      0,
    ))
    : 0;

  // Primary reason = the dimension that loses the most weighted points.
  let primary: DimensionKey | null = null;
  let worstGap = 0;
  appliedKeys.forEach((item) => {
    const gap = (100 - item.score) * ((weights[item.key] || 0) / weightSum);
    if (gap > worstGap) {
      worstGap = gap;
      primary = item.key;
    }
  });

  const value = grade(overall);
  return {
    overall,
    grade: value,
    label: gradeLabel(value),
    verdict: verdictFor(value, primary, input.keywords, input.impact, input.format, input.targetPosition, input.targetRegion),
    primaryReason: primary,
    dimensions,
  };
}

export function buildSuggestions(
  keywords: KeywordReport,
  impact: ImpactReport,
  format: FormatReport,
  score: AtsScore,
): string[] {
  const suggestions: string[] = [];
  const missing = keywords.hard.missing.filter((item) => item.importance === 'must_have');
  if (missing.length) {
    suggestions.push(
      `优先补齐 JD 硬技能缺口：${missing.slice(0, 4).map((item) => item.name).join('、')}`
      + `（共 ${missing.length} 个必备技能未命中）`,
    );
  }
  const listed = listedOnlyKeywords(keywords).slice(0, 4).map((item) => item.name);
  if (listed.length) {
    suggestions.push(`「${listed.join('」「')}」只出现在简介 / 技能列表，建议放回经历要点里说明用在哪、解决了什么`);
  }
  const weak = impact.issues.filter((issue) => issue.kind === 'weak_opener').length;
  if (weak) {
    suggestions.push(`把 ${weak} 条「负责 / 参与 / Responsible for」开头的要点改写成「动词 + 做法 + 数字结果」`);
  }
  const noMetric = impact.issues.filter((issue) => issue.kind === 'no_metric').length;
  if (noMetric) {
    suggestions.push(`有 ${noMetric} 条要点没有数字结果；只写你原本就有的数据，不要编造指标`);
  }
  const formatIssues = format.checks.filter((check) => check.status !== 'pass');
  if (formatIssues.length) {
    suggestions.push(`格式层面需要处理：${formatIssues.map((check) => `${check.label}（${check.detail}）`).join('；')}`);
  }
  const regionDim = score.dimensions.find((item) => item.key === 'region');
  if (regionDim && regionDim.applied && regionDim.score < 100) {
    suggestions.push(`地区惯例：${regionDim.note}`);
  }
  if (!suggestions.length) suggestions.push('这份简历与目标岗位已经比较对齐，可以直接生成优化版本做最后一遍用词打磨。');
  return suggestions.slice(0, 6);
}
