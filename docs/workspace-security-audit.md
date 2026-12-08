# 工作台（public/workspace）鉴权与 XSS 安全审计

- 审计对象：`public/workspace/*`（静态工作台移植版）+ 其调用的 Next.js API
- 方式：只读源码审计（未改动任何代码，未连生产环境做动态验证）
- 日期：2026-12-07
- 结论概览：**高 0 / 中 3 / 低 7 / 通过 22**（共 32 条）

## 0. 结论摘要

XSS 面比预期干净：岗位、简历、画像、积分流水、ATS 改动明细、真实面试报告这些「外部/服务端字段」进入 `innerHTML` 前**都过了 `esc()` 或 `textContent`**，未发现当前可触发的注入点（`openPop()` 是唯一未转义拼接，但已是无调用方的死代码）。真正的短板在边界之外：`/workspace` 静态页没有服务端鉴权（靠接口 401 兜底）、非生产环境下任何匿名请求会被当成真实用户、以及全站缺 CSP/X-Frame-Options/Referrer-Policy 而 token 又存在 localStorage 里。

> **关于行号漂移（重要）**：审计期间 `public/workspace/*` 正被并发修改（`app.js` 4195 → 4712 行、`bridge.js` 702 → 826 行、`index.html` 839 → 878 行，新增了「真实 AI 面试 SSE」模块）。本文所有行号基于下表的快照，且每条结论都配了可 grep 的代码特征串（§4.4 锚点表），文件继续变动时请按特征串重新定位。

| 文件 | 快照行数 | sha256（前 16 位） |
| --- | --- | --- |
| `public/workspace/app.js` | 4712 | `5C9F942978B9C845` |
| `public/workspace/bridge.js` | 826 | `A0696423E9EF4FB0` |
| `public/workspace/index.html` | 878 | `AED61DC8D39205DF` |

## 1. 结论表

等级：**高** = 可被直接利用或必然造成数据泄露；**中** = 需组合条件，或是纵深防御的关键缺口；**低** = 加固项/显示瑕疵；**通过** = 审计点已核，无需修改。

### 1.1 XSS（渲染注入）

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| X1 | 岗位 title/company/location/薪资/技能 | **通过** | `jobHTML()` 逐字段 `esc()`：技能标签 `app.js:613`、公司行 `app.js:619`、首字母瓦片 `app.js:637`、标题 `app.js:639`、`data-save`/`data-ats`/`data-mock` 属性 `app.js:650-652`、facts（城市/届别/薪资）`factsHTML` 内 `esc`（`app.js:603-608`）。数据来自 `/api/jobs`（`bridge.js:674-760`），即第三方抓取内容，此路径无裸拼接。 |
| X2 | 简历 `file_name` | **通过** | 列表 `esc(it.name)` `app.js:2909`；预览标题走 `textContent`（`app.js:2996`）；上传完成态 `#upName`/`#upSum` 走 `textContent`（`app.js:3781-3782`）；分页副标题 `esc(it.ver)`/`esc(resFolderName(...))` `app.js:2913`、`app.js:2997`。`file_name` 原样入库见 `src/app/api/resume/route.ts:84`，但展示层已全覆盖。 |
| X3 | 简历画像字段（服务端 `profile`/`user_info`） | **通过** | `paintMe()` 用 `el.textContent = v` 写字段（`app.js:3566-3579`，如 `app.js:3571` 的 `setMail.textContent`）；技能/岗位 chip 用 `esc(t)`（`app.js:3555-3559`）；缺口列表 `esc(g.t)/esc(g.w)/esc(g.k)`（`app.js:3586-3587`）。画像来自 `bridge.js:293-359`（`mapMeProfile`），全程不经过 HTML 字符串。 |
| X4 | 积分 ledger `reason` | **通过** | `bridge.js:166` 把 `entry.reason` 拼进展示用 `job` 字段，`renderPoints()` 用 `esc(who)` 输出（`app.js:742-745`）；分类标签 `lbl` 来自常量表 `METRIC_LABEL`（`app.js:154-157`、`app.js:735`），不是服务端字符串。 |
| X5 | ATS `change_items` 的 before/after/title | **通过** | `mapRealOptimization()` 只取字段不拼 HTML（`app.js:1616-1645`）；渲染端 `cvLineLeft()` `esc(t)`（`app.js:1828-1830`）、`cvLineRight()` `esc(txt)` + `esc(c.label)`（`app.js:1835-1836`）、章节标题 `esc(sec.h)`（`app.js:1847`）、正文 `esc(t)`（`app.js:1851-1852`）。`kind` 来自常量 `REAL_SECTION_LABEL`（`app.js:1582-1583`、`app.js:1639`）。`item.title` 只回传 PATCH（`app.js:1776`），不进 DOM。 |
| X6 | 消息页 / 设置页文案 | **通过** | 两页均为静态标记（`index.html:475-490` 消息页、`index.html:492-525` 设置页），无服务端字段插入；`app.js` 只切 class / 写 localStorage（消息红点 `app.js:3143`、`app.js:4523-4526`；设置开关 `app.js:4331-4339`、`app.js:4638-4646`）。 |
| X7 | 真实 AI 面试报告（新增 SSE 模块） | **通过** | `riRenderReport()` 对 `verdict.grade/hireLevel/headline/vote` 全部 `esc()`（`app.js:2742-2745`），6 维雷达 `esc(dimension)`/`esc(diagnosis)`（`app.js:2762`），行动建议 `esc(item)`（`app.js:2775`），分数先 `Number()` + 夹取 0–100（`app.js:2757-2759`）。对话气泡刻意用 `textContent`（`app.js:2408`、`app.js:2410`，源码注释亦写明「服务端文本一律走 textContent，不拼 HTML」）。 |
| X8 | URL / href / data-* 属性拼接 | **通过** | 岗位外链 `url: card.detailHref`（`bridge.js:235`）**从未被渲染**（`app.js` 内 grep `.url` 无命中）；唯一 `<a href>` 是静态 `href="#"`（`app.js:3587`）。`data-*` 取值要么 `esc()`（`app.js:388`、`app.js:418`、`app.js:1026-1027`、`app.js:2052-2062`），要么是本地生成/数字 id（`app.js:2909`、`app.js:2921-2925`）。全目录无 `javascript:`、`document.write`、`eval`、`new Function`。 |
| X9 | `openPop()` 未转义拼接 | **低** | `app.js:4001-4003` 直接拼 `data-opt="'+v+'"` 与 `FL[f][v]`，`v` 可能来自岗位技能（第三方字符串）。**当前不可达**：`openPop` 仅在 `app.js:3994` 定义，`index.html` 无 `data-f` 芯片，`#pop`（`index.html:730`）永远打不开（点击委托仍在 `app.js:4345`）。**建议**：删掉这段死代码或补 `esc()`，否则将来把筛选芯片接回来就是存储型 XSS。 |
| X10 | `esc()` 的字符集 | **低** | `app.js:222` 只转义 `& < > "`，**不含单引号 `'`**。当前所有属性都用双引号（`app.js:388`、`app.js:418`、`app.js:3051`、`app.js:3091`），故不可利用；但一旦出现 `attr='...'` 立刻变成注入点。**建议**：补 `'` → `&#39;`，并把 `esc` 提为公共工具。 |
| X11 | `esc()` 与 `textContent` 混用（双重转义） | **低** | `openFm()` 用 `textContent` 写 `title`（`app.js:3022`），而标题在 `app.js:3063`、`3080`、`3102` 已先 `esc()`；`app.js:3110` 的 `toast()` 同理（`toast` 也是 `textContent`，`app.js:3151-3152`）。文件名含 `"` 时界面显示 `&quot;`，属显示瑕疵。**注意**：`app.js:3051`、`3091` 的 `esc()` 是拼进 `innerHTML` 的 `value="..."`，那里是**正确**用法，不要一起删。 |

### 1.2 鉴权

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| A1 | `/workspace` 静态页是否有服务端鉴权 | **中** | **没有**。`next.config.ts:24-29` 只做 `/workspace → /workspace/index.html` rewrite；`src/middleware.ts:23-25` 对非 `/admin`、`/api/admin` 一律 `NextResponse.next()`，`matcher` 也只有两条 admin 规则（`src/middleware.ts:49-51`）；`src/app/workspace/**` 不存在（glob 无结果），页面就是 `public/` 静态文件。→ 匿名用户能拿到完整 shell（含 `index.html:87`、`index.html:386` 的演示用户名/邮箱与「已登录」字样）。**未泄露真实用户数据**，因为数据靠接口兜底（见 A2/A4）。**建议**：把 `/workspace` 纳入 middleware 校验会话 cookie，或改造成 App Router 下的服务端组件，让未登录请求在 HTML 层就 302。 |
| A2 | `bridge.js api()` 的 401 行为 | **通过** | `bridge.js:133-136`：`status === 401` 时不解析 body，直接 `location.href = '/login?next=' + encodeURIComponent(pathname + hash)` 并抛错。401 响应体不含数据（`src/lib/auth-server.ts:56-58` 只回 `{error, code}`）。 |
| A3 | 新增 SSE 通道的鉴权 | **通过** | `ssePost()`（`bridge.js:470-517`）与 `api()` 同规则：带 `Authorization: Bearer`（`bridge.js:474`）、`401` 跳登录（`bridge.js:482-485`）、非流式响应按 JSON 解析出 `error`/`code` 后抛错（`bridge.js:500-514`）。`readSse()` 只解析 `data:` 行并对坏块静默丢弃（`bridge.js:417-468`）。 |
| A4 | token 来源 localStorage | **低** | 键名 `liorvix.auth.session.v1`（`bridge.js:9`），`token()` 从 `localStorage` 读 `access_token`（`bridge.js:112-121`）并塞进请求头（`bridge.js:126-130`）。同一份会话也是 supabase-js 的 localStorage 存储（`src/lib/supabase-browser.ts:21`）→ **任何 XSS 都能直接读走 token**，这也是 H1 必修的原因。另：`localhost`/`127.0.0.1` 下 `token()` 直接返回 null（`bridge.js:113`），本地调试不发 Bearer。**建议**：中短期靠 CSP + 缩短 JWT TTL 限损，长期改 httpOnly cookie 会话。 |
| A5 | 未登录是否会看到用户数据 | **通过** | `boot()` 用 `Promise.all([loadJobs, loadFavorites, loadProfile, loadCredits])`（`bridge.js:773-782`），岗位/收藏 loader 不吞异常，401 直接 reject（`bridge.js:674-760`、`bridge.js:619-657`）→ `fail()` 走人；`loadApp()` 只在成功分支注入 `app.js`（`bridge.js:761-772`、`bridge.js:776`），所以未登录时**不会**渲染任何用户态 UI。各 loader 的 `catch` 只置空（`bridge.js:571`、`588`、`609`、`633`）。 |
| A6 | 非生产环境的「免鉴权兜底」 | **中** | `src/lib/auth-server.ts:27-40`：`isLocalDevAuthEnabled()` 为真且请求**没有** token（或带 `x-liorvix-dev-auth: local`、或 token 恰为 `local-dev`）时，直接当已登录用户处理；开关条件是 `NODE_ENV !== 'production' && LOCAL_DEV_AUTH !== 'false'`（`src/lib/dev-auth.ts:10-14`），且 `resolveLocalDevUserId()` 会从 `resumes` 表挑一个**真实用户 id**（`src/lib/dev-auth.ts:56-68`）。→ 预发/staging 若用 dev build 跑，任何匿名请求都能以真实用户身份读简历、改收藏、花积分。**上线前必须**确认生产 `NODE_ENV=production`（或显式 `LOCAL_DEV_AUTH=false`），并写进部署检查表。 |
| A7 | 写接口 CSRF 风险 | **通过** | 前端只发 `Authorization: Bearer`（`bridge.js:126-130`、`bridge.js:474`），`credentials: 'same-origin'` 不带跨站凭据；服务端只认 `Authorization`（`src/lib/auth-server.ts:18-23`）。跨站页面无法自行加该头，POST/DELETE 只会拿到 401 → **CSRF 不成立**。管理员链路是 Cookie 会话（`src/middleware.ts:31-34`），那条链的 CSRF 不在本次范围。 |

### 1.3 越权

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| P1 | 前端是否把 `user_id` 传给服务端 | **通过** | `public/workspace` 全目录 grep `user_id` **零命中**。写请求只带业务 id：收藏 `{job_id}`（`bridge.js:643`）、优化保存 `{optimizationId, resumeData, changeItems}`（`bridge.js:384-395`）、优化发起（`bridge.js:375-383` 转 `app.js` 的 payload）、面试回答 `{sessionId, revision, answer, jobId, resumeId, ...}`（`app.js:2810-2821`）、结束面试（`app.js:2838-2849`）。 |
| P2 | 接口是否只认 Bearer（抽查 5 个 + 面试 2 个） | **通过** | jobs GET `requireJobAccess`（`src/app/api/jobs/route.ts:249` → `src/lib/job-access.ts:17-22`，只接受合法 Bearer 或管理员会话），POST 需管理员权限（`route.ts:746-749`）；resume GET/POST（`src/app/api/resume/route.ts:22-26`、`42-43`）；favorites GET/POST/DELETE（`src/app/api/favorites/route.ts:21-22`、`40-41`、`82-83`）；credits（`src/app/api/credits/route.ts:10-11`）；optimize POST/GET/PATCH/DELETE（`src/app/api/ai/optimize/route.ts:91-92`、`352-353`、`411-412`、`452-453`）；interview chat（`src/app/api/interview/chat/route.ts:358-359`）；interview summary（`src/app/api/interview/summary/route.ts:175-176`）。`user_id` 一律由 `auth.user.id` 注入，不读 body（`favorites/route.ts:57`、`optimize/route.ts:308`、`resume/route.ts:87`、`interview/chat/route.ts:528`）。 |
| P3 | 资源归属校验（IDOR） | **通过** | 优化前 `requireConfirmedResume(client, resumeId, auth.user.id)`（`optimize/route.ts:109`）；面试同样先校验简历归属（`interview/chat/route.ts:423`）；summary 的会话查询全部 `.eq('id', sessionId).eq('user_id', auth.user.id)`（`interview/summary/route.ts:185-186` 等 8 处）；简历删除全 `eq('user_id', ...)`（`src/app/api/resume/[id]/route.ts:336`、`344`、`352`）；收藏按 `user_id` 过滤（`favorites/route.ts:27`、`92`）；积分只查自己（`credits/route.ts:15-17`）。 |
| P4 | 收藏可写任意 active 岗位 | **通过** | `favorites/route.ts:46-53` 只校验岗位存在且 `is_active`；岗位是公共数据，属设计内行为。 |
| P5 | 面试会话越权（新模块） | **通过** | 前端传的 `sessionId`/`resumeId` 不构成授权依据：服务端用 `auth.client`（用户上下文 + RLS）并按 `user_id` 过滤会话（`interview/summary/route.ts:66-67`、`317-319`），回答落库也写 `auth.user.id`（`interview/chat/route.ts:1133`、`1165`）。回答长度前端限 4000 字（`app.js:2806`）。 |

### 1.4 密钥 / 敏感信息

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| S1 | 硬编码 token / key / 内部 URL | **通过** | `public/workspace` 内 grep `token\|access_token\|apikey\|api_key\|sk-\|eyJ\|https?://\|supabase`：只有键名字符串 `'liorvix.auth.session.v1'`（`bridge.js:9`）与演示邮箱/示例链接，**无真实凭据、无内部服务地址**。 |
| S2 | 演示身份写死在静态页 | **低** | `index.html:87`、`index.html:386`、`app.js:2969`、`app.js:3161-3162`、`app.js:3172-3173` 硬编码 `lee@liorvix.com` / `Alex Chen` / `github.com/litongxue`。均为样例数据，但匿名访客会看到「已登录」假象（`index.html:386`）。**建议**：文案改「未登录」，或在 A1 落地后自然消失。 |
| S3 | `console.log` 泄露 | **通过** | 全目录无 `console.log`、无 `debugger`；只有 `console.error('[LXR] boot failed', error)`（`bridge.js:108`）与 4 处 `console.warn('[LXR] xxx unavailable', error)`（`bridge.js:571`、`588`、`609`、`633`），输出 `Error` 对象（含状态码与 path），不含响应体与 token。 |

### 1.5 CSP / 安全头

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| H1 | CSP / X-Frame-Options / Referrer-Policy | **中（上线前必修）** | `next.config.ts:33-62` 的 `headers()` **只设了 `Cache-Control`**；全仓 grep `Content-Security-Policy\|X-Frame-Options\|Referrer-Policy\|X-Content-Type-Options\|Permissions-Policy` 在 `src/`、`next.config.ts` 零命中（仅 `docs/research/*` 在描述竞品同样缺失）。后果：XSS 无第二道防线、`/workspace` 可被任意站点 iframe 套用（点击劫持）、Referer 外泄路径。最小配置见 §2.1。 |
| H2 | `/workspace` 私有缓存 | **通过** | `next.config.ts:50` 把 `/workspace` 放进 `privatePages`，映射为 `/workspace/:path*` → `Cache-Control: private, no-store, max-age=0, must-revalidate`（`next.config.ts:53-61`），`app.js`/`bridge.js` 一并覆盖。**待复核**：`:path*` 是否匹配无尾斜杠的 `/workspace`，上线后 `curl -I` 实测一次。 |
| H3 | `x-powered-by` | **低** | `next.config.ts` 未设 `poweredByHeader: false`，响应带 `x-powered-by: Next.js`，版本指纹外泄。 |

### 1.6 上传

| 编号 | 类别 | 结论 | 说明与证据 |
| --- | --- | --- | --- |
| U1 | 前端类型/大小校验 | **低** | 前端只靠 `<input type="file" id="upFile" accept=".pdf,.doc,.docx,.txt">`（`index.html:376`）。三处入口都不校验 `size`/`type` 就直接 `upRun(f.name, f)`（`app.js:3922-3926`、`app.js:3947-3951`、`app.js:4579-4590`），`upRun()` 自身也没有阈值判断（`app.js:3788-3795`），有服务端时原样 POST（`bridge.js:361-373`）。→ 用户选错大文件会白跑一次请求（服务端 413），无安全后果。**建议**：`upRun` 前置 10MB + 扩展名白名单。 |
| U2 | 后端类型/大小校验 | **通过** | `src/app/api/resume/route.ts:48-56`（非文件/空文件 400、超 10MB 413，阈值 `src/lib/resume-parser.ts:25`）；`:63-68` 校验扩展名与 Content-Type 一致性（`resume-parser.ts:168-194`）；`:71` 校验文件头魔数 `%PDF-` / `PK\x03\x04` / 文本可打印率（`resume-parser.ts:196-211`）。`accept` 里的 `.doc` 会被 400 拒绝（`getResumeFormat` 不认 doc），与提示文案一致。 |
| U3 | 文件名 XSS / 路径穿越 | **通过** | 存储 key = `userId/randomUUID()-safeFileName(fileName)`，`safeFileName` 去掉路径分隔符并把非 `[A-Za-z0-9._-]` 替换（`src/lib/resume-storage.ts:13-20`）→ 无穿越；`file_name` 原样入库（`resume/route.ts:84`）但展示点全部 `esc()`/`textContent`（见 X2）→ 无 XSS。 |

## 2. 修复建议（可直接落地）

### 2.1 H1：安全头 + CSP（`next.config.ts:33-62`）

```ts
{
  key: 'Content-Security-Policy',
  value: [
    "default-src 'self'",
    "script-src 'self'",              // 需先把 index.html 的内联主题脚本外置
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",             // 工作台只调同源 /api/*
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
  ].join('; '),
},
{ key: 'X-Frame-Options', value: 'DENY' },
{ key: 'X-Content-Type-Options', value: 'nosniff' },
{ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
{ key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
```

**前置条件（别直接抄上线）**：`index.html:10-16` 有内联脚本设置 `data-theme`，`script-src 'self'` 会拦掉并造成首屏主题闪一下。解法：搬到 `/workspace/theme-boot.js` 用 `<script src>` 引入（推荐，`index.html:874` 已有同样外链方式），或临时给该脚本加 hash。同时补 `poweredByHeader: false`（H3）。

### 2.2 A1：给 `/workspace` 加服务端鉴权

`src/middleware.ts` 的 `matcher` 目前只有 admin（`src/middleware.ts:49-51`）。最小改动：

```ts
// matcher 追加 '/workspace'；WORKSPACE_SESSION_COOKIE 为占位名，见下方说明
if (pathname === '/workspace' || pathname.startsWith('/workspace/')) {
  if (!request.cookies.get(WORKSPACE_SESSION_COOKIE)?.value) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.search = '';
    return NextResponse.redirect(loginUrl);
  }
}
```

注意：Supabase 会话默认在 localStorage（`src/lib/supabase-browser.ts:21`），middleware 读不到。要么接受「HTML 放行 + 接口 401 兜底」并靠 `no-store` 控缓存（现状），要么把会话 cookie 化（改动面大）。**若选择保留现状，请在本文件 §3 登记为「已接受的风险」。**

### 2.3 A6：生产环境断言

部署脚本/CI 加硬断言：`NODE_ENV === 'production'` 且 `LOCAL_DEV_AUTH !== 'true'`，否则拒绝发布；并在 `src/lib/dev-auth.ts:10` 之外加一层「只允许本机来源」的兜底。

### 2.4 低风险项（可合并一次改）

- 删 `openPop`（`app.js:3992-4016`）与 `#pop` 死代码（`index.html:730`、`app.js:4345`）。
- `esc()` 补 `'`：`app.js:222` 替换表加 `"'": '&#39;'`。
- `openFm` 的 `title`/`toast` 已是 `textContent`，调用处（`app.js:3063`、`3080`、`3102`、`3110`）不要再 `esc()`；`value="..."` 走 `innerHTML` 的 `app.js:3051`、`3091` 保留 `esc()`。
- 演示身份文案（`index.html:386`）改「未登录」。
- `upRun()` 入口加 `size > 10*1024*1024` 与扩展名白名单（`app.js:3788-3795`）。

### 2.5 登录后回跳（顺带发现的非安全问题）

`bridge.js:134` 生成的 `?next=/workspace...` 登录页并不消费——`src/app/login/page.tsx:137`、`:149`、`:373` 全部硬编码 `/home`，`grep "searchParams.get('next')"` 只在 `src/app/auth/callback/page.tsx:93` 命中（那里有 `safeNext` 校验、拒绝 `//` 开头，**无开放重定向**）。结果：登录后落到 `/home` 而非工作台。建议登录页支持并校验 `next`（同样的 `/` 前缀 + 非 `//` 规则）。

## 3. 上线前必须修 / 可上线后修

### 上线前必须修（4 项）

| # | 项 | 位置 | 理由 |
| --- | --- | --- | --- |
| 1 | 补 CSP / X-Frame-Options / X-Content-Type-Options / Referrer-Policy / Permissions-Policy | `next.config.ts:33-62`（模板见 §2.1） | 唯一挡在「XSS → 偷 localStorage token」之间的防线，同时消掉点击劫持；成本极低。 |
| 2 | 确认生产 `NODE_ENV=production`（或 `LOCAL_DEV_AUTH=false`） | `src/lib/dev-auth.ts:10-14`、`src/lib/auth-server.ts:27-40` | dev build 下任何匿名请求都会被当成真实用户，可读简历/花积分。 |
| 3 | `/workspace` 服务端鉴权**或**书面接受「HTML 放行 + 接口 401」 | `src/middleware.ts:49-51`、`next.config.ts:24-29` | 现状匿名可拿到完整 shell 与演示身份；不改就登记为接受项。 |
| 4 | 删除 `openPop` 死代码（或补 `esc()`） | `app.js:3992-4016` | 现在不可利用，但它是唯一未转义的第三方字符串拼接，留着就是未来的存储型 XSS 引信。 |

### 可上线后修（6 项）

| # | 项 | 位置 |
| --- | --- | --- |
| 1 | `esc()` 补单引号 `'` → `&#39;` | `app.js:222` |
| 2 | 统一 `openFm`/`toast` 转义层，修掉 `&quot;` 双重转义（`value=` 两处保留 `esc`） | `app.js:3063`、`3080`、`3102`、`3110` |
| 3 | 关闭 `x-powered-by` | `next.config.ts` 加 `poweredByHeader: false` |
| 4 | 上传前端的 10MB + 扩展名预校验 | `app.js:3788-3795`（`upRun`） |
| 5 | 演示身份文案改「未登录」，去掉假登录态 | `index.html:386`、`app.js:3571` |
| 6 | 登录页消费 `next` 参数，登录后回到工作台 | `src/app/login/page.tsx:137`、`:149`、`:373` |

### 建议（长期）

- `app.js` 现有 63 行含 `innerHTML`/`insertAdjacentHTML`、4712 行手写模板拼接。既然 XSS 结论是「已全部转义」，**别再往这套字符串模板里加新功能**：新模块用 DOM API/`textContent`（新增的真实面试模块就是这么写的，可作范本），逐步收敛到「一个渲染函数 = 一个安全边界」。
- 加自动化护栏：CI 对 `public/workspace/app.js` 的 `innerHTML =` 做 reviewer 提示（或 ESLint 自定义规则），要求同一表达式内出现 `esc(`。
- 上线后 `curl -I https://<域名>/workspace` 复核 §2.1 的响应头与 H2 的 `Cache-Control` 是否覆盖无尾斜杠路径。

## 4. 审计覆盖清单

### 4.1 实际读过的文件

工作台静态页：

- `public/workspace/index.html`（878 行，全读）
- `public/workspace/bridge.js`（826 行，全读）
- `public/workspace/app.js`（4712 行，分段通读至尾，含审计中途新增的真实 AI 面试模块）

服务端 / 配置：

- `next.config.ts`（全读）
- `src/middleware.ts`（全读）
- `src/lib/auth-server.ts`（全读）
- `src/lib/dev-auth.ts`（全读）
- `src/lib/job-access.ts`（全读）
- `src/app/api/jobs/route.ts`（GET 240-320、POST 740-805）
- `src/app/api/resume/route.ts`（全读）
- `src/app/api/resume/[id]/route.ts`（grep 定位归属过滤 308-371）
- `src/app/api/favorites/route.ts`（全读）
- `src/app/api/credits/route.ts`（全读）
- `src/app/api/ai/optimize/route.ts`（POST 89-168 / 280-348，GET/PATCH/DELETE 350-465）
- `src/app/api/interview/chat/route.ts`（grep 鉴权与归属：358-359、423、528、1133、1165）
- `src/app/api/interview/summary/route.ts`（grep 鉴权与归属：45-67、175-186、317-319）
- `src/app/api/account/profile/route.ts`（grep 鉴权与 select）
- `src/lib/resume-parser.ts`（25、102-211 段）
- `src/lib/resume-storage.ts`（1-25 段）
- `src/lib/supabase-browser.ts`（1-70 段）
- `src/app/auth/callback/page.tsx`（85-104 段）
- `src/app/login/page.tsx`（grep `next` / `router.replace`）

### 4.2 grep 的关键字

| 关键字/正则 | 目的 |
| --- | --- |
| `innerHTML\|insertAdjacentHTML\|outerHTML\|document.write` | 找全部 HTML 注入 sink（app.js 63 行命中，逐条比对是否过 `esc`） |
| `function esc\|var esc\|const esc` | 确认转义函数实现与字符集（只此一处，`app.js:222`） |
| `\.url\|href=\|<a \|location\.href\|window\.open` | URL/协议注入与开放跳转 |
| `data-[a-z]+="'\+[a-z]` | 属性拼接里未转义的变量 |
| `='\+esc\(` | 是否存在单引号属性容器（`esc` 不转义 `'` 时的真风险面） |
| `openPop\|#pop\|data-f=` | 判断未转义的 `openPop` 是否可达（结论：死代码） |
| `eval\(\|new Function\|document\.write\|javascript:\|fetch\(` | 动态执行与网络出口（`fetch` 仅 `bridge.js:131`、`bridge.js:475` 两处） |
| `console\.\|debugger` | 日志泄露 |
| `user_id`（public/workspace） | 前端是否传 `user_id`（零命中） |
| `localStorage\|sessionStorage\|access_token\|token` | token 来源与落盘位置 |
| `Authorization\|Bearer\|getAuthContext\|unauthorizedResponse\|cookies` | 逐接口核「只认 Bearer」 |
| `requireJobAccess` | 定位岗位数据访问门槛 |
| `Content-Security-Policy\|X-Frame-Options\|Referrer-Policy\|X-Content-Type-Options\|Permissions-Policy\|Strict-Transport-Security`（全仓） | 安全头是否配置（`src/`、`next.config.ts` 零命中） |
| `MAX_RESUME_FILE_SIZE_BYTES\|isSupportedResumeFile\|hasSupportedResumeFileSignature\|sanitize\|fileName` | 上传校验与文件名处理 |
| `liorvix\.auth\.session` | 会话键在哪写入（`src/lib/supabase-browser.ts:21`） |
| `searchParams.get\('next'\)\|next=\|redirectTo` | 登录回跳与开放重定向 |
| `riRenderReport\|riMsg\|ssePost\|readSse\|interviewChat` | 新增 SSE 模块的渲染与鉴权面 |

### 4.3 本次**未**覆盖（明确声明）

- 未做动态验证：没起服务、没构造 payload、没在真实会话下重放请求，全部结论来自源码静态推理。
- 未审计工作台未调用的接口（`admin/*`、`billing/*`、`payments/*`、`#ai/match` 等）。
- 未审计 `style.css`（10 万字符）的 CSS 注入面；未审计依赖漏洞（建议另跑 `pnpm audit` / SBOM）。
- 未验证 CDN/WAF 是否会覆盖或剥离 `next.config.ts` 的响应头。

### 4.4 锚点表（文件继续变动时按特征串重定位）

| 结论 | 文件 | 特征串（grep） | 快照行号 |
| --- | --- | --- | --- |
| X1 | app.js | `function jobHTML` / `factsHTML` / `data-save=` | 578 / 603 / 650 |
| X2 | app.js | `esc(it.name)`（renderRes 内） | 2909 |
| X3 | app.js | `setMail.textContent` | 3571 |
| X4 | app.js | `esc(who)`（renderPoints 内） | 745 |
| X5 | app.js | `function cvLineRight` / `esc(c.label)` | 1831 / 1836 |
| X7 | app.js | `function riRenderReport` | 2733 |
| X9 | app.js | `function openPop` / `data-opt=` | 3994 / 4001 |
| X10 | app.js | `function esc(s)` | 222 |
| X11 | app.js | `title:'删除文件夹「'+esc` / `toast('已删除「'+esc` | 3063 / 3110 |
| A2 | bridge.js | `status === 401`（api 内，第一处） | 133 |
| A3 | bridge.js | `function ssePost` / `status === 401`（第二处） | 470 / 482 |
| A4 | bridge.js | `function token()` / `SESSION_KEY` | 112 / 9 |
| A5 | bridge.js | `Promise.all(` / `function loadApp` | 773 / 761 |
| A6 | dev-auth.ts | `isLocalDevAuthEnabled` | 10 |
| S2 | index.html | `lee@liorvix.com` | 87 / 386 |
| H1 | next.config.ts | `async headers()` | 33 |
| U1 | app.js | `function upRun` / `upFile` change | 3788 / 3922 |
