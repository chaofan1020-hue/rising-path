#!/usr/bin/env node
/*
 * Liorvix workspace — 上线前预检（零依赖 Node，Node >= 20）。
 *
 * 一条命令替代手工 curl：确认站点真的在跑、/api/* 反代通、安全头没漏、
 * 旧 /workspace 已下线、生产匿名读接口是否被收紧、API_ORIGIN 与登录白名单
 * 有没有配歪。
 *
 * 用法：
 *   node scripts/preflight.mjs           # 人读输出
 *   node scripts/preflight.mjs --json    # 机器读输出（CI / 部署脚本）
 *   node scripts/preflight.mjs --help
 *
 * 环境变量（都可省略，默认值即本地形态）：
 *   WORKSPACE_URL              被测站点 origin      默认 http://127.0.0.1:5300
 *   API_ORIGIN                 反代上游 Next origin 默认 http://127.0.0.1:5200
 *   NODE_ENV                   决定是否断言匿名 401  默认 development
 *   WORKSPACE_ALLOWED_ORIGINS  登录回跳白名单       默认未设置（走旧站内置默认）
 *
 * 每项输出 PASS / WARN / FAIL：
 *   FAIL 必导致 exit 1；WARN 只提示，不挡上线。
 *
 * 只做只读 GET，不改任何数据，不需要登录态。
 */
const TIMEOUT_MS = 8_000;
const USER_AGENT = 'liorvix-workspace-preflight/1.0';

const WORKSPACE_URL = (process.env.WORKSPACE_URL || 'http://127.0.0.1:5300').replace(/\/+$/, '');
const API_ORIGIN = (process.env.API_ORIGIN || 'http://127.0.0.1:5200').replace(/\/+$/, '');
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const ALLOWED_ORIGINS_RAW = process.env.WORKSPACE_ALLOWED_ORIGINS || '';

// 旧站内置默认（src/lib/auth-return-to.ts 的 DEFAULT_WORKSPACE_ALLOWED_ORIGINS）。
const DEFAULT_ALLOWED_ORIGINS = ['http://127.0.0.1:5300', 'http://localhost:5300'];

// 首页必须带的 5 个安全头：[展示名, 小写键, 可选期望值]
const REQUIRED_HEADERS = [
  ['X-Content-Type-Options', 'x-content-type-options', 'nosniff'],
  ['X-Frame-Options', 'x-frame-options', null],
  ['Referrer-Policy', 'referrer-policy', null],
  ['Permissions-Policy', 'permissions-policy', null],
  ['Cross-Origin-Opener-Policy', 'cross-origin-opener-policy', null],
];

const COLOR = (() => {
  const enabled = process.stdout.isTTY && !process.env.NO_COLOR;
  const wrap = (code) => (text) => (enabled ? `\u001b[${code}m${text}\u001b[0m` : text);
  return { pass: wrap('32'), warn: wrap('33'), fail: wrap('31'), dim: wrap('2'), bold: wrap('1') };
})();

function displayWidth(text) {
  let width = 0;
  for (const char of text) width += char.codePointAt(0) >= 0x2e80 ? 2 : 1;
  return width;
}

function padLabel(text, width) {
  return text + ' '.repeat(Math.max(1, width - displayWidth(text)));
}

function describeFetchError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return `请求超时（${TIMEOUT_MS}ms）`;
  }
  const cause = error?.cause;
  const code = cause?.code || error?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return '连接被拒绝（服务未启动，或端口不对）';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return '域名解析失败（检查 DNS 或域名拼写）';
    case 'ECONNRESET':
      return '连接被重置（中间网关掐断或上游崩溃）';
    case 'CERT_HAS_EXPIRED':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      return 'TLS 证书不可信/已过期';
    default:
      return code ? `${code}：${cause?.message || error?.message}` : error?.message || String(error);
  }
}

async function request(pathname, options = {}) {
  const startedAt = Date.now();
  try {
    const response = await fetch(WORKSPACE_URL + pathname, {
      method: 'GET',
      redirect: options.redirect ?? 'follow',
      headers: { 'user-agent': USER_AGENT, 'cache-control': 'no-cache', accept: '*/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let body = '';
    try {
      body = await response.text();
    } catch {
      body = '';
    }
    return { status: response.status, headers: response.headers, body, ms: Date.now() - startedAt };
  } catch (error) {
    return { error: describeFetchError(error), ms: Date.now() - startedAt };
  }
}

function jsonField(body, field) {
  try {
    const parsed = JSON.parse(body);
    const value = parsed?.[field];
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

function isPrivateUpstream(hostname) {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '0.0.0.0' || host === '::1' || host === '[::1]') return true;
  if (host === 'host.docker.internal' || host === 'gateway.docker.internal') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  const match = host.match(/^172\.(\d{1,3})\./);
  if (match) {
    const second = Number.parseInt(match[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function parseAllowedOrigins(raw) {
  const origins = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      if (!origins.includes(url.origin)) origins.push(url.origin);
    } catch {
      // 解析不出来的一律忽略：白名单只收紧，不放宽
    }
  }
  return origins;
}

async function runChecks(results) {
  const push = (id, label, status, detail) => results.push({ id, label, status, detail });

  // ---- 配置自检：URL 都解析不了就没必要发请求 -------------------------
  let workspaceOrigin = null;
  try {
    workspaceOrigin = new URL(WORKSPACE_URL).origin;
  } catch {
    push('config', '配置', 'FAIL', `WORKSPACE_URL 不是合法 URL：${WORKSPACE_URL}`);
    return;
  }
  // API_ORIGIN 解析失败留给下面的「同源 / 反代」项报 FAIL，避免同一件事报两遍。
  let apiOrigin = null;
  try {
    apiOrigin = new URL(API_ORIGIN).origin;
  } catch {
    apiOrigin = null;
  }

  // ---- a) 首页 HTML ----------------------------------------------------
  const home = await request('/');
  if (home.error) {
    push('html', '首页 HTML', 'FAIL', `GET / 无法访问：${home.error}`);
  } else {
    const contentType = home.headers.get('content-type') || '';
    if (home.status !== 200) {
      push('html', '首页 HTML', 'FAIL', `GET / 返回 ${home.status}（期望 200）`);
    } else if (!/text\/html/i.test(contentType)) {
      push('html', '首页 HTML', 'FAIL', `GET / 的 Content-Type 是 "${contentType || '(空)'}"（期望 text/html）`);
    } else {
      push('html', '首页 HTML', 'PASS', `200 · ${contentType} · ${home.ms}ms`);
    }
  }

  // ---- b) /api/health --------------------------------------------------
  const health = await request('/api/health');
  if (health.error) {
    push('health', '健康检查', 'FAIL', `GET /api/health 无法访问：${health.error}`);
  } else if (health.status === 200) {
    push('health', '健康检查', 'PASS', `200 · ${health.ms}ms`);
  } else {
    const upstreamError = jsonField(health.body, 'error');
    const hint =
      health.status === 502
        ? `（反代上游不可达，检查 API_ORIGIN=${API_ORIGIN} 与旧 Next 是否在跑）`
        : '';
    push(
      'health',
      '健康检查',
      'FAIL',
      `GET /api/health 返回 ${health.status}${upstreamError ? ` ${upstreamError}` : ''}${hint}`
    );
  }

  // ---- c) /api/auth/config ---------------------------------------------
  const authConfig = await request('/api/auth/config');
  if (authConfig.error) {
    push('auth-config', '鉴权配置', 'FAIL', `GET /api/auth/config 无法访问：${authConfig.error}`);
  } else if (authConfig.status !== 200) {
    push('auth-config', '鉴权配置', 'FAIL', `GET /api/auth/config 返回 ${authConfig.status}（期望 200）`);
  } else {
    const supabaseUrl = jsonField(authConfig.body, 'url');
    if (!supabaseUrl) {
      push(
        'auth-config',
        '鉴权配置',
        'WARN',
        '200 但响应里没有 url 字段（浏览器端 Supabase 初始化会失败，检查 /api/auth/config 的环境变量）'
      );
    } else {
      push('auth-config', '鉴权配置', 'PASS', `200 · url=${supabaseUrl}`);
    }
  }

  // ---- d) 首页 5 个安全头 ----------------------------------------------
  if (home.error) {
    push('headers', '安全响应头', 'FAIL', '首页不可达，无法检查安全头');
  } else {
    const missing = [];
    const present = [];
    for (const [displayName, key, expected] of REQUIRED_HEADERS) {
      const value = home.headers.get(key);
      if (!value) {
        missing.push(displayName);
        continue;
      }
      if (expected && value.trim().toLowerCase() !== expected) {
        missing.push(`${displayName}=${value}（期望 ${expected}）`);
        continue;
      }
      present.push(`${displayName}=${value}`);
    }
    if (missing.length > 0) {
      push('headers', '安全响应头', 'FAIL', `${present.length}/${REQUIRED_HEADERS.length} · 缺少：${missing.join('、')}`);
    } else {
      push('headers', '安全响应头', 'PASS', `${present.length}/${REQUIRED_HEADERS.length} · ${present.join(' · ')}`);
    }
  }

  // ---- e) 旧路径 /workspace 必须已下线 ---------------------------------
  // 用 redirect:'manual' 看清真实状态：301/302 回旧路径同样算没摘干净。
  const legacy = await request('/workspace', { redirect: 'manual' });
  if (legacy.error) {
    push('legacy-path', '旧路径 /workspace', 'FAIL', `GET /workspace 无法访问：${legacy.error}`);
  } else if (legacy.status === 404) {
    push('legacy-path', '旧路径 /workspace', 'PASS', '404（旧入口已下线）');
  } else {
    push(
      'legacy-path',
      '旧路径 /workspace',
      'FAIL',
      `返回 ${legacy.status}（期望 404；旧 /workspace 入口又挂回来了，检查 nginx 与 next.config.ts 的 rewrite）`
    );
  }

  // ---- f) 生产匿名读接口是否被收紧 -------------------------------------
  // 岗位是公共数据，默认设计就是匿名可读；只有在「期望它 401」的部署里
  // 200 才值得提示。因此生产 200 = WARN，非生产 200 = 正常。
  const jobs = await request('/api/jobs?limit=1');
  if (jobs.error) {
    push('jobs-anon', '匿名读接口', 'FAIL', `GET /api/jobs?limit=1 无法访问：${jobs.error}`);
  } else if (jobs.status === 401) {
    push('jobs-anon', '匿名读接口', 'PASS', '匿名 401（生产已收紧）');
  } else if (jobs.status >= 500) {
    push('jobs-anon', '匿名读接口', 'FAIL', `返回 ${jobs.status}（接口报错，先看 /api/health 与 Next 日志）`);
  } else if (jobs.status >= 200 && jobs.status < 300) {
    if (IS_PRODUCTION) {
      push(
        'jobs-anon',
        '匿名读接口',
        'WARN',
        '生产环境匿名 200：岗位对游客可读。若这是有意的（岗位为公共数据）可忽略；若期望只有登录能看，需要另配鉴权'
      );
    } else {
      push('jobs-anon', '匿名读接口', 'PASS', `匿名 200 · NODE_ENV=${NODE_ENV}，非生产不要求 401`);
    }
  } else {
    push(
      'jobs-anon',
      '匿名读接口',
      'WARN',
      `返回 ${jobs.status}（既不是 401 也不是 2xx，确认是否符合预期）`
    );
  }

  // ---- g) API_ORIGIN 与 WORKSPACE_URL 的同源/反代关系 ------------------
  if (!apiOrigin) {
    push('origin', '同源 / 反代', 'FAIL', `API_ORIGIN 无法解析：${API_ORIGIN}`);
  } else if (apiOrigin === workspaceOrigin) {
    push('origin', '同源 / 反代', 'PASS', `API_ORIGIN 与站点同源（${apiOrigin}）`);
  } else if (isPrivateUpstream(new URL(apiOrigin).hostname)) {
    const proxyProven = !health.error && health.status === 200;
    const detail =
      `反代形态：API_ORIGIN 是内网上游 ${apiOrigin}，浏览器只访问 ${workspaceOrigin}` +
      `；经 ${workspaceOrigin}/api/health 的探测${proxyProven ? '已 200，反代成立' : '未通过，反代可能没配好'}`;
    push('origin', '同源 / 反代', proxyProven ? 'PASS' : 'WARN', detail);
  } else {
    push(
      'origin',
      '同源 / 反代',
      'WARN',
      `API_ORIGIN=${apiOrigin} 与站点 ${workspaceOrigin} 异源且不是内网上游：跨域直连会读不到 localStorage 里的登录态，` +
        '生产必须同域反代（/api/、/login、/_next/ 都挂在同一个 server_name 下）'
    );
  }

  // ---- h) 登录回跳白名单 -----------------------------------------------
  if (!ALLOWED_ORIGINS_RAW.trim()) {
    if (IS_PRODUCTION) {
      push(
        'allowlist',
        '登录白名单',
        'WARN',
        `未设置 WORKSPACE_ALLOWED_ORIGINS（当前进程环境），旧站将回落到默认白名单 ${DEFAULT_ALLOWED_ORIGINS.join(' / ')}；` +
          `生产域名 ${workspaceOrigin} 不在其中，登录成功会落回 /home。该变量由旧 Next 进程读取，请在 liorvix.service 的 env 里配置`
      );
    } else {
      push(
        'allowlist',
        '登录白名单',
        'PASS',
        `未设置，使用默认本地白名单 ${DEFAULT_ALLOWED_ORIGINS.join(' / ')}（NODE_ENV=${NODE_ENV}）`
      );
    }
  } else {
    const origins = parseAllowedOrigins(ALLOWED_ORIGINS_RAW);
    if (origins.length === 0) {
      push(
        'allowlist',
        '登录白名单',
        'WARN',
        `WORKSPACE_ALLOWED_ORIGINS=「${ALLOWED_ORIGINS_RAW}」一条合法 origin 都解析不出来，旧站会回落到默认白名单`
      );
    } else if (IS_PRODUCTION && workspaceOrigin && !origins.includes(workspaceOrigin)) {
      push(
        'allowlist',
        '登录白名单',
        'WARN',
        `已配置 ${origins.length} 个 origin，但不含本站 ${workspaceOrigin}：登录成功会落回 /home，不会回到工作台`
      );
    } else {
      push('allowlist', '登录白名单', 'PASS', `已配置 ${origins.length} 个：${origins.join(' / ')}`);
    }
  }
}

function summarize(results) {
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const result of results) {
    if (result.status === 'PASS') summary.pass += 1;
    else if (result.status === 'WARN') summary.warn += 1;
    else summary.fail += 1;
  }
  return summary;
}

function renderHuman(results, summary) {
  const lines = [];
  lines.push(COLOR.bold('Liorvix workspace 上线前预检'));
  lines.push(`  ${COLOR.dim('target')}  ${WORKSPACE_URL}`);
  lines.push(`  ${COLOR.dim('api')}     ${API_ORIGIN}`);
  lines.push(`  ${COLOR.dim('env')}     ${NODE_ENV}`);
  lines.push(`  ${COLOR.dim('node')}    ${process.version}`);
  lines.push('');

  const labelWidth = Math.min(24, Math.max(...results.map((result) => displayWidth(result.label))));
  for (const result of results) {
    const statusColor = COLOR[result.status.toLowerCase()] || ((text) => text);
    lines.push(`${statusColor(result.status)}  ${padLabel(result.label, labelWidth)}  ${result.detail}`);
  }

  lines.push('');
  const verdict =
    summary.fail > 0
      ? COLOR.fail(`有 ${summary.fail} 条失败，先修再上线`)
      : summary.warn > 0
        ? COLOR.warn('通过（有提示，确认后可上线）')
        : COLOR.pass('通过');
  lines.push(
    `${summary.pass} PASS / ${summary.warn} WARN / ${summary.fail} FAIL — ${verdict}` +
      (summary.fail > 0 ? COLOR.dim('（exit 1）') : '')
  );
  return lines.join('\n');
}

function renderJson(results, summary) {
  return JSON.stringify(
    {
      ok: summary.fail === 0,
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      target: {
        workspaceUrl: WORKSPACE_URL,
        apiOrigin: API_ORIGIN,
        nodeEnv: NODE_ENV,
        allowedOriginsRaw: ALLOWED_ORIGINS_RAW || null,
      },
      summary,
      checks: results,
    },
    null,
    2
  );
}

function printUsage(write = console.log) {
  write(`用法：node scripts/preflight.mjs [--json]

环境变量：
  WORKSPACE_URL              被测站点 origin（默认 http://127.0.0.1:5300）
  API_ORIGIN                 反代上游 Next origin（默认 http://127.0.0.1:5200）
  NODE_ENV                   production 时断言匿名读接口为 401
  WORKSPACE_ALLOWED_ORIGINS  登录回跳白名单（逗号分隔）

退出码：0 = 无 FAIL；1 = 有 FAIL；2 = 参数错误。`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printUsage();
    return 0;
  }
  const unknown = args.filter((arg) => arg !== '--json');
  if (unknown.length > 0) {
    console.error(`未知参数：${unknown.join(' ')}`);
    printUsage(console.error);
    return 2;
  }
  const jsonMode = args.includes('--json');

  const results = [];
  try {
    await runChecks(results);
  } catch (error) {
    results.push({
      id: 'unexpected',
      label: '预检异常',
      status: 'FAIL',
      detail: error?.stack || String(error),
    });
  }

  const summary = summarize(results);
  console.log(jsonMode ? renderJson(results, summary) : renderHuman(results, summary));
  return summary.fail > 0 ? 1 : 0;
}

main().then((code) => {
  process.exitCode = code;
});
