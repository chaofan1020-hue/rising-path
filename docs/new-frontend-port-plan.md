# 工作台 HTML 跑通与上线计划（WIRE）

> **类型**：B 手册（执行计划）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md) §4.1 W3「前端入口」
> **失效日期**：2027-01-31（季度结束归档）
> **日期**：2026-12-07（**12-08 校准**）· **状态**：执行中 → **上线候选**（WIRE-01/02/03/04/06/09/16 已完成 · WIRE-05/07/08/11/12/13 收尾中 · WIRE-10 已完成 · WIRE-14 切入口未做 · WIRE-15 独立部署待开工）
> **状态页**：[workspace-app-status.md](workspace-app-status.md)（能力矩阵 · 验证命令 · 上线前剩余清单 P0/P1）
> **部署手册**：[workspace-app-deploy.md](workspace-app-deploy.md)（同域反代、nginx/systemd、回滚、验收 5 条）

## 架构（2026-12-07 起，以此为准）

**新前端是独立项目 `workspace-app/`，不是旧站里的一个目录。**

1. **独立服务**：`node server.mjs`（零依赖，默认 `:5300`）自己服务 `index.html` /
   `app.js` / `bridge.js` / `config.js` / `style.css` / `assets/**`；白名单之外一律 404，
   静态资源 `no-store`，图片字体 `max-age=3600`。
2. **旧站只留 API**：`/api/*`、`/login*`、`/_next/*` 由 `server.mjs` 反代到旧 Next 站
   （本地默认 `:5200`，生产以 `liorvix.service` 为准）。旧站不再托管工作台。
3. **生产同域反代**：`https://<新域>/` → `:5300`，`/api`、`/login`、`/_next` → Next；
   登录态（Supabase 会话在 `localStorage`）同 origin 天然共用，不需要 CORS、不需要 token 交接。

> **路径状态**：`public/workspace/`、`/workspace/` 与 `next.config.ts` 的 `/workspace` rewrite
> **已废弃**（旧路径 404）。本节以下（§1、§2、§3、附录 A）凡出现这些路径的都是**迁移前历史描述**，
> 保留仅为对照，不要照着它去访问或改动。现役入口：<http://127.0.0.1:5300/>。
>
> **进展（12-07 收盘）**：8 原有视图 + 新增 `#match` 选岗（共 9 视图）本地正常、控制台 0 报错（`workspace-app/` 当前工作区 45KB 级 `index.html` + 131KB `style.css` + 282KB `app.js`，已含详情抽屉与选岗视图）。
> 桥接层接通 `/api/jobs`：首屏 100 条真实岗位、真实总数 51 万+，演示数据不再出现；**搜索已走服务端**（`engineer` → 10 万+）；
> **列表可增量加载**（100 → 200，按 `offset` 追加）；**地区/职能/签证筛选已走服务端**（美国 16.7 万 → 美国+SDE 4.1 万 → 再加 sponsor 409；刷新后条件与结果都保留）；
> **收藏已接 `/api/favorites`**（GET 回填，POST/DELETE 同步）；**简历列表/上传/删除已接**（`/api/resume`、`/api/resume/[id]`，轮询 `processing_status`，本地只读代理下回退本机）；
> **ATS 优化已接**（`POST /api/ai/optimize` → `change_items` 左右对比 → PATCH 保存；跳过项回退原文）；**账号与简历画像已接**（假身份「李同学」已移除，`aad6ee3`）；
> **积分余额与流水已接**；**消息中心为空态**、**设置页邮箱接真实账号**；**移动端 360–1440 无横向溢出**；
> **可访问性起步**（跳到主内容、键盘焦点环、toast `aria-live`、装饰图标 `aria-hidden`）。
> **12-07 新增交付**：岗位详情抽屉接真实接口（`738ddf0`，含服务端匹配分）；列表 API 瘦身到 220KB 并修复 `q`/`sponsor`/`page`/`sort`/`filters`（`acba18f`）；
> 详情 API 瘦身 + 拆出 `verify` + 新增相似岗位（`972c282`）；AI 选岗后端批量入口与 SSE（`46e5ea2`）、懒解释接口与前端 `#match` 视图（`1d50f7f`、`9b0ccdb`）；真实 AI 面试 SSE（`c1a4b0a`）；全站基础安全响应头（`36e45d4`）；登录白名单 `next` 回跳（`dca352b`）。
> **未完成**：CSP、生产部署与切入口、真实 LCP 实测、英文文案、AI 选岗质量基线、4 个弹窗可访问名。
>
> **12-08 进展（上线候选批次）**：登录 `next` 改绝对（`9ec0647`）、详情相似岗位 + 异步链接复检（`25ebac1`）、
> a11y 焦点/触控/reduced-motion 达标（`62e63d9`）、演示数据清零（`f3e1564`）、上线预检脚本 + 生产 env 模板（`d10c2f6`）、
> `/api/jobs` 15s 缓存 + single-flight（`32d6be5`）、首屏先出壳（`3600c5f`，FCP 16.996s → 248ms）。
> 逐项状态、验证命令与剩余清单见 [workspace-app-status.md](workspace-app-status.md)。
> 逐项状态与优先级见 [workspace-app-status.md](workspace-app-status.md)。
> **目标文件**：现役 `workspace-app/index.html`（迁移前原型为 `new_front/liorvix-jobs.html`，6,029 行、8 个视图：jobs / ats / mock / pts / me / resume / msg / set；迁移后新增详情抽屉与 `#match` 选岗视图，共 9 个视图）
> **本地环境**：[local-dev.md](local-dev.md)（旧站 http://localhost:5200 只作 API 来源，只读代理 5439，dev-auth 自动登录）

---

## 0. 目标（先写死验收）

**本地** `http://127.0.0.1:5300/`（`workspace-app` 独立服务，API 反代到 `:5200`）打开这个工作台，做到：

1. 9 个视图（8 原有 + `#match`）都能切换，页面不白屏、控制台无报错。
2. 所有数据来自现有接口：岗位、简历、ATS、面试、积分、账号——**没有 `JOBS_DEMO` / `ME_DEF` / `ATS_KW` 这类演示常量**。
3. 登录态复用现有系统：本地 dev-auth 直接进；生产未登录跳 `/login`，401 回登录，**登录后回到工作台原路径**。
4. 空态、错误态、加载态都有，不是"转圈到底"或"假成功"。
5. 手机 390、桌面 1440、亮/暗、中/英都不破版。
6. 达到上线标准清单（§6），可以切正式入口（同域反代）。

---

## 1. 为什么当初跑不通（证据，迁移前诊断）

> 以下是 2026-12-07 迁移前对 `public/workspace/`（**已废弃路径**）的诊断，保留作历史；
> 现在这些结论已不再成立，逐条修在哪见 §4 状态总表。

| 现象 | 证据 |
| --- | --- |
| 数据是写死的 | `var JOBS_DEMO = [...]`（内联演示数据）、`ME_DEF`、`ATS_KW` |
| 没有任何请求 | 全文 `fetch(` / `XMLHttpRequest` 出现 **0 次** |
| 交互是本地假实现 | 收藏、投递、ATS 打分、面试对话、上传都在页面内自说自话 |
| 两个依赖脚本不存在 | `<script src="assets/liorvix-jobs-data.js">`、`assets/liorvix-i18n.js` 在 `new_front/assets/` 里没有 |
| 没有登录 | 页面不校验会话、不带 token |
| 单文件难维护 | 6,029 行、206 个函数、内联 CSS/JS |

结论：不是"加几行 fetch"能解决；要做 **托管 → 桥接 → 逐视图接线 → 上线硬化** 四件事。

---

## 2. 方案：HTML 原地接线（不重写 React）

**现役形态（迁移后）**

```
新前端（独立项目）
├─ workspace-app/                 ← node server.mjs，默认 :5300，零依赖
│   ├─ index.html                 结构（8 视图 section + 详情抽屉）
│   ├─ app.js                     视图交互逻辑
│   ├─ bridge.js                  LXR 桥接层（唯一的数据入口）
│   ├─ config.js                  apiBase / loginBase（同域时留空）
│   ├─ style.css                  样式
│   ├─ assets/                    字体、图片
│   └─ server.mjs                 白名单静态 + /api /login /_next 反代 + 安全头
└─ 旧 Next 站（src/）              /api/* 127 个接口、/login、老页面、/admin
```

**迁移前形态（已废弃，仅作对照）**

```
现有 Next 应用
├─ public/workspace/           ← 已废弃：新前端曾放在旧站 public/ 下
├─ /api/*                     现有 127 个接口，一行不改
└─ next.config.ts             /workspace rewrite + no-store（已删除）
```

三条原则（仍然有效）：

1. **UI 不动**：HTML 结构、CSS、视觉全部保留；只换数据来源。
2. **只改数据函数**：206 个函数里真正要动的约 20 个（附录 A 有清单），其余不碰。
3. **接口不动**：全部复用现有 API；同源调用，不需要 CORS、不需要新服务。

> 这条路的「拆出来自己托管」已经完成（`46915a6`）；后续若要 React 化，仍可逐视图替换，不阻塞上线（§10）。

---

## 3. 托管与登录（先解决"跑起来"）

**托管（迁移后，以此为准）**

- 目录 `workspace-app/`，由 `node server.mjs` 自己服务；静态层是白名单，`server.mjs` / `package.json` / `.env` 一律 404。
- 本地两进程：旧站 `pnpm dev`（:5200）+ `cd workspace-app && pnpm start`（:5300）。
- 生产同域反代：`/` → 5300，`/api` `/login` `/_next` → Next（端口以 `liorvix.service` 为准）。细节见 [workspace-app-deploy.md](workspace-app-deploy.md)。
- 旧站 `next.config.ts` 里的 `/workspace` rewrite 与对应 `Cache-Control` 已删除；旧站 `/workspace` 现在 404。

**登录**

- **本地**：`NODE_ENV !== 'production'` 且 `LOCAL_DEV_AUTH !== 'false'` 时，服务端接受无 token 请求并注入开发用户——本地桥接层可以不处理登录。
- **生产**：会话存在 `localStorage['liorvix.auth.session.v1']`，桥接层读出 `access_token` 放进 `Authorization: Bearer`；401 清会话并跳 `/login?next=...`。
- **回跳**：旧站登录页已支持白名单 `next`（`dca352b`，`src/lib/auth-return-to.ts` 唯一校验实现，含单测）。**仍缺**：`bridge.js` 只传相对 `next`，跨 origin 时回不来；同域部署下这条自然消失。
- **原型**支持 hash 路由（`#ats`、`#mock`），深链可用；新增视图要同时改 HTML section、导航、`go()`、hash 恢复。

**迁移前做法（已废弃）**：文件放 `public/workspace/`，访问 `/workspace/index.html`，`next.config.ts` 加 rewrite 并放进 `privatePages`。不要再照做。

---

## 4. 阶段与任务卡（WIRE-01 ~ WIRE-16）

### 4.0 状态总表（2026-12-08）

| 卡 | 事项 | 状态 | 证据 / 剩余 |
| --- | --- | --- | --- |
| WIRE-01 | 静态托管 + 体检 | ✅ 已完成（后迁出为独立项目） | `46915a6`；旧 `/workspace` 404 |
| WIRE-02 | 拆 `app.js` / `style.css` | ✅ 已完成 | `node --check` 通过 |
| WIRE-03 | 桥接层 `LXR` | ✅ 已完成 | `bridge.js`（api/token/mapJob/boot） |
| WIRE-04 | 列表接真数据 | ✅ 已完成 | 首屏 100 条 + 服务端搜索 + 增量加载；`acba18f` |
| WIRE-05 | 筛选 / 收藏 / 已投 | 🟡 进行中 | 地区/职能/签证走服务端、收藏已落库；届别/方式/薪资/技能仍本地；仍无「已投」入口 |
| WIRE-06 | 简历视图 | ✅ 已完成 | 列表 + 上传/解析 + 删除；`fe55db2`、`ed6cf4d` |
| WIRE-07 | ATS 视图 | 🟡 进行中 | 真实优化/左右对比/PATCH 保存/跳过回退已通；**评分仍本地估算**；`5ca6dd4`、`33aa192` |
| WIRE-08 | Mock 视图 | 🟡 进行中 | 真实 AI 面试 SSE + 报告已通（`c1a4b0a`）；gauntlet、语音、真实度反馈未接 |
| WIRE-09 | 积分 / 账号 / 消息 / 设置 | ✅ 已完成 | 积分与流水、账号画像、消息空态、设置本地持久化；`b46a3f6`、`dc78453`、`b1fe4b4` |
| WIRE-10 | 空态 / 错误 / 加载统一 | ✅ 已完成 | `f3e1564` 清掉全部演示常量，岗位源失败走错误态 + 重试；详情抽屉有骨架/错误态/重试 |
| WIRE-11 | 鉴权与安全 | 🟡 进行中 | 基础安全头已上（`36e45d4`，预检脚本断言）；XSS 审计全通；**CSP、`poweredByHeader` 未做** |
| WIRE-12 | 主题 / 语言 / 响应式 | 🟡 进行中 | 亮暗可切、360–1440 无溢出、390 页脚重叠已修（`d053f6e`）；**英文文案未补（按钮隐藏）** |
| WIRE-13 | 性能与可访问性 | 🟡 进行中 | 首屏串行已解除（`3600c5f`，FCP 248ms）；焦点 14.03:1、触控 40px、reduced-motion 已过（`62e63d9`）；**真实 LCP 未复测**、4 个弹窗缺可访问名 |
| WIRE-14 | 切入口 + 冒烟 | 🟡 进行中 | 独立项目已就位、旧 rewrite 已删、预检 8/8（`d10c2f6`）；**正式入口切换与部署后 5 条冒烟未做** |
| WIRE-15 | **独立站部署与切换**（新增） | ⬜ 未开工 | 域名 + 登录/OAuth 决策（D13）；方案、预检脚本与生产 env 模板已就绪，见 [workspace-app-deploy.md](workspace-app-deploy.md) |
| WIRE-16 | **AI 选岗视图 `#match`**（新增） | ✅ 已完成（12-07 晚合并） | 流式 + 批量 + 懒解释已接（`46e5ea2`、`1d50f7f`、`9b0ccdb`）；质量基线仍属 AI-01 |

> **AI 选岗（已合并，12-07 晚）**：`#match` 视图 + `LXR.matchJobs()` 走 `POST /api/ai/match`
> （SSE 流式、批量 `jobIds`、`reportLimit`/`explainLimit`、幂等窗口、429 限流），懒解释走
> `POST /api/ai/match/explain`（`1d50f7f`、`9b0ccdb`）；列表上的本地 `matchOf()` 估算分已移除。
> 剩余：质量基线（20 画像夹具 / Recall@24 / 端到端 P95）与评分口径复查。

### P0 托管与拆文件（1.5 天）——先看到"原样能跑"

**WIRE-01 · 静态托管（0.5d）** ✅ 已完成（`46915a6` 后形态变更为独立项目 `workspace-app/`）
- 动作：~~复制 HTML + assets 到 `public/workspace/`；加 rewrite~~ → 现为：目录迁到 `workspace-app/`，资源路径去掉 `/workspace` 前缀，由 `server.mjs` 自己服务。
- 验收：5300 能打开；8 个视图可切换；主题切换正常；控制台 0 个 404/报错。
- 回滚：`git checkout <上一版> -- workspace-app`（详见 [workspace-app-deploy.md](workspace-app-deploy.md) §7）。

**WIRE-02 · 拆出 app.js / style.css（1d）** ✅ 已完成
- 动作：把内联 `<script>` 抽成 `app.js`、`<style>` 抽成 `style.css`（纯机械搬运，不改逻辑）；`node --check app.js` 通过。
- 验收：页面与拆前逐像素一致；8 视图正常；`app.js` 可被格式化与检索。
- 回滚：恢复单文件（git revert）。

### P1 桥接层与岗位数据（3 天）——第一口真数据

**WIRE-03 · 桥接基座（1.5d）** ✅ 已完成（文件现位于 `workspace-app/bridge.js`，`public/workspace/` 为已废弃路径）
- 新增 `bridge.js`，在 `app.js` 之前加载，暴露 `window.LXR`：
  - `LXR.api(path, opts)`：加 `Authorization`、`Content-Type`、`cache: 'no-store'`；非 2xx 抛错；401 跳登录。
  - `LXR.token()`：本地返回 `null`；生产解析 `liorvix.auth.session.v1`。
  - `LXR.mapJob(card)`：把接口的 `card_v2` 映射成原型字段（`c/title/city/region/fn/level/pay/payText/ago/visa/tags` + `id/url`）。
  - `LXR.boot()`：并行拉取首屏数据（岗位、筛选项、收藏、已投、账号），返回 Promise。
- 改 `app.js` 启动：把末尾的初始渲染包进 `LXR.boot().then(boot)`；未加载完先显示骨架。
- 验收：断网时显示错误态不是白屏；本地无 token 也能拿到数据。

**WIRE-04 · 岗位列表接真数据（1.5d）**
- 改 `baseList()`：返回 `LXR.jobs`（来自 `GET /api/jobs`），不再读 `JOBS_DEMO`。
- 改 `jobHTML()`：卡片加 `data-id`、`data-url`；字段全部来自 `card_v2`（薪资、地点、级别、 sponsorship）。
- 改 `renderJobs()`：分页读 `GET /api/jobs?page=...`；总数用接口返回。
- 验收：本地列表出现真实岗位（34 万库抽样）；标题/公司/地点/薪资与旧站一致；翻页正常；刷新不回演示数据。

### P2 逐视图接线（5.5 天）——把 8 个视图接满

| 任务 | 视图 | 原型函数（改这些） | 接口 |
| --- | --- | --- | --- |
| **WIRE-05**（1.5d） | jobs 筛选/收藏/已投 | `loadFilters`、`toggleFilter`、`saveFilters`、`sameFavJob`、`isSaved`、`apply`、`applyMini`、`inQueue` | `GET /api/jobs/filters`、`GET/POST /api/favorites`、`GET/POST /api/applications` |
| **WIRE-06**（1d） | resume | `renderRes`、`upRun`、`readResume`、`parseResume`、`saveRes`、`doRemove` | `GET/POST/DELETE /api/resume` |
| **WIRE-07**（1.5d） | ats | `startOpt`、`optScore`、`optChanges`、`renderAts`、`runByResId`、`syncAtsRun` | `POST /api/ai/optimize` |
| **WIRE-08**（1.5d） | mock | `startSim`、`say`、`simStep`、`finishSim`、`scoreAns`、`renderSim` | `POST /api/interview/chat`（流式） |
| **WIRE-09**（1d） | pts / me / msg / set | `renderPoints`、`spendPoints`、`initMe`、`paintMe`、`setMeField`、`meData` | `GET /api/credits`、`GET/PATCH /api/account/profile`；msg 空态；set 走本地 |

每个视图的验收固定 4 条：

1. 真数据（接口返回什么就显示什么，无演示常量）。
2. 空态（没数据时有说明和下一步按钮）。
3. 错误态（接口失败可重试，不白屏）。
4. 加载态（骨架或进度，不是静止画面）。

### P3 上线硬化（2.5 天）

**WIRE-10 · 状态与错误统一（0.5d）** ✅ 已完成（12-08）
- 所有接口调用走 `LXR.api`，统一 toast + 重试；去掉假延迟（`setTimeout` 模拟）。
- 已做：个人资料 / 简历列表 / 简历预览 / 消息中心空态；详情抽屉骨架、错误态与重试；
  **岗位源错误态**已补，`JOBS_DEMO` 等演示常量全部删除（`f3e1564`）——数据源故障时是「加载失败 · 重试」，不再是 22 条假岗位。

**WIRE-11 · 鉴权与安全（1d）** 🟡 进行中
- ~~`next.config.ts` 加 `/workspace` no-store~~（迁移后由 `server.mjs` 对静态文件统一 `Cache-Control: no-store`）。
- ✅ 基础安全头：`X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy` / `Permissions-Policy` / `COOP`（`36e45d4`，`server.mjs` 与旧站同组；`preflight.mjs` 会断言这 5 个，`d10c2f6`）。
- ✅ 鉴权：生产无会话跳 `/login`；401 清 `liorvix.auth.session.v1`；XSS 审计通过（`docs/workspace-security-audit.md` §1.1，`innerHTML` 插值全走 `esc()`）；生产模式匿名请求 401、dev-auth 不兜底。
- ⬜ **CSP 未启用**（需要 nonce/hash 配合内联脚本，单独一轮）；`poweredByHeader:false` 未做。
- 部署侧必查：生产 `NODE_ENV=production`（或 `LOCAL_DEV_AUTH=false`），预检脚本的鉴权项会拦。

**WIRE-12 · 主题/语言/响应式（0.5d）** 🟡 进行中
- 主题：原型用 `lrx_theme` + `data-theme`，旧站用 `theme` + `.dark`；⚠️ 独立站后两者不再同页共存，双向同步退化为「各自记自己的」。
- 语言：复用原型自己的中英切换；刷新保持；**英文文案尚未补齐（按钮先隐藏）**。
- 390/768/1440 走查：无横向溢出；触控目标仍偏小（见 WIRE-13）。

**WIRE-13 · 性能与可访问性（0.5d）** 🟡 进行中
- 已做：列表分批渲染、200 条岗位只 +29 节点；**首屏串行解除**——`app.js` 启动即注入、先画骨架，
  岗位/收藏/画像/积分/简历并行，到达即增量重绘（`3600c5f`；FCP 16.996s → 248ms）；
  焦点环最低 14.03:1、390 宽触控 ≥40px、`prefers-reduced-motion` 全覆盖（`62e63d9`）。
- **仍未复测**：真实网络 LCP。骨架不是 LCP 元素，「卡片替换」仍等 `/api/jobs`；
  冷 miss 16.3s，命中缓存 6–8ms（`32d6be5`）。上线前必须量一次。
- 剩余 a11y：4 个弹窗缺 `aria-label`/`aria-labelledby`。

### P4 切换与回归（1 天）

**WIRE-14 · 切入口与冒烟** 🟡 进行中
- ✅ 独立项目就位：`workspace-app/` 5300 自服务，`/api/*`、`/login*`、`/_next/*` 反代旧站。
- ✅ 旧站 `next.config.ts` 的 `/workspace` rewrite 与 `Cache-Control` 已删除，旧 `/workspace` 现在 404。
- ✅ 预检脚本 `workspace-app/scripts/preflight.mjs` 本地 8/8（`d10c2f6`），生产 env 模板已就绪。
- ⬜ 正式入口切换（`/` 落 5300 + 旧入口 308）与部署后 5 条冒烟。
- 回滚：nginx 切回 `.bak`；旧站与数据库全程不动。

**WIRE-15 · 独立站部署与切换（新增，0.5–1d）** ⬜ 未开工
- 动作：域名 + 证书 + `WORKSPACE_ALLOWED_ORIGINS` → nginx 同域反代（`/` → 5300，`/api` `/login` `/_next` → Next）→ systemd 托管 `node server.mjs` → 开关式切入口。
- 验收：`docs/workspace-app-deploy.md` §8 五条全过（静态 200 + no-store、`/_next` 资源 200、SSE 逐条到达、登录回跳回原路径、旧站不受影响）。
- 回滚：`sudo cp …/liorvix-app.conf.bak … && nginx -t && systemctl reload nginx` → `systemctl disable --now liorvix-workspace.service` → `git checkout <上一版> -- workspace-app`；数据/登录态不受影响（详见部署文档 §7）。
- 依赖决策：新站域名、OAuth/邮件链接是否迁域（`MASTER-PLAN §8 D13`）。

---

## 5. 视图接线总表（函数级）

| 原型函数 | 现在 | 改成 |
| --- | --- | --- |
| `baseList()` | 读 `JOBS_DEMO` | `LXR.jobs`（`GET /api/jobs`）✅ |
| `loadFilters()` | 本地常量 | 选项仍来自本地常量表；筛选参数已走服务端（`/api/jobs/facets` 未接）🟡 |
| `renderJobs()` / `renderPager()` | 内存过滤 + 本地分页 | 接口分页/总数 ✅（`offset` 增量加载） |
| `sameFavJob()` / `isSaved()` | localStorage 假收藏 | `GET/POST/DELETE /api/favorites` ✅ |
| `apply()` / `applyMini()` / `inQueue()` | 本地队列 | 未接 `/api/applications`（原型无「已投」入口）⬜ |
| `renderRes()` / `upRun()` / `doRemove()` | `ME_DEF` | `GET/POST/DELETE /api/resume` ✅ |
| `startOpt()` / `optScore()` / `renderAts()` | `ATS_KW` 假评分 | 优化与保存已走 `POST/PATCH /api/ai/optimize` ✅；**评分仍本地估算** 🟡 |
| `startSim()` / `say()` / `finishSim()` | `MOCK_W` 假对话 | 真实面试走 `POST /api/interview/chat` SSE + `/summary` ✅；gauntlet/语音未接 🟡 |
| `renderPoints()` / `spendPoints()` | `PTS_COST` | `GET /api/credits` ✅ |
| `initMe()` / `paintMe()` / `setMeField()` | `ME_DEF` | `GET/PATCH /api/account/profile` ✅ |

> 以上函数名来自原型源码；接线时只改这些函数的内部实现，不动它们的调用方和 DOM 结构。

**迁移后新增、原表没有的接线**

| 能力 | 函数 / 入口 | 接口 | 状态 |
| --- | --- | --- | --- |
| 岗位详情抽屉 | `openJob()`、`jobDetailHTML()`、`loadJobMatch()` | `GET /api/jobs/{id}` + `POST /api/ai/match`（单条） | ✅ `738ddf0` |
| 相似岗位 / 链接检查 | `jobDetailHTML()` 相似块、`verify` dryRun | `GET /api/jobs/{id}/similar`、`POST /api/jobs/{id}/verify` | ✅ `25ebac1` |
| AI 选岗视图 | `#match` + `LXR.matchJobs()`、`LXR.matchExplain()` | `POST /api/ai/match`（SSE、批量 `jobIds`）、`/api/ai/match/explain` | ✅ `46e5ea2`、`1d50f7f`、`9b0ccdb` |
| 登录 / 回跳 | `bridge.js` 401 分支 + `loginBase` | `/login?next=`（旧站白名单校验） | 🟡 校验已落地（`dca352b`）、`next` 已改绝对（`9ec0647`）；5300 上真实登录未验 |
| 部署反代 | `server.mjs` | `/api/*`、`/login*`、`/_next/*` | ✅ `3a02545`、`46915a6` |

---

## 6. 上线标准（清单）

> 「现状」列按 2026-12-08 基线（`3600c5f`）；未过的项就是上线前剩余项，与 [workspace-app-status.md](workspace-app-status.md) §4 一一对应。

| # | 标准 | 验证 | 现状 |
| --- | --- | --- | --- |
| 1 | 无演示常量 | `rg "JOBS_DEMO|ME_DEF|ATS_KW" workspace-app` 为空 | ✅ 全部清掉（`f3e1564`） |
| 2 | 视图可达 | 逐视图点一遍 + 刷新（9 视图 + 详情抽屉） | ✅ |
| 3 | 真数据 | 岗位/简历/ATS/面试/积分/账号逐项对照旧站 | ✅（ATS 评分为本地估算，见标准 9） |
| 4 | 登录 | 未登录跳 `/login`；401 清会话；**登录后回到工作台原路径** | 🟡 校验与绝对 `next` 已通（`dca352b`、`9ec0647`）；5300 上真实写操作未验 |
| 5 | 三态 | 空/错/加载各有可见状态 | ✅ 岗位源错误态已补，假数据兜底已删 |
| 6 | 安全 | `innerHTML` 插值全转义；外链 `noopener`；无 `eval`；基础安全头 | ✅ 审计通过 + 5 头（`36e45d4`，预检断言）；**CSP 未启用** |
| 7 | 主题/语言 | 亮暗、中英、刷新保持 | 🟡 亮暗 ✅；英文未补（按钮先隐藏） |
| 8 | 响应式 | 390 / 768 / 1440 无横向滚动 | ✅ 390 页脚重叠已修（`d053f6e`） |
| 9 | 性能 | 首页/列表 LCP < 2.5s，CLS < 0.1 | 🟡 首屏串行已解除（FCP 248ms）；**真实 LCP 未复测**，仍等 `/api/jobs` 冷启动 |
| 10 | 可访问性 | 键盘可完成主流程；焦点可见；对比度 AA；触控 ≥40px | 🟡 焦点 14.03:1、触控 40px、reduced-motion ✅；4 个弹窗缺可访问名 |
| 11 | 冒烟 | 5 条通过（§4 P4 / 部署文档 §8） | 🟡 本地预检 8/8（`d10c2f6`）；**部署后 5 条未跑** |
| 12 | 回滚 | nginx 切回 + 停新站 + 代码回退，演练一次 | ⬜ 方案已写（部署文档 §7），未演练 |

---

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 6,000 行单文件改起来容易互相踩 | WIRE-02 先拆成 `app.js`/`style.css`；一个函数一个 commit；改前先 `node --check` |
| `innerHTML` 注入（公司名/JD 来自外部） | 全部走 `esc()`；审计一次；必要时加 CSP（安全审计结论：已全转义，CSP 未上） |
| 错误态缺失、接口失败会卡住 | ✅ 已统一（WIRE-10，`f3e1564`）：失败 toast + 重试，岗位源错误态先于删 `JOBS_DEMO` 落地 |
| 两个页面主题/语言键不一致 | 独立站后不再同页共存；各自记自己的键，旧站与工作台互不覆盖 |
| 本地只读，写操作（收藏/投递/上传）验不了 | 先做只读视图；写操作返回 404/只读时从本机回退并提示（已实现） |
| 一次性替换 8 个视图太大 | 按 WIRE 顺序逐视图验收；每个视图独立 commit、可单独回退 |
| 生成式代码难维护 | 桥接层隔离接口；后续可逐视图 React 化，接口和字段不变 |
| **登录态不跨 origin**（新风险） | 生产坚持同域反代；不要用 `apiBase` 跨域方案上线，否则会话要另做交接 |
| **OAuth / 邮件链接锚定旧域**（新风险） | 上线前拍板是否迁域；不迁就明确「新站只能用邮箱密码登录」并在文案里说清 |
| **首屏卡片仍等 `/api/jobs`**（新风险，原「串行拖垮 LCP」已解除） | 骨架已先出（FCP 248ms），但卡片替换是 LCP；冷 miss 16.3s / 命中 6–8ms。上线前真实网络实测，必要时缓存预热或首屏请求切片 |
| **数据质量被当成缺陷**（新风险） | 截止 0.20%、Sponsor 显式 unknown 92.09%、薪资本岗 14.16%（[job-field-coverage-report.md](job-field-coverage-report.md)）：先补「未核实」文案，再按 DATA 组回填 |

---

## 8. 本地怎么跑

```powershell
# 终端 1：旧站（只作 API 来源 + 登录页），默认 5200
$env:PORT='5200'; $env:JOBS_AUTO_WORKER='false'; $env:APPLICATION_PROFILE_AUTO_WORKER='false'; pnpm dev

# 终端 2：工作台（独立服务，默认 5300，API_ORIGIN 默认就是 127.0.0.1:5200）
cd workspace-app
pnpm start          # 等价于 node server.mjs，零依赖、无构建

# 打开
http://127.0.0.1:5300/
```

- dev-auth 自动登录，岗位是真实 51 万库（首屏 100 条）。
- 收藏/投递/上传在**只读代理**下会被拦截并提示，这是预期，不是 bug。
- 旧路径 `http://localhost:5200/workspace/` **已废弃**（404），不要再用它做回归。
- 每个视图完成后截图存 `output/workspace/`，作为回归基线。

---

## 9. 第一周（历史记录，已完成）

| 天 | 做什么 | 你能看到 |
| --- | --- | --- |
| 周一 | WIRE-01 托管 + 体检 | 工作台能打开，8 视图能点（当时路径 `/workspace/`，已废弃） |
| 周二 | WIRE-02 拆文件 | 页面不变，代码可维护 |
| 周三–周四 | WIRE-03 桥接 + WIRE-04 岗位真数据 | 列表显示真实岗位、真实分页 |
| 周五 | WIRE-05 筛选/收藏/已投 | 搜索/筛选/收藏可用（写操作视代理而定） |

---

## 10. 后续（不阻塞上线）

上线稳定后，可逐视图把 `app.js` 里的一块换成 React 组件，接口与字段不变；替换一页删一页，直到整个工作台 React 化。届时不需要再动后端。

---

## 附录 A · 要改的函数清单（约 20 个）

> 函数名仍有效（文件现位于 `workspace-app/app.js`）；当时写的 `public/workspace/` 是**已废弃路径**。

数据源：`baseList`、`loadFilters`、`saveFilters`、`meData`、`initMe`
列表：`renderJobs`、`jobHTML`、`renderPager`、`renderFilterBar`、`renderFilterBody`、`findJob`
收藏/投递：`sameFavJob`、`isSaved`、`apply`、`applyMini`、`inQueue`、`markDone`
简历：`renderRes`、`upRun`、`readResume`、`parseResume`、`saveRes`、`doRemove`
ATS：`startOpt`、`optScore`、`optChanges`、`renderAts`、`runByResId`
面试：`startSim`、`say`、`simStep`、`finishSim`、`scoreAns`
积分/账号：`renderPoints`、`spendPoints`、`paintMe`、`setMeField`
启动：IIFE 末尾的初始渲染（包进 `LXR.boot()`）
迁移后新增：`openJob`、`jobDetailHTML`、`loadJobMatch`、`LXR.jobDetail`、`LXR.matchJobs`

## 附录 B · 回滚

- 单视图：`git revert` 该次提交；其余视图不受影响。
- 整站（本地/预发）：`git checkout <上一版> -- workspace-app`；5300 是静态服务，不需要 build。
- 旧形态（**已废弃，仅应急**）：把静态文件放回 `public/workspace/` 并在 `next.config.ts` 加回 rewrite。
  这只是回到迁移前的临时状态，不是长期方案。
- 生产：nginx 切回 `.bak` → `systemctl disable --now liorvix-workspace.service` → 代码回退；
  旧站与数据库全程不动。详见 [workspace-app-deploy.md](workspace-app-deploy.md) §7。
