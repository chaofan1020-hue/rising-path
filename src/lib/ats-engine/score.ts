// Six-dimension scoring.
//
// Design constraints that shape this file:
//   * every dimension is computed from something the engine already measured — no model calls,
//     no random tie-breakers, so "same resume + same JD = same score" holds exactly;
//   * a dimension that cannot be evaluated is dropped and the remaining weights are renormalised
//     (scoring a missing JD as 0 would make the same resume swing 30 points for no reason);
//   * weights follow the candidate's career stage: a junior is judged on skills and project
//     evidence, a career changer on business impact.

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type {
  AtsGrade, AtsScore, DimensionKey, DimensionScore, FormatReport, ImpactReport, JdKeyword,
  KeywordReport,
} from './types';
import { matchTerm } from './lexicon';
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
  locale?: AppLocale;
}

type WeightMap = Record<DimensionKey, number>;

const BASE_WEIGHTS: Record<string, WeightMap> = {
  junior: { ats: 0.18, keywords: 0.3, experience: 0.16, evidence: 0.16, region: 0.12, profile_fit: 0.08 },
  senior: { ats: 0.18, keywords: 0.28, experience: 0.24, evidence: 0.18, region: 0.08, profile_fit: 0.04 },
  experienced: { ats: 0.15, keywords: 0.25, experience: 0.28, evidence: 0.22, region: 0.06, profile_fit: 0.04 },
  returning_intern: { ats: 0.18, keywords: 0.28, experience: 0.22, evidence: 0.2, region: 0.08, profile_fit: 0.04 },
};

const DIMENSION_META: Array<{
  key: DimensionKey;
  labels: { en: string; 'zh-TW': string; 'zh-CN': string };
}> = [
  { key: 'ats', labels: { en: 'ATS Formatting', 'zh-TW': '格式解析', 'zh-CN': '格式解析' } },
  { key: 'keywords', labels: { en: 'Keyword Match', 'zh-TW': '關鍵詞匹配', 'zh-CN': '关键词匹配' } },
  { key: 'experience', labels: { en: 'Experience Relevance', 'zh-TW': '經歷相關度', 'zh-CN': '经历相关度' } },
  { key: 'evidence', labels: { en: 'Impact Quantification', 'zh-TW': '成果量化', 'zh-CN': '成果量化' } },
  { key: 'region', labels: { en: 'Region Fit', 'zh-TW': '地區適配', 'zh-CN': '地区适配' } },
  { key: 'profile_fit', labels: { en: 'Profile Fit', 'zh-TW': '畫像契合', 'zh-CN': '画像契合' } },
];

export function dimensionLabel(key: DimensionKey, locale: AppLocale = 'en'): string {
  const found = DIMENSION_META.find((item) => item.key === key);
  return found ? pickLocale(locale, found.labels) : key;
}

const REGION_NAMES: Record<string, { en: string; 'zh-TW': string; 'zh-CN': string }> = {
  us: { en: 'United States', 'zh-TW': '美國', 'zh-CN': '美国' },
  uk: { en: 'United Kingdom', 'zh-TW': '英國', 'zh-CN': '英国' },
  sg: { en: 'Singapore', 'zh-TW': '新加坡', 'zh-CN': '新加坡' },
  hk: { en: 'Hong Kong', 'zh-TW': '香港', 'zh-CN': '香港' },
  au: { en: 'Australia', 'zh-TW': '澳洲', 'zh-CN': '澳大利亚' },
  ca: { en: 'Canada', 'zh-TW': '加拿大', 'zh-CN': '加拿大' },
  eu: { en: 'Europe', 'zh-TW': '歐洲', 'zh-CN': '欧洲' },
  cn: { en: 'Mainland China', 'zh-TW': '中國大陸', 'zh-CN': '中国内地' },
  jp: { en: 'Japan', 'zh-TW': '日本', 'zh-CN': '日本' },
};

function regionNameFor(region: string, locale: AppLocale): string | null {
  const entry = REGION_NAMES[String(region || '').toLowerCase()];
  return entry ? pickLocale(locale, entry) : null;
}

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

/** How much of the experience (and project, for early-career candidates) section speaks to the target role. */
function experienceRelevance(
  corpus: ResumeCorpus,
  jdKeywords: readonly JdKeyword[],
  targetPosition: string,
  locale: AppLocale,
  segmentation?: StageContext,
): { score: number; applied: boolean; note: string } {
  const workEntries = corpus.entries.filter((entry) => entry.section === 'experience');
  const projectEntries = corpus.entries.filter((entry) => entry.section === 'projects');
  const stage = String(segmentation?.careerStage || 'senior');
  const includeProjects = !workEntries.length
    || workEntries.length < 2
    || stage === 'junior'
    || stage === 'senior'
    || stage === 'returning_intern';
  const entries = includeProjects && projectEntries.length
    ? [...workEntries, ...projectEntries]
    : workEntries;

  const targetTokens = tokens(targetPosition);
  const hardSkills = jdKeywords.filter((item) => item.category !== 'soft').map((item) => item.name);
  const skillTokens = new Set(hardSkills.map((name) => name.toLowerCase()));
  if (!entries.length) {
    return {
      score: 0,
      applied: false,
      note: pickLocale(locale, {
        en: 'No experience entries available to evaluate',
        'zh-TW': '沒有可評估的經歷條目',
        'zh-CN': '没有可评估的经历条目',
      }),
    };
  }

  const textHitsTargetOrSkill = (text: string, allowSkillFallback: boolean): boolean => {
    const haystack = text.toLowerCase();
    if (targetTokens.some((token) => haystack.includes(token))) return true;
    if (!allowSkillFallback) return false;
    return hardSkills.some((skill) => skill.length > 1 && (
      haystack.includes(skill.toLowerCase()) || matchTerm(text, skill).matched
    ));
  };

  // When title tokens collapse to empty (e.g. "Developer" / "Engineer" / "实习生"), fall back to JD hard skills.
  const allowHeadingSkillFallback = targetTokens.length === 0;
  const headingHit = entries.filter((entry) => {
    const fullEntry = `${entry.heading} ${entry.description || ''} ${entry.bullets.join(' ')}`;
    return textHitsTargetOrSkill(fullEntry, allowHeadingSkillFallback || skillTokens.size > 0);
  }).length;

  let totalBullets = 0;
  let relevantBullets = 0;
  const bulletHit = entries.filter((entry) => {
    let hitInEntry = Boolean(entry.description && textHitsTargetOrSkill(entry.description, true));
    entry.bullets.forEach((bullet) => {
      if (!bullet.trim()) return;
      totalBullets += 1;
      if (textHitsTargetOrSkill(bullet, true)) {
        relevantBullets += 1;
        hitInEntry = true;
      }
    });
    return hitInEntry;
  }).length;

  const headingRatio = headingHit / entries.length;
  const entryBulletRatio = bulletHit / entries.length;
  const bulletDensity = totalBullets > 0 ? relevantBullets / totalBullets : entryBulletRatio;
  const score = clamp((headingRatio * 0.3 + entryBulletRatio * 0.45 + bulletDensity * 0.25) * 100);
  return {
    score,
    applied: true,
    note: pickLocale(locale, {
      en: `${bulletHit} of ${entries.length} experience/project ${entries.length === 1 ? 'entry' : 'entries'} directly address the target role`,
      'zh-TW': `${entries.length} 段經歷／專案中 ${bulletHit} 段直接命中目標職位方向`,
      'zh-CN': `${entries.length} 段经历/项目中 ${bulletHit} 段直接命中目标岗位方向`,
    }),
  };
}

/** Region conventions: a US/UK reader sees a photo or a birth date as a red flag, a CN reader may expect them. */
function regionFit(
  corpus: ResumeCorpus,
  targetRegion: string,
  format: FormatReport,
  locale: AppLocale,
): { score: number; applied: boolean; note: string } {
  const region = String(targetRegion || '').toLowerCase();
  const displayRegion = regionNameFor(region, locale);
  if (!displayRegion) {
    return {
      score: 0,
      applied: false,
      note: pickLocale(locale, {
        en: 'Target region not recognized; excluded from scoring',
        'zh-TW': '未識別目標地區，本維度未參與評分',
        'zh-CN': '未识别目标地区，本维度未参与评分',
      }),
    };
  }
  if (!US_STYLE.has(region)) {
    return {
      score: 100,
      applied: true,
      note: pickLocale(locale, {
        en: `No extra deductions under ${displayRegion} resume conventions`,
        'zh-TW': `按${displayRegion}慣例，本維度不做額外扣分`,
        'zh-CN': `按${displayRegion}惯例，本维度不做额外扣分`,
      }),
    };
  }
  const text = corpus.plainText;
  const offenders: string[] = [];
  if (/(?:date\s+of\s+birth|dob\b|出生年月|出生日期|年龄[:：]|性别[:：]|婚姻状况|政治面貌)/i.test(text)) {
    offenders.push(pickLocale(locale, {
      en: 'contains sensitive personal info (DOB, gender, or marital status)',
      'zh-TW': '含出生日期 / 性別 / 婚姻狀況等個人資訊',
      'zh-CN': '含出生日期 / 性别 / 婚姻状况等个人信息',
    }));
  }
  if (/\b(?:photo|headshot)\b|证件照|照片/i.test(text)) {
    offenders.push(pickLocale(locale, {
      en: 'contains a photo reference',
      'zh-TW': '含照片說明',
      'zh-CN': '含照片说明',
    }));
  }
  const pages = format.file?.pages ?? null;
  const expected = region === 'us' || region === 'ca' ? 1 : 2;
  if (pages !== null && pages > expected + 1) {
    offenders.push(pickLocale(locale, {
      en: `${pages} pages exceeds typical ${displayRegion} early-career length`,
      'zh-TW': `篇幅 ${pages} 頁，超出${displayRegion}校招慣例`,
      'zh-CN': `篇幅 ${pages} 页，超出${displayRegion}校招惯例`,
    }));
  }
  const score = clamp(100 - offenders.length * 18);
  return {
    score,
    applied: true,
    note: offenders.length
      ? offenders.join(locale === 'en' ? '; ' : '；')
      : pickLocale(locale, {
        en: `Matches ${displayRegion} resume conventions (no photo or sensitive personal details)`,
        'zh-TW': `符合${displayRegion}履歷慣例（無照片、無敏感個人資訊）`,
        'zh-CN': `符合${displayRegion}简历惯例（无照片、无敏感个人信息）`,
      }),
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
  locale: AppLocale,
): { score: number; applied: boolean; note: string } {
  const level = jdSeniority(jdText);
  const stage = segmentation?.careerStage;
  if (!level || !stage) {
    return {
      score: 0,
      applied: false,
      note: level
        ? pickLocale(locale, {
          en: 'Career stage information is missing',
          'zh-TW': '缺少求職階段資訊',
          'zh-CN': '缺少求职阶段信息',
        })
        : pickLocale(locale, {
          en: 'Seniority level not specified in the JD; excluded from scoring',
          'zh-TW': 'JD 未寫明職級，本維度未參與評分',
          'zh-CN': 'JD 未写明职级，本维度未参与评分',
        }),
    };
  }
  const matrix: Record<string, Record<string, number>> = {
    intern: { junior: 100, senior: 90, returning_intern: 95, experienced: 55 },
    entry: { junior: 90, senior: 100, returning_intern: 92, experienced: 70 },
    senior: { junior: 60, senior: 80, returning_intern: 75, experienced: 100 },
  };
  const score = matrix[level]?.[stage] ?? 70;
  const levelName = level === 'intern'
    ? pickLocale(locale, { en: 'Internship', 'zh-TW': '實習', 'zh-CN': '实习' })
    : level === 'entry'
      ? pickLocale(locale, { en: 'New Grad / Entry-Level', 'zh-TW': '校招 / 初級', 'zh-CN': '校招 / 初级' })
      : pickLocale(locale, { en: 'Experienced / Senior', 'zh-TW': '社招 / 高級', 'zh-CN': '社招 / 高级' });
  return {
    score,
    applied: true,
    note: pickLocale(locale, {
      en: `Role level is ${levelName}, which broadly aligns with your career stage`,
      'zh-TW': `職位職級為${levelName}，與你的求職階段基本匹配`,
      'zh-CN': `岗位职级为${levelName}，与你的求职阶段基本匹配`,
    }),
  };
}

export function pickWeights(careerStage?: string | null): WeightMap {
  return BASE_WEIGHTS[String(careerStage || 'senior')] || BASE_WEIGHTS.senior;
}

function grade(overall: number): AtsGrade {
  if (overall >= 80) return 'pass';
  if (overall >= 60) return 'risk';
  return 'fail';
}

function gradeLabel(value: AtsGrade, locale: AppLocale): string {
  if (value === 'pass') {
    return pickLocale(locale, { en: 'Ready to apply', 'zh-TW': '可投遞', 'zh-CN': '可投递' });
  }
  if (value === 'risk') {
    return pickLocale(locale, { en: 'Needs optimization', 'zh-TW': '待優化', 'zh-CN': '待优化' });
  }
  return pickLocale(locale, { en: 'High risk', 'zh-TW': '高風險', 'zh-CN': '高风险' });
}

function verdictFor(
  value: AtsGrade,
  primary: DimensionKey | null,
  keywords: KeywordReport,
  impact: ImpactReport,
  format: FormatReport,
  targetPosition: string,
  targetRegion: string,
  locale: AppLocale,
): string {
  if (!primary) {
    return pickLocale(locale, {
      en: 'No major weaknesses were detected across evaluated dimensions.',
      'zh-TW': '各維度均未發現明顯短板。',
      'zh-CN': '各维度均未发现明显短板。',
    });
  }
  // A resume that already passes should not be told it is about to be filtered out; the same
  // weakest dimension becomes "what you can still improve" instead of "why you will fail".
  if (value === 'pass') {
    switch (primary) {
      case 'evidence':
        return pickLocale(locale, {
          en: `Ready to apply — formatting and keywords pass; you can strengthen impact quantification (${impact.quantifiedCount}/${impact.bulletCount} bullets have numbers).`,
          'zh-TW': `整體可投遞，格式與關鍵詞都過關；還能再提升的是成果量化（${impact.quantifiedCount}/${impact.bulletCount} 條要點帶數字結果）。`,
          'zh-CN': `整体可投递，格式与关键词都过关；还能再提升的是成果量化（${impact.quantifiedCount}/${impact.bulletCount} 条要点带数字结果）。`,
        });
      case 'keywords':
        return pickLocale(locale, {
          en: `Ready to apply; closing the remaining ${keywords.hard.missing.length} JD keyword gaps can further improve ranking.`,
          'zh-TW': `整體可投遞；仍可補齊 ${keywords.hard.missing.length} 個 JD 關鍵詞以提高排序位置。`,
          'zh-CN': `整体可投递；仍可补齐 ${keywords.hard.missing.length} 个 JD 关键词以提高排序位置。`,
        });
      case 'ats': {
        const soft = format.checks.find((check) => check.status !== 'pass');
        return soft
          ? pickLocale(locale, {
            en: `Ready to apply; one formatting item can still be tightened: ${soft.label} (${soft.detail}).`,
            'zh-TW': `整體可投遞；格式上還有一處可以更穩：${soft.label}（${soft.detail}）。`,
            'zh-CN': `整体可投递；格式上还有一处可以更稳：${soft.label}（${soft.detail}）。`,
          })
          : pickLocale(locale, {
            en: 'Ready to apply — both formatting and content should clear initial ATS screening.',
            'zh-TW': '整體可投遞，格式與內容都能過初篩。',
            'zh-CN': '整体可投递，格式与内容都能过初筛。',
          });
      }
      default:
        return pickLocale(locale, {
          en: 'Ready to apply — both formatting and content should clear initial ATS screening.',
          'zh-TW': '整體可投遞，格式與內容都能過初篩。',
          'zh-CN': '整体可投递，格式与内容都能过初筛。',
        });
    }
  }
  switch (primary) {
    case 'keywords': {
      const missing = keywords.hard.missing.slice(0, 3).map((item) => item.name).join(locale === 'en' ? ', ' : '、');
      return missing
        ? pickLocale(locale, {
          en: `High risk of ATS rejection due to missing core skills: ${missing}.`,
          'zh-TW': `被 ATS 初篩淘汰風險較高，主要原因是核心技能缺口：${missing}。`,
          'zh-CN': `被 ATS 初筛淘汰风险较高，主要原因是核心技能缺口：${missing}。`,
        })
        : pickLocale(locale, {
          en: 'Insufficient keyword coverage — key skills from the JD do not appear in the resume.',
          'zh-TW': '關鍵詞覆蓋不足，JD 裡點名的技能沒有在履歷中出現。',
          'zh-CN': '关键词覆盖不足，JD 里点名的技能没有在简历中出现。',
        });
    }
    case 'evidence':
      return pickLocale(locale, {
        en: `Experience bullets lack verifiable numbers (${impact.quantifiedCount}/${impact.bulletCount} quantified), making it hard for recruiters to assess impact.`,
        'zh-TW': `經歷要點缺少可驗證的數字結果（${impact.quantifiedCount}/${impact.bulletCount} 條帶數字），招募方難以判斷你的影響大小。`,
        'zh-CN': `经历要点缺少可验证的数字结果（${impact.quantifiedCount}/${impact.bulletCount} 条带数字），招聘方难以判断你的影响大小。`,
      });
    case 'ats': {
      const failed = format.checks.find((check) => check.status === 'fail')
        || format.checks.find((check) => check.status === 'warn');
      return failed
        ? pickLocale(locale, {
          en: `File formatting may break some ATS parsers (${failed.label}: ${failed.detail}). Switch to a clean single-column layout first.`,
          'zh-TW': `檔案格式會讓部分 ATS 解析出錯（${failed.label}：${failed.detail}），建議先改成單欄純文字結構。`,
          'zh-CN': `文件格式会让部分 ATS 解析出错（${failed.label}：${failed.detail}），建议先改成单栏纯文本结构。`,
        })
        : pickLocale(locale, {
          en: 'File formatting carries parsing risk; simplify into a single-column plain-text structure.',
          'zh-TW': '檔案格式存在解析風險，建議壓縮成單欄純文字結構。',
          'zh-CN': '文件格式存在解析风险，建议压缩成单栏纯文本结构。',
        });
    }
    case 'experience': {
      const pos = targetPosition || pickLocale(locale, { en: 'the target role', 'zh-TW': '目標職位', 'zh-CN': '目标岗位' });
      return pickLocale(locale, {
        en: `Experience content has low relevance to "${pos}". Move the most relevant projects and roles to the top.`,
        'zh-TW': `經歷內容與「${pos}」的相關度不足，建議把最相關的專案提到最前面。`,
        'zh-CN': `经历内容与「${pos}」的相关度不足，建议把最相关的项目提到最前面。`,
      });
    }
    case 'region': {
      const reg = regionNameFor(targetRegion, locale)
        || pickLocale(locale, { en: 'the target region', 'zh-TW': '目標地區', 'zh-CN': '目标地区' });
      return pickLocale(locale, {
        en: `Resume format diverges from hiring conventions in ${reg}.`,
        'zh-TW': `履歷寫法與${reg}的招募慣例有出入。`,
        'zh-CN': `简历写法与${reg}的招聘惯例有出入。`,
      });
    }
    default:
      return pickLocale(locale, {
        en: 'The target role seniority does not closely match your current career stage; consider applying to closer-level roles as well.',
        'zh-TW': '目標職位的職級與你目前的求職階段不太匹配，建議同時投遞更貼近的階段。',
        'zh-CN': '目标岗位的职级与你的当前求职阶段不太匹配，建议同时投递更贴近的阶段。',
      });
  }
}

export function scoreResume(input: ScoreInput): AtsScore {
  const locale: AppLocale = input.locale ?? 'en';
  const stage = input.segmentation?.careerStage || 'senior';
  const weights = pickWeights(stage);
  const relevance = experienceRelevance(input.corpus, input.jdKeywords, input.targetPosition, locale, input.segmentation);
  const region = regionFit(input.corpus, input.targetRegion, input.format, locale);
  const fit = profileFit(input.segmentation, input.jdText, locale);

  const checkStatusText = (status: 'pass' | 'warn' | 'fail') => {
    if (status === 'pass') return pickLocale(locale, { en: 'passed', 'zh-TW': '通過', 'zh-CN': '通过' });
    if (status === 'warn') return pickLocale(locale, { en: 'needs attention', 'zh-TW': '需注意', 'zh-CN': '需注意' });
    return pickLocale(locale, { en: 'failed', 'zh-TW': '不通過', 'zh-CN': '不通过' });
  };

  const raw: Array<{ key: DimensionKey; score: number; applied: boolean; note: string }> = [
    {
      key: 'ats',
      score: clamp(input.format.score),
      applied: input.format.checks.length > 0,
      note: input.format.checks
        .map((check) => (locale === 'en' ? `${check.label}: ${checkStatusText(check.status)}` : `${check.label}${checkStatusText(check.status)}`))
        .join(locale === 'en' ? ', ' : '，'),
    },
    {
      key: 'keywords',
      score: keywordScore(input.keywords),
      applied: input.keywords.hard.total > 0,
      note: input.keywords.hard.total
        ? pickLocale(locale, {
          en: `Matched ${input.keywords.hard.matchedCount} of ${input.keywords.hard.total} hard skills`,
          'zh-TW': `${input.keywords.hard.total} 個硬技能命中 ${input.keywords.hard.matchedCount} 個`,
          'zh-CN': `${input.keywords.hard.total} 个硬技能命中 ${input.keywords.hard.matchedCount} 个`,
        })
        : pickLocale(locale, {
          en: 'No JD keywords available to compare',
          'zh-TW': '沒有可對照的 JD 關鍵詞',
          'zh-CN': '没有可对照的 JD 关键词',
        }),
    },
    { key: 'experience', score: relevance.score, applied: relevance.applied, note: relevance.note },
    {
      key: 'evidence',
      score: clamp(input.impact.score),
      applied: input.impact.bulletCount > 0,
      note: input.impact.bulletCount
        ? pickLocale(locale, {
          en: `${input.impact.quantifiedCount} of ${input.impact.bulletCount} bullets include numeric results`,
          'zh-TW': `${input.impact.bulletCount} 條要點中 ${input.impact.quantifiedCount} 條帶數字結果`,
          'zh-CN': `${input.impact.bulletCount} 条要点中 ${input.impact.quantifiedCount} 条带数字结果`,
        })
        : pickLocale(locale, {
          en: 'No experience bullets available to evaluate',
          'zh-TW': '沒有可評估的經歷要點',
          'zh-CN': '没有可评估的经历要点',
        }),
    },
    { key: 'region', score: region.score, applied: region.applied, note: region.note },
    { key: 'profile_fit', score: fit.score, applied: fit.applied, note: fit.note },
  ];

  const appliedKeys = raw.filter((item) => item.applied);
  const weightSum = appliedKeys.reduce((sum, item) => sum + (weights[item.key] || 0), 0);
  const unappliedNote = pickLocale(locale, {
    en: 'Not evaluated',
    'zh-TW': '未參與評分',
    'zh-CN': '未参与评分',
  });
  const dimensions: DimensionScore[] = DIMENSION_META.map((meta) => {
    const found = raw.find((item) => item.key === meta.key);
    const entry = found || { key: meta.key, score: 0, applied: false, note: unappliedNote };
    return {
      key: meta.key,
      label: pickLocale(locale, meta.labels),
      labelEn: meta.labels.en,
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
    label: gradeLabel(value, locale),
    verdict: verdictFor(value, primary, input.keywords, input.impact, input.format, input.targetPosition, input.targetRegion, locale),
    primaryReason: primary,
    dimensions,
  };
}

export function buildSuggestions(
  keywords: KeywordReport,
  impact: ImpactReport,
  format: FormatReport,
  score: AtsScore,
  locale: AppLocale = 'en',
): string[] {
  const suggestions: string[] = [];
  const missing = keywords.hard.missing.filter((item) => item.importance === 'must_have');
  if (missing.length) {
    const names = missing.slice(0, 4).map((item) => item.name).join(locale === 'en' ? ', ' : '、');
    suggestions.push(pickLocale(locale, {
      en: `Address missing must-have JD skills first: ${names} (${missing.length} required ${missing.length === 1 ? 'skill' : 'skills'} missing)`,
      'zh-TW': `優先補齊 JD 硬技能缺口：${names}（共 ${missing.length} 個必備技能未命中）`,
      'zh-CN': `优先补齐 JD 硬技能缺口：${names}（共 ${missing.length} 个必备技能未命中）`,
    }));
  }
  const listed = listedOnlyKeywords(keywords).slice(0, 4).map((item) => item.name);
  if (listed.length) {
    suggestions.push(pickLocale(locale, {
      en: `${listed.join(', ')} only appear in your summary or skills list — weave them into experience bullets showing how you used them and what you achieved`,
      'zh-TW': `「${listed.join('」「')}」只出現在簡介 / 技能列表，建議放回經歷要點裡說明用在哪、解決了什麼`,
      'zh-CN': `「${listed.join('」「')}」只出现在简介 / 技能列表，建议放回经历要点里说明用在哪、解决了什么`,
    }));
  }
  const weak = impact.issues.filter((issue) => issue.kind === 'weak_opener').length;
  if (weak) {
    suggestions.push(pickLocale(locale, {
      en: `Rewrite ${weak} weak-opener ${weak === 1 ? 'bullet' : 'bullets'} (e.g. "Responsible for / Helped") into "Action verb + method + measurable result"`,
      'zh-TW': `把 ${weak} 條「負責 / 參與 / Responsible for」開頭的要點改寫成「動詞 + 做法 + 數字結果」`,
      'zh-CN': `把 ${weak} 条「负责 / 参与 / Responsible for」开头的要点改写成「动词 + 做法 + 数字结果」`,
    }));
  }
  const noMetric = impact.issues.filter((issue) => issue.kind === 'no_metric').length;
  if (noMetric) {
    suggestions.push(pickLocale(locale, {
      en: `${noMetric} ${noMetric === 1 ? 'bullet lacks' : 'bullets lack'} measurable numbers; add real metrics you already have without fabricating figures`,
      'zh-TW': `有 ${noMetric} 條要點沒有數字結果；只寫你原本就有的數據，不要編造指標`,
      'zh-CN': `有 ${noMetric} 条要点没有数字结果；只写你原本就有的数据，不要编造指标`,
    }));
  }
  const formatIssues = format.checks.filter((check) => check.status !== 'pass');
  if (formatIssues.length) {
    const details = formatIssues
      .map((check) => (locale === 'en' ? `${check.label} (${check.detail})` : `${check.label}（${check.detail}）`))
      .join(locale === 'en' ? '; ' : '；');
    suggestions.push(pickLocale(locale, {
      en: `Formatting items to address: ${details}`,
      'zh-TW': `格式層面需要處理：${details}`,
      'zh-CN': `格式层面需要处理：${details}`,
    }));
  }
  const regionDim = score.dimensions.find((item) => item.key === 'region');
  if (regionDim && regionDim.applied && regionDim.score < 100) {
    suggestions.push(pickLocale(locale, {
      en: `Regional conventions: ${regionDim.note}`,
      'zh-TW': `地區慣例：${regionDim.note}`,
      'zh-CN': `地区惯例：${regionDim.note}`,
    }));
  }
  if (!suggestions.length) {
    suggestions.push(pickLocale(locale, {
      en: 'This resume is already well aligned with the target role. You can generate an optimized version for final phrasing polish.',
      'zh-TW': '這份履歷與目標職位已經比較對齊，可以直接產生優化版本做最後一遍用詞打磨。',
      'zh-CN': '这份简历与目标岗位已经比较对齐，可以直接生成优化版本做最后一遍用词打磨。',
    }));
  }
  return suggestions.slice(0, 6);
}
