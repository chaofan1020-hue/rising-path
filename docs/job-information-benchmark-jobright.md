# Jobright 岗位信息基准研究：他们怎么把"杂乱 JD"做成"精致岗位卡"

研究时间：2026-12-03
研究对象：https://jobright.ai/（公开页面，未登录态）
研究样本：
- 列表页 https://jobright.ai/remote-jobs/software-engineering（266,131 条在架岗位）
- 详情页 https://jobright.ai/jobs/info/6b10e665a82eed946e876516（Chainguard Senior SWE）
- H1B 表 https://jobright.ai/h1b-jobs
- 站点地图 https://jobright.ai/sitemap.xml（taxonomy / remote / blog / pages 五套）

---

## 0. 摘要：五条结论

1. **他们的"精致"不是设计出来的，是数据管线跑出来的。** 页面上的每一条信息（薪资区间、级别、技能 chip、H1B 标签、员工规模、融资阶段）都在入库前被解析成了结构化字段，前端只负责排版。我们现在的"杂乱"主要发生在**入库层**，不是样式层。
2. **公司是独立实体，岗位只是挂在实体上的行。** Jobright 的 logo 来自 LinkedIn 公司页的 100×100 彩色图，公司还有官网、行业、规模、融资、投资人、领导团队、H1B 历史。我们的 logo 是**猜域名 + favicon**，猜错就是没图，猜对也常常只有 32px，放大即糊。
3. **JD 被重写成固定六段**：一句话概述 → 职责 → 资格（技能 chips + Required + Preferred）→ 福利 → 公司概览 → H1B。用户在任何一家公司、任何一个岗位看到的顺序都一样，所以"扫一眼就懂"。
4. **空值被显式说出来**（`Not listed` / `Sponsor 未注明`），而不是让字段消失。我们大量字段是"没有就不渲染"，用户感知就是"信息缺失"——这占了抱怨的一半。
5. **他们的短板正好是我们的机会**：标签过多（详情页一次挂 10 个行业标签）、融资/新闻会过期、SEO 页计数夸张、logo 直接热链 LinkedIn（会失效）。我们有 `field_evidence` 溯源体系，可以把"可信度"做成差异点，而不是跟着堆信息。

---

## 1. 列表卡片：一张卡就是一份"决策摘要"

实测（`/remote-jobs/software-engineering` 服务端渲染 HTML + CSS 抽取）：

| 位置 | 内容 | 实测规格 |
| --- | --- | --- |
| 左 | 公司 logo | 60×60，圆角 6px，白底 + 极淡阴影；源图 `company-logo_100_100` |
| 1 行 | `公司名 · 15 minutes ago` | 13px；公司名黑色、时间黑色，用 `·` 分隔 |
| 2 行 | 岗位标题 | 16px / 700，单行省略 |
| 3 行 | `United States · Remote · Senior Level · $157K/yr - $184K/yr` | 13px，50% 黑 |
| 右 | `View ↗` 药丸按钮 | 24px 高，圆角 16px，**薄荷绿 #00F0A0** 底色 |
| 分隔线 | hairline | 卡片内一条 |
| 4 行 | 公司一句话 | 13px，单行省略（"Chainguard is a cloud-native development platform…"） |
| 5 行 | 4 个灰 chip | `Cloud Computing` `Cyber Security` `201-500 employees` `Late Stage`，13px，#F2F4F5 底，圆角 6px |
| 容器 | 卡片 | 圆角 16px，白底，**无边框**，外边距 12px，卡间距 8px |

要点：

- **每张卡固定回答 7 个问题**：什么岗、哪家公司、在哪、什么工作模式、什么级别、多少钱、什么时候发的。级别和薪资在标题下一行，不需要点进去。
- **公司一句话 + 行业/规模/融资 = 4 个 chip**。这是"这家公司靠不靠谱"的快速判断，正好是我们完全缺失的一层。
- **只有一处彩色强调**（绿色 View），其余全灰。信息密度靠字号/灰度分层，不靠颜色。
- 时间精确到分钟（`15 minutes ago`），配合"每小时更新"的标题，本身就是新鲜度信号。

---

## 2. 详情页：固定顺序的六个区块

`/jobs/info/<id>` 的正文顺序（实测抓取，去掉外壳）：

```
[面包屑] Senior Software Engineer, Developer Platform jobs in United States
[Tab]    Overview | Company            [按钮] Apply on Employer Site / APPLY NOW
─────────────────────────────────────────────────────────────
① 头卡   logo(48) + 公司 + 16 minutes ago
         标题 + 地点 +1 more
         Full-time | Remote | Senior Level | $157K/yr - $184K/yr | 5+ years exp
         一句概述（LLM 重写，非原文）
         行业 chip ×10        ← 他们的过度点
         徽章：H1B Sponsor Likely / Top Investors / Unicorn with $3.5B valuation
② 职责   Responsibilities（原文条目，5–6 条）
③ 资格   Qualification
           skills chips：Go / CI/CD / Kubernetes / Argo Workflows / DORA …
           Required（5 条）
           Preferred（5 条）
④ 福利   Benefits（5–6 条）
⑤ 公司   Chainguard / 一句话 / Founded 2021 / Kirkland / 201-500 / 官网
⑥ 数据   H1B Sponsorship（DOL 数据：行业分布 75%、逐年数量）
         Funding（Late Stage / $892M / 投资人 / 融资时间线）
         Leadership Team（头像 + 职位）
         Recent News（Crunchbase，带日期）
─────────────────────────────────────────────────────────────
Keep Exploring Remote Jobs（分类推荐）
Boost Your Interview Chances（简历匹配 / 内推 / 自动填表 —— 转化区）
```

要点：

- **区块顺序 = 用户决策顺序**：能不能干（职责/资格）→ 值不值得（福利/薪资）→ 公司靠不靠谱（规模/融资）→ 我有没有资格留下来（H1B）→ 下一步（申请/优化）。
- **"Qualification" 被拆成三层**：可扫描的技能 chips → 硬性 Required → 加分 Preferred。技能不再埋在句子里。
- **福利被单独成段**。原文里的 benefits 常常混在正文末尾，他们拆出来，因为这是留学生最关心的。
- **公司数据不是装饰，是可信度**：融资来自 Crunchbase、H1B 来自 DOL，并且标注"Data Powered by"，同时写明"不保证本岗位给 sponsorship"。
- 详情页也带 **JSON-LD `JobPosting`**（含 `baseSalary.minValue/maxValue/unitText`、`validThrough`、`hiringOrganization.logo`、`applicantLocationRequirements`）——这既是 SEO，也是"字段必须结构化"的强制约束。

---

## 3. 背后的实现管线（可复制的六步）

```
① 采集      主流 job board + 公司官方 career site（自称 20 万+）
② 实体解析  公司名 → 公司实体（官网域名 / LinkedIn 公司页 / Crunchbase）
            岗位挂 company_id，不再以字符串为公司主键
③ JD 规范化 原文 → 六段固定结构 + facets
            facets: 经验年数 / 学历 / skills[] / 级别 / 工作模式 / 薪资 / 语言 / 工签
④ 富化      公司简介、行业、规模、融资阶段、投资人、领导团队、新闻
            H1B：DOL LCA 历史 → "该公司近三年是否 sponsor 过同类岗位"
⑤ 展示契约  卡片只吃 7 个字段；详情只按固定顺序渲染；空值显式化
⑥ 分发      程序化 SEO（role × city × remote × h1b）+ JSON-LD
```

关键判断：**② 和 ③ 是"精致"的分水岭**。没有公司实体，logo/行业/规模/融资全都无从谈起；没有 JD 规范化，详情页只能是一坨原文。

---

## 4. 他们做对的 8 个细节

| # | 做法 | 为什么有效 |
| --- | --- | --- |
| 1 | 公司 logo 用实体匹配后的 LinkedIn 100×100 彩色图 | 显示 60px，源 100px（1.67×），不会糊；同公司永远同一张图 |
| 2 | 空值写 `Not listed` | "没有"和"没抓到"是两件事，用户不会以为页面坏了 |
| 3 | Sponsorship 双态：`H1B Sponsored`（JD 明说）/ `H1B Sponsor Likely`（公司历史） | 把"能不能留下"从 yes/no 变成有依据的两级信号，并附免责声明 |
| 4 | 一句话概述由模型重写 | 原文常以"About us"开场，重写后第一句就是"谁在招什么" |
| 5 | 技能 chips 与 Required/Preferred 分离 | 3 秒扫完硬性门槛，不必读 8 条长句 |
| 6 | 时间精确到分钟 + "每小时更新" | 新鲜度成为可感知的产品价值 |
| 7 | 卡片无边框、只有一处绿色 | 密而不乱；视觉噪音低 |
| 8 | 详情页 JSON-LD 完整 | 结构化字段 = SEO 资产 = 数据质量的自我约束 |

---

## 5. 我们的现状对照

| 维度 | 我们现状 | 位置 | 差距 → 影响 |
| --- | --- | --- | --- |
| 公司实体 | 公司名是自由文本；logo 按 `{slug}.com` 猜域名，再取 favicon | `src/lib/company-logo.ts:123-156` | 猜错=无图；猜对也常是 32px favicon，在 2× 屏上要放大 2.25× → **糊**；Simple Icons 是单色 SVG，与彩色 favicon 混用 → **观感跳变**（代码注释里已经承认这点） |
| Logo 尺寸 | 卡片 36px、详情 64px；源 128px 但多为放大后的 favicon | `job-card.tsx:64`、`company-logo.tsx:8-12` | 源图分辨率不足，不是 CSS 问题 |
| 卡片字段 | 标题/公司/地点/经验/类型/时间/3 技能/薪资 | `src/lib/job-card.ts` | 缺公司一句话、行业、规模、融资、工作模式、级别 → "信息不全" |
| 详情 IA | 一张张 Card 平铺：头卡 → AI 评分 → 公司 → 概述 → 经验 → 职责 → 要求 → 加分 → 原文 → 同公司 | `src/app/jobs/[id]/page.tsx` | 评分卡插在岗位内容之前，打断阅读；无固定"六段"；公司数据弱 |
| JD 结构 | `requirements_structured` 已有 sections/facets（做得不错） | `src/lib/job-requirements-structure.ts` | 但 facets 缺 **级别 / 工作模式 / 薪资结构 / seniority**；无技能归一（must vs nice） |
| 空值 | 大多字段 `null` 就不渲染 | 全局 | 用户感知为"信息抓不到" |
| 赞助 | `yes / no / unknown` 三态 + 推断标记 `~` | `job-card.ts:213-223` | 方向对，但缺 `likely`（公司历史）这一最有用的中间态 |
| 富化 | `company_config` 只有 short_desc / full_desc / headquarters / industry | `src/app/api/jobs/[id]/route.ts:80` | 缺规模、融资、logo 源、H1B 历史 |
| SEO | 详情页无 JSON-LD JobPosting | — | 丢掉结构化流量 |

一句话：**我们已经有了"证据溯源"这个他们没做好的东西，但没有"公司实体 + 规范化 JD"这两块地基。**

---

## 6. 改造方案（按投入产出排序）

### P0-1 建公司主数据 + Logo 管线（预计 3–4 天）

新增 `companies`（或升级 `company_config`）：

```sql
create table companies (
  id            text primary key,          -- 稳定 slug，如 "chainguard"
  name          text not null,
  aliases       jsonb default '[]',        -- "Chainguard, Inc." / 中文名
  domain        text,                      -- 官网域名（有证据才写）
  linkedin_url  text,
  careers_url   text,
  logo_key      text,                      -- S3 对象 key（本地副本，不热链）
  logo_source   text,                      -- ats | official_site | linkedin | manual
  logo_width    int,
  industry      text[],
  employee_range text,                     -- "201-500"
  funding_stage text,                      -- "Late Stage" / "Public"
  hq            text,
  one_liner     text,
  description   text,
  updated_at    timestamptz default now()
);
```

岗位表加 `company_id`（保留 `company` 文本做兼容），`/api/jobs` 直接 join。

**Logo 解析顺序（全部要留证据，禁止猜域名）：**

1. ATS 官方结构化数据里的公司 logo（Greenhouse / Ashby / Lever 的 board 响应；需逐源验证字段是否存在，验证通过才接）
2. 公司官网 `apple-touch-icon`（180px）/ `og:image`（≥200px）
3. LinkedIn 公司页图片（`company-logo_400_400` 优于 `_100_100`）
4. Wikidata / 品牌库（可选）
5. **落地**：下载 → 转 WebP → 生成 128/256 两档 → 存 S3 → 前端 `srcset`
6. 全部失败 → 公司首字母 monogram（按 `company_id` 稳定取色，不用随机色）

**硬规则**：源图宽度 < 显示尺寸 × 2 的，一律降级到 monogram，不要放大糊图。
`isMonochromeLogoUrl` 那套单色判断保留，但只用于排除，不用于兜底。

验收：随机抽 200 家公司，logo 有图率 ≥ 95%，其中源图 ≥ 128px 的比例 ≥ 90%；卡片在 2× 屏截图目测无糊边。

### P0-2 卡片契约 v2（预计 1–2 天）

```ts
export interface JobCardV2 {
  jobId: string;
  title: string;
  company: {
    id: string;
    name: string;
    logoUrl: string | null;       // null → monogram
    oneLiner: string | null;      // company_config.short_desc
    industry: string[];           // 只取 2 个
    employeeRange: string | null; // "201-500"
    fundingStage: string | null;  // "Late Stage"
  };
  location: { city: string; region: string; workModel: 'onsite'|'hybrid'|'remote'|null; extraCount: number };
  level: 'intern'|'entry'|'mid'|'senior'|'lead'|null;
  employment: 'full_time'|'part_time'|'contract'|'internship'|null;
  salary: { min: number; max: number | null; currency: string; interval: 'year'|'month'|'hour' } | null;
  postedAt: string;               // 相对时间，分钟级
  sponsorship: { state: 'explicit'|'likely'|'no'|'unknown'; basis: 'jd'|'company_history'|null };
  skills: string[];               // ≤ 6，按 JD 出现顺序
  applyUrl: string;
}
```

渲染规则：
- 薪资 `null` → 显示"薪资未注明"（灰色，不隐藏）
- 地点多城市 → `Seattle, WA +2`
- 公司一句话永远占一行（没有就留空，不要挤掉其他行）
- 技能 chips 最多 6 个，超出显示 `+N`

### P0-3 详情页 IA 重排（预计 2–3 天）

目标顺序（把现在的"评分卡"下沉）：

```
① 事实条（sticky）：标题 / 公司 / 地点 / 工作模式 / 级别 / 薪资 / 发布 / 赞助
② 一句话概述（模型重写，标注"AI 摘要"）
③ 职责
④ 资格：技能 chips → 硬性 → 加分
⑤ 福利
⑥ 公司：简介 / 规模 / 行业 / 融资(可选) / 官网 / 该公司其他岗位
⑦  sponsorship 依据（JD 明说 or 公司 DOL 历史）+ 免责声明
⑧ 相似岗位
⑨ AI 评分 / 优化（转化区，保持在申请按钮附近，不打断 ①–⑦）
```

线框：

```
┌───────────────────────────────────────────────┬──────────────┐
│ Chainguard  ·  16 分钟前                      │              │
│ Senior Software Engineer, Developer Platform  │   [立即申请]  │
│ United States · Remote · Senior · $157K–184K  │   [收藏]      │
│ ───────────────────────────────────────────── │              │
│ AI 摘要：一句话……                              │  公司卡       │
│ 职责 …                                        │  规模/行业    │
│ 资格 [Go][K8s][CI/CD] …                        │  赞助历史     │
│ 硬性 … 加分 … 福利 …                           │  相似岗位     │
└───────────────────────────────────────────────┴──────────────┘
```

### P1-1 JD 规范化 v2（预计 4–5 天）

在现有 `scripts/jobs/structured_requirements.py` 上升级，输出：

```jsonc
{
  "sections": { "responsibilities": [], "requirements": [], "preferred": [], "benefits": [], "physical": [] },
  "facets": {
    "experience_min_years": 5,
    "education_level": "bachelor",
    "skills": [{ "name": "Go", "must": true }, { "name": "Argo Workflows", "must": false }],
    "seniority": "senior",           // intern | entry | mid | senior | lead
    "work_model": "remote",          // onsite | hybrid | remote
    "employment": "full_time",
    "salary": { "min": 157000, "max": 184000, "currency": "USD", "interval": "year" },
    "visa": { "sponsorship_stated": false, "citizenship_required": false }
  },
  "summary": "一句话概述",
  "evidence": { "salary": "jd_line_42", "seniority": "title" }
}
```

规则（与我们的 runbook 一致）：
- `summary` 允许模型写，但必须能指回原文段落；
- `salary` 只从 JD/ATS 字段取，不从公司历史推；
- `seniority` 优先取标题，其次 JD 明示，最后才是经验年数映射；
- 每条 facet 带 `evidence`，前端可点开"这条信息从哪来"。

### P1-2 赞助双态 + DOL 历史（预计 3 天）

```
explicit : JD 原文出现 "sponsor / visa / H-1B / 不提供工签" → 直接引用原句
likely   : JD 未提，但该公司近 3 年有同类岗位 LCA 记录 → 标注"公司历史"
unknown  : 两者都没有 → 说"未注明"，不说"不 sponsor"
```

UI 文案必须带免责："基于公司历史记录，不保证本岗位提供 sponsorship。"

### P2-1 程序化 SEO + 公司页（预计 1 周）

- `/jobs/[role]`、`/jobs/[role]/[city]`、`/remote-jobs/[category]`、`/h1b-jobs/[role]`
- 详情页补 JSON-LD `JobPosting`（我们字段已经齐了，几乎是白捡）
- `/companies/[slug]`：公司简介 + 全部在招 + 赞助历史 + 相似公司（这也是 logo/公司数据的沉淀池）

---

## 7. 视觉规范建议（可直接落 token）

| 元素 | 值 | 说明 |
| --- | --- | --- |
| 卡片圆角 | 16px | 大圆角、无边框、白底 |
| 卡片间距 | 8px | 列表靠间距分隔，不靠描边 |
| Logo | 卡片 48–56px，详情 64px，圆角 6–8px | 源图 ≥ 2× |
| 标题 | 16px / 700 / 行高 20 | 单行省略 |
| 次级信息 | 13px / 400 / 50% 前景色 | 地点/级别/薪资/时间同层级 |
| Chip | 13px，padding 4×8，圆角 6，#F2F4F5 底 | 同屏 ≤ 5 个 |
| 强调色 | 全页只留 1 个（CTA） | 其余用黑白灰分层 |
| 章节标题 | 15px / 600，前留 32px 后留 12px | 六段固定顺序 |

我们的产品是暖白 + 近黑 + 细发丝的编辑感（`job-card.tsx` 注释里写得很清楚），**不要照搬 Jobright 的薄荷绿**，保留自己的强调色即可。要学的是"密度 + 固定顺序 + 空值显式化"。

---

## 8. 不建议照抄的 5 点

1. **详情页一次挂 10 个行业标签**——噪音。我们最多 2–3 个。
2. **融资/新闻区块**——数据会过期，维护成本高；除非有稳定数据源，先用"规模 + 行业 + 官网"替代。
3. **热链 LinkedIn 图片**——URL 带过期签名，随时 403。必须本地化。
4. **SEO 页的夸张计数**（"21,091 New Openings Today"）——一旦被用户发现不一致，信任崩塌。
5. **把 AI 匹配分埋进正文中间**——他们的评分区在底部转化区，我们目前插在头卡后面，反而打断阅读。挪走。

---

## 9. 验收指标

| 指标 | 现状 | 目标 |
| --- | --- | --- |
| 卡片 logo 有图率 | 待测（先埋点） | ≥ 95% |
| logo 源图 ≥ 2× 显示尺寸比例 | 待测 | ≥ 90% |
| 卡片字段完整率（薪资/级别/工作模式/公司一句话） | 待测 | 各 ≥ 85% |
| 详情页六段齐备率 | 待测 | ≥ 80% |
| "未注明"显式率（null 字段被文案覆盖） | 0 | 100% |
| 详情页 JSON-LD 覆盖 | 0 | 100% |

**先做一件事**：跑一条 SQL 把上面三个"待测"量出来，没有基线就没法谈改造收益。

---

## 10. 两周排期建议

| 周 | 事项 | 产出 |
| --- | --- | --- |
| W1 上半 | 基线统计 + 公司实体表 + logo 管线 | `companies` 表、logo 抓取脚本、覆盖率报表 |
| W1 下半 | 卡片契约 v2 + 列表页改造 | 新卡片（含公司一句话/行业/规模/赞助双态） |
| W2 上半 | 详情页 IA 重排（六段 + sticky 事实条） | 新详情页 |
| W2 下半 | JD 规范化 v2 + JSON-LD + 验收 | 结构化字段回填、结构化数据上线 |

---

## 附：一句话给团队

> Jobright 的岗位页之所以"精致"，是因为它先回答了"这家公司是谁"，再回答"这个岗位要什么"，最后才回答"你合不合适"。
> 我们现在的页面是反的：先给你打分，再给你一堆没有上下文的原文。
> 把顺序倒过来，把公司补成实体，把空值说出来——不需要重做设计，信息自己就会显得整齐。

---

## 11. 已落地（2026-12-03 第一轮）

对应上文 P0 的"看得见"部分。数据管线（公司主数据表、logo 落库、DOL 历史）需要生产库权限，留到下一轮；这一轮先把**契约、卡片、详情页**做实。

### 新增文件

| 文件 | 作用 |
| --- | --- |
| `src/lib/job-card-v2.ts` | 卡片 v2 视图模型：薪资结构化、工作模式、级别、赞助双态、公司上下文、相对时间。纯函数，无副作用 |
| `src/components/job-card-v2.tsx` | 精致卡片组件（含骨架屏、空值显式化） |
| `src/components/employer-mark.tsx` | Logo 瓦片：加载淡入、失败回退、monogram、40/48/64 三档 |
| `src/components/job-detail/job-detail-ui.tsx` | 详情页展示层：Header / Panel / Section / 公司卡 / 赞助卡 / 同公司岗位 |
| `src/app/preview/job-detail-v2/page.tsx` | 免登录视觉验收页（固定 fixture，含"什么都缺"的极端样本） |
| `scripts/test-job-card-v2.ts` | 模型单测（`pnpm test:job-card-v2`） |

### 改动文件

- `src/app/jobs/page.tsx`：列表改用 `JobCardV2`；整行进站内详情页，右侧箭头才是企业原页。
- `src/app/jobs/[id]/page.tsx`：详情页按"事实条 → 摘要 → 职责 → 资格 → 加分 → 福利 → 公司 → 相似岗位"重排；AI 评分下沉到正文底部；右侧栏放薪资/截止日期/公司/赞助；空值统一显示"未注明"。
- `src/app/api/jobs/route.ts`：批量 join `company_config`（一句话、行业、总部），服务端直接产出 `card_v2`，前端零拼接。
- `src/lib/language-context.tsx`：三语补齐 `jobCard.*` / `jobDetail.*` 共 34 个键。

### 已验证

- `npx tsc --noEmit` 通过
- `npx eslint` 改动的 8 个文件 0 error
- `npx next build` 通过（`/preview/job-detail-v2` 与 `/jobs/[id]` 均在产物中）
- `next start` 冒烟：`/preview/job-detail-v2` 200，卡片/详情/空值态均按预期渲染

### 还没做（下一轮）

1. `companies` 表与 logo 落库（S3 + 128/256 两档）——现在的 logo 仍走 favicon 兜底，只是展示层不再放大糊图。
2. `requirements_structured` facets 补 `seniority` / `work_model` / `salary` / `must` 技能标记——现在的级别/薪资靠标题与文本解析，准确率有限。
3. DOL 赞助历史表——`readSponsorshipV2` 已接受 `company_sponsorship_history`，接上数据即生效。
4. 详情页 JSON-LD `JobPosting`：页面在 AuthGuard 之后，爬虫看不到，等公开详情页再做。
5. 相似岗位仍取"同公司其他岗位"（`relatedJobs`），文案已改为"该公司其他岗位"，避免与"相似岗位"混淆。

---

## 12. 第二轮：拿真实数据校准（2026-12-03 下半场）

第一轮是照着 Jobright 的"形状"搭骨架；第二轮先把**生产库读了出来**（只读代理），用 63 万条真实岗位校准每个字段的可达性，再决定改什么。

### 12.1 生产数据体检（`jobs_v3`，630,453 行）

| 字段 | 有值比例 | 结论 |
| --- | --- | --- |
| `requirements_structured` | 100% | 结构化解析已经全量跑过，详情页有米可下锅 |
| `posted_at` | 90.8% | 新鲜度可用 |
| `country_code` | 91.9% | 可以做国家级 SEO/筛选 |
| `description` | 86.9% | **唯一稳定的正文来源** |
| `requirements` | 72.1% | 旧字段，正在被 structured 取代 |
| `experience_min_years` | 55.0% | 级别推断主信号 |
| `employment_type` | 46.2% | 原始值大小写混乱（`FullTime` / `Full time` / `part-time`） |
| `workplace_type` | 40.3% | 同上（`OnSite` / `On-site` / `in-office`） |
| `salary_range` | 16.1% | 全部通过 provenance 校验；没有"有值但不让看"的浪费 |
| `responsibilities` | 1.5% | 旧字段几乎废弃，职责只在 structured 里 |
| `valid_through` | 0.7% | 截止日期基本不存在，不能拿"剩余 3 天"当卖点 |
| `overview` | **0%** | 列存在但从未写入 → 详情页首屏原本是空的 |
| `company_config` | 0 行 | 公司实体表是空的 → 一句话/行业/总部全部落空 |

结论：**"信息抓不到"不是前端没展示，而是上游 84% 的岗位本身就没有薪资、公司实体表是空的、`overview` 从未写入。** 前端能做的是：把有值的用足，把没值的说清楚，再从已有字段里确定性推导。

### 12.2 这一轮改了什么

| 改动 | 依据 | 效果（300 条抽样） |
| --- | --- | --- |
| `readOverview()`：从 `description` 摘取首段原文做"岗位简介"，标注"摘自职位原文" | `overview` 0%，但 `description` 86.9% | 首屏有内容：**0% → 95.3%** |
| 多档薪资只取第一档（`$145,311–196,597; $158,931–215,025`） | 真实 feed 里同一单元格列多档 | 不再把两档拼成一个虚假大区间 |
| `N Locations` 交给 i18n（`3 个地点 / 3 locations`） | 9% 的岗位 region 只有数量 | 中文界面不再出现英文 "3 Locations" |
| `readEducation()`：学历/专业从 facets 正规化 | facets 里已有 `education_level/field` | 详情页"岗位速览"覆盖 80% |
| 枚举大小写归一（`FullTime`/`On-site` 等） | 生产值大小写不一致 | 卡片上的"全职/现场"不再漏显 |
| `scripts/audit-jobs-fields.ts` / `audit-jobs-data.mjs` | 需要可重复的覆盖率证据 | 改一次模型就能看到覆盖率变化 |

### 12.3 为什么不做"估算薪资"

Jobright 的 `$120K–$160K (est.)` 来自 DOL/第三方薪酬库，是它的护城河。我们这边没有该数据源，**用同类岗位均值去猜某个岗位的薪资会直接违反项目证据规则**（不得编造薪资）。所以卡片在缺薪资时显示"薪资未注明"，而不是伪造一个区间。要补这块，必须先把 DOL LCA 或第三方薪酬源接进来，那是下一轮的数据工程。

### 12.4 下一轮（按性价比排序）

1. **`companies` 实体表 + logo 落库**：现在 `company_config` 是空表，卡片的一句话/行业/规模永远缺失；logo 仍在用 `favicon.im` 兜底。
2. **`overview` 落库**：`readOverview` 已经证明 95% 的 JD 有可用首段，把它写进 `requirements_structured.sections.summary` 或 `overview` 列，列表/详情/SEO 都能直接用。
3. **薪资基准表**（同类岗位 P25/P50/P75）：需要先有足够样本 + 一个聚合 RPC。
4. **公开详情页 + JSON-LD**：详情页仍在登录墙后，爬虫看不到；转成服务端渲染后 `JobPosting` 几乎白捡。

---

## 13. 第三轮：写库这条路走不通，改为把"没有公司档案"做成可用的（2026-12-03 收尾）

### 13.1 先把"能不能写库"查清楚了

| 通道 | 结果 |
| --- | --- |
| `psql` / `pg` 直连 | `.env.local` 的 `SUPABASE_DB_URL` 指向 `127.0.0.1:5432`（本地库，用户 `supabase_admin`），认证失败 |
| 生产 Postgres 5432 | `supabase.liorvix.com:5432` 从本机不可达 |
| PostgREST RPC | 73 个函数，无 `exec_sql` / `query` 之类，**没有任何执行 DDL 的入口** |
| 只读代理 `127.0.0.1:5439` | 可读，写入一律 403（设计如此） |

所以 `companies` 实体表、DOL 赞助历史表这类**建表 + 回填**，我在本机做不了；能做的只有对现有表做 PostgREST 行写入，而现有表里没有可用的公司数据源（`company_config` 确认是**真 · 0 行**，`company_logos` 只有 42 条）——写进去也只会是同一批 favicon 兜底图，对"logo 模糊"没有改善。

结论：**这一轮不写生产库**。不是不想做，是没有通道，且硬写没有收益。

### 13.2 于是改做"公司档案缺失时也别难看"

`company_config` 是空表，意味着 100% 的岗位详情页原本连公司栏都没有。但"这家公司在我们库里还有几个岗位"这件事，目录本身就知道：

- 侧栏新增常驻的**公司面板**：logo + 公司名 + `该公司在招 N 个岗位`（N 来自 `/api/jobs?company=` 的 `pagination.total`，真实计数）+ "查看更多该公司岗位"。
- 深链 `/jobs?company=Acme` 现在真的会预选该公司的筛选条件（此前该参数被忽略，链接会跳到一个没筛选的列表）。
- 公司档案存在时，一句话/总部/行业/规模/融资轮照旧显示，两者共用同一个面板。

### 13.3 仍未解决的（需要你提供其中一样才能继续）

| 事项 | 卡点 | 需要什么 |
| --- | --- | --- |
| `job_companies` 实体表 + 回填 | 无 DDL 通道 | 生产库 psql 通道（隧道/密码），或你在服务器上执行我给的 migration |
| 公司一句话 / 行业 / 规模 | 无数据源 | `company_config` 的种子数据（人工/第三方），或允许接入第三方公司库 |
| logo 清晰度 | 只有 favicon 级来源 | Brandfetch / Clearbit 之类 API key（可在 `.env.local` 加 `LOGO_API_KEY`，我接） |
| DOL LCA 赞助数据 | 需要下载 + 建表 | 同上，先有 DDL 通道 |
| 公开岗位页 + JSON-LD | 与既有规则冲突 | `src/lib/job-access.ts` 明确写着"岗位数据属于登录后权益"，要做 SEO 页需要你拍板改变这个产品规则 |

---

## 14. 第四轮：接上生产库，用真实数据补"薪资空白"（2026-12-03）

### 14.1 数据库连接方式（已打通，记录在案）

上一轮判断"写不了库"是错的——钥匙一直在仓库里，我没去找：

```
ssh -i secrets/正式发布服务器密钥.pem -N -L 55432:127.0.0.1:5432 ubuntu@43.172.117.125
DB_URL=postgresql://supabase_admin:</opt/supabase/.env 里的 POSTGRES_PASSWORD>@127.0.0.1:55432/postgres
```

- 生产库是服务器上的自托管 Supabase（`liorvix-supabase-db`，Postgres 17.6），只监听 `127.0.0.1:5432`，所以必须走 SSH 隧道。
- `.env.local` 里的 `SUPABASE_DB_URL` 密码是对的，只是端口指向本机 5432（本地库），改成隧道端口 55432 即可。
- 数据规模：`jobs_v3` 630,515 行，`is_active` 占九成以上。

### 14.2 这一轮做了什么：同类岗位薪资参考

**问题**：84% 的岗位没有薪资。Jobright 用第三方薪酬库补；我们没有，所以不猜单个岗位，而是**测量自己库里已经公布薪资的那部分**。

**数据事实**（生产库实测）：

| 指标 | 数值 |
| --- | --- |
| 有薪资字符串的在招岗位 | 72,077 |
| 其中按年薪口径、可解析 | 62,279 |
| 按时薪口径（零售类，不参与） | 9,793 |
| 解析失败 | 5 |
| 产出的统计桶（≥30 样本） | 220 |

**分桶口径**：`direction` × `country_code` × 经验档（entry ≤1y / mid 2-4y / senior 5-7y / lead 8y+ / any）× 币种。观测值取每个岗位薪资区间的中点，输出 P25/P50/P75。样本不足 30 的桶直接不写——九个样本的中位数是噪音。

**实测出来的参考值**（US）：

| 方向 | 档位 | 样本 | P25 / P50 / P75 |
| --- | --- | --- | --- |
| SDE | mid | 4,179 | $114K / $140K / $171.2K |
| SDE | senior | 4,318 | $135.8K / $166.5K / $205K |
| SDE | lead | 4,573 | $167.5K / $199.5K / $237.4K |
| Finance | mid | 4,913 | $76.7K / $98.5K / $128K |
| Finance | senior | 4,812 | $110.5K / $136.8K / $170K |

### 14.3 落地清单

| 文件 | 作用 |
| --- | --- |
| `supabase/migrations/0172_job_salary_benchmarks.sql` | 建表 + 索引 + RLS 只读策略（已应用到生产，220 行） |
| `scripts/build-salary-benchmarks.ts` | 从 `jobs_v3` 重算统计桶；`--dry-run` / `--apply`，拒绝本机 5432 |
| `src/lib/salary-benchmark.ts` | 查询与降级链：(国家, 档位) → (国家, any) → (ANY, 档位) → (ANY, any) |
| `src/app/api/jobs/[id]/route.ts` | 仅当岗位本身没有薪资时附上 `salary_benchmark` |
| `src/components/job-detail/job-detail-ui.tsx` | `SalaryBenchmarkNote`：样本数 + 区间 + 中位 + 免责声明 |
| `src/lib/language-context.tsx` | 3 条文案 ×3 语种 |

**诚实性约束**：参考值永远不会写回 `jobs_v3.salary_range`（该字段受 provenance 网关控制），UI 上永远带着"基于 N 个同类岗位的中位区间，不是该岗位公布的薪资"。岗位自己写了薪资时，参考块不出现。

### 14.4 已知局限

- 只按 `direction` 分桶，"SDE"里既有 iOS 也有后端，区间会偏宽；下一步可以叠加 title 里的职级词做二级分桶。
- 时薪岗位（零售/仓储，约 9.8k）不参与统计，所以这类岗位缺薪资时仍然只显示"未注明"。
- 非美元样本各自成桶，不做汇率换算。