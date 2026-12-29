// Lossless resume structure extraction from visual text + parsed profile.
//
// Preserves the candidate's real layout skeleton so ATS optimization & export never flatten,
// reorder, translate, or drop sections from the uploaded resume:
//   * Exact section order & original section headings (e.g. Education first on campus resumes);
//   * Whether a Summary/Objective actually existed (`has_original_summary`);
//   * Grouped skills (`Languages: ...`, `Frameworks: ...`);
//   * Custom sections (`Publications`, `Leadership & Activities`, `Honors`, `Research`, etc.);
//   * Header contact links (`github`, `website`, `linkedin`, real header `location`);
//   * Education coursework / honors sub-lines and un-truncated experience/project bullets.

import type {
  CustomSection,
  CustomSectionEntry,
  OptimizedResumeData,
  SkillGroup,
} from '@/lib/optimized-resume-contract';
import { classifySectionHeading } from './corpus';
import { readDocxContent } from './docx-reader';
import { detectFileType } from './format';
import {
  detectResumeLanguage,
  sanitizeResumeForLanguage,
  type ResumeLang,
} from './language-guard';
import { normalizeLines } from './lexicon';
import { extractPdfVisualText } from './pdf-text';
import type { ResumeSectionKey } from './types';

type ResumeBody = Omit<OptimizedResumeData, 'change_items'>;

const BULLET_RE = /^\s*(?:[-•*·▪◦‣●]|\d+[.)、]|[（(]\d+[)）])\s*/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_RE = /(?:\+?\d|\(\d{2,4}\))[\d\s().-]{6,}\d/;
const LINKEDIN_RE = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9._%-]+/i;
const GITHUB_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9._-]+/i;
const WEBSITE_RE = /(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|ai|me|co|edu|app|xyz|tech|site|page|gg|sh|us|uk|ca|sg|hk|cn)(?:\/[^\s|,]*)?/gi;

const CUSTOM_HEADING_RE = /^(?:publications?|selected\s+publications?|research(?:\s+(?:interests?|projects?))?|leadership(?:\s*(?:&|and)\s*(?:activities|involvement|experience|service))?|extracurricular(?:\s+activities)?|activities(?:\s*(?:&|and)\s*(?:leadership|honors|interests))?|campus\s+involvement|volunteering|volunteer\s+experience|community\s+service|teaching(?:\s+experience)?|honors?(?:\s*(?:&|and)\s*awards?)?|awards?(?:\s*(?:&|and)\s*honors?)?|scholarships?|relevant\s+coursework|coursework|additional(?:\s+information)?|languages?|interests?|patents?|presentations?|talks?|open\s+source|发表论文|论文发表|学术成果|科研成果|校园经历|社团经历|志愿服务|获奖情况|荣誉奖项|荣誉证书|语言能力|个人优势|其他信息)$/i;

const MONTH_DATE = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{4}';
const NUM_DATE = '(?:19|20)\\d{2}(?:[./-]\\d{1,2})?';
const DATE_TOKEN = `(?:${MONTH_DATE}|${NUM_DATE})`;
const PERIOD_HINT_RE = new RegExp(
  `(?:${DATE_TOKEN}\\s*[-–—~至到]\\s*(?:${DATE_TOKEN}|Present|Current|Now|至今|现在)|${MONTH_DATE})`,
  'i',
);

const EDU_DETAIL_PREFIX_RE = /^(?:relevant\s+coursework|coursework|courses|honors?|awards?|activities|societies|thesis|concentration|minor|dean'?s\s+list|主修课程|核心课程|相关课程|荣誉|奖项|论文)\s*[:：]/i;

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function dedupeStrings(values: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  values.forEach((raw) => {
    const str = String(raw ?? '').trim();
    if (!str) return;
    const key = str.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(str);
  });
  return out;
}

function isStandaloneCustomHeading(line: string): boolean {
  const trimmed = line.trim().replace(/[:：]\s*$/, '').trim();
  if (!trimmed || trimmed.length > 52) return false;
  if (BULLET_RE.test(line)) return false;
  if (/[.!?。！？]$/.test(trimmed)) return false;
  if (CUSTOM_HEADING_RE.test(trimmed)) return true;
  // All-caps 1–4 word English section header (e.g. "LEADERSHIP & ACTIVITIES", "PUBLICATIONS")
  if (
    /^[A-Z][A-Z\s&/-]{2,42}$/.test(trimmed)
    && !EMAIL_RE.test(trimmed)
    && !/\d/.test(trimmed)
    && trimmed.split(/\s+/).length <= 5
  ) {
    // Reject likely candidate names at line 0 (handled separately by caller)
    return true;
  }
  return false;
}

interface RawSectionBlock {
  key: string; // ResumeSectionKey or `custom:N`
  canonical: ResumeSectionKey | 'custom';
  title: string;
  lines: string[];
}

export interface ParsedResumeLayout {
  headerLines: string[];
  sections: RawSectionBlock[];
  sectionOrder: string[];
  sectionTitles: Record<string, string>;
  hasOriginalSummary: boolean;
  skillGroups: SkillGroup[];
  customSections: CustomSection[];
  educationDetails: string[];
  headerContact: {
    email: string;
    phone: string;
    location: string;
    linkedin: string;
    github: string;
    website: string;
  };
}

function parseSkillGroups(lines: string[]): SkillGroup[] {
  const groups: SkillGroup[] = [];
  const ungrouped: string[] = [];

  // Split two side-by-side categories printed on the same PDF line
  // (e.g. "Languages: Java, SQL Backend: Spring Boot, gRPC" or "... Redis Databases: PostgreSQL").
  const expandedLines = lines.flatMap((raw) => {
    const clean = raw.replace(BULLET_RE, '').trim();
    if (!clean) return [];
    return clean
      .split(/\s+(?=(?:(?:Cloud|Data|Web|Mobile|Soft|Machine|Programming)\s+(?:&\s+)?)?[A-Z][a-z]{2,18}:\s)/)
      .map((part) => part.trim())
      .filter(Boolean);
  });

  for (const line of expandedLines) {
    const colonMatch = line.match(/^([^:：]{2,36})\s*[:：]\s*(.+)$/);
    if (colonMatch) {
      const category = colonMatch[1].trim();
      const rest = colonMatch[2].trim();
      const items = splitRespectingParens(rest);
      if (items.length) {
        groups.push({ category, items });
        continue;
      }
    }
    ungrouped.push(...splitRespectingParens(line));
  }

  if (groups.length && ungrouped.length) {
    groups.push({ category: '', items: dedupeStrings(ungrouped) });
  }
  return groups;
}

function splitRespectingParens(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') { depth += 1; buf += ch; continue; }
    if ((ch === ')' || ch === '）' || ch === ']' || ch === '】') && depth > 0) { depth -= 1; buf += ch; continue; }
    if (depth === 0 && /[,;，；、|]/.test(ch)) {
      const part = buf.trim();
      if (part) out.push(part);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

function isContinuationLine(prevLine: string, nextLine: string): boolean {
  const prev = prevLine.trim();
  const next = nextLine.trim();
  if (!prev || !next) return false;
  if (BULLET_RE.test(nextLine)) return false;
  if (PERIOD_HINT_RE.test(next)) return false;
  // A new entry header usually has a pipe separator ("Role | Company") or starts a labeled field ("Work Authorization: ...")
  if (/^[A-Z][A-Za-z &/-]{1,28}\s*[:：]/.test(next)) return false;
  if (/\s\|\s/.test(next) && !/[.!?]$/.test(next)) return false;
  // Unmistakable PDF line wrap: next line starts lowercase/digit, OR previous bullet didn't finish a sentence.
  if (/^[a-z0-9(]/.test(next)) return true;
  if (BULLET_RE.test(prevLine) && !/[.!?。！？]$/.test(prev) && !/\s[|—–]\s/.test(next)) return true;
  return false;
}

function unwrapSectionLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (out.length > 0 && isContinuationLine(out[out.length - 1], raw)) {
      const prev = out[out.length - 1];
      out[out.length - 1] = prev.endsWith('-') ? `${prev.slice(0, -1)}${trimmed}` : `${prev} ${trimmed}`;
    } else {
      out.push(raw);
    }
  }
  return out;
}

function parseCustomSection(id: string, title: string, lines: string[]): CustomSection {
  const unwrapped = unwrapSectionLines(lines);
  const entries: CustomSectionEntry[] = [];
  const items: string[] = [];
  const hasBullets = unwrapped.some((l) => BULLET_RE.test(l));

  if (hasBullets) {
    let current: CustomSectionEntry | null = null;
    for (const line of unwrapped) {
      if (BULLET_RE.test(line)) {
        const clean = line.replace(BULLET_RE, '').trim();
        if (!clean) continue;
        if (!current) {
          current = { heading: '', subheading: '', location: '', period: '', bullets: [] };
          entries.push(current);
        }
        current.bullets.push(clean);
      } else {
        const periodMatch = line.match(PERIOD_HINT_RE);
        const period = periodMatch ? periodMatch[0].trim() : '';
        const heading = period ? line.replace(period, '').replace(/[|·—–\s]+$/, '').trim() : line.trim();
        current = { heading, subheading: '', location: '', period, bullets: [] };
        entries.push(current);
      }
    }
  } else {
    unwrapped.forEach((line) => {
      const clean = line.replace(BULLET_RE, '').trim();
      if (clean) items.push(clean);
    });
  }

  return {
    id,
    title,
    items,
    entries: entries.filter((e) => e.heading || e.bullets.length > 0),
  };
}

function extractHeaderContact(headerLines: string[]): ParsedResumeLayout['headerContact'] {
  const joined = headerLines.join(' | ');
  const email = (joined.match(EMAIL_RE) || [''])[0];
  const phone = (joined.match(PHONE_RE) || [''])[0].trim();
  const linkedin = (joined.match(LINKEDIN_RE) || [''])[0];
  const github = (joined.match(GITHUB_RE) || [''])[0];
  // Strip emails before scanning for personal websites so `alex.chen@email.com` never matches `alex.chen`.
  const withoutEmails = joined.replace(new RegExp(EMAIL_RE.source, 'g'), ' ');
  const urls = withoutEmails.match(WEBSITE_RE) || [];
  const website = urls.find((u) => (
    !u.includes('@')
    && !/linkedin\.com|github\.com/i.test(u)
    && !/^(?:e\.g|i\.e)\./i.test(u)
  )) || '';

  // Try to locate a clean city/state token in the contact line (lines after the name line).
  let location = '';
  const contactSegments = headerLines
    .slice(1)
    .flatMap((line) => line.split(/\s*[|•·]\s*/))
    .map((seg) => seg.trim())
    .filter(Boolean);
  for (const seg of contactSegments) {
    if (EMAIL_RE.test(seg) || PHONE_RE.test(seg) || /linkedin\.com|github\.com|https?:\/\//i.test(seg)) continue;
    if (seg.length >= 2 && seg.length <= 48 && /[A-Za-z\u4e00-\u9fff]/.test(seg)) {
      location = seg;
      break;
    }
  }

  return { email, phone, location, linkedin, github, website };
}

/** Parse visual lines of a resume into ordered sections, skill groups, custom sections, and header metadata. */
export function parseResumeLayout(visualText: string): ParsedResumeLayout {
  const lines = normalizeLines(visualText).filter(Boolean);
  const headerLines: string[] = [];
  const sections: RawSectionBlock[] = [];
  let current: RawSectionBlock | null = null;
  let customIdx = 0;

  lines.forEach((line, index) => {
    const stdKey = classifySectionHeading(line);
    if (stdKey) {
      const title = line.replace(/[:：]\s*$/, '').trim();
      const existing = sections.find((s) => s.key === stdKey);
      if (existing) {
        current = existing;
      } else {
        current = { key: stdKey, canonical: stdKey, title, lines: [] };
        sections.push(current);
      }
      return;
    }
    // Never classify line 0–1 (candidate name / contact header) as a custom section heading.
    if (index >= 2 && isStandaloneCustomHeading(line)) {
      const title = line.replace(/[:：]\s*$/, '').trim();
      const key = `custom:${customIdx}`;
      customIdx += 1;
      current = { key, canonical: 'custom', title, lines: [] };
      sections.push(current);
      return;
    }
    if (!current) {
      headerLines.push(line);
    } else {
      current.lines.push(line);
    }
  });

  const sectionOrder: string[] = [];
  const sectionTitles: Record<string, string> = {};
  const customSections: CustomSection[] = [];
  let skillGroups: SkillGroup[] = [];
  const educationDetails: string[] = [];

  for (const sec of sections) {
    if (!sec.lines.length) continue;
    sectionOrder.push(sec.key);
    sectionTitles[sec.key] = sec.title;
    if (sec.canonical === 'skills') {
      skillGroups = parseSkillGroups(sec.lines);
    } else if (sec.canonical === 'education') {
      sec.lines.forEach((line) => {
        const clean = line.replace(BULLET_RE, '').trim();
        if (EDU_DETAIL_PREFIX_RE.test(clean)) educationDetails.push(clean);
      });
    } else if (sec.canonical === 'custom') {
      const parsed = parseCustomSection(sec.key, sec.title, sec.lines);
      if (parsed.items.length || parsed.entries.length) {
        customSections.push(parsed);
      }
    }
  }

  const hasOriginalSummary = sections.some((s) => s.canonical === 'summary' && s.lines.length > 0);

  return {
    headerLines,
    sections,
    sectionOrder,
    sectionTitles,
    hasOriginalSummary,
    skillGroups,
    customSections,
    educationDetails,
    headerContact: extractHeaderContact(headerLines),
  };
}

/**
 * Recover real visual lines when stored `parsed_content` was flattened into a single line by
 * legacy `pdf2json` (`join(' ')`), using the already-downloaded file bytes.
 */
export async function resolveVisualResumeText(
  storedParsedContent: string,
  buffer: Uint8Array | null,
  fileName: string,
): Promise<string> {
  const stored = String(storedParsedContent || '').trim();
  const lineCount = stored ? stored.split(/\r?\n/).filter((l) => l.trim()).length : 0;
  const looksFlattened = !stored || (stored.length > 300 && lineCount < 6);

  if (buffer && looksFlattened) {
    const fileType = detectFileType(fileName, buffer);
    if (fileType === 'pdf') {
      const visual = await extractPdfVisualText(buffer);
      if (visual && visual.text.length >= Math.min(120, stored.length * 0.5)) {
        return visual.text;
      }
    } else if (fileType === 'docx') {
      const docx = readDocxContent(buffer);
      if (docx && docx.text.length >= Math.min(120, stored.length * 0.5)) {
        return docx.text;
      }
    }
  }
  return stored;
}

function normMatchKey(value: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

function parseVisualSectionEntries(lines: string[]): CustomSectionEntry[] {
  const unwrapped = unwrapSectionLines(lines);
  const entries: CustomSectionEntry[] = [];
  let current: CustomSectionEntry | null = null;
  for (const rawLine of unwrapped) {
    if (BULLET_RE.test(rawLine)) {
      const clean = rawLine.replace(BULLET_RE, '').trim();
      if (!clean) continue;
      if (!current) {
        current = { heading: '', subheading: '', location: '', period: '', bullets: [] };
        entries.push(current);
      }
      current.bullets.push(clean);
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const periodMatch = trimmed.match(PERIOD_HINT_RE);
    const period = periodMatch ? periodMatch[0].trim() : '';
    const heading = period
      ? trimmed.replace(period, '').replace(/[|·—–\s]+$/, '').trim()
      : trimmed;
    if (current && current.bullets.length === 0 && !current.subheading && !period && heading.length <= 80) {
      current.subheading = heading;
    } else {
      current = { heading, subheading: '', location: '', period, bullets: [] };
      entries.push(current);
    }
  }
  return entries.filter((e) => e.heading || e.bullets.length > 0);
}

function mergeMissingVisualBullets(
  targetHighlights: string[],
  visualBullets: string[],
): string[] {
  const out = [...targetHighlights];
  const existingKeys = new Set(out.map(normMatchKey).filter(Boolean));
  for (const bullet of visualBullets) {
    const key = normMatchKey(bullet);
    if (!key || existingKeys.has(key)) continue;
    // Skip if already substantially contained in an existing highlight (or vice versa)
    const overlaps = out.some((h) => {
      const hk = normMatchKey(h);
      return hk && (hk.includes(key) || key.includes(hk));
    });
    if (overlaps) continue;
    existingKeys.add(key);
    out.push(bullet);
  }
  return out;
}

/**
 * Build a lossless, language-pure `originalData` object from the candidate's resume row and
 * visual text, preserving original section order, titles, skill groups, custom sections,
 * coursework details, contact links, and whether a Summary existed.
 */
export function buildLosslessOriginalResumeData(input: {
  resume: Record<string, unknown>;
  visualText: string;
  resumeLanguage?: ResumeLang;
}): ResumeBody {
  const { resume, visualText } = input;
  const info = (resume.user_info && typeof resume.user_info === 'object' ? resume.user_info : {}) as Record<string, unknown>;
  const profile = (resume.profile && typeof resume.profile === 'object' ? resume.profile : {}) as Record<string, unknown>;
  const lang: ResumeLang = input.resumeLanguage || detectResumeLanguage(visualText);
  const layout = parseResumeLayout(visualText);

  const summaryBlock = layout.sections.find((s) => s.canonical === 'summary');
  const summaryFromText = summaryBlock ? summaryBlock.lines.join(' ').trim() : '';
  const profileSummary = textValue(profile.summary) || textValue(profile.objective);
  const hasOriginalSummary = layout.hasOriginalSummary || Boolean(profileSummary);
  const summary = hasOriginalSummary ? (summaryFromText || profileSummary) : '';

  const experiences = [
    ...(Array.isArray(profile.workExperience) ? profile.workExperience : []),
    ...(Array.isArray(profile.internships) ? profile.internships : []),
    ...(Array.isArray(profile.experience) ? profile.experience : []),
  ] as Array<Record<string, unknown>>;
  const education = Array.isArray(profile.education) ? profile.education as Array<Record<string, unknown>> : [];
  const projects = Array.isArray(profile.projects) ? profile.projects as Array<Record<string, unknown>> : [];

  const groupedFlatSkills = layout.skillGroups.flatMap((g) => g.items);
  const profileSkills = Array.isArray(profile.skills) && profile.skills.length
    ? profile.skills
    : (Array.isArray(info.skills) ? info.skills : []);
  const skills = dedupeStrings([...groupedFlatSkills, ...profileSkills]);

  const visualExpBlock = layout.sections.find((s) => s.canonical === 'experience');
  const visualExpEntries = visualExpBlock ? parseVisualSectionEntries(visualExpBlock.lines) : [];
  const mappedExperience = experiences.map((item) => {
    const title = textValue(item.role) || textValue(item.title);
    const company = textValue(item.company);
    let highlights = Array.isArray(item.highlights) ? item.highlights.map(String).filter(Boolean) : [];
    const compKey = normMatchKey(company);
    const titleKey = normMatchKey(title);
    const visualMatch = visualExpEntries.find((ve) => {
      const hay = normMatchKey(`${ve.heading} ${ve.subheading}`);
      return (compKey.length >= 3 && hay.includes(compKey))
        || (titleKey.length >= 4 && hay.includes(titleKey));
    });
    if (visualMatch?.bullets.length) {
      // Prefer verbatim bullets extracted straight from the candidate's PDF/DOCX over earlier
      // LLM-paraphrased profile summaries so `change_items[].before` matches 1-to-1 verbatim.
      highlights = visualMatch.bullets.length >= highlights.length
        ? [...visualMatch.bullets]
        : mergeMissingVisualBullets(highlights, visualMatch.bullets);
    }
    return {
      title,
      company,
      location: textValue(item.location) || visualMatch?.location || '',
      period: visualMatch?.period
        || textValue(item.period)
        || [item.startDate, item.endDate].filter(Boolean).map(String).join(' - '),
      highlights,
    };
  });
  if (!mappedExperience.length && visualExpEntries.length) {
    visualExpEntries.forEach((ve) => {
      mappedExperience.push({
        title: ve.subheading || ve.heading,
        company: ve.subheading ? ve.heading : '',
        location: ve.location || '',
        period: ve.period || '',
        highlights: [...ve.bullets],
      });
    });
  }

  const visualProjBlock = layout.sections.find((s) => s.canonical === 'projects');
  const visualProjEntries = visualProjBlock ? parseVisualSectionEntries(visualProjBlock.lines) : [];
  const mappedProjects = projects.map((item) => {
    const name = textValue(item.name);
    let highlights = dedupeStrings([
      ...(Array.isArray(item.outcomes) ? item.outcomes : []),
      ...(Array.isArray(item.highlights) ? item.highlights : []),
    ]);
    const nameKey = normMatchKey(name);
    const visualMatch = visualProjEntries.find((ve) => {
      const hay = normMatchKey(`${ve.heading} ${ve.subheading}`);
      return nameKey.length >= 3 && hay.includes(nameKey);
    });
    if (visualMatch?.bullets.length) {
      highlights = visualMatch.bullets.length >= highlights.length
        ? [...visualMatch.bullets]
        : mergeMissingVisualBullets(highlights, visualMatch.bullets);
    }
    return {
      name,
      role: textValue(item.role),
      period: visualMatch?.period
        || textValue(item.period)
        || [item.startDate, item.endDate].filter(Boolean).map(String).join(' - '),
      description: textValue(item.description) || (Array.isArray(item.techStack) && item.techStack.length
        ? item.techStack.map(String).join(', ')
        : ''),
      highlights,
    };
  });
  if (!mappedProjects.length && visualProjEntries.length) {
    visualProjEntries.forEach((ve) => {
      mappedProjects.push({
        name: ve.heading,
        role: ve.subheading || '',
        period: ve.period || '',
        description: '',
        highlights: [...ve.bullets],
      });
    });
  }

  const rawData: ResumeBody = {
    name: textValue(info.name) || layout.headerLines[0] || '',
    contact: {
      email: layout.headerContact.email || textValue(info.email),
      phone: layout.headerContact.phone || textValue(info.phone),
      location: layout.headerContact.location || textValue(info.region),
      linkedin: layout.headerContact.linkedin || textValue(info.linkedin),
      ...(layout.headerContact.github ? { github: layout.headerContact.github } : {}),
      ...(layout.headerContact.website ? { website: layout.headerContact.website } : {}),
    },
    summary,
    skills,
    experience: mappedExperience,
    education: education.map((item, idx) => ({
      degree: textValue(item.degree),
      school: textValue(item.school),
      major: textValue(item.major),
      period: textValue(item.period) || [item.startYear, item.endYear].filter(Boolean).map(String).join(' - '),
      gpa: textValue(item.gpa),
      ...(textValue(item.location) ? { location: textValue(item.location) } : {}),
      ...(idx === 0 && layout.educationDetails.length ? { details: layout.educationDetails } : {}),
    })),
    projects: mappedProjects,
    certifications: dedupeStrings([
      ...(Array.isArray(profile.certificates) ? profile.certificates : []),
      ...(Array.isArray(profile.certifications) ? profile.certifications : []),
    ]),
    language: lang,
    has_original_summary: hasOriginalSummary,
    ...(layout.sectionOrder.length ? { section_order: layout.sectionOrder } : {}),
    ...(Object.keys(layout.sectionTitles).length ? { section_titles: layout.sectionTitles } : {}),
    ...(layout.skillGroups.length ? { skill_groups: layout.skillGroups } : {}),
    ...(layout.customSections.length ? { custom_sections: layout.customSections } : {}),
  };

  return sanitizeResumeForLanguage(rawData, lang, visualText);
}
