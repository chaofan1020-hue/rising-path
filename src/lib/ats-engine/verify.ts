// Provenance check for generated rewrites (the "Risk Guard" idea, reimplemented from scratch).
//
// A resume rewrite is only useful if it stays provable: every number must already exist in the
// original resume, every JD skill it claims must be backed by something the candidate wrote, and
// every change must cite the original wording it is based on. Anything that cannot be traced is
// flagged — not deleted. The user sees the flag and decides; the default is simply "not accepted".

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import { matchTerm, normalizeKey, normalizeText } from './lexicon';
import { containsUnexpectedCjk, detectResumeLanguage } from './language-guard';
import { GENERIC_EN } from './tech-lexicon';
import type { JdKeyword } from './types';
import { ATS_ENGINE_VERSION } from './types';

export type FlagKind =
  | 'new_number'
  | 'unsupported_skill'
  | 'empty_evidence'
  | 'unsupported_fact'
  | 'language_mismatch';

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

const WORD_NUMBERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bone\b/i, '1'], [/\btwo\b/i, '2'], [/\bthree\b/i, '3'], [/\bfour\b/i, '4'], [/\bfive\b/i, '5'],
  [/\bsix\b/i, '6'], [/\bseven\b/i, '7'], [/\beight\b/i, '8'], [/\bnine\b/i, '9'], [/\bten\b/i, '10'],
  [/\ba\s+dozen\b/i, '12'], [/半年/, '6'], [/一年/, '1'], [/两年|二年/, '2'], [/三年/, '3'],
];

function numberSet(text: string): Set<string> {
  const known = new Set(numbersOf(text));
  WORD_NUMBERS.forEach(([pattern, digit]) => {
    if (pattern.test(text)) known.add(digit);
  });
  return known;
}

function normalizeForLookup(text: string): string {
  return normalizeText(text).toLowerCase().replace(/[\s\u00a0]+/g, ' ');
}

function contentTokensOf(text: string): string[] {
  const lower = normalizeForLookup(text);
  const latin = (lower.match(/[a-z0-9+#.]{2,}/g) || []).map((t) => t.replace(/[.]+$/, '')).filter((t) => t.length >= 2);
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const cjkBigrams: string[] = [];
  cjkRuns.forEach((run) => {
    if (run.length === 2) {
      cjkBigrams.push(run);
      return;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      cjkBigrams.push(run.slice(i, i + 2));
    }
  });
  return [...latin, ...cjkBigrams];
}

/**
 * Tolerates PDF line-wrap artefacts, bullet symbols, punctuation differences, and `...` ellipses
 * while still rejecting fabricated quotes that do not overlap the original resume.
 */
function evidenceMatchesSource(sourceNormalized: string, evidence: string): boolean {
  if (!sourceNormalized) return true;
  const normEv = normalizeForLookup(evidence);
  if (!normEv) return false;
  if (sourceNormalized.includes(normEv)) return true;

  const clauses = evidence
    .split(/(?:\.{2,}|…|[;；\n])+/)
    .map((part) => normalizeForLookup(part))
    .filter((part) => part.length >= 4);
  if (clauses.length > 1 && clauses.every((clause) => sourceNormalized.includes(clause))) {
    return true;
  }

  const strippedSource = sourceNormalized.replace(/[^\p{L}\p{N}]+/gu, ' ');
  const strippedEv = normEv.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (strippedEv.length >= 4 && strippedSource.includes(strippedEv)) return true;

  const tokens = contentTokensOf(evidence);
  if (!tokens.length) return false;
  const hitCount = tokens.filter((token) => strippedSource.includes(token) || sourceNormalized.includes(token)).length;
  const ratio = hitCount / tokens.length;
  return tokens.length === 1 ? hitCount === 1 : (hitCount >= 2 && ratio >= 0.72);
}

function stemWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/(?:ing|tion|sion|ment|ness|able|ible|ed|es|s)$/i, '')
    .trim();
}

/**
 * A multi-word method/domain phrase (e.g. "distributed training", "paid social", "model evaluation")
 * is grounded when all of its meaningful root words appear in the original resume; single-token
 * tools/languages/credentials still require an exact or synonym-group match via `matchTerm`.
 */
function isSkillGrounded(originalText: string, sourceNormalized: string, name: string, category?: JdKeyword['category']): boolean {
  if (matchTerm(originalText, name).matched) return true;
  const words = normalizeKey(name)
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !GENERIC_EN.has(word));
  const allowPhraseRoots = words.length >= 2 && (category === undefined || category === 'domain' || category === 'method' || category === 'technical');
  if (!allowPhraseRoots) return false;
  return words.every((word) => {
    const stem = stemWord(word);
    return (stem.length >= 4 && sourceNormalized.includes(stem)) || sourceNormalized.includes(word);
  });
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
  const resumeLang = detectResumeLanguage(originalText);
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

    const keywordByKey = new Map(
      jdKeywords.map((keyword) => [normalizeKey(keyword.name), keyword]),
    );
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
      } else if (source && !evidenceMatchesSource(source, evidence)) {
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
    const unsupported = claimed.filter((name) => {
      if (!matchTerm(after, name).matched) return false;
      const meta = keywordByKey.get(normalizeKey(name));
      return !isSkillGrounded(originalText, source, name, meta?.category);
    });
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

    if (resumeLang === 'en' && containsUnexpectedCjk(after, originalText)) {
      flagged.push({
        changeId: change.id,
        kind: 'language_mismatch',
        detail: pickLocale(locale, {
          en: 'Rewrite contains Chinese text that does not appear in the English original resume; left unchecked by default',
          'zh-TW': '改寫內容在英文原履歷中混入了中文文字，預設不勾選',
          'zh-CN': '改写内容在英文原简历中混入了中文文字，默认不勾选',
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
