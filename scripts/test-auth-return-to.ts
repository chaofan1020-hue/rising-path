import assert from 'node:assert/strict';
import {
  DEFAULT_AUTH_RETURN_TO,
  DEFAULT_WORKSPACE_ALLOWED_ORIGINS,
  getWorkspaceAllowedOrigins,
  normalizeAllowedOrigins,
  resolveAuthReturnTo,
} from '@/lib/auth-return-to';

const allowed = getWorkspaceAllowedOrigins();
const resolve = (next: string | null | undefined, origins = allowed) =>
  resolveAuthReturnTo(next, { allowedOrigins: origins });

function main() {
  // ---- accepted: same-site relative paths -------------------------------
  assert.equal(resolve('/home'), '/home');
  assert.equal(resolve('/jobs?x=1'), '/jobs?x=1');
  assert.equal(resolve('/jobs#top'), '/jobs#top');
  assert.equal(resolve('/'), '/');
  // Relative targets keep their exact value (query/hash are not normalised away).
  assert.equal(resolve('/jobs?x=1&y=2#section'), '/jobs?x=1&y=2#section');

  // ---- accepted: allowlisted absolute URLs -----------------------------
  assert.equal(resolve('http://127.0.0.1:5300/#jobs'), 'http://127.0.0.1:5300/#jobs');
  assert.equal(resolve('http://localhost:5300/jobs'), 'http://localhost:5300/jobs');
  // Origin-only input is normalised to a trailing slash, which is the same page.
  assert.equal(resolve('http://127.0.0.1:5300'), 'http://127.0.0.1:5300/');
  assert.equal(
    resolve('http://127.0.0.1:5300/jobs?x=1#top'),
    'http://127.0.0.1:5300/jobs?x=1#top',
  );

  // ---- rejected: open-redirect attempts --------------------------------
  const rejected: Array<[string, string]> = [
    ['http://evil.com', DEFAULT_AUTH_RETURN_TO],
    ['https://evil.com/x', DEFAULT_AUTH_RETURN_TO],
    ['http://evil.com/http://127.0.0.1:5300/', DEFAULT_AUTH_RETURN_TO],
    ['//evil.com', DEFAULT_AUTH_RETURN_TO],
    ['///evil.com', DEFAULT_AUTH_RETURN_TO],
    ['\\\\evil.com', DEFAULT_AUTH_RETURN_TO],
    ['/\\evil.com', DEFAULT_AUTH_RETURN_TO],
    ['/\\evil.com/path', DEFAULT_AUTH_RETURN_TO],
    // Port + host suffix tricks: origin must match exactly, not by prefix.
    ['http://127.0.0.1:5300.evil.com/', DEFAULT_AUTH_RETURN_TO],
    ['http://127.0.0.1:5301/', DEFAULT_AUTH_RETURN_TO],
    ['https://127.0.0.1:5300/', DEFAULT_AUTH_RETURN_TO],
    // Credentials in front of a host we do not own.
    ['http://127.0.0.1:5300@evil.com/', DEFAULT_AUTH_RETURN_TO],
    ['http://user:pass@127.0.0.1:5300/', DEFAULT_AUTH_RETURN_TO],
    // Non-http schemes.
    ['javascript:alert(1)', DEFAULT_AUTH_RETURN_TO],
    ['data:text/html,<script>alert(1)</script>', DEFAULT_AUTH_RETURN_TO],
    ['vbscript:msgbox(1)', DEFAULT_AUTH_RETURN_TO],
    // Relative-looking values that are not rooted at this origin.
    ['home', DEFAULT_AUTH_RETURN_TO],
    ['?next=/home', DEFAULT_AUTH_RETURN_TO],
    ['', DEFAULT_AUTH_RETURN_TO],
    // Control characters (raw and URL-encoded NUL, newline).
    ['/home\u0000', DEFAULT_AUTH_RETURN_TO],
    ['/ho\u000ame', DEFAULT_AUTH_RETURN_TO],
    ['http://127.0.0.1:5300/\r\nSet-Cookie: x=1', DEFAULT_AUTH_RETURN_TO],
  ];
  for (const [input, expected] of rejected) {
    assert.equal(resolve(input), expected, `expected reject for ${JSON.stringify(input)}`);
  }

  // Missing values fall back to /home.
  assert.equal(resolve(null), DEFAULT_AUTH_RETURN_TO);
  assert.equal(resolve(undefined), DEFAULT_AUTH_RETURN_TO);

  // ---- allowlist from env ----------------------------------------------
  // Unset / blank => local defaults (fail closed, local only).
  assert.deepEqual(getWorkspaceAllowedOrigins(undefined), [...DEFAULT_WORKSPACE_ALLOWED_ORIGINS]);
  assert.deepEqual(getWorkspaceAllowedOrigins('  '), [...DEFAULT_WORKSPACE_ALLOWED_ORIGINS]);
  // Garbage => still the local defaults, never "allow anything".
  assert.deepEqual(getWorkspaceAllowedOrigins(' , not-a-url ,'), [...DEFAULT_WORKSPACE_ALLOWED_ORIGINS]);

  // Production value replaces the defaults and is normalised to origins.
  const production = getWorkspaceAllowedOrigins(
    ' https://app.liorvix.com , https://app.liorvix.com/ , https://APP.liorvix.com, http://localhost:5300 ',
  );
  assert.deepEqual(production, ['https://app.liorvix.com', 'http://localhost:5300']);
  assert.equal(
    resolveAuthReturnTo('https://app.liorvix.com/jobs#x', {
      allowedOrigins: production,
    }),
    'https://app.liorvix.com/jobs#x',
  );
  // A production allowlist does not implicitly keep the local defaults.
  assert.equal(
    resolveAuthReturnTo('http://127.0.0.1:5300/', { allowedOrigins: production }),
    DEFAULT_AUTH_RETURN_TO,
  );
  // Non-http(s) allowlist entries are ignored, not trusted.
  assert.deepEqual(normalizeAllowedOrigins(['javascript:alert(1)', 'ftp://x.example']), []);

  // ---- custom fallback (used by the dev-auth branch) -------------------
  assert.equal(
    resolveAuthReturnTo(null, { allowedOrigins: allowed, fallback: '/ai-match' }),
    '/ai-match',
  );
  assert.equal(
    resolveAuthReturnTo('http://evil.com', { allowedOrigins: allowed, fallback: '/ai-match' }),
    '/ai-match',
  );
  // A fallback that is not site-relative cannot smuggle an external origin in.
  assert.equal(
    resolveAuthReturnTo(null, { allowedOrigins: allowed, fallback: 'http://evil.com' }),
    DEFAULT_AUTH_RETURN_TO,
  );

  console.log('auth return-to checks passed');
  console.log(`  allowed origins: ${allowed.join(', ')}`);
  console.log('  accepted: /home, /jobs?x=1, http://127.0.0.1:5300/#jobs');
  console.log('  rejected -> /home: http://evil.com, //evil.com, https://evil.com/x, \\\\evil.com');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
