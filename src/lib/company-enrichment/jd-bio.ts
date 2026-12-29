import { isUsableCompanyDescription } from './normalize';
import { isUsableSiteDescription } from './site';

const ABOUT_HEADING_RE =
  /^(?:about\s+(?:us|the\s+company|our\s+company|.{2,60})|who\s+we\s+are|company\s+(?:overview|description)|our\s+company|our\s+mission|über\s+uns|unternehmensbeschreibung|wer\s+wir\s+sind|qui\s+sommes[- ]nous|à\s+propos(?:\s+de\s+.{2,50})?|over\s+ons|om\s+oss|sobre\s+nosotros|chi\s+siamo|会社概要|企業概要|회사\s*소개)\s*:?\s*$/i;

const ROLE_OR_NOISE_RE =
  /\b(?:you\s+will|you['’]ll\s+(?:own|partner|work|lead|manage|help|be)|your\s+responsibilities|key\s+responsibilities|qualifications|requirements|minimum\s+qualifications|preferred\s+qualifications|what\s+you['’]ll\s+do|in\s+this\s+role|as\s+(?:a|an)\s+[a-z\s]{2,30}\s+you|as\s+(?:a|an|the)\s+(?:head|senior|staff|lead|principal|director|manager)\b|reporting\s+to\s+the\b|is\s+accountable\s+for\s+(?:both\s+)?the\s+technical|equal\s+opportunity\s+employer|eoe|pay\s+range|base\s+salary|salary\s+range|compensation\s+range|benefits\s+include|401\(k\)|apply\s+now|(?:we\s+are|we['’]re|is)\s+(?:currently\s+)?looking\s+for|(?:is|we\s+are|we['’]re)\s+(?:currently\s+)?(?:seeking|hiring)\s+(?:a|an|its\s+first)\b|are\s+you\s+an?\s+(?:experienced|ambitious|passionate|motivated|driven)|has\s+an\s+exciting\s+opportunity|the\s+ideal\s+candidate|all\s+qualified\s+applicants|the\s+mission\s+of\s+the)\b/i;

function stripHtmlBlocks(raw: string): string[] {
  const plain = String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|section|article|tr)>/gi, '\n\n')
    .replace(/<(?:p|div|li|h[1-6]|section|article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ndash;|&mdash;/gi, '-')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[ \t\u00a0]+/g, ' ');

  return plain
    .split(/\n{2,}|\r?\n(?=[A-Z#•\-*])/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((block) => block.length >= 12);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isBulletHeavy(block: string): boolean {
  const bullets = (block.match(/(?:^|\s)[•▪◦\*]\s/g) || []).length;
  return bullets >= 2;
}

function truncateSentence(text: string, maxLen = 480): string {
  if (text.length <= maxLen) return text;
  const window = text.slice(0, maxLen);
  const stop = Math.max(
    window.lastIndexOf('. '),
    window.lastIndexOf('! '),
    window.lastIndexOf('? '),
    window.lastIndexOf('。'),
  );
  if (stop >= 120) {
    return window.slice(0, stop + 1).trim();
  }
  const space = window.lastIndexOf(' ');
  return (space >= 120 ? window.slice(0, space) : window).trim() + '...';
}

function validateCandidate(candidate: string, companyName: string): string | null {
  const clean = candidate.replace(/^about\s+[^:]{2,50}:\s*/i, '').trim();
  if (!clean || clean.length < 50) return null;
  if (/^(?:what|are|do|have|ready|looking)\b[^.!?]{0,120}\?/i.test(clean)) return null;
  if (isBulletHeavy(clean)) return null;
  if (ROLE_OR_NOISE_RE.test(clean)) return null;
  if (!isUsableCompanyDescription(clean, 50)) return null;
  if (!isUsableSiteDescription(clean, companyName)) return null;
  return truncateSentence(clean, 480);
}

/**
 * Extract a factual company overview paragraph directly from an employer's own
 * JD body (`About <Company>` / `Who We Are` or `<Company> is ...`), gated by
 * the same anti-CTA/anti-boilerplate checks used for official website scraping.
 */
export function extractCompanyBioFromJd(
  description: string | null | undefined,
  companyName: string,
): string | null {
  const blocks = stripHtmlBlocks(description ?? '');
  if (blocks.length === 0) return null;

  const cleanName = companyName.trim();
  const escaped = cleanName ? escapeRegex(cleanName) : '';
  const startsWithBrandRe = escaped
    ? new RegExp(`^(?:about\\s+${escaped}\\s*[:\\-–]?\\s*|at\\s+${escaped}\\s*,|${escaped}\\s+(?:is|was|has|operates|provides|builds|develops|helps|specializes|delivers|offers)\\b)`, 'i')
    : null;

  // 1. Prefer explicit "About <Company>" / "Who We Are" heading + next prose block.
  for (let i = 0; i < blocks.length - 1; i++) {
    if (ABOUT_HEADING_RE.test(blocks[i])) {
      const next = blocks[i + 1];
      const valid = validateCandidate(next, companyName);
      if (valid) return valid;
    }
  }

  // 2. Look at opening paragraphs (or inline "About <Company>: ...") mentioning the company by name.
  if (startsWithBrandRe) {
    for (let i = 0; i < Math.min(blocks.length, 5); i++) {
      if (startsWithBrandRe.test(blocks[i])) {
        const valid = validateCandidate(blocks[i], companyName);
        if (valid) return valid;
      }
    }
  }

  return null;
}
