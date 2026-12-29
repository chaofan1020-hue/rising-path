// Impact / quantification analysis: turns experience bullets into "what an ATS and a recruiter
// can actually verify". Deterministic text rules only — the point is to give the rewrite step a
// concrete, checkable target ("this bullet has no number"), not to invent achievements.

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { ImpactIssue, ImpactIssueKind, ImpactReport } from './types';
import type { ResumeEntry } from './corpus';

// A number only counts as evidence when it carries a unit or counts real things. "PostgreSQL 16"
// is a version, not a result — treating any digit as quantification is how resume advice turns
// into flattery.
const METRIC_COUNT_UNIT = '(?:users?|customers?|clients?|students?|documents?|requests?|records?|tests?|hours?|days?|weeks?|months?|years?|teams?|engineers?|interns?|people|persons?|members?|developers?|tickets?|endpoints?|services?|apis?|microservices?|pipelines?|models?|tables?|queries|jobs?|tasks?|submissions?|listings?|events?|nodes?|servers?|clusters?|projects?|modules?|deployments?|orders?|transactions?|accounts?|campaigns?|reports?|dashboards?|features?|components?|bugs?|issues?|papers?|datasets?|experiments?|metrics?|regions?|countries|markets?|partners?|vendors?|channels?|slides?|pages?)\\b';
const METRIC_DIRECT_UNIT = `(?:%|％|k\\b|m\\b|b\\b|x\\b|倍|万|亿|人|项|个|条|次|笔|单|家|份|篇|套|名|ms\\b|s\\b|sec(?:onds?)?\\b|min(?:utes?)?\\b|hrs?\\b|gb\\b|mb\\b|tb\\b|qps\\b|rps\\b|rpm\\b|${METRIC_COUNT_UNIT})`;
const METRIC = new RegExp(
  `(?:\\d[\\d.,]*\\+?\\s*-?\\s*${METRIC_DIRECT_UNIT})`
  + `|(?:\\d[\\d.,]*\\+?\\s+(?:[a-z-]+\\s+){1,3}${METRIC_COUNT_UNIT})`
  + `|(?:\\d[\\d.,]*\\+?\\s+(?:[a-z-]+\\s+){0,4}per\\s+(?:second|minute|hour|day|week|month|year)\\b)`
  + `|(?:[$€£¥]\\s*\\d|\\d+\\s*(?:元|美元|万元|亿元|USD|EUR|GBP|CAD|SGD|HKD|AUD|RMB|CNY)\\b)`
  + `|(?:\\btop\\s+\\d+(?:\\.\\d+)?%)`,
  'i',
);

const WEAK_OPENERS = [
  /^(?:responsible\s+for|worked\s+on|helped(?:\s+to)?|assisted(?:\s+(?:in|with))?|participated\s+in|involved\s+in|duties\s+included|tasked\s+with|in\s+charge\s+of|part\s+of\s+the\s+team)/i,
  /^(?:负责|参与|协助|帮助|配合|从事|参加了|担任助理)/,
];

const VAGUE = /\b(?:various|several|many|numerous|multiple|some|a\s+lot\s+of|significantly|substantially|greatly)\b|多个|若干|各种|很多|大量|显著|有效/;
const VAGUE_BUT_QUANTIFIED_ALLOWED = /\d/;
const STRONG_OPENERS = /^(?:(?:built|designed|developed|implemented|led|launched|shipped|reduced|increased|improved|optimized|migrated|automated|scaled|architected|delivered|owned|drove|cut|raised|accelerated|streamlined|rewrote|replaced|introduced|negotiated|mentored|trained|deployed|refactored|tuned|benchmarked|fine-tuned|pretrained|pre-trained|evaluated|modeled|profiled|engineered|spearheaded|established|consolidated|orchestrated|analyzed|authored|collaborated|compiled|conducted|configured|coordinated|crafted|created|debugged|directed|drafted|enabled|enhanced|executed|expanded|expedited|facilitated|forecasted|formulated|generated|identified|initiated|integrated|investigated|maintained|managed|mapped|modernized|monitored|navigated|organized|partnered|pioneered|planned|prepared|presented|prioritized|produced|programmed|published|quantified|reconciled|redesigned|remediated|researched|resolved|restructured|revamped|reviewed|secured|selected|shaped|simplified|solved|standardized|strengthened|structured|supervised|supported|synthesized|tested|tracked|transformed|troubleshot|unified|upgraded|validated|verified|visualized)\b|(?:主导|设计|构建|搭建|开发|实现|重构|优化|提升|降低|缩短|缩减|落地|交付|推进|攻克|独立开发|独立完成|独立负责|自动化|迁移|部署|训练|微调|研发|打造|建立|制定|统筹|推动|突破|撰写|分析|策划|运营|完成|执行|验证|测试|调研|梳理|升级|整合|规划|管理|发起|创建|编写|调试|排查|监控|维护|评估|预测|建模|提炼|赋能|保障))/i;

const MAX_ISSUES = 12;
const TOO_LONG_CHARS = 240;

export interface BulletAnalysis {
  entry: string;
  section: 'experience' | 'projects';
  text: string;
  quantified: boolean;
  strongOpener: boolean;
  weakOpener: boolean;
  vague: boolean;
  tooLong: boolean;
  firstVerb: string;
}

function firstToken(text: string): string {
  const match = text.trim().match(/^[A-Za-z\u4e00-\u9fa5]+/);
  return match ? match[0].toLowerCase() : '';
}

export function analyzeBullets(
  entries: readonly ResumeEntry[],
  locale: AppLocale = 'en',
): BulletAnalysis[] {
  const result: BulletAnalysis[] = [];
  const untitled = pickLocale(locale, {
    en: '(Untitled entry)',
    'zh-TW': '（未命名條目）',
    'zh-CN': '（未命名条目）',
  });
  entries.forEach((entry) => {
    entry.bullets.forEach((bullet) => {
      const text = bullet.trim();
      if (!text || text.length < 8) return;
      const quantified = METRIC.test(text);
      const weakOpener = WEAK_OPENERS.some((pattern) => pattern.test(text));
      const strongOpener = !weakOpener && STRONG_OPENERS.test(text);
      const vague = !VAGUE_BUT_QUANTIFIED_ALLOWED.test(text) && VAGUE.test(text);
      result.push({
        entry: entry.heading || untitled,
        section: entry.section,
        text,
        quantified,
        strongOpener,
        weakOpener,
        vague,
        tooLong: text.length > TOO_LONG_CHARS,
        firstVerb: firstToken(text),
      });
    });
  });
  return result;
}

function pct(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export interface AnalyzeImpactOptions {
  /**
   * When scoring an optimized rewrite against an original resume, cap the quantification
   * denominator at `min(afterBullets, baselineBulletCount)` so splitting or expanding bullets
   * truthfully (without fabricating numbers) never penalises the quantification ratio.
   */
  baselineBulletCount?: number;
}

export function analyzeImpact(
  entries: readonly ResumeEntry[],
  locale: AppLocale = 'en',
  options?: AnalyzeImpactOptions,
): ImpactReport {
  const bullets = analyzeBullets(entries, locale);
  const issues: ImpactIssue[] = [];
  const verbCounts = new Map<string, number>();
  bullets.forEach((bullet) => {
    if (bullet.firstVerb) verbCounts.set(bullet.firstVerb, (verbCounts.get(bullet.firstVerb) || 0) + 1);
  });

  const push = (bullet: BulletAnalysis, kind: ImpactIssueKind, note: string) => {
    if (issues.length >= MAX_ISSUES) return;
    issues.push({
      id: `impact-${issues.length + 1}`,
      section: bullet.section,
      entry: bullet.entry,
      text: bullet.text,
      kind,
      note,
    });
  };

  bullets.forEach((bullet) => {
    if (!bullet.quantified) {
      push(bullet, 'no_metric', pickLocale(locale, {
        en: 'This bullet has no verifiable numeric outcome, making impact hard for both ATS and recruiters to gauge',
        'zh-TW': '這條要點沒有可驗證的數字結果，ATS 與面試官都無法判斷影響大小',
        'zh-CN': '这条要点没有可验证的数字结果，ATS 与人看了都无法判断影响大小',
      }));
    }
    if (bullet.weakOpener) {
      push(bullet, 'weak_opener', pickLocale(locale, {
        en: 'Opening with "Responsible for / Helped / Worked on" describes duties rather than results',
        'zh-TW': '以「負責 / 參與 / Responsible for」開頭只描述職責，不描述成果',
        'zh-CN': '以「负责 / 参与 / Responsible for」开头只描述职责，不描述成果',
      }));
    }
    if (bullet.vague) {
      push(bullet, 'vague', pickLocale(locale, {
        en: 'Uses unverified vague qualifiers like "various", "several", or "significantly"',
        'zh-TW': '用了「多個 / 顯著 / various」這類無法核實的程度詞',
        'zh-CN': '用了「多个 / 显著 / various」这类无法核实的程度词',
      }));
    }
    if (bullet.tooLong) {
      push(bullet, 'too_long', pickLocale(locale, {
        en: `Exceeds ${TOO_LONG_CHARS} characters; recruiters skimming quickly may miss the key point`,
        'zh-TW': `一條要點超過 ${TOO_LONG_CHARS} 字元，HR 快速瀏覽時會漏掉重點`,
        'zh-CN': `一条要点超过 ${TOO_LONG_CHARS} 字符，HR 快速浏览时会丢掉重点`,
      }));
    }
    if (bullet.firstVerb && (verbCounts.get(bullet.firstVerb) || 0) > 2) {
      const count = verbCounts.get(bullet.firstVerb);
      push(bullet, 'repeated_verb', pickLocale(locale, {
        en: `The opening verb "${bullet.firstVerb}" is repeated ${count} times across this resume`,
        'zh-TW': `首詞「${bullet.firstVerb}」在本份履歷裡重複出現 ${count} 次，動詞太單一`,
        'zh-CN': `首词「${bullet.firstVerb}」在本份简历里重复出现 ${count} 次，动词太单一`,
      }));
    }
  });

  const total = bullets.length;
  const quantified = bullets.filter((bullet) => bullet.quantified).length;
  const strong = bullets.filter((bullet) => bullet.strongOpener).length;
  const weak = bullets.filter((bullet) => bullet.weakOpener).length;
  const vague = bullets.filter((bullet) => bullet.vague).length;
  const baseline = options?.baselineBulletCount && options.baselineBulletCount > 0
    ? Math.min(total, options.baselineBulletCount)
    : total;
  const quantRatio = baseline ? Math.min(1, quantified / baseline) : 0;
  const score = total
    ? Math.max(0, Math.min(100, Math.round(
      quantRatio * 55 + (strong / total) * 20 + (1 - weak / total) * 10 + (1 - vague / total) * 15,
    )))
    : 0;

  return {
    score: total ? score : 0,
    bulletCount: total,
    quantifiedCount: quantified,
    strongOpenerCount: strong,
    issues,
  };
}

export function quantifiedRatio(report: ImpactReport): number {
  return pct(report.quantifiedCount, report.bulletCount);
}
