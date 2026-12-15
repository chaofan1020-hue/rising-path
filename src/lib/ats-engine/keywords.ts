// Keyword matching: JD keywords against the resume corpus, with evidence location.
//
// Matching itself lives in `lexicon.ts` (symbol-aware boundaries, synonym groups, version
// tolerance). This module adds the two things the score needs: *where* the keyword was found
// (a skill listed under Skills is weaker evidence than the same skill inside an experience
// bullet), and a weighted coverage figure that treats must-have skills differently from
// nice-to-have ones.

import { maskNonHeldClauses, matchTerm, normalizeKey } from './lexicon';
import type { ResumeCorpus } from './corpus';
import type {
  JdKeyword, KeywordCoverage, KeywordMatch, KeywordReport, KeywordImportance, ResumeSectionKey,
} from './types';

const IMPORTANCE_WEIGHT: Record<KeywordImportance, number> = { must_have: 3, nice_to_have: 1 };

function sectionsOf(
  sections: ReadonlyArray<{ key: ResumeSectionKey; text: string }>,
  matchedText: string,
): ResumeSectionKey[] {
  const needle = matchedText.trim().toLowerCase();
  if (!needle) return [];
  const seen = new Set<ResumeSectionKey>();
  sections.forEach((section) => {
    if (section.text.toLowerCase().includes(needle)) seen.add(section.key);
  });
  return [...seen];
}

export function matchKeyword(corpus: ResumeCorpus, keyword: JdKeyword): KeywordMatch {
  const masked = corpus.sections.map((section) => ({
    key: section.key,
    text: maskNonHeldClauses(section.text),
  }));
  for (const section of masked) {
    const hit = matchTerm(section.text, keyword.name);
    if (hit.matched && hit.matchedText) {
      const sections = sectionsOf(masked, hit.matchedText);
      return {
        ...keyword,
        matched: true,
        matchKind: hit.kind,
        matchedText: hit.matchedText,
        sections: sections.length ? sections : [section.key],
      };
    }
  }
  return {
    ...keyword,
    matched: false,
    matchKind: 'none',
    matchedText: null,
    sections: [],
  };
}

function buildCoverage(items: KeywordMatch[]): KeywordCoverage {
  const matched = items.filter((item) => item.matched);
  return {
    total: items.length,
    matchedCount: matched.length,
    missingCount: items.length - matched.length,
    matched,
    missing: items.filter((item) => !item.matched),
  };
}

function weightedCoverage(items: KeywordMatch[]): number {
  if (!items.length) return 0;
  let earned = 0;
  let possible = 0;
  items.forEach((item) => {
    const weight = IMPORTANCE_WEIGHT[item.importance] ?? 1;
    possible += weight;
    if (item.matched) earned += weight;
  });
  return possible ? Math.round((earned / possible) * 1000) / 10 : 0;
}

export function matchKeywords(corpus: ResumeCorpus, keywords: readonly JdKeyword[]): KeywordReport {
  const seen = new Set<string>();
  const unique: JdKeyword[] = [];
  keywords.forEach((keyword) => {
    const key = normalizeKey(keyword.name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    unique.push(keyword);
  });

  const matches = unique.map((keyword) => matchKeyword(corpus, keyword));
  const hardMatches = matches.filter((item) => item.category !== 'soft');
  const softMatches = matches.filter((item) => item.category === 'soft');
  const hard = buildCoverage(hardMatches);
  const soft = buildCoverage(softMatches);
  // The keyword dimension scores hard skills only — soft skills are reported so the UI can show
  // them, but "communication" must not dilute a technical coverage figure.
  const coverage = hard.total ? weightedCoverage(hardMatches) : weightedCoverage(softMatches);
  return { hard, soft, coverage };
}

/** 0–100 keyword dimension score: the weighted hard-skill coverage, straight, no curve. */
export function keywordScore(report: KeywordReport): number {
  const basis = report.hard.total ? report.hard : report.soft;
  if (!basis.total) return 0;
  return Math.max(0, Math.min(100, Math.round(report.hard.total ? report.coverage : weightedCoverage(basis.matched))));
}

/** Keywords that hit only the Skills list, never an experience/project bullet. */
export function listedOnlyKeywords(report: KeywordReport): KeywordMatch[] {
  const evidence: ReadonlyArray<ResumeSectionKey> = ['experience', 'projects'];
  return report.hard.matched.filter((item) => !item.sections.some((section) => evidence.includes(section)));
}
