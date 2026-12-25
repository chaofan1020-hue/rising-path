/**
 * Zero-AI Native Active Job Structuring Engine (`native-v2` · Q2-1).
 *
 * Ports and upgrades `scripts/jobs/structured_{requirements,text,quality}.py`
 * into a deterministic TypeScript module that runs directly at ingest time
 * (`jobs-feed.ts`), description enrichment time (`job-description-enrichment.ts`),
 * and production batch backfill (`scripts/backfill-extracted-fields.ts`) with
 * zero LLM calls and zero hallucination.
 *
 * Output is 100% compatible with `StructuredRequirements` in
 * `src/lib/job-requirements-structure.ts` and carries `engine: 'native-v2'`
 * plus a `quality` audit block (`gate: 'v2'`).
 */

import { cleanDirtyJdText } from '@/lib/job-jd-cleaner';
import { jobHtmlToPlainText } from '@/lib/job-content';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import {
  extractExperienceFromDescription,
  extractSkillsFromDescription,
  extractWorkplaceFromDescription,
} from '@/lib/job-text-extractor';
import {
  extractLanguagesFromDescription,
  extractPerksFromDescription,
} from '@/lib/job-perks-languages';
import type {
  RequirementFacets,
  RequirementSectionKey,
  RequirementSections,
  StructuredRequirements,
} from '@/lib/job-requirements-structure';

export const NATIVE_STRUCTURER_VERSION = 'native-v2';

export interface NativeStructuredQuality {
  gate: 'v2';
  dropped: string[];
  reason: string;
  item_drops?: Array<{
    section: string;
    count: number;
    rules: Record<string, number>;
  }>;
}

export interface NativeStructuredRequirements extends StructuredRequirements {
  sections: RequirementSections;
  facets: RequirementFacets;
  item_count: number;
  section_count: number;
  engine: 'native-v2';
  quality: NativeStructuredQuality;
}

export interface NativeStructurerInput {
  title?: string | null;
  company?: string | null;
  description?: string | null;
  requirements?: string | null;
  responsibilities?: string | null;
  nice_to_have?: string | null;
}

type InternalSectionKind = RequirementSectionKey | 'unknown';

interface ItemProvenance {
  text: string;
  fromStructure: boolean;
  fromBullet: boolean;
}

interface ScoredItem {
  score: number;
  kind: InternalSectionKind;
  text: string;
}

interface EvidenceFlags {
  structure: boolean;
  header: boolean;
}

// ------------------------------------------------------------------ headers

const HEADER_RULES: Array<[RequirementSectionKey, readonly string[]]> = [
  [
    'preferred',
    [
      'preferred qualifications', 'preferred qualification', 'preferred skills',
      'preferred experience', 'preferred requirements', 'preferred', 'desirable',
      'desired', 'desirable qualifications', 'additional qualifications',
      'other qualifications', 'desired skills', 'nice to have', 'nice-to-have',
      'bonus points', 'bonus points if you have', 'bonus', 'plus',
      'great to have', 'good to have', 'ideally', 'what sets you apart',
      'you might also have', 'you may also have', 'even better if',
      // Multilingual (EU / APAC)
      'von vorteil', 'wünschenswert', 'pluspunkte',
      'les plus', 'atouts', 'souhaité', 'apprécié',
      '歓迎要件', '歓迎スキル', '尚可',
      '우대사항', '우대 조건',
      '加分项', '优先条件',
    ],
  ],
  [
    'requirements',
    [
      'requirements', 'requirement', 'qualifications', 'qualification',
      'minimum qualifications', 'basic qualifications', 'minimum requirements',
      'required qualifications', 'key qualifications', 'qualifications & experience',
      'qualifications and experience', 'requirements & qualifications',
      'requirements and qualifications', 'what you\'ll bring', 'what you will bring',
      'what you bring', 'who you are', 'about you', 'what we\'re looking for',
      'what we are looking for', 'what we look for', 'we\'re looking for',
      'we are looking for', 'must have', 'must-have', 'you will need',
      'you\'ll need', 'you need', 'skills', 'skills and experience',
      'skills & experience', 'experience and skills', 'education and experience',
      'key skills', 'required skills', 'essential', 'essential skills',
      'the ideal candidate', 'ideal candidate', 'your background',
      'what you\'ll need', 'what you will need', 'about the ideal candidate',
      'candidate profile', 'your profile',
      // Multilingual (EU / APAC)
      'dein profil', 'ihr profil', 'anforderungen', 'was du mitbringst', 'was sie mitbringen',
      'profil recherché', 'compétences requises', 'votre profil', 'qualifications requises',
      '必須要件', '応募要件', '応募資格', '求める人物像',
      '자격요건', '지원자격', '필수요건',
      '任职要求', '任职资格', '职位要求',
    ],
  ],
  [
    'responsibilities',
    [
      'responsibilities', 'responsibility', 'key responsibilities',
      'your responsibilities', 'core responsibilities', 'primary responsibilities',
      'duties', 'key duties', 'essential duties', 'main duties', 'duties and responsibilities',
      'what you\'ll do', 'what you will do', 'what you do', 'what you\'ll own',
      'what you will own', 'the role', 'about the role', 'role description',
      'job description', 'day to day', 'day-to-day', 'your day to day',
      'your impact', 'what you\'ll be doing', 'what you will be doing',
      'in this role', 'the opportunity', 'position summary', 'job summary',
      'overview', 'about this role', 'responsibilities include', 'role overview',
      // Multilingual (EU / APAC)
      'deine aufgaben', 'ihre aufgaben', 'aufgaben', 'was dich erwartet', 'tätigkeitsbeschreibung',
      'missions', 'vos missions', 'description du poste', 'responsabilités',
      '業務内容', '仕事内容', '職務内容',
      '주요업무', '담당업무',
      '岗位职责', '工作职责', '职位描述',
    ],
  ],
  [
    'benefits',
    [
      'what we offer', 'what we can offer you', 'what we\'re offering',
      'benefits', 'perks', 'perks & benefits', 'perks and benefits',
      'benefits & perks', 'benefits and perks', 'compensation & benefits',
      'compensation and benefits', 'compensation', 'why join us',
      'why work with us', 'we offer', 'our benefits', 'what you\'ll get',
      'total rewards',
      // Multilingual (EU / APAC)
      'was wir bieten', 'unsere benefits', 'wir bieten',
      'ce que nous offrons', 'avantages',
      '福利厚生', '待遇・福利厚生',
      '혜택 및 복지', '복리후생',
      '福利待遇', '我们提供',
    ],
  ],
  [
    'physical',
    [
      'physical requirements', 'physical demands', 'working conditions',
      'work environment', 'physical abilities',
    ],
  ],
];

const HEADER_LOOKUP = new Map<string, RequirementSectionKey>();
for (const [kind, phrases] of HEADER_RULES) {
  for (const phrase of phrases) {
    HEADER_LOOKUP.set(phrase, kind);
  }
}

const HEADER_PHRASES: Array<[string, RequirementSectionKey]> = [...HEADER_LOOKUP.entries()].sort(
  (a, b) => b[0].length - a[0].length,
);

const COLON_ONLY_HEADERS: Array<[string, RequirementSectionKey]> = [
  ['you should', 'requirements'],
  ['you will need', 'requirements'],
];

const COLON_PHRASES: Array<[string, RequirementSectionKey]> = [
  ...HEADER_PHRASES,
  ...COLON_ONLY_HEADERS,
].sort((a, b) => b[0].length - a[0].length);

const COLON_HEADER_MAX = 90;
const SECTION_PRIORITY: InternalSectionKind[] = [
  'requirements',
  'preferred',
  'responsibilities',
  'physical',
  'benefits',
  'unknown',
];
const EXPOSED_SECTIONS: RequirementSectionKey[] = [
  'responsibilities',
  'requirements',
  'preferred',
  'physical',
  'benefits',
];

const SECTION_CAPS: Record<RequirementSectionKey, number> = {
  responsibilities: 16,
  requirements: 20,
  preferred: 12,
  benefits: 12,
  physical: 8,
};

// ------------------------------------------------------------------ normalisation

const HTML_ENTITY_NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
};

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&([a-zA-Z]+);/g, (full, name: string) => HTML_ENTITY_NAMED[name.toLowerCase()] ?? ' ');
}

const QMARK_BULLET_RE = /(?:(?<=\s)|^)\?(?=\s)/g;
const DASHES_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
const BULLETS_RE = /[\u2022\u2023\u25cf\u25aa\u25e6\u2043\u2219\u00b7*]/g;

function normaliseText(raw: string): string {
  let text = cleanDirtyJdText(raw || '');
  text = decodeBasicEntities(text);
  text = text.normalize('NFKC');
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text
    .replace(/\u2019|\u2018/g, '\'')
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u2026/g, '...');
  text = text.replace(QMARK_BULLET_RE, '-');
  text = text.replace(DASHES_RE, '-');
  text = text.replace(BULLETS_RE, '-');
  text = text.replace(/[ \t\u00a0]+/g, ' ');
  text = text.replace(/[ \t]+-[ \t]+/g, ' - ');
  return text.trim();
}

const GARBAGE_ONLY_RE = /^[\s?\-*.,;:/\\|_'\"()\[\]0-9]*$/;

export function isGarbageText(raw: string): boolean {
  const body = (raw || '').trim();
  if (body.length < 40) return false;
  let qmarks = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '?') qmarks += 1;
  }
  if (qmarks / body.length > 0.25) return true;
  return GARBAGE_ONLY_RE.test(body);
}

export function itemKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, '').slice(0, 120);
}

function isAsciiAlnum(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiLetter(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiUpper(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 65 && code <= 90;
}

function isNonAsciiScript(text: string): boolean {
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

// ------------------------------------------------------------------ header segmentation

function wholeLineHeader(line: string): [number, number, RequirementSectionKey] | null {
  const stripped = line.trim();
  if (stripped.length > COLON_HEADER_MAX) return null;
  const endsWithColon = stripped.endsWith(':') || stripped.endsWith('：');
  const bare = stripped.replace(/[:：\s]+$/g, '').replace(/^[#\-\s]+/, '').trim();
  const bareLower = bare.toLowerCase();

  // Exact match on a short standalone heading line (with or without colon), e.g. "岗位职责", "What You'll Do"
  if (bare.length <= 60) {
    const exactKind = HEADER_LOOKUP.get(bareLower);
    if (exactKind) return [0, line.length, exactKind];
  }

  if (!endsWithColon) return null;
  const low = stripped.toLowerCase();
  for (const [phrase, kind] of COLON_PHRASES) {
    const idx = low.indexOf(phrase);
    if (idx < 0) continue;
    const end = idx + phrase.length;
    if (!isNonAsciiScript(phrase)) {
      if (idx > 0 && isAsciiAlnum(low[idx - 1])) continue;
      if (end < low.length && isAsciiAlnum(low[end])) continue;
    }
    return [0, line.length, kind];
  }
  return null;
}

export function stripTrailingHeader(input: string): string {
  let text = input;
  let changed = true;
  while (changed) {
    changed = false;
    const low = text.toLowerCase().replace(/[ /&,:：]+$/g, '');
    for (const [phrase] of HEADER_PHRASES) {
      if (low.endsWith(` ${phrase}`) || low === phrase || (isNonAsciiScript(phrase) && low.endsWith(phrase))) {
        const cut = text.toLowerCase().lastIndexOf(phrase);
        if (cut < 0) continue;
        const actual = text.slice(cut, cut + phrase.length);
        const headRaw = text.slice(0, cut).trimEnd();
        const titleCased = isNonAsciiScript(actual) || isAsciiUpper(actual[0] ?? '') || actual === actual.toUpperCase();
        const chained = /(?:\s+and|\/|&)$/.test(headRaw);
        if (!titleCased && !chained) break;
        const head = headRaw.replace(/[ /&,\-:：]+$/g, '');
        if (head.length >= 15) {
          text = head;
          changed = true;
        }
        break;
      }
    }
  }
  return text;
}

function headerCandidates(line: string): Array<[number, number, RequirementSectionKey]> {
  const whole = wholeLineHeader(line);
  if (whole) return [whole];

  const low = line.toLowerCase();
  const found: Array<[number, number, RequirementSectionKey]> = [];

  for (const [phrase, kind] of COLON_ONLY_HEADERS) {
    const needle = `${phrase}:`;
    let start = 0;
    while (true) {
      const idx = low.indexOf(needle, start);
      if (idx < 0) break;
      start = idx + 1;
      if (idx === 0 || !isAsciiAlnum(low[idx - 1])) {
        found.push([idx, idx + phrase.length, kind]);
      }
    }
  }

  for (const [phrase, kind] of HEADER_PHRASES) {
    const nonAscii = isNonAsciiScript(phrase);
    let start = 0;
    while (true) {
      const idx = low.indexOf(phrase, start);
      if (idx < 0) break;
      start = idx + 1;
      const end = idx + phrase.length;
      if (!nonAscii) {
        if (idx > 0 && isAsciiAlnum(low[idx - 1])) continue;
        if (end < low.length && isAsciiAlnum(low[end])) continue;
      }
      const actual = line.slice(idx, end);
      const prev = line.slice(0, idx).replace(/[ \t"'(-]+$/g, '');
      const chained = /(?:\/|&|\s+and)$/i.test(prev);
      const titleCased = nonAscii || isAsciiUpper(actual[0] ?? '') || actual === actual.toUpperCase();
      if (!titleCased && !chained) continue;
      found.push([idx, end, kind]);
    }
  }

  found.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : b[1] - a[1]));
  const dedup: Array<[number, number, RequirementSectionKey]> = [];
  let lastEnd = -1;
  for (const [s, e, k] of found) {
    if (s < lastEnd) continue;
    dedup.push([s, e, k]);
    lastEnd = e;
  }
  return dedup;
}

function trimPunct(text: string): string {
  return text.replace(/^[ \t\-"'.,;:：]+|[ \t\-"'.,;:：]+$/g, '');
}

function segmentSections(text: string): Array<[InternalSectionKind, string[]]> {
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  const sections: Array<[InternalSectionKind, string[]]> = [];
  let currentKind: InternalSectionKind = 'unknown';
  let current: string[] = [];

  const flush = () => {
    if (current.length > 0) {
      sections.push([currentKind, current]);
      current = [];
    }
  };

  for (const line of lines) {
    const cands = headerCandidates(line);
    if (cands.length === 0) {
      current.push(line);
      continue;
    }
    let pos = 0;
    for (const [s, e, kind] of cands) {
      const before = trimPunct(line.slice(pos, s));
      if (before) current.push(before);
      flush();
      currentKind = kind;
      pos = e;
    }
    const tail = trimPunct(line.slice(pos));
    if (tail) current.push(tail);
  }
  flush();
  return sections;
}

// ------------------------------------------------------------------ item carving

const ITEM_START_RE = /\s+-\s+(?=[^\s])/;
const SENT_SPLIT_RE = /(?<=[.!?。！？])\s+(?=[A-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af])/;
const NUMBERED_RE = /(?:^|[\s;:])\d{1,2}[.)]\s+[A-Z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

const RUNON_RE =
  /(?<=[a-z0-9).])\s+(?=(?:Experience|Experienced|Ability|Able to|Knowledge|Strong|Excellent|Proven|Demonstrated|Must|Minimum|Bachelor|Master|Ph\.?D|You have|You will|At least|Familiarity|Familiar with|Proficien|Prior|Previous|Advanced|Solid|Working knowledge|Skilled|Certified|Current|Valid|Outstanding|Effective|Willing|Comfortable|Understanding|Background|Degree|Track record|Hands-on|Deep|Good|\d{1,2}\+?\s*years|BA\/BS|B\.?A\.?\/B\.?S\.?|BS\/BA|Bachelor'?s?|Master'?s?|MBA|Ph\.?D)\b)/;

const NOISE_RE =
  /(?:we'?d love to hear|please apply|apply today|click here|equal opportunit|if you'?re looking for|we are an equal|all qualified applicants|no agencies|this job description represents|we value moving quickly|job application for|are you (?:a|an|looking)|do you (?:have|want)|want to (?:join|be part)|ready to (?:join|apply))/i;

const LEGAL_RE =
  /(?:unsolicited resume|search firm|search-firm|recruit(?:er|ment) agenc|staffing agenc|we (?:will )?(?:not )?pay any fee|official communication will come from|will come from an? @|regardless of (?:race|color|colour|religion|sex|gender|age|disability)|without regard to (?:race|color|colour|religion|sex|gender|age|disability)|we (?:don'?t|do not|does not) regard|equal opportunit|affirmative action|\beeo\b|committed to (?:a )?(?:diverse|diversity|inclusion)|value diversity|deemed to (?:accept|have accepted)|regardless of any other|privacy (?:policy|notice)|terms (?:and|&) conditions|(?:special need|requires?) accommodation|reasonable accommodation|need (?:any )?accommodations?|recruiting contact|accommodation(?:s)? (?:are|is) available|e-?verify|pay (?:range|transparency)|candidate (?:privacy|data)|submitting your (?:application|resume))/i;

const INCOMPLETE_TAIL_RE =
  /\b(?:and|or|the|a|an|of|to|for|with|in|on|at|by|as|that|which|is|are|be|will|shall|such|including|e\.g|i\.e)\s*$/i;

function chunkHasBullet(chunk: string): boolean {
  const trimmed = chunk.trim();
  return trimmed.startsWith('-') || ` ${chunk}`.includes(' - ');
}

function splitInlineItems(text: string): string[] {
  let trimmed = text.trim();
  if (trimmed.startsWith('- ')) trimmed = trimmed.slice(2);
  else if (trimmed.startsWith('-') && trimmed.length > 1 && trimmed[1] !== '-') trimmed = trimmed.slice(1).trim();
  return ` ${trimmed}`
    .split(ITEM_START_RE)
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitRunon(item: string): string[] {
  if (item.length < 180) return [item];
  return item.split(RUNON_RE).map((part) => part.trim()).filter(Boolean);
}

function itemsWithProvenance(chunks: string[]): ItemProvenance[] {
  const rawItems: Array<{ text: string; fromStructure: boolean; fromBullet: boolean }> = [];
  for (const chunk of chunks) {
    const bullet = chunkHasBullet(chunk);
    const structured = bullet || NUMBERED_RE.test(chunk);
    for (const piece of splitInlineItems(chunk)) {
      if (piece.length < 3) continue;
      const sentences = piece.split(SENT_SPLIT_RE).map((s) => s.trim());
      for (const sentence of sentences) {
        const minLen = isNonAsciiScript(sentence) ? 8 : 15;
        if (sentence.length >= minLen) {
          for (const part of splitRunon(sentence)) {
            rawItems.push({ text: part, fromStructure: structured, fromBullet: bullet });
          }
        }
      }
    }
  }

  const cleaned: ItemProvenance[] = [];
  const seen = new Set<string>();
  for (const entry of rawItems) {
    let it = entry.text.replace(/^[-:\s]+/, '').trim();
    it = stripTrailingHeader(it);
    it = it.replace(/\s+/g, ' ').trim();
    const minLen = isNonAsciiScript(it) ? 6 : 12;
    if (it.length < minLen || it.length > 450) continue;
    const first = it[0] ?? '';
    if (!entry.fromBullet && isAsciiLetter(first) && !isAsciiUpper(first)) continue;
    if (NOISE_RE.test(it) || LEGAL_RE.test(it)) continue;
    if (INCOMPLETE_TAIL_RE.test(it)) continue;
    const key = itemKey(it);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push({ text: it, fromStructure: entry.fromStructure, fromBullet: entry.fromBullet });
  }
  return cleaned;
}

// ------------------------------------------------------------------ optional promotion

const OPTIONAL_ITEM_RE =
  /(?:\(\s*(?:nice[- ]to[- ]have|preferred|desirable|a plus|an advantage|bonus|not required|optional)\s*\)|\b(?:nice[- ]to[- ]have|bonus points?|preferred but not required|not required[, ]+but (?:preferred|desired|helpful)|(?:is|would be) (?:a|an) (?:plus|advantage|bonus)|is (?:desirable|preferred|helpful but not required))\b)/i;

function promoteOptionalRequirements(sections: Map<InternalSectionKind, string[]>): void {
  const requirements = sections.get('requirements');
  if (!requirements || requirements.length === 0) return;
  const keep: string[] = [];
  const promoted: string[] = [];
  for (const item of requirements) {
    if (item.trim().length >= 15 && OPTIONAL_ITEM_RE.test(item)) {
      promoted.push(item);
    } else {
      keep.push(item);
    }
  }
  if (promoted.length === 0) return;
  if (keep.length > 0) sections.set('requirements', keep);
  else sections.delete('requirements');
  const pref = sections.get('preferred') ?? [];
  pref.push(...promoted);
  sections.set('preferred', pref);
}

// ------------------------------------------------------------------ quality gate v2

const MIN_CUE_RATIO = 1 / 3;
const RECOVERED_CUE_RATIO = 2 / 3;
const RECOVERED_MIN_ITEMS = 3;

const REQ_CUE_RE =
  /\b(?:years?|degree|bachelor'?s?|master'?s?|ph\.?d|doctorate|experience|proficien\w*|familiar\w*|knowledge|abilit(?:y|ies)|able to|expertise|understanding|background|major|gpa|certif\w*|licen[cs]e|fluent|fluency|required|requires?|skills?|demonstrated|track record|hands-on|erfahrung|kenntnisse|studium|abschluss|expérience|compétences|diplôme)\b|(?:经验|学历|本科|硕士|熟悉|掌握|具备|経験|必須|경력|학위)/i;

const PREF_CUE_RE =
  /(?:\b(?:plus|bonus|preferred|desirable|advantage|ideally|helpful|vorteil|wünschenswert|atout)\b|nice[- ]to[- ]have|good to have|great to have|a plus|加分|优先|歓迎|우대)/i;

const CUES: Record<'requirements' | 'preferred', RegExp> = {
  requirements: REQ_CUE_RE,
  preferred: PREF_CUE_RE,
};

const INTRO_PROSE_RE =
  /\b(?:is|are|was|were|has|have|had|we|our|us|company|founded|builds?|helps?|connects?|provides?|offers?|speciali[sz]es?|mission|empowers?|enables?|partners?|develops?|delivers?)\b/i;

const LABEL_START_RE =
  /^(?:general summary|summary|about us|about the company|our stack|tech stack|benefits|what we offer|additional information|other & additional)\b\s*(?::.*)?$/i;
const ABOUT_LABEL_RE = /^about\s+(?:[A-Za-z0-9&.'-]+\s*){1,3}$/i;
const LEAD_PUNCT_RE = /^\s*[,;]/;
const LEAD_AND_RE = /^\s*and\b/i;
const TRAILING_TAIL_RE = /(?:,|;|&|\/|-|\band|\bor|\bwith|\bto|\bfor|\bof)$/i;
const VERB_HINT_RE =
  /\b(?:is|are|was|were|be|been|has|have|had|do|does|did|you|we|they|must|should|can|could|will|would|may|might|need|needs|required?|prefer\w*|able|ability|know\w*|work\w*|build\w*|develop\w*|manage\w*|lead\w*|write|speak\w*|use|using|apply|join|thrive|enjoy|hold|possess|obtain|maintain|travel|relocate|bring)\b/i;

function normalizeWords(text: string): string {
  return (text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCompanyName(text: string, company: string): string {
  if (!company) return text;
  let out = text.replace(new RegExp(escapeRegExp(company), 'gi'), ' ');
  out = out.replace(/\b(?:inc|ltd|limited|llc|plc|gmbh|corp|corporation|co)\b\.?/gi, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

function extractIntroSentences(description: string): string[] {
  const lines = (description || '').replace(/\r\n/g, '\n').slice(0, 800).split('\n');
  const introParagraphs: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // Once a JD starts a bullet list or an explicit section heading (e.g. "Responsibilities:",
    // "Deine Aufgaben:"), the opening company-intro block has ended.
    if (/^[-•*\u2022]/.test(trimmed) || wholeLineHeader(trimmed) !== null) break;
    introParagraphs.push(trimmed);
    if (introParagraphs.join(' ').length >= 600) break;
  }
  const head = introParagraphs.join(' ').replace(/\s+/g, ' ').slice(0, 600);
  const out: string[] = [];
  for (const sent of head.split(/(?<=[.!?])\s+/)) {
    const trimmed = sent.trim();
    if (trimmed.length >= 30 && INTRO_PROSE_RE.test(trimmed)) {
      out.push(trimmed);
    }
    if (out.length >= 5) break;
  }
  return out;
}

/** Longest common substring length (bounded O(n*m) on short intro strings <= 450 chars). */
function longestCommonSubstringLen(a: string, b: string): number {
  if (!a || !b) return 0;
  let best = 0;
  const prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    const ca = a.charCodeAt(i - 1);
    let diag = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const saved = prev[j];
      if (ca === b.charCodeAt(j - 1)) {
        const val = diag + 1;
        prev[j] = val;
        if (val > best) best = val;
      } else {
        prev[j] = 0;
      }
      diag = saved;
    }
  }
  return best;
}

function isCompanyIntro(item: string, introSentences: string[], company: string): boolean {
  const itemN = normalizeWords(stripCompanyName(item, company));
  if (itemN.length < 25) return false;
  const itemTokens = itemN.split(' ').filter((w) => w.length >= 4);
  for (const sent of introSentences) {
    const sentN = normalizeWords(stripCompanyName(sent, company));
    if (sentN.length < 20) continue;
    if (sentN.includes(itemN)) return true;
    // Fast pre-filter: if < 3 meaningful words overlap, an 80% contiguous common
    // block is impossible; skip the O(n*m) LCS matrix completely (10x speedup).
    let shared = 0;
    for (const token of itemTokens) {
      if (sentN.includes(token)) {
        shared += 1;
        if (shared >= 3) break;
      }
    }
    if (shared < 3) continue;
    const lcs = longestCommonSubstringLen(itemN, sentN);
    if (lcs / itemN.length >= 0.8) return true;
  }
  return false;
}

function isLabelFragment(item: string): boolean {
  const body = item.trim();
  if (LABEL_START_RE.test(body) || ABOUT_LABEL_RE.test(body)) return true;
  if (body.endsWith(':') && body.length < 60) return true;
  return LEAD_PUNCT_RE.test(body) || LEAD_AND_RE.test(body);
}

function isShortFragment(item: string): boolean {
  const body = item.trim();
  if (isNonAsciiScript(body)) return false;
  if (body.length >= 25 || VERB_HINT_RE.test(body)) return false;
  const alphaCount = (body.match(/[A-Za-z]/g) ?? []).length;
  if (alphaCount < 3) return true;
  const first = body[0] ?? '';
  if (isAsciiLetter(first) && !isAsciiUpper(first)) return true;
  return TRAILING_TAIL_RE.test(body);
}

function itemDropRule(
  kind: 'requirements' | 'preferred',
  item: string,
  introSentences: string[],
  company: string,
): string | null {
  if (CUES[kind].test(item)) return null;
  if (isCompanyIntro(item, introSentences, company)) return 'company_intro';
  if (isLabelFragment(item)) return 'label_fragment';
  if (isShortFragment(item)) return 'short_fragment';
  return null;
}

function sectionDropReason(
  kind: 'requirements' | 'preferred',
  items: string[],
  hasHeader: boolean,
  structuredCount: number,
  cueHits: number,
): string | null {
  const ratio = cueHits / items.length;
  if (!hasHeader && structuredCount === 0) {
    const recovered = items.length >= RECOVERED_MIN_ITEMS && ratio >= RECOVERED_CUE_RATIO;
    if (!recovered) {
      return `${kind}: prose-only (no bullet/header), ${cueHits}/${items.length} cues`;
    }
  }
  if (kind === 'preferred' && hasHeader) return null;
  if (ratio < MIN_CUE_RATIO) {
    return `${kind}: cue ratio ${cueHits}/${items.length} < 1/3`;
  }
  return null;
}

function applyQualityGate(
  exposed: RequirementSections,
  evidence: Map<string, EvidenceFlags>,
  description: string,
  company: string,
): NativeStructuredQuality {
  const dropped: string[] = [];
  const reasons: string[] = [];
  const itemDrops: NonNullable<NativeStructuredQuality['item_drops']> = [];
  const introSentences = extractIntroSentences(description);

  for (const kind of ['requirements', 'preferred'] as const) {
    const items = exposed[kind];
    if (!items || items.length === 0) continue;

    const kept: string[] = [];
    const removedCounts: Record<string, number> = {};
    let removedTotal = 0;

    for (const item of items) {
      const rule = itemDropRule(kind, item, introSentences, company);
      if (rule === null) {
        kept.push(item);
      } else {
        removedCounts[rule] = (removedCounts[rule] ?? 0) + 1;
        removedTotal += 1;
      }
    }

    if (removedTotal > 0) {
      itemDrops.push({ section: kind, count: removedTotal, rules: removedCounts });
      const summary = Object.entries(removedCounts).map(([r, n]) => `${r}x${n}`).join(', ');
      reasons.push(`${kind}: item gate removed ${removedTotal} (${summary})`);
      exposed[kind] = kept;
    }

    if (kept.length === 0) {
      dropped.push(kind);
      reasons.push(`${kind}: no items left after item gate`);
      delete exposed[kind];
      continue;
    }

    let hasHeader = false;
    let structuredCount = 0;
    let cueHits = 0;
    for (const item of kept) {
      const ev = evidence.get(itemKey(item));
      if (ev?.header) hasHeader = true;
      if (ev?.structure) structuredCount += 1;
      if (CUES[kind].test(item)) cueHits += 1;
    }

    const dropReason = sectionDropReason(kind, kept, hasHeader, structuredCount, cueHits);
    if (dropReason !== null) {
      dropped.push(kind);
      reasons.push(dropReason);
      delete exposed[kind];
    }
  }

  // Light item-level hygiene on responsibilities & benefits: strip obvious label fragments
  // (and company-intro prose only if the item did not come from an explicit bullet/header).
  for (const kind of ['responsibilities', 'benefits'] as const) {
    const items = exposed[kind];
    if (!items || items.length === 0) continue;
    const kept = items.filter((item) => {
      if (isLabelFragment(item)) return false;
      const ev = evidence.get(itemKey(item));
      if (!ev?.structure && isCompanyIntro(item, introSentences, company)) return false;
      return true;
    });
    if (kept.length === 0) {
      delete exposed[kind];
    } else if (kept.length < items.length) {
      exposed[kind] = kept;
    }
  }

  // Enforce clean display caps per section
  for (const key of EXPOSED_SECTIONS) {
    const items = exposed[key];
    if (items && items.length > SECTION_CAPS[key]) {
      exposed[key] = items.slice(0, SECTION_CAPS[key]);
    }
  }

  const quality: NativeStructuredQuality = {
    gate: 'v2',
    dropped,
    reason: reasons.join('; '),
  };
  if (itemDrops.length > 0) {
    quality.item_drops = itemDrops;
  }
  return quality;
}

// ------------------------------------------------------------------ facets

const DEGREES: Array<[NonNullable<RequirementFacets['education_level']>, RegExp]> = [
  ['phd', /\b(?:ph\.?\s?d\.?|doctorate|doctoral)\b|博士/i],
  ['master', /\b(?:master'?s?|m\.s\.c?\.?|m\.?sc\.?|mba|m\.?eng\.?|ms\s+(?:in|degree|or|\/)\b|(?:bs|ba)\/ms\b|ms\/phd\b)\b|硕士|修士/i],
  ['bachelor', /\b(?:bachelor'?s?|b\.s\.c?\.?|b\.?sc\.?|b\.a\.|b\.?eng\.?|undergraduate\s+degree|(?:bs|ba)\s+(?:in|degree|or|\/)\b|ba\/bs\b|bs\/ms\b)\b|本科|学士/i],
  ['associate', /\b(?:associate'?s?\s+degree|a\.a\.s\.?)\b/i],
  ['high_school', /\b(?:high\s+school\s+diploma|ged\s+(?:required|preferred|equivalent|or)|secondary\s+school\s+diploma)\b/i],
];

// Stricter degree patterns for full-JD prose fallback (avoids matching "MS Office" or "BA").
const FULL_TEXT_DEGREES: Array<[NonNullable<RequirementFacets['education_level']>, RegExp]> = [
  ['phd', /\b(?:ph\.?\s?d\.?|doctorate|doctoral\s+degree)\b|博士/i],
  ['master', /\b(?:master'?s?\s+(?:degree|in\b)|m\.s\.c?\.?\s+(?:in|degree|or|\/)|mba\s+(?:degree|preferred|required)|m\.?eng\b|m\.?sc\.?\s+(?:in|degree)|(?:bs|ba)\/ms\b|ms\/phd\b)\b|硕士|修士/i],
  ['bachelor', /\b(?:bachelor'?s?\s+(?:degree|in\b)|bachelor\s+of\s+(?:science|arts|engineering)|undergraduate\s+degree|bs\/ms|ba\/bs|b\.s\.\/m\.s\.|b\.a\.\/b\.s\.|b\.?sc\.?\s+(?:in|degree))\b|本科|学士/i],
  ['associate', /\b(?:associate'?s?\s+degree)\b/i],
  ['high_school', /\b(?:high\s+school\s+diploma|ged\s+(?:required|equivalent))\b/i],
];

const EDUCATION_FIELD_RE =
  /\b(?:degree|bachelor'?s?|master'?s?|ph\.?d|major)\s+in\s+([A-Za-z][A-Za-z ,/&()\-]{2,60})/i;

const CERT_GENERIC_RE = /\b(?:certified|certification|certificate|licensed|license|accredited)\b/i;
const CERT_NAMED_RE =
  /\b(?:PMP|CPA|CFA|CISSP|AWS Certified|Azure Certified|Scrum Master|Six Sigma|ITIL|CPR|BLS|ACLS|RN|LPN|CNA|PE|EIT|Series 7|Series 63)\b/g;

const AUTH_RE =
  /(?:authori[sz]ed to work|work authori[sz]ation|right to work|no sponsorship|sponsorship (?:is )?(?:not )?(?:available|provided)|will not sponsor|visa sponsorship|require sponsorship|security clearance|citizenship|green card|h-?1b|opt\b|cpt\b)/gi;

const LANG_RE =
  /\b(?:bilingual|fluent in|proficien(?:t|cy) in)\s+(?:English|Spanish|French|German|Mandarin|Chinese|Japanese|Korean|Portuguese|Arabic)\b/i;

const PHYS_RE =
  /\b(?:lift|carry|stand|walk|bend|kneel|crouch|reach|climb)\w*\b.{0,40}?\b(?:pounds|lbs|kg|hours?)\b/i;

function extractFacets(items: string[], fullCleanText: string, title?: string | null): RequirementFacets {
  const blob = items.join('\n');
  const out: RequirementFacets = {};

  // Reuse shared connector experience parser (guards against "18 years old" age rules)
  const exp = extractExperienceFromDescription(blob);
  if (exp.min != null) out.experience_min_years = exp.min;
  if (exp.max != null) out.experience_max_years = exp.max;

  for (const [level, pattern] of DEGREES) {
    if (pattern.test(blob)) {
      out.education_level = level;
      break;
    }
  }
  // Fall back to fullCleanText if structured bullet items didn't include the degree line
  if (!out.education_level && fullCleanText) {
    for (const [level, pattern] of FULL_TEXT_DEGREES) {
      if (pattern.test(fullCleanText)) {
        out.education_level = level;
        break;
      }
    }
  }

  const fieldMatch = EDUCATION_FIELD_RE.exec(blob) ?? (fullCleanText ? EDUCATION_FIELD_RE.exec(fullCleanText) : null);
  if (fieldMatch) {
    const field = fieldMatch[1].replace(/^[ ,;/]+|[ ,;/]+$/g, '').replace(/\s+/g, ' ').trim();
    if (field.length > 2 && field.length < 60) {
      out.education_field = field;
    }
  }

  // Canonical zero-AI skill extraction over the structured blob (falls back to fullCleanText if blob had none)
  const skills = extractSkillsFromDescription(blob, 10);
  const resolvedSkills = skills.length > 0 ? skills : extractSkillsFromDescription(fullCleanText, 10);
  if (resolvedSkills.length > 0) {
    out.skills = resolvedSkills;
  }

  const perks = extractPerksFromDescription(fullCleanText || blob, 8);
  if (perks.length > 0) {
    out.perks = perks;
  }

  const languages = extractLanguagesFromDescription(fullCleanText || blob, 4);
  if (languages.length > 0) {
    out.languages = languages;
  }

  const certs = [...new Set(blob.match(CERT_NAMED_RE) ?? [])].sort();
  if (certs.length > 0) {
    out.certifications = certs.slice(0, 8);
  } else if (CERT_GENERIC_RE.test(blob)) {
    out.has_certification_requirement = true;
  }

  const authMatches = blob.match(AUTH_RE) ?? [];
  const auth = [...new Set(authMatches.map((m) => m.toLowerCase()))].sort();
  if (auth.length > 0) {
    out.work_authorization = auth.slice(0, 4);
  }

  const langMatch = LANG_RE.exec(blob);
  if (langMatch) {
    out.language_requirement = langMatch[0].trim();
  }

  if (PHYS_RE.test(blob)) {
    out.has_physical_requirements = true;
  }

  const workplaceMode = extractWorkplaceFromDescription(fullCleanText, title);
  if (workplaceMode) {
    out.workplace_mode = workplaceMode;
  }

  return out;
}

// ------------------------------------------------------------------ public API

/**
 * Deterministically structure an official job posting into display-ready
 * sections + facets with zero LLM usage.
 *
 * Returns `null` when all source fields are empty, too short, mojibake, or
 * detected as scraped nav/shell pollution.
 */
export function structureJobNative(input: NativeStructurerInput): NativeStructuredRequirements | null {
  const rawDescription = typeof input.description === 'string' ? jobHtmlToPlainText(input.description) : '';
  const rawRequirements = typeof input.requirements === 'string' ? jobHtmlToPlainText(input.requirements) : '';
  const rawResponsibilities = typeof input.responsibilities === 'string' ? jobHtmlToPlainText(input.responsibilities) : '';
  const rawNiceToHave = typeof input.nice_to_have === 'string' ? jobHtmlToPlainText(input.nice_to_have) : '';
  const company = typeof input.company === 'string' ? input.company.trim() : '';

  const cleanDesc = rawDescription && !detectPollutedDescription(rawDescription).polluted
    ? cleanDirtyJdText(rawDescription)
    : '';
  const hasAny = Boolean(cleanDesc || rawRequirements.trim() || rawResponsibilities.trim() || rawNiceToHave.trim());
  if (!hasAny) return null;

  const scored = new Map<string, ScoredItem>();
  const evidence = new Map<string, EvidenceFlags>();

  const addItems = (items: ItemProvenance[], target: InternalSectionKind, score: number, header: boolean) => {
    for (const item of items) {
      const key = itemKey(item.text);
      if (!key) continue;
      const prev = scored.get(key);
      if (!prev || score > prev.score) {
        scored.set(key, { score, kind: target, text: item.text });
        evidence.set(key, { structure: item.fromStructure, header });
      }
    }
  };

  const sources: Array<[InternalSectionKind, string, number]> = [
    ['responsibilities', rawResponsibilities, 20],
    ['requirements', rawRequirements, 25],
    ['preferred', rawNiceToHave, 15],
    ['unknown', cleanDesc, 25],
  ];

  for (const [kind, raw, cap] of sources) {
    if (!raw || !raw.trim() || isGarbageText(raw)) continue;
    const segs = segmentSections(normaliseText(raw));
    for (const [segKind, chunks] of segs) {
      const items = itemsWithProvenance(chunks);
      if (items.length === 0) continue;
      if (segKind !== 'unknown') {
        addItems(items.slice(0, cap), segKind, 2, true);
      } else {
        addItems(items.slice(0, cap), kind, kind !== 'unknown' ? 1 : 0, false);
      }
    }
  }

  // Let description contribute to requirements when the dedicated field missed
  const reqCount = [...scored.values()].filter((v) => v.kind === 'requirements').length;
  if (reqCount < 3 && cleanDesc && !isGarbageText(cleanDesc)) {
    const segs = segmentSections(normaliseText(cleanDesc));
    for (const [segKind, chunks] of segs) {
      if (segKind === 'requirements' || segKind === 'unknown') {
        const items = itemsWithProvenance(chunks);
        addItems(items.slice(0, 25), 'requirements', 1, segKind !== 'unknown');
      }
    }
  }

  const deduped = new Map<InternalSectionKind, string[]>();
  const sortedScored = [...scored.values()].sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    return SECTION_PRIORITY.indexOf(a.kind) - SECTION_PRIORITY.indexOf(b.kind);
  });
  for (const entry of sortedScored) {
    const list = deduped.get(entry.kind) ?? [];
    list.push(entry.text);
    deduped.set(entry.kind, list);
  }

  promoteOptionalRequirements(deduped);

  const exposed: RequirementSections = {};
  for (const key of EXPOSED_SECTIONS) {
    const list = deduped.get(key);
    if (list && list.length > 0) exposed[key] = [...list];
  }

  const exposedCount = EXPOSED_SECTIONS.reduce((sum, key) => sum + (exposed[key]?.length ?? 0), 0);
  if (exposedCount < 4) {
    const fallback = deduped.get('unknown') ?? [];
    if (fallback.length > 0) {
      exposed.requirements = [...(exposed.requirements ?? []), ...fallback.slice(0, 10)];
    }
  }

  const quality = applyQualityGate(exposed, evidence, cleanDesc, company);

  const droppedSet = new Set(quality.dropped);
  const facetItems: string[] = [];
  for (const kind of SECTION_PRIORITY) {
    if (droppedSet.has(kind)) continue;
    const list = deduped.get(kind);
    if (list) facetItems.push(...list);
  }

  const finalItemCount = EXPOSED_SECTIONS.reduce((sum, key) => sum + (exposed[key]?.length ?? 0), 0);
  const finalSectionCount = EXPOSED_SECTIONS.filter((key) => (exposed[key]?.length ?? 0) > 0).length;

  const fullCleanText = [cleanDesc, rawRequirements, rawResponsibilities, rawNiceToHave].filter(Boolean).join('\n');
  const facets = finalItemCount > 0 || fullCleanText.length >= 120
    ? extractFacets(facetItems.length > 0 ? facetItems : [fullCleanText], fullCleanText, input.title)
    : {};

  return {
    sections: exposed,
    facets,
    item_count: finalItemCount,
    section_count: finalSectionCount,
    engine: NATIVE_STRUCTURER_VERSION,
    quality,
  };
}

/**
 * Merge a freshly computed `native-v2` payload with any existing stored payload.
 * Preserves historical `llm` sub-object if present (never discards curated LLM data).
 */
export function mergeNativeStructuredRequirements(
  existing: unknown,
  computed: NativeStructuredRequirements,
): Record<string, unknown> {
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    const prev = existing as Record<string, unknown>;
    if (prev.llm && typeof prev.llm === 'object') {
      const prevFacets = prev.facets && typeof prev.facets === 'object' && !Array.isArray(prev.facets)
        ? (prev.facets as Record<string, unknown>)
        : {};
      const mergedFacets: Record<string, unknown> = {
        ...computed.facets,
        ...prevFacets,
      };
      if (!Array.isArray(prevFacets.skills) || prevFacets.skills.length === 0) {
        if (computed.facets.skills && computed.facets.skills.length > 0) {
          mergedFacets.skills = computed.facets.skills;
        }
      }
      if (!Array.isArray(prevFacets.perks) || prevFacets.perks.length === 0) {
        if (computed.facets.perks && computed.facets.perks.length > 0) {
          mergedFacets.perks = computed.facets.perks;
        }
      }
      if (!Array.isArray(prevFacets.languages) || prevFacets.languages.length === 0) {
        if (computed.facets.languages && computed.facets.languages.length > 0) {
          mergedFacets.languages = computed.facets.languages;
        }
      }
      return {
        ...prev,
        facets: mergedFacets,
      };
    }
  }
  return computed as unknown as Record<string, unknown>;
}
