# Liorvix 全站评估：展示方式 · 信息架构 · 前端工程 · 后端边界

- 评审日期：2026-11-26
- 对象：`https://liorvix.com`（线上）+ `src/` 全量代码（本地 `dev`）
- 方式：**只读评审，未修改任何项目文件**
- 与上一次审计的关系：`docs/system-usability-audit-2026-08-13.md` 侧重"功能能不能跑通"（面试会话、网申权限、AI 超时等）。本次不重复其结论，聚焦**展示方式与信息架构**，并补充前端工程与后端边界两类问题。

---

## 0. 一页结论

**一句话诊断**
> 这套产品把"能力"讲得很清楚，把"岗位"藏得很深：首页首屏 6 张功能卡告诉用户"我们有什么 AI 功能"，却没有任何一条真实岗位；等用户终于点进岗位页，先撞上登录墙，登录后再看到的是一屏只有"标题＋公司＋4 个小徽章"的索引行，而薪资字段抓到了却从不显示、排序不可选、筛选不可分享——**用户既无法在列表上判断"这个岗位值不值得投"，也无法在任何一屏回答"我投到哪一步了"**。视觉层则是三套语言并存、深色模式与语言切换两个"看起来有、其实坏了"的开关。

**评分（10 分制，纯主观加权，仅用于横向比较）**

| 维度 | 分数 | 一句话理由 |
| --- | --- | --- |
| 展示方式（首屏/信息密度/决策支持） | **4.0** | 首屏是能力墙，岗位列表字段不足、无排序、无薪资 |
| 信息架构（导航/流程/状态） | **4.0** | 求职进展被拆成 5 个互不引用的工作区，收藏只写不读 |
| 视觉系统（一致性/主题/a11y） | **3.0** | 三套视觉语言 + 深色模式失效 + 语言切换不持久 |
| 前端工程质量 | **5.0** | 巨型 client 组件、i18n 320KB 单文件、CSS 重复定义 |
| 后端与数据边界 | **6.5** | 幂等/结算/审计做得扎实，但默认值是"放行"的 |

**最高价值的五件事（按投入产出排）**
1. 首页第一屏换成"今日可投 N 条岗位 + 3 条真实岗位卡 + 一句定位"，删掉首屏能力墙。
2. 岗位列表行补齐 5 个字段（地点·签证·薪资或"官网未公开"·截止·是否已投）+ 加排序 + 筛选写进 URL。
3. 开放匿名浏览前 20 条岗位与公开定价页（现在两者都直接跳登录）。
4. 修 3 个"看着能用其实坏了"的开关：深色模式、语言持久化、`dev-auth` 后门。
5. 驾驶舱接上申请台账与收藏，形成"收藏 → 待投 → 已投 → 面试"一条主线。

---

## 1. 证据与边界

### 1.1 已取得的实测证据

| 证据 | 位置 |
| --- | --- |
| 线上首页整页截图（1440×900 / 390×844，全页） | `tmp/ui-audit-prod/01-home/page-1440x900.png`、`page-390x844.png` |
| 线上 `/jobs`、`/login`、`/pricing` 截图 | `tmp/ui-audit-prod/02-jobs/`、`03-login/`、`04-pricing/` |
| 线上 `/submit-job`、`/extension` 截图 | `tmp/ui-audit-prod/05-submit/`、`06-extension/` |
| 本地 dev 首页移动端整页 | `tmp/ui-audit-20261126/01-home/page-390x844.png` |

截图工具为 oil-ui 的 `scripts/shoot.mjs`（真实 Chrome CDP，含对比度/小字/溢出/控制台错误/图片加载/动效检查）。**线上五页均"检查通过：无控制台错误、无横向溢出、无加载失败图片"**——说明下面列的问题不是渲染 bug，而是设计与信息架构问题。

### 1.2 明确没能验证的部分（请勿把我的推断当实测）

- **登录后页面（13 个 `AuthGuard` 页面）没有视觉实测**。本地 dev 实测：`/dashboard`、`/resume`、`/ai-match`、`/optimize`、`/mock-interview`、`/applications`、`/pricing` 等 12 个页面在真实浏览器里 4 秒后仍是**纯白屏**（服务端 HTML 只有 `AuthGuard` 的加载动画，客户端 chunk 已 200 返回但水合失败，疑似 dev 环境下自定义 server 接管 `upgrade` 导致 HMR 握手失败）。这部分改用**代码判定**，结论标注为"代码级"。
- **没有生产库访问**（本地 DNS 解析不到 `.env.local` 指向的 Supabase 项目）。因此"多少比例岗位缺薪资/截止/sponsor""岗位表 20 万行的实际查询计划"都无法给出统计，只能给字段策略结论。
- **未审计**：支付网关实现、ASR/TTS 实时链路、`api/admin/**` 大部分、extension/agent 目录。
- 文中引用三个并行只读子审计（信息架构 / 前端规范 / 后端边界）的条目，**关键结论我已逐条回到源码复核**；未复核的会标注 `[子审计]`。

---

## 2. 情况说明（一）：展示方式——这是你最该先改的部分

### 2.1 `P0` 首页首屏在讲"我们有什么功能"，没讲"今天有什么岗位"

**实测**（`tmp/ui-audit-prod/01-home/page-1440x900.png`）：1440×900 首屏内只有一个 logo、语言切换、Login 按钮，和 **6 张黑色能力卡**（AI Job Match / ATS Resume Optimize / Auto Application / Massive Job Resources / Personal Job Search Cockpit / AI Mock Interview）。首屏里：

- 没有一句"这是什么平台、给谁用"的标题（`src/app/home/page.tsx` 全文**没有 `<h1>`**）；
- 没有任何一条真实岗位、一个数字（岗位总量/今日更新/覆盖地区）；
- 没有主 CTA（整个首屏唯一可点的是右上角 Login）。

页面上第一个面向用户的解释性大标题出现在约 **2400px** 处（"Every step of your job hunt, handled"），也就是**滚动 3 屏之后**。移动端更极端：`01-home/page-390x844.png` 前 ~1500px 全是 6 张竖排黑卡。

**为什么这是问题**
- 求职平台的访客决策只有一句话："这里有没有我能投的岗位"。首屏没有岗位 = 访客无法在 5 秒内判断价值，只能靠读长文猜。
- oil-ui 的评审规则明确写着：**处理/挑选内容类页面，首屏第一行必须是内容本身，不是口号**。当前首页不但没有内容，连口号都没有，只有功能清单——这是"AI 生成页"最典型的形态。
- 对比自家 `/extension`（`tmp/ui-audit-prod/06-extension/page-1440x900.png`）：有 eyebrow、有 H1、有一句话定位、有三个步骤卡——**同一个产品，扩展页比首页更像首页**。
- 讽刺的是项目里已经有现成的 `src/components/job-stats-widget.tsx`（今日/本周更新数），全库 **0 处引用**。

### 2.2 `P0` 首页与产品主体不像同一个产品

| 页面 | 视觉语言 | 证据 |
| --- | --- | --- |
| 首页 | 纯黑白 + 一段深色长文 + 3D 轮播 | 截图；`home/page.tsx:36-38` |
| 岗位 / 简历 / 选岗 / 优化 | zinc 黑白灰（文档强制） | `DESIGN.md:50-65` |
| 模拟面试 | "视频会议"深色 | `DESIGN.md:40` |
| 提交岗位 | 品牌赤陶红按钮 | `tmp/ui-audit-prod/05-submit/page-1440x900.png` |
| 登录 | 无品牌、无 logo、居中白卡 | `tmp/ui-audit-prod/03-login/page-1440x900.png` |

`DESIGN.md` 定义的是赤陶 `#C46A4A` / 灰绿 / 米色暖色体系，但四个主功能页被文档要求"用极简黑白灰 zinc"，并且**要求在每个按钮调用点手动覆盖 hover 色**（因为全局 `accent` 是品牌灰绿）。这等于承认"基础组件的默认态不能共用"。用户视角：从首页点进去，背景从黑变白、按钮从黑变红、字体从衬线变无衬线。

另外两处自相矛盾：
- `src/app/home/page.tsx:36-38` 在白色页面里硬编码了一层 `<div className="dark ...">`，而**主题切换本身是坏的**（见 3.1）——结果是"首页永远深色、功能页永远浅色、点切换没反应"。
- 登录页有"Continue with GitHub"，但 `AGENTS.md` 声称支持 Google OAuth，实际没有 Google 入口。

### 2.3 `P0` 岗位页：字段不足 + 无排序 + 筛选不可分享 + 薪资永不显示

**a) 列表行只有 6 个字段**（`src/app/jobs/page.tsx:659-714`，我逐行看过）：标题、公司、经验、方向、岗位类型、发布时间。**地点、签证 sponsor、薪资、截止日期、是否已投——全部不在行内**。这三项恰恰是留学生筛岗的第一顺位。右侧有详情面板（`:717-764` 用 `JobBadges` 展示 9 个徽章），但**必须先点选左侧某一行才会出现**——扫 20 条岗位 = 20 次点击。竞品的做法是列表内同屏完成初筛。

**b) 薪资字段抓到了但从不渲染**：`Job` 接口声明了 `salary_range`（`src/app/jobs/page.tsx:36`），全文件**再无任何引用**；详情页也是"非空才显示"（`src/app/jobs/[id]/page.tsx:490-491`）→ 空值时静默消失。用户无法区分"官网没写""我们没抓到""抓到了没验证"。截止日期同理（`jobs.deadlineUnknown` 文案在词库里定义了，全库 0 引用）。

**c) 没有排序，且默认顺序是"伪随机"**：全文件无排序控件；请求固定带 `diverse=1`（`:941`），服务端/前端用 `diversifyJobs()` 按公司分桶 + FNV(页码) 哈希打散（`:210-247`）。后果：用户翻到第 2 页时看到的是重新洗过的公司轮换表，**无法回答"最新发布的在哪"、也无法判断某条是否已看过**。求职平台最基础的两个排序（最新发布 / 截止临近）都不存在。

**d) 筛选状态不进 URL**：五个筛选全在 `useState`（`:831-841`），全文件无 `useSearchParams`/`router.replace`（实测 grep 只有 `:928` 一处 `new URLSearchParams` 用于拼请求）。后果：复制链接给别人、刷新页面、从详情返回——筛选和页码全丢。更糟的是详情页会生成 `/jobs?company=...` 的"同公司岗位"链接（`jobs/[id]/page.tsx:1083`），而 `/jobs` 根本不读这个参数 → **死链**。

**e) 空态只有一句话**：`:1476-1479` 只有"暂无符合条件的岗位，请调整筛选条件"，没有逐项"移除某条件可得 N 条"，也没有跳 AI 选岗的出口（同页已有 `clearFilters` 却没接上）。

### 2.4 `P0` 岗位与定价对未登录访客完全不可见

**实测**：线上 `/jobs`、`/pricing`、`/login` 三张截图的字节数完全相同（22296 / 17874），即**未登录访问 `/jobs` 和 `/pricing` 看到的就是登录页**。HTTP 状态 200（不是 301/307），是客户端 `router.replace('/login')`。

- 接口层同样设卡：`src/lib/job-access.ts:18-24` 对无 token 请求返回 `401 AUTH_REQUIRED`。
- `/pricing` 本身就是"把 `BillingCenter` 包进 `AuthGuard`"（`src/app/pricing/page.tsx` 全文 4 行）。
- 同时 `src/app/layout.tsx:8-19` 又写着中文 SEO 描述和 8 个关键词——**想让搜索引擎收录，却连一条岗位都不给爬虫**。
- `App Router` 下 13 个页面套 `AuthGuard`，意味着其中任何一个都不产出可索引内容。

对一个冷启动的求职平台，这是把漏斗最上面一段直接掐掉：访客连"岗位长什么样、价格多少"都看不到，就必须先注册验证邮箱。

### 2.5 `P1` "求职进展"没有主线

- 驾驶舱的收藏数**硬编码为 0**：`src/app/api/dashboard/route.ts:808` `favorites: 0`；全项目**没有收藏列表页**，收藏按钮只写不读。
- 驾驶舱的行动链接里**没有一条指向 `/applications`**（`dashboard/page.tsx` 的行动列表只有 optimize / mock-interview / jobs / ai-match / resume）→ 用户投完岗回到驾驶舱，看不到自己投了哪些。
- 网申被拆成 3 个路由：`/applications`（默认 `records`）、`/auto-apply`（同一组件另一入口）、`/field-mappings`（`router.replace('/applications?tab=profile')`）。导航里同时出现"网申管理""自动网申""网申中心"三个名字。
- 岗位卡上的"添加"实际创建的是 `status='pending'` 的待投递记录（`api/applications/route.ts:55-56,124`），但驾驶舱的"本周投递"直接数 `applications.created_at` → **只是排队也被算成"已投递"**，进度被系统性夸大。

### 2.6 `P1` 首屏节奏与文案问题（视觉层）

1. **12 段 "Dear Student" 长信**（`home/page.tsx` 中部）：暗底、灰字、14px、无小节标题，移动端独占 ~1600px。这是品牌宣言，不是产品说明；用户在这里流失的概率远高于读完的概率。
2. **旋转 90° 的 accordion 图片条**：五个标签竖排旋转，"AI Job Match / ATS Resume Optimize / …"在移动端几乎不可读（`01-home/page-390x844.png` 中段）。
3. **定价滑块默认 "0 credits"、无刻度**：`pricing-slider-loops.tsx:8-16` 是"占位档位数据"（代码注释原话），初始 `sliderIndex=0` → 首屏看到"0 credits / Free"，滑块下面没有刻度、没有价格区间，用户无法建立"多少积分 = 多少钱 = 能干什么"的映射。
4. **登录页太素**：居中白卡、无 logo、无品牌、无社会证明、无"为什么值得注册"；左上只有一个语言切换，左下角在 dev 环境还有一个 `Preview success card` 调试按钮。
5. **原生 `alert()/confirm()` ≥59 处**（脚本统计，`src/` 下 `window.alert|window.confirm`）——不可样式化、不随语言切换、移动端表现差。
6. **无障碍**：图标按钮缺 `aria-label`（翻页箭头、面试主控按钮只有 `title`）；多处 `outline-none` 无 `focus-visible` 替代；`<html lang="en">` 写死而正文默认英文、可切中文。

---

## 3. 情况说明（二）：前端工程问题（都是"改起来便宜、影响很大"的类型）

### 3.1 `P1` 深色模式完全失效——切换只删 class，从不加

```ts
// src/lib/theme-context.tsx:24-27
useEffect(() => {
  document.documentElement.classList.remove("dark", "light");
  localStorage.setItem("theme", theme);
}, [theme]);
```

全库没有第二处 `classList.add("dark")`，`layout.tsx` 里也没有主题初始化脚本。后果：`globals.css:257-289` 的整套 `.dark` token、所有 `dark:` 变体**永不激活**；点主题按钮只改 localStorage 和图标。我已在线上截图确认页面始终是浅色。

### 3.2 `P1` 语言切换不持久——挂载时无条件覆写回英文

```ts
// src/lib/language-context.tsx:4720-4724
useEffect(() => {
  localStorage.setItem("locale", "en");
  document.documentElement.lang = "en";
  setLocaleReady(true);
}, []);
```

初始 state 为 `"en"`，挂载时**不看已存偏好**、直接写 `"en"`。后果：会话内点切换是生效的（`handleSetLocale` 改 state），但**刷新即回英文**，并且会覆盖其他标签页的选择。同时 `language-context.tsx` 是 **4756 行 / 320KB 的单文件**，zh-CN + zh-TW 各 1552 条，占三分之二，首屏全量下发却默认永不显示。

配套问题：
- 缺 key 时 `t()` 直接返回 key 本身（`:4742`）→ 英文模式下可能看到 `dashboard.phase.applying.urgent` 这种原文；而 `pnpm check:i18n` 只校验字面量 key，查不出来。
- 至少 10 个文件各自内联一套 `'zh-CN' | 'zh-TW' | 'en'` 词表（`login/page.tsx:32-38`、`field-mappings/page.tsx`、`application-list.tsx`），且英文/繁中翻译以**中文原句为 key**——服务端文案改一个字，翻译全部失效回落到中文。
- `src/components/**` 里还有 **5811 个硬编码中文字符**（`jobs-panel.tsx` 977、`usage-panel.tsx` 651、`login-signup.tsx` 506）。

### 3.3 `P1` 一个页面一个巨型 client 组件

| 文件 | 行数 | 备注 |
| --- | --- | --- |
| `src/app/mock-interview/page.tsx` | **4424** | 64 个 `useState`、27 个 `useEffect` 同处一个组件 |
| `src/app/optimize/page.tsx` | 2182 | 含静态 import 的 `docx` + `file-saver` |
| `src/app/dashboard/page.tsx` | 2180 | |
| `src/app/ai-match/page.tsx` | 1625 | |
| `src/app/jobs/page.tsx` | 1411 | 列表+详情+筛选+分页全在一起 |
| `src/lib/language-context.tsx` | 4756 | 单文件词库 |

且 **46 个页面里 32 个整页 `'use client'`**（含 `/home`、`/pricing`、`/showcase`、`/login`）：营销页没有一行能在服务端产出有意义 HTML，首屏必须先下 JS。

### 3.4 `P1` `globals.css` 的重复与死代码（改这里最容易"改了没反应"）

- `:10-29` 的 HSL 三元组 token 块**是死代码**（被 `:183-216` 的 oklch 块同名覆盖）；
- `.light-scope`（`:219-255`）**逐行复制了一整份 token 表**，再靠 `:130` 的 `:not(.light-scope *)` 变体把 dark 排除——11 个主页面靠它钉死浅色；
- 重复 `@utility`：`:71/:84`（via-terracotta-500）、`:46/:88`（to-beige-500）、`:37/:92`（from-terracotta-600）；
- 重复 `@keyframes` 与动画类：`:359/:442`（float，两处数值不同）、`:379/:460`；
- `prefers-reduced-motion` 只覆盖 2 个类（`:501-507`），`animate-float / pulse-glow / shimmer / aurora` 这些无限动画**不降级**；`:438` 有 `transition: all 0.3s`；
- `body[data-job-sync-dashboard='true'] .text-xs { font-size: .875rem }`（`:520-523`）用一页的偏好改全站字号。

### 3.5 `P2` 其它工程债

| 问题 | 位置 |
| --- | --- |
| 构建不查类型（`typescript.ignoreBuildErrors: true`） | `next.config.ts` |
| 进度条定时器在请求失败时泄漏（`try` 内建、`try` 内清） | `optimize/page.tsx:1271-1289` |
| 面试轮次倒计时 interval 卸载时不清 | `mock-interview/page.tsx:1170-1198` |
| 重型 `docx` 静态进 `/optimize` 首屏 | `optimize/page.tsx:49-50` |
| 零引用依赖：`jspdf`、`html2canvas`、`date-fns`、`@splinetool/react-spline`（`splite.tsx` 本身也无人引用） | `package.json` |
| 缺 `color-scheme` / `themeColor`（原生控件不随主题） | `globals.css`、`layout.tsx` |
| `Empty` 空态组件 0 引用，6 处表里各手写一遍 | `components/ui/empty.tsx` |

---

## 4. 情况说明（三）：后端与数据边界（挑与"用户可见风险"相关的）

> 数据层的"硬骨头"其实做得不错：面试轮次用 `claim_interview_request`/`commit_interview_turn` 做乐观锁 + 幂等键、结算走 `complete_billing_order` RPC + webhook 幂等表、积分 `reserve/settle` 记账、`ai_usage_events` 全量成本快照、管理员权限矩阵 + 审计、SSRF 防护带 DNS 校验与 IP 固定。**问题集中在"默认值"：默认放行、默认关闭、默认不限流。**

### 4.1 `P1` 非生产环境存在"零凭据登录成真实用户"的后门（我已复核）

```ts
// src/lib/auth-server.ts:27
if (isLocalDevAuthEnabled() && (hasLocalDevAuthHeader(request) || isLocalDevAccessToken(accessToken) || !accessToken)) {
```

`isLocalDevAuthEnabled()` 的判定是 **`NODE_ENV !== 'production'`**（`dev-auth.ts:10-12`）——不是显式开关。并且 `resolveLocalDevUserId()`（`dev-auth.ts:54-66`）会去 `resumes` 表里取**最新一条已确认分层简历的真实 `user_id`** 来冒充。

- 后果 A：任何 **staging / preview / beta** 部署（或任何没设置 `NODE_ENV=production` 的运行实例）上，**不带头也能读写某位真实用户**的简历、面试、网申。
- 后果 B：本地 `.env.local` 指向的库如果不是本地库，那么本地开发会直接以某个真实用户身份操作数据。
- 建议：改成显式 `DEV_AUTH_ENABLED=true` **且** `NODE_ENV==='development'` 双条件；删掉"从 DB 探测真实 user_id"的逻辑。

### 4.2 `P1` AI 成本闸门默认关闭，`ai/*` 路由不限流

- `credits.ts:43-45`：`CREDITS_ENFORCED` 不是 `true` 就不扣分；`:64-66` local-dev 直接返回 false；`:111-127` 拿不到用户/未强制时 `reserveCredits` 返回 `null` = 放行。
- `api/ai/optimize`、`ai/optimize/score` **完全没有** `consumeAuthRateLimit`；`ai/match` 只对 `preview=true` 限流。
- 叠加 4.1：非生产环境任何人都能不限次循环调付费模型。

### 4.3 `P2` 其它值得排进 backlog 的项

| # | 问题 | 位置 |
| --- | --- | --- |
| 1 | `/api/upload/logo` 无鉴权、无速率限制，接受 SVG 并转 base64 data URL 返回 | `api/upload/logo/route.ts:3-38` |
| 2 | 岗位目录接口 `/api/interview/jobs` 无鉴权，可绕过 `/api/jobs` 的登录门槛，还带 `public, max-age=300` | `api/interview/jobs/route.ts:14-19, 89-131` |
| 3 | IP 限流取 `x-forwarded-for` **第一段**，可伪造头绕过 | `auth-server.ts:68-70` |
| 4 | 错误契约 4 套并存（`{error}` / `{error,retryable}` / `{data,error:{code,message}}` / `{error,code}`） | `jobs/route.ts:476`、`middleware.ts:38`、`billing/orders/route.ts:39` |
| 5 | 上游异常 message 原样回给客户端（含表名/网关细节） | `ai/match/route.ts:1167-1170`、`interview/jobs/route.ts:127` |
| 6 | 简历列表/网申列表是 `select('*')` 全表无分页 | `api/resume/route.ts:25-28`、`api/applications/route.ts:18-26` |
| 7 | 岗位详情 GET 会触发外网抓取、失败后直接改 `is_active=false`（普通用户请求能改岗位生命周期，且无并发去重） | `api/jobs/[id]/route.ts:94-196` |
| 8 | 数据库异常统一伪装成 404"岗位不存在" | `api/jobs/[id]/route.ts:84-89` |
| 9 | 模块级缓存只增不删，且每 5 分钟全表拉 `company_logos` | `api/jobs/route.ts:20-25`、`api/jobs/[id]/route.ts:48-61` |
| 10 | 面试每轮 `select('*')` 拉整场 `messages` JSONB | `api/interview/chat/route.ts:710-712` |
| 11 | `ai/optimize` 历史接口 N+1 | `api/ai/optimize/route.ts:376-400` |
| 12 | 评分接口把简历原文裸拼进 prompt（未套 `untrustedBusinessDataBlock`） | `api/ai/optimize/score/route.ts:62-81` |
| 13 | `ai/match` 的 shortlist 分支是死代码（`requestedJobIds` 声明后从未赋值） | `api/ai/match/route.ts:550, 687-710` |

---

## 5. 严重度总表

| 级别 | 数量 | 清单 |
| --- | --- | --- |
| **P0**（不改就白做增长） | 4 | 首屏无岗位/无 H1；岗位列表字段+排序+URL；岗位与定价登录墙；首页与产品主体视觉断裂 |
| **P1**（明显影响体验/成本/一致） | 12 | 求职主线断裂；长信与旋转卡；定价滑块占位；登录页无品牌；alert()；a11y；深色失效；语言不持久；巨型组件；CSS 重复；dev-auth 后门；AI 闸门 |
| **P2** | 13 | 见 3.5 与 4.3 |
| **P3** | 6 | `Empty` 组件弃用、`!important` 补丁、孤儿组件、后台硬编码中文、单行巨型 JSX、`select('*')` 收尾 |

---

## 6. 改进方案

> 原则：**先止血（便宜）→ 再换展示（见效）→ 最后收系统（防复发）**。每个阶段都有可验收的标准，避免"改完感觉好了"。

### 阶段 0：止血（1–2 天，不动视觉）

| # | 动作 | 文件 | 验收 |
| --- | --- | --- | --- |
| 0.1 | 修主题：effect 里 `classList.toggle("dark", theme==="dark")` | `lib/theme-context.tsx:24-27` | 点切换页面真的变暗；刷新保持 |
| 0.2 | 修语言：挂载先读 `localStorage`/`navigator.languages`，删掉强制写 `"en"` | `lib/language-context.tsx:4720-4724` | 切中文后刷新仍是中文；其他标签页同步 |
| 0.3 | dev-auth 变显式双开关，删 `resolveLocalDevUserId` 的真实用户探测 | `lib/dev-auth.ts:10-12,54-66`、`auth-server.ts:27` | `NODE_ENV=production` 或不含 `DEV_AUTH_ENABLED` 时，无 token 请求 `/api/resume` 返回 401 |
| 0.4 | AI 统一闸门：给 `api/ai/**`、`api/interview/**` 加 DB 限流；`CREDITS_ENFORCED` 默认 true | `api/ai/*`、`lib/credits.ts:43-45` | 同一用户 1 分钟内第 N+1 次请求返回 429 |
| 0.5 | `/api/upload/logo` 加登录+管理员+限流，去掉 SVG | `api/upload/logo/route.ts` | 匿名请求 401；SVG 415 |
| 0.6 | 打开 `typescript.ignoreBuildErrors` 前先跑一次 `pnpm ts-check` 记录基线 | `next.config.ts` | 得到错误数量与文件清单（决定后续是否能在 CI 打开） |

> 0.1–0.3 合计约 40 行改动，但直接消除"三个假开关"和一条越权路径。

### 阶段 1：展示层重构（1–2 周，这是回答你"展示方式有没有问题"的正面方案）

**1.1 首页第一屏改成"岗位"，而不是"功能"**（改 `src/app/home/page.tsx`）
- 首屏结构：一句定位（H1）+ 一行硬数据（今日新增 N / 总量 M / 覆盖 K 个地区）+ **3 条真实岗位卡**（复用岗位列表行组件）+ 一个主 CTA（"浏览全部岗位"）+ 一个次 CTA（"用 AI 帮我选岗"）。
- 数据来源：接现成的 `job-stats-widget` + 一个**公开只读**的 `GET /api/jobs?limit=3&sort=posted_at`（见 1.3）。
- 把 6 张能力卡下移到第二屏，做成一行图标条而不是 3×2 大卡。
- 删掉或折叠 "Dear Student" 长信（移到 `/about`）。
- 验收：1440×900 首屏内能读到"N 条今日岗位 + 3 条岗位标题/公司/地点"，且 H1 唯一。

**1.2 岗位列表变成"可初筛"的列表**（改 `src/app/jobs/page.tsx:659-714`）
- 行内补 5 个字段：`城市·国家` / `是否 sponsor` / `薪资 或 "官网未公开"` / `截止 或 "滚动招聘"` / `已投/待投状态`。
- 加排序：最新发布（默认）/ 截止临近 / 经验匹配；写进 URL（`?sort=posted_at`）。
- 筛选、页码、选中行全部进 query string；首次加载解析；详情页"同公司岗位"链接因此生效。
- 空态：显示"当前 X 个条件命中 0 条"，逐项给出"移除该条件可得 N 条" + 一键清除 + 跳 AI 选岗。
- 薪资/截止统一三态渲染：已核实值 / "官网未公开" / "暂未同步"，**永不静默省略**。
- 验收：20 条岗位初筛点击 ≤ 3 次；复制列表 URL 打开后筛选一致；0 结果页有出口。

**1.3 开放匿名浏览（漏斗最上端）**
- `GET /api/jobs` 增加匿名白名单：返回前 20 条**脱敏**岗位（不含 `job_url`、不含 AI 评分、IP 限流 60 次/分），详情页匿名可看前 N 条。
- `/jobs` 与 `/jobs/[id]` 去掉 `AuthGuard`，"申请官网/自动网申/AI 评分"这些动作才要求登录。
- `/pricing` 拆成**公开价格页**（套餐、积分含义、FAQ）+ 登录后的 `BillingCenter`。
- 验收：未登录访问 `/jobs` 能看到岗位列表与详情；`view-source` 有真实岗位文本（SEO 可索引）；未登录点"申请"弹登录。

**1.4 把求职进展做成一条主线**
- 驾驶舱顶部加五段漏斗：收藏 → 待投递 → 填写中 → 已投递 → 面试（每段带具体岗位，可点进去）。
- 修 `favorites` 计数（`api/dashboard/route.ts:808`），新增 `/favorites` 或把收藏并入"待投递"视图。
- 驾驶舱行动区加 `/applications` 入口。
- 网申三个路由合并为 `/applications` 一个页面 + 三个 tab（开始申请 / 我的申请 / 求职档案），删掉 `/auto-apply`、`/field-mappings` 的重定向残留。
- "添加"改文案为"加入待投递"，驾驶舱"本周投递"只统计 `status='submitted'`。
- 验收：用户能在驾驶舱一屏内回答"我投了哪些、卡在哪一步"。

**1.5 统一品牌底座**
- 首页去掉硬编码 `dark` 容器；`/login`、`/submit-job` 套同一套 Header/Footer 与品牌色；给 mono 页面定义第二个 Button variant（而不是在每个调用点手写 `hover:bg-zinc-100`）。
- 验收：任意两个页面并排截图，配色与圆角规则一致。

### 阶段 2：系统收敛（3–4 周，防复发）

1. **设计 token 单一来源**：删 `globals.css:10-29` 死块；`.light-scope` 从"复制整份 token"改为 `data-surface="light"` 只继承不改写；删重复 `@utility`/`@keyframes`；`transition: all` 改 `transition-colors`/`transition-[transform,opacity]`；`prefers-reduced-motion` 覆盖所有 `animate-*`；补 `color-scheme` 与 `themeColor`。
2. **拆巨型组件**：先拆 `mock-interview`（设置 / 通话 / 字幕 / 控制栏 / 报告 五个组件 + `useInterviewSession` reducer），再按同一模式拆 `optimize`、`dashboard`、`ai-match`。
3. **i18n 收敛**：合并页面内词表进中央词库；`t()` 缺 key 时在 dev 环境抛错；`check:i18n` 覆盖动态 key 与服务端返回 key；词库按语言 `import()` 拆包（首屏少 ~200KB）。
4. **工程门槛**：`tsc --noEmit` 进 CI（先在阶段 0 拿到基线）；ESLint 加 `jsx-a11y`；Playwright 冒烟 5 条关键路径（首页→岗位→登录→驾驶舱→定价）；bundle 体积预算。
5. **可观测**：统一 `apiError(code, message, status)`；请求级 `requestId` 贯穿日志；AI 用量与成本看板接 `ai_usage_events`。

**阶段 2 验收表**

| 项 | 目标 |
| --- | --- |
| 最大单文件行数 | ≤ 800（当前 4424） |
| 整页 `'use client'` 页面数 | ≤ 8（当前 32/46） |
| `alert()/confirm()` | 0（当前 ≥59） |
| i18n 硬编码中文（组件层，用户可见） | 0（当前 5811 字符） |
| `globals.css` 重复 token/utility/keyframes | 0 |
| 匿名可索引页面 | ≥ 3（首页、岗位列表、岗位详情） |

---

## 7. 需要你拍板的三件事（会影响方案取舍）

1. **岗位要不要允许匿名浏览？** 我建议：允许前 20 条 + 详情脱敏，动作类（申请外链、AI 评分、自动网申）才要求登录。这是把冷启动漏斗从"注册才看得到东西"改成"看得到再注册"。
2. **定价页要不要公开？** 我建议公开套餐与积分含义，把"购买"留在登录后。现在 `/pricing` 直接跳登录，等于把价格藏起来。
3. **首页主视觉用"今日岗位"还是继续用 3D 轮播？** 我建议岗位。3D `HaloReel` 可以留着做第二屏的品牌氛围，但不要占首屏。

---

## 8. 接下来可以做（选一个我就开工）

1. **（推荐）直接做阶段 0 的 6 项止血**，约 1–2 天，改完给你一份 before/after 截图对照；然后再进入首页与岗位页的展示重构。
2. **只做"首页 + 岗位列表"两页的展示重构**，跳过止血项——视觉变化最快，但深色/语言/dev-auth 的问题会留着。
3. **先出 2–3 个首页首屏方向的同屏对比稿**（真实岗位式 / 数据看板式 / 品牌叙事式），你看完再定，再动代码。

---

*本报告为只读评审产物，未修改任何项目文件。截图与证据目录：`tmp/ui-audit-prod/`、`tmp/ui-audit-20261126/`（临时目录，可在评审结束后删除）。*