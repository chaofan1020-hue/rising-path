/**
 * Authoritative canonical normalization for job workplace arrangement and
 * employment type (U8-11).
 *
 * Keeps `workplace_type` strictly within the 3 controlled values
 * (`On-site` | `Hybrid` | `Remote`) and `employment_type` strictly within the
 * 5 Schema.org / ATS controlled values (`Full-time` | `Part-time` |
 * `Internship` | `Contract` | `Temporary`), stripping raw HTML fragments,
 * multi-line address/hours dumps, booleans, placeholders, and non-taxonomy
 * noise before API payloads reach any client.
 */

export type CanonicalWorkplaceType = 'On-site' | 'Hybrid' | 'Remote';

export type CanonicalEmploymentType =
  | 'Full-time'
  | 'Part-time'
  | 'Internship'
  | 'Contract'
  | 'Temporary';

const HTML_OR_MARKUP_RE = /<\/?[a-z][^>]*>|<\/|\/>|&(?:nbsp|amp|lt|gt|quot);/i;
const MULTILINE_RE = /[\r\n]/;
const BRACKET_ARRAY_RE = /^\[\s*['"]([^'"[\],]+)['"]\s*\]$/;
const MULTI_BRACKET_ARRAY_RE = /^\[\s*['"][^'"]+['"]\s*,/;

const NEGATED_REMOTE_RE = /\b(?:not|non|no)\s+(?:a\s+)?(?:fully\s+|100%\s+)?remote\b/i;

const WORKPLACE_REMOTE_EXACT_RE =
  /^(?:(?:100%\s+|fully\s+|full\s+|all\s+)?remote(?:[-_\s]+(?:first|only|local|us|uk|eu|apac|global|work))?|work\s*from\s*home|wfh|telecommute|远程(?:办公)?|遠端(?:辦公)?|居家(?:办公|辦公)?)$/i;

const WORKPLACE_HYBRID_EXACT_RE =
  /^(?:hybrid(?:\s+(?:work|model|role|schedule|only))?|partially\s+remote(?:\s*\/\s*hybrid)?|flex(?:ible)?\s+(?:office|work|hybrid)|混合(?:办公|辦公)?|弹性办公|彈性辦公)$/i;

const WORKPLACE_ONSITE_EXACT_RE =
  /^(?:(?:100%\s+|fully\s+)?(?:on[\s-]?site|in[\s-]?office|office[\s-]?based|in[\s-]?person|on[\s-]?location)(?:\s+only)?|field(?:\s+based)?|customer\s+location|client\s+site|现场(?:办公)?|現場(?:辦公)?|线下(?:办公)?|線下(?:辦公)?|坐班)$/i;

const WORKPLACE_REMOTE_PROSE_RE =
  /\b(?:fully\s+remote|100%\s+remote|remote[- ]first)\b/i;

const WORKPLACE_HYBRID_PROSE_RE =
  /\b(?:under\s+a\s+hybrid|hybrid\s+(?:role|system|model|schedule|work)|partially\s+remote\s*\/\s*hybrid)\b/i;

const WORKPLACE_CONFLICT_RE =
  /\b(?:mix\s+of|hybrid\s+of|remote\s+(?:or|and)\s+hybrid|hybrid\s+(?:or|and)\s+(?:remote|on[\s-]?site)|remote\s+(?:or|and)\s+on[\s-]?site|value\s+in[\s-]?person)\b/i;

const PLACEHOLDER_NOISE_RE =
  /^(?:n\/?a|none|null|unknown|unspecified|other|yes|no|true|false|tbd|various|multiple|connected|employee|standard|corporate|professional|international|new\s+position|replacement|in-house\s+program|non-quota\s+carrying|[-–—_.\s\d]+)$/i;

const SHIFT_ONLY_RE =
  /^\d+\s*[x×]\s*\d+\s*hour\s+shifts?$/i;

const EMP_INTERNSHIP_RE =
  /\b(?:intern(?:ship)?|co-?op|working\s+student|werkstudent(?:in)?|praktikum|praktikant(?:in)?|stagiaire|alternance|apprentice(?:ship)?)\b|实习|實習/i;

const EMP_TEMPORARY_RE =
  /\b(?:temporary|temp|seasonal|relief)\b|临时|臨時|短期/i;

const EMP_CONTRACT_RE =
  /\b(?:contract(?:or|ed|ing)?|freelance|contingent|fixed[- ]?term|1099)\b|合同|合約|外包/i;

const EMP_PART_TIME_RE =
  /\b(?:part[- _]?time|prn|per\s+diem(?:\s+w2)?|casual|teilzeit)\b|兼职|兼職/i;

const EMP_FULL_TIME_RE =
  /\b(?:full[- _]?time(?:[- _:]*(?:exempt|non[- ]?exempt|experienced|new\s*grad|salaried|regular|permanent))?|permanent|regular(?:\s+employee)?|indefinite|fte|salaried|vollzeit)\b|全职|全職/i;

function unwrapSingleBracketToken(raw: string): string | null {
  if (MULTI_BRACKET_ARRAY_RE.test(raw)) return null;
  const single = raw.match(BRACKET_ARRAY_RE);
  return single ? single[1].trim() : raw;
}

function cleanCandidate(raw: string | null | undefined, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  if (HTML_OR_MARKUP_RE.test(trimmed) || MULTILINE_RE.test(trimmed)) return null;
  const unwrapped = unwrapSingleBracketToken(trimmed);
  if (!unwrapped) return null;
  const normalized = unwrapped.replace(/\s+/g, ' ').trim();
  if (!normalized || PLACEHOLDER_NOISE_RE.test(normalized)) return null;
  return normalized;
}

/**
 * Normalizes a raw `workplace_type` string into one of the three authoritative
 * values (`On-site` | `Hybrid` | `Remote`), or `null` if missing / noisy /
 * conflicting.
 */
export function normalizeWorkplaceType(
  raw: string | null | undefined,
): CanonicalWorkplaceType | null {
  const value = cleanCandidate(raw, 110);
  if (!value) return null;
  if (NEGATED_REMOTE_RE.test(value) || WORKPLACE_CONFLICT_RE.test(value)) return null;

  if (WORKPLACE_REMOTE_EXACT_RE.test(value)) return 'Remote';
  if (WORKPLACE_HYBRID_EXACT_RE.test(value)) return 'Hybrid';
  if (WORKPLACE_ONSITE_EXACT_RE.test(value)) return 'On-site';

  // Short single-line descriptive policies (e.g. "Operate under a hybrid system...",
  // "This role will be fully remote...") — only accept when unambiguous.
  const hasRemoteProse = WORKPLACE_REMOTE_PROSE_RE.test(value);
  const hasHybridProse = WORKPLACE_HYBRID_PROSE_RE.test(value);
  if (hasRemoteProse && !hasHybridProse && !/\bhybrid\b|\bon[\s-]?site\b/i.test(value)) {
    return 'Remote';
  }
  if (hasHybridProse && !hasRemoteProse) {
    return 'Hybrid';
  }

  return null;
}

/**
 * Normalizes a raw `employment_type` string into one of the five authoritative
 * Schema.org / ATS employment types, or `null` if missing / noisy / actually a
 * workplace mode / shift pattern / HTML fragment.
 */
export function normalizeEmploymentType(
  raw: string | null | undefined,
): CanonicalEmploymentType | null {
  const value = cleanCandidate(raw, 64);
  if (!value) return null;
  if (SHIFT_ONLY_RE.test(value)) return null;

  // Reject misplaced workplace tokens here (recovered via `resolveCanonicalWorkFields`).
  if (
    WORKPLACE_REMOTE_EXACT_RE.test(value)
    || WORKPLACE_HYBRID_EXACT_RE.test(value)
    || WORKPLACE_ONSITE_EXACT_RE.test(value)
  ) {
    return null;
  }

  // Internship takes precedence over nested qualifiers like "Intern (Fixed Term) (Trainee)".
  if (EMP_INTERNSHIP_RE.test(value)) return 'Internship';

  // Temporary takes precedence over "(Fixed Term)" when explicitly marked temporary.
  if (EMP_TEMPORARY_RE.test(value)) return 'Temporary';

  const hasFull = EMP_FULL_TIME_RE.test(value);
  const hasPart = EMP_PART_TIME_RE.test(value);
  const hasContract = EMP_CONTRACT_RE.test(value);

  // Reject conflicting dual schedules like "Full-time / Part-time".
  if (hasFull && hasPart) return null;
  if (hasContract) return 'Contract';
  if (hasPart) return 'Part-time';
  if (hasFull) return 'Full-time';

  return null;
}

/**
 * Canonicalizes `workplace_type` and `employment_type` together on read paths:
 * - Cleans both columns strictly to their controlled vocabularies.
 * - If `workplace_type` is absent and `employment_type` holds an exact misplaced
 *   workplace mode (e.g. `"['Hybrid']"`, `"Onsite"`, `"Remote"`), promotes it to
 *   `workplace_type` while clearing `employment_type` to `null`.
 */
export function resolveCanonicalWorkFields(input: {
  workplace_type?: string | null;
  employment_type?: string | null;
}): {
  workplace_type: CanonicalWorkplaceType | null;
  employment_type: CanonicalEmploymentType | null;
} {
  let workplaceType = normalizeWorkplaceType(input.workplace_type);
  const employmentType = normalizeEmploymentType(input.employment_type);

  if (!workplaceType && !employmentType) {
    const recovered = normalizeWorkplaceType(input.employment_type);
    if (recovered) workplaceType = recovered;
  }

  return {
    workplace_type: workplaceType,
    employment_type: employmentType,
  };
}
