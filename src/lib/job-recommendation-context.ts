/**
 * R-2a · Reliable resume -> job-list filter prefill derivation.
 *
 * Maps a parsed resume's profile & segmentation onto the canonical `/api/jobs`
 * filter contract (`country`, `kind`, `band`, `function`, `direction`) without
 * guessing. Dimensions that cannot be mapped reliably stay empty so the
 * catalogue is never over-filtered.
 *
 * Policy note (MASTER-PLAN D3): `direction` is hidden in the main filter dock
 * because ~53.9% of legacy rows fell back to `Finance`. Unless canonical
 * direction filtering is explicitly enabled, `filters.direction` stays empty
 * and the skipped reason is surfaced in `unmapped`.
 */
import { canonicalDirectionFilterEnabled } from '@/lib/job-direction';
import type { EmploymentKind, ExperienceBand, JobFunction } from '@/lib/job-filter-params';
import { classifyJobFunction } from '@/lib/job-function';
import { classifyJobSpecialty, type SpecialtyTrack } from '@/lib/job-specialty';
import { roleFamilyFromText, type RoleFamily } from '@/lib/ai-match-role-aliases';
import { resolveRegionKey, type RegionKey } from '@/lib/region-dna';
import type { CareerStage, ResumeProfile, UserSegmentation } from '@/lib/resume-types';

export type RecommendationContextStatus =
  | 'ready'
  | 'no_resume'
  | 'parsing'
  | 'empty_mapping';

export interface RecommendationPrefillFilters {
  country: string[];
  kind: EmploymentKind[];
  band: ExperienceBand[];
  function: JobFunction[];
  direction: string[];
}

export interface UnmappedFilterDimension {
  dimension: 'country' | 'kind' | 'band' | 'function' | 'direction';
  reason: string;
  raw?: string[];
}

export interface RecommendationContextResponse {
  status: RecommendationContextStatus;
  resumeId: number | null;
  profileVersion: number | null;
  segmentationConfirmed: boolean;
  processingStatus: string | null;
  /** Canonical markets (`us`, `uk`, `sg`, `china`, ...) for downstream checks. */
  markets: string[];
  filters: RecommendationPrefillFilters;
  /** High-precision S9 specialty tracks derived from resume target roles. */
  specialtyTracks: SpecialtyTrack[];
  /** Retrieval directions used internally by R-2b v8_light (not auto-applied to UI filters). */
  retrievalDirections: string[];
  unmapped: UnmappedFilterDimension[];
}

export interface ResumeContextInput {
  id: number;
  processing_status?: string | null;
  segmentation_confirmed?: boolean | null;
  profile_version?: number | null;
  profile?: ResumeProfile | Partial<ResumeProfile> | null;
  segmentation?: Partial<UserSegmentation> | Record<string, unknown> | null;
}

const REGION_KEY_TO_COUNTRY: Record<RegionKey, string> = {
  us: 'US',
  ca: 'CA',
  uk: 'GB',
  sg: 'SG',
  hk: 'HK',
  au: 'AU',
  cn_t1: 'CN',
  cn_t2: 'CN',
};

const REGION_KEY_TO_MARKET: Record<RegionKey, string> = {
  us: 'us',
  ca: 'ca',
  uk: 'uk',
  sg: 'sg',
  hk: 'hk',
  au: 'au',
  cn_t1: 'china',
  cn_t2: 'china',
};

const STAGE_TO_KINDS: Record<CareerStage, EmploymentKind[]> = {
  junior: ['实习'],
  returning_intern: ['实习', '校招'],
  senior: ['校招'],
  experienced: ['社招'],
};

const ROLE_FAMILY_TO_FUNCTION: Partial<Record<RoleFamily, JobFunction>> = {
  engineering: 'engineering',
  security: 'engineering',
  data: 'data',
  research: 'data',
  product: 'product_design',
  design: 'product_design',
  marketing: 'marketing',
  finance: 'finance',
  sales: 'sales',
  operations: 'operations',
  // `consulting` intentionally omitted: the 13-value `job_function` taxonomy
  // has no consulting bucket; guessing another function would mis-filter.
};

const ROLE_FAMILY_TO_RETRIEVAL_DIRECTIONS: Partial<Record<RoleFamily, string[]>> = {
  engineering: ['SDE'],
  security: ['SDE'],
  data: ['Data', 'ML/AI'],
  research: ['ML/AI', 'Data'],
  product: ['PM'],
  marketing: ['MKT'],
  finance: ['Finance', 'IBD/S&T', 'Quant', 'Risk'],
  consulting: ['Consulting'],
};

function isCareerStage(value: unknown): value is CareerStage {
  return value === 'junior' || value === 'returning_intern' || value === 'senior' || value === 'experienced';
}

function resumeExperienceYears(profile?: ResumeProfile | Partial<ResumeProfile> | null): number {
  const internships = Array.isArray(profile?.internships) ? profile.internships : [];
  const work = Array.isArray(profile?.workExperience) ? profile.workExperience : [];
  const months = [...internships, ...work].reduce((sum, item) => {
    const value = Number((item as { months?: unknown })?.months);
    return sum + (Number.isFinite(value) && value > 0 ? value : 0);
  }, 0);
  return months / 12;
}

function deriveBands(stage: CareerStage | null, experienceYears: number): ExperienceBand[] {
  if (!stage) return [];
  if (stage === 'junior' || stage === 'returning_intern' || stage === 'senior') {
    return ['0-1'];
  }
  // Experienced searcher: only emit bands when profile has recorded tenure.
  if (experienceYears <= 0) return [];
  if (experienceYears < 1.5) return ['0-1', '2'];
  if (experienceYears <= 3.5) return ['0-1', '2', '3-4'];
  if (experienceYears <= 6) return ['3-4', '5-7'];
  return ['5-7', '8+'];
}

function collectRawRegions(
  profile?: ResumeProfile | Partial<ResumeProfile> | null,
  segmentation?: Partial<UserSegmentation> | Record<string, unknown> | null,
): string[] {
  const seg = (segmentation || {}) as Record<string, unknown>;
  const segRegions = Array.isArray(seg.regions)
    ? seg.regions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const intentLocations = Array.isArray(profile?.intention?.locations)
    ? profile.intention.locations.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  return [...new Set([...segRegions, ...intentLocations])];
}

function collectRawRoles(
  profile?: ResumeProfile | Partial<ResumeProfile> | null,
  segmentation?: Partial<UserSegmentation> | Record<string, unknown> | null,
): string[] {
  const seg = (segmentation || {}) as Record<string, unknown>;
  const targetRole = typeof seg.targetRole === 'string' && seg.targetRole.trim() ? [seg.targetRole.trim()] : [];
  const intentRoles = Array.isArray(profile?.intention?.roles)
    ? profile.intention.roles.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  return [...new Set([...targetRole, ...intentRoles])];
}

export function emptyRecommendationPrefillFilters(): RecommendationPrefillFilters {
  return {
    country: [],
    kind: [],
    band: [],
    function: [],
    direction: [],
  };
}

/**
 * Pure derivation of reliable prefill filters from a resume row.
 */
export function buildRecommendationContext(
  resume: ResumeContextInput | null | undefined,
  env: Record<string, string | undefined> = process.env,
): RecommendationContextResponse {
  if (!resume) {
    return {
      status: 'no_resume',
      resumeId: null,
      profileVersion: null,
      segmentationConfirmed: false,
      processingStatus: null,
      markets: [],
      filters: emptyRecommendationPrefillFilters(),
      specialtyTracks: [],
      retrievalDirections: [],
      unmapped: [],
    };
  }

  const processingStatus = typeof resume.processing_status === 'string' ? resume.processing_status : null;
  const profileVersion = Number.isInteger(Number(resume.profile_version)) && Number(resume.profile_version) > 0
    ? Number(resume.profile_version)
    : null;
  const segmentationConfirmed = resume.segmentation_confirmed === true;

  if (processingStatus !== 'ready') {
    return {
      status: 'parsing',
      resumeId: resume.id,
      profileVersion,
      segmentationConfirmed,
      processingStatus,
      markets: [],
      filters: emptyRecommendationPrefillFilters(),
      specialtyTracks: [],
      retrievalDirections: [],
      unmapped: [],
    };
  }

  const profile = resume.profile ?? null;
  const segmentation = resume.segmentation ?? null;
  const unmapped: UnmappedFilterDimension[] = [];

  // 1. Country & market mapping
  const rawRegions = collectRawRegions(profile, segmentation);
  const countries: string[] = [];
  const markets: string[] = [];
  const unknownRegions: string[] = [];
  for (const raw of rawRegions) {
    const key = resolveRegionKey(raw);
    if (!key) {
      unknownRegions.push(raw);
      continue;
    }
    const cc = REGION_KEY_TO_COUNTRY[key];
    const market = REGION_KEY_TO_MARKET[key];
    if (cc && !countries.includes(cc)) countries.push(cc);
    if (market && !markets.includes(market)) markets.push(market);
  }
  if (countries.length === 0) {
    unmapped.push({
      dimension: 'country',
      reason: unknownRegions.length > 0 ? 'unknown_region' : 'missing_region',
      ...(unknownRegions.length > 0 ? { raw: unknownRegions } : {}),
    });
  }

  // 2. Kind & Band from careerStage + tenure
  const segObj = (segmentation || {}) as Record<string, unknown>;
  const stage = isCareerStage(segObj.careerStage) ? segObj.careerStage : null;
  const kinds: EmploymentKind[] = stage ? [...STAGE_TO_KINDS[stage]] : [];
  if (kinds.length === 0) {
    unmapped.push({ dimension: 'kind', reason: 'missing_career_stage' });
  }

  const expYears = resumeExperienceYears(profile);
  const bands = deriveBands(stage, expYears);
  if (bands.length === 0) {
    unmapped.push({
      dimension: 'band',
      reason: stage === 'experienced' ? 'missing_experience_duration' : 'missing_career_stage',
    });
  }

  // 3. Function, S9 specialtyTracks & internal retrievalDirections from targetRole / intention.roles
  const rawRoles = collectRawRoles(profile, segmentation);
  const functions: JobFunction[] = [];
  const specialtyTracks: SpecialtyTrack[] = [];
  const retrievalDirections: string[] = [];
  const unmappedRoles: string[] = [];

  for (const role of rawRoles) {
    const spec = classifyJobSpecialty({ title: role });
    for (const track of spec.tracks) {
      if (!specialtyTracks.includes(track)) specialtyTracks.push(track);
    }

    const family = roleFamilyFromText(role);
    let mappedFn: JobFunction | null = ROLE_FAMILY_TO_FUNCTION[family] ?? null;
    if (!mappedFn) {
      const classified = classifyJobFunction(role);
      if (classified.confidence === 'high' && classified.jobFunction !== 'unknown') {
        mappedFn = classified.jobFunction;
      }
    }
    if (mappedFn) {
      if (!functions.includes(mappedFn)) functions.push(mappedFn);
    } else {
      unmappedRoles.push(role);
    }

    const dirs = ROLE_FAMILY_TO_RETRIEVAL_DIRECTIONS[family] ?? [];
    for (const dir of dirs) {
      if (!retrievalDirections.includes(dir)) retrievalDirections.push(dir);
    }
    if (dirs.length === 0 && /\blegal\b|法务|律师/i.test(role) && !retrievalDirections.includes('Legal')) {
      retrievalDirections.push('Legal');
    }
  }
  if (functions.length === 0) {
    unmapped.push({
      dimension: 'function',
      reason: unmappedRoles.length > 0 ? 'unmapped_role' : 'missing_target_role',
      ...(unmappedRoles.length > 0 ? { raw: unmappedRoles } : {}),
    });
  }

  // 4. Direction: hidden under MASTER-PLAN D3 unless canonical direction filter is enabled
  const directions: string[] = [];
  if (canonicalDirectionFilterEnabled(env)) {
    for (const dir of retrievalDirections) {
      // Never emit fallback `Finance` unless user explicitly targets finance roles
      if (dir === 'Finance' && !functions.includes('finance')) continue;
      directions.push(dir);
    }
  } else {
    unmapped.push({ dimension: 'direction', reason: 'direction_hidden_d3' });
  }

  const filters: RecommendationPrefillFilters = {
    country: countries,
    kind: kinds,
    band: bands,
    function: functions,
    direction: directions,
  };

  const mappedAny = countries.length > 0
    || kinds.length > 0
    || bands.length > 0
    || functions.length > 0
    || directions.length > 0;

  return {
    status: mappedAny ? 'ready' : 'empty_mapping',
    resumeId: resume.id,
    profileVersion,
    segmentationConfirmed,
    processingStatus,
    markets,
    filters,
    specialtyTracks,
    retrievalDirections,
    unmapped,
  };
}
