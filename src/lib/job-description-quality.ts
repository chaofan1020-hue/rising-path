import { isDisplayableJobDescription } from '@/lib/job-content';

export interface PollutedDescriptionCheck {
  polluted: boolean;
  reason: string | null;
}

const NAV_LINE_PATTERN = /^[-•]\s+(?:Blog|Docs|Careers|Pricing|Products?|Solutions?|About(?:\s+Us)?|Contact(?:\s+Sales|\s+Us)?|Sign\s+in|Log\s+in|Login|Register|Get\s+Started|Resources|Support|Get\s+Support|Developers|Company|Platform|Features|Menu|Home|News(?:\/Press)?|Press|Investors?|Partners|Customers|Security|Legal|Privacy|Terms|Help|Leadership|Events|Open\s+Roles|Connect)\b/i;

const PAGE_CHROME_PATTERN = /skip to (?:main )?content|skip to menu|skip to navigation|toggle navigation|choose your language|accept all cookies|cookie (?:settings|preferences)|you need to enable javascript|enable javascript to (?:run|continue|view)/i;

const APPLICATION_FORM_HEADER_PATTERN = /\bJob Application for\b/i;
const APPLICATION_FORM_MARKER_PATTERN = /表示必填欄位|indicates a required field|First Name\s*\*|Last Name\s*\*|Email\s*\*|Resume\/CV/i;
const REAL_JD_SECTION_PATTERN = /\b(?:responsibilities|qualifications|requirements|about the role|what you(?:'|’)?ll|job description|minimum qualifications|preferred qualifications)\b/i;

/**
 * Identify ATS/portal redirect or login shells that return HTTP 200 without a public JD.
 */
export function isJobContentShell(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const normalized = value.trim();
  if (!normalized) return true;
  // McKinsey/Avature redirects public job links to an application portal. The
  // resulting HTML is HTTP 200 and contains a long login/upload flow, but no
  // public job description or structured fields. Treat this as a shell so it
  // can never be written back as official job content.
  if (/choose how you'd like to proceed|i am a new applicant|login username|upload cv from google drive/i.test(normalized)) {
    return true;
  }
  if (!normalized.startsWith('{') || !normalized.endsWith('}')) return false;
  try {
    const parsed = JSON.parse(normalized) as Record<string, unknown>;
    return Boolean(parsed && typeof parsed === 'object' && (
      parsed.widget === 'redirect' || parsed.externalSpa === true || parsed.source_evidence || parsed.structured_field_sources
    ));
  } catch {
    return false;
  }
}

/**
 * Detect scraped website chrome, navigation menus, language switchers, careers
 * listing shells, or bare application forms mistakenly stored as job descriptions.
 */
export function detectPollutedDescription(value: unknown): PollutedDescriptionCheck {
  if (typeof value !== 'string') return { polluted: true, reason: 'content_shell' };
  const trimmed = value.trim();
  if (!trimmed || !isDisplayableJobDescription(trimmed) || isJobContentShell(trimmed)) {
    return { polluted: true, reason: 'content_shell' };
  }

  const head600 = trimmed.slice(0, 600);
  if (PAGE_CHROME_PATTERN.test(head600)) {
    return { polluted: true, reason: 'page_chrome' };
  }

  if (
    (/current openings at\s+/i.test(head600) && /create a job alert/i.test(head600))
    || /sorry,\s*no results\b/i.test(head600)
    || (/\bjobs at\b/i.test(head600) && /\benglish\b/i.test(head600) && /(?:日本語|español|deutsch|français)/i.test(head600))
  ) {
    return { polluted: true, reason: 'careers_listing_shell' };
  }

  const head1000 = trimmed.slice(0, 1000);
  if (
    APPLICATION_FORM_HEADER_PATTERN.test(head1000.slice(0, 250))
    && APPLICATION_FORM_MARKER_PATTERN.test(head1000)
    && !REAL_JD_SECTION_PATTERN.test(trimmed)
  ) {
    return { polluted: true, reason: 'application_form_shell' };
  }

  const head1500 = trimmed.slice(0, 1500);
  const topLines = head1500
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 30);

  let navKeywordHits = 0;
  let shortBulletHits = 0;
  for (const line of topLines) {
    if (line.length <= 45 && NAV_LINE_PATTERN.test(line)) {
      navKeywordHits += 1;
    }
    if (line.length <= 32 && /^[-•]\s+\S/.test(line)) {
      shortBulletHits += 1;
    }
  }

  if (navKeywordHits >= 2) {
    return { polluted: true, reason: 'nav_menu' };
  }

  const head400 = trimmed.slice(0, 400);
  if (
    shortBulletHits >= 6
    && (/\s\|\s/.test(head400) || /\b(?:Open\s+roles|Careers|Menu|Close)\b/i.test(head400))
  ) {
    return { polluted: true, reason: 'nav_menu' };
  }

  return { polluted: false, reason: null };
}

/**
 * True when a description is non-empty, displayable, and free of scraped shell/nav pollution.
 */
export function isCleanJobDescription(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  return !detectPollutedDescription(value).polluted;
}
