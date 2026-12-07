# Jobright 岗位展示页解剖 × 4 家竞品的"缺失信息"处理法 × Liorvix 落地方案

> 取证：2026-12-07。Jobright 两个真实样本（信息完整 / 大量缺失）逐区块实测；Built In、Wellfound 各 1 个详情页实测；其余为行业通行做法，已标注。
> 目的：不是"照抄页面"，是**定一套"字段缺失时到底显示什么"的规则**，然后落到我们的组件里。

---

## 0. 三句话结论

1. **Jobright 的详情页不是"岗位页"，是"公司研究报告 + 求职转化漏斗"。** 正文只占 1/3，其余全是公司画像、签证历史、融资、人脉、简历优化 CTA。
2. **它对缺失信息没有统一策略**：薪资缺失就整行消失，签证缺失却明说 `No H1B`，融资缺失写 `unknown`。**同一个页面三种态度**——这是它的减分项，不是加分项。
3. **我们已经比它强的地方有两处**（4 态 sponsor + basis、薪资兜底基准），**比它弱的地方是"公司层信息"和"竞争强度信号"**。这份文档只补后者中不违反冻结令的部分。

---

## 1. Jobright 详情页完整解剖（样本 A：Rokt，信息齐全）

### 1.1 页面骨架（从上到下）

| # | 区块 | 内容 | 数据来源 |
|---|---|---|---|
| 1 | 面包屑 | `Junior Software Engineer - Rokt Residency jobs in United States` | 拼装 |
| 2 | 顶部 Tab | `Overview` / `Company` | — |
| 3 | 主 CTA | `Apply on Employer Site` / `APPLY NOW` | `applyLink` |
| 4 | **事实条（一行）** | 公司 · `1 day ago` · 标题 · `New York, NY` · `Full-time` · `Onsite` · `New Grad` · `$50.48/hr - $50.48/hr` · `0+ years exp` · `Start in 2027 Winter` | jobResult |
| 5 | AI 摘要 | 2–3 句把 JD 压缩成"公司做什么 + 这个岗位做什么" | LLM |
| 6 | 行业标签 | 14 个 Crunchbase 类目：Big Data / Enterprise Software / Cyber Security / … | Crunchbase |
| 7 | 标签行（chips） | `Comp. & Benefits`、`H1B Sponsor Likely`、`Unicorn with $4.5B valuation` | 规则/外部 |
| 8 | Responsibilities | 5 条要点 | JD 抽取 |
| 9 | Qualification | 技能 chips：Data Structures / Algorithms / Software Testing / Python / Go / TypeScript / Java / C# | JD 抽取 |
| 10 | Required | must-have 列表 7 条 | JD 抽取 |
| 11 | Benefits | 10 条福利（含 "for permanent employees" 条件） | JD 抽取 |
| 12 | Company | Glassdoor `3.5`(241) · 一句话 · `Founded in 2012` · `New York, New York, USA` · `501-1000 employees` · 官网 | Crunchbase+Glassdoor |
| 13 | **H1B Sponsorship** | 免责声明 + **`Data Powered by US Department of Labor`** + 字段分布（Eng 57%）+ 年度趋势 45/24/20/12/12/10/1 | DOL |
| 14 | Funding | `Late Stage` · `$822M` · Key Investors 4 家 · 融资轮次 3 条 | Crunchbase |
| 15 | Leadership Team | 2 人（姓名 + 头衔） | Crunchbase |
| 16 | Recent News | 3 条（媒体 + 标题 + 日期） | 新闻抓取 |
| 17 | 署名 | **`Company data provided by crunchbase`** | — |
| 18 | 右栏·转化区 | Boost Your Interview Chances / **Improve Resume Match Score（FREE，`Your Score -`）** / Top Applicants / Must-Have Skills / `Optimize my Resume` / **Get Referral Via linkedIn（FREE，`3× Higher Response via Email Outreach`）** / 推荐人卡片 2 张（`Mary C. Head of Talent Acquisition`）/ `Draft Message to Connect` / Apply Faster with Autofill Plugin | 自家 |

### 1.2 三个设计上值得抄的细节

**① 事实条（#4）把 11 个字段压成一行，且顺序有讲究。**

`公司 → 时间 → 标题 → 地点 → 雇佣类型 → 工作模式 → 资历 → 薪资 → 经验 → 起聘时间`

求职者扫读顺序是"哪家 / 什么时候发的 / 什么岗 / 在哪 / 什么形式 / 给多少"。**薪资排在资历之后、经验之前**——这是有意为之，因为薪资是decision 点，位置太靠后会被忽略、太靠前会劝退。

**② `Start in 2027 Winter` 是留学生/校招专有字段。**

它只在新 Grad / Intern 岗出现（Rokt Residency 是 18 周项目）。这个字段对目标用户的价值极高，但**大部分岗位是抽取不到的**——所以它的做法是"有就显示，没有就不出现"，不占位。

**③ 右栏不卖广告，卖"下一步"。**

`Your Score -` 是占位符（未上传简历时显示 `-`）。`3× Higher Response via Email Outreach` 是**带数字的价值主张**，不是空泛的功能名。推荐人卡片给的是"姓名首字母 + 全名 + 头衔"，**不是头像**——因为拿不到真人头像，用 monogram 反而诚实。

---

## 2. 详情页解剖（样本 B：Leidos，大量字段缺失）

同一个模板，缺数据时长这样：

| 区块 | 结果 | 结论 |
|---|---|---|
| 事实条 | 公司 · `2 days ago` · 标题 · `Laurel, MD` · `Full-time` · `Onsite` · `Entry Level` · **无薪资** · `0+ years exp` | **薪资整段消失**，不留"未公开" |
| chips | **`No H1B`** · `Security Clearance Required` · `U.S. Citizen Only` | **明示否定** |
| Benefits | **整段消失** | JD 里没有 |
| H1B Sponsorship | **整块消失** | 该公司 `h1bAnnualJobCount` 为空 |
| Funding · Total Funding | **`unknown`** | **字面写 "unknown"** |
| Must-Have Skills | `TS/SCI with Polygraph` 一条 | ⚠️ **把"安全审查要求"当成了技能**——抽取错误 |
| Your Score | `-` | 占位符 |

### 2.1 从这对样本反推出它的"缺失处理规则表"

| 字段 | 缺失时 | 策略 |
|---|---|---|
| 薪资 | 整行消失 | **藏** |
| Benefits | 整段消失 | 藏 |
| H1B 历史 | 整块消失 | 藏 |
| 签证判定 | 显示 `No H1B` | **显式否定** |
| 融资总额 | 显示 `unknown` | **字面占位** |
| 推荐人 | 整块消失 | 藏 |
| Match Score | `-` | 占位符 |

**四个不同策略混在一个页面里。** 这是最重要的观察：**它没有"缺失展示规范"，每个模块各自为政。** 用户看到"没有薪资"时无法判断是"雇主没写"还是"这个站没抓到"。

---

## 3. 列表卡解剖

一张卡（Rokt）承载 13 个信号：

```
1 day ago                              ← 相对时间
Unicorn ($4.5B val.)                   ← 状态徽章（阶段/融资）
Junior Software Engineer - Rokt Residency
Rokt / Enterprise Software · Cyber Security · Late Stage   ← 公司 / 行业·阶段
New York, NY                           ← 地点
Full-time                              ← 雇佣类型
$50.48/hr - $50.48/hr                  ← 薪资（可缺）
Onsite                                 ← 工作模式
New Grad                               ← 资历
Start in 2027 Winter                   ← 起聘时间（可缺）
173 applicants                         ← 申请人数
[APPLY NOW] [MATCH SCORE]              ← 双 CTA
H1B Sponsor Likely · Comp. Benefits    ← 徽章（可缺）
```

**申请人数是分桶的**：`Less than 25` / `26` / `173` / `200+`。数据层 `applicantsCount` 的最小值就是 `25`——**"<25" 是桶底，不是精确值**。它没假装精确，这点值得学。

**双 CTA 的意图**：`APPLY NOW` 是"我要投"，`MATCH SCORE` 是"我配不配"。**第二按钮不导向投递，导向评分**——降低误投。

---

## 4. 三家竞品怎么处理"没有信息"（实测）

### 4.1 Wellfound（startup 向）——**把"没有"做成字段**

实测 `/jobs/4735288-senior-accountant`（Oklo）：

```
Senior Accountant
$100k – $120k | Remote (United States) • Santa Clara | Full Time
Reposted: 2 days ago • Recruiter recently active

Job Location          Santa Clara
Remote Work Policy    In office - WFH flexibility
Hires remotely in     United States
Visa Sponsorship      Not Available        ← 显式否定
Relocation            Not Allowed          ← 显式否定
Hiring contact        Brittany Nguyen / Employee
```

**关键差异**：`Visa Sponsorship: Not Available` 和 `Relocation: Not Allowed` 是**固定字段位，永远存在**。有就给值，没有就写 `Not Available`/`Not Allowed`。

好处：用户永远知道"这个站查过这个字段"。坏处：**`Not Available` 到底是"雇主明说不行"还是"我们没查到"？——它也没区分。** 这是 Wellfound 的局限，也就是我们可以做得更好的地方。

另外它给了 `Reposted` 和 `Recruiter recently active`——**两个新鲜度信号**。

### 4.2 Built In（tech 向）——**AI 生成的内容必须署名**

实测 `/job/lead-software-engineer-simulation-digital-twin/11365362`（Caterpillar）：

```
Reposted 4 Hours Ago · Be an Early Applicant
Irving, TX, USA · Hybrid · 128K-209K Annually · Senior level
[7 个行业标签]
The Role              ← 一段 AI 摘要
Summary Generated by Built In    ← ★ 显式署名
[完整 JD]
Skills Required       ← 结构化抽取的 8 条
What the Team is Saying          ← ★ 8 位员工的真实引述（姓名+职位）
Compensation Benefits Highlights ← AI 生成的 Q&A，引用 Comparably/Glassdoor
Caterpillar Insights
```

**两个可抄的机制**：

1. **`Summary Generated by Built In`** —— AI 摘要必须标明是 AI 生成的。这是信任设计，也是合规姿态。
2. **`What the Team is Saying`** —— 员工引述。这个我们没有数据源，不抄。
3. **薪资写成 `128K-209K Annually`** —— 压缩写法，不带 `$`，因为前面已标 USD。

### 4.3 LinkedIn / Indeed / Handshake（通行做法，本次未逐个实测，标注为行业惯例）

| 站点 | 缺失薪资怎么做 | 值得注意 |
|---|---|---|
| **Indeed** | 显示 **`Estimated: $X–Y`**，并标注 "Estimated from 1,200 salaries" | **估算并显式标注**，第三种策略 |
| **LinkedIn** | 直接不显示；但给 `See how you compare` / `Be an early applicant` | 用"相对位置"替代"绝对数值" |
| **Handshake**（学生向，最接近我们） | 显示 "Salary not provided" | 与我们的 `薪资未注明` 同路 |

⚠️ 这三条是**行业通行做法**，本次未抓取验证；前两家（Wellfound、Built In）是实测原文。

---

## 5. 三种策略框架（这是本文档最有用的部分）

面对"这个字段没有值"，全世界只有三种做法：

| 策略 | 做法 | 代表 | 优点 | 缺点 |
|---|---|---|---|---|
| **A · 藏** | 整行/整块不渲染 | Jobright 薪资、Benefits、H1B 历史 | 页面干净，不误导 | 用户不知道是"没写"还是"没抓到"；**我们的运行手册现在写的就是这条** |
| **B · 显式否定/未知** | 固定字段位，写 `Not Available` / `未注明` | Wellfound 签证、Handshake 薪资、**我们 `jobCard.salaryNotListed`** | 信息完整，用户可判断 | 文案不精确时反而误导（`Not Available` 混淆"雇主说不行"和"没查到"） |
| **C · 估算并标注** | 给推算值 + 来源 + "估算"标签 | Indeed `Estimated`、Built In `Summary Generated by`、**我们 `SalaryBenchmarkNote`** | 最有决策价值 | 必须标注来源，否则是编造 |

### 推荐组合（给 Liorvix）

> **确定性缺失 → B（显式标注）**
> **可推断缺失 → C（估算 + 来源 + 标注）**
> **不可推断且无信息量 → A（藏）**
>
> **默认禁止："静默消失"。凡是 A，必须是"藏了也不会误导"的字段。**

判定一个字段能不能藏，问一句：**用户会不会因为看不见它而做出错误判断？**

- 薪资看不见 → 会（以为是低薪或没细看）→ **必须 B/C**
- Benefits 看不见 → 不会（不是决策关键）→ 可 A
- H1B 历史看不见 → 会（以为不 sponsor）→ **必须 B**

Jobright 恰恰在"最不能藏"的薪资上选择了藏，在"可以藏"的 Benefits 上也藏了——但它的签证做对了（`No H1B`）。

---

## 6. Liorvix 现状盘点

### 6.1 我们已经做得比 Jobright 好的

| 能力 | 我们的实现 | Jobright |
|---|---|---|
| **sponsor 4 态 + 依据** | `SponsorKind = 'explicit'\|'likely'\|'no'\|'unknown'` + `SponsorBasis = 'jd'\|'company_history'\|null` | 只有标签，无依据字段 |
| **薪资缺失有兜底基准** | `salary_benchmark` + `SalaryBenchmarkNote`（"同岗位同类公司实测区间"） | 直接藏 |
| **缺失显式标注** | `jobCard.salaryNotListed = "薪资未注明"`、`jobDetail.notListed = "未注明"`、`jobCard.sponsor.unknown = "Sponsor 未注明"` | 混用四种策略 |
| **岗位在库时长** | `first_seen_at` / `posted_at` | 只有相对时间 |

**这三条可以直接写进对外文案。**

### 6.2 我们缺的（且值得补）

| # | 缺什么 | Jobright/竞品怎么做 | 我们能不能做 |
|---|---|---|---|
| 1 | **起聘时间**（`Start in 2027 Winter`） | Jobright 对校招/实习岗显示 | ✅ JD 文本可抽 |
| 2 | **福利要点 chips** | Jobright 有 Benefits 段 | ✅ JD 文本可抽 |
| 3 | **H1B 赞助历史区块** | DOL 数据可视化（分布 + 年度趋势） | ✅ 已规划 W1c |
| 4 | **详情页相似岗位** | ❌ 它没有（这是它的疏漏） | ✅ 我们有数据，纯前端 |
| 5 | **新鲜度双信号** | Wellfound `Reposted` + `Recruiter recently active` | 🟡 我们有 `first_seen_at`，可算"在库 N 天" |
| 6 | **AI 摘要署名** | Built In `Summary Generated by Built In` | ✅ 我们有 AI 摘要，加一行署名 |
| 7 | **资历 6 级** | Jobright 有 `Director/Executive` | ✅ 一行枚举 + 文案 |
| 8 | **"标题太泛"提示** | Jobright 有 `Too general` 校验 | ✅ 纯前端 |
| 9 | **公司规模 / 成立年** | Jobright 有 | 🟡 `company_info` 表有 `size_band`，可展示 |
| 10 | **申请人数** | Jobright 有桶 | ❌ ATS 不提供，**不补** |

### 6.3 明确不抄的

- ❌ 融资 / 新闻 / 高管团队 —— `MASTER-PLAN §4.3` 已冻结公司富化，**备查不排期**
- ❌ 推荐人 / 邮箱外联 —— 合规成本远大于收益
- ❌ 申请人数 —— 无数据源，宁可没有也不编
- ❌ 匹配分占位符 `-` —— 我们的 `MATCH SCORE` 要么给真值要么不给按钮

---

## 7. 落地方案

### 7.1 统一规则（P0，先定规矩）

在 `docs/job-company-field-connector-runbook.md` §展示层补一段：

> **缺失展示规则（三选一，禁止静默消失）**
> 1. **必标**：影响决策的字段（薪资、签证、地点、雇佣类型、工作模式）缺失时**必须**渲染"未注明"，不得隐藏。
> 2. **可算**：有可靠数据可推算的字段（薪资区间）用估算值 + `SalaryBenchmarkNote` 标注来源。
> 3. **可藏**：不影响决策的字段（Benefits、行业标签、公司简介片段）缺失时整块不渲染。
>
> 判定口径：**用户会不会因为看不见而误判？会 → 必须标；不会 → 可藏。**

⚠️ **这里和现有 runbook 有冲突**：runbook §展示层现写"缺失就隐藏"，但 `components/job-card-v2.tsx:151,175` 与 `job-detail-ui.tsx:539` 实际渲染的是"薪资未注明"。**两条规则打架，必须先改文档再改代码**，否则后续每个组件都会各自解释。

### 7.2 P0 · 三件零依赖改动（1 天）

| 改动 | 文件 | 验收 |
|---|---|---|
| 资历补第 6 级 `executive`（Director/Executive） | `src/lib/job-card-v2.ts:35` + `language-context.tsx` 三语文案 | 老数据 `lead` 不变；新枚举有中文"高管/董事"/英文 "Director/Executive"/繁中 |
| AI 摘要加署名 | 详情页摘要块下方 | 出现"AI 生成摘要，仅供参考" + 三语 |
| 详情页加"相似岗位"区 | `src/app/jobs/[id]/job-detail-view.tsx` | 至少 3 条、同 industry 或同 title 关键词、全部可点、空则不渲染 |

**为什么相似岗位排 P0**：Jobright 没有这块，是我们的**内链与停留时长优势**，且零数据依赖——现成的 `jobs_v3` 按 industry + title 相似度查即可。

### 7.3 P1 · 抽两个字段（3–5 天）

| 字段 | 抽取来源 | 展示规则 | 验收 |
|---|---|---|---|
| `start_season`（起聘季） | JD 文本正则 + 规则：`Spring/Summer/Fall/Winter + YYYY`、`starting in` | 仅 intern / entry 岗显示；抽不到就不渲染 | 抽 200 条，人工核对准确率 ≥90%，**抽不到的比例可以高，抽错的比例必须低** |
| `benefits_summary[]` | JD 的 Benefits 段落 | 最多 6 条，超出折叠；空则不渲染 | 同上 |

两者都进 `field_evidence`，遵守"无证据即空"。

### 7.4 P2 · 依赖 W1c（不新开）

- H1B 赞助历史区块（分布图 + 年度趋势）→ 走 `docs/MASTER-PLAN.md` W1c
- 新鲜度"在库 N 天" → 用 `first_seen_at` 算，注意别和 `posted_at` 混淆

---

## 8. 详情页目标结构（对齐 Jobright 的可抄部分）

```
面包屑
├ 事实条（11 字段，缺失的用「未注明」，不整行消失）
├ AI 摘要 + 「AI 生成」署名            ← 抄 Built In
├ 行业标签（最多 6 个，超出 +N）
├ 身份徽章：签证 4 态 / 是否需安全审查 / 是否限公民
├ Responsibilities（抽取）
├ Qualifications（技能 chips，must 加粗）
├ Required（must-have 列表）
├ Benefits（≤6 条）
├ 公司卡：logo · 一句话 · size_band · 行业 · 官网     ← 只用 company_info 已有字段
├ H1B 赞助历史（W1c 后接）              ← 「数据来源：美国劳工部」
├ 【新增】相似岗位（3–6 条）            ← Jobright 没有
└ 右栏：匹配分（真值或隐藏）· 简历优化 · 加入网申
```

**刻意不做的**：融资、新闻、高管、推荐人、申请人数。

---

## 9. 检查点

- Jobright 样本 A（`6ada6b9803d2da7528914e13` Rokt）与样本 B（`6a8e9facef981311b92fc52b` Leidos）可复现，两页对照即得"四策略混用"结论。
- Wellfound `Visa Sponsorship: Not Available` / `Relocation: Not Allowed` 可复现。
- Built In `Summary Generated by Built In`、`Skills Required` 可复现。
- 我们的 `jobCard.salaryNotListed` / `jobDetail.notListed` / `jobCard.sponsor.unknown` 在 `src/lib/language-context.tsx:1596,1668,1613`。
- runbook §展示层"缺失就隐藏"与组件实际行为冲突，已在本文件 §7.1 标注。

## 10. 回滚

本次未改任何源码/配置/库。回滚 = 删除 `tmp/ui1.ps1`~`ui3.ps1`、`builtin*.ps1`、`wellfound*.ps1`、`wttj*.ps1`、`wayup*.ps1`、`compet*.ps1`、`missing*.ps1`、`listjobs*.ps1`、`h1bpage.ps1` 与本文件。

---

当前:岗位展示页对照 / 已解剖 Jobright 双样本（完整 vs 缺字段）、归纳出"藏/标/估算"三策略与它的四策略混用问题、实测 Wellfound 与 Built In 的缺失处理 / 下一步：先改 runbook §展示层消除"隐藏 vs 未注明"的规则冲突，再落 P0 三件（资历第 6 级 / AI 摘要署名 / 详情页相似岗位）
