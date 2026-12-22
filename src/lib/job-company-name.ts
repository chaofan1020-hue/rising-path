import { decodeHtmlEntitiesDeep } from '@/lib/job-content';

const GENERIC_RESULT_PATTERN = /^(?:openings?|jobs?|careers?|opportunities|join\s+the\s+.+\s+team|explore\s+job\s+openings.*)$/i;

function decodeCompanyEntities(value: string): string {
  return decodeHtmlEntitiesDeep(value)
    .replace(/<\/?[a-z][^>]{0,80}>/gi, ' ')
    .replace(/[\u00a0\u200b\ufeff]/g, ' ');
}

/**
 * Conservatively clean scraped webpage-title wrappers from company names
 * (e.g. "Explore Careers - TEGNA", "Careers — PsiQuantum",
 * "Job Board – Dexis", "Partner Firms — Ascend",
 * "VaynerMedia Careers - Explore Job Openings & Join Our Dynamic Team").
 * Leaves ambiguous generic titles unchanged so we never fabricate a name.
 */
export function normalizeCompanyName(raw: string): string {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  const decoded = decodeCompanyEntities(original).replace(/\s+/g, ' ').trim();
  let candidate = decoded;

  // Prefix form: "Explore Careers - TEGNA", "Careers — PsiQuantum",
  // "Job Board – Dexis", "Partner Firms — Ascend", "Jobs - MORSE Corp"
  const prefixMatch = candidate.match(/^(?:(?:Explore\s+)?Careers|Job\s+Board|Partner\s+Firms|Jobs)\s*(?:[-–—|:]\s*)(.+)$/i);
  if (prefixMatch) {
    const stripped = prefixMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  }

  // Suffix form: "VaynerMedia Careers - Explore Job Openings...",
  // "Nextiva Careers & Job Openings - ...", "PMA Consultants Careers", "ATOMS Careers page"
  const suffixPageMatch = candidate.match(/^(.+?)\s+Careers\s+page$/i);
  if (suffixPageMatch) {
    const stripped = suffixPageMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  } else {
    const suffixMatch = candidate.match(/^(.+?)\s+Careers(?:\s*(?:[-–—|:]|&\s*Job\s+Openings)\s*.+)?$/i);
    if (suffixMatch) {
      const stripped = suffixMatch[1].trim();
      if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
        candidate = stripped;
      }
    }
  }

  if (candidate.length < 2 || GENERIC_RESULT_PATTERN.test(candidate)) {
    return decoded || original;
  }
  return candidate;
}
