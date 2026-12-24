// Keyword matching: JD keywords against the resume corpus, with evidence location.
//
// Matching itself lives in `lexicon.ts` (symbol-aware boundaries, synonym groups, version
// tolerance). This module adds the two things the score needs: *where* the keyword was found
// (a skill listed under Skills is weaker evidence than the same skill inside an experience
// bullet), and a weighted coverage figure that treats must-have skills differently from
// nice-to-have ones.

import { maskNonHeldClauses, matchTerm, normalizeKey } from './lexicon';
import { EVIDENCE_SECTIONS, type ResumeCorpus } from './corpus';
import type {
  JdKeyword, KeywordCoverage, KeywordMatch, KeywordReport, KeywordImportance, MatchKind, ResumeSectionKey,
} from './types';

const IMPORTANCE_WEIGHT: Record<KeywordImportance, number> = { must_have: 3, nice_to_have: 1 };
const MATCH_KIND_RANK: Record<MatchKind, number> = { exact: 3, version: 2, alias: 1, none: 0 };

export function matchKeyword(corpus: ResumeCorpus, keyword: JdKeyword): KeywordMatch {
  const masked = corpus.sections.map((section) => ({
    key: section.key,
    text: maskNonHeldClauses(section.text),
  }));
  const hitSections: ResumeSectionKey[] = [];
  let bestKind: MatchKind = 'none';
  let bestText: string | null = null;
  let bestInEvidence = false;

  for (const section of masked) {
    const hit = matchTerm(section.text, keyword.name);
    if (!hit.matched || !hit.matchedText) continue;
    if (!hitSections.includes(section.key)) hitSections.push(section.key);
    const inEvidence = EVIDENCE_SECTIONS.has(section.key);
    const rank = MATCH_KIND_RANK[hit.kind];
    const bestRank = MATCH_KIND_RANK[bestKind];
    if (rank > bestRank || (rank === bestRank && inEvidence && !bestInEvidence)) {
      bestKind = hit.kind;
      bestText = hit.matchedText;
      bestInEvidence = inEvidence;
    }
  }

  if (hitSections.length && bestText) {
    return {
      ...keyword,
      matched: true,
      matchKind: bestKind,
      matchedText: bestText,
      sections: hitSections,
    };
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

function evidenceMultiplier(item: KeywordMatch): number {
  if (!item.matched) return 0;
  const hasEvidence = item.sections.some((section) => EVIDENCE_SECTIONS.has(section));
  const exact = item.matchKind === 'exact' || item.matchKind === 'version';
  if (hasEvidence) return exact ? 1 : 0.92;
  return exact ? 0.68 : 0.62;
}

function qualityWeightedScore(items: readonly KeywordMatch[]): number {
  if (!items.length) return 0;
  let earned = 0;
  let possible = 0;
  items.forEach((item) => {
    const weight = IMPORTANCE_WEIGHT[item.importance] ?? 1;
    possible += weight;
    earned += weight * evidenceMultiplier(item);
  });
  return possible ? Math.max(0, Math.min(100, Math.round((earned / possible) * 100))) : 0;
}

/**
 * 0–100 keyword dimension score: weights must-have vs nice-to-have AND rewards proving skills
 * inside experience/project bullets (`1.00×`) over bare skills-list mentions (`0.68×`), as well
 * as aligning aliases to the JD's exact terminology (`1.00×` vs `0.92×`).
 */
export function keywordScore(report: KeywordReport): number {
  const basis = report.hard.total ? report.hard : report.soft;
  if (!basis.total) return 0;
  const allItems = [...basis.matched, ...basis.missing];
  return qualityWeightedScore(allItems);
}

/** Keywords that hit only the Skills list, never an experience/project bullet. */
export function listedOnlyKeywords(report: KeywordReport): KeywordMatch[] {
  return report.hard.matched.filter((item) => !item.sections.some((section) => EVIDENCE_SECTIONS.has(section)));
}
