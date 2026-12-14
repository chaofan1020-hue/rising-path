# 独立工作台部署与登录方案

> **2026-12-14 状态更新（先读这一段）**
>
> - 目录 / 仓库已更名：`workspace-app/` → `liorvix-web/`（独立 git 仓库，生产建议放 `/opt/liorvix-web`）。
> - 登录页已由新前端自建：`/login` 直接由 `liorvix-web/login.html` 提供，不再反代旧站；
>   下文 2026-12-07 版本里「登录页资源靠 `/_next/*` 代理」的结论只对
>   `/auth/callback` 回跳页与 `/admin` 后台仍然成立。
> - 上线操作以 `liorvix-web/deploy/README.md` 与 `liorvix-web/deploy/CHECKLIST.md` 为准。

> 适用对象：`liorvix-web/`（`node server.mjs`，默认 `:5300`）作为独立站点上线，
> 后端 Next（`src/`，生产 `liorvix.service`，默认 `:5000`）继续提供 API、`/admin` 后台与
> `/auth/callback` 回跳页；`/login` 已由 `liorvix-web/login.html` 自建。
>
> 状态：2026-12-07 第一版。登录代理已改完并本地实测；**登录回跳只完成诊断与补丁方案，
> 本次没有修改 `src/`**，需要下一次改动 + 域名/邮箱决策后才能闭环。
>
> 相关文档：[deployment.md](deployment.md)（旧站发布/回滚）、
> [new-frontend-port-plan.md](new-frontend-port-plan.md)（工作台拆分背景）、
> `liorvix-web/README.md`（本地运行与代理行为）。

---

## 0. 结论

1. **生产用同域反代，不要让浏览器跨域**：`https://app.liorvix.com/` 落新工作台，
   `/api/`、`/login`、`/_next/` 由 nginx 反代到旧 Next。登录态（Supabase 会话在
   `localStorage`）天然留在同一个 origin，不需要 CORS、不需要 token 跨域传递。
2. **登录页资源已解决**：`server.mjs` 新增 `/_next/*` 代理（仅 GET/HEAD、10s 超时、
   失败 502 JSON），`http://127.0.0.1:5300/login` 的 HTML 所引用的 `/_next/static/*`
   已实测 200，页面不再只是壳。
3. **登录回跳仍未闭环**：旧站 `/login` 根本不读 `next`（成功一律 `router.replace('/home')`），
   `/auth/callback` 只接受站内相对路径。跨域回跳需要**两侧各一处小改**（Next 登录页白名单 +
   bridge 发送绝对 `next`），见 §4.3；改完之前登录会落在旧站 `/home`，不会回到 5300。
4. **OAuth / 邮件验证链接仍属于旧域**：登录页把回调写死为 `https://liorvix.com/auth/callback`，
   `AUTH_SITE_URL` 又决定邮件链接的 origin。要不要整体迁到新域，需要先拍板，见 §4.4 与 §9。

---

## 1. 拓扑对比

| 维度 | A. 同域反代（推荐） | B. API 子域 + CORS |
| --- | --- | --- |
| 形态 | `app.liorvix.com/` → 5300；`/api`、`/login`、`/_next` → Next | `app.liorvix.com` 静态；`api.liorvix.com` → Next，浏览器直连 |
| 登录态 | Supabase 会话在 `localStorage`，同 origin 直接可读 | 两个 origin 各自一份 `localStorage`，需要 token 交接 |
| CORS | 不需要 | 需要 `Access-Control-Allow-Origin`、`credentials`、预检；`Origin` 白名单 |
| Cookie | 同域，无 `SameSite=None` 问题 | 若走 Cookie，需要 `SameSite=None; Secure` + 第三方 Cookie 政策风险 |
| SSE | nginx `proxy_buffering off` 即可 | 同样要关缓冲，且浏览器 CORS 下更易被中间层缓冲 |
| OAuth | 回调可留在同域 | 回调跨域，PKCE verifier 不在同一 origin，必须做交接 |
| 运维 | 一台 nginx、两个 upstream，回滚只切 location | 多一个子域、DNS/证书/CORS 三处配置 |
| 结论 | **首选** | 只在“静态站必须放 CDN/对象存储”时才考虑 |

旧站与工作台共用一个 Next 实例时，同域反代不会引入跨域问题；`config.js` 的
`apiBase` / `loginBase` 保持空串即可。

---

## 2. 生产拓扑（同域）

```text
                   ┌──────────────────────────────┐
Browser ── HTTPS ──►  nginx  app.liorvix.com       │
                   │                              │
                   │  /              ──────────► 127.0.0.1:5300  node server.mjs
                   │  /api/          ──────────► 127.0.0.1:5000  Next (liorvix.service)
                   │  /login         ──────────► 127.0.0.1:5000
                   │  /_next/...     ──────────► 127.0.0.1:5000
                   └──────────────────────────────┘
```

- `5300` 只负责白名单内的静态文件（`index.html`、`app.js`、`bridge.js`、`config.js`、
  `style.css`、`assets/**`），其余路径 404；`server.mjs` 自带的 `/api`、`/login`、
  `/_next` 代理主要用于**本地直连 5300** 调试和“不经过 nginx 的兜底”。
- 生产 nginx 直接反代 `/api`、`/login`、`/_next` 到 Next，少一跳，SSE 更容易确认没有被缓冲。
- 旧站原域名（`liorvix.com`）与 `liorvix.service` **完全不动**；新站是并列的第二入口。

> 生产 Next 的端口以 `liorvix.service` 为准（`docs/deployment.md`：`PORT=5000`）。
> `server.mjs` 默认 `API_ORIGIN=http://127.0.0.1:5200` 是**本地开发**默认值，线上必须显式改。

---

## 3. nginx 配置样例（可直接复制）

保存为 `/etc/nginx/sites-available/liorvix-app.conf`，再软链到 `sites-enabled/`。
把域名、证书路径、Next 端口按实际环境替换。

```nginx
# /etc/nginx/sites-available/liorvix-app.conf
upstream liorvix_workspace {
    server 127.0.0.1:5300;
    keepalive 16;
}

upstream liorvix_next {
    # 生产 Next（liorvix.service）；本地 dev 是 5200
    server 127.0.0.1:5000;
    keepalive 16;
}

server {
    listen 80;
    listen [::]:80;
    server_name app.liorvix.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name app.liorvix.com;

    ssl_certificate     /etc/letsencrypt/live/app.liorvix.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.liorvix.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;

    server_tokens off;
    # 5300 与 Next 各自已经发 X-Content-Type-Options / X-Frame-Options /
    # Referrer-Policy / Permissions-Policy / COOP，这里不要再重复加，避免出现两份
    # 同名头。只在 TLS 终止层补 HSTS。
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # 简历上传/附件
    client_max_body_size 25m;

    # ---- 旧 Next：API、登录页 ----
    location /api/ {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";

        # SSE（面试对话/总结）必须逐条下发，不能被 nginx 攒起来
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    # 登录页（含它的查询串 /login?next=...）
    location = /login {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }
    location ^~ /login/ {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }

    # 邮件验证 / OAuth 回调（本次未改代码；若后续把认证迁到新域，
    # 这一段就是让 /auth/callback 在新域完成所需的入口）
    location ^~ /auth/ {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }

    # Next 构建产物：文件名带内容哈希，可长缓存。
    # 注意 nginx 的 add_header 是“整层覆盖”：本 location 一旦用了 add_header，
    # server 层的 HSTS 就不再自动继承，所以这里必须重写一遍。
    location /_next/static/ {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_hide_header Cache-Control;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    }

    # /_next/image 等其它路径交给 Next，缓存策略由 Next 自己决定
    location /_next/ {
        proxy_pass http://liorvix_next;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
    }

    # 旧站管理后台不在新域暴露，避免 AUTH_SITE_URL 的单 origin 判断产生歧义
    location ^~ /admin {
        return 404;
    }

    # ---- 新工作台静态站 ----
    location / {
        proxy_pass http://liorvix_workspace;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        # 5300 对 index.html / app.js / style.css 发 no-store，对 assets/** 发
        # max-age=3600。不要在这里开 proxy_cache，也不要改写 Cache-Control。
        proxy_cache off;
        proxy_read_timeout 60s;
    }
}
```

启用与校验：

```bash
sudo ln -s /etc/nginx/sites-available/liorvix-app.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

> `http2 on;` 需要 nginx ≥ 1.25.1；更老的版本改成 `listen 443 ssl http2;`（并把
> `listen [::]:443 ssl;` 同步加上 `http2`）。

### 3.1 静态缓存策略

| 路径 | 谁发头 | 策略 | 原因 |
| --- | --- | --- | --- |
| `/`、`/index.html`、`app.js`、`bridge.js`、`config.js`、`style.css` | 5300 | `no-store` | 原地替换文件发布，旧 HTML 配新 JS 会直接白屏 |
| `/assets/**` | 5300 | `public, max-age=3600` | 图片/字体，可短缓存 |
| `/_next/static/**` | nginx（本节样例） | 1 年 + `immutable` | 文件名含内容哈希，换版本换文件名 |
| `/api/**` | Next | 由接口自己控制 | 用户数据，禁止 CDN/代理缓存 |
| `/login` | Next | 不缓存 | 登录页可能随版本变化 |

> 不要给 `/` 加 `proxy_cache`。工作台没有构建哈希，“缓存住旧 app.js”正是迁移前
> 旧站 `/workspace/` 必须用强制 `no-store` 绕过的问题。

### 3.2 安全头

- 5300 已发：`X-Content-Type-Options`、`X-Frame-Options: SAMEORIGIN`、
  `Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`。
- Next 在 `next.config.ts` 的 `headers()` 里发同一组头。
- nginx 只加 `Strict-Transport-Security`。如果要把安全头统一收口到 nginx，
  必须先把 Node/Next 侧的对应头发删掉，否则会出现重复头（`X-Frame-Options` 尤其容易被
  浏览器按更严格的一份处理）。
- **CSP 仍未启用**（工作台依赖内联主题脚本与内联样式），不在本次范围。

---

## 4. 登录、回跳与 OAuth

### 4.1 修复前现状（代码证据）

> 本节记录 2026-12-07 修复**之前**的证据，行号对应当时的 `src/app/login/page.tsx`。
> 补丁已落地，见 **§4.3.1**。

| 位置 | 行为 | 结论 |
| --- | --- | --- |
| `src/app/login/page.tsx:120-160` | 只读 `?mode=`、`?verify=1`，没有 `next` | `/login?next=...` 的 `next` 被静默忽略 |
| `src/app/login/page.tsx:137,149,199,373,485` | 登录/注册/OTP 成功后一律 `router.replace('/home')` 或 `/ai-match` | 永远回旧站自己的路由 |
| `src/app/auth/callback/page.tsx:93-95` | `next` 只接受 `/` 开头且非 `//` 的相对路径 | 绝对地址（含 `http://127.0.0.1:5300/...`）被丢弃，回落 `/home` |
| `src/app/login/page.tsx:409-413` | OAuth 回调写死 `https://liorvix.com/auth/callback?next=/home` | 从新域发起的 OAuth 也会在旧域完成 |
| `liorvix-web/bridge.js:34-37` | 401 跳 `loginBase + '/login?next=' + encodeURIComponent(location.pathname + location.hash)` | 只发**相对路径**，不带 origin |

本地实测（5300 上的真实 Next 登录页）：

```text
GET http://127.0.0.1:5300/login?next=%2Fjobs  -> 200 text/html 24444 bytes
登录页渲染出表单（Email address / Password / Sign in），但地址栏的 next 从头到尾没被使用。
```

用 `loginBase=http://127.0.0.1:5399` 的探针（旧站用 stub 模拟“忽略 next、回 /home”）：

```text
导航序列：
  http://127.0.0.1:5314/                        (工作台，API 返回 401)
  http://127.0.0.1:5399/login?next=%2F          (401 跳登录，next 参数正确带出)
  http://127.0.0.1:5399/home                    (登录“成功”，落在旧站首页)
最终 origin: http://127.0.0.1:5399   -> 没有回到工作台
```

**结论**：旧站既不允许跨域 `next`，也没有在登录页实现 `next`。只改 5300 的代理无法闭环。

### 4.2 为什么推荐先做同域，再谈跨域

同域反代下，登录页本身就在 `app.liorvix.com` 上（由 `/login` 反代得到），
`next=/jobs` 这类相对路径天然仍然指向新站；只要 Next 登录页**开始使用** `next`，
并且用整页跳转而不是 Next 客户端路由，就能回到工作台。这样不需要跨域白名单。

跨域（本地 `5300` + 旧站 `5200`）才额外需要“绝对 next + origin 白名单”。

### 4.3 最小补丁方案（建议稿）

> 下面是落地前的建议改法，保留作对照。实际实现见 **§4.3.1**（已落地），
> 与稿子的差异：白名单用服务端 `WORKSPACE_ALLOWED_ORIGINS` 而不是
> `NEXT_PUBLIC_*`，登录页拆成服务端外壳 + 客户端组件。

**(1) 新增 `src/lib/return-to.ts`**

```ts
const DEFAULT_NEXT = '/home';

/**
 * 只接受站内相对路径，或 origin 在显式白名单里的绝对 URL。
 * 其他输入一律回落默认首页，避免开放重定向。
 */
export function resolveNext(
  raw: string | null | undefined,
  allowedOrigins: readonly string[],
): string {
  if (!raw) return DEFAULT_NEXT;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;

  try {
    const url = new URL(raw);
    const allowed = new Set(
      allowedOrigins
        .filter(Boolean)
        .map((origin) => new URL(origin).origin),
    );
    return allowed.has(url.origin) ? url.toString() : DEFAULT_NEXT;
  } catch {
    return DEFAULT_NEXT;
  }
}
```

**(2) `src/app/login/page.tsx`**

- 读 `next`（`useEffect` 里 `searchParams.get('next')`），用
  `resolveNext(next, [window.location.origin, process.env.NEXT_PUBLIC_WORKSPACE_ORIGIN])`
  存到 state/闭包；
- 把 `router.replace('/home')` / `router.replace('/ai-match')` 换成
  **`window.location.assign(target)`**。

为什么必须整页跳转：登录页是 Next 渲染的，工作台的 `/` 不是 Next 路由。
`router.replace('/')` 会让 Next 客户端去 `/` 拉 RSC payload，而 5300 只会返回
`index.html`，拿不到 RSC 就会停在原地或报错。`window.location.assign` 是跨文档导航，
把 `/` 重新交给 5300，才真正回到工作台。

```ts
// 登录成功分支（示例）
const target = resolveNext(next, [
  window.location.origin,
  process.env.NEXT_PUBLIC_WORKSPACE_ORIGIN ?? '',
]);
window.location.assign(target);
```

**(3) `src/app/auth/callback/page.tsx`**

```ts
// 原来：next && next.startsWith('/') && !next.startsWith('//') ? next : '/home'
const next = resolveNext(
  searchParams.get('next') || hashParams.get('next'),
  [window.location.origin, process.env.NEXT_PUBLIC_WORKSPACE_ORIGIN ?? ''],
);
if (mounted) window.location.replace(next);
```

**(4) `liorvix-web/bridge.js`（由工作台任务改，本任务未动）**

```js
function loginUrl() {
  var base = trimTrailingSlash(config().loginBase);
  // 同源（base 为空）保持相对路径；跨域时必须把完整 URL 交出去，
  // 否则 Next 端无从知道该回哪个 origin。
  var next = base ? location.href : location.pathname + location.hash;
  return base + '/login?next=' + encodeURIComponent(next);
}
```

**(5) 环境变量**

```bash
# Next 侧（构建时内联，改了要重新 build）
NEXT_PUBLIC_WORKSPACE_ORIGIN=https://app.liorvix.com   # 本地：http://127.0.0.1:5300
```

> 白名单里同时保留 `window.location.origin`，这样同域部署（登录页在 app 域）
> 不需要额外配置；跨域本地调试才需要 `NEXT_PUBLIC_WORKSPACE_ORIGIN`。
>
> 不要用“任意 `http://`/`https://` 都放行”的实现，那会变成开放重定向。

### 4.3.1 已落地实现（2026-12-07，已解决）

> 本节描述**当前代码**。改动只碰登录回跳：登录 UI、鉴权接口、`liorvix-web/` 均未动。

**改动**

| 文件 | 作用 |
| --- | --- |
| `src/lib/auth-return-to.ts`（新增） | `resolveAuthReturnTo` / `getWorkspaceAllowedOrigins` / `normalizeAllowedOrigins`，唯一的回跳校验实现 |
| `src/app/login/page.tsx` | 服务端外壳：`export const dynamic = 'force-dynamic'`，按请求读 `WORKSPACE_ALLOWED_ORIGINS` 后交给客户端组件 |
| `src/app/login/login-client.tsx` | 原登录页逻辑迁入；挂载时解析一次 `next`，密码/OTP/改密/注册完成/已登录/dev-auth 各分支统一走 `navigateAfterAuth` |
| `scripts/test-auth-return-to.ts`（新增） | 校验函数单测（`pnpm run test:auth-return-to`） |
| `.env.example` | 新增 `WORKSPACE_ALLOWED_ORIGINS` 及说明 |

**规则**

| 输入 | 结果 |
| --- | --- |
| `/home`、`/jobs?x=1`、`/jobs#top` | 原样通过（站内相对路径；`//`、`///` 开头拒绝） |
| `http://127.0.0.1:5300/#jobs`（origin 精确命中白名单） | 通过，经 `URL.toString()` 归一化 |
| `http://evil.com`、`https://evil.com/x` | 拒绝 → `/home` |
| `//evil.com`、`\\evil.com`、`/\evil.com` | 拒绝 → `/home` |
| `http://127.0.0.1:5300@evil.com`、`http://127.0.0.1:5300.evil.com` | 拒绝 → `/home` |
| `javascript:`、`data:` 等非 http(s) | 拒绝 → `/home` |
| 含控制字符（`\n`、`\r`、NUL，含被 URL 解码出来的） | 拒绝 → `/home` |
| 空值 / 非字符串 | `/home` |

- 白名单按 **origin**（协议 + 主机 + 端口）精确比较，不做前缀匹配；带用户名密码的 URL 一律拒绝。
- `WORKSPACE_ALLOWED_ORIGINS` 逗号分隔；未设置或一个 origin 都解析不出来时回落到
  `http://127.0.0.1:5300,http://localhost:5300`（只放行本地工作台，不会变成"放行任意 origin"）。
- 生产必须显式加 `https://app.liorvix.com`。页面是 `force-dynamic`，改环境变量后**不需要重新 build**。
- 站内相对 `next` 仍用 `router.replace`；白名单里的绝对地址用 `window.location.assign`
  （跨文档导航，不会让 Next 去别的 origin 拉 RSC payload）。

**验证（本地，2026-12-07）**

```text
$ pnpm run test:auth-return-to
auth return-to checks passed
  allowed origins: http://127.0.0.1:5300, http://localhost:5300
  accepted: /home, /jobs?x=1, http://127.0.0.1:5300/#jobs
  rejected -> /home: http://evil.com, //evil.com, https://evil.com/x, \\evil.com

$ pnpm run ts-check   # 通过
$ pnpm exec eslint src/app/login src/lib/auth-return-to.ts scripts/test-auth-return-to.ts   # 0 error
```

浏览器实测（headless Chromium + 旧站 dev server `:5200` + 真实 `liorvix-web` `:5300`）：

```text
PASS  allowlisted absolute + hash   /login?next=http%3A%2F%2F127.0.0.1%3A5300%2F%23jobs -> http://127.0.0.1:5300/#jobs
PASS  evil absolute                 next=http://evil.com             -> http://127.0.0.1:5200/home
PASS  protocol-relative             next=//evil.com                  -> http://127.0.0.1:5200/home
PASS  https evil absolute           next=https://evil.com/x          -> http://127.0.0.1:5200/home
PASS  backslash host                next=\\evil.com                 -> http://127.0.0.1:5200/home
PASS  lookalike host                next=http://127.0.0.1:5300.evil.com/ -> http://127.0.0.1:5200/home
PASS  no next（dev-auth 默认）       (无 next)                        -> http://127.0.0.1:5200/ai-match
offsite attempts: none
```

> 这次浏览器实测用的是**本地 dev-auth**（`NODE_ENV=development` 时登录页视为已登录），
> 验证的是"登录成功后往哪跳"，**没有**跑真实的 Supabase 邮箱+密码登录（本地没有可用测试账号）。
> 校验函数本身由单测覆盖。自定义 `WORKSPACE_ALLOWED_ORIGINS` 的运行时验证未单独跑：
> Next 16 同一目录只允许一个 dev server 实例，而 `:5200` 已有实例在跑；该值的解析由单测覆盖。

**仍遗留**

1. 跨域时 `next` 必须是**绝对地址**。`liorvix-web/bridge.js:34-37` 目前只传
   `location.pathname + location.hash`（相对路径），本地 `loginBase` 指向旧站 `:5200` 时，
   相对 `next` 会被解析成旧站自己的路径，仍然回不到 5300。这属于工作台任务，不在本次范围。
2. **登录态不跨 origin**：会话存在 `localStorage['liorvix.auth.session.v1']`
   （`src/lib/supabase-browser.ts`），按 origin 隔离。旧站登录完跳到 5300，5300 读不到会话，
   工作台可能还是 401。真正闭环要么同域反代（§4.2），要么做一次性 token 交接（§4.4 P3）。
3. OAuth（GitHub）与邮件验证/重置链接仍锚定旧域，见下节。

### 4.4 OAuth 与邮件验证链接

这两条链路目前都锚定旧域，和“工作台同域登录”不是一回事：

1. **OAuth（当前实现是 GitHub）**：`src/app/login/login-client.tsx`（原
   `page.tsx:409-413`）把 `redirectTo` 写成
   `https://liorvix.com/auth/callback?next=<站内相对 next 或 /home>`。
   2026-12-07 起会带上站内相对的 `next`；**白名单绝对地址**仍会被 `/auth/callback`
   的"只收站内相对路径"规则丢弃并落 `/home`。要支持跨域 OAuth 回跳，需要让
   `src/app/auth/callback` 也读同一份白名单（下一步，本次未做）。
   从新域点“Continue with GitHub”，OAuth 仍在旧域完成，Supabase 把会话写进
   旧域的 `localStorage`；新域读不到，用户看起来“登录了但工作台还是 401”。
2. **邮件验证/重置链接**：`AUTH_SITE_URL` 决定邮件里的回调 origin
   （`src/lib/auth-server.ts:73-113`）。它目前是**单值**：
   - 设成旧域：邮件链接回旧域，新域拿不到会话；
   - 设成新域：邮件链接回新域（需要把 `/auth/callback` 反代到 Next，样例里已预留
     `location /auth/`），但旧站后台的 `isAllowedAdminOrigin` 也会用新域判断，
     旧域 `/admin` 的写操作会被 403。

**可选路线（需要拍板）**：

| 方案 | 改动 | 影响 |
| --- | --- | --- |
| P1. 暂不迁 OAuth/邮件（最短路径） | 只做 §4.3 的 `next` 补丁 | 密码/OTP 登录可闭环；OAuth 与邮件链接仍落旧域，需用户手动回新站 |
| P2. 认证整体迁到新域 | 登录页 `appOrigin` 改为 `window.location.origin` 或 env；`AUTH_SITE_URL=https://app.liorvix.com`；Supabase 回调白名单加新域；nginx 反代 `/auth/`；后台 `AUTH_SITE_URL` 单值限制需要一并处理 | 邮件/OAuth 都在新域完成，会话同域；旧站后台来源校验要改多 origin |
| P3. 旧域完成 OAuth 后交接 token | 新增一次性兑换接口 + 新域接收页 | 组件最多、风险最高，P2 可行时不建议 |

### 4.5 Cookie / token 存储注意

- 工作台的会话来源是 Supabase 浏览器客户端，存储在 **`localStorage['liorvix.auth.session.v1']`**
  （`liorvix-web/bridge.js:9`、`src/lib/supabase-browser.ts:21`），**不是 Cookie**。
  `localStorage` 按 origin 隔离：`liorvix.com` 与 `app.liorvix.com` 互不可见。
- 因此“同域反代”是让登录态可用的前提；一旦 `/login` 跑在旧域，新域拿不到 token。
- 管理员会话用 HttpOnly Cookie（`ADMIN_SESSION_COOKIE`），host-only；不要给新域复用，
  也不要在新域暴露 `/admin`。
- 不要把 `access_token` 放进 URL 查询串做跨域交接：会进浏览器历史、Referer 和日志。
  真要做交接，用一次性、短 TTL、绑定 origin 的 POST 兑换。
- 本地 `127.0.0.1`/`localhost` 下 `bridge.token()` 直接返回 `null`（开发免登录），
  所以本地无法验证“带 Bearer 的登录态”，只能验证 401/跳转/参数，见 §6。

---

## 5. systemd / PM2 启动 `node server.mjs`

### 5.1 systemd（推荐）

`/etc/systemd/system/liorvix-workspace.service`：

```ini
[Unit]
Description=Liorvix workspace (standalone static site)
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/opt/liorvix-web

# 5300 只监听本机，由 nginx 对外；API_ORIGIN 指向生产 Next（liorvix.service）
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=5300
Environment=API_ORIGIN=http://127.0.0.1:5000

ExecStart=/usr/bin/node server.mjs
Restart=always
RestartSec=3

# 静态服务不需要写盘，也不需要额外 capability
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now liorvix-workspace.service
sudo systemctl status liorvix-workspace.service --no-pager
curl -fsS http://127.0.0.1:5300/ >/dev/null && echo "workspace ok"
```

> 如果 Node 不在 `/usr/bin/node`，`command -v node` 查到什么就写什么（systemd 不读 shell PATH）。
> 环境变量也可以用 `EnvironmentFile=/etc/liorvix/workspace.env` 集中管理，
> 注意该文件不要进 git。模板见
> [`liorvix-web/deploy/production.env.example`](../liorvix-web/deploy/production.env.example)：
> `NODE_ENV` / `PORT` / `HOST` / `API_ORIGIN` / `WORKSPACE_ALLOWED_ORIGINS` 五项都带注释，
> 开头写清了「生产必须同域反代」的四段路径分流。

### 5.2 PM2（备选）

```bash
cd /opt/liorvix-web
pm2 start server.mjs \
  --name liorvix-workspace \
  --time \
  --update-env
pm2 save
pm2 startup   # 按提示执行它输出的 root 命令
```

等价 ecosystem 文件（环境更可控）：

```js
// /opt/liorvix-web/ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: 'liorvix-workspace',
      script: 'server.mjs',
      cwd: '/opt/liorvix-web',
      instances: 1,
      autorestart: true,
      max_memory_restart: '256M',
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '5300',
        API_ORIGIN: 'http://127.0.0.1:5000',
      },
    },
  ],
};
```

```bash
pm2 start ecosystem.config.cjs && pm2 save
```

PM2 与 systemd 二选一，不要同时托管 5300，否则会抢端口/产生两份进程。

---

## 6. 本地验证记录（2026-12-07）

| 项目 | 命令/方式 | 结果 |
| --- | --- | --- |
| 登录页 HTML | `GET http://127.0.0.1:5300/login?next=%2Fjobs` | `200`，`text/html`，24,444 bytes |
| 登录页 CSS | `GET /_next/static/chunks/%5Broot-of-the-server%5D__0y0vchm._.css` | `200`，320,687 bytes |
| 登录页 JS | `GET /_next/static/chunks/17p-_next_dist_1zog965._.js` | `200`，264,806 bytes |
| 方法限制 | `POST` 同一 `/_next` 资源 | `405`，`Allow: GET HEAD`，JSON `method_not_allowed` |
| 上游超时 | 上游只建连不响应，`GET /_next/...` | 10.1s 后 `502`，JSON `upstream_timeout` |
| 上游宕机 | `API_ORIGIN` 指向关闭端口 | `502`，JSON `next_assets_unavailable`（`/api` 仍是 `api_unavailable`） |
| SSE（经 5311 → `tmp/sse-upstream.mjs`） | 4 个事件时间戳 | `+408/+807/+1207/+1617ms`，间隔 `399/400/410ms`，**未缓冲** |
| 登录回跳（`loginBase` 探针） | 临时探针 5314 → 5399（脚本未入库） | `next=%2F` 正确带出；登录后落 `5399/home`，**未回工作台**（修复前） |
| 回跳白名单单测（修复后） | `pnpm run test:auth-return-to` | 通过：`/home`、`/jobs?x=1`、`http://127.0.0.1:5300/#jobs` 放行；`http://evil.com`、`//evil.com`、`https://evil.com/x`、`\\evil.com` 全部回 `/home` |
| 登录回跳浏览器实测（修复后） | headless Chromium `:5200/login?next=...`（dev-auth） | 白名单绝对地址落 `:5300/#jobs`；6 个恶意 `next` 全回 `:5200/home`；无站外请求 |
| typecheck / lint（修复后） | `pnpm run ts-check`、`eslint src/app/login src/lib/auth-return-to.ts scripts/test-auth-return-to.ts` | 通过 |

复现 SSE：

```bash
node tmp/sse-upstream.mjs                         # 另开终端，监听 5998
cd liorvix-web && PORT=5311 API_ORIGIN=http://127.0.0.1:5998 node server.mjs
node tmp/sse-probe.mjs http://127.0.0.1:5311/api/interview/chat
```

已知限制（本地）：

- 只代理 `/_next/*` 的 GET/HEAD，**不代理 WebSocket**；Next dev 的
  `/_next/webpack-hmr` 会连接失败，页面仍可加载，但热更新不可用。生产是静态产物，无影响。
- `/_next/*` 的 404 原样透传；未知资源不会变成 200。
- `/_next/*` 超时是 **10 秒空闲超时**，不是总时长；大文件慢速传输不会被误杀。
- `bridge.token()` 在本机回环地址恒为 `null`，带登录态的接口只能到真实域名上验。
- 登录回跳的浏览器实测走 **dev-auth**（`NODE_ENV=development` 自动视为已登录），
  没有真实 Supabase 邮箱+密码登录记录（本地无测试账号）；校验函数另有单测覆盖。

---

## 7. 回滚

新站与旧站是**并列部署**，回滚不需要动数据：

1. **nginx 切回**（秒级）：
   ```bash
   sudo cp /etc/nginx/sites-available/liorvix-app.conf.bak \
           /etc/nginx/sites-available/liorvix-app.conf
   sudo nginx -t && sudo systemctl reload nginx
   ```
   或者把 `app.liorvix.com` 的 DNS 指回旧站/摘掉记录。
2. **停新站**（可选）：
   ```bash
   sudo systemctl disable --now liorvix-workspace.service
   # PM2：pm2 stop liorvix-workspace && pm2 save
   ```
3. **代码回滚**：`liorvix-web/` 与旧站同仓，直接
   `git checkout <上一版> -- liorvix-web`（或整仓回滚 `liorvix-deploy --rollback <sha>`），
   5300 是静态服务，不需要 build。
4. **验证**：`curl -fsS https://liorvix.com/`、`/login`、`/api/jobs` 正常；
   `systemctl status liorvix.service` 仍是 `active`。

> 旧站 `liorvix.service`、数据库、Supabase、OAuth 配置全程不动；因此回滚不会丢登录态
> （登录态本来按 origin 存，切回旧域后用户看到的是旧域自己的会话）。

---

## 8. 验收清单（上线前 5 条）

1. **静态站**：`curl -sI https://app.liorvix.com/` 返回 200，`Cache-Control` 含
   `no-store`；`curl -sI https://app.liorvix.com/assets/favicon.svg` 返回 200 且
   `max-age=3600`。响应头含 `X-Content-Type-Options`、`X-Frame-Options`、HSTS。
2. **登录页资源**：`curl -s https://app.liorvix.com/login | grep -o '/_next/static/[^"]*'`
   至少一条，且该 URL 直接 `curl -sI` 返回 200；浏览器打开 `/login`，Console 无
   `/_next/*` 404，表单可见可交互。
3. **SSE**：经线上域名 `curl -N -H 'Accept: text/event-stream'` 或真实面试对话，
   事件按时间逐条到达（不是最后一次性吐出）；nginx 访问日志确认命中
   `proxy_buffering off` 的 `/api/` location。
4. **登录回跳**：未登录访问 `/jobs`（或任一受保护接口触发 401）→ 地址栏出现
   `/login?next=...` → 登录成功后**回到 `app.liorvix.com` 的原路径**；
   `localStorage['liorvix.auth.session.v1']` 在 `app.liorvix.com` 下存在。
   （§4.3.1 的补丁已落地：旧站现在认白名单绝对 `next`。但要看 5300 侧是否把
   `next` 带成绝对地址，且登录态跨 origin 的问题尚未解决，见 §4.3.1 仍遗留 1、2。）
5. **旧站不受影响 + 可回滚**：`https://liorvix.com/`、`/login`、`/api/jobs` 正常，
   `systemctl is-active liorvix.service` 为 `active`；nginx 配置已有 `.bak`，
   按 §7 切回后新域名恢复为旧站/404 且无 5xx。

### 8.1 一条命令预检（`scripts/preflight.mjs`，2026-12-08）

§8 的 5 条是验收口径；执行时用脚本一把跑完，省掉手抄 curl，也避免「上线前忘了配
域名 / `NODE_ENV` / 登录白名单」这类只靠记性才不出错的项。

```bash
cd /opt/liorvix-web
node scripts/preflight.mjs            # 人读
node scripts/preflight.mjs --json     # CI / 部署脚本（有 FAIL 时同样 exit 1）
```

零依赖（Node ≥ 20 自带 `fetch`）、只发只读 `GET`、不需要登录态，也不写任何文件。
四个环境变量都是可选：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `WORKSPACE_URL` | `http://127.0.0.1:5300` | 被测站点 origin；**要验域名/证书/nginx 分流就写线上域名** |
| `API_ORIGIN` | `http://127.0.0.1:5200` | 反代上游；用来判断「同源还是内网上游」并给 502 定位提示 |
| `NODE_ENV` | `development` | `production` 才断言匿名读接口（生产 200 降级为 WARN，不 FAIL） |
| `WORKSPACE_ALLOWED_ORIGINS` | 未设置 | 登录回跳白名单；生产未覆盖本站 origin 会给 WARN |

8 项检查（顺序即执行顺序）：

| # | 项 | 通过条件 | FAIL 时先看 |
| --- | --- | --- | --- |
| a | 首页 HTML | `GET /` 200 且 `Content-Type` 含 `text/html` | 5300 是否在跑、nginx `proxy_pass` |
| b | 健康检查 | `GET /api/health` 200 | `502` = `API_ORIGIN` 或 `liorvix.service` 不对 |
| c | 鉴权配置 | `GET /api/auth/config` 200 且含 `url` | 旧站 env 里的 Supabase URL / anon key |
| d | 安全响应头 | 首页带齐 5 个：XFO / Referrer / Permissions / COOP / nosniff | 是否绕过 5300 由 nginx 直出了静态 |
| e | 旧路径 `/workspace` | 返回 **404** | `next.config.ts` 的 rewrite、nginx 是否又把旧入口挂回来 |
| f | 匿名读接口 | 生产期望 401；200 在**生产**只 WARN、dev 视为正常 | 是否真要收紧鉴权（岗位默认公共数据） |
| g | 同源 / 反代 | `API_ORIGIN` 同源；或为内网上游且 `/api/health` 探测通过 | `config.js` 的 `apiBase`、nginx `/api/` 段 |
| h | 登录白名单 | 生产配置里包含本站 origin | 旧 **Next** 进程的 `WORKSPACE_ALLOWED_ORIGINS` |

读法：**FAIL 必 exit 1，必须修；WARN 只提示，确认符合预期即可上线。**
`--json` 输出 `{ ok, generatedAt, nodeVersion, target, summary:{pass,warn,fail}, checks:[{id,label,status,detail}] }`，
适合 `node scripts/preflight.mjs --json > preflight.json` 留档或塞进上线流水线。

本地 dev（旧 Next 在 5200）全绿的样子：

```text
Liorvix workspace 上线前预检
  target  http://127.0.0.1:5300
  api     http://127.0.0.1:5200
  env     development
  node    v24.20.0

PASS  首页 HTML          200 · text/html; charset=utf-8 · 21ms
PASS  健康检查           200 · 189ms
PASS  鉴权配置           200 · url=http://127.0.0.1:5439
PASS  安全响应头         5/5 · X-Content-Type-Options=nosniff · X-Frame-Options=SAMEORIGIN · ...
PASS  旧路径 /workspace   404（旧入口已下线）
PASS  匿名读接口         匿名 200 · NODE_ENV=development，非生产不要求 401
PASS  同源 / 反代        反代形态：API_ORIGIN 是内网上游 http://127.0.0.1:5200，浏览器只访问 ...
PASS  登录白名单         未设置，使用默认本地白名单 http://127.0.0.1:5300 / http://localhost:5300

8 PASS / 0 WARN / 0 FAIL — 通过
```

故意把端口写错（`WORKSPACE_URL=http://127.0.0.1:5399`）时的失败场景：

```text
FAIL  首页 HTML          GET / 无法访问：连接被拒绝（服务未启动，或端口不对）
FAIL  健康检查           GET /api/health 无法访问：连接被拒绝（服务未启动，或端口不对）
FAIL  鉴权配置           GET /api/auth/config 无法访问：连接被拒绝（服务未启动，或端口不对）
FAIL  安全响应头         首页不可达，无法检查安全头
FAIL  旧路径 /workspace   GET /workspace 无法访问：连接被拒绝（服务未启动，或端口不对）
FAIL  匿名读接口         GET /api/jobs?limit=1 无法访问：连接被拒绝（服务未启动，或端口不对）
WARN  同源 / 反代        反代形态：API_ORIGIN 是内网上游 ...；经 .../api/health 的探测未通过，反代可能没配好
PASS  登录白名单         未设置，使用默认本地白名单 ...

1 PASS / 1 WARN / 6 FAIL — 有 6 条失败，先修再上线（exit 1）
```

两个必须知道的边界：

1. **白名单读的是跑预检这个进程的 env**，真正消费它的是旧 Next 进程
   （`/api/auth/config`、`/login` 都在旧站）。生产要在 `liorvix.service` 的环境里
   （`/opt/liorvix/.env.local` 或 unit 的 `Environment=`）也配上，否则本机 PASS
   不代表线上生效；`deploy/production.env.example` 里的注释已标明这一点。
2. **它只测「此刻可达的那个部署」**：形态 B（nginx 直出静态，没有 5300）要把
   `WORKSPACE_URL` 指向域名；反过来，用 `127.0.0.1:5300` 跑就绕过了 nginx，
   域名、证书、`/api/` 反代分流都没被覆盖。

---

## 9. 仍需拍板的项

1. **新站域名**：`app.liorvix.com` 是否可用？证书、DNS、Supabase 回调白名单都要跟着加。
2. **生产 Next 端口**：确认 `liorvix.service` 的 `PORT`（文档写 5000），据此设
   `API_ORIGIN`；本地才是 5200。
3. **登录/OAuth 迁移批次**：先只做 §4.3 的 `next` 补丁（P1），还是同步把
   OAuth/邮件链接迁到新域（P2）？P2 会牵动 `AUTH_SITE_URL` 的单 origin 限制与
   旧站 `/admin` 来源校验。
4. **登录回跳**：已于 2026-12-07 由旧站任务落地（§4.3.1）。仍待排期的是
   跨域会话交接（§4.3.1 仍遗留 2）、`bridge.js` 传绝对 `next`（仍遗留 1），
   以及 OAuth/邮件链接整体迁到新域（§4.4）。
5. **CSP**：仍未启用，需 nonce/hash 配套，单独一轮。

---

## 10. 部署产物（2026-12-07）

上面 §3、§5 的片段已经落成可直接取用的文件，本次只新增部署文件，未改
`app.js` / `index.html` / `style.css` / `bridge.js` / `server.mjs` / `src/`：

| 文件 | 说明 |
| --- | --- |
| [`liorvix-web/deploy/nginx.conf`](../liorvix-web/deploy/nginx.conf) | 完整 server 块：静态白名单（html/js/css `no-store`、`assets/**` 1h）、`/api/`、`/login`、`/_next/` 反代、SSE `proxy_buffering off` + `proxy_read_timeout 300s`、`client_max_body_size 12m`、安全头、gzip、HTTPS 注释 |
| [`liorvix-web/deploy/liorvix-workspace.service`](../liorvix-web/deploy/liorvix-workspace.service) | systemd unit：`EnvironmentFile=/etc/liorvix/workspace.env`、`ExecStart=node server.mjs`、`Restart=always`、`ProtectSystem=strict` / `NoNewPrivileges` / `PrivateTmp` 等加固 |
| [`liorvix-web/deploy/README.md`](../liorvix-web/deploy/README.md) | 从零部署手册：Node 20+、目录、env、systemd、nginx、5 条验证命令、更新、回滚、Docker、排障 |
| [`liorvix-web/Dockerfile`](../liorvix-web/Dockerfile) | `node:22-alpine`，非 root（`node`）、`EXPOSE 5300`、`HEALTHCHECK` 打 `/`、`CMD node server.mjs` |
| [`liorvix-web/.dockerignore`](../liorvix-web/.dockerignore) | 构建上下文排除 `.env` / `.git` / `tmp` / `deploy` / `Dockerfile` |

要点：

- **两种形态二选一**：A. `node server.mjs`（5300）+ nginx 反代（systemd/Docker 用这个）；
  B. nginx 直接服务 `liorvix-web` 静态（`nginx.conf` 默认形态，不需要 5300）。
  切换方式写在 `nginx.conf` 末尾的「备选」注释块。
- `nginx.conf` 的 upstream 默认写 **5200（本地 dev）**；systemd unit 与
  `/etc/liorvix/workspace.env` 的 `API_ORIGIN` 默认写 **5000（生产 Next）**。
  上线前把 nginx.conf 的 upstream 改成 5000（清单见部署 README §7）。
- **生产必须同域反代**：Supabase 会话在
  `localStorage['liorvix.auth.session.v1']`，按 origin 隔离（§4.5）。静态站与
  `/api/`、`/login`、`/_next/` 必须在同一个 `server_name` 下；跨域直连 API
  会导致登录态读不到，OAuth/邮件链接也会各自锚定自己的域。
- 上线前在目标机执行 `sudo nginx -t` 与部署 README §8 的 5 条验证命令；本仓库开发机没有
  docker/systemd，`docker build` 与 systemd 启动未执行。nginx 配置已用官方 nginx 1.26.3
  跑过 `nginx -t` 并做了静态白名单/反代/SSE 冒烟，`node server.mjs`（5310）也单独做过
  静态与反代冒烟。

**2026-12-08 追加（同样没改 `src/` 与前端文件）**：

| 文件 | 说明 |
| --- | --- |
| [`liorvix-web/scripts/preflight.mjs`](../liorvix-web/scripts/preflight.mjs) | 上线前预检：8 项 PASS/WARN/FAIL、`--json`、FAIL 时 `exit 1`；零依赖只读 GET（详见 §8.1） |
| [`liorvix-web/deploy/production.env.example`](../liorvix-web/deploy/production.env.example) | 生产环境变量模板：`NODE_ENV` / `PORT` / `HOST` / `API_ORIGIN` / `WORKSPACE_ALLOWED_ORIGINS`，注释写清同域反代的四段路径分流与白名单由旧站进程消费 |
