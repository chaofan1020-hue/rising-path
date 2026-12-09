# 03 · 签证赞助（Visa Sponsorship）数据：来源、匹配与落地边界

> 调研时间：2026-12-08　性质：**调研记录，不是排期计划**。由此衍生的任务先在 `docs/MASTER-PLAN.md` §4 登记归属工作流。
> 本文结论会改变 `jobs.sponsorship` 与 `SponsorKind` 的语义，动代码前先读 §1、§4.4。
>
> 证据等级约定：
> **A** = 本次直连官方/目标站点核实（URL 见 §9）；**B** = 本仓库内既有取证文档（`docs/research/jobright-data-pipeline-2026-12.md` 等）；
> **C** = 行业常识或未能在本次环境复核（联网检索端点故障，见 §8 待核实）。

---

## 0. 结论先行

1. **不存在可用的官方 API，只有季度批量文件。** 美国 DOL/OFLC 的 LCA 披露数据、USCIS H-1B Employer Data Hub 都是「网页查询 + xlsx/csv 下载」，没有任何公开 REST/RESTful 接口。任何号称「签证数据 API」的第三方都是在转售这两份公版文件的加工结果。
2. **真正的门槛不是拿数据，是把公司名对齐到雇主记录，再决定「敢说到什么程度」。** 拿数据是几天的事；实体归一化和置信度是几个月的事，而且做不好会批量误导用户。
3. **本仓库已经做了一半。** `SponsorKind`（explicit/likely/no/unknown）+ `SponsorBasis`（jd/company_history）的展示契约、`company_sponsorship_history` 这个数据入口、免责文案都齐了（§1）。**缺的只有一张「公司级证据表」和一个摄入任务**，不需要重做 UI。
4. **推荐路线**：LCA 季度文件 → `company_sponsorship` 聚合表（公司 × SOC 主组 × 3 年窗口）→ 喂现有 `company_sponsorship_history.similarRolesLastThreeYears` → 复用 `readSponsorshipV2`，一条展示路径，零分叉。
5. **最大的坑**：把「公司有 LCA 记录」讲成「这个岗位 sponsor」。LCA 只是**雇主的申请意图**，不是 offer，不是本岗位，也不是获批。DOL 自己都不背书这一点（§3.1 引文）。

---

## 1. 本仓库现状（决定了方案必须长什么样）

| 已有 | 位置 | 含义 |
|---|---|---|
| `jobs.sponsorship varchar(20)`，取值 `yes`/`no`/`unknown` | `supabase/migrations/0001_initial_schema.sql:41` | 岗位级三态，已进索引与 facet：`0134`、`0137`、`0157`、`0173`、`0176`、`0177` |
| `SponsorKind = 'explicit' \| 'likely' \| 'no' \| 'unknown'` | `src/lib/job-card-v2.ts:37` | **展示层是四态**，比数据库列多一个「likely」 |
| `SponsorBasis = 'jd' \| 'company_history' \| null` | `src/lib/job-card-v2.ts:39` | 已经区分「正文写明」与「公司历史推断」 |
| `readSponsorshipV2()` | `src/lib/job-card-v2.ts:408-424` | 判定收敛点，规则见下 |
| `CompanySponsorshipHistory { similarRolesLastThreeYears, lastYear }` | `src/lib/job-card-v2.ts:112-116` | **这就是给本文方案预留的入口，但生产代码里没有任何地方填它**（只在 `src/app/preview/*` 的 fixture 里出现过 `similarRolesLastThreeYears: 3`） |
| `companies` 主数据表 | `supabase/migrations/0178_companies.sql` | `name` 唯一索引建在 `lower(btrim(name))`，另有 `domain`/`domain_source`/`industry`/`hq_country`/`profile_status`，RLS + `revoke`/`grant` 规范已成文 |
| `detectSponsorship()` | `src/lib/utils.ts:9-114` | 纯关键词 + 大厂白名单兜底 |
| 免责与依据文案 | `src/lib/language-context.tsx:1614,1624-1627`（三语） | 「依据 · 岗位正文明确说明 / 公司历史担保记录」+「仅作参考，不保证本岗位提供」 |

`readSponsorshipV2` 的现行规则（照抄，**这是既有产品口径**）：

```
normalised = 'no'      → { kind: 'no',      basis: 'jd' }
normalised = 'yes'     → 若证据来源是推断(pending_recheck / official_description_inferred)
                         则 { kind: 'likely', basis: 'company_history' }
                         否则 { kind: 'explicit', basis: 'jd' }
否则若 history.similarRolesLastThreeYears > 0 → { kind: 'likely', basis: 'company_history' }
否则 → { kind: 'unknown', basis: null }
```

### 1.1 `detectSponsorship` 的已知误判（必须在接入真数据前处理）

| 问题 | 证据 | 后果 |
|---|---|---|
| 把「欢迎需要 sponsor 的候选人」判成不 sponsor | `src/lib/utils.ts:51-55` 把 `require sponsorship` / `will require sponsorship` / `need sponsorship` 放进 **NO 关键词**，而 NO 分支**优先于** YES 分支（`:62-66`） | 反向漏报，最伤转化 |
| 「EOE 声明」被判成 sponsor | `:76-83` 把 `equal opportunity employer` 等放进 likely→**返回 `yes`** | 几乎所有大公司 JD 都有这句 → 大面积假阳性 |
| 「relocation assistance」被判成 sponsor | 同上 | 搬迁补贴与签证担保无关 |
| 大厂白名单硬编码 | `:94-111`，`description.length < 50` 时按公司名返回 `yes` | 无证据来源，违反 AGENTS.md「禁止用模型猜测没有官方证据的字段」 |

> 结论：现有 `jobs.sponsorship=yes` 的数据**不能当作已验证事实**。接入官方数据时应先跑一次全量复核，把 `detectSponsorship` 的结果降级为 `field_evidence.source='jd_keyword_inferred'`（对应 `pending_recheck`），再由 `readSponsorshipV2` 映射成 `likely`。**不要直接改历史行。**

---

## 2. 竞品怎么标（对比表）

| 产品 | 标注粒度 | 标签形态 | 数据来源（证据等级） | 可信度表达 | 对 Liorvix 的可借鉴 / 不可借鉴 |
|---|---|---|---|---|---|
| **Jobright** | 岗位级 | `H1B Sponsored` / `H1B Sponsor Likely` / `No H1B`、`U.S. Citizen Only`、`Security Clearance Required` | DOL LCA（页面署名 "Data Powered by US Department of Labor"）+ JD 文本解析（**B**，仓库内有取证：`docs/research/jobright-data-pipeline-2026-12.md:104-158`） | 仅一句「历史记录不保证本岗位」，无置信度分级 | ✅ 三态+反向标签的结构可直接抄；✅ 公司级年度计数 + 职能分布的做法可抄；❌ 它自己有名实不符（Leidos 历史为空、Brim 判定与展示不自洽）——**这正是我们的机会点** |
| **MyVisaJobs** | 公司级 / 职业级 | 「Jobs Offered: 3,635」这类三年累计数、H-1B/绿卡赞助商榜、cap-exempt 雇主榜、OPT/CPT/J-1 雇主榜 | LCA 聚合（**A**：`myvisajobs.com` 首页） | 靠「统计口径」表达，不承诺岗位 | ✅ 只做公司级、绝不落到岗位，是**最稳的法律姿态**；✅ cap-exempt 榜是差异化数据（LCA 无法直接给）；❌ 计数不分 SOC，容易让人以为「这家什么都 sponsor」 |
| **h1bdata.info** | 单条记录级 | 按 employer / job title / city / year 查，出 LCA 明细（base salary、submit date、start date） | LCA 直接索引，2016-04 至 2026-06，380 万+ 条（**A**：站点自述 + 「DOL disclosure data does not indicate the employer's intended use for the LCA」） | 明确写「不指示雇主用途」 | ✅ 这句免责是**行业里最准确的口径**，我们应借鉴这句话而不是它的展示；❌ 明细级薪资页会把产品变成「薪资站」，且薪资只是申报的 prevailing/required wage，不是实发 |
| **H-1B Grader** | 公司级 | 公司签证画像、排名、按年趋势 | LCA + USCIS（**C**：本次 `h1bgrader.com` 返回 Cloudflare 403，未取证） | 有「score」类表达 | ⚠️ 打分很吸引人但不可解释，慎用 |
| **LinkedIn** | 岗位级筛选项 | 「Visa sponsorship」筛选器（时有时无、口径未公开） | JD 文本字段/雇主自填（**C**，未复核） | 无 | ❌ 不可作为数据源；✅ 但说明**用户期待的是「能筛选」**，我们已有 `require_yes`/`exclude_no` 两种筛选语义（`src/lib/ai-match-filters.ts`） |
| **Indeed** | 无专门筛选 | 无签证标签，只能靠 JD 文本 | 聚合（**C**） | 无 | ❌ 不构成对标 |
| **Handshake** | 岗位级属性 | 面向校园的岗位属性里可能有雇主自报字段（**C**） | 雇主自报 + 校方接入（**C**） | 无 | ⚠️ 「雇主自报」比我们的公开数据更权威，但覆盖率只在接入雇主内 |
| **Simplify** | 岗位级 | 卡片上的赞助标记（**C**：本次首页未出现签证标签） | 公开数据 + JD（**C**） | 弱 | ✅ 卡片级标记的视觉语言可参考（我们已有 `SPONSOR_TONE`） |
| **Interstride** | 公司级 + 岗位筛选 | 面向国际学生的 H-1B 雇主库 + 岗位筛选（**C**） | 公开数据 + 高校合作 | 弱 | ✅ 它的用户群与我们完全重合，值得单独做竞品复查 |

**三点观察**

1. **只有 Jobright / Simplify / Interstride 把标签落到岗位级**；传统站（MyVisaJobs、h1bdata）停在公司级或记录级。岗位级是体验优势，也是**误报风险最高**的地方。
2. **没有一家把置信度表达清楚**——全是「一句免责 + 一个标签」。这是差异化空间，但也是法律责任最集中的地方（§7.4）。
3. 所有产品的原始数据其实是**同一份公版文件**。差异全在实体对齐、SOC 匹配、文案与更新频率上。

---

## 3. 美国官方公开数据源

### 3.1 DOL OFLC · LCA 披露数据（Labor Condition Application Disclosure Data）

| 项 | 内容 |
|---|---|
| 发布方 | 美国劳工部就业与培训管理局 外国劳工认证办公室（DOL / ETA / OFLC） |
| 入口 | <https://flag.dol.gov/performance-data>（旧域 `foreignlaborcert.doleta.gov/performancedata.cfm` 已 301 到 dol.gov） |
| 形态 | 按 **财年 + 季度** 发布的 xlsx / csv 单文件；同期另有记录布局（record layout）说明 |
| 覆盖签证类别 | **H-1B、H-1B1（智利/新加坡）、E-3（澳洲）**——不是只有 H-1B。按 `VISA_CLASS` 过滤 |
| 更新频率 | 季度；财年季度结束后约 1 个季度内发布 → **实际滞后 1–2 个季度** |
| 体量 | 数十万行 / 季度量级（含多工作地点展开行，同一 `CASE_NUMBER` 可多行）；全财年 50–70 万行量级 |
| 许可 | 美国联邦政府作品，不受版权保护（17 U.S.C. §105），**可再分发**；需注明来源与版本（FY/Q），不得暗示官方背书 |
| API | **无**。只有文件下载 |

**字段**（✅ = 多次公开文档与二手索引均出现，可视为必有；⚠️ = 本次未能逐字核对表头，落地前必须拿一份真实季度文件 `head -1` 验证）

| 类别 | 字段 | 等级 |
|---|---|---|
| 案件 | `CASE_NUMBER`、`CASE_STATUS`（Certified / Denied / Withdrawn）、`DECISION_DATE`、`VISA_CLASS` | ✅ |
| 职位 | `JOB_TITLE`、`SOC_CODE`（6 位，如 `15-1252`）、`SOC_TITLE`、`FULL_TIME_POSITION` | ✅ |
| 期间/规模 | `BEGIN_DATE`、`END_DATE`、`TOTAL_WORKER_POSITIONS`、`NEW_EMPLOYMENT`、`CONTINUED_EMPLOYMENT`、`CHANGE_PREVIOUS_EMPLOYMENT`、`NEW_CONCURRENT_EMPLOYMENT`、`CHANGE_EMPLOYER`、`AMENDED_PETITION` | ✅ |
| 地点 | `WORKSITE_CITY`、`WORKSITE_COUNTY`、`WORKSITE_STATE`、`WORKSITE_POSTAL_CODE`、`TOTAL_WORKSITES` | ✅ |
| 工资 | `WAGE_RATE_OF_PAY_FROM`、`WAGE_RATE_OF_PAY_TO`、`WAGE_UNIT_OF_PAY`、`PREVAILING_WAGE`、`PW_UNIT_OF_PAY`、`PW_WAGE_LEVEL`、`PW_OES_YEAR`、`PW_SOURCE` | ✅ |
| 雇主 | `EMPLOYER_NAME`、`EMPLOYER_BUSINESS_DBA`、`EMPLOYER_ADDRESS1/2`、`EMPLOYER_CITY/STATE/POSTAL_CODE`、`EMPLOYER_PHONE`、`NAICS_CODE`、`PRIMARY_ENTITY` | ✅ |
| 合规标记 | `H1B_DEPENDENT`、`WILLFUL_VIOLATOR`、`SUPPORT_H1B`、`STATUTORY_BASIS` | ✅ |
| 代理人 | `AGENT_ATTORNEY_*`、`LAWFIRM_NAME_BUSINESS` 等 | ⚠️ |
| **`EMPLOYER_FEIN`** | **我的判断是公开披露文件里没有完整 FEIN**（只有雇主名 + 地址 + NAICS）。USCIS 侧只给税号**后四位** | ⚠️ **与任务简报的假设冲突，必须以真实表头为准** |

> **对简报的一处修正**：不要指望用 FEIN 做主键对齐。公开数据给不了完整 FEIN，「FEIN 对齐」这条路线在美国侧基本不可行。可行的是 `名称 + 州 + NAICS + 邮编` 的多字段匹配 + 域名人工确认（§4.1）。

> **本次实测限制**：本环境对 `flag.dol.gov` 与 `www.dol.gov` 的直连均返回 **403**（CloudFront / Akamai 拦非浏览器 UA），`web.archive.org` 与两个公共 CORS 代理也不可达。因此字段表是「二次来源 + 记录布局记忆」，**不是逐字核对**。落地第一步必须是一台能正常访问 DOL 的机器上人工下载一份季度文件。

### 3.2 USCIS · H-1B Employer Data Hub

| 项 | 内容（**A**：<https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub> 及其 "Understanding" 页） |
|---|---|
| 覆盖 | **FY2009 – FY2026 Q4**（Q4 即当年 7–9 月） |
| 粒度 | 按 **财年 × NAICS(2 位) × 税号后四位 × 州 × 市 × ZIP** 聚合的**计数**；分 `New Employment` / `Continuation` / `Change with Same Employer` / `New Concurrent` / `Change of Employer` / `Amended` 六类，各有 Approval 与 Denial |
| 身份识别 | **税号后四位**（不是全号）；**每个税号取「最常见的雇主名拼写」** |
| 更新 | 季度（官方示例：本财年 Q1 数据在次年 4 月发布；实际常晚于这个节奏） |
| 下载 | 查询界面 → Crosstab View → Download to Excel，可选 xlsx / csv；另有年度归档文件页 |
| API | 无 |
| 权威性 | **这是「获批」数据**（USCIS 对 I-129 的首次裁定），比 LCA 更接近事实。但**不含 SOC/职位、不含工作地点**（地址是雇主邮寄地址），税号只有 4 位 |

**用途定位**：只能做**公司级交叉校验**，不能做岗位级匹配。有效信号是「同一年，LCA 有 N 条、USCIS 有 M 条获批」——差距大不一定是造假（可能没中签、可能未提交、可能走了 cap-exempt 通道），只能作为置信度的一个减分项，不能作为指控依据。

### 3.3 H-1B 注册 / 中签数据

USCIS 会公布每财年的注册（registration）总数与中签数，但**只有总量，没有雇主级明细**。因此：

- ❌ 不能用于公司画像；
- ✅ 可用于全站级科普（「FY2026 注册量 / 中签率」），且必须标注财年，不要做成「你被抽中的概率」。

### 3.4 有没有官方 API？——没有

| 需求 | 现实 |
|---|---|
| 增量拉取 | 只能轮询季度文件（文件名含 FY/Q，可用 HEAD 请求探新） |
| 单公司查询 | 只能本地入库后自建查询，或让用户去 h1bdata 之类第三方 |
| 法律状态 | 公版数据 → 自建查询无授权问题；**不要**依赖第三方 API 转售（稳定性、条款、二次加工不可控） |

**推荐摄入形态**：季度文件 → 对象存储原样留档（`lca/FY2026Q2.csv`，保版本可回溯）→ 解析入库 `lca_cases_raw`（或直接用 DuckDB/临时表算聚合，不长期保有明细）→ 只把聚合写进 `company_sponsorship`。

---

## 4. 匹配与推断方法

### 4.1 公司名 → LCA 雇主记录

**匹配强度分级**（`match_method`，从强到弱）：

| 级别 | 方法 | 说明 | 可信度权重 |
|---|---|---|---|
| 1 | `domain` | 用 `companies.domain` 与雇主名反查到的官方域名/招聘页域名互证 | 1.0 |
| 2 | `manual` | 人工确认过的映射（top 公司逐个过一遍，一劳永逸） | 1.0 |
| 3 | `exact_name_city` | 归一化后名称完全相等 **且** 州/城市一致 | 0.9 |
| 4 | `exact_name` | 归一化后名称完全相等，无地址佐证 | 0.75 |
| 5 | `fuzzy` | 名称相似 + 州一致 + NAICS 与 `companies.industry` 一致 | 0.6（且默认不进 `likely`） |
| — | `alias` | 品牌名/子公司/曾用名（`EMPLOYER_BUSINESS_DBA`、`PRIMARY_ENTITY` 可提供线索） | 继承其来源级别 |

**归一化规则**（与现有 `slugifyCompany`、`companies_name_lower_key` 保持同一套）：

1. `lower(btrim())`；
2. 去掉标点，`&` → `and`；
3. 剥离法人后缀 `inc / corp / co / ltd / llc / incorporated / corporation / company / limited / holdings / group`；
4. 折叠空白；
5. **保留**有区分度的词（`technologies`、`solutions`、`systems` 不要剥，否则一堆公司会撞车）。

**三个必须处理的脏数据**

| 现象 | 例子 | 处理 |
|---|---|---|
| 集团/子公司拆分 | `Amazon.com Services LLC` vs `Amazon Web Services, Inc.` vs `Amazon` | 建 `company_sponsorship_employer_alias`（`employer_name_norm` → `company_id`，带 `match_method` 与 `confirmed_by`），一条雇主名可挂多公司、一公司可挂多雇主名 |
| 人力外包/派遣 | Infosys、Cognizant、TCS、Accenture 的 LCA 数量极高，但多为客户现场派遣 | 打 `is_staffing=true` 标记（关键词 + NAICS + 人工名单），UI 上措辞必须区分：**「该雇主以派遣为主， sponsorship 通常绑定客户项目」** |
| 同名不同实体 | 各地同名诊所/律所/「ABC Inc」 | 无地址佐证的同名匹配一律 `exact_name`（0.75）封顶，且默认不升到 `likely` |

### 4.2 「赞助友好度」分级定义

| 级别 | 判据（3 年窗口） | UI 映射 | 是否展示 |
|---|---|---|---|
| **L0 明确不支持** | 岗位 JD 明确写 no sponsorship / 要 clearance / citizen-only | `no` / basis `jd` | 展示（引用原文片段） |
| **L1 无记录** | 归一化后无任何 LCA 命中 | `unknown` | 展示「未查到记录」——**不得**写成「不 sponsor」 |
| **L2 有零星记录** | 1–4 条 / 3 年，或匹配强度 ≤ `exact_name` | `unknown`（内部保留 L2，用于排序） | 默认不展示标签，只在详情页「公司历史」里给计数 |
| **L3 有稳定记录** | ≥5 条 / 3 年 且 匹配强度 ≥ `exact_name_city` 且 同 SOC 主组 | `likely` / basis `company_history` | 展示 + 计数 + 免责 |
| **L4 持续活跃** | ≥20 条 / 3 年，且**近 12 个月有记录** | `likely` / basis `company_history` | 展示 + 计数 + 趋势 + 免责 |

**关键取舍**：`likely` 只给 L3/L4。宁可少标，不可把 L2 也说成 likely——`likely` 在现有文案里已经承诺了「近三年有同类岗位担保记录」，说错就是硬伤。

### 4.3 置信度计算（可解释，不搞黑箱）

```
confidence = 0.35 * match_quality
           + 0.30 * volume_score
           + 0.20 * recency_score
           + 0.15 * soc_fit

match_quality : domain/manual 1.0 | exact_name_city 0.9 | exact_name 0.75 | fuzzy 0.6
volume_score  : n_3y >= 20 → 1.0 | 5-19 → 0.85 | 2-4 → 0.6 | 1 → 0.35 | 0 → 0
recency_score : 近 12 个月有 → 1.0 | 仅 12–24 个月前 → 0.6 | 仅 24–36 个月前 → 0.3
soc_fit       : 同 6 位 SOC 1.0 | 同 2 位主组 0.7 | 跨职能 0.2
```

**硬门槛（gate，优先于分数）**

1. `match_quality < 0.6` → 强制 `unknown`；
2. `soc_fit < 0.5` → 强制 `unknown`（跨职能的历史不能借给本岗位）；
3. JD 有强负向信号 → 强制 `no`，**忽略**历史分数；
4. `is_staffing` 且岗位不是派遣岗 → 降一级；
5. 分数 ≥ 0.75 → `confidence='high'`；0.55–0.75 → `'medium'`；< 0.55 → `'low'`，`low` 不进 `likely`。

`SOC` 侧的现实问题：**岗位表里没有 SOC 代码**。做法是
`jobs.title`（+ `direction`/`job_function`）→ SOC 的映射表，先手写 top 200 职位族，再用 embedding 兜底；**只信到 2 位主组**（`15-xxxx` 计算机类），6 位只作为加分项，不作为必要条件。

### 4.4 如何避免把「有 LCA 记录」误报成「这个岗位 sponsor」

七条硬规则，任何一条破了都会出事：

1. **口径分层，永不下钻**：LCA 证明「雇主曾为某类职位申请过」，不证明「本岗位、本团队、本年度、本候选人」。
2. **必须带时间窗**：所有数字都写「近三年」「近 12 个月」，绝不写「该公司 sponsor」这种无时态断言。
3. **必须带岗位匹配**：跨职能不借历史（不让 Amazon 仓库岗继承 SDE 的 LCA）。
4. **负向信号优先级最高**：JD 明说 no / clearance / citizen-only，覆盖任何历史。
5. **计数去重**：按 `CASE_NUMBER` 去重，多 worksite 行不能当职位数；展示用「申请记录数」而不是「招聘人数」。
6. **区分申请与获批**：LCA = 申请；USCIS Hub = 首次获批。文案不能把 LCA 说成「拿到签证」。
7. **不确定就说不确定**：`unknown` 是合法且常见的结果（L1/L2 都是），不要为了「看起来更全」把 `unknown` 硬转成 `likely`——Jobright 的 Leidos/Brim 事故就是这个（**B**：`docs/research/jobright-data-pipeline-2026-12.md:150-158`）。

---

## 5. 其他国家（一句话结论）

| 国家 | 数据可得性 | 结论 |
|---|---|---|
| **英国** | ✅ **最好**。gov.uk《Register of licensed sponsors: workers》公开 CSV，约 10.4 MB，**工作日几乎每日更新**（本次页面上最后更新 2026-12-07），含雇主名、城市/邮编、Tier/route（Skilled Worker 等）、**A-rated / B-rated 评级**（**A**：<https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers>） | **v1.1 就做**：只需 1 个 CSV、日更、雇主级二元确定。但语义必须讲清：**「有牌照」≠「这个岗位会招你」**，比美国更确定的是「雇主有资格」，不确定的是「有没有岗位」。许可为 OGL v3.0，需署名 |
| **加拿大** | ⚠️ 无雇主级公开 LMIA 明细；开放数据只有**按省/行业/职业/stream 的聚合统计**；Job Bank 是岗位源，不是赞助源（**C**：本次 `search.open.canada.ca` 查询接口报 400，未完成复核） | **MVP 不做**。要做得先花时间确认 ESDC 是否有雇主级发布 |
| **新加坡** | ⚠️ EP 无雇主级批准数据；MOM 只给聚合统计。唯一可用信号是 FCF 要求：雇主在 EP 申请前须在 **MyCareersFuture** 登广告并「公平考虑所有候选人」（**A**：<https://www.mom.gov.sg/passes-and-permits/employment-pass>） | **不做**。登广告 ≠ 会 sponsor，信号太弱，做了就是制造噪音 |

> 国内岗位不在本题范围（无「签证」概念），但如果未来做「留学生回国」，同一张表结构可以用 `country` 字段容纳，不必新建体系。

---

## 6. 落地设计

### 6.1 `company_sponsorship` 表结构建议

设计原则与 `0178_companies.sql` 保持一致：**状态列 + 来源 URL + 版本号；抓不到就是抓不到，不用空值冒充有数据。**

```sql
-- 建议迁移编号：0179（先确认 0179 未被占用）
create table if not exists public.company_sponsorship (
  id                 bigserial primary key,

  -- 主体：优先 company_id；company_key 是 company_id 未解析时的 join 兜底
  company_id         bigint references public.companies(id) on delete cascade,
  company_key        text not null,              -- lower(btrim(name))，与 companies_name_lower_key 同规则
  country            text not null default 'US', -- US / UK / CA / SG

  -- 粒度：soc_code 为 null = 公司级汇总行；否则为该 SOC 的分布
  soc_code           text,                       -- '15-1252'（6 位）
  soc_major          text,                       -- '15'（2 位主组，匹配容错用）

  window_years       smallint not null default 3,

  -- 计数（全部按 CASE_NUMBER 去重）
  lca_cases          int,                        -- 窗口内 LCA 案件数
  lca_positions      int,                        -- 窗口内 TOTAL_WORKER_POSITIONS 之和
  lca_last12m        int,
  lca_prev12m        int,
  first_decision     date,
  last_decision      date,
  uscis_approvals    int,                        -- 同期 USCIS 首次获批计数（可空）

  -- 匹配证据
  employer_names     text[] not null default '{}',  -- 命中的原始雇主名
  match_method       text check (match_method in ('domain','manual','exact_name_city','exact_name','fuzzy','alias')),
  match_quality      numeric(3,2) check (match_quality between 0 and 1),
  alias_id           bigint,                     -- 指向 company_sponsorship_employer_alias

  -- 判定
  level              text not null check (level in ('l0_blocked','l1_none','l2_sparse','l3_stable','l4_active')),
  confidence         text not null check (confidence in ('high','medium','low')),
  confidence_score   numeric(3,2),               -- §4.3 公式结果，保留以便复核与调参
  is_staffing        boolean not null default false,
  soc_fit            numeric(3,2),

  -- 来源与生命周期
  source             text not null,              -- 'dol_lca' | 'uscis_hub' | 'uk_sponsor_register' | 'jd_text'
  source_version     text not null,              -- 'FY2026Q2' / '2026-12-07'
  source_url         text,
  computed_at        timestamptz not null default now(),
  expires_at         timestamptz,                -- 下次季度发布 + 宽限期
  notes              text
);

-- 自然键：同公司 × 同国家 × 同 SOC × 同窗口 × 同来源版本 只有一行
create unique index if not exists company_sponsorship_natural_key
  on public.company_sponsorship (company_key, country, coalesce(soc_code,''), window_years, source_version);

create index if not exists company_sponsorship_company_idx
  on public.company_sponsorship (company_id, country, window_years);
create index if not exists company_sponsorship_level_idx
  on public.company_sponsorship (country, level)
  where confidence in ('high','medium');
```

**别名表**（实体对齐的真正载体，缺了它整条链就废）：

```sql
create table if not exists public.company_sponsorship_employer_alias (
  id               bigserial primary key,
  employer_name    text not null,          -- LCA 里的原始雇主名
  employer_name_norm text not null,        -- §4.1 归一化结果
  company_id       bigint references public.companies(id) on delete cascade,
  state            text,
  naics_code       text,
  match_method     text not null,
  confirmed_by     text,                   -- 'manual:zy' / null
  created_at       timestamptz not null default now()
);
create unique index if not exists csea_key on public.company_sponsorship_employer_alias (employer_name_norm, coalesce(state,''));
```

**权限**（照抄 0178 的写法，别依赖 RLS 兜底）：

```sql
alter table public.company_sponsorship enable row level security;
create policy company_sponsorship_public_read on public.company_sponsorship for select using (true);
revoke all on public.company_sponsorship from anon, authenticated;
grant select on public.company_sponsorship to anon, authenticated;
grant all on public.company_sponsorship to service_role;
```

**主键选择**：`id bigserial` 做物理主键，业务唯一性放 `company_sponsorship_natural_key` 唯一索引——与 `companies` 表一致，且方便 upsert（`on conflict (company_key, country, ...)` 需要唯一约束，`coalesce` 表达式索引在 `on conflict` 里不好用，**落地时建议把 `soc_code` 改成 `not null default ''`** 以便 `on conflict` 直接命中）。

### 6.2 更新频率与调度

| 数据 | 触发 | 频率 | 失败处理 |
|---|---|---|---|
| LCA 季度文件 | 探测新 FY/Q 文件名 | 每季度一次（发布后约 1 季度） | 探测失败不降级旧数据的 `confidence`，只置 `stale` |
| 聚合重算 | 新季度文件入库后 | 每季度 + 每月一次（处理「近 12 个月」滑动） | 重算失败保留上一版本 |
| USCIS Hub | 季度归档更新 | 每季度 | 可空，缺失时 `uscis_approvals=null`，不阻断 |
| UK register | gov.uk 每日更新 | 每日 | 失败保留昨日版本，标 `source_version` 为昨日 |

**`expires_at`**：季度数据 = 发布日 + 210 天；日更数据 = +7 天。过期后展示层降级为 `unknown`，而不是继续用旧标签。

### 6.3 与现有 UI 的对接（零分叉）

```
company_sponsorship (l3_stable, soc_major='15', lca_cases=7)
        ↓  按 jobs.company + jobs.direction → SOC 主组
CompanySponsorshipHistory.similarRolesLastThreeYears = 7
        ↓  readSponsorshipV2()   ← 已存在的唯一判定点
{ kind: 'likely', basis: 'company_history' }
        ↓
JobCardV2 / SponsorshipPanel / 筛选器 / AI match  —— 全部复用
```

要改的只有**一处**：在岗位取数时 join 出 history（`src/lib/job-card-v2.ts:586` 调用处 `readSponsorshipV2(job.sponsorship, job.field_evidence, job.company_sponsorship_history)` 已经把第三个参数留好了）。这是本方案最省力的部分，也是**必须守住的部分**——不要在别处新增第二套判定逻辑。

### 6.4 展示层的三态文案（现成，可直接用）

| kind | 卡片 | 详情页 |
|---|---|---|
| `explicit` | 「可 Sponsor」 | 「岗位正文明确说明」+ 引用 JD 原句（这是唯一可以给出原文引用的状态） |
| `likely` | 「可能 Sponsor」+ tooltip | 「依据 · 公司历史担保记录」+「该公司近三年有 N 条同类岗位的 H-1B 申请记录（DOL 公开数据，FY20xxQx）」+ 免责 |
| `no` | 「不 Sponsor」 | 「岗位正文明确说明不支持」+ 引用原句 |
| `unknown` | **不显示标签**或「未查到」 | 「未查到公开记录，不代表不支持」 |

免责文案（`language-context.tsx:1627` 已有，建议加一句数据来源）：

> 仅作参考，不保证本岗位提供 sponsorship。数据来自美国劳工部公开的 LCA 申请记录，为「申请」而非「获批」，请以企业官方页面为准。

---

## 7. MVP 边界

### 7.1 分三阶段

| 阶段 | 范围 | 工作量估计 | 验收 |
|---|---|---|---|
| **v0（先验证，不做表）** | 人工下载 1 个季度 LCA 文件 + 现有 `companies` 表 top 500 公司（按在用岗位数）→ 手工/脚本算出 3 年计数 → 直接塞进现有 `company_sponsorship_history` 的临时实现（配置或静态 JSON） | 1–2 天 | 卡片上能看到 `likely`，且抽 20 家公司人工核对无假阳性 |
| **v1（正式落地）** | `company_sponsorship` + alias 表 + 季度摄入任务 + top 5,000 公司的人工确认别名 | 1–2 周 | 覆盖率（在用 US 岗位中能判出 L3/L4 的比例）≥ 40%；假阳性率抽样 < 5% |
| **v1.1** | 英国 sponsor register（1 个 CSV、日更）+ `exclude_no` 筛选器上线 | 2–3 天 | 英国岗位能显示「在册雇主」标签 |

**覆盖优先顺序**：按 `jobs` 表里在招岗位数排序的公司**倒序**覆盖，不看公司名气——覆盖率的分母是「用户会看到的岗位」，不是「全美雇主」。500 家公司大概能覆盖美国岗位的绝大多数（具体比例要用 `select company, count(*) from jobs where is_active group by 1 order by 2 desc` 现算，别拍脑袋）。

### 7.2 明确不做（这一节比做哪些更重要）

- ❌ 绿卡/PERM 担保（LCA 不含，PERM 披露数据是另一套，成本翻倍）；
- ❌ H-1B 中签概率预测（没有雇主级中签数据，任何预测都是编的）；
- ❌ 单条 LCA 明细页（会把产品变成薪资站，且 `WAGE_RATE_OF_PAY` 是申报值不是实发值）；
- ❌ 「该公司 sponsorship 成功率 / 友好度打分」（不可解释，一旦被质疑无法自证）；
- ❌ 法律意见、可行性评估、材料清单（最多给「建议咨询学校的 international office」）；
- ❌ 加拿大 / 新加坡；
- ❌ 用 LLM 猜「这家公司看起来会 sponsor」。

### 7.3 合规

| 事项 | 结论 |
|---|---|
| 美国 LCA / USCIS Hub 再分发 | 联邦政府作品不受版权保护（**17 U.S.C. §105**），可再分发。义务是**注明来源与版本**，不得暗示 DOL/USCIS 背书 |
| 英国 register 再分发 | **Open Government Licence v3.0**，必须署名（"Contains public sector information licensed under the Open Government Licence v3.0"），不得暗示官方认可 |
| 展示口径 | 只展示**聚合计数**，不展示逐条案件、不展示个人、不展示受益人信息（LCA 本身无个人数据，这一点安全） |
| 薪资字段 | 即使有 `PREVAILING_WAGE`，也**不要**与岗位薪资并列展示——会让人以为「这家给的就是这个数」 |
| 法律边界 | 全站固定免责 + 不做个案判断；文案里不出现「guarantee」「eligible」「approve」这类词 |
| 抓取礼貌 | 季度文件人工/脚本下载，带正常 UA + 退避；**不要**高频轮询 DOL（本次已被 403 拦过，见 §8） |

---

## 8. 风险与待核实

### 8.1 风险

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| 1 | **实体归一化失败**（最大） | 大公司历史为空 → 标签缺失，用户以为「它不 sponsor」；或错误合并 → 张冠李戴 | 别名表 + `match_quality` 门槛 + top 公司人工过一遍；先用 v0 抽 20 家验证 |
| 2 | **把申请当承诺** | 用户据此投递后失败，投诉/信任崩塌 | §4.4 七条 + 固定免责 + 只在 L3/L4 出 `likely` |
| 3 | **派遣/外包污染** | Infosys 类雇主计数极高，全站被「看上去很友好」的公司占满 | `is_staffing` 标记 + 文案区分 |
| 4 | **数据滞后** | 季度数据迟 1–2 季度，公司刚停止 sponsor 仍显示活跃 | `expires_at` + `lca_last12m` 单独展示 + 「截至 FY20xxQx」 |
| 5 | **DOL 站点反爬** | 403（本次实测两个域都 403），自动化下载失败 | 有人工下载兜底；失败不降级已有数据，只标 stale |
| 6 | **政策剧变** | 2026 年 H-1B 费用/注册规则变化（见 MyVisaJobs 站点首页新闻标题），历史数据解释力下降 | 所有文案带财年；不做预测 |
| 7 | **现有脏数据** | `detectSponsorship` 的假阳性已经写进 `jobs.sponsorship` | 先复核再接入，历史行降级为 `pending_recheck`，不直接改 |
| 8 | **SOC 映射模糊** | 岗位标题 → SOC 只有 2 位主组可信 | 只信 2 位；6 位仅加分；跨职能直接 `unknown` |

### 8.2 本次未能核实（必须由后续任务补）

1. **LCA 字段逐字表头**：`flag.dol.gov` / `www.dol.gov` 在本次环境返回 403，`web.archive.org` 与两个公共 CORS 代理不可达 → §3.1 的 ⚠️ 项（尤其 `EMPLOYER_FEIN` 是否存在、`AGENT_ATTORNEY_*` 字段名）需要用真实文件验证。
2. **LCA 文件命名与体积**：需实测（建议下一季度发布后记录文件名、字节数、行数，写进 `docs/jobs-audit/`）。
3. **LinkedIn / Indeed / Handshake / Simplify / Interstride 的当前交互**：本次联网检索端点返回 404（`api.zhanglin.dpdns.org` 的 search 端点），未能复核，均为 C 级。
4. **加拿大 ESDC 是否有雇主级 LMIA 数据**：`search.open.canada.ca` 查询返回 400，未完成。

> 以上 4 条都不阻塞 v0（v0 只需 1 个 LCA 文件 + 现有公司表）；但 **v1 开工前必须先补第 1、2 条**。

---

## 9. 参考

**官方（A）**

- DOL OFLC 绩效/披露数据：<https://flag.dol.gov/performance-data>（本次 403）
- USCIS H-1B Employer Data Hub：<https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub>
- USCIS Hub 字段与口径说明（季度更新、税号后四位、NAICS 2 位、只算首次裁定）：<https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub/understanding-our-h-1b-employer-data-hub>
- USCIS Hub 历史文件归档：<https://www.uscis.gov/archive/h-1b-employer-data-hub-files>
- 英国持牌担保雇主名册（CSV，约 10.4 MB，日更）：<https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers>
- 新加坡 MOM Employment Pass（FCF 公平考虑要求）：<https://www.mom.gov.sg/passes-and-permits/employment-pass>

**第三方（A：本次直连核实其口径）**

- h1bdata.info：<https://www.h1bdata.info/>（"Indexed more than 3.8 million records between Apr. 2016 and Jun. 2026"；"DOL disclosure data does not indicate the employer's intended use for the LCA"）
- MyVisaJobs：<https://www.myvisajobs.com/>（公司级三年累计、cap-exempt 榜、OPT/CPT/J-1 雇主榜）

**仓库内既有取证（B）**

- `docs/research/jobright-data-pipeline-2026-12.md` §3（签证三态口径、LCA 数据源、Leidos 归一化失败与 Brim 不自洽的实证）
- `docs/research/jobright-data-pipeline-2026-12.md:330`（「两者都是美国政府公有数据，无授权风险」）

**本仓库相关代码**

- `src/lib/job-card-v2.ts:37-39,112-116,408-424`（四态 / history 入口 / 判定收敛点）
- `src/components/job-detail/job-detail-ui.tsx:463-488`（SponsorshipPanel + 免责）
- `src/lib/utils.ts:9-114`（现有 JD 关键词判定，含 §1.1 的误判）
- `supabase/migrations/0178_companies.sql`（公司主数据与权限写法，本表设计沿用）
- `supabase/migrations/0001_initial_schema.sql:41`、`0134`、`0137`、`0157`、`0173`、`0176`、`0177`（`jobs.sponsorship` 的索引与 facet 链路）

---

## 10. 给下一个任务的入口

如果要把本文变成可执行任务卡，建议拆成 3 张（每张都要有「验收」与「回滚」两行，否则不开工）：

1. **数据侧**：LCA 季度文件摄入 + `company_sponsorship` / alias 表 + 聚合重算任务。验收：抽 20 家公司人工核对，假阳性 0；覆盖率 ≥ 40%。回滚：新表全部 `drop`，不影响 `jobs`。
2. **展示侧**：join history 到 `readSponsorshipV2` 的唯一调用点 + 三态文案 + 免责升级。验收：卡片/详情/筛选/AI match 四处口径一致（同一岗位四处结果必须相同）。回滚：history 传 `null`，立即回到现状。
3. **清理侧**：`detectSponsorship` 误判修复 + 历史 `jobs.sponsorship=yes` 降级为 `pending_recheck`。验收：全量复核前后 `yes` 数量差异有记录，抽样 30 条人工确认。回滚：保留复核前的值快照。
