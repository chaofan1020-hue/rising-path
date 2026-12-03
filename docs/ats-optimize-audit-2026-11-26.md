# ATS 简历优化页（`/optimize`）审计报告 v2 · 含视觉实证

> 范围：只审 `/optimize` 及其直接依赖（`src/app/optimize/page.tsx`、`src/components/optimize/*`、`src/app/api/ai/optimize*`、`src/app/api/ai/translate-resume*`）。
> 性质：**只读评审**。没有改产品代码，没有调用真实模型，没有读写数据库。
> 更新：2026-11-26 11:50 —— 补齐全套真实截图（桌面 1440×900 / 移动 390×844），v1 里靠代码推断的结论已逐条用截图复核。

---

## 1. 结论

功能是齐的，**形态是错的**，而且错的不是配色，是**首屏分配的注意力**：

> 打开页面，桌面第一屏（900px）里 **0 个可操作控件**；移动第一屏（844px）同样 **0 个控件**。「开始优化」按钮在桌面位于 **y=1361**（超出首屏 461px），移动位于 **y=1342**（超出 498px）。历史记录卡一口气吃掉首屏 48% 的高度，而真正的配置区要滚两屏才开始。

同时新增两类硬伤：
- 界面上出现了**没被替换的模板变量原文**：`JD linked · {count} chars`（截图 03 可见）。
- 打开任何页面，只要 `/api/account/profile` 返回结构不对，**整个应用白屏**（实测堆栈指向 `account-center.tsx:124`）。

数量：**P0 × 7（前端 5 / 后端 2）· P1 × 21 · P2 × 14**。

---

## 2. 取证方法

### 2.1 截图怎么拿到的（v1 卡在这里，现已解决）

v1 只能读代码，原因是：用 `127.0.0.1:5099` 访问时 **Next 16 把 dev 资源（含客户端 bootstrap/HMR）判定为跨源并拦截**，日志原文：

```
⚠ Blocked cross-origin request to Next.js dev resource /_next/webpack-hmr from "127.0.0.1".
  To allow this host in development, add it to "allowedDevOrigins" in next.config.js
```

于是页面永远停在 SSR 首帧的 payload 里（`AuthGuard` 的 loader），任何页面都不水合。**改用 `http://localhost:5099` 后一切正常**，不需要改 `next.config.ts`。这条值得写进项目的本地开发说明，否则每个新人都会撞一次「白屏」。

取证链路：`next dev --webpack -p 5099` + `playwright-core` + 真实 Chrome（headless），用 `page.route('**/api/**')` 提供受控数据（简历 2 份、收藏岗位 5 个、历史 5 条、3 条变更、一份 61→84 的评分），不连库、不调模型。

- 控制台错误：**0**
- 未匹配的请求：**0**（v1 时匹配不到 `/api/account/profile`，正是它导致白屏，见 P0-7）
- 截图：`docs/audit-2026-11-26/`（11 张）+ `evidence.json`（DOM 度量原始数据）

### 2.2 证据等级

| 标记 | 含义 |
|---|---|
| **[图]** | 截图中可直接看到 |
| **[量]** | `evidence.json` 里的实测数值 |
| **[码]** | 源码行号，可复核 |
| **[待确认]** | 需要你在真实环境复核 |

---

## 3. 需求分析（不变部分，压缩）

| 维度 | 事实 |
|---|---|
| 用户 | 海外留学生，不懂 ATS，不知道自己简历为什么没回音 |
| 入口 | 常从 `/resume`、`/jobs` 带 `?resumeId=&jobId=&company=&position=` 进来 |
| 真实目标 | **「让这份简历通过这家公司这套 ATS，并且我知道改了哪、为什么改」** |
| 核心资产 | ① ATS 分数 ② 逐条变更与理由 ③ 可交付的最终文件 |
| 失败成本 | 拿错版本投递 = 浪费一次机会；被假进度骗着等 45 秒 = 直接流失 |

正确链路是**循环**不是交易：
`选简历 → 定岗位 →（可选）贴 JD → 优化 → 看分数与差异 → 逐条取舍 → 改 → 导出 → 回来再改`

现状把「看分数与差异 / 逐条取舍 / 改」这三步全塞进一个一次性弹窗，关掉即归零。

---

## 4. 视觉实证

### 4.1 首屏：只有历史，没有工具

![桌面首屏](audit-2026-11-26/01b-desktop-viewport.png)

- **[图]** 首屏从上到下：`ATS Studio` 眉标 → `← Back` → 40px 大标题 → 副标题 → **Optimization History 卡片（5 行）** → 卡片底边。`Optimization Settings` 只在 y≈856 露出标题。
- **[量]** 主 CTA `top = 1361`，视口高 900 → **超出 461px**；`docHeight = 2040`。
- 历史卡 5 行 × 76px + 标题区 ≈ 430px，**占首屏 48%**，且这 5 行里没有任何一个「新建优化」入口。
- 「← Back」被夹在眉标与大标题之间，视线路径被打断两次。

### 4.2 无历史（首次使用）：主按钮擦着折叠线上缘

![无历史首屏](audit-2026-11-26/10-desktop-empty-history.png)

- **[量]** 主 CTA `top = 841`（视口 900），**只剩 59px 余量**；`docHeight = 1520`。
- **[图]** 1230px 宽的设置卡里，内容只占左侧一条：步骤 1 的岗位 chip 到 x≈525，搜索框到 x≈893，简历下拉只有 230px 宽，右侧 400px 全是空白。
- **[图]** 主按钮是灰底白字（`disabled` 态），和左侧 10px 灰字「Select or enter a target role first」一起出现——**看起来像坏掉的按钮，而不是「还差一步」**。
- **[图]** 表单下面紧跟 3 张功能卡 + 1 张提示卡（≈400px 纯营销），4 张卡和设置卡**完全同一视觉权重**（同圆角、同描边、同图标徽章）。

### 4.3 优化进行中：假进度 + 模板变量漏出

![优化进行中](audit-2026-11-26/03-desktop-progress.png)

- **[图]** 进度条是**品牌红填充 + 淡粉轨道**，而 `DESIGN.md` 规定本页为 zinc 单色语言。同页 Edit 按钮的焦点环也是品牌红（见 4.5）。这是设计规范冲突，不是审美偏好。
- **[图]** 岗位 chip 上出现 `so JD linked - {count} chars`，JD 折叠行出现 `JD linked · {count} chars` —— **模板变量原样渲染**。原因明确：`t()` 只替换 `{{key}}` 双花括号（`language-context.tsx:4745`），而词表写的是 `{count}`（`1573`、`4704`）。
- **[量]** 进度文字 `AI is optimizing your resume...27%`；同时「Optimizing...」按钮是禁用灰。
- **[图]** 优化期间地区下拉仍可点、历史卡仍可点——**没有「运行中锁定/可取消」的状态语义**。

### 4.4 结果弹窗：核心价值在二级，正文不可读

![结果弹窗](audit-2026-11-26/04-desktop-result-dialog.png)

- **[图]** 工具条 6 个按钮同一权重（Edit / Copy / Compare Before and After / Save / CN·EN Translate / Download Resume），只有 Download 是实心黑。
- **[图]** 「逐条审核优化变更 / 确认哪些修改保留到当前优化版本 / 3 项 / 接受 / 拒绝 / 修改前 / 修改后」——**整块中文出现在 lang=en 的弹窗里**。
- **[量]** 弹窗内可见文本 3261 字符，其中 CJK 命中 12 处；`h1` 出现 3 次（页面标题 + 两份简历预览的姓名），标题层级塌陷。
- **[图]** 底部 `Original Resume | Optimized Resume` 并排两栏，每栏 ≈620px，简历正文被缩到 ≈11px，且都被弹窗底边裁掉——**两层滚动条**（弹窗自身 + 内部 pane）。
- **[图]** ATS 分数在默认视图里**不存在**，必须点 `Compare Before and After` 才会出现（且该按钮会额外触发一次计费调用）。

### 4.5 移动端：4896px 的滚动画布

![移动端整页](audit-2026-11-26/08-mobile-default.png)

- **[量]** 390×844 视口下 `docHeight = 2448`（截图 780×4896，2 倍 DPR）。
- **[量]** 主 CTA `top = 1342` → **超出首屏 498px**；首屏同样 0 控件。
- **[图]** 工具条在 390px 宽下把 6 个按钮折成 **3 行**；`Edit` 带品牌红焦点环。
- **[图]** 搜索框 placeholder 被截断成 `Search role or company, e.g. Prod`。
- **[图]** 分数卡片渲染出来了：`61 → 84 (+23)`，六维 `14→18 / 11→17 / 12→15 / 9→14 / 8→11 / 7→9`，但**维度名全是中文**（关键词 / 经历 / 成果证据 / 地区策略 / 画像适配）。
- **[图]** 页尾 3 张功能卡竖向堆叠 ≈690px + 提示卡 ≈460px，全部在工具之后。

### 4.6 历史 hover：删除按钮几乎看不见

![历史 hover](audit-2026-11-26/01c-desktop-history-hover.png)

- **[图]** 只有被 hover 的那一行右上角出现一个浅灰垃圾桶（zinc-400 on zinc-100），28×28px，无 aria-label。
- **[待确认]** 触屏设备不存在 hover 事件，**这两条路径上用户无法删除历史**。

### 4.7 度量化对比表

| 指标 | 目标 | 实测 | 判定 |
|---|---|---|---|
| 首屏可见控件数 | ≥1 | 0（桌面/移动一致） | 不达标 |
| 主 CTA 距顶 | < 视口高 | 1361 / 841 / 1342 | 不达标 |
| 页面总高（桌面） | < 2 屏 | 2040px（1520 空态） | 不达标 |
| 无名称图标按钮 | 0 | 5 | 不达标 |
| `div` 伪按钮 | 0 | 5 | 不达标 |
| 无标签表单控件 | 0 | 3 | 不达标 |
| <32px 触控目标 | 0 | 6 | 不达标 |
| 非 zinc 品牌色 | 0 | 进度条、焦点环 | 违反规范 |
| 英文页中的中文文案 | 0 | 9 处（弹窗内） | 不达标 |
| 运行时错误（数据齐全） | 0 | 0 | 达标 |

---

## 5. 问题清单

### 5.1 P0 —— 掉数据、白屏、静默失败

**P0-1 进度定时器泄漏，失败后每秒 10 次 setState 永久空转** `[码]`
`page.tsx:1271-1273` 建 interval，`1289` 的 `clearInterval` 在 `await apiFetch` **之后**；请求抛错即跳 `catch`（`1331-1336`），**永不清理**。

**P0-2 保存是静默空操作** `[码]`
`page.tsx:834-835`：`if (!resumeData || !activeOptimizationId) return;` —— 无 loading、无提示、无 disabled。用户会以为存住了。

**P0-3 翻译失败完全静默** `[码]`
`page.tsx:1636-1655`：不检查 `response.ok`，catch 只有 `console.error`。

**P0-4 切换语言会把用户输入冲掉** `[码]`
`page.tsx:1148-1194` 依赖 `loadJobJd` → `t`；语言一换 effect 重跑，`1173-1174` 用 URL 参数覆盖手填的公司/职位，`1171` 重拉 JD。

**P0-5 导出语言错位，直接破坏 ATS 解析** `[码]`
DOCX/复制的章节标题取 **UI 语言**（`1356/1364/1373/1451/1468/1485/1523/1550`），技能分隔符写死中文顿号（`1360`、`1475`）。中文界面导出英文简历 → 标题变成「个人简介 / 专业技能」，英文 ATS 按 latin 词表匹配，**这些板块直接识别失败**。

**P0-6〔新增〕`AccountCenter` 数据形状不匹配 → 全站白屏** `[码][待确认]`
`account-center.tsx:62-64` 把 `json.data` 直接 `setProfile(...)`，`:80` 立刻读 `profile.displayName`。**实测**：当 `/api/account/profile` 返回 `{profile:{...}}` 而非 `{data:{...}}` 时，抛 `TypeError: Cannot read properties of undefined (reading 'displayName')`（堆栈 `account-center.tsx:124:45`），**Header1 崩掉 → 整页只剩白底**。Header1 在每个页面，等于任何后端字段漂移都能把全站打白。
→ 修：`const next = json?.data as Profile | undefined; if (next) setProfile(next);` 且 `profile?.displayName`。

**P0-7 后端：dev-auth 在非生产环境无条件放行，可能绕过 RLS** `[码]`
`NODE_ENV !== 'production'` 即对**无 Authorization 头**的请求授予 dev 用户（`dev-auth.ts:10-12`、`auth-server.ts:27-35`），并用无 token 的客户端（`supabase-client.ts:46-55`）—— 配了 service role key 时 RLS 形同虚设；`resolveLocalDevUserId` 还会从真实简历里挑 `user_id` 冒充（`dev-auth.ts:54-66`）。

### 5.2 P1 —— 明显影响完成率

| # | 问题 | 证据 |
|---|---|---|
| P1-1 | 历史只 5 条、删除按钮 hover 才现、28px、无 aria-label、无撤销 | `1682`、`1712-1722`；[图]4.6 |
| P1-2 | 历史行 `div + onClick`，无 role/tabIndex | `1683-1687`；[量]5 个 |
| P1-3 | 列表里「简历 #101」中文 + 只有 ID 没有文件名 | `1235`；[图] |
| P1-4 | 结果只在弹窗，编辑后关闭即丢；正文两栏缩到 11px | `2000+`；[图]4.4 |
| P1-5 | 弹窗三层嵌套滚动；移动端工具条折 3 行 | [图]4.4 / 4.5 |
| P1-6 | ATS 分数需额外付费调用，且在弹窗二级按钮后 | `864-888`；[图]4.4 |
| P1-7 | 六维标签 + 审核区 9 处中文硬编码（`lang=en` 下） | `206-213`、`2148-2216`；[量]CJK 12 |
| P1-8 | 四个错误通道不统一；历史加载失败静默 | `1251-1253`、`1745`、`1830` |
| P1-9 | `readJsonSafely` 只用于 JD，8 处仍裸调 `response.json()` | `849/875/932/1120/1200/1212/1292/1645` |
| P1-10 | 复制无 await/catch/反馈 | `1396-1398` |
| P1-11 | 全页 `htmlFor` = 0，`aria-label` 仅 2 处 | [量]无标签控件 3 |
| P1-12 | 触控目标偏小、禁用态白字灰底对比度不足 4.5:1 | [量]6 个 <32px；[图]4.2 |
| P1-13 | 后端无限流 + 无幂等键，双击 = 双倍扣费 | `ai-usage.ts:276` |
| P1-14 | 优化对象与评分对象可不一致（客户端 JD 覆盖 + 仍存 job_id，score 按 job_id 重读） | `optimize/route.ts:136,310`、`score/route.ts:38-52` |
| P1-15 | 状态码混乱：缺参 404、非法 JSON 500、解析失败 502 vs 500、429 body 另类 | `resume-access.ts:12-15` 等 |
| P1-16 | score / translate 端点零 prompt 隔离；`regionSection` 裸拼 | `score/route.ts:62-71`、`optimize/route.ts:152-155` |
| P1-17 | 翻译链路无校验覆盖写、假成功、无快照 | `translate-resume-content/route.ts:82,89-108` |
| P1-18 | 无流式、无 `maxDuration`、`maxRetries:0` | `ai-usage.ts:290-298`、`text-provider.ts:102` |
| P1-19 | 日志落简历正文 | `score/route.ts:105`、`optimize/route.ts:286` |
| **P1-20〔新增〕** | **i18n 模板变量永不替换**：词表用 `{count}`，`t()` 只认 `{{count}}` → 界面直接显示 `JD linked · {count} chars`（英/繁/简三种语言全中招） | `jd-panel.tsx:47,50`、`target-job-picker.tsx:169`、`language-context.tsx:1573/4704` + `4745`；[图]4.3 |
| **P1-21〔新增〕** | **品牌色泄漏，违反 `DESIGN.md` 的 zinc 单色语言**：进度条填充/轨道、按钮焦点环都取 `--primary`（陶土红） | [图]4.3 / 4.5 + `page.tsx:1903` 未覆盖 `bg-primary` |

### 5.3 P2 —— 打磨

| # | 问题 | 证据 |
|---|---|---|
| P2-1 | 表单之后的 3 张功能卡 + 提示卡 ≈400px 纯营销 | `1910-1960`；[图]4.2 |
| P2-2 | `← Back` 夹在眉标与大标题之间 | `1663-1665`；[图]4.1 |
| P2-3 | 步骤编号 1/2/3 不覆盖「地区」，地区悬在按钮旁 | `1850-1880` |
| P2-4 | 地区无法「不指定」，且被岗位地区静默覆盖 | `target-job-picker.tsx`、`1157` |
| P2-5 | `loadRecord` 不恢复 JD；`resumeId` 可能已不可选 | `1060-1107` |
| P2-6 | 日期 `toLocaleDateString()` 无 locale | `1707`；[图]显示 11/26/2026 |
| P2-7 | `docx` + `file-saver` 静态导入（首屏即下载导出库） | 顶部 import |
| P2-8 | 每次审核变更 PATCH 全量 `resumeData`，无脏检查 | `921-931` |
| P2-9 | 编辑态 `Preview` 与 `Download` **同时**是实心黑，主次不分 | [图]06 |
| P2-10 | 无 `prefers-reduced-motion` 处理 | 全局 |
| P2-11 | 岗位搜索下拉无键盘导航/无 listbox 语义；收藏静默截 6 条 | `target-job-picker.tsx:73-262` |
| **P2-12〔新增〕** | 1230px 卡片内内容只占左侧 400px，横向留白过大，禁用右半屏 | [图]4.2 |
| **P2-13〔新增〕** | 移动端搜索 placeholder 被截断 | [图]4.5 |
| **P2-14〔新增〕** | 6 张卡片同权重（历史/设置/3 功能/提示），视觉上没有「主工作区」 | [量]`rounded-2xl` = 6；[图]4.2 |

---

## 6. 前端怎么改（结合截图给具体目标）

### 6.1 首屏重构的目标值（可直接验收）

| 指标 | 现状 | 目标 |
|---|---|---|
| 首屏可见控件 | 0 | ≥3（简历、岗位、主 CTA） |
| 主 CTA 距顶 | 1361 | ≤ 620 |
| 页面总高 | 2040 | ≤ 1200（无历史 ≤ 900） |
| 历史块 | 430px 首屏 | 折叠为 1 行「最近 3 条 ▾」或移入右栏 |
| 卡片数 | 6 张同权重 | 2 个区域（配置 / 结果）+ 0 张营销卡 |

做法：
1. **删掉功能卡与提示卡**（`1910-1960`），其信息压缩成空状态里的一行说明。
2. Hero 压成工具条：`ATS 优化` + 右侧「预计 3 积分」+ 主按钮，高度 ≈64px；`← Back` 移回标题左侧同行。
3. 历史从首屏移出：改成工具条右侧的「最近 ▾」下拉，或右栏结果区底部的折叠段。
4. 主按钮 sticky 在结果区底部，滚动时始终在视口内。

### 6.2 布局：左右分栏，结果常驻（替代弹窗）

```
┌ 工具条：ATS 优化   [简历 ▾] [岗位 ▾]  ⓘ 3 积分 ──────────────┐
├──────────── 左栏 360px ──────────┬────── 右栏 结果 ──────────┤
│ ① 目标岗位（chip / 搜索 / 手填）  │  ATS 68 → 84 (+16)        │
│ ② 目标地区（可「不指定」）        │  ▮▮▮▮ 关键词 65 ← 短板     │
│ ③ JD（折叠 / 粘贴 / 抓取）        │  Top 3 建议 [应用此项]     │
│                                  │  变更 12 条（inline diff） │
│ [开始优化 · 3 积分 · 可取消]      │  [预览][编辑] 简历纸面      │
│ 最近 3 条 ▾                       │                            │
└──────────────────────────────────┴────────────────────────────┘
                    sticky 交付条：[保存] [导出 PDF] [DOCX] [复制]
```

- 移动端退化为上下两段 + Tab（配置 / 结果），**不做弹窗**。
- 「Original | Optimized」双栏在窄屏不可读 → 改成 **单栏 + 变更内联高亮**（只标出被改的句子）。

### 6.3 状态机（把 9 个 boolean 收成 1 个）

现状：`optimizing / translating / saving / scoringComparison / changeSavingId / isEditing / showResult / downloading / showSavedToast` 互不约束（可以边优化边保存）。
目标：`idle → configuring → running(stage, cancelable) → done(scored) → reviewing → dirty → saved`，`error{code,retry,cancel}` 是显式分支。运行中锁定配置、显示真阶段、给取消按钮。

### 6.4 逐条修复清单

| 问题 | 修法 |
|---|---|
| P0-1 | interval 在 `try` 外创建，`finally` 清理；或 `useEffect` + `running` 驱动 |
| P0-2 / P0-3 | 统一 `useToast`；`!ok` 时按 `code` 给文案；按钮 `disabled` + 原因 |
| P0-4 | URL 预填只在首挂载执行（`useRef` 守卫），`t` 不进依赖 |
| P0-5 | 导出模板只认 `isEnglishVersion`；分隔符按语言 `, ` / `、` |
| P0-6 | `profile?.displayName`，并对 `json.data` 做形状校验 |
| P1-7 / P1-20 | 9 处硬编码中文收进词表；`t()` 统一支持 `{{x}}`（或把词表改成双花括号并加 lint） |
| P1-9 | 全部换 `readJsonSafely` |
| P1-11 | 补 `htmlFor` / `aria-labelledby`；图标按钮补 `aria-label`（当前 2/全页） |
| P1-12 | 移动端 44px 命中区；禁用态用 `zinc-300 + zinc-500 文字`，不要靠 opacity |
| P1-21 | 进度填充改 `bg-zinc-900 dark:bg-white`，轨道 `bg-zinc-100 dark:bg-zinc-800`；焦点环改 `ring-zinc-400` |
| P2-7 | `await import('docx')` / `file-saver` 只在导出时加载 |

---

## 7. 后端怎么改（不变，新增 2 条）

1. **统一错误契约** `{code,message,details,requestId,retryable}`；状态码语义固定 400/401/403/404/**409**/422/429/502/504（现在缺参 404、非法 JSON 500 都要归位）。
2. **SSE 流式** + `maxDuration = 120` + `AbortSignal` 透传；前端才有真进度与「取消」。
3. **幂等**：前端点击生成 `idempotencyKey`，后端 `unique(user_id, idempotency_key)`，冲突返回已有记录；4 个端点全部挂 `consumeAuthRateLimit`。
4. **评分口径唯一**：`jobId` 存在即忽略客户端 JD；允许手改则落 `jd_hash`，score 校验 hash 不一致直接 409。分数入库为一等字段（`score_original/score_optimized/score_breakdown` + `model/prompt_version/resume_profile_version/jd_hash`）。
5. **〔新增〕契约容错**：既然前端会因为 `/api/account/profile` 形状变化白屏，后端所有读接口应**永远返回 `{data: ...}` 或 `{error:{code,message}}` 两种形状之一**，并在 API 层加 zod 出参校验（现在只校验模型输出，没校验自己的响应）。
6. **〔新增〕i18n 变量规范**：词表占位符与 `t()` 实现必须二选一（`{x}` 或 `{{x}}`），加一条单测扫全词表，禁止悬空占位符进入生产。

其余（dev-auth 收紧、prompt 隔离、日志脱敏、翻译端点写保护、history 游标分页、服务端 PDF 导出）见 P1-13 ~ P1-19。

---

## 8. 路线图

**第 1 批（3 天）止血**
P0-1 ~ P0-7 + P1-20 + P1-21 + `language-context.tsx:4721`（挂载即强制写 `en`，导致语言切换无效）。

**第 2 批（1 周）形态重做**
首屏工作台（6.1）→ 分栏结果（6.2）→ 状态机（6.3）→ 分数默认化 + 错误契约。

**第 3 批（2 周）闭环**
SSE 流式 + 取消 → 历史分页/软删除/文件名 → 服务端 PDF → 无障碍全绿 + 移动端 44px 重排。

---

## 9. 验收清单

- [ ] 桌面首屏可见 ≥3 个控件；主 CTA `top ≤ 620`；`docHeight ≤ 1200`。
- [ ] 移动 390×844：主 CTA 在首屏内；无横向截断文案；工具条不折行超过 1 行。
- [ ] 断网 / 502 / 405 空 body：不卡死、有提示、可重试，`setInterval` 全清。
- [ ] 双击「开始优化」只产生 1 条记录、扣 1 次费。
- [ ] 中英切换后手填公司与职位、手改 JD 均不丢。
- [ ] 中文界面 + 英文简历导出：章节标题为英文、分隔符 `, `。
- [ ] 界面无 `{count}` 之类悬空占位符；英文页无中文文案。
- [ ] `/api/account/profile` 返回异常形状时页面不崩（P0-6 回归）。
- [ ] `grep htmlFor` > 0；图标按钮 100% 有 `aria-label`。
- [ ] 进度条/焦点环不再出现品牌色（`grep -n "bg-primary\|ring-primary" src/app/optimize`）。

---

## 10. 未验证 / 需复核

1. **[待确认] P0-6 白屏**：实测是在 mock 数据形状不对时触发；请确认线上 `/api/account/profile` 是否恒为 `{data}`，以及有没有监控能捕捉这类「渲染期 TypeError」。
2. **[待确认] 触屏删除历史**：无 hover 时按钮不可见，这一条是代码 + 截图推断，未在真机点过。
3. **模型输出质量**：本次未调真实模型，`change_items` 的粒度与 `rationale` 的信息量需要真机抽 5 份简历评估。
4. **暗色模式**：`07-desktop-dialog-dark.png` 已截，但未逐元素核对对比度。
5. **读屏**：只做了静态规则核对，未用 VoiceOver/NVDA 实跑。

---

## 附录 A：截图清单（`docs/audit-2026-11-26/`）

| 文件 | 内容 |
|---|---|
| `01b-desktop-viewport.png` | 桌面首屏（1440×900）：整屏只有历史 |
| `01-desktop-default.png` | 桌面整页（2040px）：历史 → 设置 → 功能卡 → 提示 |
| `01c-desktop-history-hover.png` | 历史行 hover 才出现删除按钮 |
| `02-desktop-job-selected.png` | 选中岗位后 JD 自动带出 |
| `03-desktop-progress.png` | 运行中：红色进度条 + `{count}` 原样输出 |
| `04-desktop-result-dialog.png` | 结果弹窗：中文审核区 + 双栏简历 |
| `06-desktop-dialog-edit.png` | 编辑态：Preview 与 Download 双实心黑 |
| `07-desktop-dialog-dark.png` | 暗色弹窗 |
| `08-mobile-default.png` | 移动整页（2448 CSS px） |
| `09-mobile-dialog.png` | 移动弹窗：61→84 分数 + 中文维度 + 6 按钮折 3 行 |
| `10-desktop-empty-history.png` | 首次使用（无历史） |
| `evidence.json` | DOM 度量原始数据 |

## 附录 B：问题索引（文件 → 行号）

| 文件 | 行号 | 级别 |
|---|---|---|
| `src/app/optimize/page.tsx` | 834-835 | P0 保存静默 |
| | 1256-1337 | P0 定时器泄漏 |
| | 1148-1194 | P0 语言切换冲数据 |
| | 1356-1550 | P0 导出语言错位 |
| | 1636-1655 | P0 翻译静默 |
| | 1682 / 1712-1722 | P1 历史 5 条 / hover 删除 |
| | 1683-1687 | P1 div 伪按钮 |
| | 1235 | P1 `简历 #id` |
| | 206-213 / 2148-2216 | P1 中文硬编码 |
| | 849/875/932/1120/1200/1212/1292/1645 | P1 未用 `readJsonSafely` |
| | 1660-1960 | P2 营销内容挡首屏 |
| `src/components/optimize/jd-panel.tsx` | 47, 50 | P1-20 占位符未替换 |
| `src/components/optimize/target-job-picker.tsx` | 169 | P1-20 同上（chip） |
| `src/lib/language-context.tsx` | 1573 / 4704 / 4745 | P1-20 词表与实现不一致 |
| | 4717 / 4721 | P1 默认 en + 强制写回 |
| `src/components/account-center.tsx` | 62-64 / 80 | P0-6 白屏 |
| `src/lib/dev-auth.ts` | 10-12 / 54-66 | P0-7 免鉴权 + 冒充 |
| `src/lib/auth-server.ts` | 27-35 | P0-7 无 token 放行 |
| `src/storage/database/supabase-client.ts` | 46-55 | P0-7 可能 service role |
| `src/app/api/ai/optimize/route.ts` | 136, 310 | P1-14 job/JD 脱钩 |
| | 152-155 | P1-16 regionSection 裸拼 |
| | 283-291 / 339-347 | P1-15 502/500 混用 |
| `src/app/api/ai/optimize/score/route.ts` | 62-71 / 105 | P1-16 / P1-19 |
| `src/app/api/ai/translate-resume-content/route.ts` | 82, 89-108 | P1-17 |