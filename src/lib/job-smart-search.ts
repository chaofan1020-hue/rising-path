import type {
  ActiveCompanyEntry,
  CityEntry,
  JobSearchDirectory,
} from '@/lib/job-search-directory';
import { normalizeLookupKey } from '@/lib/job-search-directory';

export type JobSearchIntent = 'exact_company' | 'exact_city' | 'compound' | 'keyword';

export interface ParsedJobSearchPlan {
  raw: string;
  normalized: string;
  intent: JobSearchIntent;
  /** Authoritative company filter when intent is `exact_company` or company-scoped `compound`. */
  companyNames: string[];
  /** Candidate companies matched by prefix/exact (used for relevance boosting in `keyword` mode). */
  boostCompanyNames: string[];
  /** Authoritative city filter when intent is `exact_city` or city-scoped `compound`. */
  cityMatch: CityEntry | null;
  /** Remaining free-text tokens to match against title (or title/company in `keyword` mode). */
  keywords: string[];
  /** Whether a fallback broad ILIKE pass is allowed if strict word-boundary returns 0 rows. */
  allowBroadFallback: boolean;
}

// Generic job/role words that must never be locked into `exact_company` even if
// a company happens to share that single-word name.
const AMBIGUOUS_ROLE_OR_SKILL_WORDS = new Set([
  'ai', 'ml', 'data', 'cloud', 'design', 'product', 'sales', 'finance',
  'marketing', 'intern', 'internship', 'engineer', 'engineering', 'developer',
  'analyst', 'manager', 'director', 'lead', 'senior', 'staff', 'junior',
  'remote', 'hybrid', 'onsite', 'research', 'security', 'platform', 'mobile',
  'frontend', 'backend', 'fullstack', 'quant', 'quantitative', 'trading',
  'go', 'golang', 'rust', 'java', 'python', 'react', 'node', 'sql', 'swift',
  'kotlin', 'ios', 'android', 'devops', 'sre', 'qa', 'pm', 'sde', 'swe',
  'hr', 'legal', 'operations', 'ops', 'strategy', 'consulting', 'consultant',
  'hardware', 'software', 'embedded', 'robotics', 'biotech', 'clinical',
  'core', 'global', 'digital', 'group', 'solutions', 'systems', 'labs',
  'capital', 'ventures', 'partners', 'media', 'health', 'energy', 'scale',
  'block', 'box', 'target', 'unity', 'square', 'chase',
]);

// Special curated regex expansions for notoriously noisy short terms.
// - `quant` -> matches `quant`, `quants`, `quantitative`, excludes `quantity surveyor` / `quantum` / `quantization`
// - `go` -> matches standalone `go` or `golang`, excludes `mongodb` / `agoda` / `chicago` / `category`
const SPECIAL_TOKEN_REGEX: Record<string, string> = {
  quant: '\\mquant(itative|s)?\\M',
  go: '\\m(go|golang)\\M',
  sde: '\\m(sde|swe)\\M',
  swe: '\\m(swe|sde)\\M',
};

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function escapeIlikePattern(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export function isShortAsciiToken(token: string): boolean {
  return /^[a-z0-9]{1,4}$/i.test(token);
}

/**
 * Builds a PostgreSQL `~*` (case-insensitive POSIX regex) word-boundary pattern
 * for short ASCII tokens so `amd` never matches `Camden`/`SaMD`, `meta` never
 * matches `Metal`/`Metabolic`, and `go` never matches `MongoDB`/`Chicago`.
 */
export function buildPostgresWordRegex(token: string): string | null {
  const lower = token.toLowerCase();
  if (SPECIAL_TOKEN_REGEX[lower]) return SPECIAL_TOKEN_REGEX[lower];
  if (/^[a-z0-9]{1,4}$/i.test(lower)) {
    return `\\m${escapeRegexLiteral(lower)}\\M`;
  }
  return null;
}

function lookupExactCompany(
  phrase: string,
  directory: JobSearchDirectory,
  allowAmbiguous = false,
): ActiveCompanyEntry[] {
  const norm = normalizeLookupKey(phrase);
  if (!norm) return [];
  if (!allowAmbiguous && AMBIGUOUS_ROLE_OR_SKILL_WORDS.has(norm)) return [];
  const exact = directory.byExactName.get(norm);
  if (exact && exact.length > 0) return exact;
  const aliased = directory.byAlias.get(norm);
  if (aliased && aliased.length > 0) return aliased;
  return [];
}

function lookupPrefixCompanies(phrase: string, directory: JobSearchDirectory, limit = 8): string[] {
  const norm = normalizeLookupKey(phrase);
  if (!norm || norm.length < 2) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (entry: ActiveCompanyEntry) => {
    if (seen.has(entry.name) || out.length >= limit) return;
    seen.add(entry.name);
    out.push(entry.name);
  };
  for (const e of directory.byExactName.get(norm) ?? []) add(e);
  for (const e of directory.byAlias.get(norm) ?? []) add(e);
  if (norm.length >= 3) {
    for (const e of directory.companies) {
      if (e.normalizedName.startsWith(norm)) add(e);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function splitTokens(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[,;|/]+|[,;|/]+$/g, ''))
    .filter(Boolean);
}

/**
 * Tries to peel a known company entity from the start or end of a multi-word
 * query (e.g. `amd software engineer`, `goldman sachs intern`, `intern google`).
 */
function extractCompanySpan(
  tokens: string[],
  directory: JobSearchDirectory,
): { companies: ActiveCompanyEntry[]; remaining: string[] } | null {
  if (tokens.length < 2) return null;
  const maxSpan = Math.min(3, tokens.length - 1);

  // Prefer longest prefix match first (e.g. "goldman sachs intern" -> "goldman sachs")
  for (let len = maxSpan; len >= 1; len -= 1) {
    const head = tokens.slice(0, len).join(' ');
    const matched = lookupExactCompany(head, directory, len >= 2);
    if (matched.length > 0) {
      return { companies: matched, remaining: tokens.slice(len) };
    }
  }

  // Then check longest suffix match (e.g. "software engineer amd", "quant jane street")
  for (let len = maxSpan; len >= 1; len -= 1) {
    const tail = tokens.slice(tokens.length - len).join(' ');
    const matched = lookupExactCompany(tail, directory, len >= 2);
    if (matched.length > 0) {
      return { companies: matched, remaining: tokens.slice(0, tokens.length - len) };
    }
  }

  return null;
}

/**
 * Tries to peel a known city entity from the start or end of a multi-word
 * query (e.g. `san francisco backend`, `quant london`, `nyc intern`).
 */
function extractCitySpan(
  tokens: string[],
  directory: JobSearchDirectory,
): { city: CityEntry; remaining: string[] } | null {
  if (tokens.length < 2) return null;
  const maxSpan = Math.min(3, tokens.length - 1);

  for (let len = maxSpan; len >= 1; len -= 1) {
    const head = normalizeLookupKey(tokens.slice(0, len).join(' '));
    const city = directory.citiesByAlias.get(head);
    if (city) {
      return { city, remaining: tokens.slice(len) };
    }
  }
  for (let len = maxSpan; len >= 1; len -= 1) {
    const tail = normalizeLookupKey(tokens.slice(tokens.length - len).join(' '));
    const city = directory.citiesByAlias.get(tail);
    if (city) {
      return { city, remaining: tokens.slice(0, tokens.length - len) };
    }
  }
  return null;
}

export function parseJobSearchQuery(
  rawQuery: string,
  directory: JobSearchDirectory,
): ParsedJobSearchPlan {
  const raw = rawQuery.trim();
  const normalized = normalizeLookupKey(raw);
  if (!normalized) {
    return {
      raw: '',
      normalized: '',
      intent: 'keyword',
      companyNames: [],
      boostCompanyNames: [],
      cityMatch: null,
      keywords: [],
      allowBroadFallback: false,
    };
  }

  // 1. Whole query is an unambiguous employer name / alias / ticker (e.g. "amd", "meta", "nvda", "jpm")
  const exactCompanies = lookupExactCompany(normalized, directory, false);
  if (exactCompanies.length > 0) {
    const names = exactCompanies.map((c) => c.name);
    return {
      raw,
      normalized,
      intent: 'exact_company',
      companyNames: names,
      boostCompanyNames: names,
      cityMatch: null,
      keywords: [],
      allowBroadFallback: false,
    };
  }

  // 2. Whole query is a known job hub city (e.g. "san francisco", "london", "nyc", "旧金山")
  const exactCity = directory.citiesByAlias.get(normalized);
  if (exactCity) {
    return {
      raw,
      normalized,
      intent: 'exact_city',
      companyNames: [],
      boostCompanyNames: [],
      cityMatch: exactCity,
      keywords: [],
      allowBroadFallback: false,
    };
  }

  const tokens = splitTokens(raw);

  // 3. Multi-word compound query: peel company and/or city + role tokens
  if (tokens.length >= 2) {
    let remaining = [...tokens];
    let companyNames: string[] = [];
    let cityMatch: CityEntry | null = null;

    const peeledCompany = extractCompanySpan(remaining, directory);
    if (peeledCompany) {
      companyNames = peeledCompany.companies.map((c) => c.name);
      remaining = peeledCompany.remaining;
    }

    // If remaining still has >=2 tokens, or remaining itself is a city (e.g. "amd austin" / "google london")
    if (remaining.length >= 2) {
      const peeledCity = extractCitySpan(remaining, directory);
      if (peeledCity) {
        cityMatch = peeledCity.city;
        remaining = peeledCity.remaining;
      }
    } else if (remaining.length === 1 && companyNames.length > 0) {
      const maybeCity = directory.citiesByAlias.get(normalizeLookupKey(remaining[0]));
      if (maybeCity) {
        cityMatch = maybeCity;
        remaining = [];
      }
    }

    if (companyNames.length > 0 || cityMatch) {
      return {
        raw,
        normalized,
        intent: 'compound',
        companyNames,
        boostCompanyNames: companyNames,
        cityMatch,
        keywords: remaining.slice(0, 5),
        allowBroadFallback: remaining.length > 0,
      };
    }

    // Pure multi-word role query (e.g. "senior backend engineer", "software engineer intern")
    return {
      raw,
      normalized,
      intent: 'compound',
      companyNames: [],
      boostCompanyNames: lookupPrefixCompanies(normalized, directory, 4),
      cityMatch: null,
      keywords: tokens.slice(0, 5),
      allowBroadFallback: true,
    };
  }

  // 4. Single-token general keyword / ambiguous word / partial company prefix
  const token = tokens[0] || raw;
  const boostCompanies = lookupPrefixCompanies(normalized, directory, 8);
  const wordRegex = buildPostgresWordRegex(token);

  return {
    raw,
    normalized,
    intent: 'keyword',
    companyNames: [],
    boostCompanyNames: boostCompanies,
    cityMatch: null,
    keywords: [token],
    // Short ambiguous tokens (`go`, `ai`, `quant`, `pm`) must stay clean instead
    // of falling back to garbage substring matches (`MongoDB`, `Quantity Surveyor`).
    allowBroadFallback: !wordRegex,
  };
}

export interface SearchQueryApplyOptions {
  hasCityColumn: boolean;
  broadFallback?: boolean;
}

interface PostgrestFilterableQuery {
  in(column: string, values: readonly string[]): this;
  or(filters: string): this;
  ilike(column: string, pattern: string): this;
  filter(column: string, operator: string, value: string): this;
}

function applyCityFilter<T extends PostgrestFilterableQuery>(
  query: T,
  city: CityEntry,
  hasCityColumn: boolean,
): T {
  if (hasCityColumn && city.cities.length > 0) {
    return query.in('city', city.cities);
  }
  const regionParts = city.regionTerms.map(
    (term) => `region.ilike.${quotePostgrestValue(`%${escapeIlikePattern(term)}%`)}`,
  );
  return regionParts.length > 0 ? query.or(regionParts.join(',')) : query;
}

function buildTokenTitleOrCompanyClause(token: string, broadFallback: boolean): string {
  const wordRegex = !broadFallback ? buildPostgresWordRegex(token) : null;
  if (wordRegex) {
    const quotedRegex = quotePostgrestValue(wordRegex);
    return `title.imatch.${quotedRegex},company.imatch.${quotedRegex}`;
  }
  const quotedPattern = quotePostgrestValue(`%${escapeIlikePattern(token)}%`);
  return `title.ilike.${quotedPattern},company.ilike.${quotedPattern}`;
}

function applyTitleTokenFilter<T extends PostgrestFilterableQuery>(
  query: T,
  token: string,
  broadFallback: boolean,
): T {
  const wordRegex = !broadFallback ? buildPostgresWordRegex(token) : null;
  if (wordRegex) {
    return query.filter('title', 'imatch', wordRegex);
  }
  return query.ilike('title', `%${escapeIlikePattern(token)}%`);
}

/**
 * Applies a parsed search plan onto a Supabase/PostgREST query builder.
 * Every PostgREST `.or()` clause quotes values safely to prevent PGRST100
 * syntax errors on commas, parentheses, or backslashes.
 */
export function applyJobSearchPlanToQuery<T extends PostgrestFilterableQuery>(
  query: T,
  plan: ParsedJobSearchPlan,
  options: SearchQueryApplyOptions,
): T {
  if (!plan.normalized) return query;
  const broad = Boolean(options.broadFallback);

  if (plan.intent === 'exact_company' && plan.companyNames.length > 0) {
    return query.in('company', plan.companyNames);
  }

  if (plan.intent === 'exact_city' && plan.cityMatch) {
    return applyCityFilter(query, plan.cityMatch, options.hasCityColumn);
  }

  let next = query;
  if (plan.companyNames.length > 0) {
    next = next.in('company', plan.companyNames);
  }
  if (plan.cityMatch) {
    next = applyCityFilter(next, plan.cityMatch, options.hasCityColumn);
  }

  if (plan.keywords.length > 0) {
    if (plan.companyNames.length > 0) {
      // Company already pinned -> match remaining keywords strictly on title
      for (const token of plan.keywords) {
        next = applyTitleTokenFilter(next, token, broad);
      }
    } else if (plan.cityMatch) {
      // City already pinned -> match remaining keywords on title or company
      for (const token of plan.keywords) {
        next = next.or(buildTokenTitleOrCompanyClause(token, broad));
      }
    } else if (plan.keywords.length === 1) {
      next = next.or(buildTokenTitleOrCompanyClause(plan.keywords[0], broad));
    } else {
      // Multi-word free query (e.g. "senior backend engineer"): every token must
      // appear in either title or company (AND across tokens, order-independent).
      for (const token of plan.keywords) {
        next = next.or(buildTokenTitleOrCompanyClause(token, broad));
      }
    }
  }

  return next;
}

export interface SearchRankableRow {
  title?: unknown;
  company?: unknown;
  city?: unknown;
  region?: unknown;
}

function hasJsWordBoundaryMatch(text: string, token: string): boolean {
  const lower = token.toLowerCase();
  if (lower === 'quant') {
    return /(?:^|[^a-z0-9])quant(?:itative|s)?(?:$|[^a-z0-9])/i.test(text);
  }
  if (lower === 'go') {
    return /(?:^|[^a-z0-9])(?:go|golang)(?:$|[^a-z0-9])/i.test(text);
  }
  if (lower === 'sde' || lower === 'swe') {
    return /(?:^|[^a-z0-9])(?:sde|swe)(?:$|[^a-z0-9])/i.test(text);
  }
  if (/^[a-z0-9+#.-]+$/i.test(lower)) {
    const escaped = escapeRegexLiteral(lower);
    const left = /^[a-z0-9]/i.test(lower) ? '(?:^|[^a-z0-9])' : '';
    const right = /[a-z0-9]$/i.test(lower) ? '(?:$|[^a-z0-9])' : '';
    return new RegExp(`${left}${escaped}${right}`, 'i').test(text);
  }
  return text.toLowerCase().includes(lower);
}

export function scoreJobSearchRelevance(
  row: SearchRankableRow,
  plan: ParsedJobSearchPlan,
): number {
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  const company = typeof row.company === 'string' ? row.company.trim() : '';
  const city = typeof row.city === 'string' ? row.city.trim() : '';
  const region = typeof row.region === 'string' ? row.region.trim() : '';

  const titleLower = title.toLowerCase();
  const companyLower = company.toLowerCase();
  const norm = plan.normalized;

  let score = 0;

  // Tier 1: Exact company match (or matched alias/ticker company)
  if (
    companyLower === norm
    || plan.companyNames.some((c) => c.toLowerCase() === companyLower)
  ) {
    score += 1000;
  } else if (plan.boostCompanyNames.some((c) => c.toLowerCase() === companyLower)) {
    // Tier 2: High-confidence company prefix / alias match (e.g. "goldman" -> "Goldman Sachs")
    score += companyLower.startsWith(norm) ? 880 : 820;
  } else if (norm.length >= 2 && companyLower.startsWith(norm)) {
    score += 800;
  } else if (hasJsWordBoundaryMatch(company, norm)) {
    score += 620;
  }

  // Tier 3: Exact phrase match in title with word boundary
  if (plan.keywords.length > 0) {
    const phrase = plan.keywords.join(' ').toLowerCase();
    if (titleLower === phrase) {
      score += 780;
    } else if (hasJsWordBoundaryMatch(title, phrase)) {
      score += 700;
    } else {
      let wordHits = 0;
      let subHits = 0;
      for (const tok of plan.keywords) {
        if (hasJsWordBoundaryMatch(title, tok)) wordHits += 1;
        else if (titleLower.includes(tok.toLowerCase())) subHits += 1;
      }
      if (wordHits === plan.keywords.length) {
        score += 600;
      } else if (wordHits > 0) {
        score += 360 + Math.round((wordHits / plan.keywords.length) * 160);
      } else if (subHits > 0) {
        score += 150;
      }
    }
  }

  // City signal boost
  if (plan.cityMatch) {
    const cityLower = city.toLowerCase();
    if (plan.cityMatch.cities.some((c) => c.toLowerCase() === cityLower)) {
      score += 320;
    } else if (plan.cityMatch.regionTerms.some((t) => region.toLowerCase().includes(t.toLowerCase()))) {
      score += 220;
    }
  }

  // Penalize known noisy non-quant titles if user searched "quant"
  if (plan.keywords.some((k) => k.toLowerCase() === 'quant') && /\bquantity\s+surveyor\b/i.test(title)) {
    score -= 500;
  }

  return score;
}

/**
 * Re-ranks search rows by relevance tier while preserving the database's
 * recency order within equal score bands. Never alters order when the user
 * explicitly selected `sort=posted` or `sort=salary`.
 */
export function rankJobSearchRows<T extends SearchRankableRow>(
  rows: T[],
  plan: ParsedJobSearchPlan,
  sort: string,
): T[] {
  if (!plan.normalized || rows.length <= 1) return rows;
  if (sort !== 'relevance') return rows;
  if (plan.intent === 'exact_company' || plan.intent === 'exact_city') return rows;

  const decorated = rows.map((row, index) => ({
    row,
    index,
    score: scoreJobSearchRelevance(row, plan),
  }));
  decorated.sort((a, b) => b.score - a.score || a.index - b.index);
  return decorated.map((item) => item.row);
}
