// Server-side single-column, text-layer ATS PDF renderer powered by jsPDF.
//
// Produces a crisp, recruiter-grade PDF mirroring `render.ts` with exact multi-pass page-fit:
//   * True selectable text layer (zero rasterization, zero tables, single column) so exported
//     PDFs pass `analyzeFormat` (`text_extractable=pass`, `layout_columns=pass`).
//   * Strictly follows the resume's own language (`en` vs `zh`), original `section_order`,
//     original `section_titles`, `skill_groups`, `custom_sections`, `education[].details`,
//     and `has_original_summary`.
//   * Automatic anti-orphan page fit: measures actual rendered `doc.getNumberOfPages()` and
//     trailing page fill across `DENSITY_TIERS` (`comfortable` → `compact` → `tight` →
//     `ultra_one_page`) so a 1.1–1.4 page resume lands cleanly on 1 full balanced page instead
//     of leaving 2–6 orphan lines on Page 2.
//   * For English resumes (zero CJK), uses built-in Helvetica (zero external font overhead).
//   * For Chinese resumes (CJK present), embeds a host TTF CJK font when available; otherwise
//     returns `{ ok: false }` so the route triggers a clean fallback.

import { existsSync, readFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import {
  detectResumeDataLanguage,
  resolveResumeSectionHeading,
  sanitizeResumeForLanguage,
  type ResumeLang,
} from './language-guard';
import {
  DENSITY_TIERS,
  type DensityTier,
} from './layout-fit';
import {
  resolveOrderedSectionKeys,
  type CustomSectionLike,
  type OptimizedResumeLike,
} from './render';

const CJK_ANY_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

const CJK_FONT_CANDIDATES = [
  process.env.ATS_PDF_CJK_FONT_PATH || '',
  '/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttf',
  '/usr/share/fonts/truetype/arphic/uming.ttf',
  '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
  'C:\\Windows\\Fonts\\simhei.ttf',
  'C:\\Windows\\Fonts\\simfang.ttf',
].filter(Boolean);

let cachedCjkFontBase64: string | null | undefined;

function loadCjkFontBase64(): string | null {
  if (cachedCjkFontBase64 !== undefined) return cachedCjkFontBase64;
  for (const fontPath of CJK_FONT_CANDIDATES) {
    try {
      if (!existsSync(fontPath)) continue;
      const bytes = readFileSync(fontPath);
      if (bytes.length < 4 || bytes.length > 18 * 1024 * 1024) continue;
      const sig = bytes.readUInt32BE(0);
      if (sig !== 0x00010000 && sig !== 0x74727565) continue;
      cachedCjkFontBase64 = bytes.toString('base64');
      return cachedCjkFontBase64;
    } catch {
      // Try next candidate
    }
  }
  cachedCjkFontBase64 = null;
  return null;
}

function tidy(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => tidy(item)).filter(Boolean) : [];
}

/** Map Unicode glyphs outside standard WinAnsi so Helvetica PDFs never emit tofu boxes. */
function pdfSafeLatin(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u25aa\u25ab\u25cf\u25e6\u2023\u2022]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\x20-\x7e\u00a1-\u00ff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function customSectionByKey(data: OptimizedResumeLike, key: string): CustomSectionLike | null {
  return (data.custom_sections || []).find((sec, idx) => (tidy(sec.id) || `custom:${idx}`) === key) || null;
}

function sectionTitleFor(data: OptimizedResumeLike, key: string, lang: ResumeLang): string {
  if (key.startsWith('custom:')) {
    const sec = customSectionByKey(data, key);
    return tidy(sec?.title) || tidy(data.section_titles?.[key]) || (lang === 'zh' ? '其他经历' : 'Additional');
  }
  return resolveResumeSectionHeading(key, lang, data.section_titles);
}

function hasAnyCjk(data: OptimizedResumeLike): boolean {
  return CJK_ANY_RE.test(JSON.stringify(data));
}

export type PdfRenderResult =
  | { ok: true; buffer: Buffer; pages: number; density: DensityTier['name'] }
  | { ok: false; reason: 'cjk_font_unavailable' };

interface RenderedPass {
  doc: jsPDF;
  pages: number;
  lastPageFill: number;
  tier: DensityTier;
}

function renderPdfPass(
  data: OptimizedResumeLike,
  lang: ResumeLang,
  tier: DensityTier,
  cjkFontB64: string | null,
): RenderedPass {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter', // 612 x 792 pt
    compress: true,
  });

  let fontFamily = 'helvetica';
  if (cjkFontB64) {
    doc.addFileToVFS('LiorvixCJK.ttf', cjkFontB64);
    doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'normal');
    doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'bold');
    doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'italic');
    fontFamily = 'LiorvixCJK';
  }

  const fmt = (value: string) => (fontFamily === 'helvetica' ? pdfSafeLatin(value) : value.trim());

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = tier.marginX;
  const marginY = tier.marginY;
  const contentWidth = pageWidth - marginX * 2;
  const usableHeight = pageHeight - marginY * 2;
  let y = marginY + tier.namePt * 0.7;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - marginY) {
      doc.addPage();
      y = marginY + tier.bodyPt;
    }
  };

  const setFont = (style: 'normal' | 'bold' | 'italic', size: number, rgb: [number, number, number] = [17, 24, 39]) => {
    doc.setFont(fontFamily, style);
    doc.setFontSize(size);
    doc.setTextColor(rgb[0], rgb[1], rgb[2]);
  };

  const drawSectionHeading = (title: string) => {
    const label = fmt(lang === 'en' ? title.toUpperCase() : title);
    ensureSpace(tier.headingBeforePt + tier.headingPt * 2.4 + tier.entryPt * 1.4);
    y += tier.headingBeforePt;
    setFont('bold', tier.headingPt, [17, 24, 39]);
    doc.text(label, marginX, y);
    y += 3;
    doc.setDrawColor(31, 41, 55);
    doc.setLineWidth(0.6);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += tier.headingAfterPt + tier.bodyPt * 0.9;
  };

  const drawSplitRow = (leftBold: string, leftSub: string, rightMuted: string) => {
    const lb = fmt(leftBold);
    const ls = fmt(leftSub);
    const rm = fmt(rightMuted);
    if (!lb && !ls && !rm) return;
    const lineH = tier.entryPt * tier.lineMult;
    ensureSpace(tier.entryBeforePt + lineH * 1.6);
    y += tier.entryBeforePt;
    setFont('normal', tier.subPt, [75, 85, 99]);
    const rightWidth = rm ? doc.getTextWidth(rm) + 10 : 0;
    const maxLeftWidth = Math.max(160, contentWidth - rightWidth);

    const combinedLeft = ls ? (lb ? `${lb} - ${ls}` : ls) : lb;
    setFont('bold', tier.entryPt, [17, 24, 39]);
    const wrappedLeft = doc.splitTextToSize(combinedLeft, maxLeftWidth) as string[];
    doc.text(wrappedLeft[0] || '', marginX, y);
    if (rm) {
      setFont('normal', tier.subPt, [75, 85, 99]);
      doc.text(rm, pageWidth - marginX, y, { align: 'right' });
    }
    y += lineH;
    if (wrappedLeft.length > 1) {
      setFont('bold', tier.entryPt, [17, 24, 39]);
      for (let i = 1; i < wrappedLeft.length; i += 1) {
        ensureSpace(lineH);
        doc.text(wrappedLeft[i], marginX, y);
        y += lineH;
      }
    }
    y += tier.entryAfterPt;
  };

  const drawSubRow = (leftText: string, rightText: string) => {
    const lt = fmt(leftText);
    const rt = fmt(rightText);
    if (!lt && !rt) return;
    const lineH = tier.subPt * tier.lineMult;
    ensureSpace(lineH);
    setFont(fontFamily === 'helvetica' ? 'italic' : 'normal', tier.subPt, [75, 85, 99]);
    if (lt) doc.text(lt, marginX, y);
    if (rt) doc.text(rt, pageWidth - marginX, y, { align: 'right' });
    y += lineH + tier.paraAfterPt * 0.5;
  };

  const drawParagraph = (text: string, opts: { size?: number; rgb?: [number, number, number]; indent?: number } = {}) => {
    const clean = fmt(text);
    if (!clean) return;
    const size = opts.size ?? tier.bodyPt;
    const indent = opts.indent ?? 0;
    const lineHeight = size * tier.lineMult;
    setFont('normal', size, opts.rgb ?? [17, 24, 39]);
    const lines = doc.splitTextToSize(clean, contentWidth - indent) as string[];
    for (const ln of lines) {
      ensureSpace(lineHeight);
      doc.text(ln, marginX + indent, y);
      y += lineHeight;
    }
    y += tier.paraAfterPt;
  };

  const drawBullet = (text: string) => {
    const clean = fmt(text);
    if (!clean) return;
    const size = tier.bodyPt;
    const indent = tier.bulletIndentPt;
    const lineHeight = size * tier.lineMult;
    setFont('normal', size, [17, 24, 39]);
    const lines = doc.splitTextToSize(clean, contentWidth - indent) as string[];
    lines.forEach((ln, idx) => {
      ensureSpace(lineHeight);
      if (idx === 0) doc.text('-', marginX + 2, y);
      doc.text(ln, marginX + indent, y);
      y += lineHeight;
    });
    y += tier.bulletAfterPt;
  };

  const drawLabeledLine = (label: string, value: string) => {
    const cleanLabel = fmt(label);
    const cleanVal = fmt(value);
    if (!cleanVal) return;
    if (!cleanLabel) {
      drawParagraph(cleanVal);
      return;
    }
    const sep = lang === 'zh' ? '：' : ': ';
    const prefix = `${cleanLabel}${sep}`;
    const size = tier.bodyPt;
    const lineHeight = size * tier.lineMult;
    setFont('bold', size, [17, 24, 39]);
    const prefixW = doc.getTextWidth(prefix);
    setFont('normal', size, [17, 24, 39]);
    const fullLines = doc.splitTextToSize(`${prefix}${cleanVal}`, contentWidth) as string[];
    fullLines.forEach((ln, idx) => {
      ensureSpace(lineHeight);
      if (idx === 0 && ln.startsWith(prefix)) {
        setFont('bold', size, [17, 24, 39]);
        doc.text(prefix, marginX, y);
        setFont('normal', size, [17, 24, 39]);
        doc.text(ln.slice(prefix.length), marginX + prefixW, y);
      } else {
        setFont('normal', size, [17, 24, 39]);
        doc.text(ln, marginX, y);
      }
      y += lineHeight;
    });
    y += tier.paraAfterPt;
  };

  // Header: Name + single-line contact strip
  const name = fmt(tidy(data.name));
  if (name) {
    setFont('bold', tier.namePt, [17, 24, 39]);
    doc.text(name, pageWidth / 2, y, { align: 'center' });
    y += tier.namePt * 0.92;
  }
  const contact = data.contact || {};
  const meta = [
    contact.email,
    contact.phone,
    contact.location,
    contact.linkedin,
    contact.github,
    contact.website,
  ].map(tidy).filter(Boolean).map(fmt).filter(Boolean);
  if (meta.length) {
    setFont('normal', tier.contactPt, [75, 85, 99]);
    const contactLines = doc.splitTextToSize(meta.join('  |  '), contentWidth) as string[];
    const contactLineH = tier.contactPt * 1.24;
    contactLines.forEach((ln) => {
      doc.text(ln, pageWidth / 2, y, { align: 'center' });
      y += contactLineH;
    });
    y += 1.5;
  }

  const keys = resolveOrderedSectionKeys(data);
  for (const key of keys) {
    const title = sectionTitleFor(data, key, lang);

    if (key === 'summary') {
      drawSectionHeading(title);
      drawParagraph(tidy(data.summary));
      continue;
    }

    if (key === 'skills') {
      drawSectionHeading(title);
      const groups = (data.skill_groups || []).filter((g) => list(g.items).length > 0);
      if (groups.length) {
        groups.forEach((group) => drawLabeledLine(tidy(group.category), list(group.items).join(', ')));
      } else {
        drawParagraph(list(data.skills).join(', '));
      }
      continue;
    }

    if (key === 'experience') {
      drawSectionHeading(title);
      (data.experience || []).forEach((entry) => {
        const company = tidy(entry.company);
        const role = tidy(entry.title);
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        drawSplitRow(company || role, company ? role : '', rightMeta);
        list(entry.highlights).forEach((h) => drawBullet(h));
      });
      continue;
    }

    if (key === 'projects') {
      drawSectionHeading(title);
      (data.projects || []).forEach((entry) => {
        drawSplitRow(tidy(entry.name), tidy(entry.role), tidy(entry.period));
        if (tidy(entry.description)) {
          drawParagraph(tidy(entry.description), { size: tier.subPt, rgb: [75, 85, 99] });
        }
        list(entry.highlights).forEach((h) => drawBullet(h));
      });
      continue;
    }

    if (key === 'education') {
      drawSectionHeading(title);
      (data.education || []).forEach((entry) => {
        const school = tidy(entry.school);
        const degMajor = [entry.degree, entry.major].map(tidy).filter(Boolean).join(lang === 'zh' ? ' · ' : ' in ');
        const gpa = tidy(entry.gpa);
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        drawSplitRow(school || degMajor, '', rightMeta);
        const subLeft = [school ? degMajor : '', gpa ? `GPA: ${gpa}` : ''].filter(Boolean).join('  |  ');
        if (subLeft) drawSubRow(subLeft, '');
        list(entry.details).forEach((d) => drawParagraph(d, { size: tier.subPt, rgb: [75, 85, 99] }));
      });
      continue;
    }

    if (key === 'certifications') {
      drawSectionHeading(title);
      list(data.certifications).forEach((item) => drawBullet(item));
      continue;
    }

    if (key.startsWith('custom:')) {
      const sec = customSectionByKey(data, key);
      if (!sec) continue;
      drawSectionHeading(title);
      list(sec.items).forEach((item) => drawBullet(item));
      (sec.entries || []).forEach((entry) => {
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        drawSplitRow(tidy(entry.heading), tidy(entry.subheading), rightMeta);
        list(entry.bullets).forEach((b) => drawBullet(b));
      });
    }
  }

  const pages = doc.getNumberOfPages();
  const lastPageFill = Math.max(0, Math.min(1, (y - marginY) / Math.max(1, usableHeight)));
  return { doc, pages, lastPageFill, tier };
}

/** Render an ATS-clean, single-column text-layer PDF with automatic anti-orphan 1-page fit. */
export function resumeToPdf(rawData: OptimizedResumeLike): PdfRenderResult {
  const lang = detectResumeDataLanguage(rawData);
  const data = sanitizeResumeForLanguage(rawData, lang);
  const needsCjk = lang === 'zh' || hasAnyCjk(data);

  let cjkFontB64: string | null = null;
  if (needsCjk) {
    cjkFontB64 = loadCjkFontBase64();
    if (!cjkFontB64) return { ok: false, reason: 'cjk_font_unavailable' };
  }

  let best: RenderedPass;
  try {
    best = renderPdfPass(data, lang, DENSITY_TIERS[0], cjkFontB64);
  } catch {
    return { ok: false, reason: 'cjk_font_unavailable' };
  }

  // Pull a 1.x-page resume cleanly onto 1 page (or eliminate a tiny orphan tail on 3+ pages).
  if (best.pages === 2 && best.lastPageFill <= 0.62) {
    for (let i = 1; i < DENSITY_TIERS.length; i += 1) {
      const trial = renderPdfPass(data, lang, DENSITY_TIERS[i], cjkFontB64);
      if (trial.pages === 1) {
        best = trial;
        break;
      }
    }
  } else if (best.pages >= 3 && best.lastPageFill <= 0.45) {
    for (let i = 1; i < DENSITY_TIERS.length; i += 1) {
      const trial = renderPdfPass(data, lang, DENSITY_TIERS[i], cjkFontB64);
      if (trial.pages < best.pages) {
        best = trial;
        break;
      }
    }
  }

  const out = Buffer.from(best.doc.output('arraybuffer'));
  return { ok: true, buffer: out, pages: best.pages, density: best.tier.name };
}
