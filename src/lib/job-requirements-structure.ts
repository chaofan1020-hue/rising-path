/**
 * Structured job requirements: shared types and the mapping from the stored
 * JSONB payload to something a card can render.
 *
 * The payload is produced by scripts/jobs/structured_requirements.py and stored
 * in `jobs_v3.requirements_structured`. Anything written before that parser
 * existed is NULL, and a few rows legitimately carry an empty payload (list-only
 * jobs whose detail was never fetched), so every consumer must keep working when
 * the field is absent - that is what the legacy `|`-separated fallback is for.
 */

import type { JobLanguageRequirement, JobPerkSlug } from '@/lib/job-perks-languages';

export type RequirementSectionKey =
  | 'responsibilities'
  | 'requirements'
  | 'preferred'
  | 'physical'
  | 'benefits';

export type RequirementSections = Partial<Record<RequirementSectionKey, string[]>>;

export interface RequirementFacets {
  experience_min_years?: number;
  experience_max_years?: number;
  education_level?: 'phd' | 'master' | 'bachelor' | 'associate' | 'high_school';
  education_preferred?: 'phd' | 'master' | 'bachelor' | 'associate' | 'high_school';
  education_field?: string;
  skills?: string[];
  perks?: JobPerkSlug[];
  languages?: JobLanguageRequirement[];
  certifications?: string[];
  has_certification_requirement?: boolean;
  work_authorization?: string[];
  language_requirement?: string;
  has_physical_requirements?: boolean;
  workplace_mode?: 'Remote' | 'Hybrid' | 'On-site';
}

export interface StructuredRequirements {
  sections?: RequirementSections;
  facets?: RequirementFacets;
  item_count?: number;
  section_count?: number;
  engine?: string;
  quality?: {
    gate?: string;
    dropped?: string[];
    reason?: string;
  };
}

/** Render order: what you do, what you need, what helps, conditions, perks. */
export const SECTION_ORDER: RequirementSectionKey[] = [
  'responsibilities',
  'requirements',
  'preferred',
  'physical',
  'benefits',
];

export interface DisplaySection {
  key: RequirementSectionKey;
  items: string[];
}

/**
 * Normalise whatever came out of the database into display-ready sections.
 * Returns an empty array when there is nothing trustworthy to show, so callers
 * can fall back to the raw text field.
 */
export function getStructuredSections(
  raw: StructuredRequirements | null | undefined,
): DisplaySection[] {
  const sections = raw?.sections;
  if (!sections || typeof sections !== 'object') return [];
  const out: DisplaySection[] = [];
  for (const key of SECTION_ORDER) {
    const value = sections[key];
    if (!Array.isArray(value)) continue;
    const items = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (items.length > 0) out.push({ key, items });
  }
  return out;
}

export function countStructuredItems(sections: DisplaySection[]): number {
  return sections.reduce((total, section) => total + section.items.length, 0);
}

const EDUCATION_LABELS: Record<string, string> = {
  phd: 'PhD',
  master: "Master's",
  bachelor: "Bachelor's",
  associate: "Associate's",
  high_school: 'High school',
};

/**
 * Facet chips shown above the sections: the "can I apply at a glance" row.
 * Text is intentionally language-neutral where the data is language-neutral, and
 * the caller localises the few labels that need it.
 */
export interface DisplayFacet {
  key: string;
  label: string;
  value: string;
}

export function getFacetChips(
  raw: StructuredRequirements | null | undefined,
  localize: (key: string, vars?: Record<string, string | number>) => string,
): DisplayFacet[] {
  const facets = raw?.facets;
  if (!facets || typeof facets !== 'object') return [];
  const chips: DisplayFacet[] = [];

  const min = facets.experience_min_years;
  const max = facets.experience_max_years;
  if (typeof min === 'number' && min > 0) {
    chips.push({
      key: 'experience',
      label: localize('jobDetail.facetExperience'),
      value:
        typeof max === 'number' && max > min ? `${min}-${max} yrs` : `${min}+ yrs`,
    });
  }

  const level = facets.education_level ? EDUCATION_LABELS[facets.education_level] : '';
  const prefLevel = !level && facets.education_preferred ? EDUCATION_LABELS[facets.education_preferred] : '';
  if (level || prefLevel) {
    const field = (facets.education_field || '').trim();
    const baseLabel = level || `${prefLevel} (pref.)`;
    chips.push({
      key: 'education',
      label: localize('jobDetail.facetEducation'),
      value: field ? `${baseLabel} · ${field}` : baseLabel,
    });
  }

  const skills = Array.isArray(facets.skills) ? facets.skills.filter(Boolean) : [];
  if (skills.length > 0) {
    const shown = skills.slice(0, 6);
    chips.push({
      key: 'skills',
      label: localize('jobDetail.facetSkills'),
      value:
        shown.join(' · ') + (skills.length > shown.length ? ` +${skills.length - shown.length}` : ''),
    });
  }

  const certs = Array.isArray(facets.certifications) ? facets.certifications.filter(Boolean) : [];
  if (certs.length > 0) {
    chips.push({
      key: 'certifications',
      label: localize('jobDetail.facetCertifications'),
      value: certs.slice(0, 4).join(' · '),
    });
  }

  const auth = Array.isArray(facets.work_authorization)
    ? facets.work_authorization.filter(Boolean)
    : [];
  if (auth.length > 0) {
    chips.push({
      key: 'authorization',
      label: localize('jobDetail.facetAuthorization'),
      value: auth.slice(0, 2).join(' · '),
    });
  }

  const language = (facets.language_requirement || '').trim();
  if (language) {
    chips.push({
      key: 'language',
      label: localize('jobDetail.facetLanguage'),
      value: language,
    });
  }

  return chips;
}

/**
 * Legacy fallback: before the parser existed, requirements were stored as one
 * string with pipe separators.
 */
export function getLegacyRequirementItems(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split('|')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
