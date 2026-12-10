const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  mdash: '—',
  ndash: '–',
  apos: "'",
  '#39': "'",
  quot: '"',
  nbsp: ' ',
};

const GENERIC_RESULT_PATTERN = /^(?:openings?|jobs?|careers?|opportunities|join\s+the\s+.+\s+team|explore\s+job\s+openings.*)$/i;

function decodeBasicEntities(value: string): string {
  return value.replace(/&(amp|mdash|ndash|apos|#39|quot|nbsp);/gi, (match, token: string) => {
    return ENTITY_MAP[token.toLowerCase()] ?? match;
  });
}

/**
 * Conservatively clean scraped webpage-title wrappers from company names
 * (e.g. "Explore Careers - TEGNA", "Careers — PsiQuantum",
 * "VaynerMedia Careers - Explore Job Openings & Join Our Dynamic Team").
 * Leaves ambiguous generic titles unchanged so we never fabricate a name.
 */
export function normalizeCompanyName(raw: string): string {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  let candidate = decodeBasicEntities(original).replace(/\s+/g, ' ').trim();

  // Prefix form: "Explore Careers - TEGNA", "Careers - AST SpaceMobile", "Careers — PsiQuantum"
  const prefixMatch = candidate.match(/^(?:Explore\s+)?Careers\s*(?:[-–—|:]\s*)(.+)$/i);
  if (prefixMatch) {
    const stripped = prefixMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  }

  // Suffix form: "VaynerMedia Careers - Explore Job Openings...", "PMA Consultants Careers", "ATOMS Careers page"
  const suffixPageMatch = candidate.match(/^(.+?)\s+Careers\s+page$/i);
  if (suffixPageMatch) {
    const stripped = suffixPageMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  } else {
    const suffixMatch = candidate.match(/^(.+?)\s+Careers(?:\s*[-–—|:]\s*.+)?$/i);
    if (suffixMatch) {
      const stripped = suffixMatch[1].trim();
      if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
        candidate = stripped;
      }
    }
  }

  if (candidate.length < 2 || GENERIC_RESULT_PATTERN.test(candidate)) {
    return original;
  }
  return candidate;
}
