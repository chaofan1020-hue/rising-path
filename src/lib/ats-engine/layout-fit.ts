// Adaptive page-density planner shared by DOCX (`render.ts`) and server PDF (`pdf-render.ts`).
//
// Solves the classic "1.1-page orphan tail" problem where a resume spills 2–8 lines onto Page 2:
//   * Starts at a comfortable, recruiter-friendly preset (`comfortable`).
//   * When estimated content barely spills over 1 page (or spills a tiny orphan tail onto Page 3),
//     steps cleanly down through progressively tighter but still ATS-legible presets
//     (`compact` → `tight` → `ultra_one_page`, floor 8.4pt body / 0.31" margin) until the orphan
//     page disappears.
//   * Genuine dense 2-page CVs stay balanced 2 pages rather than getting crushed below 8.4pt.

import type { ResumeLang } from './language-guard';
import { resolveOrderedSectionKeys, type OptimizedResumeLike } from './render';

export type DensityTierName = 'comfortable' | 'compact' | 'tight' | 'ultra_one_page';

export interface DensityTier {
  name: DensityTierName;
  marginY: number;        // pt (top & bottom)
  marginX: number;        // pt (left & right)
  namePt: number;
  contactPt: number;
  headingPt: number;
  entryPt: number;
  bodyPt: number;
  subPt: number;
  lineMult: number;
  headingBeforePt: number;
  headingAfterPt: number;
  entryBeforePt: number;
  entryAfterPt: number;
  bulletAfterPt: number;
  paraAfterPt: number;
  bulletIndentPt: number;
}

export const PAGE_WIDTH_PT = 612;  // US Letter 8.5"
export const PAGE_HEIGHT_PT = 792; // US Letter 11"

export const DENSITY_TIERS: readonly DensityTier[] = [
  {
    name: 'comfortable',
    marginY: 36,          // 0.50"
    marginX: 40,          // 0.55"
    namePt: 15.5,
    contactPt: 8.8,
    headingPt: 10.0,
    entryPt: 9.5,
    bodyPt: 9.4,
    subPt: 8.7,
    lineMult: 1.24,
    headingBeforePt: 8.0,
    headingAfterPt: 3.0,
    entryBeforePt: 4.5,
    entryAfterPt: 1.5,
    bulletAfterPt: 1.8,
    paraAfterPt: 2.0,
    bulletIndentPt: 12,
  },
  {
    name: 'compact',
    marginY: 30,          // 0.42"
    marginX: 36,          // 0.50"
    namePt: 14.8,
    contactPt: 8.5,
    headingPt: 9.5,
    entryPt: 9.1,
    bodyPt: 9.0,
    subPt: 8.4,
    lineMult: 1.18,
    headingBeforePt: 6.2,
    headingAfterPt: 2.2,
    entryBeforePt: 3.2,
    entryAfterPt: 1.0,
    bulletAfterPt: 1.2,
    paraAfterPt: 1.4,
    bulletIndentPt: 11,
  },
  {
    name: 'tight',
    marginY: 25,          // 0.35"
    marginX: 32,          // 0.44"
    namePt: 14.0,
    contactPt: 8.2,
    headingPt: 9.1,
    entryPt: 8.8,
    bodyPt: 8.6,
    subPt: 8.1,
    lineMult: 1.14,
    headingBeforePt: 5.0,
    headingAfterPt: 1.8,
    entryBeforePt: 2.5,
    entryAfterPt: 0.8,
    bulletAfterPt: 0.8,
    paraAfterPt: 1.0,
    bulletIndentPt: 10,
  },
  {
    name: 'ultra_one_page',
    marginY: 22,          // 0.31"
    marginX: 29,          // 0.40"
    namePt: 13.5,
    contactPt: 8.0,
    headingPt: 8.8,
    entryPt: 8.5,
    bodyPt: 8.4,
    subPt: 7.9,
    lineMult: 1.10,
    headingBeforePt: 4.0,
    headingAfterPt: 1.4,
    entryBeforePt: 2.0,
    entryAfterPt: 0.6,
    bulletAfterPt: 0.5,
    paraAfterPt: 0.8,
    bulletIndentPt: 10,
  },
];

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/g;

function tidy(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => tidy(item)).filter(Boolean) : [];
}

/** Approximate rendered text width in pt for Calibri / Helvetica / CJK mixed text. */
function approxTextWidthPt(text: string, fontSizePt: number): number {
  const cjkCount = (text.match(CJK_CHAR_RE) || []).length;
  const nonCjkCount = Math.max(0, text.length - cjkCount);
  // CJK glyphs are ~1.02em wide; proportional Latin averages ~0.49em (with word-wrap cushion).
  return (cjkCount * 1.02 + nonCjkCount * 0.50) * fontSizePt;
}

function wrappedLineCount(text: string, fontSizePt: number, maxWidthPt: number): number {
  if (!text.trim()) return 0;
  const width = approxTextWidthPt(text, fontSizePt);
  // Account for word-boundary wrap inefficiency (~8% wider than pure char sum).
  return Math.max(1, Math.ceil((width * 1.08) / Math.max(80, maxWidthPt)));
}

export interface EstimatedLayoutMetrics {
  totalHeightPt: number;
  usablePageHeightPt: number;
  pages: number;
  lastPageFill: number;
}

/**
 * Estimate total vertical height & page count of a structured resume under a given density tier.
 * `wordSafetyFactor` (> 1.0 for DOCX) compensates for Word's slightly taller default font leading
 * across Windows/macOS/WPS so 1-page DOCX targets do not spill 1–2 lines onto Page 2.
 */
export function estimateResumePages(
  data: OptimizedResumeLike,
  lang: ResumeLang,
  tier: DensityTier,
  wordSafetyFactor = 1.06,
): EstimatedLayoutMetrics {
  const contentW = PAGE_WIDTH_PT - tier.marginX * 2;
  const usableH = PAGE_HEIGHT_PT - tier.marginY * 2;
  const bodyLineH = tier.bodyPt * tier.lineMult * wordSafetyFactor;
  const subLineH = tier.subPt * tier.lineMult * wordSafetyFactor;
  const entryLineH = tier.entryPt * tier.lineMult * wordSafetyFactor;
  const headingH = tier.headingBeforePt + tier.headingPt * 1.25 * wordSafetyFactor + 3 + tier.headingAfterPt;

  let h = 0;
  if (tidy(data.name)) {
    h += tier.namePt * 1.25 * wordSafetyFactor + 2.5;
  }
  const c = data.contact || {};
  const meta = [c.email, c.phone, c.location, c.linkedin, c.github, c.website].map(tidy).filter(Boolean).join('  |  ');
  if (meta) {
    h += wrappedLineCount(meta, tier.contactPt, contentW) * (tier.contactPt * 1.28 * wordSafetyFactor) + 4;
  }

  const keys = resolveOrderedSectionKeys(data);
  for (const key of keys) {
    h += headingH;
    if (key === 'summary') {
      h += wrappedLineCount(tidy(data.summary), tier.bodyPt, contentW) * bodyLineH + tier.paraAfterPt;
    } else if (key === 'skills') {
      const groups = (data.skill_groups || []).filter((g) => list(g.items).length > 0);
      if (groups.length) {
        groups.forEach((g) => {
          const line = (tidy(g.category) ? `${tidy(g.category)}: ` : '') + list(g.items).join(', ');
          h += wrappedLineCount(line, tier.bodyPt, contentW) * bodyLineH + tier.paraAfterPt;
        });
      } else {
        h += wrappedLineCount(list(data.skills).join(', '), tier.bodyPt, contentW) * bodyLineH + tier.paraAfterPt;
      }
    } else if (key === 'experience') {
      (data.experience || []).forEach((e) => {
        h += tier.entryBeforePt + entryLineH + tier.entryAfterPt;
        list(e.highlights).forEach((b) => {
          h += wrappedLineCount(b, tier.bodyPt, contentW - tier.bulletIndentPt) * bodyLineH + tier.bulletAfterPt;
        });
      });
    } else if (key === 'projects') {
      (data.projects || []).forEach((p) => {
        h += tier.entryBeforePt + entryLineH + tier.entryAfterPt;
        if (tidy(p.description)) {
          h += wrappedLineCount(tidy(p.description), tier.subPt, contentW) * subLineH + tier.paraAfterPt * 0.7;
        }
        list(p.highlights).forEach((b) => {
          h += wrappedLineCount(b, tier.bodyPt, contentW - tier.bulletIndentPt) * bodyLineH + tier.bulletAfterPt;
        });
      });
    } else if (key === 'education') {
      (data.education || []).forEach((e) => {
        const degMajor = [e.degree, e.major].map(tidy).filter(Boolean).join(lang === 'zh' ? ' · ' : ' in ');
        h += tier.entryBeforePt + entryLineH + tier.entryAfterPt;
        if (degMajor || tidy(e.gpa)) {
          h += subLineH + tier.paraAfterPt * 0.6;
        }
        list(e.details).forEach((d) => {
          h += wrappedLineCount(d, tier.subPt, contentW) * subLineH + tier.paraAfterPt * 0.6;
        });
      });
    } else if (key === 'certifications') {
      list(data.certifications).forEach((item) => {
        h += wrappedLineCount(item, tier.bodyPt, contentW - tier.bulletIndentPt) * bodyLineH + tier.bulletAfterPt;
      });
    } else if (key.startsWith('custom:')) {
      const sec = (data.custom_sections || []).find((s, idx) => (tidy(s.id) || `custom:${idx}`) === key);
      if (!sec) continue;
      list(sec.items).forEach((item) => {
        h += wrappedLineCount(item, tier.bodyPt, contentW - tier.bulletIndentPt) * bodyLineH + tier.bulletAfterPt;
      });
      (sec.entries || []).forEach((en) => {
        if (tidy(en.heading) || tidy(en.subheading) || tidy(en.period)) {
          h += tier.entryBeforePt + entryLineH + tier.entryAfterPt;
        }
        list(en.bullets).forEach((b) => {
          h += wrappedLineCount(b, tier.bodyPt, contentW - tier.bulletIndentPt) * bodyLineH + tier.bulletAfterPt;
        });
      });
    }
  }

  const ratio = h / Math.max(1, usableH);
  const pages = Math.max(1, Math.ceil(ratio));
  const lastPageFill = ratio <= 1 ? ratio : (ratio - Math.floor(ratio) || 1);
  return { totalHeightPt: h, usablePageHeightPt: usableH, pages, lastPageFill };
}

/**
 * Pick the most readable density tier that avoids orphan tail pages:
 *   - Fits comfortably on 1 page → `comfortable`.
 *   - Spills slightly onto Page 2 → step down (`compact` → `tight` → `ultra_one_page`) to land on 1 page.
 *   - Genuine 2+ page CV with an orphan tail page (`lastPageFill <= 0.45`) → step down to drop the tail page.
 */
export function chooseDocxDensityTier(data: OptimizedResumeLike, lang: ResumeLang): DensityTier {
  const base = estimateResumePages(data, lang, DENSITY_TIERS[0], 1.06);
  if (base.pages === 1) return DENSITY_TIERS[0];

  // Attempt to pull a 1.x-page resume cleanly onto 1 page.
  if (base.pages === 2 && base.lastPageFill <= 0.58) {
    for (let i = 1; i < DENSITY_TIERS.length; i += 1) {
      const trial = estimateResumePages(data, lang, DENSITY_TIERS[i], 1.06);
      if (trial.pages === 1) return DENSITY_TIERS[i];
    }
    // Even if slightly over 1 page at Tier 3, prefer `compact` for balanced 2-page readability
    // unless Tier 3 is practically 1 page (within 3% margin).
    const tightest = estimateResumePages(data, lang, DENSITY_TIERS[DENSITY_TIERS.length - 1], 1.06);
    if (tightest.totalHeightPt <= tightest.usablePageHeightPt * 1.03) {
      return DENSITY_TIERS[DENSITY_TIERS.length - 1];
    }
    return DENSITY_TIERS[1];
  }

  // Genuine multi-page resume with a small trailing orphan page (e.g. 2.15 pages -> 2 pages).
  if (base.pages >= 3 && base.lastPageFill <= 0.45) {
    for (let i = 1; i < DENSITY_TIERS.length; i += 1) {
      const trial = estimateResumePages(data, lang, DENSITY_TIERS[i], 1.06);
      if (trial.pages < base.pages) return DENSITY_TIERS[i];
    }
  }

  return DENSITY_TIERS[0];
}
