# 工作台独立站 `workspace-app/` 状态页

> **类型**：B 手册（状态页，随交付更新）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md) §4.1 W3「前端入口」
> **失效日期**：2027-01-31（季度结束归档）
> **校准**：2026-12-08 · 代码基线 `3600c5f`（首屏并行 + 15s 列表缓存；工作区未提交改动不算已交付）

一句话：**新前端已经不是旧站里的一个目录，而是一个独立项目。** 它自己服务静态文件，
把 `/api/*`、`/login*`、`/_next/*` 反代给旧 Next 站；旧站只留 API 与老页面，
生产用**同域反代**把两条线拼在一个域名下。

> **结论（12-08）**：工作台已具备**上线候选**形态——9 个视图 + 详情抽屉 + AI 选岗 + 真实面试 + 登录回跳
> 全部接真实接口，假数据清空，生产构建通过、预检 8/8、首屏串行已解除。
> **但还不是"可上线"**：生产部署本身（域名 / env / 切入口）、真实 LCP 实测、CSP 未做，见 §4 的 4 条 P0。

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
「证据」列给可复查的落点（提交号或文件）。**按已提交基线算**，不把工作区改动算成已交付。

| # | 视图 / 能力 | 数据源 | 状态 | 已知缺口 | 证据 |
| --- | --- | --- | --- | --- | --- |
| 1 | `#jobs` 岗位列表 | `GET /api/jobs`（`summary=1`、`search`/`country`/`function`/`sponsorship`/`offset`） | 🟢 | 届别 / 方式 / 薪资 / 技能仍是**本地过滤已加载的 N 条**，不是全库；无「已投」入口 | `acba18f`；`workspace-app/bridge.js` `queryJobs` |
| 2 | 岗位详情抽屉 | `GET /api/jobs/{id}`、`/similar`、`POST /verify`（dryRun）、`POST /api/ai/match`（单条分） | 🟢 | 相似岗位与链接复检已接，无端口径；单条匹配分不落库 | 抽屉 `738ddf0`；接口 `972c282`；相似岗位/复检 `25ebac1` |
| 3 | `#match` AI 选岗 | `POST /api/ai/match`（SSE + 批量 `jobIds`）、`POST /api/ai/match/explain`（懒解释） | 🟡 | 视图与接口都在基线；**缺质量基线**（20 画像夹具、Recall@24、端到端 P95），评分口径待按 [job-detail-ai-match-plan.md](job-detail-ai-match-plan.md) §3.3 复查 | `46e5ea2`、`1d50f7f`、`9b0ccdb` |
| 4 | `#ats` ATS 优化 | `POST /api/ai/optimize` → 左右对比 → `PATCH` 保存；跳过项回退原文 | 🟡 | 评分仍是前端本地估算（`app.js` 本地公式），不是服务端评分 | `5ca6dd4`、`33aa192` |
| 5 | `#mock` 模拟面试 | `POST /api/interview/chat`（SSE）+ `POST /api/interview/summary` 报告 | 🟡 | 开场/逐题/结束/报告已通；gauntlet 模式、语音、真实度反馈未接 | `c1a4b0a` |
| 6 | `#pts` 积分 | `GET /api/credits`（余额 + 流水） | 🟢 | 无 | `b46a3f6` |
| 7 | `#me` 账号 / 画像 | `GET/PATCH /api/account/profile`（简历画像派生） | 🟢 | 硬编码假身份已清；无画像时走空态 | `aad6ee3` |
| 8 | `#resume` 简历 | `GET/POST /api/resume`、`DELETE /api/resume/{id}`、轮询 `processing_status` | 🟢 | 本地只读代理下回退本机解析（预期行为，非缺陷） | `fe55db2`、`ed6cf4d` |
| 9 | `#msg` 消息 | 无接口 | 🟡 | 只有空态；标已读 / 未读计数没有服务端来源 | `b1fe4b4` |
| 10 | `#set` 设置 | 本地 `localStorage`（主题、开关） | 🟢 | 无服务端同步（无对应接口） | `dc78453` |
| 11 | 登录 / 回跳 | 反代 `/login`、`/_next/*`；旧站白名单 `next` 回跳 | 🟡 | 回跳校验已落地（`dca352b`），`bridge.js` 跨 origin 已改**绝对** `next`（`9ec0647`）；**5300 上的真实登录写操作未验证**；OAuth / 邮件链接仍锚定旧域 | `dca352b`、`3a02545`、`9ec0647` |
| 12 | 安全基线 | `server.mjs` 白名单静态 + 5 个安全头；生产模式不放行匿名 dev-auth | 🟢 | **CSP 未启用**、`poweredByHeader` 未关 | `36e45d4`；预检脚本 `d10c2f6` |

补充说明：

- 9 个视图 = 8 个原有视图（jobs / ats / mock / pts / me / resume / msg / set）+ `#match` 选岗；
  详情抽屉、登录/反代另计。`index.html` 里每个视图是 `<section class="view" id="v-*">`。
- **假数据已清零**：`JOBS_DEMO` / `ME_DEF` / `ATS_KW` / 假积分 / 假 ATS 演示 / 假身份全部移除
  （`f3e1564`），`rg "JOBS_DEMO|ME_DEF|ATS_KW" workspace-app` 无命中；岗位源失败走错误态 + 重试，不再回退演示岗位。
- 审计/调研文档里的行号与路径是**迁移前快照**（`public/workspace/…`），按特征串检索，别按行号：
  [workspace-security-audit.md](workspace-security-audit.md)、[workspace-demo-data-audit.md](workspace-demo-data-audit.md)、
  [workspace-perf-a11y-audit.md](workspace-perf-a11y-audit.md)、[job-detail-ai-match-plan.md](job-detail-ai-match-plan.md)。

---

## 3. 验证命令与最近一次结果

> 前置：旧站 `pnpm dev`（:5200）+ `cd workspace-app && pnpm start`（:5300）。
> `tmp/` 是本地验证脚本目录（**不在版本库内**），换机需要重写；这也正是 §4 P1-6 的事。

**一条命令预检（推荐先跑这个）**

```powershell
node workspace-app/scripts/preflight.mjs          # 人读；有 FAIL 时 exit 1
node workspace-app/scripts/preflight.mjs --json   # 给 CI / 部署脚本
```

8 项：首页 HTML、`/api/health`、`/api/auth/config`、5 个安全响应头、旧 `/workspace` 404、
匿名读接口、同源/反代形态、登录白名单。口径见 [workspace-app-deploy.md](workspace-app-deploy.md) §8.1。

**本机回归脚本（tmp/，需先起两个服务）**

```powershell
node tmp/check-workspace.mjs        # 9 视图切换、控制台 0 报错、首屏真数据
node tmp/check-standalone.mjs       # 静态白名单、反代、安全头、旧路径 404
node tmp/check-job-detail.mjs       # 详情抽屉：骨架/错误态/字段/匹配分
node tmp/check-detail-p1.mjs        # 相似岗位、verify dryRun、选岗懒解释（40 项）
node tmp/check-ai-match.mjs         # AI 选岗：批量 jobIds、限流、报告字段
node tmp/check-boot-perf.mjs        # 首屏：mock 5s 接口下先出壳（FCP）
node tmp/check-boot-real.mjs        # 首屏：真实 5300 启动链
node tmp/check-cleanup.mjs          # 演示常量 / 假数据残留为 0
node tmp/check-a11y.mjs             # 焦点对比、触控尺寸、reduced-motion
```

| 检查 | 最近一次结果（12-08） |
| --- | --- |
| 上线预检 8 项 | **8 PASS / 0 WARN / 0 FAIL**（5300 + 5200，`NODE_ENV=development`） |
| 9 视图冒烟 | 全切换、控制台 0 报错、首屏真实岗位 |
| 独立服务 | 静态白名单生效、`/_next` 反代通、5 安全头齐、旧 `/workspace` 404 |
| 详情抽屉 | `check-job-detail.mjs` 与 `check-detail-p1.mjs`（40 项）均通过 |
| AI 选岗 | 批量 `jobIds`、429、报告字段通过 |
| 首屏 | FCP mock 256ms（旧 5,038ms）· 真实 5300 248ms（旧 16,996ms） |
| 无演示数据 | `JOBS_DEMO` / `ME_DEF` / `ATS_KW` 0 命中 |
| a11y | 77 项通过；焦点环最低 **14.03:1**；390 宽最小可点边 **40px** |
| 生产构建 | **124 页、exit 0**（`tmp/build.log`，12-08） |
| 生产模式鉴权 | `NODE_ENV=production` 下匿名访问受保护接口 **401**，dev-auth 不兜底 |

**手工冒烟 5 条**（每次部署前跑）

```powershell
curl.exe -sI http://127.0.0.1:5300/                       # 200；no-store；5 个安全头
curl.exe -sI http://127.0.0.1:5300/assets/favicon.svg     # 200；max-age=3600
curl.exe -s  http://127.0.0.1:5300/login | Select-String '/_next/static/'   # 登录页资源可引用
curl.exe -sI http://127.0.0.1:5200/workspace              # 404（旧入口已废弃，符合预期）
node --check workspace-app\app.js; node --check workspace-app\bridge.js
```

---

## 4. 上线前剩余清单（≤10 条，P0 = 不修别上）

> 证据与数字见 §5（性能）、§6（数据质量）；部署口径见 [workspace-app-deploy.md](workspace-app-deploy.md) §8。

| # | 优先级 | 事项 | 为什么 | 验收 |
| --- | --- | --- | --- | --- |
| 1 | **P0** | 生产部署与切入口：域名 + `NODE_ENV=production` / `LOCAL_DEV_AUTH=false` / `WORKSPACE_ALLOWED_ORIGINS` + nginx 同域反代 + systemd + 旧入口 308 | 「已具备上线候选」与「已上线」的区别；env 配错会把匿名请求当真实用户 | `preflight.mjs` 在生产域名下 8 项全 PASS；部署文档 §8 五条全过；旧站 `/`、`/login`、`/api/jobs` 不受影响 |
| 2 | **P0** | 登录真实写操作闭环：5300 上未登录 → `/login?next=<绝对>` → 登录 → 回原路径且 5300 侧有会话 | 回跳与白名单已落地，但**没有在 5300 上真登过一次**；OAuth / 邮件链接仍锚定旧域（D13 未批） | 浏览器实测回跳成功、`localStorage` 在 5300 有会话；D13 明确「迁域 or 新站只支持邮箱密码」并写进文案 |
| 3 | **P0** | 真实网络 LCP < 2.5s | 串行加载已解除（FCP 16.996s → 248ms），但卡片仍等 `/api/jobs`：冷 miss 16s 时 LCP 可能仍超线 | 生产形态下真实网络 LCP < 2.5s，CLS < 0.1，留一次测量记录 |
| 4 | **P0** | CSP + `poweredByHeader:false` | 基础安全头已上（`36e45d4`），CSP 仍是「XSS → 读走 localStorage token」之间唯一的缺环 | 响应头有 `Content-Security-Policy` 且页面不破；无 `x-powered-by` |
| 5 | **P1** | 数据回填 + 「未核实」文案：截止 0.20%、Sponsor 显式 unknown 92.09%、薪资本岗 14.16% | 现在缺值是**整段不渲染**，用户分不清「岗位没有」与「我们没核实」 | 回填按 [job-field-coverage-report.md](job-field-coverage-report.md) §5.1 顺序；工作方式/截止补回退文案；抽 20 条零猜测 |
| 6 | **P1** | 回归脚本入仓并统一到 5300 | 半数 `check-*` 只在 `tmp/`（gitignore），换机等于没有回归 | `workspace-app/scripts/` 下有可跑的回归入口，URL 全部指向 5300 |
| 7 | **P1** | AI 选岗质量基线 + 429 倒计时文案 | 视图与接口已合并，但「分准不准、限流用户看不看得懂」没有证据 | `tmp/check-ai-match.mjs` 全绿；20 画像夹具落库；Recall@24 ≥90%、P95 <8s；限流有倒计时 |
| 8 | **P1** | 本地过滤收口（届别/方式/薪资/技能）与「已投」入口 | 这四个维度只过滤已加载的 N 条，用户会以为全库筛过；收藏已落库但没有「已投」入口 | 四个维度走服务端参数或用「仅筛已加载 N 条」明示；`applications` 有入口 |
| 9 | **P1** | a11y 尾巴 + 英文文案 | 焦点/触控/reduced-motion 已过（`62e63d9`），仍有 4 个弹窗缺可访问名；英文按钮仍隐藏 | 4 个 dialog 有 `aria-label`/`aria-labelledby`；英文字样补齐或明确标「暂只中文」 |
| 10 | **P1** | 回滚演练一次 | 方案写了（部署文档 §7），没真按过；上线当天才第一次按就晚了 | 按 `.bak` → `nginx -t` → reload → 停 5300 顺序演练，记录耗时 |

**回滚（一句话）**：新站与旧站并列部署、数据不动——nginx 切回 `.bak`（秒级）→
`systemctl disable --now liorvix-workspace.service` → `git checkout <上一版> -- workspace-app`。
详见 [workspace-app-deploy.md](workspace-app-deploy.md) §7。

---

## 5. 性能数字表

> 口径：本地 dev（旧站 5200 + 工作台 5300）；「改造前」= 12-07 审计/12-08 提交前实测。

| 指标 | 改造前 | 现在（12-08） | 证据 |
| --- | --- | --- | --- |
| `GET /api/jobs` 同参首次（miss） | 4.2–15.9s（首屏实测 14.4–16.9s） | 冷 miss 16.3s（本地 dev），生产待测 | `32d6be5` |
| 同参 15s 内再次请求（hit） | 每次打库，并发叠加 | **6–8ms** | `32d6be5` |
| 5 并发同 key | 5 次全量加载 | 1 次未合并 miss + 4 次 coalesced，墙钟 31.7s（≈一次加载） | `32d6be5` |
| 缓存参数 | 无 | 15s TTL、最多 200 条、失败不缓存、`X-Jobs-Cache: hit/miss` | `src/lib/jobs-list-cache.ts` |
| 首屏首内容（FCP） | 真实 16,996ms / mock 5,038ms | **真实 248ms / mock 256ms** | `3600c5f` |
| 真实网络 LCP | 52,376ms（审计 12-07） | **未复测**（串行已解除，卡片仍等 `/api/jobs`） | 待补，见 §4 P0-3 |
| 隔离网络 LCP / CLS | — | 84–396ms / 0.0431（API 打桩） | [workspace-perf-a11y-audit.md](workspace-perf-a11y-audit.md) §2.1 |
| 生产构建 | — | 124 页、exit 0 | `tmp/build.log`（12-08） |
| 焦点对比 / 触控 | 焦点环几乎不可见；51/53 元素 <40px | 焦点环最低 14.03:1；390 宽最小 40px；reduced-motion 全覆盖 | `62e63d9` |

**LCP 已知瓶颈（说明，不是已完成项）**

1. 旧链路：`bridge.js` 等 4 个 API 全部返回后才注入 `app.js`，真实 LCP 被拖到 52.4s。
2. 现在：`app.js` 启动即注入、先画 5 张卡片骨架；岗位/收藏/画像/积分/简历**并行**，
   每块数据到达后走 `lxr:*` 事件增量重绘（`3600c5f`）。
3. 剩下的风险：骨架不是 LCP 元素，**真实卡片替换**才是。`/api/jobs` 冷 miss 16s 时 LCP 仍可能 >2.5s；
   同参命中缓存（6–8ms）时没有这个问题。所以「生产首屏 LCP」必须真量一次，不能拿 FCP 代替。

---

## 6. 数据质量（P1，引用覆盖率报告）

> 完整样本、Wilson 区间、复现脚本与限制：[job-field-coverage-report.md](job-field-coverage-report.md)（12-08 只读审计）。
> 截止日期另有专项：[job-deadline-coverage-2026-12-07.md](job-deadline-coverage-2026-12-07.md)。

| 字段 | 全库（facets 517,732） | 首屏 100 | 详情 20 | 口径 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| 薪资 · 本岗明示 | **14.16%**（73,315） | 4.0% | 0.0% | `salary_range` 非空；详情另有参考值 p50（20/20 有） | P1 |
| 截止日期 · 有效 | **0.20%**（1,045/513,641，12-07） | 0.0% | 0.0% | `valid_through` ≥ now；抽 0 条不意外（期望 0.2 条） | **P1** |
| Sponsor · 有结论 | 7.91%（yes 0.94% + no 6.97%） | 0.0% | 0.0% | `sponsorship ∈ {yes,no}`；UI 的 `likely` 依赖历史表，接口不返回 | **P1** |
| Sponsor · 显式 unknown | **92.09%**（476,792） | 100% | 100% | 字段存在、值是 unknown，不是缺失 | **P1** |
| 经验 · 数值 | 52.78% | 57.0% | 60.0% | `experience_min/max` 非空 | P1 |
| 工作方式 | 43.65% | 46.0% | 30.0% | `workplace_type` 非空，值域未归一 | P1 |
| 公司简介 · 有正文 | — | 32.0% | 35.0% | 另有 35% 是 `profile_status=pending` 空壳 | P1 |
| JD 正文 | — | 92.0% | 90.0% | `description` 非空 | — |

两条口径必须记住：

- **首屏 100 条不能代表全库**：这 100 条全部是 12-08 09:03–09:59 同一批采集（Finance 占 54%），
  薪资只有 4.0%，深页 11.0%，全库 14.16%——用首屏估全库会低估约 3.5 倍。
- **「有值」≠「可用」**：`employment_category` 100% 有字符串，但 41% 是显式「未知」；
  `company_profile` 70% 有对象，只有 35% 有正文。展示层目前对薪资/Sponsor/公司有「未注明」回退，
  对**工作方式与截止日期没有回退**，缺值时整段不渲染。

---

## 7. 相关文档

| 想知道什么 | 看哪份 |
| --- | --- |
| 怎么部署、nginx/systemd 怎么写、怎么回滚、怎么预检 | [workspace-app-deploy.md](workspace-app-deploy.md) |
| 移植路线、任务卡与上线标准 | [new-frontend-port-plan.md](new-frontend-port-plan.md) |
| 详情抽屉与 AI 选岗的产品/接口方案 | [job-detail-ai-match-plan.md](job-detail-ai-match-plan.md) |
| 岗位字段覆盖率与回填顺序（12-08 实测） | [job-field-coverage-report.md](job-field-coverage-report.md) |
| 截止日期专项（0.20% 怎么来的、怎么补） | [job-deadline-coverage-2026-12-07.md](job-deadline-coverage-2026-12-07.md) |
| 安全审计（XSS/鉴权/越权/头） | [workspace-security-audit.md](workspace-security-audit.md) |
| 演示数据与假交互清单（历史） | [workspace-demo-data-audit.md](workspace-demo-data-audit.md) |
| 性能与可访问性实测（改造前基线） | [workspace-perf-a11y-audit.md](workspace-perf-a11y-audit.md) |
| 本地怎么起两个服务 | `workspace-app/README.md`、[local-dev.md](local-dev.md) |
| 任务池与优先级 | [BACKLOG.md](BACKLOG.md) WIRE / ENG / DATA 组 |
