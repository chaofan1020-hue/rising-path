// Deterministic job-description keyword extraction.
//
// Two passes, no model:
//   1. curated lexicon scan — every vocabulary term that literally appears in the JD;
//   2. requirement-phrase capture — "experience with X", "熟悉 Y" style clauses, which
//      catches terms the finite vocabulary does not list.
//
// Importance comes from the surrounding line / section: a term is `nice_to_have` only
// when the JD qualifies it ("preferred", "a plus", "加分项"); otherwise it is a requirement.
// Over-reporting requirements is deliberate — the score already discounts nice-to-have hits,
// and silently dropping a hard requirement is the failure mode that costs candidates interviews.

import { jobHtmlToPlainText } from '@/lib/job-content';
import { CREDENTIAL_KEYWORDS, GENERIC_EN, HARD_LEXICON, SOFT_SKILLS } from './tech-lexicon';
import { matchTerm, normalizeKey, normalizeLines, synonymVariants } from './lexicon';
import type { JdKeyword, KeywordCategory, KeywordImportance } from './types';

const HTML_MARKUP_HINT = /<\/?[a-z][a-z0-9]*\b[^>]*>|&(?:lt|gt|amp|nbsp|quot|apos|#\d+|#x[0-9a-f]+);/i;
const CREDENTIAL_REQUIRED_HINT = /\b(?:required|must|mandatory)\b|必须|必备|持有/i;

/** Strip HTML tags & double-encoded entities from raw ATS job descriptions while keeping plain text untouched. */
export function cleanJdText(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  return HTML_MARKUP_HINT.test(text) ? jobHtmlToPlainText(text) : text;
}

const NICE_MARKER = /\b(?:preferred|a plus|is a plus|nice[- ]to[- ]have|bonus|desirable|advantageous|ideally|optional)\b|加分项|优先考虑|优先录用|锦上添花/i;
const HEADING = /^(?:[A-Z][A-Za-z /&-]{2,40}|[\u4e00-\u9fa5]{2,12})\s*[:：]?$/;
const SECTION_NICE = /preferred|nice[- ]to[- ]have|bonus|plus|加分|优先/i;
const SECTION_MUST = /requirement|qualification|what you|must|need|about you|responsibilit|任职|要求|条件/i;

const CAPTURE_PATTERNS: RegExp[] = [
  /\b(?:experience|proficiency|proficient|familiarity|familiar|knowledge|expertise|exposure|background|skills?|command)\s+(?:with|in|of|using)\s+([A-Za-z][A-Za-z0-9+#./\- ]{1,48})/gi,
  /\b(?:hands[- ]on|working|practical)\s+(?:experience\s+with\s+|knowledge\s+of\s+)?([A-Za-z][A-Za-z0-9+#./\- ]{1,48})/gi,
  /(?:熟悉|精通|掌握|了解|熟练使用|擅长|具备)\s*[:：]?\s*([A-Za-z][A-Za-z0-9+#./\- ]{1,40}|[\u4e00-\u9fa5]{2,10})/g,
];

const MAX_HARD = 32;
const MAX_SOFT = 8;

/* Pass 3 only runs when the curated passes leave the list thin (marketing / operations / finance /
   HR JDs rarely name terms from HARD_LEXICON). Technical JDs usually exceed the gate, so their
   keyword scale does not move. */
const FREQ_FALLBACK_MIN_HARD = 10;
const FREQ_MAX_ADD = 8;
const FREQ_MIN_DOC_FREQUENCY = 2;

/* JD prose verbs and fillers describe the job, not a capability. GENERIC_EN already covers many. */
const FREQ_EXTRA_STOPWORDS = new Set([
  'will', 'would', 'should', 'could', 'may', 'might', 'need', 'needs', 'needed',
  'across', 'within', 'about', 'from', 'into', 'over', 'under', 'through', 'between',
  'develop', 'develops', 'developing', 'manage', 'manages', 'managing', 'lead', 'leads', 'leading',
  'own', 'owns', 'owning', 'drive', 'drives', 'driving', 'build', 'builds', 'building',
  'create', 'creates', 'creating', 'plan', 'plans', 'planning', 'execute', 'executes', 'executing',
  'coordinate', 'coordinates', 'coordinating', 'support', 'supports', 'supporting',
  'ensure', 'ensures', 'ensuring', 'deliver', 'delivers', 'delivering', 'help', 'helps', 'helping',
  'report', 'reports', 'reporting', 'track', 'tracks', 'tracking', 'analyze', 'analyzes', 'analyzing',
  'communicate', 'communicates', 'communicating', 'present', 'presents', 'presenting',
  'provide', 'provides', 'providing', 'maintain', 'maintains', 'maintaining', 'improve',
  'improves', 'improving', 'identify', 'identifies', 'identifying', 'hands', 'hand', 'end',
  'each', 'month', 'day', 'week', 'one', 'two', 'three', 'four', 'five', 'first', 'second', 'third', 'per',
  'manager', 'director', 'specialist', 'coordinator', 'associate', 'executive', 'senior', 'junior',
  'staff', 'principal', 'assistant', 'head', 'owner',
]);

const FREQ_TOKEN = /[A-Za-z][A-Za-z0-9+#.']*/g;
/* Words that are generic elsewhere but carry meaning inside a job-domain phrase
   ("paid social", "paid media"). */
const FREQ_DOMAIN_WORDS = new Set(['paid']);

interface Hit {
  name: string;
  category: KeywordCategory;
  importance: KeywordImportance;
  order: number;
}

interface PhraseHit {
  name: string;
  key: string;
  words: number;
  count: number;
  must: boolean;
  order: number;
}

function splitSegments(value: string): string[] {
  return value.split(/\s*(?:,|;|\/|\band\b|\bor\b|、|，|；|和|以及)\s*/i).filter(Boolean);
}

function cleanCapture(raw: string): string | null {
  let value = raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[.,;:!?)\]"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  value = value.replace(/^(?:the|a|an|some|any)\s+/i, '').trim();
  if (value.length < 2 || value.length > 32) return null;
  const words = value.split(/\s+/);
  if (words.length > 4) return null;
  const meaningful = words.filter((word) => !GENERIC_EN.has(word.toLowerCase().replace(/[^a-z0-9]/g, '')));
  if (!meaningful.length) return null;
  // A captured phrase that is all lowercase prose ("other languages") is noise, not a skill.
  if (words.length > 1 && words.every((word) => word === word.toLowerCase()) && !/[+#.]/.test(value)) return null;
  return value;
}

function isFreqStopword(token: string): boolean {
  const lower = token.toLowerCase();
  if (FREQ_DOMAIN_WORDS.has(lower)) return false;
  return GENERIC_EN.has(lower) || FREQ_EXTRA_STOPWORDS.has(lower);
}

/** Word-bounded containment on normalizeKey() output (space-separated words). */
function containsWords(outer: string, inner: string): boolean {
  if (!outer || !inner) return false;
  return outer === inner
    || outer.startsWith(`${inner} `)
    || outer.endsWith(` ${inner}`)
    || outer.includes(` ${inner} `);
}

/** Tokens of a line, original casing kept for display; trailing dots/apostrophes are dropped. */
function frequencyTokens(line: string): string[] {
  return (line.match(FREQ_TOKEN) || [])
    .map((token) => token.replace(/[.']+$/g, ''))
    .filter((token) => token.length >= 2);
}

function lineImportance(line: string, sectionNice: boolean, sectionMust: boolean): KeywordImportance {
  if (NICE_MARKER.test(line)) return 'nice_to_have';
  if (sectionMust) return 'must_have';
  if (sectionNice) return 'nice_to_have';
  return 'must_have';
}

function sectionFlags(lines: string[], index: number): { nice: boolean; must: boolean } {
  for (let cursor = index; cursor >= 0 && cursor >= index - 40; cursor -= 1) {
    const line = lines[cursor].trim();
    if (!line || line.length > 60 || !HEADING.test(line)) continue;
    return { nice: SECTION_NICE.test(line), must: SECTION_MUST.test(line) };
  }
  return { nice: false, must: false };
}

/**
 * Extract the keywords a resume is scored against.
 * Deterministic: identical JD text always yields the identical list, in the identical order.
 */
export function extractJdKeywords(jdText: string): JdKeyword[] {
  const cleanedJd = cleanJdText(jdText);
  const lines = normalizeLines(cleanedJd).filter(Boolean);
  const text = lines.join('\n');
  if (text.length < 20) return [];
  const hits = new Map<string, Hit>();
  // One concept, one row: "LLM" and "Large Language Model" are the same requirement, and
  // listing both would double-count it in the score.
  const groupOwner = new Map<string, string>();
  let order = 0;

  const groupKeyOf = (name: string): string => {
    const variants = synonymVariants(name);
    return (variants.length ? variants : [name]).map(normalizeKey).sort().join('|');
  };

  const remember = (name: string, category: KeywordCategory, importance: KeywordImportance) => {
    const key = normalizeKey(name);
    if (!key) return;
    const existing = hits.get(key);
    if (existing) {
      if (importance === 'must_have') existing.importance = 'must_have';
      return;
    }
    const group = groupKeyOf(name);
    const owner = groupOwner.get(group);
    if (owner) {
      const ownerHit = hits.get(owner);
      if (ownerHit && importance === 'must_have') ownerHit.importance = 'must_have';
      return;
    }
    groupOwner.set(group, key);
    hits.set(key, { name, category, importance, order: order++ });
  };

  // Pass 1 — curated vocabulary, line by line so importance follows the sentence it sits in.
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const flags = sectionFlags(lines, index);
    const importance = lineImportance(line, flags.nice, flags.must);
    const scan = (entries: ReadonlyArray<readonly [string, KeywordCategory]>) => {
      entries.forEach(([name, category]) => {
        if (matchTerm(line, name).matched) remember(name, category, importance);
      });
    };
    scan(HARD_LEXICON);
    scan(SOFT_SKILLS);
    const credImportance: KeywordImportance = (! NICE_MARKER.test(line) && (flags.must || CREDENTIAL_REQUIRED_HINT.test(line)))
      ? 'must_have'
      : 'nice_to_have';
    CREDENTIAL_KEYWORDS.forEach(([name, category]) => {
      if (matchTerm(line, name).matched) remember(name, category, credImportance);
    });
  });

  // Pass 2 — requirement phrases the finite vocabulary does not list.
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const flags = sectionFlags(lines, index);
    const importance = lineImportance(line, flags.nice, flags.must);
    CAPTURE_PATTERNS.forEach((source) => {
      const pattern = new RegExp(source.source, source.flags);
      let match = pattern.exec(line);
      while (match) {
        splitSegments(match[1] || '').forEach((segment) => {
          const candidate = cleanCapture(segment);
          if (!candidate) return;
          const candidateKey = normalizeKey(candidate);
          if (hits.has(candidateKey)) return;
          // "Triton kernels" adds nothing once "Triton" is already a keyword.
          const hitKeys = [...hits.keys()];
          // Also drop fragments of an existing multi-word hit ("B testing" from "A/B Testing").
          if (hitKeys.some((key) => candidateKey.startsWith(`${key} `) || key.endsWith(` ${candidateKey}`))) return;
          remember(candidate, 'technical', importance);
        });
        match = pattern.exec(line);
      }
    });
  });

  // Pass 3 — frequency fallback: repeated content words / 2-3 word phrases from the JD itself,
  // for roles outside the curated technology vocabulary. Only when the curated passes came up short.
  const hardBeforeFrequency = [...hits.values()].filter((hit) => hit.category !== 'soft').length;
  if (hardBeforeFrequency < FREQ_FALLBACK_MIN_HARD) {
    const phrases = new Map<string, PhraseHit>();
    let phraseOrder = 0;
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed || HEADING.test(trimmed)) return;
      const tokens = frequencyTokens(trimmed);
      if (!tokens.length) return;
      const flags = sectionFlags(lines, index);
      const must = lineImportance(trimmed, flags.nice, flags.must) === 'must_have';
      const seenInLine = new Set<string>();
      for (let size = 1; size <= 3; size += 1) {
        for (let start = 0; start + size <= tokens.length; start += 1) {
          const slice = tokens.slice(start, start + size);
          if (size === 1 && slice[0].length < 4) continue;
          if (slice.some((token) => isFreqStopword(token))) continue;
          const key = slice.map((token) => normalizeKey(token)).join(' ');
          if (!key || seenInLine.has(key)) continue;
          seenInLine.add(key);
          const existing = phrases.get(key);
          if (existing) {
            existing.count += 1;
            existing.must = existing.must || must;
            continue;
          }
          phrases.set(key, {
            name: slice.join(' '), key, words: size, count: 1, must, order: phraseOrder++,
          });
        }
      }
    });

    const hitKeys = [...hits.keys()];
    const hitWords = new Set(hitKeys.flatMap((key) => key.split(' ')));
    const candidates = [...phrases.values()]
      .filter((candidate) => candidate.count >= FREQ_MIN_DOC_FREQUENCY)
      // No candidate that is already (part of) a curated hit, and no bare word of a curated hit.
      .filter((candidate) => !hitKeys.some((key) => containsWords(key, candidate.key) || containsWords(candidate.key, key)))
      .filter((candidate) => !(candidate.words === 1 && hitWords.has(candidate.key)))
      // Multi-word phrases first (they are the actual capability, "paid social" not "paid"),
      // shorter phrase before a longer one it contains, then frequency, then JD order.
      .sort((left, right) => ((right.words > 1 ? 1 : 0) - (left.words > 1 ? 1 : 0))
        || (left.words - right.words)
        || (right.count - left.count)
        || (left.order - right.order));

    const addedKeys: string[] = [];
    let hardCount = hardBeforeFrequency;
    for (const candidate of candidates) {
      if (addedKeys.length >= FREQ_MAX_ADD || hardCount >= MAX_HARD) break;
      if (addedKeys.some((key) => containsWords(key, candidate.key) || containsWords(candidate.key, key))) continue;
      const before = hits.size;
      remember(candidate.name, 'domain', candidate.must ? 'must_have' : 'nice_to_have');
      if (hits.size === before) continue;
      addedKeys.push(candidate.key);
      hardCount += 1;
    }
  }

  // Show the wording the JD actually used: if a synonym group matched, the shortest group member
  // that literally appears is the one a recruiter will scan for ("LLM", not "Large Language Model").
  const lowerText = text.toLowerCase();
  const displayed = [...hits.values()].map((hit) => {
    const variants = synonymVariants(hit.name)
      .filter((variant) => variant.length >= 2 && lowerText.includes(variant.toLowerCase()))
      .sort((left, right) => left.length - right.length);
    return variants.length ? { ...hit, name: variants[0] } : hit;
  });

  const all = displayed.sort((left, right) => {
    if (left.importance !== right.importance) return left.importance === 'must_have' ? -1 : 1;
    return left.order - right.order;
  });
  const soft = all.filter((hit) => hit.category === 'soft').slice(0, MAX_SOFT);
  const hard = all.filter((hit) => hit.category !== 'soft').slice(0, MAX_HARD);
  return [...hard, ...soft].map((hit) => ({
    name: hit.name,
    category: hit.category,
    importance: hit.importance,
  }));
}

/** Keywords the user explicitly asked to prioritise; unknown terms are kept as nice-to-have. */
export function keywordsFromNames(names: readonly string[]): JdKeyword[] {
  const seen = new Set<string>();
  const result: JdKeyword[] = [];
  names.forEach((raw) => {
    const name = String(raw || '').trim();
    const key = normalizeKey(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const soft = SOFT_SKILLS.find(([term]) => normalizeKey(term) === key);
    const cred = CREDENTIAL_KEYWORDS.find(([term]) => normalizeKey(term) === key);
    const hard = HARD_LEXICON.find(([term]) => normalizeKey(term) === key);
    const category = soft ? 'soft' : cred ? cred[1] : hard ? hard[1] : 'technical';
    result.push({ name, category, importance: 'must_have' });
  });
  return result;
}
