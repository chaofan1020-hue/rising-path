/*
 * Runtime configuration for the standalone workspace.
 *
 * Loaded by index.html *before* bridge.js, so bridge.js can read it at boot.
 * The defaults below mean "same origin": the workspace server on :5300 proxies
 * /api/* and /login* to the Next app, so nothing has to be configured for the
 * normal local or production setup.
 *
 * Only change these when the API and the login page live on a *different*
 * origin than this app (for example a split deployment, or a static host that
 * cannot proxy). Both values are prefixes; leave them empty to stay same-origin.
 */
window.WORKSPACE_CONFIG = {
  // Prefix for every data call, e.g. 'https://api.example.com' turns
  // '/api/jobs' into 'https://api.example.com/api/jobs'.
  apiBase: '',
  // Prefix for the login redirect used on HTTP 401, e.g.
  // 'https://app.example.com' turns '/login?next=...' into
  // 'https://app.example.com/login?next=...'.
  loginBase: '',
};
