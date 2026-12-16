// Impact / quantification analysis: turns experience bullets into "what an ATS and a recruiter
// can actually verify". Deterministic text rules only — the point is to give the rewrite step a
// concrete, checkable target ("this bullet has no number"), not to invent achievements.

import type { ImpactIssue, ImpactIssueKind, ImpactReport } from './types';
import type { ResumeEntry } from './corpus';

// A number only counts as evidence when it carries a unit or counts real things. "PostgreSQL 16"
// is a version, not a result — treating any digit as quantification is how resume advice turns
// into flattery.
const METRIC_COUNT_UNIT = '(?:users?|customers?|clients?|students?|documents?|requests?|records?|tests?|hours?|days?|weeks?|months?|teams?|engineers?|interns?|people|persons?|members?|developers?|tickets?|endpoints?|services?|apis?|microservices?|pipelines?|models?|tables?|queries|jobs?|tasks?|submissions?|listings?|events?|nodes?|servers?|clusters?|projects?|modules?|deployments?|orders?|transactions?|accounts?|campaigns?)\\b';
const METRIC_DIRECT_UNIT = `(?:%|％|k\\b|m\\b|b\\b|x\\b|倍|万|亿|人|项|个|条|次|ms\\b|s\\b|sec(?:onds?)?\\b|min(?:utes?)?\\b|hrs?\\b|gb\\b|mb\\b|tb\\b|qps\\b|rps\\b|rpm\\b|${METRIC_COUNT_UNIT})`;
const METRIC = new RegExp(
  `(?:\\d[\\d.,]*\\+?\\s*-?\\s*${METRIC_DIRECT_UNIT})`
  + `|(?:\\d[\\d.,]*\\+?\\s+(?:[a-z-]+\\s+){1,3}${METRIC_COUNT_UNIT})`
  + `|(?:\\d[\\d.,]*\\+?\\s+(?:[a-z-]+\\s+){0,4}per\\s+(?:second|minute|hour|day|week|month)\\b)`
  + `|\\$\\s*\\d|\\d+\\s*(?:元|美元)`,
  'i',
);

const WEAK_OPENERS = [
  /^(?:responsible\s+for|worked\s+on|helped(?:\s+to)?|assisted(?:\s+(?:in|with))?|participated\s+in|involved\s+in|duties\s+included|tasked\s+with|in\s+charge\s+of|part\s+of\s+the\s+team)/i,
  /^(?:负责|参与|协助|帮助|配合|从事|参加了|担任助理)/,
];

const VAGUE = /\b(?:various|several|many|numerous|multiple|some|a\s+lot\s+of|significantly|substantially|greatly)\b|多个|若干|各种|很多|大量|显著|有效/;
const VAGUE_BUT_QUANTIFIED_ALLOWED = /\d/;
const STRONG_OPENERS = /^(?:built|designed|developed|implemented|led|launched|shipped|reduced|increased|improved|optimized|migrated|automated|scaled|architected|delivered|owned|drove|cut|raised|accelerated|streamlined|rewrote|replaced|introduced|negotiated|mentored|trained|deployed|refactored|tuned|benchmarked|fine-tuned|pretrained|pre-trained|evaluated|modeled|profiled)/i;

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

export function analyzeBullets(entries: readonly ResumeEntry[]): BulletAnalysis[] {
  const result: BulletAnalysis[] = [];
  entries.forEach((entry) => {
    entry.bullets.forEach((bullet) => {
      const text = bullet.trim();
      if (!text || text.length < 8) return;
      const quantified = METRIC.test(text);
      const weakOpener = WEAK_OPENERS.some((pattern) => pattern.test(text));
      const strongOpener = !weakOpener && STRONG_OPENERS.test(text);
      const vague = !VAGUE_BUT_QUANTIFIED_ALLOWED.test(text) && VAGUE.test(text);
      result.push({
        entry: entry.heading || '（未命名条目）',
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

export function analyzeImpact(entries: readonly ResumeEntry[]): ImpactReport {
  const bullets = analyzeBullets(entries);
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
      push(bullet, 'no_metric', '这条要点没有可验证的数字结果，ATS 与人看了都无法判断影响大小');
    }
    if (bullet.weakOpener) {
      push(bullet, 'weak_opener', '以「负责 / 参与 / Responsible for」开头只描述职责，不描述成果');
    }
    if (bullet.vague) {
      push(bullet, 'vague', '用了「多个 / 显著 / various」这类无法核实的程度词');
    }
    if (bullet.tooLong) {
      push(bullet, 'too_long', `一条要点超过 ${TOO_LONG_CHARS} 字符，HR 快速浏览时会丢掉重点`);
    }
    if (bullet.firstVerb && (verbCounts.get(bullet.firstVerb) || 0) > 2) {
      push(bullet, 'repeated_verb', `首词「${bullet.firstVerb}」在本份简历里重复出现 ${verbCounts.get(bullet.firstVerb)} 次，动词太单一`);
    }
  });

  const total = bullets.length;
  const quantified = bullets.filter((bullet) => bullet.quantified).length;
  const strong = bullets.filter((bullet) => bullet.strongOpener).length;
  const vague = bullets.filter((bullet) => bullet.vague).length;
  const score = total
    ? Math.max(0, Math.min(100, Math.round(
      (quantified / total) * 55 + (strong / total) * 30 + (1 - vague / total) * 15,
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
