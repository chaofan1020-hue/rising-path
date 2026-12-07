# 工作台 HTML 跑通与上线计划（WIRE）

> **类型**：B 手册（执行计划）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md) §4.1 W3「前端入口」
> **失效日期**：2027-01-31（季度结束归档）
> **日期**：2026-12-07 · **状态**：执行中（WIRE-01/02/03 已完成，WIRE-04 进行中）
>
> **12-07 拆分**：工作台已从 `public/workspace/` 迁出为**独立项目** `workspace-app/`
> （`node server.mjs`，默认 5300），自己做静态服务并把 `/api/*`、`/login*` 反代到旧站
> （默认 5200）。旧站 `next.config.ts` 的 `/workspace` rewrite 与其 Cache-Control 已删除，
> 旧站只剩 API 与原有页面。下文凡涉及 `public/workspace/`、`/workspace/` 的路径均为
> 拆分前的历史描述，当前入口是 <http://127.0.0.1:5300/>；详见 `workspace-app/README.md`。
>
> **进展**：`/workspace/` 已可本地打开，8 视图正常、控制台 0 报错；`index.html` 42KB + `style.css` 101KB + `app.js` 185KB。桥接层已接通 `/api/jobs`：首屏 100 条真实岗位、真实总数 51 万+，演示数据不再出现。**搜索已走服务端**（`engineer` → 107,904 条）；**列表可增量加载**（100 → 200，按 `offset` 追加）；**地区/职能/签证筛选已走服务端**（美国 167,012 → 美国+SDE 41,602 → 再加 sponsor 409；刷新后条件与结果都保留）；**收藏已接 `/api/favorites`**（GET 回填，POST/DELETE 同步；本地只读代理下回退本机并提示）；**简历列表已接 `/api/resume`**；**简历上传已接**（POST `/api/resume` → 轮询 `processing_status` 到 `needs_confirmation` → 写回资料与列表；本地只读代理下自动回退本机解析）；**简历删除已接**（DELETE `/api/resume/[id]`，404/本地只读时从本机移除）；**ATS 优化已接**（POST `/api/ai/optimize` → `change_items` 左右对比 → PATCH 保存采纳结果；本地只读回退演示优化）；**账号与简历画像已接**（姓名/School/Major/届别/签证/意向角色从真实简历来，演示身份“李同学”不再出现，岗位卡显示匹配度）；**积分余额与流水已接**（余额 268、6 条流水、累计扣 32 分）；**消息中心改为空态**、**设置页邮箱接真实账号**；**移动端全视图已修**（360–1440 无横向溢出；积分流水与简历操作在 390 宽重排；底部导航徽标不再挤占；安全区内边距）；**可访问性**（跳到主内容、键盘焦点环、toast `aria-live`、导航可用键盘进入、装饰图标 `aria-hidden`）。剩余届别/方式/薪资/技能仍为本地过滤；AI Mock 待接。
> **目标文件**：`new_front/liorvix-jobs.html`（6,029 行、8 个视图：jobs / ats / mock / pts / me / resume / msg / set）
> **本地环境**：[local-dev.md](local-dev.md)（http://localhost:5200，只读代理 5439，dev-auth 自动登录）

---

## 0. 目标（先写死验收）

**本地** `http://localhost:5200/workspace/` 打开这个工作台，做到：

1. 8 个视图都能切换，页面不白屏、控制台无报错。
2. 所有数据来自现有接口：岗位、简历、ATS、面试、积分、账号——**没有 `JOBS_DEMO` / `ME_DEF` / `ATS_KW` 这类演示常量**。
3. 登录态复用现有系统：本地 dev-auth 直接进；生产未登录跳 `/login`，401 回登录。
4. 空态、错误态、加载态都有，不是"转圈到底"或"假成功"。
5. 手机 390、桌面 1440、亮/暗、中/英都不破版。
6. 达到上线标准清单（§6），可以替换旧工作台入口。

---

## 1. 为什么现在跑不通（证据）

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

```
现有 Next 应用
├─ public/workspace/           ← 新前端（HTML + CSS + JS，原样保留观感）
│   ├─ index.html             结构 + 样式（从原型拆出）
│   ├─ app.js                 原型交互逻辑（从内联脚本抽出，便于编辑）
│   └─ assets/                字体、图片
├─ /api/*                     现有 127 个接口，一行不改
└─ next.config.ts             /workspace 重写 + no-store
```

三条原则：

1. **UI 不动**：HTML 结构、CSS、视觉全部保留；只换数据来源。
2. **只改数据函数**：206 个函数里真正要动的约 20 个（附录 A 有清单），其余不碰。
3. **接口不动**：全部复用现有 API；同源调用，不需要 CORS、不需要新服务。

> 这条路 2 周左右能上线；后续若想 React 化，可以逐视图替换，不阻塞上线（§10）。

---

## 3. 托管与登录（先解决"跑起来"）

- 文件放 `public/workspace/`，访问路径 `/workspace/index.html`；`next.config.ts` 加 rewrite：`/workspace` → `/workspace/index.html`。
- 同源，所以 `fetch('/api/jobs')` 直接可用。
- **本地**：`NODE_ENV !== 'production'` 且 `LOCAL_DEV_AUTH !== 'false'` 时，服务端接受无 token 请求并注入开发用户——本地桥接层可以完全不处理登录。
- **生产**：会话存在 `localStorage['liorvix.auth.session.v1']`，桥接层读出 `access_token` 放进 `Authorization: Bearer`；遇到 401 清会话并跳 `/login`。
- 原型已支持 hash 路由（`#ats`、`#mock`），深链可用；不需要额外路由改造。
- `next.config.ts` 的 `headers()` 把 `/workspace` 加进 `privatePages`（`private, no-store`）。

---

## 4. 阶段与任务卡（WIRE-01 ~ WIRE-14）

### P0 托管与拆文件（1.5 天）——先看到"原样能跑"

**WIRE-01 · 静态托管（0.5d）**
- 动作：复制 HTML + assets 到 `public/workspace/`；加 rewrite；删掉两个不存在的 `<script src>`（内联演示数据可先保留，保证不白屏）。
- 验收：`/workspace/` 能打开；8 个视图可切换；主题切换正常；控制台 0 个 404/报错。
- 回滚：删目录 + 删 rewrite。

**WIRE-02 · 拆出 app.js / style.css（1d）**
- 动作：把内联 `<script>` 抽成 `app.js`、`<style>` 抽成 `style.css`（纯机械搬运，不改逻辑）；`node --check app.js` 通过。
- 验收：页面与拆前逐像素一致；8 视图正常；`app.js` 可被格式化与检索。
- 回滚：恢复单文件（git revert）。

### P1 桥接层与岗位数据（3 天）——第一口真数据

**WIRE-03 · 桥接基座（1.5d）**
- 新增 `public/workspace/bridge.js`，在 `app.js` 之前加载，暴露 `window.LXR`：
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

**WIRE-10 · 状态与错误统一（0.5d）**：所有接口调用走 `LXR.api`，统一 toast + 重试；去掉假延迟（`setTimeout` 模拟）。
**WIRE-11 · 鉴权与安全（1d）**：
- 生产：无会话跳 `/login`；401 清 `liorvix.auth.session.v1`。
- XSS：审计所有 `innerHTML` 插值，必须经过已有的 `esc()`（公司名、标题、JD、标签）；外链加 `rel="noopener noreferrer"`。
- `next.config.ts` 加 `/workspace` no-store；必要时加 CSP。
**WIRE-12 · 主题/语言/响应式（0.5d）**：
- 主题：原型用 `lrx_theme` + `data-theme`，现有应用用 `theme` + `.dark`；桥接层双向同步，避免两个页面主题不一致。
- 语言：复用原型自己的中英切换；刷新保持。
- 390/768/1440 走查，触控目标 ≥44px。
**WIRE-13 · 性能与可访问性（0.5d）**：列表分批渲染、图片懒加载、LCP < 2.5s；键盘可操作、焦点可见、对比度 AA。

### P4 切换与回归（1 天）

**WIRE-14 · 切入口与冒烟**
- `next.config.ts` 把旧入口 308 到 `/workspace/#jobs`（`/jobs`、`/resume`、`/optimize`、`/mock-interview`、`/account`、`/account/credits`）。
- 冒烟 5 条：打开工作台、切 8 视图、列表筛选、收藏、退出再登录。
- 回滚：删 redirect，旧页仍在。

---

## 5. 视图接线总表（函数级）

| 原型函数 | 现在 | 改成 |
| --- | --- | --- |
| `baseList()` | 读 `JOBS_DEMO` | `LXR.jobs`（`GET /api/jobs`） |
| `loadFilters()` | 本地常量 | `GET /api/jobs/filters` |
| `renderJobs()` / `renderPager()` | 内存过滤 + 本地分页 | 接口分页/总数 |
| `sameFavJob()` / `isSaved()` | localStorage 假收藏 | `GET/POST /api/favorites` |
| `apply()` / `applyMini()` / `inQueue()` | 本地队列 | `GET/POST /api/applications` |
| `renderRes()` / `upRun()` / `doRemove()` | `ME_DEF` | `GET/POST/DELETE /api/resume` |
| `startOpt()` / `optScore()` / `renderAts()` | `ATS_KW` 假评分 | `POST /api/ai/optimize` |
| `startSim()` / `say()` / `finishSim()` | `MOCK_W` 假对话 | `POST /api/interview/chat` |
| `renderPoints()` / `spendPoints()` | `PTS_COST` | `GET /api/credits` |
| `initMe()` / `paintMe()` / `setMeField()` | `ME_DEF` | `GET/PATCH /api/account/profile` |

> 以上函数名来自原型源码；接线时只改这些函数的内部实现，不动它们的调用方和 DOM 结构。

---

## 6. 上线标准（清单）

| # | 标准 | 验证 |
| --- | --- | --- |
| 1 | 无演示常量 | `rg "JOBS_DEMO|ME_DEF|ATS_KW" public/workspace` 为空 |
| 2 | 8 视图可达 | 逐视图点一遍 + 刷新 |
| 3 | 真数据 | 岗位/简历/ATS/面试/积分/账号逐项对照旧站 |
| 4 | 登录 | 未登录跳 `/login`；401 清会话；dev 免登录 |
| 5 | 三态 | 空/错/加载各有可见状态 |
| 6 | 安全 | `innerHTML` 插值全转义；外链 `noopener`；无 `eval` |
| 7 | 主题/语言 | 亮暗、中英、刷新保持 |
| 8 | 响应式 | 390 / 768 / 1440 无横向滚动 |
| 9 | 性能 | 首页/列表 LCP < 2.5s，CLS < 0.1 |
| 10 | 可访问性 | 键盘可完成主流程；焦点可见；对比度 AA |
| 11 | 冒烟 | 5 条通过（§4 P4） |
| 12 | 回滚 | 删 redirect 即可回旧站，演练一次 |

---

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 6,000 行单文件改起来容易互相踩 | WIRE-02 先拆成 `app.js`/`style.css`；一个函数一个 commit；改前先 `node --check` |
| `innerHTML` 注入（公司名/JD 来自外部） | 全部走 `esc()`；审计一次；必要时加 CSP |
| 原型没有错误态，接口失败会卡住 | WIRE-10 统一封装，失败 toast + 重试 |
| 主题/语言键与主站不一致 | 桥接层双向同步 `theme` ↔ `lrx_theme`、语言键 |
| 本地只读，写操作（收藏/投递/上传）验不了 | 先做只读视图；WIRE-05/06 的写操作等可写开发库，或先禁用并提示 |
| 一次性替换 8 个视图太大 | 按 WIRE 顺序逐视图验收；每个视图独立 commit、可单独回退 |
| 生成式代码难维护 | 桥接层隔离接口；后续可逐视图 React 化，接口和字段不变 |

---

## 8. 本地怎么跑

```powershell
# 代理已在跑（5439）时：
$env:PORT='5200'; $env:JOBS_AUTO_WORKER='false'; $env:APPLICATION_PROFILE_AUTO_WORKER='false'; pnpm dev
# 打开
http://localhost:5200/workspace/
```

- dev-auth 自动登录，岗位是真实 34 万库。
- 收藏/投递/上传会被只读代理拦截——这是预期，不是 bug。
- 每个视图完成后截图存 `output/workspace/`，作为回归基线。

---

## 9. 第一周

| 天 | 做什么 | 你能看到 |
| --- | --- | --- |
| 周一 | WIRE-01 托管 + 体检 | `/workspace/` 能打开，8 视图能点 |
| 周二 | WIRE-02 拆文件 | 页面不变，代码可维护 |
| 周三–周四 | WIRE-03 桥接 + WIRE-04 岗位真数据 | 列表显示真实岗位、真实分页 |
| 周五 | WIRE-05 筛选/收藏/已投 | 搜索/筛选/收藏可用（写操作视代理而定） |

---

## 10. 后续（不阻塞上线）

上线稳定后，可逐视图把 `app.js` 里的一块换成 React 组件，接口与字段不变；替换一页删一页，直到整个工作台 React 化。届时不需要再动后端。

---

## 附录 A · 要改的函数清单（约 20 个）

数据源：`baseList`、`loadFilters`、`saveFilters`、`meData`、`initMe`
列表：`renderJobs`、`jobHTML`、`renderPager`、`renderFilterBar`、`renderFilterBody`、`findJob`
收藏/投递：`sameFavJob`、`isSaved`、`apply`、`applyMini`、`inQueue`、`markDone`
简历：`renderRes`、`upRun`、`readResume`、`parseResume`、`saveRes`、`doRemove`
ATS：`startOpt`、`optScore`、`optChanges`、`renderAts`、`runByResId`
面试：`startSim`、`say`、`simStep`、`finishSim`、`scoreAns`
积分/账号：`renderPoints`、`spendPoints`、`paintMe`、`setMeField`
启动：IIFE 末尾的初始渲染（包进 `LXR.boot()`）

## 附录 B · 回滚

- 单视图：`git revert` 该次提交；其余视图不受影响。
- 整页：删 `public/workspace/` 与 rewrite，旧站原样。
- 生产：`pnpm run deploy:prod -- --rollback <tag>`。
