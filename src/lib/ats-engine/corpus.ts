// Resume text → section-tagged corpus.
//
// The engine needs two things from a resume: which section a keyword appears in (a skill in
// "Skills" is weaker evidence than the same skill inside an experience bullet), and the
// experience / project bullets that impact analysis rewrites. `parsed_content` gives the raw
// text; the structured `profile` gives cleaner entries when the parser produced them, so both
// are merged — a keyword found in either place counts, labelled with the section it came from.

import { detectLanguage, normalizeLines } from './lexicon';
import type { OptimizedResumeLike } from './render';
import type { ResumeSectionKey } from './types';

export interface ResumeSection {
  key: ResumeSectionKey;
  title: string;
  text: string;
}

export interface ResumeEntry {
  section: 'experience' | 'projects';
  heading: string;
  description?: string;
  bullets: string[];
}

export interface ResumeCorpus {
  sections: ResumeSection[];
  entries: ResumeEntry[];
  plainText: string;
  language: 'zh' | 'en' | 'mixed';
  headingCount: number;
}

const SECTION_ORDER: ResumeSectionKey[] = [
  'summary', 'experience', 'projects', 'skills', 'education', 'certifications', 'other',
];

const SECTION_TITLES: Record<ResumeSectionKey, string> = {
  summary: '个人简介',
  experience: '经历',
  projects: '项目',
  skills: '技能',
  education: '教育',
  certifications: '证书',
  other: '其他',
};

const HEADING_RULES: Array<{ key: ResumeSectionKey; pattern: RegExp }> = [
  { key: 'summary', pattern: /^(?:summary|professional\s+summary|executive\s+summary|profile|objective|career\s+objective|about\s*me|personal\s+statement|个人简介|自我评价|个人总结|求职意向)$/i },
  { key: 'experience', pattern: /^(?:work\s+experience|professional\s+experience|relevant\s+experience|experience|employment(?:\s+history)?|internships?|research\s+experience|industry\s+experience|工作经历|实习经历|相关经历|实践经历|工作与实习经历|经历)$/i },
  { key: 'projects', pattern: /^(?:projects?|project\s+experience|selected\s+projects?|academic\s+projects?|research\s+projects?|personal\s+projects?|项目经历|项目经验|科研经历|科研项目)$/i },
  { key: 'skills', pattern: /^(?:technical\s+skills|skills?(?:\s*(?:&|and)\s*(?:tools|technologies|interests|languages))?|technologies|core\s+competencies|tech\s+stack|技术栈|专业技能|技能清单|技能|专业能力)$/i },
  { key: 'education', pattern: /^(?:education(?:\s+background)?|academic\s+background|教育背景|教育经历)$/i },
  { key: 'certifications', pattern: /^(?:certifications?|certificates?|licenses?(?:\s*(?:&|and)\s*certifications?)?|证书|证书资质)$/i },
];

export function classifySectionHeading(line: string): ResumeSectionKey | null {
  return headingKey(line);
}

const BULLET = /^\s*(?:[-•*·▪◦‣]|\d+[.)、]|[（(]\d+[)）]|●)\s*/;

function headingKey(line: string): ResumeSectionKey | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 60) return null;
  if (/[。.!?！？]\s*$/.test(trimmed) && !/[:：]\s*$/.test(trimmed)) return null;
  const probe = trimmed.replace(/[:：]\s*$/, '').trim();
  for (const rule of HEADING_RULES) {
    if (rule.pattern.test(probe)) return rule.key;
  }
  return null;
}

function emptySection(): Record<ResumeSectionKey, string[]> {
  return {
    summary: [], experience: [], projects: [], skills: [], education: [], certifications: [], other: [],
  };
}

export function splitSections(text: string): { sections: ResumeSection[]; headingCount: number } {
  const lines = normalizeLines(text);
  const bucket = emptySection();
  const seen = new Set<ResumeSectionKey>();
  let current: ResumeSectionKey = 'other';
  let headingCount = 0;
  lines.forEach((line) => {
    const key = headingKey(line);
    if (key) {
      current = key;
      seen.add(key);
      headingCount += 1;
      return;
    }
    if (line.trim()) bucket[current].push(line);
  });
  return {
    headingCount,
    sections: SECTION_ORDER
      .filter((key) => bucket[key].length)
      .map((key) => ({ key, title: SECTION_TITLES[key], text: bucket[key].join('\n') })),
  };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter(Boolean) : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function recordList(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    : [];
}

function periodOf(item: Record<string, unknown>): string {
  const period = textOf(item.period);
  if (period) return period;
  const start = textOf(item.startDate) || (item.startYear === undefined ? '' : String(item.startYear));
  const end = textOf(item.endDate) || (item.endYear === undefined ? '' : String(item.endYear));
  return [start, end].filter(Boolean).join(' – ');
}

function profileEntries(profile: Record<string, unknown>): { entries: ResumeEntry[]; blocks: Record<string, string[]> } {
  const entries: ResumeEntry[] = [];
  const blocks: Record<string, string[]> = { experience: [], projects: [], skills: [], education: [], certifications: [], summary: [] };
  const work = [
    ...recordList(profile.workExperience),
    ...recordList(profile.internships),
    ...recordList(profile.experience),
  ];
  work.forEach((item) => {
    const heading = [textOf(item.role) || textOf(item.title), textOf(item.company), periodOf(item)]
      .filter(Boolean).join(' · ');
    const bullets = stringList(item.highlights);
    if (!heading && !bullets.length) return;
    entries.push({ section: 'experience', heading, bullets });
    if (heading) blocks.experience.push(heading);
    blocks.experience.push(...bullets);
  });
  recordList(profile.projects).forEach((item) => {
    const heading = [textOf(item.name), textOf(item.role), periodOf(item)].filter(Boolean).join(' · ');
    const bullets = [...stringList(item.outcomes), ...stringList(item.highlights)];
    const description = textOf(item.description);
    const stack = stringList(item.techStack).join(', ') || description;
    if (!heading && !bullets.length && !stack) return;
    // Include substantive prose descriptions when bullets are absent so project impact & relevance
    // are evaluated symmetrically instead of dropping to zero.
    const effectiveBullets = bullets.length
      ? bullets
      : (description && description.length >= 24 && /\s/.test(description) && !/^[^.!?。！？]+,\s*[^.!?。！？]+,\s*[^.!?。！？]+$/.test(description)
        ? [description]
        : []);
    entries.push({
      section: 'projects',
      heading,
      ...(description ? { description } : {}),
      bullets: effectiveBullets,
    });
    if (heading) blocks.projects.push(heading);
    if (stack) blocks.projects.push(stack);
    blocks.projects.push(...bullets);
  });
  blocks.skills.push(...stringList(profile.skills));
  recordList(profile.skill_groups).forEach((group) => {
    const cat = textOf(group.category);
    const items = stringList(group.items);
    if (items.length) blocks.skills.push(cat ? `${cat}: ${items.join(', ')}` : items.join(', '));
  });
  recordList(profile.education).forEach((item) => {
    const line = [textOf(item.school), textOf(item.degree), textOf(item.major), textOf(item.location), periodOf(item), textOf(item.gpa)]
      .filter(Boolean).join(' · ');
    if (line) blocks.education.push(line);
    stringList(item.details).forEach((d) => blocks.education.push(d));
  });
  blocks.certifications.push(...stringList(profile.certificates), ...stringList(profile.certifications));
  blocks.summary.push(textOf(profile.summary), textOf(profile.objective));
  recordList(profile.custom_sections).forEach((sec) => {
    const title = textOf(sec.title);
    const mappedKey = headingKey(title) || 'other';
    const targetBucket = blocks[mappedKey] || (blocks.other ?? (blocks.other = []));
    if (title) targetBucket.push(title);
    const items = stringList(sec.items);
    targetBucket.push(...items);
    const secEntries = recordList(sec.entries);
    secEntries.forEach((en) => {
      const enHead = [textOf(en.heading), textOf(en.subheading), textOf(en.location), textOf(en.period)].filter(Boolean).join(' · ');
      const enBullets = stringList(en.bullets);
      if (enHead) targetBucket.push(enHead);
      targetBucket.push(...enBullets);
      if ((mappedKey === 'experience' || mappedKey === 'projects' || /research|leadership|activit|volunteer|teaching|publication/i.test(title)) && enBullets.length) {
        entries.push({
          section: mappedKey === 'projects' ? 'projects' : 'experience',
          heading: enHead || title,
          bullets: enBullets,
        });
      }
    });
  });
  return { entries, blocks };
}

/** Text-layer entries, used when the structured profile has no work/project entries. */
export function textEntries(section: ResumeSection): ResumeEntry[] {
  const entries: ResumeEntry[] = [];
  let current: ResumeEntry | null = null;
  section.text.split(/\n/).forEach((line) => {
    if (!line.trim()) return;
    if (BULLET.test(line)) {
      const bullet = line.replace(BULLET, '').trim();
      if (!bullet) return;
      if (!current) {
        current = { section: section.key === 'projects' ? 'projects' : 'experience', heading: '', bullets: [] };
        entries.push(current);
      }
      current.bullets.push(bullet);
      return;
    }
    current = {
      section: section.key === 'projects' ? 'projects' : 'experience',
      heading: line.trim(),
      bullets: [],
    };
    entries.push(current);
  });
  return entries.filter((entry) => entry.heading || entry.bullets.length);
}

export interface CorpusInput {
  parsedContent?: unknown;
  profile?: unknown;
  /** Structured resume data (`original_data` / `OptimizedResumeLike`) — used when `profile` is absent (e.g. re-scoring an optimisation row). */
  structuredData?: OptimizedResumeLike | null;
  userInfo?: unknown;
}

export function buildResumeCorpus(input: CorpusInput): ResumeCorpus {
  const parsedContent = textOf(input.parsedContent);
  const rawProfile = input.profile && typeof input.profile === 'object' && !Array.isArray(input.profile)
    ? input.profile as Record<string, unknown>
    : null;
  const rawStructured = input.structuredData && typeof input.structuredData === 'object' && !Array.isArray(input.structuredData)
    ? input.structuredData as Record<string, unknown>
    : null;
  const profile = rawProfile && Object.keys(rawProfile).length
    ? rawProfile
    : (rawStructured || {});
  const userInfo = input.userInfo && typeof input.userInfo === 'object' && !Array.isArray(input.userInfo)
    ? input.userInfo as Record<string, unknown>
    : {};

  const { sections, headingCount } = splitSections(parsedContent);
  const byKey = new Map(sections.map((section) => [section.key, section]));
  const structured = profileEntries(profile);

  // Structured content is appended, never replaced: a keyword that only survives in the raw
  // text still counts, and duplicate mentions do not change a boolean match.
  Object.entries(structured.blocks).forEach(([key, lines]) => {
    if (!lines.length) return;
    const sectionKey = key as ResumeSectionKey;
    const extra = lines.filter(Boolean).join('\n');
    const existing = byKey.get(sectionKey);
    if (existing) {
      existing.text = `${existing.text}\n${extra}`;
    } else {
      const created = { key: sectionKey, title: SECTION_TITLES[sectionKey], text: extra };
      sections.push(created);
      byKey.set(sectionKey, created);
    }
  });

  const structuredContact = input.structuredData?.contact || {};
  const contactLines = [
    textOf(userInfo.name) || textOf(input.structuredData?.name),
    textOf(userInfo.email) || textOf(structuredContact.email),
    textOf(userInfo.phone) || textOf(structuredContact.phone),
    textOf(structuredContact.location),
    textOf(structuredContact.linkedin),
    textOf(structuredContact.github),
    textOf(structuredContact.website),
  ].filter(Boolean).join(' ');
  if (contactLines) {
    const existing = byKey.get('other');
    if (existing) {
      existing.text = `${contactLines}\n${existing.text}`;
    } else if (!parsedContent) {
      const created = { key: 'other' as ResumeSectionKey, title: SECTION_TITLES.other, text: contactLines };
      sections.push(created);
      byKey.set('other', created);
    }
  }

  const ordered = SECTION_ORDER
    .map((key) => byKey.get(key))
    .filter((section): section is ResumeSection => Boolean(section && section.text.trim()))
    .map((section) => ({ ...section, text: section.text.trim() }));

  const entries: ResumeEntry[] = structured.entries.length
    ? structured.entries
    : ordered
      .filter((section) => section.key === 'experience' || section.key === 'projects')
      .flatMap((section) => textEntries(section));

  const plainText = ordered.map((section) => section.text).join('\n');
  const structuredHeadingCount = ordered.filter((section) => section.key !== 'other').length;
  return {
    sections: ordered,
    entries,
    plainText,
    language: detectLanguage(plainText || String(contactLines)),
    headingCount: parsedContent ? headingCount : structuredHeadingCount,
  };
}

/** Section keys where a keyword was found; `experience` / `projects` are the strong evidence. */
export function locateSections(corpus: ResumeCorpus, keyword: string): ResumeSectionKey[] {
  const matcher = keyword.trim().toLowerCase();
  if (!matcher) return [];
  return corpus.sections
    .filter((section) => section.text.toLowerCase().includes(matcher))
    .map((section) => section.key);
}

export const EVIDENCE_SECTIONS: ReadonlySet<ResumeSectionKey> = new Set<ResumeSectionKey>(['experience', 'projects']);
