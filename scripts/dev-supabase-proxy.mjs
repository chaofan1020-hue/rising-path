#!/usr/bin/env node
/**
 * 本地开发用「只读 Supabase 代理」。
 *
 * 背景：这个仓库的 `.env.local` 原本指向的 Supabase 项目已经不存在
 * （DNS 解析失败），所以本地起不来数据。为了让本地能看真实岗位数据，
 * 我们把 SUPABASE_URL 指向本代理，由代理转发到生产 Supabase——但**只放行读操作**。
 *
 * 放行：GET / HEAD / OPTIONS，以及 POST /auth/v1/token（会话刷新，不写库）。
 * 拦截：一切写操作（POST / PATCH / PUT / DELETE），返回 403 并打印日志。
 *
 * 这样本地浏览、筛选、看详情都不会改动生产数据，也不会让“访问详情页”
 * 这种副作用（见 api/jobs/[id]/route.ts 会更新 jobs.is_active）影响到线上。
 *
 * 用法：
 *   node scripts/dev-supabase-proxy.mjs            # 默认 127.0.0.1:5439
 *   PORT=5439 UPSTREAM_SUPABASE_URL=https://xxx.supabase.co node scripts/dev-supabase-proxy.mjs
 */
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { config as loadDotenv } from 'dotenv';

// 与本地 dev server 读同一份 .env.local，保证 UPSTREAM_SUPABASE_URL / PROXY_PORT 一致。
loadDotenv({ path: process.env.DOTENV_CONFIG_PATH || '.env.local', quiet: true });

const PORT = Number(process.env.PROXY_PORT || process.env.PORT || 5439);
const HOST = process.env.PROXY_HOST || '127.0.0.1';
const UPSTREAM = (process.env.UPSTREAM_SUPABASE_URL || 'https://weqvdtdjdzmqflhwobec.supabase.co').replace(/\/+$/, '');
const upstream = new URL(UPSTREAM);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// 会话刷新：/auth/v1/token?grant_type=refresh_token 不写数据库，允许本地刷新会话。
const WRITE_ALLOWLIST = [/^\/auth\/v1\/token(\?|$)/];
// Supabase 的只读 RPC 也是 POST。只放行 get_* / list_* / search_* / find_* 这几类命名，
// 其余 rpc（claim_* / commit_* / grant_* / settle_* 等会写库）一律拦截。
const READ_RPC_PATTERN = /^\/rest\/v1\/rpc\/(get|list|search|find)_[a-z0-9_]*$/;

const client = upstream.protocol === 'http:' ? http : https;
// 复用 TCP/TLS 长连接：避免本地开发每次请求重复跨洋 TLS 握手（单次省 300–600ms）。
const upstreamAgent = new client.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 32,
  maxFreeSockets: 16,
});

function isAllowed(method, pathWithQuery) {
  if (READ_METHODS.has(method)) return true;
  if (method !== 'POST') return false;
  if (WRITE_ALLOWLIST.some((re) => re.test(pathWithQuery))) return true;
  const pathname = pathWithQuery.split('?')[0];
  return READ_RPC_PATTERN.test(pathname);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const pathWithQuery = req.url || '/';

  if (!isAllowed(req.method || 'GET', pathWithQuery)) {
    const preview = pathWithQuery.length > 160 ? `${pathWithQuery.slice(0, 160)}…` : pathWithQuery;
    console.warn(`[readonly] 拦截写操作 ${req.method} ${preview}`);
    sendJson(res, 403, {
      error: 'LOCAL_DEV_READ_ONLY',
      message: '本地开发代理只允许读操作；需要写入请连接独立的开发库（见 docs/local-dev.md）。',
      method: req.method,
      path: preview,
    });
    return;
  }

  const target = new URL(upstream.href);
  target.pathname = pathWithQuery.split('?')[0];
  target.search = pathWithQuery.includes('?') ? `?${pathWithQuery.split('?').slice(1).join('?')}` : '';

  const headers = { ...req.headers };
  headers.host = upstream.host;
  delete headers.connection;
  // 交给 Node 重新计算长度/编码，避免分块与压缩头不一致。
  delete headers['accept-encoding'];

  const proxyReq = client.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      agent: upstreamAgent,
      timeout: 60_000,
    },
    (proxyRes) => {
      const outHeaders = { ...proxyRes.headers };
      delete outHeaders.connection;
      delete outHeaders['keep-alive'];
      res.writeHead(proxyRes.statusCode || 502, outHeaders);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('socket', (socket) => {
    socket.setNoDelay(true);
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error('upstream timeout'));
  });

  proxyReq.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'UPSTREAM_ERROR', message: String(error?.message || error) });
    } else {
      res.destroy();
    }
  });

  req.pipe(proxyReq);
});

server.listen(PORT, HOST, () => {
  console.log(`[readonly-proxy] http://${HOST}:${PORT}  →  ${UPSTREAM}  (只读模式)`);
});