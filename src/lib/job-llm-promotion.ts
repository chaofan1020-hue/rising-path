/**
 * Promotion of grounded LLM extraction into the fields the UI actually reads.
 *
 * `job-llm-extraction` writes its verified output under
 * `requirements_structured.llm` only, so nothing showed up on cards or the
 * detail page: those read top-level `sections` / `facets` and the columns
 * `workplace_type` / `experience_min_years`. This layer lifts a verified value
 * into that display surface.
 *
 * Discipline (same as every other backfill writer): additive only, so a value
 * the paragraph parser produced is never replaced; every column write carries a
 * verbatim quote in `field_evidence`; lifecycle, sponsorship, salary and the
 * max-years / deadline columns are out of scope on purpose.
 */
import type { LlmStructuredPayload, LlmSectionKey, WorkplaceMode } from './job-llm-extraction';
import { LLM_SECTION_KEYS } from './job-llm-extraction';
import type {
  RequirementSections,
  StructuredRequirements,
} from './job-requirements-structure';

export interface LlmPromotionStructured extends StructuredRequirements {
  llm?: LlmStructuredPayload | null;
}

/** Current column values; only "missing" is promotable. */
export interface PromotionColumns {
  workplace_type?: string | null;
  experience_min_years?: number | string | null;
}

export interface PlanPromotionsInput {
  /** Existing `requirements_structured` (may already carry the llm block). */
  structured?: LlmPromotionStructured | null;
  /** The verified payload, i.e. `structured.llm` or a freshly built patch's llm. */
  llm?: LlmStructuredPayload | null;
  columns?: PromotionColumns;
  /** Existing `field_evidence`; merged, never replaced. */
  fieldEvidence?: unknown;
  /** `verified_at` override; defaults to the extraction timestamp for determinism. */
  now?: string;
  /** Replace noisy parser sections & skills with verified LLM output (default true for jd-llm-v2). */
  replaceSections?: boolean;
}

export interface PromotionSkip {
  field: string;
  reason: string;
}

export interface PlanPromotionsResult {
  structuredPatch?: LlmPromotionStructured;
  columnPatch?: { workplace_type?: string; experience_min_years?: number };
  evidencePatch?: Record<string, unknown>;
  promoted: string[];
  skipped: PromotionSkip[];
}

/** Card / detail limits: enough to be useful, small enough to stay a summary. */
export const MAX_PROMOTED_SECTION_ITEMS = 12;
export const MAX_PROMOTED_SKILLS = 8;
export const MAX_PROMOTED_SKILL_CHARS = 80;
export const MIN_PROMOTED_YEARS = 0;
export const MAX_PROMOTED_YEARS = 50;

/** The only columns this module may ever write. */
export const PROMOTABLE_COLUMNS = ['workplace_type', 'experience_min_years'] as const;

const WORKPLACE_LABELS: Record<WorkplaceMode, string> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'Onsite',
};

/**
 * A verbatim quote is necessary but not sufficient: the model can cite any
 * sentence of the posting. The quote itself has to name the arrangement, or a
 * line about "in-person onboarding" would relabel a hybrid job as onsite.
 * Deliberately narrow — a weak quote means `null`, not a guess.
 */
const WORKPLACE_QUOTE_PATTERNS: Record<WorkplaceMode, RegExp> = {
  remote: /\bremote\b|work(?:ing)? from home|\bwfh\b|telecommut|fully distributed/i,
  hybrid: /\bhybrid\b/i,
  onsite: /\bon[\s-]?site\b|\bonsite\b|\bin[\s-]office\b|\bin the office\b|office[\s-]based/i,
};

export function quoteSupportsWorkplace(mode: WorkplaceMode, quote: string): boolean {
  const pattern = WORKPLACE_QUOTE_PATTERNS[mode];
  return Boolean(pattern && pattern.test(quote));
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isNonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => text(item).length > 0);
}

function sameStringList(a: unknown, b: string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  return a.every((item, index) => text(item) === b[index]);
}

function uniqueItems(values: unknown, limit: number, maxChars = Number.POSITIVE_INFINITY): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of values) {
    const item = text(entry);
    if (!item || item.length > maxChars) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

/** Same counter semantics the paragraph parser writes: items / non-empty sections. */
export function countStructuredSections(sections: RequirementSections | undefined): {
  item_count: number;
  section_count: number;
} {
  let item_count = 0;
  let section_count = 0;
  if (!sections || typeof sections !== 'object') return { item_count, section_count };
  for (const value of Object.values(sections)) {
    if (!Array.isArray(value)) continue;
    const items = value.filter((item) => text(item).length > 0);
    if (items.length === 0) continue;
    item_count += items.length;
    section_count += 1;
  }
  return { item_count, section_count };
}

/**
 * Merge one promoted field into `field_evidence` in the
 * `mergeDescriptionEvidence` shape so the admin coverage screen and
 * `readFieldEvidence` keep working. Other fields and top-level keys survive.
 */
export function mergeFieldEvidence(
  existing: unknown,
  entries: Record<string, { quote: string; verifiedAt: string }>,
): Record<string, unknown> {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing)
    ? { ...(existing as Record<string, unknown>) }
    : {};
  const fields = base.fields && typeof base.fields === 'object' && !Array.isArray(base.fields)
    ? { ...(base.fields as Record<string, unknown>) }
    : {};
  for (const [field, entry] of Object.entries(entries)) {
    fields[field] = {
      status: 'verified',
      source: 'official_description',
      quote: entry.quote,
      verified_at: entry.verifiedAt,
    };
  }
  return {
    ...base,
    version: typeof base.version === 'number' ? base.version : 1,
    fields,
  };
}

function hasColumn(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return text(value).length > 0;
}

/**
 * Plan the additive promotion. Pure: same input -> same output, and a payload
 * that was already promoted plans nothing (that is the idempotency contract).
 */
export function planPromotions(input: PlanPromotionsInput): PlanPromotionsResult {
  const structured = input.structured ?? {};
  const llm = input.llm ?? null;
  const columns = input.columns ?? {};
  const promoted: string[] = [];
  const skipped: PromotionSkip[] = [];
  const evidenceEntries: Record<string, { quote: string; verifiedAt: string }> = {};

  if (!llm) {
    return {
      promoted: [],
      skipped: [
        { field: 'sections', reason: 'no_llm_payload' },
        { field: 'facets.skills', reason: 'no_llm_payload' },
        { field: 'workplace_type', reason: 'no_llm_payload' },
        { field: 'experience_min_years', reason: 'no_llm_payload' },
      ],
    };
  }

  const verifiedAt = input.now ?? (text(llm.at) || new Date().toISOString());
  const replaceExisting = input.replaceSections ?? llm.version === 'jd-llm-v2';
  const sectionLimit = replaceExisting ? 8 : MAX_PROMOTED_SECTION_ITEMS;

  /* ------------------------------------------------------------ sections */
  const existingSections: RequirementSections = structured.sections
    && typeof structured.sections === 'object'
    ? { ...structured.sections }
    : {};
  let sectionsChanged = false;
  for (const key of LLM_SECTION_KEYS as readonly LlmSectionKey[]) {
    const field = `sections.${key}`;
    const items = uniqueItems(llm.sections?.[key], sectionLimit);
    if (isNonEmptyArray(existingSections[key])) {
      if (!replaceExisting) {
        skipped.push({ field, reason: 'existing_items' });
        continue;
      }
      if (items.length === 0) {
        skipped.push({ field, reason: 'no_llm_items' });
        continue;
      }
      if (sameStringList(existingSections[key], items)) {
        skipped.push({ field, reason: 'existing_items' });
        continue;
      }
    } else if (items.length === 0) {
      skipped.push({ field, reason: 'no_llm_items' });
      continue;
    }
    existingSections[key] = items;
    sectionsChanged = true;
    promoted.push(field);
  }

  /* --------------------------------------------------------- facets.skills */
  const existingFacets = structured.facets && typeof structured.facets === 'object'
    ? { ...structured.facets }
    : {};
  let facetsChanged = false;
  const skills = uniqueItems(llm.skills, MAX_PROMOTED_SKILLS, MAX_PROMOTED_SKILL_CHARS);
  if (isNonEmptyArray(existingFacets.skills) && (!replaceExisting || skills.length === 0 || sameStringList(existingFacets.skills, skills))) {
    skipped.push({ field: 'facets.skills', reason: skills.length === 0 ? 'no_llm_items' : 'existing_items' });
  } else if (skills.length === 0) {
    skipped.push({ field: 'facets.skills', reason: 'no_llm_items' });
  } else {
    existingFacets.skills = skills;
    facetsChanged = true;
    promoted.push('facets.skills');
  }

  /* ----------------------------------------------------- workplace_type */
  const columnPatch: { workplace_type?: string; experience_min_years?: number } = {};
  if (hasColumn(columns.workplace_type)) {
    skipped.push({ field: 'workplace_type', reason: 'column_present' });
  } else {
    const mode = llm.meta?.workplace_mode ?? null;
    const quote = text(llm.evidence?.['meta.workplace_mode']);
    if (!mode) {
      skipped.push({ field: 'workplace_type', reason: 'no_verified_evidence' });
    } else if (!quote) {
      skipped.push({ field: 'workplace_type', reason: 'no_evidence_quote' });
    } else if (!quoteSupportsWorkplace(mode, quote)) {
      skipped.push({ field: 'workplace_type', reason: 'evidence_mismatch' });
    } else {
      columnPatch.workplace_type = WORKPLACE_LABELS[mode];
      evidenceEntries.workplace_type = { quote, verifiedAt };
      promoted.push('workplace_type');
    }
  }

  /* ------------------------------------------- experience_min_years (only) */
  if (hasColumn(columns.experience_min_years)) {
    skipped.push({ field: 'experience_min_years', reason: 'column_present' });
  } else {
    const years = llm.meta?.min_years_exp;
    const quote = text(llm.evidence?.['meta.min_years_exp']);
    if (typeof years !== 'number' || !Number.isFinite(years)) {
      skipped.push({ field: 'experience_min_years', reason: 'no_verified_evidence' });
    } else if (years < MIN_PROMOTED_YEARS || years > MAX_PROMOTED_YEARS) {
      skipped.push({ field: 'experience_min_years', reason: 'out_of_range' });
    } else if (!quote) {
      skipped.push({ field: 'experience_min_years', reason: 'no_evidence_quote' });
    } else if (!quote.includes(String(years))) {
      // A real sentence paired with a different figure must not become a column.
      skipped.push({ field: 'experience_min_years', reason: 'number_not_in_quote' });
    } else {
      columnPatch.experience_min_years = years;
      evidenceEntries.experience_min_years = { quote, verifiedAt };
      promoted.push('experience_min_years');
    }
  }

  const result: PlanPromotionsResult = { promoted, skipped };

  if (sectionsChanged || facetsChanged) {
    const patch: LlmPromotionStructured = {
      ...structured,
      sections: existingSections,
      facets: existingFacets,
    };
    if (sectionsChanged) {
      const counts = countStructuredSections(existingSections);
      patch.item_count = counts.item_count;
      patch.section_count = counts.section_count;
    }
    result.structuredPatch = patch;
  }

  if (Object.keys(columnPatch).length > 0) {
    result.columnPatch = columnPatch;
    result.evidencePatch = mergeFieldEvidence(input.fieldEvidence, evidenceEntries);
  }

  return result;
}

/**
 * Rebuild the `VerifiedExtraction`-shaped view of a stored llm payload, so a
 * row that is already extracted can be promoted without paying for the model
 * again.
 */
export function llmPayloadToVerified(llm: LlmStructuredPayload): {
  summary: string | null;
  sections: Partial<Record<LlmSectionKey, string[]>>;
  skills: string[];
  meta: LlmStructuredPayload['meta'];
  evidence: Record<string, string>;
  rejected: string[];
} {
  return {
    summary: llm.summary ?? null,
    sections: llm.sections ?? {},
    skills: Array.isArray(llm.skills) ? llm.skills : [],
    meta: llm.meta,
    evidence: llm.evidence ?? {},
    rejected: [],
  };
}

/** True when the stored llm block is current for this body hash. */
export function isLlmCurrent(
  structured: LlmPromotionStructured | null | undefined,
  version: string,
  inputHash: string,
): boolean {
  const llm = structured?.llm ?? null;
  return Boolean(llm && llm.version === version && llm.input_hash === inputHash);
}

/** Guard for the writer: nothing outside the promoted columns may reach PATCH. */
export function isPromotableWrite(payload: Record<string, unknown>): boolean {
  const allowed = new Set<string>([
    'requirements_structured',
    'field_evidence',
    ...PROMOTABLE_COLUMNS,
  ]);
  return Object.keys(payload).every((key) => allowed.has(key));
}

/** Skip-reason histogram, for the CLI summary. */
export function summarizeSkips(plans: PlanPromotionsResult[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const plan of plans) {
    for (const skip of plan.skipped) {
      const key = `${skip.field}:${skip.reason}`;
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  return out;
}
