// Resume rendering shared by the export route and the "after" diagnosis.
//
// The DOCX output is intentionally boring: one column, real paragraphs, real bullet list items,
// no text boxes, no tables, no images. That is what keeps it readable by both ATS parsers and
// `mammoth` (the acceptance test round-trips the file through mammoth and checks every line).

import { AlignmentType, Document, Packer, Paragraph, TextRun } from 'docx';

export interface ContactLike {
  email?: string;
  phone?: string;
  location?: string;
  linkedin?: string;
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
}

function tidy(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => tidy(item)).filter(Boolean) : [];
}

export function resumeToMarkdown(data: OptimizedResumeLike): string {
  const lines: string[] = [];
  if (tidy(data.name)) lines.push(`# ${tidy(data.name)}`);
  const contact = data.contact || {};
  const meta = [contact.email, contact.phone, contact.location, contact.linkedin].map(tidy).filter(Boolean);
  if (meta.length) lines.push(meta.join(' | '));
  if (tidy(data.summary)) lines.push('', '## Summary', tidy(data.summary));
  const skills = list(data.skills);
  if (skills.length) lines.push('', '## Skills', skills.join(', '));
  if (data.experience?.length) {
    lines.push('', '## Experience');
    data.experience.forEach((entry) => {
      lines.push(`### ${[entry.title, entry.company, entry.location, entry.period].map(tidy).filter(Boolean).join(' · ')}`);
      list(entry.highlights).forEach((highlight) => lines.push(`- ${highlight}`));
    });
  }
  if (data.projects?.length) {
    lines.push('', '## Projects');
    data.projects.forEach((entry) => {
      lines.push(`### ${[entry.name, entry.role, entry.period].map(tidy).filter(Boolean).join(' · ')}`);
      if (tidy(entry.description)) lines.push(tidy(entry.description));
      list(entry.highlights).forEach((highlight) => lines.push(`- ${highlight}`));
    });
  }
  if (data.education?.length) {
    lines.push('', '## Education');
    data.education.forEach((entry) => {
      const gpa = tidy(entry.gpa);
      lines.push(`- ${[entry.degree, entry.school, entry.major, entry.period, gpa ? `GPA ${gpa}` : ''].map(tidy).filter(Boolean).join(' · ')}`);
    });
  }
  const certifications = list(data.certifications);
  if (certifications.length) {
    lines.push('', '## Certifications', ...certifications.map((item) => `- ${item}`));
  }
  return `${lines.join('\n').trim()}\n`;
}

export function resumeToPlainText(data: OptimizedResumeLike): string {
  return resumeToMarkdown(data)
    .replace(/^#{1,3}\s*/gm, '')
    .replace(/^- /gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .concat('\n');
}

function heading(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 200, after: 80 },
    children: [new TextRun({ text: text.toUpperCase(), bold: true, size: 21, color: '1A1A1A' })],
  });
}

function bullet(text: string): Paragraph {
  return new Paragraph({
    bullet: { level: 0 },
    spacing: { after: 40 },
    children: [new TextRun({ text, size: 20 })],
  });
}

function line(text: string, options: { bold?: boolean; size?: number } = {}): Paragraph {
  return new Paragraph({
    spacing: { after: 40 },
    children: [new TextRun({ text, bold: options.bold, size: options.size ?? 20 })],
  });
}

/** Build a single-column DOCX that an ATS can parse back into the same sentences. */
export async function resumeToDocx(data: OptimizedResumeLike): Promise<Buffer> {
  const children: Paragraph[] = [];
  const name = tidy(data.name);
  if (name) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 60 },
      children: [new TextRun({ text: name, bold: true, size: 32 })],
    }));
  }
  const contact = data.contact || {};
  const meta = [contact.email, contact.phone, contact.location, contact.linkedin].map(tidy).filter(Boolean);
  if (meta.length) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: [new TextRun({ text: meta.join('  |  '), size: 19, color: '444444' })],
    }));
  }
  if (tidy(data.summary)) {
    children.push(heading('Summary'));
    children.push(line(tidy(data.summary)));
  }
  const skills = list(data.skills);
  if (skills.length) {
    children.push(heading('Skills'));
    children.push(line(skills.join(', ')));
  }
  if (data.experience?.length) {
    children.push(heading('Experience'));
    data.experience.forEach((entry) => {
      const title = [entry.title, entry.company].map(tidy).filter(Boolean).join(' — ');
      const period = [entry.location, entry.period].map(tidy).filter(Boolean).join(' · ');
      if (title) children.push(line(title, { bold: true, size: 21 }));
      if (period) children.push(line(period, { size: 18 }));
      list(entry.highlights).forEach((highlight) => children.push(bullet(highlight)));
    });
  }
  if (data.projects?.length) {
    children.push(heading('Projects'));
    data.projects.forEach((entry) => {
      const title = [entry.name, entry.role].map(tidy).filter(Boolean).join(' — ');
      if (title) children.push(line(title, { bold: true, size: 21 }));
      if (tidy(entry.period)) children.push(line(tidy(entry.period), { size: 18 }));
      if (tidy(entry.description)) children.push(line(tidy(entry.description)));
      list(entry.highlights).forEach((highlight) => children.push(bullet(highlight)));
    });
  }
  if (data.education?.length) {
    children.push(heading('Education'));
    data.education.forEach((entry) => {
      const text = [entry.degree, entry.school, entry.major, entry.period].map(tidy).filter(Boolean).join(', ');
      if (text) children.push(line(text, { bold: true, size: 21 }));
      if (tidy(entry.gpa)) children.push(line(`GPA ${tidy(entry.gpa)}`, { size: 18 }));
    });
  }
  const certifications = list(data.certifications);
  if (certifications.length) {
    children.push(heading('Certifications'));
    certifications.forEach((item) => children.push(bullet(item)));
  }

  const document = new Document({
    sections: [{ properties: {}, children }],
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
