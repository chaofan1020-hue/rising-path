import { z } from 'zod';

const contactSchema = z.object({
  email: z.string().default(''),
  phone: z.string().default(''),
  location: z.string().default(''),
  linkedin: z.string().default(''),
  github: z.string().optional(),
  website: z.string().optional(),
});

const experienceSchema = z.object({
  title: z.string().default(''),
  company: z.string().default(''),
  location: z.string().default(''),
  period: z.string().default(''),
  highlights: z.array(z.string()).default([]),
});

const educationSchema = z.object({
  degree: z.string().default(''),
  school: z.string().default(''),
  major: z.string().default(''),
  period: z.string().default(''),
  gpa: z.string().default(''),
  location: z.string().optional(),
  details: z.array(z.string()).optional(),
});

const projectSchema = z.object({
  name: z.string().default(''),
  role: z.string().default(''),
  period: z.string().default(''),
  description: z.string().default(''),
  highlights: z.array(z.string()).default([]),
});

const skillGroupSchema = z.object({
  category: z.string().default(''),
  items: z.array(z.string()).default([]),
});

const customSectionEntrySchema = z.object({
  heading: z.string().default(''),
  subheading: z.string().default(''),
  location: z.string().default(''),
  period: z.string().default(''),
  bullets: z.array(z.string()).default([]),
});

const customSectionSchema = z.object({
  id: z.string().default(''),
  title: z.string().default(''),
  items: z.array(z.string()).default([]),
  entries: z.array(customSectionEntrySchema).default([]),
});

const changeItemSchema = z.object({
  id: z.string().trim().min(1).max(100),
  section: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  before: z.string().max(2000),
  after: z.string().trim().min(1).max(2000),
  rationale: z.string().trim().min(1).max(1000),
  /** Verbatim original-resume wording this rewrite is based on. Empty means the model gave none. */
  evidence: z.string().max(2000).optional(),
  /** JD keywords this rewrite aligns with; used by the provenance check. */
  jd_keywords: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  /** Optional structural node coordinate (e.g. `experience[0].highlights[1]`) for exact in-place patching. */
  target_node: z.string().trim().max(120).optional(),
});

export const optimizationChangeStateSchema = changeItemSchema.extend({
  // Relax title/rationale on PATCH so legacy or sparse change items never fail save validation with 400.
  title: z.string().trim().max(200).default(''),
  rationale: z.string().trim().max(1000).default(''),
  // `skipped` is what the workspace client sends for a change the user turned off; without it
  // every partially-accepted save was rejected by validation with a generic 400.
  status: z.enum(['pending', 'accepted', 'rejected', 'skipped']),
});

export type OptimizationChange = z.infer<typeof optimizationChangeStateSchema>;

export const optimizedResumeSchema = z.object({
  name: z.string().default(''),
  contact: contactSchema.default({
    email: '',
    phone: '',
    location: '',
    linkedin: '',
  }),
  summary: z.string().default(''),
  skills: z.array(z.string()).default([]),
  experience: z.array(experienceSchema).default([]),
  education: z.array(educationSchema).default([]),
  projects: z.array(projectSchema).default([]),
  certifications: z.array(z.string()).default([]),
  language: z.enum(['en', 'zh']).optional(),
  has_original_summary: z.boolean().optional(),
  section_order: z.array(z.string()).optional(),
  section_titles: z.record(z.string(), z.string()).optional(),
  skill_groups: z.array(skillGroupSchema).optional(),
  custom_sections: z.array(customSectionSchema).optional(),
  change_items: z.array(changeItemSchema).default([]),
});

export type SkillGroup = z.infer<typeof skillGroupSchema>;
export type CustomSectionEntry = z.infer<typeof customSectionEntrySchema>;
export type CustomSection = z.infer<typeof customSectionSchema>;

export type OptimizedResumeData = z.infer<typeof optimizedResumeSchema>;

export const OPTIMIZED_RESUME_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string' },
    contact: {
      type: 'object',
      additionalProperties: false,
      properties: {
        email: { type: 'string' },
        phone: { type: 'string' },
        location: { type: 'string' },
        linkedin: { type: 'string' },
      },
      required: ['email', 'phone', 'location', 'linkedin'],
    },
    summary: { type: 'string' },
    skills: { type: 'array', items: { type: 'string' } },
    experience: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string' },
          company: { type: 'string' },
          location: { type: 'string' },
          period: { type: 'string' },
          highlights: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'company', 'location', 'period', 'highlights'],
      },
    },
    education: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          degree: { type: 'string' },
          school: { type: 'string' },
          major: { type: 'string' },
          period: { type: 'string' },
          gpa: { type: 'string' },
        },
        required: ['degree', 'school', 'major', 'period', 'gpa'],
      },
    },
    projects: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          role: { type: 'string' },
          period: { type: 'string' },
          description: { type: 'string' },
          highlights: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'role', 'period', 'description', 'highlights'],
      },
    },
    certifications: { type: 'array', items: { type: 'string' } },
    change_items: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 100 },
          section: { type: 'string', minLength: 1, maxLength: 100 },
          title: { type: 'string', minLength: 1, maxLength: 200 },
          before: { type: 'string', maxLength: 2000 },
          after: { type: 'string', minLength: 1, maxLength: 2000 },
          rationale: { type: 'string', minLength: 1, maxLength: 1000 },
          evidence: { type: 'string', maxLength: 2000 },
          jd_keywords: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 80 } },
        },
        required: ['id', 'section', 'title', 'before', 'after', 'rationale', 'evidence', 'jd_keywords'],
      },
    },
  },
  required: [
    'name',
    'contact',
    'summary',
    'skills',
    'experience',
    'education',
    'projects',
    'certifications',
    'change_items',
  ],
};

function formatStructuredEntry(entry: Record<string, unknown>): string {
  const head = [
    entry.name ?? entry.title ?? entry.degree ?? entry.school,
    entry.role ?? entry.company ?? entry.major,
    entry.location,
    entry.period,
  ]
    .map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''))
    .filter(Boolean)
    .join(' · ');
  const desc = typeof entry.description === 'string' ? entry.description.trim() : '';
  const rawHighlights = Array.isArray(entry.highlights)
    ? entry.highlights
    : Array.isArray(entry.outcomes)
      ? entry.outcomes
      : [];
  const bullets = rawHighlights
    .map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : ''))
    .filter(Boolean)
    .map((x) => `- ${x}`);
  const lines = [head, desc, ...bullets].filter(Boolean);
  if (lines.length > 0) return lines.join('\n');
  return Object.entries(entry)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.map(String).join(', ') : String(v)}`)
    .join('\n');
}

/**
 * Models occasionally serialize a whole projects/experience/skills array into
 * change_items[].before or .after as raw JSON text. Convert any structured JSON
 * payload into readable plain resume text so raw syntax never reaches the UI.
 */
export function normalizeChangeItemText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const startsJson = (trimmed.startsWith('[') && trimmed.endsWith(']'))
    || (trimmed.startsWith('{') && trimmed.endsWith('}'));
  if (!startsJson) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      if (parsed.every((item) => typeof item === 'string' || typeof item === 'number')) {
        return parsed.map((item) => String(item).trim()).filter(Boolean).join(', ').slice(0, 2000);
      }
      const formatted = parsed
        .map((item) => (item && typeof item === 'object' && !Array.isArray(item)
          ? formatStructuredEntry(item as Record<string, unknown>)
          : String(item ?? '').trim()))
        .filter(Boolean)
        .join('\n\n')
        .trim();
      return formatted ? formatted.slice(0, 2000) : trimmed;
    }
    if (parsed && typeof parsed === 'object') {
      const formatted = formatStructuredEntry(parsed as Record<string, unknown>).trim();
      return formatted ? formatted.slice(0, 2000) : trimmed;
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

export function parseOptimizedResume(raw: string): OptimizedResumeData {
  const normalized = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let parsed: OptimizedResumeData;
  try {
    parsed = optimizedResumeSchema.parse(JSON.parse(normalized));
  } catch (firstError) {
    const start = normalized.indexOf('{');
    const end = normalized.lastIndexOf('}');
    if (start < 0 || end <= start) throw firstError;
    parsed = optimizedResumeSchema.parse(JSON.parse(normalized.slice(start, end + 1)));
  }

  return {
    ...parsed,
    change_items: parsed.change_items.map((item) => ({
      ...item,
      before: normalizeChangeItemText(item.before),
      after: normalizeChangeItemText(item.after) || item.after,
    })),
  };
}
