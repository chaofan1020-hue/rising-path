#!/usr/bin/env node
/*
 * Liorvix workspace — standalone static server + API reverse proxy.
 *
 * The workspace used to be a static folder inside the Next app, served at
 * /workspace/ through a rewrite. It is now its own app:
 *
 *   - everything in this directory is served from the site root
 *     (/ -> index.html, /assets/*, /app.js, ...)
 *   - /api/* and /login* are proxied to the Next app (default :5200), which
 *     keeps serving the old site's pages and all of its API routes
 *   - /_next/* (the old site's build output) is proxied too, so the login page
 *     booted through /login can load its JS/CSS instead of rendering a bare
 *     shell. These are read-only assets: GET/HEAD only, 10s timeout.
 *
 * The proxy streams both directions: interview chat/summary answer with SSE
 * and must not be buffered, otherwise the "typing" effect turns into one
 * giant chunk at the end. /_next/* deliberately does NOT stream forever — it
 * is a static asset, not an event stream — so it gets a bounded timeout.
 *
 * Zero dependencies on purpose — `node server.mjs` is the whole install.
 *
 * Environment:
 *   PORT         listen port                  (default 5300)
 *   HOST         listen address               (default 127.0.0.1)
 *   API_ORIGIN   upstream Next app origin     (default http://127.0.0.1:5200)
 */
import http from 'node:http';
import https from 'node:https';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number.parseInt(process.env.PORT ?? '', 10) || 5300;
const HOST = process.env.HOST || '127.0.0.1';
const API_ORIGIN = (process.env.API_ORIGIN || 'http://127.0.0.1:5200').replace(/\/+$/, '');

const UPSTREAM = new URL(API_ORIGIN);
const UPSTREAM_LIB = UPSTREAM.protocol === 'https:' ? https : http;
const UPSTREAM_PORT = UPSTREAM.port || (UPSTREAM.protocol === 'https:' ? 443 : 80);

// Build output is served by a normal web server, not SSE: a stalled upstream
// should fail in seconds, not hold a browser tab open until the OS gives up.
const NEXT_ASSET_TIMEOUT_MS = 10_000;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  // Login runs on the Next origin; OAuth popups need the opener relationship.
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
};

// Documents and code must never be cached: this app ships by replacing files in
// place, and a stale index.html/app.js pair is exactly the failure mode the old
// /workspace/ mount had to work around with forced no-store.
const NO_STORE_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest']);

function securityFor(extra) {
  return { ...SECURITY_HEADERS, ...extra };
}

function isProxyPath(pathname) {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/login' ||
    pathname.startsWith('/login/')
  );
}

// Next's immutable build output. The login page is proxied from the Next app,
// so its `/_next/static/*` references resolve on this origin only if we proxy
// them; without this the page is an unstyled, non-interactive shell.
function isNextAssetPath(pathname) {
  return pathname === '/_next' || pathname.startsWith('/_next/');
}

// Only these are public. Everything else in this directory (server.mjs,
// package.json, README.md, .env, .gitignore, ...) stays unreachable — a static
// root that serves "whatever is in the folder" leaks source and secrets the
// moment someone drops a file next to it.
const PUBLIC_FILES = new Set(['index.html', 'app.js', 'bridge.js', 'config.js', 'style.css']);
const PUBLIC_DIRS = ['assets'];

function resolveStaticPath(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null; // malformed percent-encoding
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  else if (pathname.endsWith('/')) pathname += 'index.html';
  if (pathname.includes('\0')) return null;

  const full = path.resolve(ROOT, '.' + pathname);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) return null; // traversal

  // Normalise before the allowlist check so `assets/../server.mjs` cannot slip
  // through under an allowed prefix.
  const relative = path.relative(ROOT, full).split(path.sep).join('/');
  const isPublicFile = PUBLIC_FILES.has(relative);
  const isPublicDir = PUBLIC_DIRS.some((dir) => relative.startsWith(dir + '/'));
  if (!isPublicFile && !isPublicDir) return null;
  if (relative.split('/').some((segment) => segment.startsWith('.'))) return null;

  return full;
}

function sendPlain(res, status, body, method) {
  const payload = Buffer.from(body + '\n', 'utf8');
  res.writeHead(
    status,
    securityFor({
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(payload.length),
      'Cache-Control': 'no-store',
    })
  );
  res.end(method === 'HEAD' ? undefined : payload);
}

function sendJson(res, status, payload, extraHeaders) {
  const body = Buffer.from(JSON.stringify(payload) + '\n', 'utf8');
  res.writeHead(
    status,
    securityFor({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      ...extraHeaders,
    })
  );
  res.end(body);
}

async function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendPlain(res, 405, '405 Method Not Allowed', req.method);
    return;
  }

  const file = resolveStaticPath(req.url || '/');
  if (!file) {
    sendPlain(res, 404, '404 Not Found', req.method);
    return;
  }

  let info;
  try {
    info = await stat(file);
  } catch {
    sendPlain(res, 404, '404 Not Found', req.method);
    return;
  }
  if (info.isDirectory()) {
    // /assets/fonts -> /assets/fonts/ is handled by the client; a bare
    // directory has no listing, matching the old Next static behaviour.
    sendPlain(res, 404, '404 Not Found', req.method);
    return;
  }

  const ext = path.extname(file).toLowerCase();
  const headers = securityFor({
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': String(info.size),
    'Cache-Control': NO_STORE_EXTENSIONS.has(ext) ? 'no-store' : 'public, max-age=3600',
    'Last-Modified': info.mtime.toUTCString(),
  });
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

function proxy(req, res, options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 0;
  const kind = opts.kind || 'api';

  const incoming = req.headers;
  const headers = { ...incoming };

  // Hop-by-hop headers must not be forwarded; Node recomputes them.
  delete headers.connection;
  delete headers['proxy-connection'];
  delete headers['keep-alive'];
  delete headers['transfer-encoding'];
  delete headers.upgrade;
  delete headers.te;
  delete headers.trailer;

  headers.host = UPSTREAM.host;

  // SSE must arrive event by event. Upstream gzip would hold bytes until its
  // buffer fills, so ask for identity exactly on the streaming requests.
  const wantsStream = String(incoming.accept || '').includes('text/event-stream');
  if (wantsStream) headers['accept-encoding'] = 'identity';

  const forwardedFor = incoming['x-forwarded-for'];
  headers['x-forwarded-for'] = forwardedFor
    ? `${forwardedFor}, ${req.socket.remoteAddress || ''}`
    : String(req.socket.remoteAddress || '');
  headers['x-forwarded-proto'] = incoming['x-forwarded-proto'] || 'http';
  headers['x-forwarded-host'] = incoming['x-forwarded-host'] || incoming.host || `${HOST}:${PORT}`;

  let timedOut = false;
  const upstreamReq = UPSTREAM_LIB.request(
    {
      protocol: UPSTREAM.protocol,
      hostname: UPSTREAM.hostname,
      port: UPSTREAM_PORT,
      method: req.method,
      path: req.url || '/',
      headers,
    },
    (upstreamRes) => {
      const responseHeaders = { ...upstreamRes.headers };
      delete responseHeaders.connection;
      delete responseHeaders['keep-alive'];
      delete responseHeaders['transfer-encoding'];
      delete responseHeaders.upgrade;

      res.writeHead(upstreamRes.statusCode || 502, securityFor(responseHeaders));

      if (upstreamRes.socket) {
        upstreamRes.socket.setNoDelay(true);
        upstreamRes.socket.setTimeout(0);
      }
      if (res.socket) res.socket.setNoDelay(true);

      // Force the status line + headers out now: an SSE stream may not produce
      // its first chunk for seconds, and the browser needs the 200 to open it.
      res.flushHeaders();

      upstreamRes.on('error', () => res.destroy());
      res.on('close', () => upstreamRes.destroy());
      upstreamRes.pipe(res);
    }
  );

  upstreamReq.on('error', () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const label = kind === 'next' ? '上游 Next 静态资源' : '上游 API';
    sendJson(res, 502, {
      error: timedOut ? 'upstream_timeout' : kind === 'next' ? 'next_assets_unavailable' : 'api_unavailable',
      message: timedOut
        ? `${label}在 ${timeoutMs}ms 内没有响应（${API_ORIGIN}）。`
        : `无法连接${label}，请确认 Next 服务已启动并检查 API_ORIGIN。`,
      origin: API_ORIGIN,
    });
  });

  // Bounded wait only where it was asked for. `/api` and `/login` stay
  // unbounded: an interview SSE stream can legitimately idle between chunks.
  if (timeoutMs > 0) {
    upstreamReq.setTimeout(timeoutMs, () => {
      timedOut = true;
      upstreamReq.destroy(new Error(`upstream timeout after ${timeoutMs}ms`));
    });
  }

  req.on('error', () => upstreamReq.destroy());
  res.on('close', () => upstreamReq.destroy());
  req.pipe(upstreamReq);
}

const server = http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0].split('#')[0];
  if (isProxyPath(pathname)) {
    proxy(req, res);
    return;
  }
  if (isNextAssetPath(pathname)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { error: 'method_not_allowed', allow: ['GET', 'HEAD'] });
      return;
    }
    proxy(req, res, { timeoutMs: NEXT_ASSET_TIMEOUT_MS, kind: 'next' });
    return;
  }
  serveStatic(req, res).catch((error) => {
    console.error('[workspace] static error', error);
    if (!res.headersSent) sendPlain(res, 500, '500 Internal Server Error', req.method);
    else res.destroy();
  });
});

server.on('clientError', (error, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, HOST, () => {
  console.log(`[workspace] static  http://${HOST}:${PORT}/`);
  console.log(`[workspace] root    ${ROOT}`);
  console.log(`[workspace] api     /api/* /login* -> ${API_ORIGIN}`);
  console.log(`[workspace] assets  /_next/* (GET/HEAD, ${NEXT_ASSET_TIMEOUT_MS}ms) -> ${API_ORIGIN}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    // Do not wait forever on keep-alive sockets.
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
