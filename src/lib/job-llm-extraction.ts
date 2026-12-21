/**
 * Grounded LLM extraction for job descriptions (layer 1, step 3).
 *
 * The paragraph parser handles bullet-shaped bodies, but it cannot classify
 * prose and never writes a summary. This layer has a cheap model read one
 * unique JD and return strict JSON where every value quotes a verbatim sentence
 * from that same body; anything without a matching quote becomes `null`.
 *
 * Rules baked in below: extractive only (salary/deadline/visa/years are never
 * inferred), additive writes (existing sections/facets survive), and idempotent
 * output (same prompt version + same body hash -> no patch).
 */
import { createHash } from 'node:crypto';

import {
  cleanDirtyJdText,
  hasConflictingWorkplaceModes,
  isGenericNoiseSkill,
} from './job-jd-cleaner';
import type { StructuredRequirements } from './job-requirements-structure';
import type { LlmMode } from './job-llm-prompts';
import { parseSponsorshipFromText } from './job-sponsorship-parser';

export {
  EXTRACTION_PROMPT,
  EXTRACTION_V2_PROMPT,
  LLM_EXTRACTION_V2_VERSION,
  LLM_EXTRACTION_VERSION,
  LLM_META_VERSION,
  META_EXTRACTION_PROMPT,
} from './job-llm-prompts';
export type { LlmMode };
/** Sections the model may emit. `benefits` stays with the paragraph parser. */
export const LLM_SECTION_KEYS = ['responsibilities', 'requirements', 'preferred', 'physical'] as const;
export type LlmSectionKey = (typeof LLM_SECTION_KEYS)[number];
export const LLM_META_KEYS = [
  'workplace_mode', 'experience_band', 'min_years_exp', 'salary_quote', 'start_term', 'visa_statement',
] as const;
export type LlmMetaKey = (typeof LLM_META_KEYS)[number];
export const WORKPLACE_MODES = ['onsite', 'hybrid', 'remote'] as const;
export type WorkplaceMode = (typeof WORKPLACE_MODES)[number];
export const EXPERIENCE_BANDS = ['new_grad', 'intern', 'mid', 'senior'] as const;
export type ExperienceBand = (typeof EXPERIENCE_BANDS)[number];
export const VISA_STATEMENTS = ['sponsor', 'no_sponsorship', 'clearance', 'unknown'] as const;
export type VisaStatement = (typeof VISA_STATEMENTS)[number];
export interface LlmMeta {
  workplace_mode: WorkplaceMode | null;
  experience_band: ExperienceBand | null;
  min_years_exp: number | null;
  salary_quote: string | null;
  start_term: string | null;
  visa_statement: VisaStatement | null;
}
/** One model-returned value plus the JD sentence that supposedly backs it. */
export interface RawField { value?: unknown; evidence?: unknown }
export interface RawExtraction {
  summary?: RawField | null;
  sections?: Partial<Record<LlmSectionKey, RawField[] | null>>;
  skills?: RawField[] | null;
  meta?: Partial<Record<LlmMetaKey, RawField | null>>;
}
/** Values that passed the evidence check, plus what was dropped and why. */
export interface VerifiedExtraction {
  summary: string | null;
  sections: Partial<Record<LlmSectionKey, string[]>>;
  skills: string[];
  meta: LlmMeta;
  /** Field path (e.g. `sections.preferred[2]`) -> verbatim quote. */
  evidence: Record<string, string>;
  /** Field paths whose quote was missing or not found in the body. */
  rejected: string[];
}
export interface LlmStructuredPayload {
  version: string;
  /** Which prompt produced this block; absent means `full` (pre-mode rows). */
  mode?: LlmMode;
  at: string;
  input_hash: string;
  summary: string | null;
  /** Omitted by a meta-mode pass that found nothing to keep. */
  sections?: Partial<Record<LlmSectionKey, string[]>>;
  skills: string[];
  meta: LlmMeta;
  evidence: Record<string, string>;
}
export interface LlmStructuredRequirements extends StructuredRequirements {
  llm?: LlmStructuredPayload | null;
}
const MIN_YEARS_LIMIT = 50;
const MAX_SUMMARY_CHARS = 600;
const MAX_ITEM_CHARS = 400;
const MAX_SKILL_CHARS = 80;
const MAX_QUOTE_CHARS = 200;
const MAX_START_TERM_CHARS = 80;
const MAX_SECTION_ITEMS = 25;
const MAX_SKILLS = 30;
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013',
  hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', middot: '\u00b7',
};
function decodeCodePoint(value: number): string {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return '';
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}
/**
 * Strip markup and entities, collapse whitespace. Evidence is matched against
 * this stable form, so tag noise and line wrapping never cause a rejection.
 */
export function normalizeJdText(html: string): string {
  if (!html) return '';
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]{0,500}>/g, ' ');
  // Some collectors store escaped markup (`&lt;li&gt;`); decode, then strip the
  // tags that just became visible.
  text = text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => decodeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => decodeCodePoint(Number(dec)))
    .replace(/&([a-z][a-z0-9]*);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/<[^>]{0,500}>/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/gi, '');
  return cleanDirtyJdText(text).replace(/\s+/g, ' ').trim();
}

/** SHA-256 of the normalised body; the CLI's dedupe/cache key. */
export function hashJdText(text: string): string {
  return createHash('sha256').update(normalizeJdText(text), 'utf8').digest('hex');
}

function cleanValue(value: unknown, maxChars: number): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || text.length > maxChars) return null;
  return text;
}
function quoteFor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return normalizeJdText(value) || null;
}
function stripFence(text: string): string | null {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return match ? match[1].trim() : null;
}
/** First balanced `{...}` block, so prose before/after the JSON is tolerated. */
function balancedObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && --depth === 0) return text.slice(start, index + 1);
  }
  return null;
}
function parseCandidate(text: string): unknown {
  const attempts = [text.trim()];
  const fenced = stripFence(text);
  if (fenced) attempts.push(fenced);
  const balanced = balancedObject(text);
  if (balanced) attempts.push(balanced);
  for (const candidate of attempts) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next shape.
    }
  }
  return null;
}
function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
function readField(node: unknown): RawField | null {
  if (node === null || node === undefined) return null;
  const record = asRecord(node);
  if (record) return { value: record.value, evidence: record.evidence };
  // A bare scalar is kept so it fails the evidence check (and is counted).
  return { value: node };
}
function readFieldList(node: unknown): RawField[] | null {
  if (!Array.isArray(node)) return null;
  return node.map((item) => readField(item)).filter((item): item is RawField => item !== null);
}
/**
 * Parse a model response into the shape `verifyEvidence` expects. Returns null
 * for prose-only output and for JSON that is not an extraction object, so the
 * caller counts a parse failure instead of writing junk.
 */
export function parseExtractionPayload(text: string): RawExtraction | null {
  if (!text || typeof text !== 'string') return null;
  const root = asRecord(parseCandidate(text));
  if (!root) return null;
  const result: RawExtraction = {};
  let known = 0;
  if ('summary' in root) {
    result.summary = readField(root.summary);
    known += 1;
  }
  const sections = asRecord(root.sections);
  if (sections) {
    const out: Partial<Record<LlmSectionKey, RawField[] | null>> = {};
    for (const key of LLM_SECTION_KEYS) {
      if (!(key in sections)) continue;
      const list = readFieldList(sections[key]);
      if (list) out[key] = list;
      known += 1;
    }
    result.sections = out;
  }
  if ('skills' in root) {
    const list = readFieldList(root.skills);
    if (list) result.skills = list;
    known += 1;
  }
  const meta = asRecord(root.meta);
  if (meta) {
    const out: Partial<Record<LlmMetaKey, RawField | null>> = {};
    for (const key of LLM_META_KEYS) {
      if (!(key in meta)) continue;
      out[key] = readField(meta[key]);
      known += 1;
    }
    result.meta = out;
  }
  return known > 0 ? result : null;
}
function isEnumValue<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}
/**
 * Independent per-field verification. `sourceText` should be the normalised
 * body the model was shown; quotes are normalised again so whitespace and
 * residual tags never cause a false rejection.
 */
export function verifyEvidence(raw: RawExtraction, sourceText: string): VerifiedExtraction {
  const source = normalizeJdText(sourceText);
  const rejected: string[] = [];
  const evidence: Record<string, string> = {};
  const accept = (path: string, field: RawField, maxChars: number): string | null => {
    const value = cleanValue(field.value, maxChars);
    const quote = quoteFor(field.evidence);
    if (!value || !quote || !source.includes(quote)) {
      rejected.push(path);
      return null;
    }
    evidence[path] = quote;
    return value;
  };
  const summary = raw.summary ? accept('summary', raw.summary, MAX_SUMMARY_CHARS) : null;
  const sections: Partial<Record<LlmSectionKey, string[]>> = {};
  for (const key of LLM_SECTION_KEYS) {
    const list = raw.sections?.[key];
    if (!Array.isArray(list)) continue;
    const accepted: string[] = [];
    list.forEach((field, index) => {
      const path = `sections.${key}[${index}]`;
      const value = accept(path, field, MAX_ITEM_CHARS);
      if (!value) return;
      if (value.length < 2 || accepted.includes(value)) {
        delete evidence[path];
        return;
      }
      accepted.push(value);
    });
    if (accepted.length > 0) sections[key] = accepted.slice(0, MAX_SECTION_ITEMS);
  }
  const skills: string[] = [];
  (raw.skills ?? []).forEach((field, index) => {
    const path = `skills[${index}]`;
    const value = accept(path, field, MAX_SKILL_CHARS);
    if (!value) return;
    if (isGenericNoiseSkill(value)) {
      delete evidence[path];
      rejected.push(path);
      return;
    }
    if (skills.includes(value) || skills.length >= MAX_SKILLS) {
      delete evidence[path];
      return;
    }
    skills.push(value);
  });
  const meta: LlmMeta = {
    workplace_mode: null, experience_band: null, min_years_exp: null,
    salary_quote: null, start_term: null, visa_statement: null,
  };
  const metaField = (key: LlmMetaKey): RawField | null => raw.meta?.[key] ?? null;
  const enumField = <T extends string>(path: string, field: RawField | null, allowed: readonly T[]): T | null => {
    if (!field) return null;
    const quote = quoteFor(field.evidence);
    if (isEnumValue(field.value, allowed) && quote && source.includes(quote)) {
      evidence[path] = quote;
      return field.value;
    }
    rejected.push(path);
    return null;
  };
  const textField = (
    path: string, field: RawField | null, maxChars: number, predicate?: (value: string) => boolean,
  ): string | null => {
    if (!field) return null;
    const value = cleanValue(field.value, maxChars);
    const quote = quoteFor(field.evidence);
    if (value && quote && source.includes(quote) && (predicate?.(value) ?? true)) {
      evidence[path] = quote;
      return value;
    }
    rejected.push(path);
    return null;
  };

  meta.workplace_mode = enumField('meta.workplace_mode', metaField('workplace_mode'), WORKPLACE_MODES);
  if (meta.workplace_mode && hasConflictingWorkplaceModes(evidence['meta.workplace_mode'] ?? '')) {
    meta.workplace_mode = null;
    delete evidence['meta.workplace_mode'];
    rejected.push('meta.workplace_mode');
  }
  meta.experience_band = enumField('meta.experience_band', metaField('experience_band'), EXPERIENCE_BANDS);
  meta.visa_statement = enumField('meta.visa_statement', metaField('visa_statement'), VISA_STATEMENTS);
  // Deterministic legal guard (Q1-2): never allow LLM to invert ITAR / U.S. Person / clearance / refusal into `sponsor`.
  if (meta.visa_statement === 'sponsor') {
    const visaQuote = evidence['meta.visa_statement'] ?? '';
    if (parseSponsorshipFromText(visaQuote).state === 'no' || parseSponsorshipFromText(source).state === 'no') {
      meta.visa_statement = null;
      delete evidence['meta.visa_statement'];
      rejected.push('meta.visa_statement');
    }
  }
  // A salary quote must contain a figure and appear verbatim, so "competitive"
  // and invented ranges both fail.
  meta.salary_quote = textField(
    'meta.salary_quote', metaField('salary_quote'), MAX_QUOTE_CHARS,
    (value) => /\d/.test(value) && source.includes(value),
  );
  meta.start_term = textField('meta.start_term', metaField('start_term'), MAX_START_TERM_CHARS);
  const years = metaField('min_years_exp');
  if (years) {
    const quote = quoteFor(years.evidence);
    const numeric = typeof years.value === 'number' ? years.value : Number.NaN;
    const plausible = Number.isFinite(numeric) && numeric >= 0 && numeric <= MIN_YEARS_LIMIT;
    // The figure itself must appear in the quote, so a real quote cannot be
    // paired with a different number.
    if (plausible && quote && source.includes(quote) && quote.includes(String(numeric))) {
      meta.min_years_exp = numeric;
      evidence['meta.min_years_exp'] = quote;
    } else {
      rejected.push('meta.min_years_exp');
    }
  }

  return { summary, sections, skills, meta, evidence, rejected };
}

/**
 * Additive patch for `jobs_v3.requirements_structured`. Existing sections,
 * facets and counters are preserved verbatim; extraction lives under one `llm`
 * key so it can be deleted without touching parser output. Same version + same
 * hash means "already current", hence null. The two prompt versions carry
 * different strings, so a meta pass and a full pass never mask each other.
 */
export function buildStructuredPatch(
  existing: LlmStructuredRequirements | null | undefined,
  extraction: Omit<LlmStructuredPayload, 'version' | 'at' | 'input_hash'>,
  options: { version: string; inputHash: string; at?: string },
): LlmStructuredRequirements | null {
  const previous = existing?.llm ?? null;
  if (previous && previous.version === options.version && previous.input_hash === options.inputHash) {
    return null;
  }
  const mode: LlmMode = extraction.mode ?? 'full';
  // A meta pass emits no sections; merging keeps whatever a previous full pass
  // stored instead of wiping it, while an explicit section still wins.
  const sections: Partial<Record<LlmSectionKey, string[]>> = mode === 'meta'
    ? { ...(previous?.sections ?? {}), ...(extraction.sections ?? {}) }
    : { ...(extraction.sections ?? {}) };
  const llm: LlmStructuredPayload = {
    version: options.version,
    mode,
    at: options.at ?? new Date().toISOString(),
    input_hash: options.inputHash,
    summary: extraction.summary ?? null,
    skills: extraction.skills ?? [],
    meta: extraction.meta,
    evidence: extraction.evidence ?? {},
  };
  // No sections means no `sections` key: the UI already has parser output and
  // an empty block would only make the payload look extracted twice.
  if (Object.keys(sections).length > 0) llm.sections = sections;
  return { ...(existing ?? {}), llm };
}
