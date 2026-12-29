// Resume rendering shared by the export route and the "after" diagnosis.
//
// Design principles:
//   * Single-column, zero tables, zero text boxes, zero images — 100% ATS-parseable and
//     round-trippable through `readDocxContent` and `analyzeFormat`.
//   * Strictly honors the resume's own language (`en` vs `zh`), original `section_order`,
//     original `section_titles`, `skill_groups`, `custom_sections`, `education[].details`,
//     and `has_original_summary` (never forces an unsolicited Summary onto a 1-page resume).
//   * Recruiter-grade compact layout: 0.55" margins, bottom-bordered section headings, and
//     right-aligned date/location tab stops (`TabStopType.RIGHT`) so 1-page resumes stay 1 page.

import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  TabStopPosition,
  TabStopType,
  TextRun,
} from 'docx';
import {
  detectResumeDataLanguage,
  resolveResumeSectionHeading,
  sanitizeResumeForLanguage,
  type ResumeLang,
} from './language-guard';

export interface ContactLike {
  email?: string;
  phone?: string;
  location?: string;
  linkedin?: string;
  github?: string;
  website?: string;
}

export interface ExperienceLike {
  title?: string;
  company?: string;
  location?: string;
  period?: string;
  highlights?: string[];
}

export interface ProjectLike {
  name?: string;
  role?: string;
  period?: string;
  description?: string;
  highlights?: string[];
}

export interface EducationLike {
  degree?: string;
  school?: string;
  major?: string;
  period?: string;
  gpa?: string;
  location?: string;
  details?: string[];
}

export interface SkillGroupLike {
  category?: string;
  items?: string[];
}

export interface CustomSectionEntryLike {
  heading?: string;
  subheading?: string;
  location?: string;
  period?: string;
  bullets?: string[];
}

export interface CustomSectionLike {
  id?: string;
  title?: string;
  items?: string[];
  entries?: CustomSectionEntryLike[];
}

export interface OptimizedResumeLike {
  name?: string;
  contact?: ContactLike;
  summary?: string;
  skills?: string[];
  experience?: ExperienceLike[];
  education?: EducationLike[];
  projects?: ProjectLike[];
  certifications?: string[];
  language?: 'en' | 'zh';
  has_original_summary?: boolean;
  section_order?: string[];
  section_titles?: Record<string, string>;
  skill_groups?: SkillGroupLike[];
  custom_sections?: CustomSectionLike[];
}

const DEFAULT_SECTION_ORDER = [
  'summary',
  'education',
  'experience',
  'projects',
  'skills',
  'certifications',
] as const;

function tidy(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => tidy(item)).filter(Boolean) : [];
}

function contactItems(contact?: ContactLike): string[] {
  if (!contact) return [];
  return [
    contact.email,
    contact.phone,
    contact.location,
    contact.linkedin,
    contact.github,
    contact.website,
  ].map(tidy).filter(Boolean);
}

export function resolveOrderedSectionKeys(data: OptimizedResumeLike): string[] {
  const present = new Set<string>();
  const allowSummary = data.has_original_summary !== false && Boolean(tidy(data.summary));
  if (allowSummary) present.add('summary');
  if (data.education?.length) present.add('education');
  if (data.experience?.length) present.add('experience');
  if (data.projects?.length) present.add('projects');
  if ((data.skill_groups?.some((g) => list(g.items).length > 0)) || list(data.skills).length > 0) {
    present.add('skills');
  }
  if (list(data.certifications).length > 0) present.add('certifications');

  const customIds: string[] = [];
  (data.custom_sections || []).forEach((sec, idx) => {
    const id = tidy(sec.id) || `custom:${idx}`;
    const hasBody = list(sec.items).length > 0
      || Boolean(sec.entries?.some((e) => tidy(e.heading) || list(e.bullets).length > 0));
    if (hasBody) {
      present.add(id);
      customIds.push(id);
    }
  });

  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const key of data.section_order || []) {
    if (present.has(key) && !seen.has(key)) {
      ordered.push(key);
      seen.add(key);
    }
  }
  for (const key of [...DEFAULT_SECTION_ORDER, ...customIds]) {
    if (present.has(key) && !seen.has(key)) {
      ordered.push(key);
      seen.add(key);
    }
  }
  return ordered;
}

function customSectionByKey(data: OptimizedResumeLike, key: string): CustomSectionLike | null {
  const listSections = data.custom_sections || [];
  const direct = listSections.find((sec, idx) => (tidy(sec.id) || `custom:${idx}`) === key);
  return direct || null;
}

function sectionTitleFor(data: OptimizedResumeLike, key: string, lang: ResumeLang): string {
  if (key.startsWith('custom:')) {
    const sec = customSectionByKey(data, key);
    return tidy(sec?.title) || tidy(data.section_titles?.[key]) || (lang === 'zh' ? '其他经历' : 'Additional');
  }
  return resolveResumeSectionHeading(key, lang, data.section_titles);
}

function cleanForExport(data: OptimizedResumeLike): { cleaned: OptimizedResumeLike; lang: ResumeLang } {
  const lang = detectResumeDataLanguage(data);
  const cleaned = sanitizeResumeForLanguage(data, lang);
  return { cleaned, lang };
}

export function resumeToMarkdown(rawData: OptimizedResumeLike): string {
  const { cleaned: data, lang } = cleanForExport(rawData);
  const lines: string[] = [];
  if (tidy(data.name)) lines.push(`# ${tidy(data.name)}`);
  const meta = contactItems(data.contact);
  if (meta.length) lines.push(meta.join(' | '));

  const keys = resolveOrderedSectionKeys(data);
  for (const key of keys) {
    const title = sectionTitleFor(data, key, lang);
    if (key === 'summary') {
      lines.push('', `## ${title}`, tidy(data.summary));
      continue;
    }
    if (key === 'skills') {
      lines.push('', `## ${title}`);
      const groups = (data.skill_groups || []).filter((g) => list(g.items).length > 0);
      if (groups.length) {
        groups.forEach((group) => {
          const cat = tidy(group.category);
          const joined = list(group.items).join(', ');
          lines.push(cat ? `- **${cat}**: ${joined}` : `- ${joined}`);
        });
      } else {
        lines.push(list(data.skills).join(', '));
      }
      continue;
    }
    if (key === 'experience') {
      lines.push('', `## ${title}`);
      (data.experience || []).forEach((entry) => {
        lines.push(`### ${[entry.title, entry.company, entry.location, entry.period].map(tidy).filter(Boolean).join(' · ')}`);
        list(entry.highlights).forEach((highlight) => lines.push(`- ${highlight}`));
      });
      continue;
    }
    if (key === 'projects') {
      lines.push('', `## ${title}`);
      (data.projects || []).forEach((entry) => {
        lines.push(`### ${[entry.name, entry.role, entry.period].map(tidy).filter(Boolean).join(' · ')}`);
        if (tidy(entry.description)) lines.push(tidy(entry.description));
        list(entry.highlights).forEach((highlight) => lines.push(`- ${highlight}`));
      });
      continue;
    }
    if (key === 'education') {
      lines.push('', `## ${title}`);
      (data.education || []).forEach((entry) => {
        const gpa = tidy(entry.gpa);
        const main = [entry.school, entry.degree, entry.major, entry.location, entry.period, gpa ? `GPA ${gpa}` : '']
          .map(tidy)
          .filter(Boolean)
          .join(' · ');
        if (main) lines.push(`- ${main}`);
        list(entry.details).forEach((detail) => lines.push(`  - ${detail}`));
      });
      continue;
    }
    if (key === 'certifications') {
      lines.push('', `## ${title}`, ...list(data.certifications).map((item) => `- ${item}`));
      continue;
    }
    if (key.startsWith('custom:')) {
      const sec = customSectionByKey(data, key);
      if (!sec) continue;
      lines.push('', `## ${title}`);
      list(sec.items).forEach((item) => lines.push(`- ${item}`));
      (sec.entries || []).forEach((entry) => {
        const head = [entry.heading, entry.subheading, entry.location, entry.period].map(tidy).filter(Boolean).join(' · ');
        if (head) lines.push(`### ${head}`);
        list(entry.bullets).forEach((b) => lines.push(`- ${b}`));
      });
    }
  }
  return `${lines.join('\n').trim()}\n`;
}

export function resumeToPlainText(data: OptimizedResumeLike): string {
  return resumeToMarkdown(data)
    .replace(/^#{1,3}\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^- /gm, '• ')
    .replace(/^  - /gm, '  • ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .concat('\n');
}

// US Letter (12240 x 15840 twips) with compact 0.55" top/bottom and 0.6" left/right margins.
const PAGE_MARGIN_Y = 792;
const PAGE_MARGIN_X = 864;
const CONTENT_WIDTH_TWIPS = 12240 - PAGE_MARGIN_X * 2; // 10512 twips (~7.3 in)
const INK_PRIMARY = '111827';
const INK_MUTED = '4B5563';
const RULE_COLOR = '1F2937';

function fontFor(lang: ResumeLang): string {
  return lang === 'zh' ? 'Microsoft YaHei' : 'Calibri';
}

function sectionHeading(text: string, lang: ResumeLang): Paragraph {
  const display = lang === 'en' ? text.toUpperCase() : text;
  return new Paragraph({
    spacing: { before: 150, after: 60 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 6, color: RULE_COLOR, space: 2 },
    },
    children: [
      new TextRun({
        text: display,
        bold: true,
        size: 20, // 10pt
        color: INK_PRIMARY,
        font: fontFor(lang),
      }),
    ],
  });
}

function splitHeaderLine(
  leftPrimary: string,
  leftSecondary: string,
  rightText: string,
  lang: ResumeLang,
): Paragraph {
  const font = fontFor(lang);
  const runs: TextRun[] = [];
  if (leftPrimary) {
    runs.push(new TextRun({ text: leftPrimary, bold: true, size: 20, color: INK_PRIMARY, font }));
  }
  if (leftSecondary) {
    runs.push(new TextRun({
      text: leftPrimary ? ` — ${leftSecondary}` : leftSecondary,
      italics: lang === 'en',
      size: 19,
      color: INK_PRIMARY,
      font,
    }));
  }
  if (rightText) {
    runs.push(new TextRun({ text: `\t${rightText}`, size: 18, color: INK_MUTED, font }));
  }
  return new Paragraph({
    spacing: { before: 80, after: 25 },
    tabStops: [{ type: TabStopType.RIGHT, position: Math.min(CONTENT_WIDTH_TWIPS, TabStopPosition.MAX) }],
    children: runs,
  });
}

function subLine(leftText: string, rightText: string, lang: ResumeLang): Paragraph {
  const font = fontFor(lang);
  const runs: TextRun[] = [];
  if (leftText) {
    runs.push(new TextRun({ text: leftText, italics: lang === 'en', size: 18, color: INK_MUTED, font }));
  }
  if (rightText) {
    runs.push(new TextRun({ text: `\t${rightText}`, italics: lang === 'en', size: 18, color: INK_MUTED, font }));
  }
  return new Paragraph({
    spacing: { after: 30 },
    tabStops: [{ type: TabStopType.RIGHT, position: Math.min(CONTENT_WIDTH_TWIPS, TabStopPosition.MAX) }],
    children: runs,
  });
}

function bullet(text: string, lang: ResumeLang): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 30, line: 232 },
    children: [new TextRun({ text, size: 19, color: INK_PRIMARY, font: fontFor(lang) })],
  });
}

function bodyLine(text: string, lang: ResumeLang, options: { bold?: boolean; size?: number; color?: string } = {}): Paragraph {
  return new Paragraph({
    spacing: { after: 35, line: 232 },
    children: [
      new TextRun({
        text,
        bold: options.bold,
        size: options.size ?? 19,
        color: options.color ?? INK_PRIMARY,
        font: fontFor(lang),
      }),
    ],
  });
}

function labeledLine(label: string, value: string, lang: ResumeLang): Paragraph {
  const font = fontFor(lang);
  const sep = lang === 'zh' ? '：' : ': ';
  return new Paragraph({
    spacing: { after: 32, line: 232 },
    children: [
      new TextRun({ text: `${label}${sep}`, bold: true, size: 19, color: INK_PRIMARY, font }),
      new TextRun({ text: value, size: 19, color: INK_PRIMARY, font }),
    ],
  });
}

/** Build a recruiter-grade, single-column ATS DOCX preserving language, order, and structure. */
export async function resumeToDocx(rawData: OptimizedResumeLike): Promise<Buffer> {
  const { cleaned: data, lang } = cleanForExport(rawData);
  const font = fontFor(lang);
  const children: Paragraph[] = [];

  const name = tidy(data.name);
  if (name) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 45 },
      children: [new TextRun({ text: name, bold: true, size: 32, color: INK_PRIMARY, font })],
    }));
  }
  const meta = contactItems(data.contact);
  if (meta.length) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 90 },
      children: [new TextRun({ text: meta.join('  |  '), size: 18, color: INK_MUTED, font })],
    }));
  }

  const keys = resolveOrderedSectionKeys(data);
  for (const key of keys) {
    const title = sectionTitleFor(data, key, lang);

    if (key === 'summary') {
      children.push(sectionHeading(title, lang));
      children.push(bodyLine(tidy(data.summary), lang));
      continue;
    }

    if (key === 'skills') {
      children.push(sectionHeading(title, lang));
      const groups = (data.skill_groups || []).filter((g) => list(g.items).length > 0);
      if (groups.length) {
        groups.forEach((group) => {
          const cat = tidy(group.category);
          const joined = list(group.items).join(', ');
          children.push(cat ? labeledLine(cat, joined, lang) : bodyLine(joined, lang));
        });
      } else {
        children.push(bodyLine(list(data.skills).join(', '), lang));
      }
      continue;
    }

    if (key === 'experience') {
      children.push(sectionHeading(title, lang));
      (data.experience || []).forEach((entry) => {
        const role = tidy(entry.title);
        const company = tidy(entry.company);
        const loc = tidy(entry.location);
        const period = tidy(entry.period);
        if (company || role || period) {
          children.push(splitHeaderLine(company || role, company ? role : '', period, lang));
        }
        if (loc) {
          children.push(subLine('', loc, lang));
        }
        list(entry.highlights).forEach((h) => children.push(bullet(h, lang)));
      });
      continue;
    }

    if (key === 'projects') {
      children.push(sectionHeading(title, lang));
      (data.projects || []).forEach((entry) => {
        const projName = tidy(entry.name);
        const role = tidy(entry.role);
        const period = tidy(entry.period);
        if (projName || role || period) {
          children.push(splitHeaderLine(projName, role, period, lang));
        }
        if (tidy(entry.description)) {
          children.push(bodyLine(tidy(entry.description), lang, { size: 18, color: INK_MUTED }));
        }
        list(entry.highlights).forEach((h) => children.push(bullet(h, lang)));
      });
      continue;
    }

    if (key === 'education') {
      children.push(sectionHeading(title, lang));
      (data.education || []).forEach((entry) => {
        const school = tidy(entry.school);
        const degMajor = [entry.degree, entry.major].map(tidy).filter(Boolean).join(lang === 'zh' ? ' · ' : ' in ');
        const period = tidy(entry.period);
        const loc = tidy(entry.location);
        const gpa = tidy(entry.gpa);
        if (school || degMajor || period) {
          children.push(splitHeaderLine(school || degMajor, school ? '' : '', period, lang));
        }
        const subLeft = [school ? degMajor : '', gpa ? `GPA: ${gpa}` : ''].filter(Boolean).join('  |  ');
        if (subLeft || loc) {
          children.push(subLine(subLeft, loc, lang));
        }
        list(entry.details).forEach((d) => children.push(bodyLine(d, lang, { size: 18, color: INK_MUTED })));
      });
      continue;
    }

    if (key === 'certifications') {
      children.push(sectionHeading(title, lang));
      list(data.certifications).forEach((item) => children.push(bullet(item, lang)));
      continue;
    }

    if (key.startsWith('custom:')) {
      const sec = customSectionByKey(data, key);
      if (!sec) continue;
      children.push(sectionHeading(title, lang));
      list(sec.items).forEach((item) => children.push(bullet(item, lang)));
      (sec.entries || []).forEach((entry) => {
        const head = tidy(entry.heading);
        const sub = tidy(entry.subheading);
        const loc = tidy(entry.location);
        const period = tidy(entry.period);
        if (head || sub || period) {
          children.push(splitHeaderLine(head, sub, period, lang));
        }
        if (loc) children.push(subLine('', loc, lang));
        list(entry.bullets).forEach((b) => children.push(bullet(b, lang)));
      });
    }
  }

  const document = new Document({
    sections: [{
      properties: {
        page: {
          size: { width: 12240, height: 15840 },
          margin: { top: PAGE_MARGIN_Y, bottom: PAGE_MARGIN_Y, left: PAGE_MARGIN_X, right: PAGE_MARGIN_X },
        },
      },
      children,
    }],
  });
  return Packer.toBuffer(document);
}

export function safeExportName(value: string, fallback = 'resume-ats'): string {
  const cleaned = String(value || '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/[^\w\u4e00-\u9fff.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 80) || fallback;
}
