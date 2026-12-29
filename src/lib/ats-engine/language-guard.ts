// Language purity detection and sanitization for ATS resume optimization & export.
//
// Core invariant:
//   The resume's own language (detected from the candidate's original document) is strictly
//   decoupled from the UI display locale (`en` / `zh-TW` / `zh-CN`). An English resume must
//   never receive Chinese section headings, Chinese parser placeholders ("美国", "硕士"),
//   Chinese date words ("至今"), or Chinese full-width punctuation in its body or export.

import type { OptimizedResumeLike } from './render';

export type ResumeLang = 'en' | 'zh';

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_GLOBAL_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
const LATIN_GLOBAL_RE = /[A-Za-z]/g;
const FULLWIDTH_PUNCT_RE = /[，。；：、（）【】《》“”‘’？！]/;

const ZH_LOCATION_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:美国|美國)$/, 'United States'],
  [/^(?:英国|英國)$/, 'United Kingdom'],
  [/^(?:新加坡)$/, 'Singapore'],
  [/^(?:加拿大)$/, 'Canada'],
  [/^(?:香港|中国香港|中國香港)$/, 'Hong Kong'],
  [/^(?:澳大利亚|澳洲|澳大利亞)$/, 'Australia'],
  [/^(?:日本)$/, 'Japan'],
  [/^(?:德国|德國)$/, 'Germany'],
  [/^(?:法国|法國)$/, 'France'],
  [/^(?:荷兰|荷蘭)$/, 'Netherlands'],
  [/^(?:瑞士)$/, 'Switzerland'],
  [/^(?:爱尔兰|愛爾蘭)$/, 'Ireland'],
  [/^(?:韩国|韓國)$/, 'South Korea'],
  [/^(?:台湾|台灣|中国台湾)$/, 'Taiwan'],
  [/^(?:中国|中國|中国大陆|中国内地)$/, 'China'],
];

const ZH_DEGREE_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:博士|博士学位|博士學位)$/, 'Ph.D.'],
  [/^(?:硕士|碩士|研究生|硕士学位|碩士學位)$/, "Master's"],
  [/^(?:本科|学士|學士|本科学位|學士學位)$/, "Bachelor's"],
  [/^(?:大专|專科|专科)$/, 'Associate Degree'],
];

const ZH_PLACEHOLDER_RE = /^(?:通用|自定义目标|自訂目標|未命名|无|無|暂无|暫無|未知|未填写|未填寫|待补充|待補充|不限)$/;

/** Detect the candidate resume's primary language, resilient to small parser CJK leaks. */
export function detectResumeLanguage(text: string): ResumeLang {
  const source = String(text || '');
  const cjk = (source.match(CJK_GLOBAL_RE) || []).length;
  const latin = (source.match(LATIN_GLOBAL_RE) || []).length;
  if (cjk === 0) return 'en';
  if (cjk >= 12 && cjk * 3 >= latin) return 'zh';
  if (latin >= 20) return 'en';
  return cjk > latin ? 'zh' : 'en';
}

/** Detect language from structured resume data (ignoring section headings or UI locale). */
export function detectResumeDataLanguage(
  data: OptimizedResumeLike | null | undefined,
  fallbackText = '',
): ResumeLang {
  if (data?.language === 'en' || data?.language === 'zh') return data.language;
  const parts: string[] = [];
  if (data) {
    if (data.summary) parts.push(data.summary);
    (data.experience || []).forEach((e) => {
      if (e.title) parts.push(e.title);
      if (e.company) parts.push(e.company);
      (e.highlights || []).forEach((h) => parts.push(h));
    });
    (data.projects || []).forEach((p) => {
      if (p.name) parts.push(p.name);
      if (p.description) parts.push(p.description);
      (p.highlights || []).forEach((h) => parts.push(h));
    });
    (data.education || []).forEach((e) => {
      if (e.school) parts.push(e.school);
      if (e.major) parts.push(e.major);
    });
    (data.custom_sections || []).forEach((s) => {
      if (s.title) parts.push(s.title);
      (s.items || []).forEach((i) => parts.push(i));
      (s.entries || []).forEach((en) => {
        if (en.heading) parts.push(en.heading);
        (en.bullets || []).forEach((b) => parts.push(b));
      });
    });
    if (!parts.length && data.name) parts.push(data.name);
    if (!parts.length && Array.isArray(data.skills)) parts.push(data.skills.join(' '));
  }
  const combined = parts.join(' ').trim();
  return detectResumeLanguage(combined || fallbackText);
}

export function containsUnexpectedCjk(text: string, sourceText = ''): boolean {
  const value = String(text || '').trim();
  if (!value || !CJK_RE.test(value)) return false;
  if (!sourceText) return true;
  // Every CJK run in `value` must already exist in `sourceText` (e.g. a Chinese proper noun
  // kept verbatim from an otherwise English resume).
  const runs = value.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || [];
  return runs.some((run) => !sourceText.includes(run));
}

export function normalizeEnglishPunctuation(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (!FULLWIDTH_PUNCT_RE.test(trimmed) && !/(?:至今|现在|現在|目前)/.test(trimmed)) {
    return trimmed;
  }
  return trimmed
    .replace(/(?:至今|现在|現在|目前)/g, 'Present')
    .replace(/[，、]/g, ', ')
    .replace(/；/g, '; ')
    .replace(/：/g, ': ')
    .replace(/（/g, ' (')
    .replace(/）/g, ') ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/。/g, '.')
    .replace(/！/g, '!')
    .replace(/？/g, '?')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeEnglishDegree(value: string, sourceText = ''): string {
  const trimmed = normalizeEnglishPunctuation(value);
  if (!trimmed || !CJK_RE.test(trimmed)) return trimmed;
  if (sourceText && !containsUnexpectedCjk(trimmed, sourceText)) return trimmed;
  for (const [pattern, replacement] of ZH_DEGREE_MAP) {
    if (pattern.test(trimmed)) return replacement;
  }
  const stripped = trimmed.replace(CJK_GLOBAL_RE, '').replace(/\s{2,}/g, ' ').trim();
  return stripped;
}

function normalizeEnglishLocation(value: string, sourceText = ''): string {
  const trimmed = normalizeEnglishPunctuation(value);
  if (!trimmed) return '';
  if (ZH_PLACEHOLDER_RE.test(trimmed)) return '';
  if (!CJK_RE.test(trimmed)) return trimmed;
  // If a parser translated/inferred "美国" into user_info.region and it was never written in
  // the original English resume, drop it instead of inventing a country label in the header.
  if (sourceText && containsUnexpectedCjk(trimmed, sourceText)) {
    for (const [pattern] of ZH_LOCATION_MAP) {
      if (pattern.test(trimmed)) return '';
    }
    const stripped = trimmed.replace(CJK_GLOBAL_RE, '').replace(/^[,;\s/-]+|[,;\s/-]+$/g, '').trim();
    return stripped;
  }
  for (const [pattern, replacement] of ZH_LOCATION_MAP) {
    if (pattern.test(trimmed)) return replacement;
  }
  return trimmed;
}

function normalizeEnglishPeriod(value: string): string {
  const trimmed = normalizeEnglishPunctuation(value);
  if (!trimmed) return '';
  return trimmed
    .replace(/(\d+)\s*年\s*(\d+)\s*月/g, '$1.$2')
    .replace(/(\d+)\s*年/g, '$1')
    .replace(/(\d+)\s*(?:个|個)?月/g, '$1 months')
    .replace(CJK_GLOBAL_RE, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-–—\s]+|[-–—\s]+$/g, '')
    .trim();
}

function sanitizeEnglishShortField(value: string, sourceText = ''): string {
  const trimmed = normalizeEnglishPunctuation(value);
  if (!trimmed || ZH_PLACEHOLDER_RE.test(trimmed)) return '';
  if (!CJK_RE.test(trimmed)) return trimmed;
  if (sourceText && !containsUnexpectedCjk(trimmed, sourceText)) return trimmed;
  return trimmed.replace(CJK_GLOBAL_RE, '').replace(/\s{2,}/g, ' ').replace(/^[,;\s/-]+|[,;\s/-]+$/g, '').trim();
}

function sanitizeEnglishLine(value: string, sourceText = ''): string {
  const trimmed = normalizeEnglishPunctuation(value);
  if (!trimmed || ZH_PLACEHOLDER_RE.test(trimmed)) return '';
  if (!CJK_RE.test(trimmed)) return trimmed;
  if (sourceText && !containsUnexpectedCjk(trimmed, sourceText)) return trimmed;
  // If the line is predominantly Chinese (e.g. parser-translated highlight from an English PDF),
  // discard it so it cannot poison the English resume.
  const cjk = (trimmed.match(CJK_GLOBAL_RE) || []).length;
  const latin = (trimmed.match(LATIN_GLOBAL_RE) || []).length;
  if (cjk > latin) return '';
  return trimmed
    .replace(/\([^)]*[\u3400-\u9fff][^)]*\)/g, '')
    .replace(CJK_GLOBAL_RE, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Removes Chinese parser/LLM contamination from structured resume data when the candidate's
 * resume is in English, while leaving Chinese resumes untouched.
 */
export function sanitizeResumeForLanguage<T extends OptimizedResumeLike>(
  data: T,
  resumeLanguage: ResumeLang,
  sourceText = '',
): T {
  if (resumeLanguage !== 'en') return data;

  const out: T = JSON.parse(JSON.stringify(data));
  out.language = 'en';
  out.name = sanitizeEnglishShortField(out.name || '', sourceText) || out.name || '';
  out.contact = {
    ...(out.contact || { email: '', phone: '', location: '', linkedin: '' }),
    email: normalizeEnglishPunctuation(out.contact?.email || ''),
    phone: normalizeEnglishPunctuation(out.contact?.phone || ''),
    location: normalizeEnglishLocation(out.contact?.location || '', sourceText),
    linkedin: normalizeEnglishPunctuation(out.contact?.linkedin || ''),
    ...(out.contact?.github ? { github: normalizeEnglishPunctuation(out.contact.github) } : {}),
    ...(out.contact?.website ? { website: normalizeEnglishPunctuation(out.contact.website) } : {}),
  };

  out.summary = sanitizeEnglishLine(out.summary || '', sourceText);

  out.skills = (out.skills || [])
    .map((item) => sanitizeEnglishLine(item, sourceText))
    .filter(Boolean);

  if (Array.isArray(out.skill_groups)) {
    out.skill_groups = out.skill_groups
      .map((group) => ({
        category: sanitizeEnglishShortField(group.category || '', sourceText),
        items: (group.items || []).map((item) => sanitizeEnglishLine(item, sourceText)).filter(Boolean),
      }))
      .filter((group) => group.items.length > 0);
  }

  out.experience = (out.experience || [])
    .map((entry) => ({
      ...entry,
      title: sanitizeEnglishShortField(entry.title || '', sourceText),
      company: sanitizeEnglishShortField(entry.company || '', sourceText),
      location: normalizeEnglishLocation(entry.location || '', sourceText),
      period: normalizeEnglishPeriod(entry.period || ''),
      highlights: (entry.highlights || [])
        .map((line) => sanitizeEnglishLine(line, sourceText))
        .filter(Boolean),
    }))
    .filter((entry) => entry.title || entry.company || (entry.highlights?.length ?? 0) > 0);

  out.education = (out.education || [])
    .map((entry) => ({
      ...entry,
      degree: normalizeEnglishDegree(entry.degree || '', sourceText),
      school: sanitizeEnglishShortField(entry.school || '', sourceText),
      major: sanitizeEnglishShortField(entry.major || '', sourceText),
      period: normalizeEnglishPeriod(entry.period || ''),
      gpa: sanitizeEnglishShortField(entry.gpa || '', sourceText),
      ...(entry.location ? { location: normalizeEnglishLocation(entry.location, sourceText) } : {}),
      ...(Array.isArray(entry.details)
        ? { details: entry.details.map((d) => sanitizeEnglishLine(d, sourceText)).filter(Boolean) }
        : {}),
    }))
    .filter((entry) => entry.school || entry.degree || entry.major);

  out.projects = (out.projects || [])
    .map((entry) => ({
      ...entry,
      name: sanitizeEnglishShortField(entry.name || '', sourceText),
      role: sanitizeEnglishShortField(entry.role || '', sourceText),
      period: normalizeEnglishPeriod(entry.period || ''),
      description: sanitizeEnglishLine(entry.description || '', sourceText),
      highlights: (entry.highlights || [])
        .map((line) => sanitizeEnglishLine(line, sourceText))
        .filter(Boolean),
    }))
    .filter((entry) => entry.name || entry.description || (entry.highlights?.length ?? 0) > 0);

  out.certifications = (out.certifications || [])
    .map((item) => sanitizeEnglishLine(item, sourceText))
    .filter(Boolean);

  if (Array.isArray(out.custom_sections)) {
    out.custom_sections = out.custom_sections
      .map((sec) => ({
        ...sec,
        title: sanitizeEnglishShortField(sec.title || '', sourceText) || sec.title || '',
        items: (sec.items || []).map((item) => sanitizeEnglishLine(item, sourceText)).filter(Boolean),
        entries: (sec.entries || [])
          .map((en) => ({
            ...en,
            heading: sanitizeEnglishShortField(en.heading || '', sourceText),
            subheading: sanitizeEnglishShortField(en.subheading || '', sourceText),
            location: normalizeEnglishLocation(en.location || '', sourceText),
            period: normalizeEnglishPeriod(en.period || ''),
            bullets: (en.bullets || []).map((b) => sanitizeEnglishLine(b, sourceText)).filter(Boolean),
          }))
          .filter((en) => en.heading || en.subheading || en.bullets.length > 0),
      }))
      .filter((sec) => sec.title && (sec.items.length > 0 || sec.entries.length > 0));
  }

  return out;
}

const DEFAULT_HEADINGS: Record<string, { en: string; zh: string }> = {
  summary: { en: 'Summary', zh: '个人简介' },
  education: { en: 'Education', zh: '教育背景' },
  experience: { en: 'Experience', zh: '工作经历' },
  projects: { en: 'Projects', zh: '项目经历' },
  skills: { en: 'Skills', zh: '专业技能' },
  certifications: { en: 'Certifications', zh: '证书与荣誉' },
};

/** Resolve a section heading strictly in the resume's own language (never UI locale). */
export function resolveResumeSectionHeading(
  key: string,
  resumeLanguage: ResumeLang,
  originalTitles?: Record<string, string> | null,
): string {
  const custom = originalTitles && typeof originalTitles[key] === 'string' ? originalTitles[key].trim() : '';
  if (custom) {
    if (resumeLanguage === 'en' && CJK_RE.test(custom)) {
      return DEFAULT_HEADINGS[key]?.en || key;
    }
    return custom;
  }
  const fallback = DEFAULT_HEADINGS[key];
  if (fallback) return resumeLanguage === 'zh' ? fallback.zh : fallback.en;
  return key;
}
