// Resume rendering shared by the export route and the "after" diagnosis.
//
// Design principles:
//   * Single-column, zero tables, zero text boxes, zero images — 100% ATS-parseable and
//     round-trippable through `readDocxContent` and `analyzeFormat`.
//   * Strictly honors the resume's own language (`en` vs `zh`), original `section_order`,
//     original `section_titles`, `skill_groups`, `custom_sections`, `education[].details`,
//     and `has_original_summary` (never forces an unsolicited Summary onto a 1-page resume).
//   * Smart 1-page auto-fit (`chooseDocxDensityTier`): adaptively tightens margins/spacing
//     across 4 recruiter-approved presets so a ~1.1-page resume stays on 1 clean balanced page
//     instead of spilling 2–6 orphan lines onto Page 2, with `keepNext` preventing orphan headings.

import {
  AlignmentType,
  BorderStyle,
  Document,
  LineRuleType,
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
import {
  chooseDocxDensityTier,
  PAGE_HEIGHT_PT,
  PAGE_WIDTH_PT,
  type DensityTier,
} from './layout-fit';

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
  return listSections.find((sec, idx) => (tidy(sec.id) || `custom:${idx}`) === key) || null;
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

const INK_PRIMARY = '111827';
const INK_MUTED = '4B5563';
const RULE_COLOR = '1F2937';

const ptToTwips = (pt: number) => Math.round(pt * 20);
const ptToHalfPt = (pt: number) => Math.round(pt * 2);

function fontFor(lang: ResumeLang): string {
  return lang === 'zh' ? 'Microsoft YaHei' : 'Calibri';
}

function makeBuilders(lang: ResumeLang, tier: DensityTier) {
  const font = fontFor(lang);
  const marginXTwips = ptToTwips(tier.marginX);
  const contentWidthTwips = Math.min(ptToTwips(PAGE_WIDTH_PT) - marginXTwips * 2, TabStopPosition.MAX);
  const bodyLineTwips = ptToTwips(tier.bodyPt * tier.lineMult);
  const subLineTwips = ptToTwips(tier.subPt * tier.lineMult);

  const sectionHeading = (text: string): Paragraph => {
    const display = lang === 'en' ? text.toUpperCase() : text;
    return new Paragraph({
      keepNext: true,
      widowControl: true,
      spacing: { before: ptToTwips(tier.headingBeforePt), after: ptToTwips(tier.headingAfterPt) },
      border: {
        bottom: { style: BorderStyle.SINGLE, size: 6, color: RULE_COLOR, space: 2 },
      },
      children: [
        new TextRun({
          text: display,
          bold: true,
          size: ptToHalfPt(tier.headingPt),
          color: INK_PRIMARY,
          font,
        }),
      ],
    });
  };

  const splitHeaderLine = (leftPrimary: string, leftSecondary: string, rightText: string): Paragraph => {
    const runs: TextRun[] = [];
    if (leftPrimary) {
      runs.push(new TextRun({ text: leftPrimary, bold: true, size: ptToHalfPt(tier.entryPt), color: INK_PRIMARY, font }));
    }
    if (leftSecondary) {
      runs.push(new TextRun({
        text: leftPrimary ? ` — ${leftSecondary}` : leftSecondary,
        italics: lang === 'en',
        size: ptToHalfPt(tier.bodyPt),
        color: INK_PRIMARY,
        font,
      }));
    }
    if (rightText) {
      runs.push(new TextRun({ text: `\t${rightText}`, size: ptToHalfPt(tier.subPt), color: INK_MUTED, font }));
    }
    return new Paragraph({
      keepNext: true,
      widowControl: true,
      spacing: {
        before: ptToTwips(tier.entryBeforePt),
        after: ptToTwips(tier.entryAfterPt),
        line: ptToTwips(tier.entryPt * tier.lineMult),
        lineRule: LineRuleType.AT_LEAST,
      },
      tabStops: [{ type: TabStopType.RIGHT, position: contentWidthTwips }],
      children: runs,
    });
  };

  const subLine = (leftText: string, rightText: string): Paragraph => {
    const runs: TextRun[] = [];
    if (leftText) {
      runs.push(new TextRun({ text: leftText, italics: lang === 'en', size: ptToHalfPt(tier.subPt), color: INK_MUTED, font }));
    }
    if (rightText) {
      runs.push(new TextRun({ text: `\t${rightText}`, italics: lang === 'en', size: ptToHalfPt(tier.subPt), color: INK_MUTED, font }));
    }
    return new Paragraph({
      widowControl: true,
      spacing: { after: ptToTwips(tier.paraAfterPt * 0.7), line: subLineTwips, lineRule: LineRuleType.AT_LEAST },
      tabStops: [{ type: TabStopType.RIGHT, position: contentWidthTwips }],
      children: runs,
    });
  };

  const bullet = (text: string): Paragraph => new Paragraph({
    bullet: { level: 0 },
    widowControl: true,
    spacing: { after: ptToTwips(tier.bulletAfterPt), line: bodyLineTwips, lineRule: LineRuleType.AT_LEAST },
    children: [new TextRun({ text, size: ptToHalfPt(tier.bodyPt), color: INK_PRIMARY, font })],
  });

  const bodyLine = (text: string, opts: { bold?: boolean; pt?: number; color?: string } = {}): Paragraph => new Paragraph({
    widowControl: true,
    spacing: {
      after: ptToTwips(tier.paraAfterPt),
      line: opts.pt ? ptToTwips(opts.pt * tier.lineMult) : bodyLineTwips,
      lineRule: LineRuleType.AT_LEAST,
    },
    children: [
      new TextRun({
        text,
        bold: opts.bold,
        size: ptToHalfPt(opts.pt ?? tier.bodyPt),
        color: opts.color ?? INK_PRIMARY,
        font,
      }),
    ],
  });

  const labeledLine = (label: string, value: string): Paragraph => {
    const sep = lang === 'zh' ? '：' : ': ';
    return new Paragraph({
      widowControl: true,
      spacing: { after: ptToTwips(tier.paraAfterPt), line: bodyLineTwips, lineRule: LineRuleType.AT_LEAST },
      children: [
        new TextRun({ text: `${label}${sep}`, bold: true, size: ptToHalfPt(tier.bodyPt), color: INK_PRIMARY, font }),
        new TextRun({ text: value, size: ptToHalfPt(tier.bodyPt), color: INK_PRIMARY, font }),
      ],
    });
  };

  return { sectionHeading, splitHeaderLine, subLine, bullet, bodyLine, labeledLine, font };
}

/** Build a recruiter-grade, single-column ATS DOCX with automatic 1-page anti-orphan density fit. */
export async function resumeToDocx(rawData: OptimizedResumeLike): Promise<Buffer> {
  const { cleaned: data, lang } = cleanForExport(rawData);
  const tier = chooseDocxDensityTier(data, lang);
  const { sectionHeading, splitHeaderLine, subLine, bullet, bodyLine, labeledLine, font } = makeBuilders(lang, tier);
  const children: Paragraph[] = [];

  const name = tidy(data.name);
  if (name) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { after: ptToTwips(2.5) },
      children: [new TextRun({ text: name, bold: true, size: ptToHalfPt(tier.namePt), color: INK_PRIMARY, font })],
    }));
  }
  const meta = contactItems(data.contact);
  if (meta.length) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: ptToTwips(4) },
      children: [new TextRun({ text: meta.join('  |  '), size: ptToHalfPt(tier.contactPt), color: INK_MUTED, font })],
    }));
  }

  const keys = resolveOrderedSectionKeys(data);
  for (const key of keys) {
    const title = sectionTitleFor(data, key, lang);

    if (key === 'summary') {
      children.push(sectionHeading(title));
      children.push(bodyLine(tidy(data.summary)));
      continue;
    }

    if (key === 'skills') {
      children.push(sectionHeading(title));
      const groups = (data.skill_groups || []).filter((g) => list(g.items).length > 0);
      if (groups.length) {
        groups.forEach((group) => {
          const cat = tidy(group.category);
          const joined = list(group.items).join(', ');
          children.push(cat ? labeledLine(cat, joined) : bodyLine(joined));
        });
      } else {
        children.push(bodyLine(list(data.skills).join(', ')));
      }
      continue;
    }

    if (key === 'experience') {
      children.push(sectionHeading(title));
      (data.experience || []).forEach((entry) => {
        const role = tidy(entry.title);
        const company = tidy(entry.company);
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        if (company || role || rightMeta) {
          children.push(splitHeaderLine(company || role, company ? role : '', rightMeta));
        }
        list(entry.highlights).forEach((h) => children.push(bullet(h)));
      });
      continue;
    }

    if (key === 'projects') {
      children.push(sectionHeading(title));
      (data.projects || []).forEach((entry) => {
        const projName = tidy(entry.name);
        const role = tidy(entry.role);
        const period = tidy(entry.period);
        if (projName || role || period) {
          children.push(splitHeaderLine(projName, role, period));
        }
        if (tidy(entry.description)) {
          children.push(bodyLine(tidy(entry.description), { pt: tier.subPt, color: INK_MUTED }));
        }
        list(entry.highlights).forEach((h) => children.push(bullet(h)));
      });
      continue;
    }

    if (key === 'education') {
      children.push(sectionHeading(title));
      (data.education || []).forEach((entry) => {
        const school = tidy(entry.school);
        const degMajor = [entry.degree, entry.major].map(tidy).filter(Boolean).join(lang === 'zh' ? ' · ' : ' in ');
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        const gpa = tidy(entry.gpa);
        if (school || degMajor || rightMeta) {
          children.push(splitHeaderLine(school || degMajor, '', rightMeta));
        }
        const subLeft = [school ? degMajor : '', gpa ? `GPA: ${gpa}` : ''].filter(Boolean).join('  |  ');
        if (subLeft) {
          children.push(subLine(subLeft, ''));
        }
        list(entry.details).forEach((d) => children.push(bodyLine(d, { pt: tier.subPt, color: INK_MUTED })));
      });
      continue;
    }

    if (key === 'certifications') {
      children.push(sectionHeading(title));
      list(data.certifications).forEach((item) => children.push(bullet(item)));
      continue;
    }

    if (key.startsWith('custom:')) {
      const sec = customSectionByKey(data, key);
      if (!sec) continue;
      children.push(sectionHeading(title));
      list(sec.items).forEach((item) => children.push(bullet(item)));
      (sec.entries || []).forEach((entry) => {
        const head = tidy(entry.heading);
        const sub = tidy(entry.subheading);
        const rightMeta = [entry.location, entry.period].map(tidy).filter(Boolean).join('  |  ');
        if (head || sub || rightMeta) {
          children.push(splitHeaderLine(head, sub, rightMeta));
        }
        list(entry.bullets).forEach((b) => children.push(bullet(b)));
      });
    }
  }

  const document = new Document({
    sections: [{
      properties: {
        page: {
          size: { width: ptToTwips(PAGE_WIDTH_PT), height: ptToTwips(PAGE_HEIGHT_PT) },
          margin: {
            top: ptToTwips(tier.marginY),
            bottom: ptToTwips(tier.marginY),
            left: ptToTwips(tier.marginX),
            right: ptToTwips(tier.marginX),
          },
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
