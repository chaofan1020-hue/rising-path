/**
 * Deterministic dirty-JD pre-cleaner and extraction noise guards (J1-2).
 *
 * Strips known ATS payload artifacts (Oracle HCM SkillId metadata rows,
 * literal escaped `\n`/`\t`, orphan leading `) ` fragments) before structuring
 * or LLM extraction runs, filters vague non-skill words out of skills lists,
 * and blocks ambiguous multi-option workplace quotes from resolving to one mode.
 */

const GENERIC_NOISE_SKILLS = new Set([
  'processes',
  'process',
  'tooling',
  'tools',
  'production issues',
  'software deliverables',
  'engineering standards',
  'coding standards',
  'startup',
  'tech company',
  'payments company',
  'mobile money provider',
  'programming languages',
  'software development tools',
  'communication',
  'verbal communication',
  'written communication',
  'communication skills',
  'teamwork',
  'collaboration',
  'problem solving',
  'attention to detail',
  'fast-paced environment',
  'time management',
  'multitasking',
  'interpersonal skills',
  'test review',
  'test analysis',
  'test witnessing',
  'certification of software',
  'data',
  'systems',
  'operations',
  'management',
  'engineering',
]);

const WORKPLACE_MODE_PATTERNS = {
  remote: /\bremote\b|work(?:ing)? from home|\bwfh\b|telecommut|fully distributed/i,
  hybrid: /\bhybrid\b/i,
  onsite: /\bon[\s-]?site\b|\bonsite\b|\bin[\s-]office\b|\bin the office\b|office[\s-]based/i,
} as const;

/**
 * Remove common ATS dump artifacts from JD text before extraction.
 * Preserves real line breaks while normalizing literal escape sequences.
 */
export function cleanDirtyJdText(raw: string): string {
  if (!raw) return '';
  let text = raw
    // Convert literal escaped control sequences stored in some feeds.
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ');

  // Strip Oracle HCM internal taxonomy lines / segments carrying SkillId/SectionId/ContentItemId.
  text = text
    .replace(/^\s*Skill\s*:[^\n]*;\s*SkillId\s*:\s*\d+[^\n]*$/gim, ' ')
    .replace(/\bSkill\s*:[^;\n]{1,120};\s*(?:SkillId|SectionId|ContentItemId)\s*:\s*\d+(?:\s*;\s*(?:SkillId|SectionId|ContentItemId)\s*:\s*\d+)*/gi, ' ');

  // Strip orphan closing-paren bullet fragments like ") Cryogenic compatibility..."
  text = text.replace(/(^|\n)\s*\)\s+(?=[A-Za-z0-9])/g, '$1');

  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Reject empty, overly long (>45 chars or >4 words), or generic filler phrases
 * that are not concrete skills/tools/stacks.
 */
export function isGenericNoiseSkill(skill: string): boolean {
  const normalized = String(skill || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return true;
  if (normalized.length > 45) return true;
  if (normalized.split(/\s+/).length > 4) return true;
  const lower = normalized.toLowerCase();
  if (GENERIC_NOISE_SKILLS.has(lower)) return true;
  return false;
}

const STRICT_ONSITE_TOKEN = /\bon[\s-]?site\b|\bonsite\b|office[\s-]based/i;
const IN_OFFICE_CHOICE = /(?:hybrid|remote)\s*(?:\/|\bor\b|,)\s*in[\s-]office|in[\s-]office\s*(?:\/|\bor\b|,)\s*(?:hybrid|remote)/i;

/**
 * True when an evidence quote mentions two or more distinct workplace modes
 * (e.g. "Onsite/Hybrid/Remote depending on location" or "Hybrid or Remote"),
 * meaning choosing any single mode would misrepresent the posting.
 * Does not reject single-mode explanations like "Hybrid: 3 days in office".
 */
export function hasConflictingWorkplaceModes(quote: string): boolean {
  const text = String(quote || '').trim();
  if (!text) return false;
  const hasRemote = WORKPLACE_MODE_PATTERNS.remote.test(text);
  const hasHybrid = WORKPLACE_MODE_PATTERNS.hybrid.test(text);
  const hasStrictOnsite = STRICT_ONSITE_TOKEN.test(text);
  const hasInOfficeOnsite = !hasHybrid && WORKPLACE_MODE_PATTERNS.onsite.test(text);
  const hasExplicitChoiceWithInOffice = IN_OFFICE_CHOICE.test(text);

  const hits = Number(hasRemote)
    + Number(hasHybrid)
    + Number(hasStrictOnsite || hasInOfficeOnsite || hasExplicitChoiceWithInOffice);
  return hits >= 2;
}
