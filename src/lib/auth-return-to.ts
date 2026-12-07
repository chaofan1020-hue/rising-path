/**
 * Post-login return-target validation.
 *
 * The standalone workspace app (`workspace-app/`, port 5300) bounces
 * unauthenticated visitors to the legacy site as `/login?next=<target>`. The
 * login page may only honour that target in two shapes, otherwise it would be
 * an open redirect:
 *
 *   1. a site-relative path (`/home`, `/jobs?x=1`) — same-origin navigation;
 *   2. an absolute http(s) URL whose origin is an exact member of the
 *      deployment allowlist (`WORKSPACE_ALLOWED_ORIGINS`, comma separated).
 *
 * Everything else falls back to `/home`.
 *
 * The validator is deliberately strict: backslashes, control characters,
 * credentials and non-http(s) schemes are rejected before any URL parsing, and
 * the absolute branch compares `URL#origin` (never prefixes), so
 * `http://127.0.0.1:5300.evil.com` or `http://127.0.0.1:5300@evil.com` cannot
 * pass. Relative output is returned verbatim because it is a same-origin path;
 * absolute output is normalised through `URL`.
 */

export const DEFAULT_AUTH_RETURN_TO = '/home';

/**
 * Local defaults: the standalone workspace app listens on 5300. Deployments
 * must extend this with their public workspace origin
 * (e.g. `https://app.liorvix.com`) through `WORKSPACE_ALLOWED_ORIGINS`.
 */
export const DEFAULT_WORKSPACE_ALLOWED_ORIGINS: readonly string[] = [
  'http://127.0.0.1:5300',
  'http://localhost:5300',
];

// C0 controls plus DEL: a raw newline/CR/NUL in a redirect target is a header
// or URL-splitting hazard and has no legitimate use here.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function toOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (CONTROL_CHARACTERS.test(trimmed) || trimmed.includes('\\')) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Normalise an allowlist to bar origins: entries are trimmed, must parse as an
 * http(s) URL, and duplicates are dropped. Invalid entries are ignored rather
 * than widening the allowlist.
 */
export function normalizeAllowedOrigins(values: readonly string[]): string[] {
  const origins: string[] = [];
  for (const value of values) {
    const origin = toOrigin(value);
    if (origin && !origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

/**
 * Read the workspace allowlist from a raw environment value.
 *
 * Unset or blank falls back to the local defaults; a value that parses to zero
 * origins also falls back to the defaults (fail closed: callers end up on
 * `/home` instead of being sent to an unvetted origin).
 */
export function getWorkspaceAllowedOrigins(raw?: string | null): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_WORKSPACE_ALLOWED_ORIGINS];
  const parsed = normalizeAllowedOrigins(raw.split(','));
  return parsed.length > 0 ? parsed : [...DEFAULT_WORKSPACE_ALLOWED_ORIGINS];
}

/**
 * Validate a `?next=` value and return a safe navigation target.
 *
 * @param raw      the untrusted `next` query value (already URL-decoded).
 * @param options  `allowedOrigins` from `getWorkspaceAllowedOrigins`,
 *                 optional `fallback` (defaults to `/home`).
 */
export function resolveAuthReturnTo(
  raw: string | null | undefined,
  options: { allowedOrigins?: readonly string[]; fallback?: string } = {},
): string {
  const fallback = options.fallback && options.fallback.startsWith('/')
    ? options.fallback
    : DEFAULT_AUTH_RETURN_TO;
  if (typeof raw !== 'string') return fallback;

  // Reject before trimming so an embedded control character cannot be hidden
  // behind whitespace trimming.
  if (CONTROL_CHARACTERS.test(raw) || raw.includes('\\')) return fallback;
  const value = raw.trim();
  if (!value) return fallback;

  if (value.startsWith('/')) {
    // Protocol-relative (`//evil.com`) and scheme-relative (`///evil.com`) both
    // resolve to another host, so only a single leading slash is acceptable.
    if (value.startsWith('//')) return fallback;
    return value;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fallback;
  }
  // Only http(s), never credentials, never an opaque scheme such as
  // `javascript:` or `data:`.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback;
  if (url.username || url.password) return fallback;

  const allowed = normalizeAllowedOrigins(
    options.allowedOrigins ?? DEFAULT_WORKSPACE_ALLOWED_ORIGINS,
  );
  return allowed.includes(url.origin) ? url.toString() : fallback;
}
