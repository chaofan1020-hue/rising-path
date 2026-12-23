import { z } from 'zod';
import { pickLocale, type AppLocale } from '@/lib/request-locale';

export const VALID_GRADES = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D'] as const;
export type ReportGrade = (typeof VALID_GRADES)[number];
export const VALID_HIRE_LEVELS = ['Strong Hire', 'Hire', 'Lean Hire', 'No Hire'] as const;
export type HireLevel = (typeof VALID_HIRE_LEVELS)[number];

export interface SummaryPanelMember {
  id: number;
  name: string;
  company: string;
  personality: string;
  round: number;
  roleLabel: string;
  archetypeLabel: string;
}

export interface SummaryMessageLike {
  role: 'interviewer' | 'candidate';
  content: string;
  round?: number;
  interviewerId?: number;
}

export const gradeSchema = z.enum(VALID_GRADES);
const reportText = z.string().trim().min(1).max(4_000);

export const reportSchema = z.object({
  verdict: z.object({
    pass: z.boolean(),
    vote: z.string().trim().min(1).max(40),
    grade: gradeSchema,
    hireLevel: z.enum(VALID_HIRE_LEVELS),
    headline: reportText.max(500),
  }),
  committee: z.array(z.object({
    interviewerId: z.number().int().positive(),
    tags: z.array(z.string().trim().min(1).max(80)).min(1).max(5),
    grade: gradeSchema,
    attitude: z.string().trim().min(1).max(80),
    comment: reportText,
    keyMoment: z.object({
      question: reportText,
      answer: reportText,
      note: reportText.max(800),
    }),
  })).min(1).max(4),
  radar: z.array(z.object({
    dimension: z.string().trim().min(1).max(80),
    score: z.number().int().min(0).max(100),
    grade: gradeSchema,
    diagnosis: reportText.max(800),
  })).length(6),
  highlights: z.object({
    mistakes: z.array(z.object({
      title: reportText.max(200),
      scene: reportText,
      consequence: reportText,
      coach: reportText,
    })).min(1).max(2),
    best: z.object({
      title: reportText.max(200),
      scene: reportText,
      effect: reportText,
      coach: reportText,
    }),
  }),
  actionPlan: z.object({
    immediate: z.array(reportText.max(800)).min(1).max(5),
    practice: z.array(reportText.max(800)).min(1).max(4),
    reading: z.array(reportText.max(800)).min(1).max(4),
  }),
  annotations: z.array(z.object({
    msgIndex: z.number().int().min(0),
    label: z.string().trim().min(1).max(100),
    note: reportText.max(800),
  })).min(1).max(8),
});

export type NormalizedReportBody = z.infer<typeof reportSchema>;

const DEFAULT_RADAR_DIMS_ZH_CN = [
  '技术/专业硬实力',
  '逻辑与结构化表达',
  '抗压与情绪控制',
  '沟通与共情',
  '文化/价值观匹配',
  '岗位准备度',
];

const DEFAULT_RADAR_DIMS_ZH_TW = [
  '技術/專業硬實力',
  '邏輯與結構化表達',
  '抗壓與情緒控制',
  '溝通與共情',
  '文化/價值觀匹配',
  '職位準備度',
];

const DEFAULT_RADAR_DIMS_EN = [
  'Technical/Professional Skills',
  'Logical & Structured Thinking',
  'Stress & Emotional Control',
  'Communication & Empathy',
  'Culture/Values Fit',
  'Role Readiness',
];

function resolveSummaryLocale(language: 'zh' | 'en' | AppLocale): AppLocale {
  if (language === 'en') return 'en';
  if (language === 'zh-TW') return 'zh-TW';
  return 'zh-CN';
}

export function extractSummaryJson(text: string): unknown | null {
  const cleaned = String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  const end = cleaned.lastIndexOf('}');
  if (end < start) return null;
  const slice = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    // Recover from trailing commas emitted by LLMs before closing } or ].
    try {
      const noTrailingComma = slice.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(noTrailingComma);
    } catch {
      return null;
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function cleanStr(value: unknown, fallback: string, maxLen: number): string {
  const s = typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value).trim()
      : '';
  if (!s) return fallback.slice(0, maxLen);
  return s.slice(0, maxLen);
}

function clampScore(value: unknown, fallback = 65): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function gradeFromScore(score: number): ReportGrade {
  if (score >= 95) return 'A+';
  if (score >= 91) return 'A';
  if (score >= 88) return 'A-';
  if (score >= 85) return 'B+';
  if (score >= 81) return 'B';
  if (score >= 78) return 'B-';
  if (score >= 75) return 'C+';
  if (score >= 71) return 'C';
  if (score >= 66) return 'C-';
  return 'D';
}

function normalizeGrade(value: unknown, fallbackScore: number): ReportGrade {
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase().replace(/\s+/g, '');
    if ((VALID_GRADES as readonly string[]).includes(upper)) return upper as ReportGrade;
    if (upper.startsWith('D')) return 'D';
    if (upper.startsWith('F') || upper.startsWith('E')) return 'D';
  }
  return gradeFromScore(fallbackScore);
}

function normalizeHireLevel(value: unknown, pass: boolean, grade: ReportGrade): HireLevel {
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (low.includes('strong hire') || low === '强烈推荐') return 'Strong Hire';
    if (low.includes('lean hire') || low.includes('weak hire') || low === '保留意见') return 'Lean Hire';
    if (low.includes('no hire') || low.includes('reject') || low.includes('不推荐') || low.includes('淘汰')) return 'No Hire';
    if (low.includes('hire') || low === '推荐') return 'Hire';
  }
  if (!pass || grade === 'D' || grade === 'C-' || grade === 'C') return 'No Hire';
  if (grade === 'A+' || grade === 'A') return 'Strong Hire';
  if (grade === 'A-' || grade === 'B+' || grade === 'B') return 'Hire';
  return 'Lean Hire';
}

function cleanStringList(value: unknown, min: number, max: number, fallbackItem: string, maxLen: number): string[] {
  const arr = Array.isArray(value)
    ? value
      .map((item) => cleanStr(item, '', maxLen))
      .filter(Boolean)
    : typeof value === 'string' && value.trim()
      ? [value.trim().slice(0, maxLen)]
      : [];
  const sliced = arr.slice(0, max);
  while (sliced.length < min) {
    sliced.push(fallbackItem.slice(0, maxLen));
  }
  return sliced;
}

/**
 * Normalize and validate LLM summary output against `reportSchema`.
 * Rescues minor LLM formatting deviations (float scores, unreached gauntlet
 * rounds, empty keyMoment answers, 1-based annotation indices, extra fields)
 * while still requiring genuine JSON report content.
 */
export function normalizeSummaryReport(
  rawInput: unknown,
  panel: SummaryPanelMember[],
  messages: SummaryMessageLike[],
  language: 'zh' | 'en' | AppLocale = 'en',
): { ok: true; data: NormalizedReportBody } | { ok: false; reason: string } {
  const locale = resolveSummaryLocale(language);
  const t = (map: { en: string; 'zh-TW': string; 'zh-CN': string }) => pickLocale(locale, map);

  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return {
      ok: false,
      reason: t({
        en: 'Top-level JSON value is not an object',
        'zh-TW': 'JSON 頂層不是物件',
        'zh-CN': 'JSON 顶层不是对象',
      }),
    };
  }
  const root = rawInput as Record<string, unknown>;

  // Require at least one real top-level report section so we don't fabricate from garbage.
  if (!root.verdict && !root.radar && !root.committee) {
    return {
      ok: false,
      reason: t({
        en: 'Missing core report sections (verdict / radar / committee)',
        'zh-TW': '缺少核心報告欄位（verdict/radar/committee）',
        'zh-CN': '缺少核心报告字段（verdict/radar/committee）',
      }),
    };
  }

  // 1) Radar (normalize first so we have an average score fallback for verdict/grade)
  const rawRadar = Array.isArray(root.radar) ? root.radar : [];
  const defaultDims = locale === 'en'
    ? DEFAULT_RADAR_DIMS_EN
    : locale === 'zh-TW'
      ? DEFAULT_RADAR_DIMS_ZH_TW
      : DEFAULT_RADAR_DIMS_ZH_CN;
  const radar = defaultDims.map((defaultDim, idx) => {
    const item = asRecord(rawRadar[idx]);
    const score = clampScore(item.score, 65);
    return {
      dimension: cleanStr(item.dimension, defaultDim, 80),
      score,
      grade: normalizeGrade(item.grade, score),
      diagnosis: cleanStr(
        item.diagnosis,
        t({
          en: 'Limited evidence in this session; expand with concrete examples.',
          'zh-TW': '本場展示證據有限，建議結合具體專案數據進一步展開。',
          'zh-CN': '本场展示证据有限，建议结合具体项目数据进一步展开。',
        }),
        800,
      ),
    };
  });
  const avgScore = Math.round(radar.reduce((sum, r) => sum + r.score, 0) / radar.length);

  // 2) Verdict
  const rawVerdict = asRecord(root.verdict);
  const pass = typeof rawVerdict.pass === 'boolean' ? rawVerdict.pass : avgScore >= 75;
  const grade = normalizeGrade(rawVerdict.grade, avgScore);
  const hireLevel = normalizeHireLevel(rawVerdict.hireLevel, pass, grade);
  const verdict = {
    pass,
    vote: cleanStr(rawVerdict.vote, pass ? `${panel.length || 1}:0` : `0:${panel.length || 1}`, 40),
    grade,
    hireLevel,
    headline: cleanStr(
      rawVerdict.headline,
      t({
        en: 'Interview completed; review dimension feedback and key moments below.',
        'zh-TW': '本場模擬面試已結束，請結合各維度診斷與行動清單針對性複盤。',
        'zh-CN': '本场模拟面试已结束，请结合各维度诊断与行动清单针对性复盘。',
      }),
      500,
    ),
  };

  // 3) Committee — map strictly onto the session's trusted panel, gracefully handling
  //    early-ended gauntlets where later interviewers never spoke.
  const rawCommittee = Array.isArray(root.committee) ? root.committee.map(asRecord) : [];
  const effectivePanel = panel.length > 0
    ? panel.slice(0, 4)
    : [{
      id: 1,
      name: t({ en: 'Interviewer', 'zh-TW': '面試官', 'zh-CN': '面试官' }),
      company: '',
      personality: '',
      round: 1,
      roleLabel: t({ en: 'Sole interviewer', 'zh-TW': '唯一面試官', 'zh-CN': '唯一面试官' }),
      archetypeLabel: t({ en: 'Standard', 'zh-TW': '常規型', 'zh-CN': '常规型' }),
    }];

  const usedRawIdx = new Set<number>();
  const spokeIds = new Set(
    messages
      .filter((m) => m.role === 'interviewer' && typeof m.interviewerId === 'number')
      .map((m) => Number(m.interviewerId)),
  );
  const firstInterviewerMsg = messages.find((m) => m.role === 'interviewer')?.content || '';
  const firstCandidateMsg = messages.find((m) => m.role === 'candidate')?.content || '';

  const committee = effectivePanel.map((member, idx) => {
    let matchedIdx = rawCommittee.findIndex((c, i) => !usedRawIdx.has(i) && Number(c.interviewerId) === member.id);
    if (matchedIdx < 0 && idx < rawCommittee.length && !usedRawIdx.has(idx)) {
      matchedIdx = idx;
    }
    const raw = matchedIdx >= 0 ? rawCommittee[matchedIdx] : null;
    if (matchedIdx >= 0) usedRawIdx.add(matchedIdx);

    const memberSpoke = spokeIds.size === 0 || spokeIds.has(member.id);
    const memberQ = messages.find((m) => m.role === 'interviewer' && m.interviewerId === member.id)?.content
      || firstInterviewerMsg
      || t({
        en: 'Did not reach this round before interview ended.',
        'zh-TW': '本輪尚未展開提問，面試已提前結束。',
        'zh-CN': '本轮尚未展开提问，面试已提前结束。',
      });
    const memberA = messages.find((m) => m.role === 'candidate' && m.interviewerId === member.id)?.content
      || (memberSpoke ? firstCandidateMsg : '')
      || t({
        en: '(No response recorded in this round)',
        'zh-TW': '（本輪未作答）',
        'zh-CN': '（本轮未作答）',
      });

    const km = asRecord(raw?.keyMoment);
    const defaultComment = memberSpoke
      ? t({
        en: 'Evaluated based on responses in this round; strengthen structure and measurable impact.',
        'zh-TW': '結合本輪問答表現，建議進一步補充結構化論證與量化結果。',
        'zh-CN': '结合本轮问答表现，建议进一步补充结构化论证与量化结果。',
      })
      : t({
        en: 'Interview ended before reaching this round; no live Q&A took place.',
        'zh-TW': '面試在本輪開始前已結束，暫未進行正式問答評估。',
        'zh-CN': '面试在本轮开始前已结束，暂未进行正式问答评估。',
      });
    const defaultAttitude = !memberSpoke
      ? t({ en: 'Neutral', 'zh-TW': '保留意見', 'zh-CN': '保留意见' })
      : pass
        ? t({ en: 'Recommend', 'zh-TW': '推薦', 'zh-CN': '推荐' })
        : t({ en: 'Not Recommend', 'zh-TW': '不推薦', 'zh-CN': '不推荐' });

    return {
      interviewerId: member.id,
      tags: cleanStringList(raw?.tags, 1, 5, member.archetypeLabel || t({ en: 'Structured', 'zh-TW': '務實型', 'zh-CN': '务实型' }), 80),
      grade: normalizeGrade(raw?.grade, avgScore),
      attitude: cleanStr(raw?.attitude, defaultAttitude, 80),
      comment: cleanStr(raw?.comment, defaultComment, 4_000),
      keyMoment: {
        question: cleanStr(km.question, memberQ, 4_000),
        answer: cleanStr(km.answer, memberA, 4_000),
        note: cleanStr(
          km.note,
          memberSpoke
            ? t({
              en: 'Clarify key trade-offs and measurable outcomes.',
              'zh-TW': '建議補充核心決策邏輯與量化結果。',
              'zh-CN': '建议补充核心决策逻辑与量化结果。',
            })
            : t({
              en: 'Round not reached.',
              'zh-TW': '本輪未進入正式問答。',
              'zh-CN': '本轮未进入正式问答。',
            }),
          800,
        ),
      },
    };
  });

  // 4) Highlights
  const rawHighlights = asRecord(root.highlights);
  const rawMistakes = Array.isArray(rawHighlights.mistakes) ? rawHighlights.mistakes : [];
  const mistakes = rawMistakes
    .slice(0, 2)
    .map((m) => {
      if (typeof m === 'string') {
        const txt = cleanStr(
          m,
          t({
            en: 'Unclear answer structure',
            'zh-TW': '回答缺少結構與量化支撐',
            'zh-CN': '回答缺少结构与量化支撑',
          }),
          200,
        );
        return {
          title: txt,
          scene: txt,
          consequence: t({
            en: 'Reduced confidence in role readiness.',
            'zh-TW': '降低了面試官對職位勝任度的信心。',
            'zh-CN': '降低了面试官对岗位胜任度的信心。',
          }),
          coach: t({
            en: 'Use STAR and cite concrete metrics.',
            'zh-TW': '建議使用 STAR 結構並補充可量化指標。',
            'zh-CN': '建议使用 STAR 结构并补充可量化指标。',
          }),
        };
      }
      const r = asRecord(m);
      return {
        title: cleanStr(r.title, t({ en: 'Key area to improve', 'zh-TW': '核心失分點', 'zh-CN': '核心失分点' }), 200),
        scene: cleanStr(
          r.scene,
          firstCandidateMsg || t({
            en: 'Candidate response during Q&A.',
            'zh-TW': '問答環節中的候選人回覆。',
            'zh-CN': '问答环节中的候选人回复。',
          }),
          4_000,
        ),
        consequence: cleanStr(
          r.consequence,
          t({
            en: 'Left the interviewer wanting clearer evidence.',
            'zh-TW': '未能充分向面試官證明專案深度與職位匹配度。',
            'zh-CN': '未能充分向面试官证明项目深度与岗位匹配度。',
          }),
          4_000,
        ),
        coach: cleanStr(
          r.coach,
          t({
            en: 'Lead with the conclusion, then walk through metrics and trade-offs.',
            'zh-TW': '先給結論，再展開個人職責、關鍵取捨和量化結果。',
            'zh-CN': '先给结论，再展开个人职责、关键取舍和量化结果。',
          }),
          4_000,
        ),
      };
    });
  if (mistakes.length === 0) {
    mistakes.push({
      title: t({
        en: 'Depth & structure need strengthening',
        'zh-TW': '回答深度與結構化表達不足',
        'zh-CN': '回答深度与结构化表达不足',
      }),
      scene: cleanStr(
        firstCandidateMsg,
        t({
          en: 'During the Q&A exchange.',
          'zh-TW': '問答環節中的回覆。',
          'zh-CN': '问答环节中的回复。',
        }),
        4_000,
      ),
      consequence: t({
        en: 'Harder for the panel to verify ownership and technical depth.',
        'zh-TW': '面試官難以快速確認你的個人貢獻與核心能力邊界。',
        'zh-CN': '面试官难以快速确认你的个人贡献与核心能力边界。',
      }),
      coach: t({
        en: 'Prepare 2-3 STAR stories with concrete metrics and clear trade-offs.',
        'zh-TW': '建議提前梳理 2-3 個亮點專案，按「背景-關鍵決策-量化結果」結構作答。',
        'zh-CN': '建议提前梳理 2-3 个高光项目，按「背景-关键决策-量化结果」结构作答。',
      }),
    });
  }

  const rawBest = asRecord(rawHighlights.best);
  const best = {
    title: cleanStr(
      rawBest.title,
      t({
        en: 'Willingness to engage in live Q&A',
        'zh-TW': '積極參與實戰演練',
        'zh-CN': '积极参与实战演练',
      }),
      200,
    ),
    scene: cleanStr(
      rawBest.scene,
      firstCandidateMsg || t({
        en: 'Responded during the live interview session.',
        'zh-TW': '完成了本場模擬面試對話。',
        'zh-CN': '完成了本场模拟面试对话。',
      }),
      4_000,
    ),
    effect: cleanStr(
      rawBest.effect,
      t({
        en: 'Established a clear baseline to iterate on.',
        'zh-TW': '暴露了真實臨場反應，為下一輪針對性提分提供了清晰基線。',
        'zh-CN': '暴露了真实临场反应，为下一轮针对性提分提供了清晰基线。',
      }),
      4_000,
    ),
    coach: cleanStr(
      rawBest.coach,
      t({
        en: 'Build on this baseline by rehearsing concise 90-second structured answers.',
        'zh-TW': '基於本次複盤重點補齊短板，下一場將明顯更從容。',
        'zh-CN': '基于本次复盘重点补齐短板，下一场将明显更从容。',
      }),
      4_000,
    ),
  };

  // 5) Action Plan
  const rawPlan = asRecord(root.actionPlan);
  const actionPlan = {
    immediate: cleanStringList(
      rawPlan.immediate,
      1,
      5,
      t({
        en: 'Rehearse a tight 90-second self-introduction aligned to this JD.',
        'zh-TW': '對照目標職位 JD 重新打磨 90 秒自我介紹與核心專案亮點。',
        'zh-CN': '对照目标岗位 JD 重新打磨 90 秒自我介绍与核心项目亮点。',
      }),
      800,
    ),
    practice: cleanStringList(
      rawPlan.practice,
      1,
      4,
      t({
        en: 'Run one focused mock round targeting your lowest radar dimension.',
        'zh-TW': '針對雷達圖最低的兩項能力各進行 1 輪專項模擬追問練習。',
        'zh-CN': '针对雷达图最低的两项能力各进行 1 轮专项模拟追问练习。',
      }),
      800,
    ),
    reading: cleanStringList(
      rawPlan.reading,
      1,
      4,
      t({
        en: 'Review STAR behavioral frameworks and role-specific case studies.',
        'zh-TW': '複盤目標公司高頻面試真題與 STAR 結構化表達範例。',
        'zh-CN': '复盘目标公司高频面试真题与 STAR 结构化表达范例。',
      }),
      800,
    ),
  };

  // 6) Annotations — clamp / convert 1-based indices cleanly so they never fail validation.
  const maxIdx = Math.max(0, messages.length - 1);
  const rawAnnotations = Array.isArray(root.annotations) ? root.annotations : [];
  const annotations = rawAnnotations
    .slice(0, 8)
    .map((item) => {
      const r = asRecord(item);
      let idx = typeof r.msgIndex === 'number' ? Math.round(r.msgIndex) : Number(r.msgIndex);
      if (!Number.isFinite(idx)) idx = 0;
      if (idx === messages.length && messages.length > 0) idx = messages.length - 1;
      idx = Math.max(0, Math.min(maxIdx, idx));
      return {
        msgIndex: idx,
        label: cleanStr(r.label, t({ en: 'Key Moment', 'zh-TW': '關鍵節點', 'zh-CN': '关键节点' }), 100),
        note: cleanStr(
          r.note,
          t({
            en: 'Review how to tighten structure and impact here.',
            'zh-TW': '此處可進一步優化表達結構並補充具體數據。',
            'zh-CN': '此处可进一步优化表达结构并补充具体数据。',
          }),
          800,
        ),
      };
    });
  if (annotations.length === 0) {
    const firstCandIdx = Math.max(0, messages.findIndex((m) => m.role === 'candidate'));
    annotations.push({
      msgIndex: Math.min(maxIdx, firstCandIdx),
      label: t({ en: 'Key Moment', 'zh-TW': '關鍵回答', 'zh-CN': '关键回答' }),
      note: t({
        en: 'Focus on answering directly with structured evidence.',
        'zh-TW': '建議直奔主題並結合可量化案例展開說明。',
        'zh-CN': '建议直奔主题并结合可量化案例展开说明。',
      }),
    });
  }

  const normalized = {
    verdict,
    committee,
    radar,
    highlights: { mistakes, best },
    actionPlan,
    annotations,
  };
  const checked = reportSchema.safeParse(normalized);
  if (!checked.success) {
    return { ok: false, reason: checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  return { ok: true, data: checked.data };
}
