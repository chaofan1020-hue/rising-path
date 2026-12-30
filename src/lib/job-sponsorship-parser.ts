export type SponsorshipState = 'yes' | 'no' | 'unknown';

export type SponsorshipReason =
  | 'explicit_no'
  | 'export_control_itar'
  | 'security_clearance'
  | 'citizenship_required'
  | 'explicit_yes'
  | 'not_stated';

export interface ParsedSponsorship {
  state: SponsorshipState;
  reason: SponsorshipReason;
  quote: string | null;
}

function normalizeTextForSponsorship(rawText: string | null | undefined): string {
  if (!rawText) return '';
  return String(rawText)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;|&mdash;/gi, '-')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isSentenceBoundaryDot(text: string, idx: number): boolean {
  if (text[idx] !== '.') return false;
  const next = text[idx + 1];
  if (next && !/\s/.test(next)) return false;
  const before = text.slice(Math.max(0, idx - 6), idx + 1).toLowerCase();
  if (/(?:u\.s\.|u\.k\.|e\.g\.|i\.e\.|etc\.|vs\.|mr\.|ms\.|dr\.)$/.test(before)) {
    return false;
  }
  return true;
}

function extractQuote(text: string, matchIndex: number, matchLength: number, maxLen = 220): string {
  const safeStartMin = Math.max(0, matchIndex - 140);
  let start = matchIndex;
  while (start > safeStartMin) {
    const ch = text[start - 1];
    if (ch === '\n' || ch === '!' || ch === '?') break;
    if (ch === '.' && isSentenceBoundaryDot(text, start - 1)) break;
    start--;
  }

  const safeEndMax = Math.min(text.length, matchIndex + matchLength + 140);
  let end = matchIndex + matchLength;
  while (end < safeEndMax) {
    const ch = text[end];
    if (ch === '\n') break;
    if (ch === '!' || ch === '?') {
      end++;
      break;
    }
    if (ch === '.' && isSentenceBoundaryDot(text, end)) {
      end++;
      break;
    }
    end++;
  }

  let snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (snippet.length <= maxLen) return snippet;

  // Keep the matched span centered if a single bullet/sentence is very long.
  const relStart = Math.max(0, matchIndex - start);
  const half = Math.floor((maxLen - 6) / 2);
  const clipStart = Math.max(0, Math.min(snippet.length - maxLen, relStart - half));
  const clipEnd = Math.min(snippet.length, clipStart + maxLen - 3);
  snippet = snippet.slice(clipStart, clipEnd).trim();
  if (clipStart > 0) snippet = `...${snippet}`;
  if (clipEnd < end - start) snippet = `${snippet}...`;
  return snippet;
}

interface RulePattern {
  reason: SponsorshipReason;
  state: 'yes' | 'no';
  regex: RegExp;
  negationGuard?: boolean;
}

const EXPORT_CONTROL_RE =
  /\b(?:itar|international\s+traffic\s+in\s+arms(?:\s+regulations)?|export\s+administration\s+regulations|ear[- ]controlled|export[- ]controlled|export\s+control(?:led)?\s+(?:regulations|laws|restrictions|license|requirements?)|(?:requires?|must\s+be|restricted\s+to|limited\s+to)\s+(?:a\s+|an\s+)?u\.?s\.?\s+persons?|u\.?s\.?\s+persons?\s+(?:only|status|required|eligibility|is\s+required|as\s+defined|under\s+(?:itar|ear|u\.?s\.?\s+export))|8\s+u\.?s\.?c\.?\s*(?:§\s*)?(?:1101\(a\)\(20\)|1324b\(a\)\(3\))|22\s+c\.?f\.?r\.?\s*(?:§\s*)?120\.15)(?!\w)/gi;

const SECURITY_CLEARANCE_RE =
  /\b(?:(?:active|current|existing|obtain|maintain|hold|eligible\s+for)\s+(?:an?\s+)?(?:u\.?s\.?\s+)?(?:top\s+secret|secret|ts\/sci|dod|federal|government|security)\s+clearance|(?:top\s+secret|secret|ts\/sci|security)\s+clearance\s+(?:is\s+)?required|requires?\s+(?:an?\s+)?(?:active\s+|current\s+)?(?:top\s+secret|secret|ts\/sci|security)\s+clearance)\b/gi;

const CITIZENSHIP_REQUIRED_RE =
  /\b(?:u\.?s\.?\s+citizens?\s+only|must\s+be\s+(?:a\s+)?u\.?s\.?\s+citizen|u\.?s\.?\s+citizenship\s+(?:is\s+)?required|requires?\s+u\.?s\.?\s+citizenship|(?:united\s+states|u\.?s\.?)\s+citizen(?:ship)?\s+(?:is\s+)?mandatory|(?:australian|new\s+zealand|singapore(?:an)?|canadian|irish|british|u\.?k\.?)\s+citizens?\s+(?:or|and|\/)\s+(?:permanent\s+residents?|pr)\s+only|only\s+(?:open\s+to\s+|accepting\s+|for\s+)?(?:australian|new\s+zealand|singapore(?:an)?)\s+citizens?(?:\s+(?:or|and|\/)\s+(?:permanent\s+residents?|pr))?|must\s+be\s+(?:an?\s+)?(?:australian|new\s+zealand|singapore(?:an)?)\s+citizen(?:\s+or\s+(?:permanent\s+resident|pr))?(?:\s+only)?)\b/gi;

const EXPLICIT_NO_PATTERNS: RegExp[] = [
  /\b(?:does\s+not|do\s+not|doesn't|don't|will\s+not|won't|cannot|can't|can\s+not|unable\s+to|not\s+able\s+to|not\s+(?:currently\s+)?(?:able\s+to|offering|offer|providing|provide)|does\s+not\s+currently|do\s+not\s+currently)\s+(?:currently\s+)?(?:provide\s+|offer\s+|support\s+)?(?:visa\s+|work\s+visa\s+|immigration\s+|h-?1b\s+|h1b\s+|employment\s+|work\s+authorization\s+|ep\s+|employment\s+pass\s+|work\s+pass\s+|482\s+|subclass\s+482\s+|sponsorship\s+)?sponsor(?:ship)?\b/gi,
  /\b(?:no\s+(?:visa\s+|work\s+visa\s+|immigration\s+|h-?1b\s+|h1b\s+|ep\s+|employment\s+pass\s+|work\s+pass\s+|482\s+|aewv\s+|employment\s+permit\s+)?sponsorship(?:\s+(?:is\s+)?(?:available|offered|provided))?|not\s+eligible\s+for\s+(?:visa\s+|work\s+visa\s+|immigration\s+|h-?1b\s+|h1b\s+|ep\s+|employment\s+pass\s+|482\s+|employment\s+permit\s+)?sponsorship|(?:visa\s+|work\s+visa\s+|immigration\s+|h-?1b\s+|h1b\s+|ep\s+|employment\s+pass\s+|482\s+)?sponsorship\s+(?:is\s+not|cannot\s+be|will\s+not\s+be)\s+(?:available|offered|provided|supported)|without\s+(?:the\s+need\s+for\s+|requiring\s+|needing\s+)?(?:current\s+or\s+future\s+|now\s+or\s+in\s+the\s+future\s+)?(?:visa\s+|work\s+|employer\s+|immigration\s+|ep\s+|work\s+pass\s+)?sponsorship|must\s+not\s+require\s+(?:visa\s+|work\s+|ep\s+)?sponsorship|only\s+consider\s+(?:applicants|candidates)\s+who\s+do\s+not\s+require\s+(?:visa\s+)?sponsorship|(?:not\s+(?:currently\s+)?|unable\s+to\s+)sponsor(?:ing)?\s+(?:work\s+)?(?:visas?|employment\s+pass|work\s+permits?)|must\s+(?:already\s+)?(?:have|hold|possess)\s+(?:the\s+)?(?:existing\s+|current\s+|unrestricted\s+|full\s+|legal\s+)?(?:right\s+to\s+work|working\s+rights?)\s+in\s+(?:the\s+)?(?:uk|u\.k\.|united\s+kingdom|eu|european\s+union|eea|ireland|germany|france|netherlands|canada|australia|new\s+zealand|singapore|japan|us|u\.s\.|united\s+states)\s+without\s+(?:requiring\s+|needing\s+|the\s+need\s+for\s+)?(?:visa\s+)?sponsorship|full\s+(?:and\s+unrestricted\s+)?working\s+rights\s+in\s+(?:australia|new\s+zealand)\s+(?:are\s+required|with\s+no\s+sponsorship)|(?:must\s+hold|requires?)\s+(?:a\s+valid\s+)?(?:stamp\s+4|eu\/eea\s+passport|eu\s+citizenship)\s+(?:and\s+)?(?:no\s+sponsorship|without\s+(?:requiring\s+)?sponsorship))\b/gi,
  // German / French / Japanese explicit no-sponsorship clauses
  /(?:kein(?:e)?\s+visums?(?:unterstützung|sponsoring|sponsorship)|wir\s+(?:können|bieten)\s+(?:leider\s+)?kein(?:e)?\s+(?:visum|arbeitserlaubnis|visumsunterstützung)|gültige\s+arbeitserlaubnis\s+(?:für\s+deutschland|in\s+deutschland|für\s+die\s+eu)\s+(?:zwingend\s+)?(?:erforderlich|vorausgesetzt)\s*\(?\s*kein\s+visum)/gi,
  /(?:ne\s+(?:propose|fournit|sponsorise)\s+pas\s+de\s+visa|pas\s+de\s+(?:sponsoring|parrainage)\s+de\s+visa|sans\s+(?:besoin\s+de\s+)?(?:sponsoring|parrainage)\s+de\s+visa|autorisation\s+de\s+travail\s+en\s+france\s+obligatoire\s*(?:\(|-)\s*pas\s+de\s+visa)/gi,
  /(?:ビザ(?:の)?(?:サポート|支援|スポンサー)(?:は)?(?:なし|不可|行っておりません|対応不可|対象外)|就労ビザ(?:の)?(?:サポート|支援|スポンサー)(?:は)?(?:なし|不可|行っておりません|対象外)|日本での就労資格(?:が|を)(?:既に)?お持ちの方(?:のみ|限定))/gi,
];

const EXPLICIT_YES_PATTERNS: RegExp[] = [
  /\b(?:(?:we\s+)?(?:will|do|can|gladly|proudly)\s+(?:provide\s+|offer\s+|support\s+)?(?:skilled\s+worker\s+(?:visa\s+)?|critical\s+skills\s+(?:employment\s+permit\s+)?|employment\s+pass\s+|ep\s+|482\s+(?:visa\s+)?|subclass\s+482\s+(?:visa\s+)?|skills\s+in\s+demand\s+(?:visa\s+)?|aewv\s+|eu\s+blue\s+card\s+|visa\s+(?:and\s+relocation\s+)?|work\s+visa\s+|work\s+permit\s+|h-?1b\s+|h1b\s+)?sponsor(?:ship)?|(?:we\s+)?will\s+consider\s+(?:visa\s+|work\s+visa\s+|immigration\s+|h-?1b\s+|h1b\s+)?sponsor(?:ing|ship)|(?:available\s+for\s+)?(?:work\s+)?visa\s+sponsorship\s*[:：]\s*(?:yes|available|offered|provided)\b|(?:we|company|employer)\s+(?:offer|offers|provide|provides|support|supports)\s+(?:skilled\s+worker\s+(?:visa\s+)?|highly\s+skilled\s+migrant\s+|eu\s+blue\s+card\s+|critical\s+skills\s+(?:employment\s+permit\s+)?|employment\s+pass\s+|ep\s+|482\s+(?:visa\s+)?|subclass\s+482\s+(?:visa\s+)?|skills\s+in\s+demand\s+(?:visa\s+)?|aewv\s+|passeport\s+talent\s+|visa\s+(?:and\s+relocation\s+)?|work\s+visa\s+|work\s+permit\s+|h-?1b\s+|h1b\s+|immigration\s+)?sponsor(?:ship)?|(?:visa(?:\s+and\s+relocation)?|work\s+visa|work\s+permit|h-?1b|h1b|immigration|skilled\s+worker(?:\s+visa)?|highly\s+skilled\s+migrant|eu\s+blue\s+card|critical\s+skills(?:\s+employment\s+permit)?|employment\s+pass|ep|482(?:\s+visa)?|subclass\s+482(?:\s+visa)?|skills\s+in\s+demand(?:\s+visa)?|aewv|accredited\s+employer\s+work\s+visa)\s+sponsorship\s+(?:is\s+)?(?:available|offered|provided|supported)|eligible\s+for\s+(?:visa|h-?1b|h1b|work\s+visa|work\s+permit|skilled\s+worker(?:\s+visa)?|ep|employment\s+pass|482(?:\s+visa)?|subclass\s+482)\s+sponsorship|sponsorship\s+(?:is\s+)?(?:available|offered|provided|supported)\s+for\s+this\s+(?:role|position)|open\s+to\s+(?:skilled\s+worker\s+(?:visa\s+)?|visa\s+|h-?1b\s+|h1b\s+|work\s+visa\s+|work\s+permit\s+|ep\s+|employment\s+pass\s+|482\s+|immigration\s+)?sponsor(?:ing|ship)|sponsor(?:s|ing)?\s+(?:h-?1b|h1b|work\s+visas?|work\s+permits?|visa\s+transfers?|skilled\s+worker\s+visas?|employment\s+pass(?:es)?|482\s+visas?|subclass\s+482|critical\s+skills\s+(?:employment\s+)?permits?|eu\s+blue\s+cards?)|welcome\s+(?:candidates|applicants)\s+who\s+(?:will\s+)?(?:require|need)\s+(?:visa\s+)?sponsorship|(?:full\s+)?visa\s+(?:&|and)\s+relocation\s+(?:support|assistance|package)\s+(?:is\s+)?(?:provided|offered|available|included)|we\s+(?:offer|provide|support)\s+(?:full\s+)?(?:visa\s+(?:&|and)\s+relocation|relocation\s+(?:&|and)\s+visa)\s+(?:support|assistance|packages?)|(?:accredited\s+sponsor|registered\s+sponsor)\s+(?:able|willing)\s+to\s+sponsor)\b/gi,
  // German explicit positive visa / Blue Card support
  /(?:(?:wir\s+)?(?:bieten|unterstützen|übernehmen|helfen\s+bei)\s+(?:dir\s+|ihnen\s+)?(?:gerne\s+)?(?:(?:ein(?:e)?|voll(?:e|ständige)?|umfassende|aktive)\s+)?(?:visums?(?:unterstützung|beantragung|sponsoring|support)|relocation\s*(?:&|und)\s*visum|blaue\s+karte\s+eu|eu\s+blue\s+card)|visums?(?:unterstützung|sponsoring|support)\s+(?:wird\s+)?(?:angeboten|bereitgestellt|möglich)|(?:unterstützung|hilfe)\s+bei(?:m)?\s+(?:visums?antrag|visums?prozess|beantragen\s+(?:eines\s+visums|der\s+arbeitserlaubnis|der\s+blauen\s+karte)|der\s+blauen\s+karte))/gi,
  // French explicit positive visa / Passeport Talent support
  /(?:(?:nous\s+)?(?:proposons|offrons|prenons\s+en\s+charge|accompagnons\s+dans)\s+(?:le\s+|la\s+|un\s+|l')?(?:sponsoring\s+de\s+visa|parrainage\s+de\s+visa|passeport\s+talent|visa\s+de\s+travail|permis\s+de\s+travail|d[ée]marches\s+de\s+visa)|(?:sponsoring|parrainage)\s+(?:de\s+)?visa\s+(?:disponible|possible|propos[ée])|accompagnement\s+(?:complet\s+)?(?:visa\s+et\s+relocation|pour\s+le\s+passeport\s+talent|pour\s+l'obtention\s+du\s+visa))/gi,
  // Japanese explicit positive visa support
  /(?:(?:就労)?ビザ(?:取得|申請)?(?:の)?(?:サポート|支援|スポンサー)(?:あり|有り|対応可|可能|を提供|いたします|します|を行います)|海外からの応募(?:可|歓迎)[^\n。]{0,30}ビザ(?:サポート|支援)|visa\s*(?:support|sponsorship)\s*(?:available|provided)\s*(?:in\s+japan)?)/gi,
];

const PRE_MATCH_NEGATION_RE =
  /\b(?:no|not|never|unable|cannot|can't|can\s+not|won't|will\s+not|without|don't|do\s+not|doesn't|does\s+not|neither|nor|whether|if\s+you|kein|keine|nicht|pas\s+de|ne\s+pas|sans)\b|なし|不可|対象外|行っておりません/i;

const RULES: RulePattern[] = [
  { reason: 'export_control_itar', state: 'no', regex: EXPORT_CONTROL_RE, negationGuard: true },
  { reason: 'security_clearance', state: 'no', regex: SECURITY_CLEARANCE_RE, negationGuard: true },
  { reason: 'citizenship_required', state: 'no', regex: CITIZENSHIP_REQUIRED_RE, negationGuard: true },
  ...EXPLICIT_NO_PATTERNS.map((regex): RulePattern => ({ reason: 'explicit_no', state: 'no', regex })),
  ...EXPLICIT_YES_PATTERNS.map((regex): RulePattern => ({
    reason: 'explicit_yes',
    state: 'yes',
    regex,
    negationGuard: true,
  })),
];

const STRICT_ITAR_OR_US_PERSON_RE =
  /\b(?:itar|international\s+traffic\s+in\s+arms|u\.?s\.?\s+persons?\s+(?:only|status|required|eligibility|is\s+required)|(?:requires?|must\s+be|restricted\s+to|limited\s+to)\s+(?:a\s+|an\s+)?u\.?s\.?\s+persons?|22\s+c\.?f\.?r\.?\s*(?:§\s*)?120\.15)\b/i;

export interface ParseSponsorshipOptions {
  /** Optional ISO-2 country code (e.g. `US`, `GB`, `TW`, `JP`, `PL`). */
  countryCode?: string | null;
}

function findRuleMatch(text: string, rule: RulePattern, countryCode: string | null): RegExpExecArray | null {
  rule.regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = rule.regex.exec(text)) !== null) {
    if (rule.negationGuard) {
      const lookbackStart = Math.max(0, match.index - 45);
      const rawWindow = text.slice(lookbackStart, match.index);
      const lineCut = Math.max(rawWindow.lastIndexOf('\n'), rawWindow.lastIndexOf('. '), rawWindow.lastIndexOf(';'));
      const clausePrefix = lineCut >= 0 ? rawWindow.slice(lineCut + 1) : rawWindow;
      if (PRE_MATCH_NEGATION_RE.test(clausePrefix)) {
        continue;
      }
    }
    // Stage S12-4: Non-US postings frequently carry generic US multinational EAR
    // compliance footers ("subject to U.S. Export Administration Regulations").
    // Never mark a non-US role as `no` from a generic EAR footer unless ITAR or
    // explicit U.S. Person restriction is stated in that sentence.
    if (
      rule.reason === 'export_control_itar'
      && countryCode
      && countryCode !== 'US'
    ) {
      const quote = extractQuote(text, match.index, match[0].length, 260);
      if (!STRICT_ITAR_OR_US_PERSON_RE.test(quote)) {
        continue;
      }
    }
    return match;
  }
  return null;
}

/**
 * Parse explicit visa sponsorship eligibility or hard legal restrictions from
 * official job description text. Never guesses from EEO boilerplate or employer
 * names; returns a verbatim `quote` whenever `state !== 'unknown'`.
 */
export function parseSponsorshipFromText(
  rawText: string | null | undefined,
  options?: ParseSponsorshipOptions,
): ParsedSponsorship {
  const text = normalizeTextForSponsorship(rawText);
  if (!text) {
    return { state: 'unknown', reason: 'not_stated', quote: null };
  }
  const cc = options?.countryCode ? String(options.countryCode).trim().toUpperCase() : null;

  for (const rule of RULES) {
    const match = findRuleMatch(text, rule, cc);
    if (match) {
      return {
        state: rule.state,
        reason: rule.reason,
        quote: extractQuote(text, match.index, match[0].length),
      };
    }
  }

  return { state: 'unknown', reason: 'not_stated', quote: null };
}
