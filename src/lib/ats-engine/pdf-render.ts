// Server-side single-column, text-layer ATS PDF renderer powered by jsPDF.
//
// Produces a crisp, recruiter-grade 1-page-friendly PDF mirroring `render.ts`:
//   * True selectable text layer (zero rasterization, zero tables, single column) so exported
//     PDFs pass `analyzeFormat` (`text_extractable=pass`, `layout_columns=pass`).
//   * Strictly follows the resume's own language (`en` vs `zh`), original `section_order`,
//     original `section_titles`, `skill_groups`, `custom_sections`, `education[].details`,
//     and `has_original_summary`.
//   * For English resumes (zero CJK), uses built-in Helvetica (zero external font overhead).
//   * For Chinese resumes (CJK present), embeds a host TTF CJK font when available (cached
//     across requests); if the container lacks a TTF CJK font, returns `{ ok: false }` so the
//     route signals a clean fallback rather than outputting garbled boxes.

import { existsSync, readFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import {
  detectResumeDataLanguage,
  resolveResumeSectionHeading,
  sanitizeResumeForLanguage,
  type ResumeLang,
} from './language-guard';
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
      // Skip oversized TTC/OTF collections or non-TrueType files that jsPDF cannot parse cleanly.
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
  | { ok: true; buffer: Buffer }
  | { ok: false; reason: 'cjk_font_unavailable' };

/** Render an ATS-clean, single-column text-layer PDF buffer. */
export function resumeToPdf(rawData: OptimizedResumeLike): PdfRenderResult {
  const lang = detectResumeDataLanguage(rawData);
  const data = sanitizeResumeForLanguage(rawData, lang);
  const needsCjk = lang === 'zh' || hasAnyCjk(data);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'letter', // 612 x 792 pt
    compress: true,
  });

  let fontFamily = 'helvetica';
  if (needsCjk) {
    const fontB64 = loadCjkFontBase64();
    if (!fontB64) {
      return { ok: false, reason: 'cjk_font_unavailable' };
    }
    try {
      doc.addFileToVFS('LiorvixCJK.ttf', fontB64);
      doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'normal');
      doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'bold');
      doc.addFont('LiorvixCJK.ttf', 'LiorvixCJK', 'italic');
      fontFamily = 'LiorvixCJK';
    } catch {
      return { ok: false, reason: 'cjk_font_unavailable' };
    }
  }

  const fmt = (value: string) => (fontFamily === 'helvetica' ? pdfSafeLatin(value) : value.trim());

  const pageWidth = doc.internal.pageSize.getWidth(); // 612
  const pageHeight = doc.internal.pageSize.getHeight(); // 792
  const marginX = 40; // ~0.55"
  const marginTop = 38;
  const marginBottom = 38;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const setFont = (style: 'normal' | 'bold' | 'italic', size: number, rgb: [number, number, number] = [17, 24, 39]) => {
    doc.setFont(fontFamily, style);
    doc.setFontSize(size);
    doc.setTextColor(rgb[0], rgb[1], rgb[2]);
  };

  const drawSectionHeading = (title: string) => {
    const label = fmt(lang === 'en' ? title.toUpperCase() : title);
    ensureSpace(26);
    y += 8;
    setFont('bold', 10, [17, 24, 39]);
    doc.text(label, marginX, y);
    y += 3.5;
    doc.setDrawColor(31, 41, 55);
    doc.setLineWidth(0.65);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 11;
  };

  const drawSplitRow = (leftBold: string, leftSub: string, rightMuted: string) => {
    const lb = fmt(leftBold);
    const ls = fmt(leftSub);
    const rm = fmt(rightMuted);
    if (!lb && !ls && !rm) return;
    ensureSpace(15);
    setFont('normal', 9, [75, 85, 99]);
    const rightWidth = rm ? doc.getTextWidth(rm) + 10 : 0;
    const maxLeftWidth = Math.max(160, contentWidth - rightWidth);

    const combinedLeft = ls ? (lb ? `${lb} - ${ls}` : ls) : lb;
    setFont('bold', 9.5, [17, 24, 39]);
    const wrappedLeft = doc.splitTextToSize(combinedLeft, maxLeftWidth) as string[];
    doc.text(wrappedLeft[0] || '', marginX, y);
    if (rm) {
      setFont('normal', 9, [75, 85, 99]);
      doc.text(rm, pageWidth - marginX, y, { align: 'right' });
    }
    y += 12.2;
    if (wrappedLeft.length > 1) {
      setFont('bold', 9.5, [17, 24, 39]);
      for (let i = 1; i < wrappedLeft.length; i += 1) {
        ensureSpace(12);
        doc.text(wrappedLeft[i], marginX, y);
        y += 12;
      }
    }
  };

  const drawSubRow = (leftText: string, rightText: string) => {
    const lt = fmt(leftText);
    const rt = fmt(rightText);
    if (!lt && !rt) return;
    ensureSpace(13);
    setFont(fontFamily === 'helvetica' ? 'italic' : 'normal', 8.8, [75, 85, 99]);
    if (lt) doc.text(lt, marginX, y);
    if (rt) doc.text(rt, pageWidth - marginX, y, { align: 'right' });
    y += 11.5;
  };

  const drawParagraph = (text: string, opts: { size?: number; rgb?: [number, number, number]; indent?: number } = {}) => {
    const clean = fmt(text);
    if (!clean) return;
    const size = opts.size ?? 9.2;
    const indent = opts.indent ?? 0;
    setFont('normal', size, opts.rgb ?? [17, 24, 39]);
    const lines = doc.splitTextToSize(clean, contentWidth - indent) as string[];
    const lineHeight = size * 1.3;
    for (const ln of lines) {
      ensureSpace(lineHeight);
      doc.text(ln, marginX + indent, y);
      y += lineHeight;
    }
    y += 1.5;
  };

  const drawBullet = (text: string) => {
    const clean = fmt(text);
    if (!clean) return;
    const size = 9.2;
    const indent = 12;
    const lineHeight = size * 1.3;
    setFont('normal', size, [17, 24, 39]);
    const lines = doc.splitTextToSize(clean, contentWidth - indent) as string[];
    lines.forEach((ln, idx) => {
      ensureSpace(lineHeight);
      if (idx === 0) {
        doc.text('-', marginX + 2, y);
      }
      doc.text(ln, marginX + indent, y);
      y += lineHeight;
    });
    y += 1.2;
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
    const size = 9.2;
    const lineHeight = size * 1.3;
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
    y += 1.5;
  };

  // Header: Name + single-line contact strip
  const name = fmt(tidy(data.name));
  if (name) {
    setFont('bold', 16, [17, 24, 39]);
    doc.text(name, pageWidth / 2, y, { align: 'center' });
    y += 16;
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
    setFont('normal', 8.8, [75, 85, 99]);
    const contactLines = doc.splitTextToSize(meta.join('  |  '), contentWidth) as string[];
    contactLines.forEach((ln) => {
      doc.text(ln, pageWidth / 2, y, { align: 'center' });
      y += 11.5;
    });
    y += 2;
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
        drawSplitRow(company || role, company ? role : '', tidy(entry.period));
        if (tidy(entry.location)) drawSubRow('', tidy(entry.location));
        list(entry.highlights).forEach((h) => drawBullet(h));
        y += 3;
      });
      continue;
    }

    if (key === 'projects') {
      drawSectionHeading(title);
      (data.projects || []).forEach((entry) => {
        drawSplitRow(tidy(entry.name), tidy(entry.role), tidy(entry.period));
        if (tidy(entry.description)) {
          drawParagraph(tidy(entry.description), { size: 8.8, rgb: [75, 85, 99] });
        }
        list(entry.highlights).forEach((h) => drawBullet(h));
        y += 3;
      });
      continue;
    }

    if (key === 'education') {
      drawSectionHeading(title);
      (data.education || []).forEach((entry) => {
        const school = tidy(entry.school);
        const degMajor = [entry.degree, entry.major].map(tidy).filter(Boolean).join(lang === 'zh' ? ' · ' : ' in ');
        const gpa = tidy(entry.gpa);
        drawSplitRow(school || degMajor, '', tidy(entry.period));
        const subLeft = [school ? degMajor : '', gpa ? `GPA: ${gpa}` : ''].filter(Boolean).join('  |  ');
        if (subLeft || tidy(entry.location)) drawSubRow(subLeft, tidy(entry.location));
        list(entry.details).forEach((d) => drawParagraph(d, { size: 8.8, rgb: [75, 85, 99] }));
        y += 2;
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
        drawSplitRow(tidy(entry.heading), tidy(entry.subheading), tidy(entry.period));
        if (tidy(entry.location)) drawSubRow('', tidy(entry.location));
        list(entry.bullets).forEach((b) => drawBullet(b));
        y += 2;
      });
    }
  }

  const out = Buffer.from(doc.output('arraybuffer'));
  return { ok: true, buffer: out };
}
