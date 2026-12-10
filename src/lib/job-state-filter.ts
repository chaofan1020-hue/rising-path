/**
 * Subdivision filter (`?state=US:california&state=CA:alberta`).
 *
 * The catalogue has no subdivision column: `region` is free-form location text
 * ("San Jose, California, United States"), so a state pick has to be a text
 * match on that column. The value therefore carries both halves of the pick:
 *
 *   <ISO-3166 alpha-2 country>:<taxonomy token, lower-case place name>
 *
 * Parsing is strict on purpose. A malformed value becomes an explicit HTTP 400
 * in the API route (see `inspectStateFilters`) instead of a silently dropped
 * filter that would return the whole catalogue; and the token alphabet is
 * limited to characters that can appear in a place name, so a value can never
 * inject PostgREST filter syntax (`,` `(` `)` `%` `_` are all rejected).
 */

/** Upper bound on repeated `state` values in one request. */
export const MAX_STATE_FILTERS = 20;

/** A parsed subdivision pick. `token` is what the route matches against `region`. */
export type StateFilter = {
  country: string;
  token: string;
};

export type StateFiltersInspection = {
  states: StateFilter[];
  /** Non-empty values that were rejected; the route turns these into a 400. */
  invalid: string[];
};

const COUNTRY_PATTERN = /^[A-Z]{2}$/;
// Lower-case letters, spaces, dots, apostrophes and hyphens only. The first
// character must be a letter so a value cannot start with filter punctuation.
const TOKEN_PATTERN = /^[a-z][a-z .'-]{1,59}$/;

function normalizeToken(raw: string): string | null {
  // Collapse padded / doubled spaces first: "new  york" would otherwise become
  // an ILIKE pattern that can never match.
  const token = raw.trim().replace(/\s+/g, ' ');
  return TOKEN_PATTERN.test(token) ? token : null;
}

/**
 * Split one `state` value into its country and token halves. Returns null for
 * anything outside the contract (missing/extra separators, upper-case tokens,
 * unknown characters, wrong length).
 */
export function parseStateFilterValue(raw: string): StateFilter | null {
  const value = raw.trim();
  const separator = value.indexOf(':');
  if (separator < 0) return null;
  const country = value.slice(0, separator);
  if (!COUNTRY_PATTERN.test(country)) return null;
  const token = normalizeToken(value.slice(separator + 1));
  if (!token) return null;
  return { country, token };
}

/**
 * Parse every `state` occurrence. Values are de-duplicated; duplicates do not
 * count towards `MAX_STATE_FILTERS`. `invalid` keeps the offending raw values in
 * request order so the 400 can tell the caller exactly what was rejected.
 */
export function inspectStateFilters(input: URLSearchParams): StateFiltersInspection {
  const states: StateFilter[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const raw of input.getAll('state')) {
    const value = raw.trim();
    // `?state=` and the UI "all" sentinel mean "no filter", like every other
    // multi-value dimension.
    if (!value || value === '全部') continue;
    const parsed = parseStateFilterValue(value);
    if (!parsed) {
      if (!invalid.includes(value)) invalid.push(value);
      continue;
    }
    const key = `${parsed.country}:${parsed.token}`;
    if (seen.has(key)) continue;
    if (states.length >= MAX_STATE_FILTERS) {
      if (!invalid.includes(value)) invalid.push(value);
      continue;
    }
    seen.add(key);
    states.push(parsed);
  }

  return { states, invalid };
}
