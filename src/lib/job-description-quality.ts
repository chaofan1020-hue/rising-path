import { isDisplayableJobDescription } from '@/lib/job-content';

export interface PollutedDescriptionCheck {
  polluted: boolean;
  reason: string | null;
}

const NAV_LINE_PATTERN = /^[-•]\s+(?:Blog|Docs|Careers|Pricing|Products?|Solutions?|About(?:\s+Us)?|Contact(?:\s+Sales|\s+Us)?|Sign\s+in|Log\s+in|Login|Register|Get\s+Started|Resources|Support|Get\s+Support|Developers|Company|Platform|Features|Menu|Home|News(?:\/Press)?|Press|Investors?|Partners|Customers|Security|Legal|Privacy|Terms|Help|Leadership|Events|Open\s+Roles|Connect)\b/i;

// Multilingual website chrome, skip links, cookie consent banners, and SPA JS shells.
// Checked only near the start of a description so legitimate JDs mentioning
// privacy/cookies in a footer clause are never false-positived.
const PAGE_CHROME_PATTERN = new RegExp(
  [
    // English skip links, nav toggles, language pickers, cookie banners, JS gates
    'skip to (?:main )?content',
    'skip to menu',
    'skip to navigation',
    'toggle navigation',
    'choose your language',
    'we use cookies to (?:offer|provide|give) you',
    'accept all cookies',
    'reject all cookies',
    'manage cookie preferences',
    'cookie (?:settings|preferences|consent manager)',
    'you need to enable javascript',
    'enable javascript to (?:run|continue|view)',
    // Simplified / Traditional Chinese (SuccessFactors RMK & global portals)
    '我们使用\\s*cookie',
    '修改\\s*cookie\\s*首选项',
    '拒绝所有\\s*cookie',
    '接受所有\\s*cookie',
    'cookie\\s*许可管理器',
    '跳至主要内容',
    '跳轉至主要內容',
    '跳转至主要内容',
    // German
    'wir (?:verwenden|nutzen) cookies',
    'alle cookies akzeptieren',
    'cookie-einstellungen',
    '(?:über|&uuml;ber)\\s+cookies',
    'zum hauptinhalt(?:\\s+springen)?',
    'direkt zum inhalt',
    // French
    'nous utilisons des cookies',
    'en poursuivant la navigation sur ce site web,?\\s*vous acceptez',
    'accepter tous les cookies',
    'paramètres des cookies',
    'passer au contenu principal',
    'aller au contenu principal',
    // Spanish / Portuguese / Italian
    'utilizamos cookies',
    'aceptar todas las cookies',
    'saltar al contenido principal',
    'usamos cookies',
    'aceitar todos os cookies',
    'pular para o conteúdo principal',
    'utilizziamo i cookie',
    'accetta tutti i cookie',
    'vai al contenuto principale',
    // Japanese / Korean
    '弊社は、?\\s*cookie\\s*を使用して',
    'クッキーを使用して',
    'メインコンテンツへスキップ',
    '당사의\\s*쿠키\\s*사용',
    '쿠키를\\s*사용하여',
    '본문으로 건너뛰기',
    // Central/Eastern European & Nordic
    'używamy plików cookie',
    'przejdź do głównej treści',
    'používáme soubory cookie',
    'přeskočit na hlavní obsah',
    'sütiket használunk',
    'ugrás a fő tartalomra',
    'folosim cookie',
    'sari la conținutul principal',
    'wij gebruiken cookies',
    'ga naar (?:de )?hoofdinhoud',
    'hoppa till huvudinnehåll',
    'spring til hovedindhold',
  ].join('|'),
  'i',
);

// SuccessFactors RMK / enterprise ATS header + search form shells (multilingual)
const ATS_HEADER_SEARCH_CHROME_PATTERN = new RegExp(
  [
    '查看个人资料[\\s\\S]{0,80}员工登录',
    '按关键字搜索[\\s\\S]{0,80}按地点搜索',
    '(?:sign in\\/view profile|view profile)[\\s\\S]{0,80}employee login',
    'search by keyword[\\s\\S]{0,80}search by location',
    'profil anzeigen[\\s\\S]{0,80}mitarbeiter-?login',
    'nach stichwort suchen[\\s\\S]{0,80}nach standort suchen',
    'afficher le profil[\\s\\S]{0,80}connexion employé',
    'rechercher par mot-clé[\\s\\S]{0,80}rechercher par lieu',
    'ver perfil[\\s\\S]{0,80}inicio de sesión de empleados',
  ].join('|'),
  'i',
);

// Repeated locale-switcher dropdown items (e.g. Deutsch (Deutschland) / English (United States) / Tiếng Việt)
const LOCALE_SWITCHER_ITEM_RE = /(?:čeština\s*\(česká republika\)|deutsch\s*\(deutschland\)|english\s*\((?:united states|united kingdom)\)|español\s*\((?:españa|méxico)\)|français\s*\(france\)|italiano\s*\(italia\)|magyar\s*\(magyarország\)|polski\s*\(polska\)|português\s*\(brasil\)|limba română\s*\(românia\)|slovenčina\s*\(slovensko\)|tiếng việt\s*\(việt nam\)|简体中文\s*\(中国大陆\)|한국어\s*\(대한민국\)|日本語\s*\(日本\)|dansk\s*\(danmark\))/gi;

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

  const head800 = trimmed.slice(0, 800);
  if (PAGE_CHROME_PATTERN.test(head800)) {
    return { polluted: true, reason: 'page_chrome' };
  }

  const head600 = trimmed.slice(0, 600);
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
  if (ATS_HEADER_SEARCH_CHROME_PATTERN.test(head1500)) {
    return { polluted: true, reason: 'page_chrome' };
  }
  const localeMatches = head1500.match(LOCALE_SWITCHER_ITEM_RE);
  if (localeMatches && new Set(localeMatches.map((m) => m.toLowerCase())).size >= 3) {
    return { polluted: true, reason: 'page_chrome' };
  }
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
