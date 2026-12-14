# Liorvix 全栈架构与重构规格书（P1–P4 地基文档）

> **文档定位**：[MASTER-PLAN.md](MASTER-PLAN.md) 的领域细则层（只管落地排期与技术规范，目标与优先级以总纲为准）。  
> **生效日期**：2026-12-11  
> **覆盖范围**：登录注册与权限矩阵（P1）、双仓代理与 WS/Admin 拓扑（P2）、五大核心模块与后台 API 契约（P3）、全站统一 Design System 与信息架构（P4）。

---

## §1 权限与认证总规范（P1）

### 1.1 现状根因（为什么此前完全混乱）

通过代码审计确认，认证与权限混乱由以下 5 个具体代码缺陷叠加造成：

1. **后端开发态自动登录兜底分裂真相源**：[src/lib/auth-server.ts](../src/lib/auth-server.ts) 的 `getAuthContext()` 在 `NODE_ENV !== 'production'` 且 `LOCAL_DEV_AUTH !== 'false'` 时，即使请求**未带任何 Bearer Token**（`!accessToken`），也会静默返回 `local-dev@localhost`（`resolveLocalDevUserId` 甚至会复用库里已有已确认简历的 `user_id`）；而 [src/app/api/auth/me/route.ts](../src/app/api/auth/me/route.ts) 刻意不走该兜底。导致同一个浏览器在未登录状态下，`/api/auth/me` 返回未登录，但 `/api/resume`、`/api/ai/match`、`/api/ai/optimize` 等却按“已登录”放行。
2. **前端登录态未以服务端为单一真相源**：[liorvix-web/bridge.js](../liorvix-web/bridge.js) 中 `isSignedIn()` 写成 `authMe.authenticated || Boolean(readSession())`——本地残留过期 `liorvix.auth.session.v1` 时仍被前端当作已登录；[liorvix-web/js/state.js](../liorvix-web/js/state.js) 在 `window.LXR` 尚未就绪时默认返回非访客。
3. **登录入口与 401 处理互相打架**：工作台就地弹窗 [liorvix-web/js/auth-modal.js](../liorvix-web/js/auth-modal.js)（开启验证码时跳 `/login?mode=otp`）、独立登录页 [liorvix-web/login.html](../liorvix-web/login.html) 与旧 Next.js 登录页 [src/app/login/login-client.tsx](../src/app/login/login-client.tsx) 并存；`bridge.js` 收到 `401` 直接整页 `location.href = loginUrl()`，与工作台弹窗拦截冲突。
4. **前端路由级守卫缺失**：[liorvix-web/js/ui.js](../liorvix-web/js/ui.js) 的 `go(v)` 与首屏 hash 解析对 `#resume`、`#match`、`#ats`、`#mock`、`#pts`、`#me` 无统一登录拦截，访客可直接切入受保护视图。
5. **个人缓存无用户隔离**：`lrx_app_res`、`lrx_app_rescur`、`lrx_app_saved`、`lrx_app_ats`、`lrx_app_mock`、`lrx_app_opt`、`lrx_app_atsreal`、`lrx_app_me`、`lrx_app_matchcards` 缺少 `userId` 隔离，退出或切换账号后易串数据。
6. **访客岗位开放口径与接口门禁未对齐**：总纲决策 D2 允许访客浏览前 20 条真实岗位（按 IP 限流），但当前 `GET /api/jobs`、[src/app/api/jobs/facets/route.ts](../src/app/api/jobs/facets/route.ts)、[src/app/api/jobs/filters/route.ts](../src/app/api/jobs/filters/route.ts) 均无条件调用 [src/lib/job-access.ts](../src/lib/job-access.ts) 的 `requireJobAccess()`（匿名返回 401）；仅 `GET /api/jobs/[id]` 等少数详情端点通过 `PUBLIC_JOB_DETAIL` 放行匿名限流读取。关闭 `LOCAL_DEV_AUTH` 后必须同步落盘 D2 访客 20 条边界，否则访客首页与工作台岗位流会直接 401。

---

### 1.2 四级角色权限矩阵

| 角色 | 服务端与前端唯一判定源 | 允许访问的页面与能力 | 拦截与引导策略 |
| --- | --- | --- | --- |
| **1. 未登录访客（Guest）** | `/api/auth/me` 返回 `authenticated: false` | `/`（`home.html`）、`/app#jobs` **前 20 条真实岗位**浏览与基础筛选、前 20 条对应的岗位详情只读（按 IP 限流）、`/login` | ① 翻第 21 条起 / 点击收藏 / 发起 AI 选岗 / 进入 `#resume` `#match` `#ats` `#mock` `#pts` `#me` → **统一弹出 `#authMask`（写入 `pendingAction`，登录后自动续跑）**；<br>② 直达受保护 hash 时停留在友好引导态或弹窗，禁止直接整页跳走丢失上下文 |
| **2. 已登录 · 未确认简历** | `authenticated: true` 且无 `segmentation_confirmed = true` 的简历 | 全部岗位浏览与筛选、收藏、个人中心、简历上传/重解析/分层确认、积分余额查看 | 触发 AI 选岗 / ATS 优化 / AI Mock → 前端前置拦截并展示清晰引导卡（一键跳转 `#resume` 上传或完成分层确认），**禁止直接请求后端裸抛 `409`** |
| **3. 已登录 · 完整用户** | `authenticated: true` 且已选定并确认主简历 | 简历中心 → AI 选岗 → ATS 简历优化 → 全真视听 AI Mock 面试 → 历史报告与真实度反馈 全链路 | 积分不足统一走 `402` 提示引导；Token 失效（`401`）自动清本地会话并弹 `#authMask` 续跑 |
| **4. 管理员（Admin）** | 独立 `ADMIN_SESSION_COOKIE`（`liorvix_admin_session`）与 RBAC 角色（`super_admin` / `content_admin` / `support_admin`） | `/admin/*` 全部后台页面与 `/api/admin/*`（按 `ADMIN_PERMISSIONS` 校验） | `/admin/*` 未登录由 [src/middleware.ts](../src/middleware.ts) 302 到 `/admin/login`；`/api/admin/*` 未登录返回 `401 ADMIN_UNAUTHORIZED`；与普通用户 Bearer token **严格隔离、互不继承** |

---

### 1.3 认证入口收敛与 Token / 缓存铁律

1. **认证入口收敛**：
   - **工作台内（默认拦截体验）**：`#authMask`（[liorvix-web/js/auth-modal.js](../liorvix-web/js/auth-modal.js)）承载 **邮箱验证码（OTP，新邮箱自动建号 `shouldCreateUser: true`）+ Google/GitHub OAuth**，并负责 `pendingAction` 动作续跑。
   - **完整独立页（`/login`）**：[liorvix-web/login.html](../liorvix-web/login.html) 承载 **密码登录 / 密码注册（含 ALTCHA 人机校验）/ 邮箱 OTP / 找回重置密码 / Google & GitHub OAuth**，并按站内相对路径 `next` 安全回跳。
   - **旧 Next.js 登录页（`src/app/login`）**：切流前保留必要兼容（如回跳同域 `/login`），避免用户与新前端两套登录页分裂。
2. **后端 `LOCAL_DEV_AUTH` 铁律（Stage 1 `S1-1` 落地）**：
   - 改为**默认关闭**。`getAuthContext()` 仅在 `NODE_ENV !== 'production' && LOCAL_DEV_AUTH === 'true'` **且** 请求显式携带 `x-liorvix-dev-auth: local`（或显式 `Bearer local-dev`）时才允许 dev 用户，**彻底移除 `!accessToken` 静默兜底**。
3. **前端单一真相源与多账号缓存隔离（Stage 1 `S1-2` / `S1-3` 落地）**：
   - `bridge.js` 所有环境（包括 `localhost` / `127.0.0.1`）统一按有效 session 发送 `Authorization: Bearer <access_token>`。
   - `isSignedIn()` 严格以 `window.LXR.authMe.authenticated === true` 为唯一真相源；当 `/api/auth/me` 返回 `authenticated: false` 时，立即清掉过期的 `liorvix.auth.session.v1` 并重置前端内存用户态。
   - 个人 `localStorage` 键（`lrx_app_res`、`lrx_app_rescur`、`lrx_app_saved`、`lrx_app_ats`、`lrx_app_mock`、`lrx_app_opt`、`lrx_app_atsreal`、`lrx_app_me`、`lrx_app_matchcards`）统一按 `userId` 命名空间隔离（或仅作当前登录态缓存），在 `signOut()` 或账号变更时全量清理。
   - 统一错误信封处理：`401`（`AUTH_REQUIRED`）清本地过期会话并弹 `#authMask`；`402` 展示积分不足；`409` 按阶段提示确认简历或刷新冲突版本；`429` 读取 `Retry-After` 倒计时；`503/504` 提供重试操作。

---

### 1.4 全量 `/api/*` 鉴权审计表（基于当前代码逐路由核查）

| 权限级别 | 路由分组 | 现状核查与 Stage 1 (`S1-1`) 收口要求 |
| --- | --- | --- |
| **PUBLIC（明确公开）** | `/api/health`、`/api/auth/config`、`/api/auth/captcha`、`/api/auth/login`、`/api/auth/register`、`/api/auth/otp`、`/api/auth/otp/verify`、`/api/auth/reset`、`/api/auth/resend`、`/api/auth/signup/verify`、`/api/company-logo`、`/api/billing/plans`、`/api/credits/prices`、`/api/interview/jobs` | 保持公开；登录注册类接口继续受限流与 ALTCHA 保护。 |
| **PUBLIC（第三方回调/状态）** | `/api/payments/alipay/*`、`/api/payments/wechat/notify`、`/api/payments/handoff/redeem`、`/api/payments/session/status`、`/api/payments/session/cancel` | 保持回调验签/兑换码校验机制不变。 |
| **GUEST-LIMITED（访客限流窗口，D2）** | `GET /api/jobs`、`GET /api/jobs/facets`、`GET /api/jobs/filters`、`GET /api/jobs/stats`、`GET /api/jobs/companies`、`GET /api/jobs/[id]`、`GET /api/jobs/[id]/similar`、`GET /api/jobs/[id]/open`、`POST /api/jobs/[id]/verify` | **Stage 1 必须对齐**：登录用户/管理员全量放行；未登录访客按 IP 限流放行筛选词表与**前 20 条**岗位列表及对应详情（`offset >= 20` 或超限返回 `401 AUTH_REQUIRED` / `429`），关闭 `LOCAL_DEV_AUTH` 后访客浏览不断链。 |
| **USER（强制 Bearer Token）** | `/api/auth/me`（只读 Bearer，绝不自动登录）、`/api/account/*`、`/api/onboarding`、`/api/beta/entitlement`、`/api/credits`、`/api/billing/orders*`、`/api/payments/handoff`、`/api/favorites`、`/api/resume`、`/api/resume/active`、`/api/resume/reparse`、`/api/resume/extract-fields`、`PATCH/DELETE /api/resume/[id]`（支持用户本人与管理员权限分支）、`/api/ai/*`、`/api/optimize/job-options`、`POST /api/jobs/search-jd`、`/api/interview/*`（除 `jobs`）、`/api/dashboard*`、`/api/applications*`、`/api/application/*`、`/api/application-profile*`、`/api/apply/*`、`/api/field-mappings`、`/api/networking/*`、`/api/personality/assessment` | 全部强制 `getAuthContext(request)`，无有效 Bearer Token 一律返回 `401 { error: 'Sign in required', code: 'AUTH_REQUIRED' }`。 |
| **ADMIN（管理员 Cookie + RBAC）** | 全部 `/api/admin/*`（除公开登录端点 `/api/admin/auth` `GET`、`/api/admin/auth/challenge`、`/api/admin/auth/otp`、`/api/admin/auth/otp/verify`、`POST /api/admin/password`）、`POST/PUT/DELETE /api/jobs`、`PUT/DELETE /api/jobs/[id]`、`/api/jobs/batch`、`/api/jobs/submit`、`/api/jobs/sync-*`、`/api/jobs/fetch-descriptions`、`/api/jobs/generate-*`、`/api/jobs/check-sponsor`、`/api/configs`、`POST /api/upload`、`POST /api/fetch-url`、`PATCH /api/company-dna` | 由 `src/middleware.ts` + 路由内 `requireAdminPermission` 双重门禁保护。 |
| **⚠️ 审计发现的漏洞（必须在 `S1-1` 修复）** | `POST /api/upload/logo` | 当前无任何鉴权校验（任何匿名请求均可调用），必须在 `S1-1` 改为 `requireAdminPermission`（或仅管理员/登录态受控调用）。另 `GET /api/analytics` 已退役返回 `410` 并校验管理员。 |

---

## §2 双仓与代理拓扑设计（P2）

### 2.1 唯一同源网络拓扑（本地 `:5300` / 生产 Nginx）

所有用户端与管理后台流量均通过单一域名/端口对外暴露（本地 `http://127.0.0.1:5300`，生产 `https://liorvix.com`），由 `liorvix-web/server.mjs`（或生产 Nginx）按路径分发，彻底消除跨域 Cookie 与 LocalStorage 隔离问题：

| 路径前缀 | 处理目标 | 协议与传输要求 | 负责服务 |
| --- | --- | --- | --- |
| `/`、`/app`、`/login`、`/about`（302 `/#about-us`）、`/assets/**`、`/js/**`、`/*.css`、`/*.js` | `liorvix-web` 静态白名单 | HTTP `GET/HEAD`，代码/HTML `Cache-Control: no-store`，静态资源缓存 | `liorvix-web/server.mjs` |
| `/api/*` | 根仓后端 API | HTTP 透传；SSE 接口（`/api/ai/match`、`/api/interview/chat`）请求头强制 `accept-encoding: identity` 且**禁止响应缓冲** | `src/app/api/**` |
| `/auth/callback`、`/auth/callback/*` | 根仓 OAuth/邮件回跳页 | HTTP 透传，写回同域 `localStorage` | `src/app/auth/callback` |
| `/admin`、`/admin/*` | **根仓重构后管理后台（方案 A）** | HTTP 全方法透传；**严格透传 `Cookie` 与 `Set-Cookie`**（`liorvix_admin_session` HttpOnly Cookie） | `src/app/admin/**` + `src/middleware.ts` |
| `/_next/*` | 根仓 Next.js 静态产物 | `GET/HEAD`（供 `/admin/*` 与 `/auth/callback` 加载 JS/CSS），支持生产合理超时 | 根仓 Next.js |
| `/ws/interview/asr`、`/ws/interview/tts` | **根仓自定义服务 WebSocket** | **`server.on('upgrade')` 透明双向代理**（HTTP/1.1 `101 Switching Protocols`，长连接保活）；鉴权只带短期一次性 `ticket` | `src/server.ts`（必须 `pnpm dev` / `node dist/server.js` 启动） |
| `/vad/*` | 根仓 `public/vad/*` | `GET/HEAD`，提供 Silero v5 ONNX 模型与 WASM 文件（同源可加载） | 根仓 `public/vad/` |

> **关键运维约束**：根仓不能仅用普通 `next dev` / `next start` 启动，必须使用加载了 `src/server.ts` 的 `pnpm dev` / `pnpm start`（`dist/server.js`），否则 `/ws/interview/asr` 和 `/ws/interview/tts` 的 `upgrade` 握手不会生效。

---

## §3 五大模块与管理后台 API 契约核对表（P3）

> 以下全部接口、路径、关键字段与状态机均直接核对自根仓 `src/app/api/**/route.ts` 源码，禁止前端自行编造字段。

### 3.1 认证模块
- **状态真相源**：`GET /api/auth/me` → `{ authenticated, user: { id, email, displayName, avatarUrl, preferredRegion } | null, hasResume, onboardingCompleted }`（不走 `local-dev` 兜底）。
- **认证配置与人机验证**：`GET /api/auth/config`、`GET/POST /api/auth/captcha`（ALTCHA）。
- **无密码 OTP（支持自动建号）**：`POST /api/auth/otp`、`POST /api/auth/otp/verify`。
- **密码体系**：`POST /api/auth/login`、`POST /api/auth/register`、`POST /api/auth/signup/verify`、`POST /api/auth/reset`、`POST /api/auth/resend`。
- **引导与资料**：`GET /api/onboarding`、`GET/PATCH /api/account/profile`、`POST /api/account/avatar`。

### 3.2 简历上传、解析与分层确认
- **列表与上传**：`GET /api/resume`、`POST /api/resume`（支持 PDF/DOCX/TXT，≤10MB，签名校验 + 扣减/校验 `resume_parse` 积分，异步写入后台解析队列）。
- **状态机**：`uploaded (queued)` → `parsing` → `extracting_profile` → `deriving_segmentation` → `needs_confirmation` → `confirmed`（异常为 `failed`，可触发重试）。
- **分层确认与画像修正**：`PATCH /api/resume/[id]`，入参 `{ overrides?, profile?: { intention }, confirm?: boolean, targetRole? }`。
  - `overrides.careerStage`: `'junior' | 'senior' | 'experienced' | 'returning_intern'`
  - `overrides.schoolTier`: `1 | 2 | 3`
  - `overrides.majorMatch`: `'aligned' | 'related' | 'unrelated'`
  - `overrides.regions`: `('us' | 'uk' | 'sg' | 'cn_t1' | 'cn_t2')[]`
  - 当 `confirm: true` 时置 `segmentation_confirmed = true`，解锁下游 AI 选岗 / ATS / Mock（此前未确认时下游返回 `409`）。
- **主简历与重解析**：`GET/PATCH /api/resume/active`（切换 `profiles.active_resume_id`）、`POST /api/resume/reparse`（重新执行后台解析）、`POST /api/resume/extract-fields`、`DELETE /api/resume/[id]`。

### 3.3 AI 选岗
- **历史恢复与匹配执行**：`GET /api/ai/match` / `POST /api/ai/match`（`stream: true` SSE 流式返回候选、六维评分与解释；支持带 `jobIds[]` 批量重评 2–8 个岗位，以及自动恢复最近一次付费 `match_summary` 避免刷新重复扣费）。
- **单岗 / 补全解释**：`POST /api/ai/match/explain`。
- **反馈纠偏闭环**：`GET/POST/DELETE /api/ai/match/feedback`，`feedback` 枚举为 `'interested' | 'not_interested' | 'inaccurate'`，绑定 `resumeId` 与 `jobId`。

### 3.4 ATS 简历优化
- **多源 JD 上下文**：
  - `GET /api/optimize/job-options` → `{ favorites, applications }`（获取用户已收藏/已投递的有效在招岗位）；
  - `POST /api/jobs/search-jd` → 支持 `{ jobId }` 或 `{ company, position, region? }` 检索站内 JD；
  - `POST /api/ai/optimize` 本身同时支持 `{ resumeId, jobId }` 与手动粘贴 `{ resumeId, targetPosition, targetCompany?, targetRegion?, jdContent, suggestions? }`。
- **优化生成、版本管理与逐条保存**：
  - `POST /api/ai/optimize`：生成结构化 `original_data` + `optimized_data` + `change_items[]`（含 `id, section, title, before, after, rationale`）并落库版本 ID；
  - `GET /api/ai/optimize`：读取当前用户的历史优化版本列表/详情；
  - `PATCH /api/ai/optimize`：保存逐条采纳/跳过后的 `reviewed_content` 与变更状态；
  - `DELETE /api/ai/optimize`：删除指定优化版本。
- **同口径评分对比**：`POST /api/ai/optimize/score`（入参 `{ optimizationId }`），使用完全相同的六维度（`ats, keywords, experience, evidence, region, profile_fit`）同时评估优化前后版本，返回对比分、摘要与关键变化。

### 3.5 全真视听 AI Mock 面试
- **建场上下文**：
  - 公共岗位目录：`GET /api/interview/jobs`（`?company=...` 拉取该公司在招岗列表）；
  - 个人收藏岗位：`GET /api/interview/favorites`；
  - 企业面试基因预览：`GET /api/company-dna?name=...`（只读预览，不触发生成计费）；
  - ⚠️ **后端约束核对结果**：当前 `POST /api/interview/chat` 开场强制校验 `jobId`（缺失返回 `400 JOB_REQUIRED`）和已确认 `resumeId`（`409`）。若 Stage 5 需支持“自由粘贴自定义 JD 发起面试”，需在 Stage 5 (`S5-2`/`S5-3`) 决定是仅限目录/收藏选岗，还是给 `/api/interview/chat` 增开受控自定义 JD 模式。
- **实时语音与多模态通道**（对齐 [docs/interview-realtime-architecture.md](interview-realtime-architecture.md)）：
  - 票据签发：`POST /api/interview/realtime-ticket`（`capability: 'asr' | 'tts'`，绑定进行中 `sessionId`，60s 有效期）；
  - 实时 ASR：`WS /ws/interview/asr`（前端麦克风克隆音轨 + Silero v5 VAD `positive=0.60, negative=0.45, redemption=1800ms, minSpeech=420ms` → PCM16 16kHz 单声道）；HTTP 降级兜底：`POST /api/interview/asr`；
  - 实时 TTS：`WS /ws/interview/tts`（Cartesia 实时 PCM 流，支持 `requestId` 与 `cancel` 打断播报）；HTTP 降级兜底：`POST /api/interview/tts`。
- **对话编排与状态机**：
  - `POST /api/interview/turn-plan`（生成并签名本轮追问计划 `turnPlan` + `turnPlanToken`）；
  - `POST /api/interview/chat`（SSE 事件含 `eventId / requestId / revision`，事件类型 `session.ready / turn.started / interviewer.delta / turn.completed / round.ended / session.completed / error`；支持 `mode: 'single' | 'gauntlet'` 与 `totalRounds: 1..4`；`inputSource: 'asr' | 'asr_fallback' | 'typed' | 'system'`）。
- **报告、历史回看与真实度闭环**：
  - `POST /api/interview/summary`：生成多维雷达评分、评级、逐题复盘与行动计划；
  - `GET /api/dashboard` & `GET /api/dashboard/interviews/[id]`：历史完成面试列表与完整报告详情回看；
  - `POST /api/interview/feedback`：提交 `realismScore (1–10)` + `feedbackText`；`< 6` 分自动入 `pending_review` 流转后台基因审查，`>= 6` 分记为 `high_quality`。

### 3.6 管理后台 API 契约（37 个 `/api/admin/*` 接口按 6 域归类）

| 后台分组 | 对应 `/api/admin/*` 接口 | 权限要求 |
| --- | --- | --- |
| **认证与权限** | `GET/POST /api/admin/auth`、`GET /api/admin/auth/challenge`、`POST /api/admin/auth/otp`、`POST /api/admin/auth/otp/verify`、`GET/POST/PUT/DELETE /api/admin/password` | 独立管理员会话 + OTP/密码 |
| **总览与健康** | `GET /api/admin/analytics`、`GET /api/admin/service-health` | `dashboard.read` |
| **学员与简历** | `GET /api/admin/students`、`GET/DELETE /api/admin/students/[id]`、`GET /api/admin/students/[id]/interviews`、`GET /api/admin/resumes`、`GET /api/admin/applications`、`GET/POST /api/admin/beta-entitlements` | `users.read` / `users.write` |
| **岗位与同步治理** | `GET/POST/DELETE /api/jobs` 等写接口 + `GET /api/admin/job-sources`、`GET /api/admin/job-rotation`、`GET/POST /api/admin/job-sync-dashboard`、`GET /api/admin/job-sync-dashboard/[company]`、`POST /api/admin/job-sync-dashboard/actions`、`GET/PATCH /api/admin/job-sync-failures`、`GET/PATCH/DELETE /api/admin/job-submissions`、`GET /api/admin/job-field-quality`、`GET/POST/DELETE /api/admin/company-config`、`GET/POST/DELETE /api/admin/company-logos`、`POST /api/upload/logo`（S1-1 补鉴权） | `jobs.read` / `jobs.write` |
| **面试基因与反馈** | `GET/POST /api/admin/dna/versions`、`GET /api/admin/dna-feedback`、`GET/PATCH /api/admin/dna-feedback/[id]`、`PATCH /api/company-dna` | `dna.read` / `dna.publish` |
| **AI 用量与财务积分** | `GET /api/admin/ai-usage`、`GET /api/admin/ai-usage/students`、`GET /api/admin/ai-usage/export`、`GET /api/admin/prefill-quality`、`GET/POST/PATCH /api/admin/ai-prices`、`GET/POST/PATCH /api/admin/credits`、`GET/POST /api/admin/billing`、`POST /api/admin/billing/reconcile` | `dashboard.read` / `users.read` / `billing.read` |
| **系统配置与审计** | `GET /api/admin/configs`（及 `/api/configs`）、`GET/POST/PATCH/DELETE /api/admin/accounts`、`GET /api/admin/audit-logs` | `config.write` / `roles.write` |

---

## §4 统一设计系统（Design System）与信息架构（IA）（P4）

### 4.1 跨仓统一视觉 Token（用户端 + 管理后台一致）

以 [liorvix-web/style.css](../liorvix-web/style.css) 已验证的亮/暗双主题 Token 为全站唯一视觉母版，重构管理后台（`src/app/admin/*`）时将其映射到 `globals.css` 的后台专属作用域（`[data-admin-shell]`），消灭两套审美割裂：

| 语义角色 | 浅色模式（Light） | 深色模式（Dark） | 使用约束 |
| --- | --- | --- | --- |
| **画布底色 (`--paper`)** | `#F3F2ED`（暖米白） | `#090C0F`（石墨夜） | 页面主背景，严禁使用纯 `#FFFFFF` 铺满整屏 |
| **卡片容器 (`--sur`)** | `#FFFFFF`（纯白） | `#111519`（深碳灰） | 卡片、抽屉、弹窗容器 |
| **次级表面 (`--sur-2` / `--sur-3`)** | `#FAF9F6` / `#F0EFEA` | `#0D1114` / `#161B20` | 表格表头、筛选栏、对比面板底色 |
| **主墨色 (`--ink`)** | `#001D21`（深墨青） | `#ECEDE9`（柔白） | 正文与标题（对比度 ≥ 7:1） |
| **次级文字 (`--muted`)** | `#565D5C` | `#B6BDB8` | 辅助说明、元数据（对比度 ≥ 4.5:1） |
| **品牌强调 (`--lime`)** | `#E4F222`（高能青柠） | `#E4F222`（搭 `--on-lime: #0B1410`） | 仅用于唯一主行动 CTA（如「开始匹配」「提交确认」「开始面试」）与激活亮点，克制使用 |
| **边线 (`--line` / `--line-soft`)** | `rgba(0,29,33,.10)` / `.06` | `rgba(255,255,255,.12)` / `.07` | 1px 克制分割，取代重阴影 |
| **字体与圆角** | `Geist` + `Chivo Mono`；卡片 `18px` / 控件 `10px` | 同左 | 数字/分数/耗时/金额统一走 `Chivo Mono` 等宽对齐 |

> **前端模块化硬约束（总纲 §5.4）**：`liorvix-web/js/*.js` 任何模块**单文件严格 ≤ 400 行**；重复杂视图必须拆分为容器编排、纯渲染、状态/工具子模块；每个视图必须通过桌面 `1440×900` 与移动 `390×844`（亮/暗双主题）零横向溢出验证。

---

### 4.2 用户端四大核心工作区重构结构（`liorvix-web`）

1. **简历中心（`#v-resume`）**：
   - **顶部动作区**：拖拽上传区 + 实时阶段进度条（上传 → 文本提取 → 画像抽取 → 分层推导 → 待确认 / 失败可重试）+ 主简历切换角标。
   - **分层画像确认面板（核心破局点）**：解析完成后即刻弹出/展开，清晰展示 AI 推导的「求职阶段 / 院校背景 / 目标地区 / 专业匹配 / 求职意向」，支持逐项修正并一键「确认画像（解锁选岗与优化）」。
   - **简历资产列表与完整预览抽屉**：按文件/优化版分类，点击「预览」展示完整的服务端结构化画像（教育、工作/实习经历要点、项目、技能、求职意向），支持重解析、设为主简历与删除。
2. **AI 选岗工作区（`#v-match`）**：
   - **三步闭环流**：① 选定已确认主简历（未确认时直达引导卡） → ② 自动带出画像条件 Chips（地区/方向/用工类型/Sponsor/数量）→ ③ SSE 流式输出匹配结果。
   - **状态持久化与纠偏**：进入视图自动恢复最近一次付费 `match_summary`；每张结果卡展示六维分柱状图、原文证据、缺口提示、`blocked` 原因；提供「感兴趣 / 不感兴趣 / 不准」纠偏按钮、勾选 2–8 个岗位批量重评、以及一键流转「去 ATS 优化」或「去 AI Mock」。
3. **ATS 简历优化工作区（`#v-ats`）**：
   - **顶部上下文选择条**：选择简历 + 选择 JD（已收藏/已投递岗位下拉、全库搜索 JD、手动粘贴外部 JD），支持从岗位详情一键带入。
   - **左右分栏 Diff 工作区**（桌面左右双栏 / 移动端上下对照）：左栏原简历段落定位、右栏 AI 改写与关键词命中，逐条显示改写理由与「采纳 / 跳过」开关，并固定提示「只润色对齐，绝不编造经历」。
   - **闭环能力**：顶部实时阶段进度与取消按钮（`AbortController`）；优化前后同口径六维对比评分卡（`/api/ai/optimize/score`）；左侧/抽屉服务端历史版本列表（支持刷新/跨设备回看）；导出菜单（打印 PDF / 下载 Markdown / 复制纯文本）；未保存更改离开确认拦截。
4. **全真视听 AI Mock 面试间（`#v-mock`）**：
   - **阶段 ① · 备场与设备预检台**：选主简历 + 选公司/岗位（来自目录或收藏）+ 预览企业面试基因摘要 + 选择模式（单轮快速 / 多轮 Gauntlet 1–4 轮、面试语言、考察重点）+ 强制麦克风权限与音量条检测 + 可选本地摄像头画中画预检（无设备/拒权时明确报错阻断并提供诊断，不静默回退假文字）。
   - **阶段 ② · 全真视听面试间（全屏沉浸态）**：
     - 中央主舞台：面试官头像/人格角色与实时声波状态（倾听中 / 思考中 / 播报中）+ 多轮 Gauntlet 轮次进度指示；
     - 画中画：本地摄像头预览（仅本地渲染，不上传视频流）；
     - 实时字幕流：绑定音频播放进度的面试官双语字幕 + Silero v5 VAD + 实时 ASR 候选人草稿预览（80ms 节流）；
     - 底部极简控制栏：作答窗口显示实时采集状态；面试官播报时提供唯一主动作「打断并作答（cancel TTS）」；提供「结束面试生成报告」；若 WS 不可用自动平滑切换 HTTP `/api/interview/asr` & `/api/interview/tts` 并明确提示。
   - **阶段 ③ · 多维报告 + 历史回看 + 真实度反馈**：六维能力雷达图 + 评级总评 + 逐题问答回放与改进建议 + 行动计划 + 1–10 分「面试真实度反馈」提交表单（低分进后台审查）+ 左侧历史面试列表随时回看（`/api/dashboard/interviews/[id]`）。

---

### 4.3 管理后台整体重构信息架构（方案 A：`src/app/admin/*`）

将当前平铺杂乱的 15 个菜单项重构收敛为 **6 大清晰分组**（复用现有 [src/components/admin-shell.tsx](../src/components/admin-shell.tsx) SSR 权限注入机制与 37 个 `/api/admin/*` 接口，彻底重写布局与页面组件 UI）：

| 一级分组 | 收敛后页面路由 | 整合/替代的原分散入口 | 核心运营能力 |
| --- | --- | --- | --- |
| **1. 运营总览** | `/admin`、`/admin/health` | `/admin`、`/admin/health` | 核心指标看板（用户/简历/岗位/AI/收入）、外部服务与 Worker 健康状态、延迟与错误率监控 |
| **2. 学员与简历** | `/admin/students`、`/admin/students/[id]` | 整合 `students` + `resumes` + `applications` + `beta-entitlements` | 学员检索、档案详情、名下简历与解析状态、历史面试回看、内测白名单授权与账号清理 |
| **3. 岗位与采集** | `/admin/jobs`、`/admin/jobs/sync`、`/admin/quality` | 整合 `jobs` + `jobs/review` + `jobs/sync` + `job-sync-dashboard` + `job-rotation` + `quality` | 在招岗位检索与上下架审核、各公司同步健康大盘、失败任务重试、字段覆盖质量与公司 Logo/配置维护 |
| **4. 面试基因与反馈** | `/admin/dna` | 整合 `dna` + `dna-review` | 企业面试基因库版本管理与编辑发布（`version + 1`）、低真实度用户反馈（`<6` 分 `pending_review`）双栏对照审查与一键调优 |
| **5. AI 用量与财务** | `/admin/usage`、`/admin/credits`、`/admin/billing` | `usage`、`credits`、`billing` | 模型调用量/Token/成本趋势与 CSV 导出、AI 单价配置、学员积分流水与人工调账、支付订单查询与对账 |
| **6. 系统与安全** | `/admin/settings`、`/admin/accounts`、`/admin/audit` | `settings`、`accounts`、`audit` | 全局运行时开关配置、管理员账号与 RBAC 角色管理、管理员操作审计日志追溯 |
