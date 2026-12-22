const CONTENT_FIELDS = [
  'description',
  'overview',
  'responsibilities',
  'requirements',
  'nice_to_have',
] as const;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  bdquo: '„',
  bull: '•',
  cent: '¢',
  copy: '©',
  dagger: '†',
  darr: '↓',
  deg: '°',
  divide: '÷',
  emsp: ' ',
  ensp: ' ',
  euro: '€',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  gt: '>',
  harr: '↔',
  hellip: '…',
  laquo: '«',
  larr: '←',
  ldquo: '“',
  lsaquo: '‹',
  lsquo: '‘',
  lt: '<',
  mdash: '—',
  middot: '·',
  nbsp: ' ',
  ndash: '–',
  para: '¶',
  permil: '‰',
  plusmn: '±',
  pound: '£',
  quot: '"',
  raquo: '»',
  rarr: '→',
  rdquo: '”',
  reg: '®',
  rsaquo: '›',
  rsquo: '’',
  sbquo: '‚',
  sect: '§',
  thinsp: ' ',
  times: '×',
  trade: '™',
  uarr: '↑',
  yen: '¥',
};

const REAL_HTML_TAG_RE = /<\/?(?:p|div|span|br|ul|ol|li|h[1-6]|strong|b|em|i|u|s|sub|sup|a|table|thead|tbody|tr|td|th|section|article|header|footer|nav|aside|main|blockquote|pre|code|font|hr|img|style|script|noscript|svg|template|iframe|object|embed|meta|link|form|input|button|label|select|option)\b[^>]*>/gi;
const SMARTRECRUITERS_BROWSER_JUNK_RE = /^[^\n]{0,240}\|\s*SmartRecruiters(?:\s*[\r\n]+\s*|\s+)(?:(?:[-–—•*]\s*)?(?:Google Chrome|Microsoft Edge|Apple Safari|Mozilla Firefox)(?:\s*[\r\n]+\s*|\s+)){2,}/i;
const ORPHAN_HTML_ATTR_RE = /(^|[\s\n])(?:href|src|class|style|target|rel|aria-[a-z-]+)\s*=\s*(?:"[^"\n]{0,400}"|'[^'\n]{0,400}'|[^\s>\n]{1,400})>/gi;
const UNCLOSED_HTML_TAG_RE = /<\/?(?:p|div|span|ul|ol|li|h[1-6]|strong|b|em|i|a|table|tr|td|section|article|font|style|script)\b[^>]{0,400}$/gi;

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z\d]+);/gi, (entity, token: string) => {
    const normalized = token.toLowerCase();
    if (normalized.startsWith('#x')) {
      const codePoint = Number.parseInt(normalized.slice(2), 16);
      try {
        return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : entity;
      } catch {
        return entity;
      }
    }
    if (normalized.startsWith('#')) {
      const codePoint = Number.parseInt(normalized.slice(1), 10);
      try {
        return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : entity;
      } catch {
        return entity;
      }
    }
    return NAMED_HTML_ENTITIES[normalized] || entity;
  });
}

export function decodeHtmlEntitiesDeep(value: string): string {
  let decoded = value;
  // Some feeds encode HTML twice (for example &amp;lt;b&amp;gt;). A small bounded
  // loop handles that safely without repeatedly transforming normal text.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const next = decodeHtmlEntities(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

/**
 * Clean single-line metadata fields (`title`, `company`, `region`, `city`):
 * decodes HTML entities (including hex/decimal numeric entities), removes real
 * HTML tags without deleting intentional angle-bracket placeholders, and
 * normalizes NBSP/zero-width spaces.
 */
export function cleanPlainJobText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = repairMojibake(decodeHtmlEntitiesDeep(value))
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(REAL_HTML_TAG_RE, ' ')
    .replace(/[\u00a0\u200b\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

const WINDOWS_1252_BYTES: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87,
  'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a, '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e,
  '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

function repairMojibake(value: string): string {
  // Recover common UTF-8-as-Windows-1252 text (for example "â€™",
  // "FranÃ§ais", or "æµ‹è¯•").  The old implementation rejected valid
  // repaired characters such as "ç" because it treated them as suspicious,
  // so French and Chinese text remained corrupted.
  // Do not let a second mojibake lead be consumed as a continuation byte;
  // otherwise "æµ‹è¯•" is greedily split as "æµ‹è" and cannot decode.
  const continuation = '(?:(?![ÃÂâðæçèåé])[\\u0080-\\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ])';
  const group = `[ÃÂâðæçèåé]${continuation}{1,3}`;
  const pattern = new RegExp(`(?:${group})+`, 'g');
  return value.replace(pattern, (token) => {
    const bytes = Uint8Array.from([...token].map((character) => {
      const code = WINDOWS_1252_BYTES[character];
      return code ?? character.charCodeAt(0) & 0xff;
    }));
    try {
      const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      // Only accept a decode that removes at least one mojibake marker. This
      // prevents changing an already-valid string containing an isolated
      // Windows-1252 punctuation character.
      const beforeMarkers = (token.match(/[ÃÂâðæ]/g) || []).length;
      const afterMarkers = (repaired.match(/[ÃÂâðæ]/g) || []).length;
      return repaired && repaired !== token && afterMarkers < beforeMarkers ? repaired : token;
    } catch {
      return token;
    }
  });
}

/**
 * Converts job-board rich text into readable plain text. This keeps paragraphs
 * and list boundaries so the same data remains useful for detail pages and AI.
 */
export function jobHtmlToPlainText(value: unknown): string {
  if (typeof value !== 'string') return '';

  const withoutUnsafeBlocks = value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');

  const withLineBreaks = withoutUnsafeBlocks
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/(?:p|div|section|article|header|footer|h[1-6]|li|tr|blockquote)\s*>/gi, '\n')
    .replace(/<\s*(?:li|tr)\b[^>]*>/gi, '\n• ')
    .replace(/<\s*(?:p|div|section|article|header|footer|h[1-6]|ul|ol|table|blockquote)\b[^>]*>/gi, '\n');

  const decoded = repairMojibake(decodeHtmlEntitiesDeep(
    withLineBreaks
      .replace(/<[^>]*>/g, ' ')
      .replace(/[\u00a0\u200b\ufeff]/g, ' '),
  ));
  // A number of ATS APIs return every HTML tag as an entity (for example
  // `&lt;li&gt;`). Decode first, then apply the same block/list boundaries a
  // second time so requirements remain separate lines rather than one long
  // paragraph. This also keeps downstream field extraction tied to the
  // individual requirement where it appeared.
  const plainText = decoded
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/(?:p|div|section|article|header|footer|h[1-6]|li|tr|blockquote)\s*>/gi, '\n')
    .replace(/<\s*(?:li|tr)\b[^>]*>/gi, '\n• ')
    .replace(/<\s*(?:p|div|section|article|header|footer|h[1-6]|ul|ol|table|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(UNCLOSED_HTML_TAG_RE, ' ')
    .replace(ORPHAN_HTML_ATTR_RE, '$1')
    .replace(/[\u00a0\u200b\ufeff]/g, ' ')
    .replace(SMARTRECRUITERS_BROWSER_JUNK_RE, '');

  return plainText
    .split(/\r?\n/)
    .map((line) => line.replace(/[\t ]+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1] !== ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeStructuredSections(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const structured = value as Record<string, unknown>;
  const rawSections = structured.sections;
  if (!rawSections || typeof rawSections !== 'object' || Array.isArray(rawSections)) return value;
  let changed = false;
  const nextSections: Record<string, unknown> = {};
  for (const [key, items] of Object.entries(rawSections as Record<string, unknown>)) {
    if (!Array.isArray(items)) {
      nextSections[key] = items;
      continue;
    }
    const cleanedItems: unknown[] = [];
    for (const item of items) {
      if (typeof item !== 'string') {
        cleanedItems.push(item);
        continue;
      }
      if (!/[<&]/.test(item) && !/SmartRecruiters/i.test(item) && !/(?:href|style|class)\s*=/i.test(item)) {
        cleanedItems.push(item);
        continue;
      }
      const cleaned = jobHtmlToPlainText(item).replace(/\s+/g, ' ').trim();
      if (cleaned !== item) changed = true;
      if (cleaned) cleanedItems.push(cleaned);
    }
    nextSections[key] = cleanedItems;
  }
  if (!changed) return value;
  return { ...structured, sections: nextSections };
}

/**
 * Reject collector evidence accidentally persisted in the description column.
 * Real descriptions may contain braces, so only parsed objects with known
 * evidence/payload keys are quarantined.
 */
export function isDisplayableJobDescription(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim();
  if (!normalized) return false;
  if (!normalized.startsWith('{') || !normalized.endsWith('}')) return true;
  try {
    const parsed = JSON.parse(normalized) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
    const keys = Object.keys(parsed as Record<string, unknown>);
    return !keys.some((key) => [
      'source_evidence', 'structured_field_sources', 'source_type', 'raw_payload',
      'raw_response', 'field_evidence', 'evidence', 'widget', 'externalSpa',
    ].includes(key));
  } catch {
    return true;
  }
}

const PLAIN_METADATA_FIELDS = ['title', 'company', 'region'] as const;

export function sanitizeJobContent<T>(record: T): T {
  if (!record || typeof record !== 'object') return record;
  const source = record as Record<string, unknown>;
  const sanitized = { ...source } as Record<string, unknown>;
  for (const field of CONTENT_FIELDS) {
    const value = source[field];
    if (typeof value === 'string') {
      sanitized[field] = jobHtmlToPlainText(value);
    }
  }
  for (const field of PLAIN_METADATA_FIELDS) {
    const value = source[field];
    if (typeof value === 'string' && (/[&<]/.test(value) || /[\u00a0\u200b\ufeff]/.test(value))) {
      const cleaned = cleanPlainJobText(value);
      if (cleaned) sanitized[field] = cleaned;
    }
  }
  if (source.requirements_structured && typeof source.requirements_structured === 'object') {
    sanitized.requirements_structured = sanitizeStructuredSections(source.requirements_structured);
  }
  return sanitized as T;
}
