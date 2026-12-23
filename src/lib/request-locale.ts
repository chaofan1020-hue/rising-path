export type AppLocale = 'en' | 'zh-TW' | 'zh-CN';

export const DEFAULT_APP_LOCALE: AppLocale = 'en';
export const SUPPORTED_APP_LOCALES: readonly AppLocale[] = ['en', 'zh-TW', 'zh-CN'];

export interface LocaleRequestLike {
  headers: Headers;
  nextUrl?: URL;
}

export function normalizeAppLocale(value: unknown): AppLocale | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return null;
  if (raw === 'en' || raw.startsWith('en-')) return 'en';
  if (raw === 'zh-tw' || raw === 'zh-hk' || raw === 'zh-mo' || raw.startsWith('zh-hant')) {
    return 'zh-TW';
  }
  if (raw === 'zh-cn' || raw === 'zh-sg' || raw === 'zh' || raw.startsWith('zh-hans')) {
    return 'zh-CN';
  }
  return null;
}

function readCookieLocale(cookieHeader: string | null): AppLocale | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key !== 'lrx_lang') continue;
    const rawValue = part.slice(idx + 1).trim();
    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      // Keep raw value when percent-decoding fails.
    }
    const normalized = normalizeAppLocale(decoded);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Resolve the user-facing locale for an incoming request.
 *
 * Priority: explicit -> `x-liorvix-locale` header -> `lrx_lang` cookie -> `'en'`.
 * Intentionally ignores `Accept-Language` so English remains the global default
 * unless the user/client explicitly chooses Traditional or Simplified Chinese.
 */
export function resolveRequestLocale(
  request?: Request | LocaleRequestLike | null,
  explicit?: unknown,
): AppLocale {
  const fromExplicit = normalizeAppLocale(explicit);
  if (fromExplicit) return fromExplicit;

  if (request?.headers) {
    const fromHeader = normalizeAppLocale(request.headers.get('x-liorvix-locale'));
    if (fromHeader) return fromHeader;

    const fromCookie = readCookieLocale(request.headers.get('cookie'));
    if (fromCookie) return fromCookie;
  }

  return DEFAULT_APP_LOCALE;
}

export function pickLocale<T>(
  locale: AppLocale,
  map: { en: T; 'zh-TW': T; 'zh-CN': T },
): T {
  return map[locale] ?? map.en;
}

export function toVoiceLanguage(locale: AppLocale): 'en' | 'zh' {
  return locale === 'en' ? 'en' : 'zh';
}
