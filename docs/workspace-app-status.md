# 工作台独立站 `workspace-app/` 状态页

> **类型**：B 手册（状态页，随交付更新）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md) §4.1 W3「前端入口」
> **失效日期**：2027-01-31（季度结束归档）
> **校准**：2026-12-07 · 代码基线 `9b0ccdb`（含 AI 选岗视图；工作区另有未提交改动，见 §2 备注）

一句话：**新前端已经不是旧站里的一个目录，而是一个独立项目。** 它自己服务静态文件，
把 `/api/*`、`/login*`、`/_next/*` 反代给旧 Next 站；旧站只留 API 与老页面，
生产用**同域反代**把两条线拼在一个域名下。

> **路径约定（重要）**
>
> - 现役入口：`workspace-app/` → <http://127.0.0.1:5300/>（生产：`https://<新域>/`）
> - **已废弃**：`public/workspace/` 与 `/workspace/` 路径、`next.config.ts` 的 `/workspace` rewrite。
>   它们只作为历史出现在 `docs/workspace-*-audit.md`、`docs/new-frontend-port-plan.md` §1/附录 A
>   等迁移前快照里；照那些路径去访问会 404。

---

## 1. 架构（文字版）

```text
                         ┌──────────────── 浏览器（同域 https://<新域>/）────────────────┐
                         │                                                              │
                         │  /                  → 工作台静态页（index.html + app.js …）      │
                         │  /api/*             → 旧站 API（JSON / SSE）                   │
                         │  /login* /_next/*   → 旧站登录页及其构建产物                    │
                         └──────────────────────────────┬───────────────────────────────┘
                                                        │
                                        ┌───────────────▼────────────────┐
                                        │ nginx（生产，同域反代）          │
                                        │  /  /assets  → 127.0.0.1:5300  │
                                        │  /api /login /_next → :5000    │
                                        └───────┬───────────────┬────────┘
                                                │               │
                    ┌───────────────────────────▼──┐   ┌────────▼─────────────────────┐
                    │ workspace-app（零依赖 Node）  │   │ 旧 Next 站（liorvix.service）  │
                    │ node server.mjs · 默认 :5300 │   │ :5000（本地 dev :5200）        │
                    │ · 白名单静态（no-store）      │   │ · /api/* 127 个接口           │
                    │ · 自带 /api /login /_next 反代│   │ · /login、老页面、/admin       │
                    │ · 统一安全头                  │   │ · Supabase / 支付 / 采集       │
                    └──────────────────────────────┘   └───────────────────────────────┘

本地：pnpm dev（旧站 :5200）+ cd workspace-app && pnpm start（:5300，API_ORIGIN 指 5200）
```

- 同域的意义：Supabase 会话存在 `localStorage`，**按 origin 隔离**。同域反代下
  登录态天然共用，不需要 CORS、不需要 token 交接。跨域方案（`apiBase`/`loginBase` 分离）
  只是兜底，不是主线。
- 旧站端口：本地 dev `5200`，生产以 `liorvix.service` 为准（文档写 `5000`）。
  `workspace-app` 的 `API_ORIGIN` 默认 `http://127.0.0.1:5200`，**线上必须显式改**。
- 详细拓扑、nginx、systemd、SSE、回滚：[workspace-app-deploy.md](workspace-app-deploy.md)。

---

## 2. 能力矩阵

状态口径：🟢 已交付可用 · 🟡 部分可用（有明确缺口）· 🔴 未做 / 不可用。
「证据」列给可复查的落点（提交号或文件）。

| # | 视图 / 能力 | 数据源 | 状态 | 已知缺口 | 证据 |
| --- | --- | --- | --- | --- | --- |
| 1 | `#jobs` 岗位列表 | `GET /api/jobs`（`summary=1`、`search`/`country`/`function`/`sponsorship`/`offset`） | 🟢 | 届别 / 方式 / 薪资 / 技能仍是**本地过滤已加载的 N 条**，不是全库 | 列表瘦身与参数修复 `acba18f`；`workspace-app/bridge.js` `queryJobs` |
| 2 | 岗位详情抽屉 | `GET /api/jobs/{id}` + `POST /api/ai/match`（单条匹配分） | 🟡 | 相似岗位（`/api/jobs/{id}/similar`）与链接检查（`/api/jobs/{id}/verify`）**后端已有、前端未接** | 抽屉 `738ddf0`；接口瘦身/拆 verify/新增 similar `972c282` |
| 3 | `#match` AI 选岗 | `POST /api/ai/match`（SSE + 批量 `jobIds`）、`POST /api/ai/match/explain`（按需解释） | 🟡 | 后端批量/流式/懒解释与前端视图均已在基线；**缺质量基线**（20 画像夹具、Recall@24、端到端 P95），评分口径待按 [job-detail-ai-match-plan.md](job-detail-ai-match-plan.md) §3.3 复查 | 后端 `46e5ea2`、懒解释 `1d50f7f`、前端 `9b0ccdb` |
| 4 | `#ats` ATS 优化 | `POST /api/ai/optimize` → 左右对比 → `PATCH` 保存；跳过项回退原文 | 🟡 | 评分仍是前端本地估算（`app.js` 的本地公式），不是服务端评分 | `5ca6dd4`、`33aa192` |
| 5 | `#mock` 模拟面试 | `POST /api/interview/chat`（SSE）+ `POST /api/interview/summary` 报告 | 🟢🟡 | 真实 AI 面试（开场/逐题/结束/报告）已通；gauntlet 模式、语音、真实度反馈未接；25 分钟演示模拟仍并存在页内 | `c1a4b0a` |
| 6 | `#pts` 积分 | `GET /api/credits`（余额 + 流水） | 🟢 | 无 | `b46a3f6` |
| 7 | `#me` 账号 / 画像 | `GET/PATCH /api/account/profile`（简历画像派生） | 🟢 | 硬编码假身份已清；无画像时走空态 | `aad6ee3` |
| 8 | `#resume` 简历 | `GET/POST /api/resume`、`DELETE /api/resume/{id}`、轮询 `processing_status` | 🟢 | 本地只读代理下回退本机解析（预期行为，非缺陷） | `fe55db2`、`ed6cf4d` |
| 9 | `#msg` 消息 | 无接口 | 🟡 | 只有空态；标已读 / 未读计数没有服务端来源 | `b1fe4b4` |
| 10 | `#set` 设置 | 本地 `localStorage`（主题、开关） | 🟢 | 无服务端同步（无对应接口） | `dc78453` |
| 11 | 登录 / 回跳 | 反代 `/login`、`/_next/*`；旧站白名单 `next` 回跳 | 🟡 | 回跳校验已在旧站落地并单测；**`bridge.js` 仍只传相对 `next`**（跨 origin 时回不来）；OAuth / 邮件链接仍锚定旧域 | `dca352b`、`3a02545` |

补充说明：

- 8 个原有视图（jobs / ats / mock / pts / me / resume / msg / set）在 `index.html` 里各有一个
  `<section class="view" id="v-*">`，加上 `#match` 选岗视图、详情抽屉与登录/反代即上表 11 行。
- **基线口径**：本页按**已提交基线**算（最新 `9b0ccdb`），不把工作区未提交改动算成已交付；
  工作区有改动时以合并后的提交为准。
- 审计/调研文档里的行号与路径是**迁移前快照**（`public/workspace/…`），按特征串检索，
  别按行号：[workspace-security-audit.md](workspace-security-audit.md)、
  [workspace-demo-data-audit.md](workspace-demo-data-audit.md)、
  [workspace-perf-a11y-audit.md](workspace-perf-a11y-audit.md)、
  [job-detail-ai-match-plan.md](job-detail-ai-match-plan.md)。

---

## 3. 验证命令

> 前置：旧站 `pnpm dev`（:5200）+ `cd workspace-app && pnpm start`（:5300）。
> `tmp/` 是本地验证脚本目录（不在版本库内），命令里的 `tmp/check-*.mjs` 只在本机存在。

**本机已指向 5300 的回归脚本（可直接跑）**

```powershell
node tmp/check-workspace.mjs        # 9 视图切换、控制台 0 报错、首屏真数据
node tmp/check-standalone.mjs       # 独立服务：静态白名单、反代、安全头、404 形状
node tmp/check-job-detail.mjs       # 详情抽屉：骨架/错误态/字段/匹配分
node tmp/check-ai-match.mjs         # AI 选岗：批量 jobIds、限流、报告字段
```

**仍指向已废弃 `/workspace/`（:5200）的脚本**——跑之前要改 URL，否则 404：
`check-a11y.mjs`、`check-perf.mjs`、`check-mobile.mjs`、`check-theme.mjs`、
`check-real-interview.mjs` 等。这条本身是上线前的待办（见 §4 P1-4）。

> **本次核对记下的现象（12-07）**：`node tmp/check-workspace.mjs` 在 90s 内没等到
> `#v-jobs .job` 可见而超时；同时 `GET http://127.0.0.1:5300/api/jobs?limit=2&summary=1`
> 返回 200 但冷启动耗 **14.4s**。这与 §4 P0-1（首屏串行加载 + API 慢）是同一件事，
> 不是断言页面坏了——冒烟脚本应在首屏优化后再跑一次并记录基线。

**手工冒烟 5 条**（每次部署前跑）

```powershell
curl.exe -sI http://127.0.0.1:5300/                       # 200；Cache-Control: no-store；带安全头
curl.exe -sI http://127.0.0.1:5300/assets/favicon.svg     # 200；max-age=3600
curl.exe -s  http://127.0.0.1:5300/login | Select-String '/_next/static/'   # 登录页资源可引用
curl.exe -sI http://127.0.0.1:5200/workspace              # 404（旧入口已废弃，符合预期）
node --check workspace-app\app.js; node --check workspace-app\bridge.js
```

---

## 4. 上线前剩余清单（≤10 条，P0 = 不修别上）

| # | 优先级 | 事项 | 为什么 | 验收 |
| --- | --- | --- | --- | --- |
| 1 | **P0** | 首屏加载顺序：`app.js` 现在在 `boot()` 的 4 个 API 成功后由 `bridge.js` 注入，真实网络 LCP 被 API 拖到几十秒 | 性能审计的唯一硬阻断；同域反代不会自动变快 | 真实网络 LCP < 2.5s；`app.js` 与 API 并行或先下载 |
| 2 | **P0** | CSP + `poweredByHeader:false` | 基础安全头已上（`36e45d4`），但 CSP 仍是「XSS → 读走 localStorage token」之间唯一的缺环 | 响应头有 `Content-Security-Policy`，页面不破；无 `x-powered-by` |
| 3 | **P0** | 确认生产 `NODE_ENV=production` 或显式 `LOCAL_DEV_AUTH=false` | dev-auth 兜底会把匿名请求当真实用户（可读简历、花积分） | 生产匿名请求返回 401；检查表留痕 |
| 4 | **P0** | 登录闭环：同域部署 + `bridge.js` 传**绝对** `next` | 旧站白名单回跳已落地，但相对 `next` 在跨 origin 下回不到工作台；跨域时还会读不到会话 | 未登录 → `/login?next=<绝对>` → 登录后回到原路径，且 5300 侧有会话 |
| 5 | **P0** | 切正式入口 + 冒烟：`/` 落 5300、旧入口 308、nginx 配置留 `.bak` | 「已上线」与「能上线」的区别 | 部署文档 §8 五条全过；旧站 `/`、`/login`、`/api/jobs` 不受影响 |
| 6 | **P1** | 岗位源失败错误态，然后删 `JOBS_DEMO` 兜底 | 现在数据源故障会静默显示 22 条假岗位；照审计批次 3 的顺序做 | 断网/500 时是「加载失败 · 重试」，不是假岗位 |
| 7 | **P1** | 详情补两段：相似岗位前端、链接检查 `verify` 接入 | 后端已经交付（`972c282`），前端不接等于白做 | 抽屉出现相似岗位；`linkCheck` 过期链接有提示 |
| 8 | **P1** | AI 选岗收口：质量基线（20 画像夹具 / Recall@24 / 端到端 P95）、429 倒计时文案、评分口径按 `job-detail-ai-match-plan.md` §3.3 | 视图与接口都已合并，但「分准不准、限流用户看不看得懂」还没有证据 | `tmp/check-ai-match.mjs` 全绿；夹具落库；限流有可见倒计时 |
| 9 | **P1** | a11y 收口：触控目标 ≥40px（390 宽下 53 个交互元素中 51 个不足 40px）、6 个 dialog 无可访问名、浅色次要文字 4 处对比度 <4.5:1 | 审计给的「风险」项，键盘/触屏用户会卡 | 三项按审计原文复查归零 |
| 10 | **P1** | 回归脚本统一到 5300；演示数据批次 2（死按钮、假数字、假「已登录」标记） | 半数脚本仍打 `:5200/workspace/`，等于没有回归；假数字上线会掉可信度 | `check-*` 全绿且 URL 指向 5300；页面上无 mock 数字 |

**回滚（一句话）**：新站与旧站并列部署、数据不动——nginx 切回 `.bak`（秒级）→
`systemctl disable --now liorvix-workspace.service` → `git checkout <上一版> -- workspace-app`。
详见 [workspace-app-deploy.md](workspace-app-deploy.md) §7。

---

## 5. 相关文档

| 想知道什么 | 看哪份 |
| --- | --- |
| 怎么部署、nginx/systemd 怎么写、怎么回滚 | [workspace-app-deploy.md](workspace-app-deploy.md) |
| 移植路线、任务卡与上线标准 | [new-frontend-port-plan.md](new-frontend-port-plan.md) |
| 详情抽屉与 AI 选岗的产品/接口方案 | [job-detail-ai-match-plan.md](job-detail-ai-match-plan.md) |
| 安全审计（XSS/鉴权/越权/头） | [workspace-security-audit.md](workspace-security-audit.md) |
| 演示数据与假交互清单 | [workspace-demo-data-audit.md](workspace-demo-data-audit.md) |
| 性能与可访问性实测 | [workspace-perf-a11y-audit.md](workspace-perf-a11y-audit.md) |
| 本地怎么起两个服务 | `workspace-app/README.md`、[local-dev.md](local-dev.md) |
| 任务池与优先级 | [BACKLOG.md](BACKLOG.md) WIRE 组 |
