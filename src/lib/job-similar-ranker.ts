/**
 * Zero-AI deterministic similar-job ranking engine (Stage U7-2).
 *
 * Upgrades `/api/jobs/[id]/similar` beyond raw `direction + country` by fusing:
 *   1. Skill overlap (`requirements_structured.facets.skills`, normalized lowercase)
 *   2. Seniority / level compatibility (`employment_kind` + explicit title level + experience years)
 *   3. Track (`direction_code`) & functional (`job_function`) alignment
 *   4. Title lexical overlap & geographic proximity (`city` > `region` > `country_code`)
 *   5. Employer diversity (max 2 per company so one employer never crowds the rail)
 */

import { extractExplicitLevel } from '@/lib/job-detail-intelligence';
import { normalizeDirectionCode } from '@/lib/job-direction';
import { normalizeEmploymentKind } from '@/lib/job-employment-kind';

export type SimilarJobReason =
  | 'skill_match'
  | 'level_match'
  | 'like_direction'
  | 'like_region'
  | 'same_company';

export type SeniorityTier = 0 | 1 | 2 | 3 | 4; // 0=intern, 1=entry, 2=mid, 3=senior, 4=staff/exec

export interface SimilarJobSignalInput {
  id: number;
  title?: string | null;
  company?: string | null;
  direction?: string | null;
  direction_code?: string | null;
  job_function?: string | null;
  region?: string | null;
  city?: string | null;
  country_code?: string | null;
  employment_kind?: string | null;
  employment_type?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | string | null;
  experience_max_years?: number | string | null;
  requirements_structured?: { facets?: { skills?: unknown } } | null;
}

export interface RankedSimilarCandidate<T extends SimilarJobSignalInput> {
  row: T;
  reason: SimilarJobReason;
  score: number;
  sharedSkills: string[];
  levelMatch: boolean;
}

const TITLE_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'our', 'you', 'your', 'role',
  'position', 'team', 'global', 'remote', 'hybrid', 'onsite', 'full', 'time',
  'part', 'contract', 'intern', 'internship', 'senior', 'junior', 'lead',
  'staff', 'principal', 'associate', 'analyst', 'engineer', 'manager',
  'specialist', 'coordinator', 'director', 'vice', 'president', 'head',
  'new', 'grad', 'graduate', 'entry', 'level', 'mid', 'summer', 'fall',
  'spring', 'winter', '2025', '2026', '2027', '2028', 'usa', 'uk', 'emea',
  'apac', 'amer', 'north', 'america', 'europe',
]);

function parseFiniteNumber(val: number | string | null | undefined): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Infer a normalized 5-band seniority tier (0=intern .. 4=staff/director)
 * strictly from explicit job fields (employment kind, explicit title level,
 * and minimum years of experience). Returns null when unknown.
 */
export function inferSeniorityTier(input: SimilarJobSignalInput): SeniorityTier | null {
  const kind = normalizeEmploymentKind(input.employment_kind ?? input.employment_type ?? input.employment_category ?? '');
  const title = String(input.title ?? '').trim();

  if (kind === '实习' || /\b(?:intern(?:ship)?|co-?op|werkstudent|alternance|stage)\b/i.test(title)) {
    return 0;
  }

  const explicit = extractExplicitLevel(title, input.company, input.direction);
  if (explicit) {
    if (explicit.band === 'intern') return 0;
    if (explicit.band === 'entry') return 1;
    if (explicit.band === 'mid') return 2;
    if (explicit.band === 'senior') return 3;
    if (explicit.band === 'staff') return 4;
  }

  if (kind === '校招' || /\b(?:new\s+grad(?:uate)?|graduate\s+(?:program|scheme|role|engineer|analyst)|campus|entry[- ]level|junior)\b/i.test(title)) {
    return 1;
  }

  const minYears = parseFiniteNumber(input.experience_min_years);
  if (minYears !== null && minYears >= 0) {
    if (minYears <= 1) return 1;
    if (minYears <= 4) return 2;
    if (minYears <= 7) return 3;
    return 4;
  }

  return null;
}

export function extractNormalizedSkills(
  structured: { facets?: { skills?: unknown } } | null | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  const raw = structured?.facets?.skills;
  if (!Array.isArray(raw)) return map;
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const display = item.trim();
    const norm = display.toLowerCase();
    if (!norm || norm.length > 48 || map.has(norm)) continue;
    map.set(norm, display);
  }
  return map;
}

function tokenizeTitle(title: string | null | undefined): Set<string> {
  const tokens = new Set<string>();
  const raw = String(title ?? '').toLowerCase();
  for (const tok of raw.split(/[^a-z0-9+#]+/i)) {
    if (tok.length < 2 || TITLE_STOPWORDS.has(tok)) continue;
    tokens.add(tok);
  }
  return tokens;
}

function resolveTrackCode(input: SimilarJobSignalInput): string {
  const direct = String(input.direction_code ?? '').trim().toLowerCase();
  if (direct && direct !== 'unknown') return direct;
  const fromLegacy = normalizeDirectionCode(input.direction);
  return fromLegacy && fromLegacy !== 'unknown' ? fromLegacy : '';
}

function resolveFunction(input: SimilarJobSignalInput): string {
  const fn = String(input.job_function ?? '').trim().toLowerCase();
  return fn && fn !== 'unknown' ? fn : '';
}

function normStr(val: string | null | undefined): string {
  return String(val ?? '').trim().toLowerCase();
}

export function scoreSimilarCandidate(
  seed: SimilarJobSignalInput,
  candidate: SimilarJobSignalInput,
): {
  score: number;
  reason: SimilarJobReason;
  sharedSkills: string[];
  levelMatch: boolean;
} {
  const seedTrack = resolveTrackCode(seed);
  const candTrack = resolveTrackCode(candidate);
  const sameTrack = Boolean(seedTrack && candTrack && seedTrack === candTrack);

  const seedFn = resolveFunction(seed);
  const candFn = resolveFunction(candidate);
  const sameFn = Boolean(seedFn && candFn && seedFn === candFn);

  const seedSkills = extractNormalizedSkills(seed.requirements_structured);
  const candSkills = extractNormalizedSkills(candidate.requirements_structured);
  const sharedSkills: string[] = [];
  for (const [norm, display] of seedSkills) {
    if (candSkills.has(norm)) sharedSkills.push(display);
  }

  const seedTier = inferSeniorityTier(seed);
  const candTier = inferSeniorityTier(candidate);
  const tierDiff = seedTier !== null && candTier !== null ? Math.abs(seedTier - candTier) : null;
  const levelMatch = tierDiff === 0;

  let score = 0;

  // 1. Skill overlap (0..48 pts)
  if (sharedSkills.length > 0) {
    const countBonus = sharedSkills.length >= 4
      ? 40
      : sharedSkills.length === 3
        ? 32
        : sharedSkills.length === 2
          ? 24
          : 14;
    const unionSize = seedSkills.size + candSkills.size - sharedSkills.length;
    const jaccardBonus = unionSize > 0 ? Math.round((sharedSkills.length / unionSize) * 8) : 0;
    score += countBonus + jaccardBonus;
  }

  // 2. Track / function alignment (0..24 pts)
  if (sameTrack) score += 24;
  else if (sameFn) score += 14;

  // 3. Seniority & level compatibility (-22..+20 pts)
  if (tierDiff === 0) {
    score += 20;
  } else if (tierDiff === 1) {
    score += 10;
  } else if (tierDiff !== null && tierDiff >= 2) {
    score -= tierDiff >= 3 ? 26 : 18;
  }

  // 4. Title keyword similarity (0..14 pts)
  const seedTitleToks = tokenizeTitle(seed.title);
  const candTitleToks = tokenizeTitle(candidate.title);
  if (seedTitleToks.size > 0 && candTitleToks.size > 0) {
    let titleHits = 0;
    for (const tok of seedTitleToks) {
      if (candTitleToks.has(tok)) titleHits += 1;
    }
    if (titleHits > 0) {
      score += Math.min(14, titleHits * 5);
    }
  }

  // 5. Geographic proximity (0..10 pts)
  const seedCity = normStr(seed.city);
  const candCity = normStr(candidate.city);
  const seedRegion = normStr(seed.region);
  const candRegion = normStr(candidate.region);
  const seedCountry = normStr(seed.country_code);
  const candCountry = normStr(candidate.country_code);
  const sameCity = Boolean(seedCity && candCity && seedCity === candCity);
  const sameRegion = Boolean(seedRegion && candRegion && seedRegion === candRegion);
  const sameCountry = Boolean(seedCountry && candCountry && seedCountry === candCountry);

  if (sameCity) score += 10;
  else if (sameRegion) score += 7;
  else if (sameCountry) score += 4;

  // 6. Mild preference for peer employers so candidates discover alternative companies
  const seedCompany = normStr(seed.company);
  const candCompany = normStr(candidate.company);
  const sameCompany = Boolean(seedCompany && candCompany && seedCompany === candCompany);
  if (!sameCompany && candCompany) score += 4;

  // Determine the most informative, honest reason code for the UI chip
  let reason: SimilarJobReason;
  if (sharedSkills.length >= 2 || (sharedSkills.length === 1 && !sameTrack && !sameCompany)) {
    reason = 'skill_match';
  } else if ((sameTrack || sameFn) && levelMatch) {
    reason = 'level_match';
  } else if (sameTrack || sameFn) {
    reason = 'like_direction';
  } else if (sameCompany) {
    reason = 'same_company';
  } else {
    reason = 'like_region';
  }

  return {
    score,
    reason,
    sharedSkills: sharedSkills.slice(0, 3),
    levelMatch,
  };
}

/**
 * Rank and diversify a candidate pool for `/api/jobs/[id]/similar`.
 * Guarantees no self-match, deduplicates by id, caps at `maxPerCompany` (2)
 * while backfilling if needed to reach `limit`.
 */
export function rankSimilarJobCandidates<T extends SimilarJobSignalInput>(
  seed: SimilarJobSignalInput,
  candidates: readonly T[],
  limit = 6,
  maxPerCompany = 2,
): Array<RankedSimilarCandidate<T>> {
  const seen = new Set<number>([seed.id]);
  const scored: Array<RankedSimilarCandidate<T> & { originalIndex: number }> = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    if (!cand || seen.has(cand.id)) continue;
    seen.add(cand.id);
    const evalRes = scoreSimilarCandidate(seed, cand);
    scored.push({
      row: cand,
      reason: evalRes.reason,
      score: evalRes.score,
      sharedSkills: evalRes.sharedSkills,
      levelMatch: evalRes.levelMatch,
      originalIndex: i,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.row.id - a.row.id || a.originalIndex - b.originalIndex);

  const picked: Array<RankedSimilarCandidate<T>> = [];
  const deferred: Array<RankedSimilarCandidate<T>> = [];
  const perCompany = new Map<string, number>();

  for (const item of scored) {
    if (picked.length >= limit) break;
    const coKey = normStr(item.row.company) || `__id_${item.row.id}`;
    const cnt = perCompany.get(coKey) ?? 0;
    if (cnt < maxPerCompany) {
      perCompany.set(coKey, cnt + 1);
      picked.push({
        row: item.row,
        reason: item.reason,
        score: item.score,
        sharedSkills: item.sharedSkills,
        levelMatch: item.levelMatch,
      });
    } else {
      deferred.push({
        row: item.row,
        reason: item.reason,
        score: item.score,
        sharedSkills: item.sharedSkills,
        levelMatch: item.levelMatch,
      });
    }
  }

  // Backfill if diversity cap left fewer than `limit`
  for (const item of deferred) {
    if (picked.length >= limit) break;
    picked.push(item);
  }

  return picked;
}
