// Provenance check for generated rewrites (the "Risk Guard" idea, reimplemented from scratch).
//
// A resume rewrite is only useful if it stays provable: every number must already exist in the
// original resume, every JD skill it claims must be backed by something the candidate wrote, and
// every change must cite the original wording it is based on. Anything that cannot be traced is
// flagged — not deleted. The user sees the flag and decides; the default is simply "not accepted".

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import { matchTerm, normalizeText } from './lexicon';
import type { JdKeyword } from './types';
import { ATS_ENGINE_VERSION } from './types';

export type FlagKind = 'new_number' | 'unsupported_skill' | 'empty_evidence' | 'unsupported_fact';

export interface FlaggedChange {
  changeId: string;
  kind: FlagKind;
  detail: string;
}

export interface VerificationResult {
  flaggedCount: number;
  flagged: FlaggedChange[];
  engineVersion: string;
}

export interface VerifiableChange {
  id: string;
  after: string;
  evidence?: string;
  jdKeywords?: string[];
}

const NUMBER = /\d+(?:[.,]\d+)*/g;
const MIN_SUBSTANTIVE = 12;

/**
 * Facts a rewrite must never invent, because being wrong about them is worse than a weak bullet:
 * work authorization and immigration status decide whether an application is even legal to submit.
 * Observed in the wild: the model added "Visa: F-1 OPT/CPT" to a resume that never mentioned it.
 */
const STATUTORY_FACTS: Array<{
  labels: { en: string; 'zh-TW': string; 'zh-CN': string };
  pattern: RegExp;
}> = [
  {
    labels: { en: 'visa / work authorization', 'zh-TW': '簽證 / 工作許可', 'zh-CN': '签证 / 工作许可' },
    pattern: /\b(?:f-?1|j-?1|h-?1-?b|h1b|opt\b|cpt\b|ead\b|tn\s+visa|work\s+authori[sz]ation|authori[sz]ed\s+to\s+work|sponsorship|sponsor\s+visa)\b|签证|工签|工作许可|工作签证/i,
  },
  {
    labels: { en: 'citizenship / residency', 'zh-TW': '身分 / 國籍', 'zh-CN': '身份 / 国籍' },
    pattern: /\b(?:u\.?s\.?\s+citizen|citizenship|permanent\s+resident|green\s+card|lawful\s+permanent\s+resident)\b|绿卡|公民身份|永久居民/i,
  },
  {
    labels: { en: 'security clearance', 'zh-TW': '安全審查', 'zh-CN': '安全审查' },
    pattern: /\b(?:security\s+clearance|ts\/sci|top\s+secret|secret\s+clearance)\b|保密许可|安全审查/i,
  },
];

function numbersOf(text: string): string[] {
  const found = String(text || '').match(NUMBER) || [];
  return found.map((value) => value.replace(/,/g, '').replace(/\.$/, ''));
}

function numberSet(text: string): Set<string> {
  return new Set(numbersOf(text));
}

function normalizeForLookup(text: string): string {
  return normalizeText(text).toLowerCase().replace(/[\s\u00a0]+/g, ' ');
}

/** Numbers in the rewrite that do not appear anywhere in the original resume. */
export function findNewNumbers(originalText: string, after: string): string[] {
  const known = numberSet(originalText);
  const fresh: string[] = [];
  numbersOf(after).forEach((value) => {
    if (known.has(value)) return;
    // "7" and "7.0" are the same claim; "2024" already covers "24" inside a date range.
    const softMatch = [...known].some((knownValue) => knownValue.startsWith(value) || value.startsWith(knownValue));
    if (softMatch) return;
    if (!fresh.includes(value)) fresh.push(value);
  });
  return fresh;
}

export function verifyChanges(
  originalText: string,
  changes: readonly VerifiableChange[],
  jdKeywords: readonly JdKeyword[],
  locale: AppLocale = 'en',
): VerificationResult {
  const source = normalizeForLookup(originalText);
  const flagged: FlaggedChange[] = [];
  const keywordNames = jdKeywords
    .filter((keyword) => keyword.category !== 'soft')
    .map((keyword) => keyword.name);

  changes.forEach((change) => {
    const after = String(change.after || '').trim();
    if (!after) return;

    const fresh = findNewNumbers(originalText, after);
    if (fresh.length) {
      const shown = fresh.slice(0, 3).join(locale === 'en' ? ', ' : '、');
      flagged.push({
        changeId: change.id,
        kind: 'new_number',
        detail: pickLocale(locale, {
          en: `"${shown}" was not found in the original resume; left unchecked by default`,
          'zh-TW': `「${shown}」在原履歷裡找不到出處，預設不勾選`,
          'zh-CN': `“${shown}”在原简历里找不到出处，默认不勾选`,
        }),
      });
    }

    const evidence = String(change.evidence || '').trim();
    if (after.length >= MIN_SUBSTANTIVE) {
      if (!evidence) {
        flagged.push({
          changeId: change.id,
          kind: 'empty_evidence',
          detail: pickLocale(locale, {
            en: 'This rewrite does not cite supporting text from the original resume; please verify manually',
            'zh-TW': '這條改寫沒有給出原履歷依據，需人工確認',
            'zh-CN': '这条改写没有给出原简历依据，需人工确认',
          }),
        });
      } else if (source && !source.includes(normalizeForLookup(evidence))) {
        flagged.push({
          changeId: change.id,
          kind: 'empty_evidence',
          detail: pickLocale(locale, {
            en: 'Cited evidence was not found verbatim in the original resume; please verify manually',
            'zh-TW': '給出的依據在原履歷中找不到原文，需人工確認',
            'zh-CN': '给出的依据在原简历中找不到原文，需人工确认',
          }),
        });
      }
    }

    const claimed = Array.isArray(change.jdKeywords) && change.jdKeywords.length
      ? change.jdKeywords
      : keywordNames.filter((name) => matchTerm(after, name).matched);
    const unsupported = claimed.filter((name) => (
      matchTerm(after, name).matched && !matchTerm(originalText, name).matched
    ));
    if (unsupported.length) {
      const shown = unsupported.slice(0, 4).join(locale === 'en' ? ', ' : '、');
      flagged.push({
        changeId: change.id,
        kind: 'unsupported_skill',
        detail: pickLocale(locale, {
          en: `Rewrite introduces skills not backed by the original resume: ${shown}`,
          'zh-TW': `改寫引入了原履歷沒有依據的技能：${shown}`,
          'zh-CN': `改写引入了原简历没有依据的技能：${shown}`,
        }),
      });
    }

    const inventedFacts = STATUTORY_FACTS.filter((fact) => (
      fact.pattern.test(after) && !fact.pattern.test(originalText)
    ));
    if (inventedFacts.length) {
      const shown = inventedFacts.map((fact) => pickLocale(locale, fact.labels)).join(locale === 'en' ? ', ' : '、');
      flagged.push({
        changeId: change.id,
        kind: 'unsupported_fact',
        detail: pickLocale(locale, {
          en: `Rewrite adds ${shown} not present in the original resume; confirm this personally before accepting`,
          'zh-TW': `改寫為候選人加了原履歷沒有的${shown}，這類事實必須本人確認`,
          'zh-CN': `改写给候选人加了原简历没有的${shown}，这类事实必须本人确认`,
        }),
      });
    }
  });

  return {
    flaggedCount: flagged.length,
    flagged,
    engineVersion: ATS_ENGINE_VERSION,
  };
}

/** Change ids whose default state should be "not accepted". */
export function flaggedChangeIds(result: VerificationResult): Set<string> {
  return new Set(result.flagged.map((item) => item.changeId));
}
