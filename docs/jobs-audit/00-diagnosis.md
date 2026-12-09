# 00 · 岗位信息总纲：诊断、字段模型、路线图与任务卡

> **本文的定位**：把 `01-inventory.md` / `02-frontend-filtering.md` / `03-visa.md` / `04-salary.md` 四份审计收敛成一份**能直接驱动开工**的总纲。
> **本文不做的事**：不新增调研结论、不改源码、不改迁移、不写数据库、不改 `docs/MASTER-PLAN.md`。
> **编制时间**：2026-12-08（Asia/Shanghai）。数据基数取自 01（14:00–14:15）与 02（13:48–13:52）的只读读数。

## 引用约定（请先看这一条，否则会误判可信度）

| 标记 | 含义 |
| --- | --- |
| 实测（转引） | 四份审计在 2026-12-08 经本地只读代理直连生产库读到的数。**本文没有重新查询生产库**，只是逐行重读了四份原文并核对。 |
| 推断 | 本文基于上述读数做的算术派生或判定，不是别人测过的数。 |
| `文件:行号`（无标记） | 四份审计原文给出的行号，本文未逐行复算。 |
| `文件:行号`（带 ★） | 本文回读源码/迁移/文档确认过。 |

---

## 1. 一页诊断

### 1.1 一句话定性

**采集与同步是生产级管道，字段层仍是「自由文本 + 关键词猜测」的原型级半成品——它能让人看到 52 万条真岗位，但没法让人按方向 / 薪资 / 赞助可信地筛出想要的。**

（出自 `01-inventory.md:6` 与 `:419`，本文认同并作为全篇基线。）

判读四条：

1. **覆盖率的问题不是「少」，是「说不清哪些是真」。** 截止日期 0.87%、签证有结论 7.42% 属「确实没有」，用户看到空是诚实的；但方向 53.9% 是兜底值、受众 100% 是常量——**它们能通过任何「非空」校验**，这才是危险的。P0 的一半工作量花在把「有值但无信息」改成「显式 unknown」。
2. **结构问题不是「列多」，是「同一事实多处派生」。** 76 列里有 5 个 0% 死字段、13 组同义或近义写法；更麻烦的是同一个「用工类型」在写入层、视图层、详情页各算一次（§2 · R1）。
3. **前端问题不是「没做」，是「做了但没接上」。** 16 个筛选维度里 6 个完全无效，其中 5 个是**后端已实现、前端没有入口、且分享链接会被静默删参**（02 §0）。
4. **因此 P0 不需要任何新数据源。** 四份文档各自给出的 P0 清单，交集全部落在「已有数据的用法」上，不落在「再抓一批数据」上。这是本文排期的主要依据。

### 1.2 关键覆盖率数字（每行都标了实测/推断与口径）

| # | 指标 | 数值 | 覆盖率 | 证据类型 | 口径与判定 | 采集时刻 · 来源 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 岗位总数（全表） | 665,332 | — | 实测（转引） | `jobs_v3` 全部行，含关闭与历史 | 12-08 14:00–14:15 · 01 §0 |
| 2 | 在招 | 523,890 | — | 实测（转引） | `is_active = true` | 同上 · 01 §2.2 |
| 3 | 已关闭 | 141,439 | — | 实测（转引） | `is_closed = true` | 同上 · 01 §0 |
| 4 | 薪资文本（在招） | 74,854 | **14.29%** | 实测（转引） | `is_active AND btrim(salary_range) <> ''` | 01 §5 · 04 §1.1 |
| 5 | 薪资文本（全表） | 106,857 | 16.06% | 实测（转引） | 同 4，不加 `is_active` | 04 §1.1 |
| 6 | 薪资可排序（结构化） | 70,783 | **13.51%** | 实测（转引） | `salary_annual_min IS NOT NULL` | 01 §5 |
| 7 | 截止日期 | 4,560 | **0.87%** | 实测（转引） | `valid_through IS NOT NULL` 且在招 | 01 §0/§5 |
| 8 | 签证「有结论」 | 38,887（yes 4,828 + no 34,059） | **7.42%** | 实测（转引） | 在招行 `sponsorship ∈ {yes,no}`；余 92.58% 为 `unknown` | 01 §5 |
| 9 | 经验年限 | 283,286 | **54.07%** | 实测（转引） | `experience_min_years IS NOT NULL` | 01 §5 |
| 10 | 描述正文 | 448,536 | **85.62%** | 实测（转引） | `description` 非空串 | 01 §5 |
| 11 | 职能有效分类 | 303,815 | **57.99%** | **推断** | 498,988（非空）− 195,173（值为 `unknown`） | 本文按 01 §5 两数相减 |
| 12 | 公司 logo | 1,006 / 5,228 家 | **19.24%** | 实测（转引） | `companies.logo_status='ok'` 且 `logo_url` 非空。**按公司口径，不是按岗位** | 01 §5 · 02 §4.3 |
| 13 | 方向是否猜测 | 兜底 `Finance` 282,378 | **53.9%** 是兜底值 | 实测值 + **推断**判定 | `direction` NOT NULL 100%，值由 11 条正则产出、末尾 `return 'Finance'` | 01 §0/§6.1；`src/lib/jobs-feed.ts:518`★ |
| 14 | 受众 | 523,890 全为「留学生」 | 100%（零信息） | 实测（转引） | 写入端硬编码，该维度等于恒等式 | `src/lib/jobs-feed.ts:701`★ |
| 15 | 来源登记覆盖 | 82,429 / 523,890 岗位；台账 75 家 | **15.73%** | 实测求和 + **推断**分母 | `job_company_sources` 75 行在招合计 ÷ 在招总数 | 01 §4.2 |
| 16 | facet 新鲜度 | `refreshed_at = 2026-12-04T03:29Z` | 落后 4 天 | 实测（转引） | `job_facet_counts` 最近刷新时刻 | 01 §2.4/§7.3 |

**三行必须单独记住的**

- **第 8 行不能用**：`yes` 里有系统性假阳性——`detectSponsorship` 把 `equal opportunity employer`（几乎所有大厂 JD 都有）、`relocation assistance` 判成 sponsor，并把「欢迎需要 sponsor 的候选人」放进 NO 关键词且 NO 优先命中（03 §1.1）。**结论：`sponsorship=yes` 不是已验证事实，P0 不得据此加强展示。**
- **第 11 行是本文算的**，不是任何审计直接给出的数；`unknown` 是真实存储值而非 NULL（`0175_derived_columns.sql:46-49`★：注释写明「~40% of rows are `unknown`」并把 `unknown` 排除出索引），所以「非空 95.25%」会高估可用职能。
- **第 12 行是「按公司」口径**。若按岗位加权（Top 1000 家覆盖 80.5% 岗位，`docs/MASTER-PLAN.md:120`★），真实用户感知的 logo 覆盖率与 19.24% 差很远。**验收指标前必须先统一这个口径**（01 §7.3 第 3 条）。

### 1.3 四份文档的数字冲突与处理（不回避）

| # | 冲突 | 处理 |
| --- | --- | --- |
| C1 | **环境归属**：01 §1 用 `docs/local-dev.md:15-26`★ + `scripts/dev-supabase-proxy.mjs` 证明只读代理上游是 `https://supabase.liorvix.com`（生产），`weqvdtdjdzmqflhwobec` 是迁移前 Cloud 回滚副本；而 02 §0 引用 `.env.local` 注释称「数据源：生产 Supabase（weqvdtdjdzmqflhwobec）」 | `.env.local` 里该注释与同文件 `UPSTREAM_SUPABASE_URL=https://supabase.liorvix.com` 自相矛盾★。**采信 01 的判定**：三者读的是同一个生产库；02 的数字仍可用，但其注释归属须在后续文档修正。 |
| C2 | 04 §1.1 自我标注「未确认是生产库」 | 按 C1，它读的是同一生产库；**保留其保守标注**，但数字可与 01 并列使用。 |
| C3 | 全表总数 665,332（01）vs 665,314（04） | 取 665,332（01 更晚）。差 18 行＝同期写入漂移（每 10 分钟一轮、单轮约 1,200 条）。 |
| C4 | 在招 523,890（01/02 §6.1）vs 523,875（04）vs 523,893（02 §2.4） | 取 **523,890** 为本文基数，余按漂移处理。 |
| C5 | **`job_type` 英文值分布互斥**：01 §6.1#3 记 `contract 1,733 / Contract 2,683 / Part-time 4,975 / full-time 1`；02 §6.1 记 `FULL_TIME 1,527 / 兼职 0 / 合同 0` | **两份都不采信具体计数**：两个分布都加不到全表（和分别 498,937 / 491,079）。只采信两条两文档一致的结构性事实——① 同一列混存中文枚举与英文原文；② `job_type='实习'`(13,520) 与 `employment_kind='实习'`(13,673) 被 AND 叠加，丢 153 条。**验收基线用 ②。** |
| C6 | `direction` Finance 282,378（01）vs 282,379（02）；SDE 118,278 vs 118,281 | 同快照内个位漂移，不影响 53.9%/54% 结论。 |
| C7 | 薪资 74,854（01/04）vs 74,855（02） | 取 74,854。 |
| C8 | 受众 523,890（01）vs 523,893（02 §2.4） | 取 523,890。 |

---

## 2. 根因分析：37 条现象收敛成 6 条结构根因

> 下面不再罗列现象。每条只回答三件事：**看到什么 → 为什么会这样 → 证据在哪**。
> 判定为「成立 / 部分成立」的都写了理由；不成立的也写。

### R1 · 同一事实有两个派生时刻、两套语义（**成立**）

| 项 | 内容 |
| --- | --- |
| 现象 | 同一岗位在列表卡与详情页显示不同的「用工类型」；薪资有两个覆盖率（13.51% / 14.29%）；地点出现 `"Melbourne, Melbourne"`；logo 有 8 条取值路径、4 套实现。 |
| 根因 | 项目在**写入时**派生一批值，又在**读取时**再派生一遍，两套逻辑各自演进、没有单一出口。写入侧：`job_type`/`employment_category` 都来自 `inferJobType`（`src/lib/jobs-feed.ts:637,702-703`★），`direction` 来自正则（`:700`★），`salary_*` 由 0175 的 `apply_salary_parse` 落库。读取/视图侧：`employment_kind`/`experience_band`/`workplace_mode` 由 `jobs_search_v1` 视图再算（0174/0176），详情页又用 `job_type` + `audience` 重算一次卡片模型（`src/app/jobs/[id]/job-detail-view.tsx:493-494`★），卡片层再对 `salary_range` 现场 `parseSalaryRange`（`src/lib/job-card-v2.ts:210-213`）。更关键的是**写时派生本身受开关控制且默认关**（`src/lib/job-derived-fields.ts:21-26`，01 #35），而读时派生永远会跑 → 两套必然漂移，且漂移方向不可预测。 |
| 证据 | 02 §3.3（N2 用工类型双源）、01 #10（薪资 13.51/14.29 两口径）、02 §3.3（地点两套清洗函数，`formatLocationDisplay` 只作用于一条死路径）、02 §4.1（logo 路径 A–H）、01 #35（派生开关默认关）、`job-detail-view.tsx:493-494`★ |

### R2 · provenance 是点状的：「非空」被当成「可信」消费（**部分成立，需改写**）

| 项 | 内容 |
| --- | --- |
| 现象 | `direction` 100% 有值但 53.9% 是兜底；`sponsorship` 100% 有值但 92.58% 是 `unknown` 且 `yes` 里混着关键词假阳性；`country_code` 90.09% 有值却是从自由文本反推的。 |
| 根因 | **不能说「没有 provenance」——有的列做得很好**：`deadline_source`/`salary_source`/`location_source`、`field_evidence`（99.999%）、`salary_period_guessed/period_inferred/currency_inferred`、`job_function_confidence`、`isVerifiedField` 展示门控。问题是三个断点：①**覆盖不均**：`direction`、`employment_kind`、`country_code` 根本没有 origin/confidence 列，猜出来的值和确认值同列同色；②**有也不用**：`field_evidence` 已随详情 payload 返回却从未渲染（02 §3.2），台账的 `field_coverage` 四态只覆盖 75 家、不回写可见性判定（01 §4.3）；③**非空即通过**：所有前端判空都是 `if (value)`，于是兜底 `Finance` 与常量 `留学生` 一路直通筛选与展示。 |
| 证据 | 01 #1/#5/#28、`src/lib/jobs-feed.ts:518,701`★、03 §1.1、02 §2.4 #8/#12、01 §4.3 |

> **对候选根因②的判定**：方向正确，但「无 provenance/置信度」这个说法不准确。准确表述是：**provenance 局部存在、无统一契约、且未进入消费路径**。因此 P0 的修法不是「加一个 provenance 系统」，而是「给 3 个关键列补 origin/confidence，并让读路径必须先看 origin」。

### R3 · 宽表当模型：同义字段并存 + 死字段 + 常量列（**成立**）

| 项 | 内容 |
| --- | --- |
| 现象 | 76 列里 5 个 0% 死字段、4 列无迁移、同一语义有 2–4 套写法。 |
| 根因 | 每加一个来源就加一列，从不合并、也从不删。实测重复组：经验 4 套（`experience_requirement` 1.35% / `experience_min+max` 54.07% / `experience_text` 54.07% / `requirements_structured.experience`）；公司 3 套（`company` 字符串 / `company_config_id` 0% / `companies` 5,228 行无 FK）；链接 2 套（`job_url` 与 `source_url` 99.999% 相同）；薪资 2 套（`salary_range` 文本 + 6 个结构化列）；时间 6 套且语义重叠。死字段实测 0%：`company_config_id`、`overview`、`detail_fetched_at`、`dedupe_group_id`、`canonical_job_id`。`audience` 是常量。`job_type` 与 `employment_category` 由同一函数产出，只是 `varchar(50)` 与 `varchar(20)` 的截断差。 |
| 证据 | 01 §2.2 全表、§6.2 #7–#12；`src/lib/jobs-feed.ts:637,701-703`★（`employment_category` 与 `job_type` 同出一个 `inferJobType`、`audience` 是常量）、`src/lib/jobs-feed.ts:714-715`★（`overview`/`responsibilities` 恒写 `null`） |

### R4 · 迁移不是 schema 的唯一真相（**成立**）

| 项 | 内容 |
| --- | --- |
| 现象 | 从 `supabase/migrations/` 重建，得不到生产那张表。 |
| 根因 | 4 列**只存在于生产库**：`requirements_structured` / `requirements_structured_at` / `requirements_parser_version` 只有文档形式的 DDL（`docs/job-requirements-structuring.md:115-120`），生产是「直接加列 + 宿主机 cron 回填」；`experience_requirement` 连文档 DDL 都没有。另有**元数据自相矛盾**：`0175_derived_columns.sql` 文件头写 `STATUS: NOT APPLIED`★，但该文件的列与视图在生产已存在且覆盖 95% → 该文件头已过期（或列是另一次手工执行加的）。 |
| 证据 | 01 §2.3、#33/#34；`supabase/migrations/0175_derived_columns.sql:3-5`★ |
| 后果 | 新环境部署会拿到缺列的表，而 `job-detail-payload`、`jobs_search_v1` 依赖这几列 → 表现为运行时 500 或静默缺字段。这也是「为什么线上修了、本地复现不出来」的一类事故源。 |

### R5 · 筛选契约不在代码里（**成立**）

| 项 | 内容 |
| --- | --- |
| 现象 | 16 个维度里 6 个完全无效、3 个语义不一致；带参数的分享链接打开后筛选消失；第 3 页切换职能回到空结果。 |
| 根因 | 参数的**声明层**与**状态层**是两份互不校验的清单。`job-filter-url.ts` 的 `MANAGED_PARAMS` 声明了 `mode/band/salary/posted/sort`（`src/lib/job-filter-url.ts:24-39`★），但 `BrowseState` 里没有这些字段（`:41-49`★），而 `buildBrowseSearch` 会先删光所有 `MANAGED_PARAMS` 再回写状态（`:103-108`）→ **后端已实现的能力在 URL 层被无条件丢弃**。同源问题还有：`page` 前端 0 基、后端 1 基（02 §2.2）；页面恒追加 `diverse=1`，而 `diverse` 分支优先于 `sort`，导致排序参数永远失效（02 §2.4 #15）。 |
| 证据 | 02 §0、§2.1 #8/#11–#15、§2.2、§2.5 F-BUG-1；`job-filter-url.ts:24-49`★、`src/app/api/jobs/route.ts:455-472,558-566`★ |

### R6 · 三个实体没有建模：公司 / 地点 / 职业（**成立**，本文新增的收敛视角）

| 项 | 内容 |
| --- | --- |
| 说明 | 这一条不是新调研，是把 01 §6.4/§6.6、02 N1、03 §4.1、04 §3.4 的同一件事合并命名。 |
| 现象 | 公司是字符串、地点是字符串、职业（SOC）根本不存在；三者的下游（公司主页 / 地区筛选 / 薪资基准 / 签证历史）全部做不了。 |
| 根因 | 表结构用「字符串列」代替「实体引用」。`jobs_v3.company` 与 `companies`(5,228) 无外键、靠名字对齐，`display_name` 全空、别名不参与归并；`region` 一列同时存国家名/ISO 码/「城市, 州」，国家是**由触发器从字符串反推**（`0161:2085-2110`）；同一岗位按城市各生成一条（地区爆炸）；岗位表没有 SOC，导致 03 的签证匹配与 04 的基准映射都无法落位。 |
| 证据 | `supabase/migrations/0161:2085-2110`（触发器从 `region` 反推国家）、`src/lib/jobs-feed.ts:699`（`region` = 拍平后的地点串，截 100 字符）、`supabase/migrations/0178_companies.sql`（`companies` 无反向 FK）、01 #8/#19–#22/#27–#31、02 §3.3 N1、03 §4.1/§4.3（岗位表无 SOC）、04 §3.4 |

### 与 `MASTER-PLAN.md` §3 的关系（避免重复计账）

`docs/MASTER-PLAN.md:§3`★ 的 6 条根因是**流程层**（无季度边界、计划不是契约、门禁红、提交是快照、页面一次写完、无 WIP 上限）；本文 6 条是**数据/字段层**。两者不重叠、不冲突：流程层决定「会不会烂回原样」，数据层决定「现在烂在哪」。**结论：只做本文的 R1–R6 而不修 MASTER-PLAN §3 的流程，两个月后会重新长出同一批字段。**

---

## 3. 目标字段模型

### 3.1 三层结构

| 层 | 定义 | 现有载体 | 谁写 | 谁读 | 纪律 |
| --- | --- | --- | --- | --- | --- |
| **L1 原始** | 上游给什么存什么，不做任何判断 | `jobs_v3` 的文本列：`title`/`company`/`region`/`description`/`requirements`/`salary_range`/`job_url`/`apply_url`/`requirements_structured`；`companies.name`/`domain`；`job_company_sources` | 摄入：`jobs-feed.ts`、`job-sync.ts`、`job-connectors/*`、官方详情 worker | **只允许规范化层读**。展示层仅允许把 `title`/`company` 当兜底原样显示 | 永不删除、永不改写语义；新来源只加列不加语义 |
| **L2 规范化** | 把原文映射到受控词表 / 实体 ID，值本身可以被推断，但必须能与 L1 一一回溯 | 现有：`employment_kind`/`workplace_mode`/`experience_band`/`has_salary`（仅存在于视图 `jobs_search_v1`）、`job_function`、`country_code`、`continent`、`salary_min/max/currency/period/annual_*`、`companies` | 同步链路 + 视图 + 回填脚本 + 摄入任务 | 列表 API 谓词、卡片模型、AI 选岗 | 一律存**英文 slug**，不存中文、不存原文；可空；不加 NOT NULL 以免卡住写入 |
| **L3 派生 + 证据** | 我们对「这个值有多可信、从哪来」的判断 | 现有：`deadline_source`/`salary_source`/`location_source`、`field_evidence`、`job_function_confidence/reason`、`salary_period_guessed/period_inferred/currency_inferred`、`closure_evidence` | 同步链路 + 回填 + 摄入任务 | **展示层必须先读这一层再决定显不显示** | 每个 L2 推断值必须有一个 L3 列说明来源；没有证据就不显示（沿用 `isVerifiedField` 的既有红线） |

**一句话记法**：L1 是「他说了什么」，L2 是「这等于我们词表里的哪一项」，L3 是「我们凭什么这么认为」。

### 3.2 渐进路径：不推翻 `jobs_v3`

不是重设计，是**原地加派生与证据**。五条硬约束：

1. **只加列，不删列。** 死字段先 `comment ... deprecated` + 移出同步白名单，一个发布周期后再 drop。
2. **新列一律 nullable、无 NOT NULL、无破坏性默认值。** 回填失败不影响写入（这是 0175 自己的教训：「Every column is nullable and additive」，`0175_derived_columns.sql:12-13`★）。
3. **旧列保留一个发布周期。** `job_type` 在 `kind` 上线后继续接受写入与读取，前端切换完成后才标记 legacy（沿用 `docs/job-filter-logic.md:197` 的既有决策）。
4. **切换靠环境开关，不靠一次性大爆炸。** 读路径 flag（如 `JOBS_CANONICAL_KIND`）+ 数据侧回填独立发布。
5. **`jobs_v3` 永不变成「最终模型」。** 三个读模型（`jobs_listing_v3` / `jobs_search_v1` / 未来的展示模型）可以并存，但**只能有一个 canonical 谓词出口**（现在 `route.ts:564-574` 就是那个出口，继续守住）。

### 3.3 必须新增的列 / 表

> 编号说明：本文的 0180–0183 只是**顺序占位**。开工当天必须 `ls supabase/migrations/` 取现有最大号 +1 现场分配，避免与 03（拟 0179）冲突。

| # | 对象 | 类型 | 可空 / 默认 | 约束 | 分层 | 优先级 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `job_taxonomy`（新表） | `id bigserial`、`dimension text`、`code text`、`label_zh text`、`label_en text`、`parity text`、`sort_order int`、`is_filterable boolean`、`created_at timestamptz` | `code`/`dimension` NOT NULL；`is_filterable` default false；`sort_order` default 0 | `unique(dimension, code)`；`check(parity in ('canonical','legacy','deprecated'))` | L2 | P0 · T1 |
| 2 | `job_taxonomy_mapping`（新表） | `dimension text`、`raw_value text`、`canonical_code text`、`confidence numeric(3,2)`、`match_method text`、`updated_at` | `raw_value`/`canonical_code` NOT NULL | `unique(dimension, raw_value)`；`check(confidence between 0 and 1)` | L2 | P0 · T1 |
| 3 | `jobs_v3.employment_kind` | `text` | 可空、无默认 | `check in ('intern','new_grad','experienced','contract','part_time','unknown')` | L2 | P0 · T1 |
| 4 | `jobs_v3.direction_code` | `text` | 可空、无默认 | 值必须存在于 `job_taxonomy(dimension='direction')`（应用层校验，不建 FK 以免卡回填） | L2 | P0 · T2 |
| 5 | `jobs_v3.direction_origin` | `text` | 可空 | `check in ('official','rule','unknown')` | L3 | P0 · T2 |
| 6 | `jobs_v3.direction_confidence` | `numeric(3,2)` | 可空 | `check between 0 and 1` | L3 | P0 · T2 |
| 7 | `jobs_v3.company_id` | `bigint` | 可空 | `references companies(id) on delete set null` | L2 | P1 |
| 8 | `jobs_v3.location_city` / `location_state` | `text` | 可空 | 无 | L2 | P1 |
| 9 | `jobs_v3.country_source` | `text` | 可空 | `check in ('parsed','trigger','manual')` | L3 | P1（用于退役 0161 触发器的反推） |
| 10 | 薪资语义 9 列 | 见下 | 全部可空 | 见 04 §3.2 的 4 个 check 约束（幂等写法已给） | L3 | P0 · T6 |
| 11 | `wage_reference`（新表） | 见 `04-salary.md` §3.3 的完整 DDL | — | 唯一键 `(country_code, occupation_system, occupation_code, region_code, experience_band, period, currency, source, source_vintage)` | L3（外部基准） | P2 |
| 12 | `company_sponsorship` + `company_sponsorship_employer_alias`（新表 ×2） | 见 `03-visa.md` §6.1 的完整 DDL | — | 自然键唯一索引 + `level`/`confidence` check | L3（外部证据） | P2 |
| 13 | `jobs_v3.salary_parse_status` 等 | `text` | 可空 | `check in ('parsed','refused_unstated_period','refused_ambiguous','refused_out_of_range','refused_truncated','no_text')` | L3 | P0 · T6 |

第 10 行展开（全部来自 `04-salary.md` §3.2，本文只收敛不重设计）：

| 列 | 类型 | 含义 | 可空 |
| --- | --- | --- | --- |
| `salary_basis` | `text` | `base` / `total_comp` / `unknown` | 是 |
| `salary_multi_band` | `boolean` | 原文含多档区间，当前只落第一档 | 是 |
| `salary_estimated` | `boolean` | 雇主原文自称 estimated / 估算 | 是 |
| `salary_source_tier` | `text` | `employer_posting` / `mandated_disclosure` / `lca_offer` / `benchmark` | 是 |
| `salary_confidence` | `numeric(3,2)` | 序数 0–1，**不是概率**，不得在产品文案写百分比 | 是 |
| `salary_evidence` | `text` | 命中原句 ≤200 字 | 是 |
| `salary_evidence_url` | `text` | 原句所在页 | 是 |
| `salary_observed_at` | `timestamptz` | 观测时刻 | 是 |
| `salary_parse_status` | `text` | 解析终结状态（六值），**有文本的行必须有值** | 是 |

**要退役的（不是本文删，是登记）**：`overview`、`detail_fetched_at`、`dedupe_group_id`、`canonical_job_id`、`company_config_id`（全部 0%）、`experience_requirement`（1.35%，与 `experience_min_years`/`experience_text` 重复）。归属 P1 · T8。

### 3.4 枚举字典表方案

**为什么不用 PG enum**：`alter type ... add value` 不能在事务里回滚，改值要重建列，且 enum 存不了中文/英文双标签、显示顺序、是否可筛。**用字典表。**

`job_taxonomy`：`dimension` 取值 `direction` / `employment_kind` / `job_function` / `workplace_mode` / `experience_band` / `sponsor_kind` / `education_level`。`code` 是**稳定不变的英文 slug**（如 `new_grad`），`label_zh`/`label_en` 是展示文案。

`job_taxonomy_mapping`：把历史原文映射到 code。这是让 `job_type` 的中文枚举、`Contract`/`contract`/`Part-time` 这些混存值**不改存量就能收敛**的关键：写入时按 mapping 查表得出 `employment_kind`，查不到就落 `unknown` 并把 `raw_value` 记进日志（用于发现新写法），**永不猜**。

三个连带收益，都是既有问题的正解：

1. **前端不再硬编码枚举。** 现在所有筛选项都是页面常量（02 §2.1 结论句：「所有筛选项的取值都是硬编码枚举，没有一项来自 DB distinct」），`job_configs` 0 行使 `/api/configs` 恒返回代码兜底。改为读 `job_taxonomy where is_filterable`。
2. **双语泄漏有解。** 02 N5/N6 的「硬编码中文」与 v1 卡的「中文单位」都可以由 `label_zh`/`label_en` 统出，`localizeJobEnum` 可退役。
3. **legacy 值有去处。** `parity='legacy'` 标记只在展示回退时用，不参与筛选谓词。

---

## 4. 路线图：P0 / P1 / P2

**排序原则（任务给的原话）**：先修「能筛对」和「看得一致」，再补数据，最后加新维度。
**本文对 P0 的额外约束**：P0 期间**不接任何新数据源、不新增任何筛选入口、不动任何已有列语义**。理由：四份审计的 P0 交集全在「已有数据的用法」上（§1.1 第 4 条）。

### P0 · 让已经暴露给用户的筛选与展示不再说谎

**目标**：同一岗位在列表、详情、筛选器三处得到同一答案；点任何一个筛选项都筛得对；没有证据就不显示。

**包含项（5 张卡覆盖 02 的全部 12 条 P0，另加 04 的解析正确性）**

| 卡 | 覆盖的审计条目 | 一句话 |
| --- | --- | --- |
| T1 | 02 F-1、F-2 | 用工类型单源化：字典 + `employment_kind` + 拆掉双谓词 |
| T2 | 02 F-3 + 01 §7.2 第 1 位 | 方向去猜测化：兜底改 `unknown`，撤下主筛选 |
| T3 | 02 F-4、F-5、F-6 | 筛选状态机收敛：URL 托管 / 地区双入口 / 分页重置 |
| T4 | 02 D-1、D-2、D-3 | 展示口径统一：`未注明` / 详情用工类型 / 地点 |
| T5 | 02 L-1、L-2、L-3 | logo 一级来源纠偏 + 占位图判定 |
| T6 | 04 P0 的 ①③④ | 薪资单一派生路径 + 4 个解析 bug + 多档区间压缩 |

> **覆盖核对**：02 的 P0 = 筛选 F-1…F-6（6 条）+ 展示 D-1…D-3（3 条）+ logo L-1…L-3（3 条）= **12 条，全部有卡，无遗漏**。
> 01 的阻塞榜 Top 6 → 本文落点：方向→T2；用工类型→T1；地区自由文本→P1；截止日期→P2（数据源）/ 短期只展示不筛选；公司实体→P1；死字段→T8。

**明确不做**

- 不接 OEWS / LCA / 英国 register / 任何外部源（P2）。
- 不做 `company_id` 外键回填、不做地点结构化列（P1）。
- 不开放 `workplace_mode` / `experience_band` / `has_salary` / `posted` / `sort` 的**新 UI 入口**（数据没就绪，开了就是五个坏筛选）。
- 不删任何列、不改 `job_type` / `direction` / `salary_range` 的存量值。
- 不做 logo 数据回填（只修代码侧取值链）。

**进入 P1 的验收门槛（可执行，逐条可判定）**

1. `GET /api/jobs?kind=实习&limit=1` 的 `pagination.total` 与 `/api/jobs/facets` 的 `employment_kind='实习'` 计数一致（13,673 ± 漂移）；且 `?job_type=实习` 与 `?kind=实习` 返回同一结果集。
2. `/jobs?mode=remote&posted=7d&kind=实习` 刷新后三个参数仍在地址栏且出现在请求里（或按方案②明确不被打断，二者择一并写进注释）。
3. 第 3 页切换职能 → 网络面板出现 `offset=0`。
4. EN 界面遍历 `/jobs`、`/jobs/[id]`、筛选抽屉：0 处中文残留（含「未注明」「全部」、地区 rail）；`/jobs/[id]` 的 JSON-LD `addressLocality` 不含「未注明」。
5. 抽 20 条岗位：列表 / 详情 / 品牌筛选三处 logo 结果一致，「通用地球」出现率 = 0（人工分类结果存档为前后对比基线）。
6. 薪资：本轮新写入行的 `salary_parse_status` 覆盖 = 100%；`$23.13 to $57.43; $24.42 to $51.15` 解析为第一档且 `multi_band=true`（不再是 23–64）；4 个拒收 bug 的样本串全部得到预期结局；`test-salary-parse.ts` 新增断言全绿。
7. `pnpm run validate` 绿 + `next build` 绿。

### P1 · 补数据，把「能筛对」扩到「数据够用」

**目标**：让已修好的管道有足够数据支撑；让下一阶段的两个新维度有地基（公司 ID、地点结构、schema 可复现）。

**包含项**

1. 薪资存量回填 + 全表 `parse_status` + 巡检 SQL（T7）。
2. schema 可复现：补 4 列的迁移、修 `0175` 文件头、死字段标 deprecated 并移出同步白名单（T8）。
3. logo 数据回填：按 runbook 补 `companies.logo_url`（当前 1,006/5,228），**先统一「按公司」还是「按岗位加权」的口径再定目标值**。
4. `jobs_v3.company_id` 建列 + 回填（5,228 个实体已在，缺的是 FK 与回填）。
5. 地点结构化：`location_city` / `location_state` 落库，`country_code` 改由解析层写入（`country_source='parsed'`），`region` 降级为展示串。
6. 修 `job_facet_counts` 的刷新（已落后 4 天）；公司清单改 DB distinct + 分页（去掉「恰好 1,000 行」的截断嫌疑）。

**明确不做**：不接外部数据源；不做 SOC 映射（P2）；不开新筛选入口；不改已有列语义；不 drop 死字段（只标 deprecated）。

**进入 P2 的验收门槛**

1. 薪资在招覆盖率 ≥ 20%（14.29% → 20%），且 `salary_range` 非空但 `salary_parse_status is null` 的行数 = 0。
2. `company_id` 非空率 ≥ 95%，`count(distinct company_id)` ≈ 5,228（与 `companies` 行数偏差 < 1%）。
3. `country_source='parsed'` 占非空 `country_code` 的比例 ≥ 90%；抽 200 条国家正确率 ≥ 98%。
4. `job_facet_counts.refreshed_at` 距今 < 24h，连续 3 天。
5. 5 个死字段已标 deprecated 且不在任何 `select=` 列表（grep 证明）；`supabase db reset` 后 `jobs_v3` 列数与生产一致（`information_schema.columns` 对比，差异 = 0）。

### P2 · 加新维度，每个维度必须自带证据与四态

**目标**：把「真实但还没用上的公开数据」接进来，且每个新维度都不允许出现「猜测值」。

**包含项**

1. **签证**：LCA v0 验证（人工 1 个季度文件 + top 500 公司 → 静态 JSON 先跑通 `likely`）→ `company_sponsorship` + alias 表（03 §7.1 v0/v1）→ 接入 `readSponsorshipV2` **唯一调用点**。
2. **薪资基准**：`wage_reference` 建表 + OEWS/ASHE 导入 + 岗位→SOC 映射（先只信 2 位主组）+ state C 展示与文案（04 §6 P1）。
3. **新筛选入口**：`workplace_mode` / `experience_band` / `has_salary` / `posted` / `sort`——此时才有数据支撑。
4. logo 同源代理 + 失败集持久化；公司主页 v1（依赖 `company_id`）。
5. 清理 `detectSponsorship` 的误判，历史 `sponsorship=yes` 降级为 `pending_recheck`（03 §10 卡 3）。

**明确不做**（两份审计的「不做」合并去重，这是本季度的硬边界）

- 绿卡/PERM、H-1B 中签概率预测、单条 LCA 明细页、sponsorship 友好度打分（03 §7.2）。
- 抓 levels.fyi / Glassdoor / Indeed / Payscale（04 §6）。
- 把 OEWS/ASHE/Job Bank 写回 `jobs_v3.salary_range`（04 §6，违反 provenance 红线）。
- 把 prevailing wage 当展示薪资；把基准值渲染成该岗位薪资（04 §5.1 硬约束）。
- 用 LLM 猜薪资、猜 sponsor、猜截止日期（03 §7.2 / 04 §6 / AGENTS.md）。
- 加拿大 / 新加坡签证维度（03 §5）。

**P2 的最低验收（其余沿用 MASTER-PLAN §5 的 DoD）**

1. 同一岗位在卡片 / 详情 / 筛选器 / AI match 四处的 sponsorship 结论**完全一致**（03 §10 卡 2）。
2. state C（基准）页面抽 20 条可与 OEWS/ASHE 原始表对账；A/B/C/D 四态互斥有测试。
3. 任一新筛选入口上线前，其对应列「有值且非 unknown」的占比 ≥ 40%，否则不开放。

---

## 5. 任务卡（8 张，可直接开工）

> 严格按 `docs/MASTER-PLAN.md` §6.2★ 的模板（【任务】【目标】【范围】【验收】【回滚】【文档】），并按本次任务要求补齐【影响面】【工作量】【依赖】。
> **没有「验收」与「回滚」两行的卡不允许开工——这是仓库唯一的硬性流程要求（MASTER-PLAN §6.2）。**

### T1 · 用工类型单源化

| 项 | 内容 |
| --- | --- |
| **【任务】** | 把「实习/校招/社招/兼职/合同」收敛成一条 canonical 链路：字典表 → `employment_kind` 基表列 → 单一谓词 → 单一 UI 数据源 |
| **背景一句话** | 同一个「实习」在库里有两个数（13,520 / 13,673），两个谓词被 AND 叠加，UI 却只给 3 个值。 |
| **【目标】** | G1 岗位信息可信；指标：`kind` 筛选结果数与 facet 计数一致（当前差 153 条 + 前端 5 个值缺失）。 |
| **【范围】** | 新增迁移（`job_taxonomy` / `job_taxonomy_mapping` / `jobs_v3.employment_kind`）；`src/lib/jobs-feed.ts:521-528,637,702-703`；`src/app/api/jobs/route.ts:455-472,558-566`；`src/app/jobs/page.tsx:201-205,1069`；`src/lib/job-filter-params.ts`。**不碰**：`job_type`/`employment_category` 存量值、`0174`/`0176` 视图已有列以外的派生、任何其他筛选维度。 |
| **【验收】** | ① `?kind=实习` 与 `?job_type=实习` 返回同一 total，且等于 `/api/jobs/facets` 的 `employment_kind='实习'`；② `KIND_VALUES` 全 6 值可选且都非恒空（`兼职`/`合同` 不再是 0 行陷阱）；③ 同一岗位在列表卡与详情页的用工类型标签字符串完全相同；④ `job_taxonomy` 的 `employment_kind` 维度覆盖 6 个 code + mapping 表能把 `Contract`/`contract`/`Part-time`/`FULL_TIME` 全部映射进 code（映射率 100%，未命中落 `unknown` 并写日志）；⑤ `pnpm run validate` 绿。 |
| **【回滚】** | 读路径 flag `JOBS_CANONICAL_KIND=false` 立即回退到旧 `job_type` 谓词；数据侧 `drop column employment_kind` + `drop table job_taxonomy*, job_taxonomy_mapping`；**存量列一行未改，无数据回滚需求**。 |
| **【文档】** | 更新 `docs/MASTER-PLAN.md` §2 状态行（由持文档权限者执行）；本文 §4 P0 勾选。 |
| **影响面** | 列表 API 全部带类型请求；实习/校招的 JS 二次过滤（`route.ts:296-318,736-744`）；URL 契约 `job_type → kind`（旧参保留一个发布周期）；i18n 新增 3 个标签。 |
| **工作量** | **M**（迁移 + 映射表 + 回填脚本 + API + UI + 测试） |
| **依赖** | 无。**本批第一条**——它产出 T2 要复用的字典表。 |

### T2 · 方向去猜测化

| 项 | 内容 |
| --- | --- |
| **【任务】** | 给 `direction` 补 origin/confidence，兜底从 `Finance` 改为 `unknown`，并把方向从主筛选取下 |
| **背景一句话** | `direction` 100% 有值，但 53.9% 是兜底 `Finance`——它现在是垃圾桶，前端却把它放在抽屉第一梯队。 |
| **【目标】** | G1；指标：方向筛选的误命中率、`Finance` 桶占比。 |
| **【范围】** | 新增迁移（`direction_code`/`direction_origin`/`direction_confidence` + 字典 `dimension='direction'`）；`src/lib/jobs-feed.ts:506-519`（兜底改 `'unknown'`，原正则降级为 `origin='rule'`）；回填脚本；`src/app/jobs/page.tsx:1599-1601`；`docs/job-filter-logic.md:216` 的既有决策。**不碰**：`direction` 存量值（先快照再回填）、`job_function` 的独立词表。 |
| **【验收】** | ① `direction_origin` 三值覆盖 100%（`official`/`rule`/`unknown`）；② `direction_code='unknown'` 的岗位在筛选器里有独立分组且可筛；③ 回填后 `direction_origin='rule'` 的行抽 200 条人工判定准确率 ≥ 80%（不达标则不把方向放回主筛选）；④ 前端方向区块已撤下或灰化并带「分类尚在校准」提示；⑤ 与 `docs/job-filter-logic.md:216` 的决策一致，决策变更有记录。 |
| **【回滚】** | 回填前先 `create table jobs_direction_backup_<date> as select id, direction from jobs_v3`；回滚 = 从快照整列回灌 + `drop column direction_*` + 前端 flag `JOBS_DIRECTION_FILTER=off` 恢复旧 UI。 |
| **【文档】** | `docs/MASTER-PLAN.md` §2 + `docs/job-filter-logic.md` 增补「已执行」标记。 |
| **影响面** | AI 选岗召回（吃 `direction`）、facet 计数、方向 chips、i18n（新增 `unknown` 文案）、**用户可见功能被撤下**（需产品负责人签字）。 |
| **工作量** | **M** |
| **依赖** | **T1**（复用 `job_taxonomy` 与 mapping 规则）。 |

### T3 · 筛选状态机收敛

| 项 | 内容 |
| --- | --- |
| **【任务】** | 让 URL 契约、页面状态、后端谓词三者的参数集合完全一致 |
| **背景一句话** | 6 个维度后端已实现、前端没入口、分享链接还会把它们静默删掉；第 3 页切职能会回到空结果。 |
| **【目标】** | G1；指标：深链可用性、空结果率。 |
| **【范围】** | `src/lib/job-filter-url.ts:24-108`★（`MANAGED_PARAMS` vs `BrowseState` vs `buildBrowseSearch`）；`src/app/jobs/page.tsx:920-929,991-1013,1106-1126,1402-1409,1477-1488,1586-1593`。**不碰**：`api/jobs/route.ts` 的谓词实现（已正确）、筛选面板视觉。 |
| **【验收】** | ① `/jobs?mode=remote&posted=7d` 刷新后参数仍在且出现在请求里（补齐 `BrowseState`）**或**从 `MANAGED_PARAMS` 移除并在模块注释写明「页面尚未支持」（二选一，写进注释）；② 第 3 页切职能 → 请求 `offset=0`；③ rail 选「美国」后打开抽屉能看到该选择并可清除（单一状态源）；④ 浏览器后退/前进恢复 `functions/directions/regions/companies`；⑤ `page` 基数为 0 还是 1 在 API 文档、`job-filter-params`、页面三处一致。 |
| **【回滚】** | 纯前端，`git revert` 单个提交；无数据变更、无迁移。 |
| **影响面** | 所有深链与书签、外部分享、`total_is_estimate` 展示。 |
| **工作量** | **S**（改动集中在一个 lib + 页面若干处） |
| **依赖** | 无。 |

### T4 · 展示口径统一

| 项 | 内容 |
| --- | --- |
| **【任务】** | 消灭后端伪造的 `'未注明'`、修正详情页用工类型输入、统一地点解析 |
| **背景一句话** | 后端把「没有证据的地区」写成字符串 `'未注明'` 上屏（英文界面出现中文，还进了 JSON-LD），详情页把 `job_type`/`audience` 当用工类型塞进卡片模型。 |
| **【目标】** | G1；指标：双语泄漏数、同岗位跨页字段一致率。 |
| **【范围】** | `src/app/api/jobs/route.ts:940`；`src/lib/job-card-v2.ts:563,577`；`src/components/job-card-v2.tsx:72-76`；`src/app/jobs/[id]/job-detail-view.tsx:493-494`★；`src/lib/job-detail-payload.ts:161-163`；`src/lib/job-jsonld.ts:84,111-117`；新增 `src/lib/job-location.ts`。**不碰**：`formatLocationDisplay` 之外的既有清洗函数、`job-detail-view` 的其他区块。 |
| **【验收】** | ① EN 界面列表卡 0 处中文（含 `未注明`）；② `/jobs/[id]` 的 JSON-LD `addressLocality` 不含「未注明」，`description` 不被拼接假地点；③ 同一岗位列表与详情的 `employment` 标签字符串相同；④ 卡片 / 详情 / 相关岗位 / 筛选器四处对同一地区显示一致（`US` → United States/美国）；⑤ 抽 20 条无 `"Melbourne, Melbourne"` 这类重复片段。 |
| **【回滚】** | `git revert`；**JSON-LD 必须与展示同步回滚**（避免 SEO 缓存里留下旧文案）。无数据变更。 |
| **影响面** | 列表卡、详情页 header、SEO/JSON-LD、相关岗位、i18n。 |
| **工作量** | **S/M** |
| **依赖** | **T1**（详情页的用工类型输入必须先有 canonical 来源，否则会把同一个 bug 改两遍）。 |

### T5 · logo 一级来源纠偏

| 项 | 内容 |
| --- | --- |
| **【任务】** | 停止把「公司名猜域名 + favicon」当一级 logo，加占位图判定，收敛到单一渲染组件 |
| **背景一句话** | 5,228 家里只有 1,006 家有真 logo，其余走 favicon.im 猜域名，而 google s2 对不存在的域名返回 200 通用地球 → `onError` 永不触发，用户看到的是模糊地球而不是字母块。 |
| **【目标】** | G1；指标：卡片「真 logo」占比、「通用地球」出现率 → 0。 |
| **【范围】** | `src/lib/company-logo.ts:123-185`★；`src/components/employer-mark.tsx:107-126`；`src/app/api/jobs/route.ts:756-762`；`src/app/api/jobs/companies/route.ts:124-137`；`src/app/jobs/page.tsx:147-186`。**不碰**：logo 数据回填（P1）、`next.config.ts` 的 `images`（当前无配置，也不是本次故障原因）。 |
| **【验收】** | ① 域名来源优先级改为 `companies.domain` → 硬编码表 → 非 ATS 的 `job_url` 域名，第三档「公司名 slug + `.com`」默认关闭；② 无可靠域名时 `logo_url` 返回 `null`，直接进字母块（不再出现通用地球）；③ `EmployerMark` 加 `naturalWidth <= 32` 的低质判定；④ 全仓 logo 渲染点收敛为 1 个组件（grep 计数为证）；⑤ 抽 20 条卡片 + 详情人工分类（真 logo / 通用地球 / 字母块 / 破图）存档，通用地球 = 0。 |
| **【回滚】** | `company-logo.ts` 与 `employer-mark.tsx` 各自独立 commit，可单独 revert；无数据变更、无迁移。 |
| **影响面** | 4 个入口（列表卡 / AI 选岗 / 品牌筛选 / 详情）、首屏请求数、视觉观感（会有一批公司从「地球」变「字母块」——这是修好，不是变差，需提前告知）。 |
| **工作量** | **M** |
| **依赖** | 无。 |

### T6 · 薪资单一派生路径 + 解析 bug

| 项 | 内容 |
| --- | --- |
| **【任务】** | 把薪资从「一次性脚本 + 读时再解析」改成「写入时派生 + 读时只读派生列」，并修 4 个解析 bug + 1 个系统性缺陷（多档区间被压宽） |
| **背景一句话** | 写时派生（0175 的 `salary_*`）和读时派生（`parseSalaryRange`）并存，且 7.9% 的多档区间被压成 min-of-min/max-of-max——「$23–64/时」比没有薪资更危险。 |
| **【目标】** | G1；指标：薪资解析正确率、`parse_status` 覆盖率、多档区间误压率。 |
| **【范围】** | `src/lib/salary-parse.ts`；`src/lib/job-sync.ts`（写完 `salary_range` 后同事务派生）；`src/lib/job-card-v2.ts:210-213`（改为只读派生列）；新增迁移（04 §3.2 的 9 列）；`scripts/backfill-salary.ts`。**不碰**：`salary_range` 存量文本、`job_salary_benchmarks`、展示四态（state C 属 P2）。 |
| **【验收】** | ① `salary_parse_status` 对**本轮新写入行**覆盖 100%；② `$23.13 to $57.43; $24.42 to $51.15` → 第一档 + `multi_band=true`（不再是 23–64）；③ `$19.15per hour` 能出时薪；④ `USD 27 - USD 48.8` 判时薪且 `period_inferred=true`；⑤ 截断串 / `$90-120M` 仍被拒收且状态可区分；⑥ 抽 200 条人工对照误差 ≤ 2%；⑦ `test-salary-parse.ts` 新增 8 条断言全绿；⑧ 读路径 grep 证明卡片不再直接 `parseSalaryRange(salary_range)`。 |
| **【回滚】** | 只加新列 + 切读路径：`SALARY_READ_DERIVED=false` 回旧逻辑；`drop column` 即数据回滚；存量 `salary_range` 未改。 |
| **【影响面】** | 列表卡薪资、详情基准块、AI 匹配薪资软分；筛选/排序的入口要到 P2 才开，故不影响线上筛选。 |
| **工作量** | **M** |
| **依赖** | 无（但 T7 依赖它）。**注意**：开工第一步必须确认生产 `JOBS_DERIVE_FIELDS` 是否开启（见 §6 风险 #6），否则「写时派生」写进去也不会跑。 |

### T7 · 薪资存量回填 + 监控

| 项 | 内容 |
| --- | --- |
| **【任务】** | 补齐 33,647 条「有文本没解析」的缺口，并把验收 SQL 变成常驻巡检 |
| **背景一句话** | 抽样 2,000 条证明其中 88.3% 用现成解析器就能救回——不花一分钱、不加一个外部依赖，就能把可用薪资从 7.3 万提到约 10 万。 |
| **【目标】** | G1；指标：薪资在招覆盖率 14.29% → ≥ 20%。 |
| **【范围】** | `scripts/backfill-salary.ts`（分批 + 默认 dry-run）；`tmp/salary-gap.ts` 转正为监控脚本；04 §4.4 的三条验收 SQL 落为巡检项。**不碰**：源数据、外部基准、解析规则（规则在 T6 已定）。 |
| **【验收】** | ① `salary_min` 非空数从 73,213 提升到 **≥ 95,000**（按 88.3% 可救回率的保守下限）；② `salary_range` 非空但 `salary_parse_status is null` 的行数 = 0；③ 04 §4.4 的 3 条巡检 SQL 连续 3 天全绿；④ 回填前后抽 200 条差异表归档（人工确认无新增错误）。 |
| **【回滚】** | 回填前 `create table jobs_salary_backup_<date> as select id, salary_* from jobs_v3`；回滚 = 从快照整表回灌；回填只写派生列，不动 `salary_range`。 |
| **【影响面】** | 薪资覆盖率（用户可见的「有没有薪资」）、AI 匹配薪资软分、P2 基准的分母。 |
| **工作量** | **M** |
| **依赖** | **T6**（解析规则与 `parse_status` 语义必须先定）。 |

### T8 · schema 可复现 + 死字段下线

| 项 | 内容 |
| --- | --- |
| **【任务】** | 让 `supabase/migrations/` 重新成为 schema 的唯一真相，并把 5 个 0% 死字段退出写入与读取 |
| **背景一句话** | `requirements_structured` 等 4 列只存在于生产库；`0175` 文件头写 `STATUS: NOT APPLIED` 但列与视图都在——新环境从迁移重建会得到一张缺列的表。 |
| **【目标】** | G1 + 部署可靠性；指标：新环境重建差异 = 0、死字段读取点 = 0。 |
| **【范围】** | 新增迁移（补 `requirements_structured` / `_at` / `_parser_version` / `experience_requirement` 四列 DDL，`add column if not exists` 幂等）；`supabase/migrations/0175_derived_columns.sql:3-5`★ 文件头修正；`src/lib/jobs-feed.ts:711-715`★（`overview`/`responsibilities` 恒 `null`）；`DETAIL_COLUMNS` 与同步白名单；`AGENTS.md` 里过期的 `jobs` 字段清单（70 多列没更新）。**不碰**：任何 drop（本卡只标 deprecated）。 |
| **【验收】** | ① 新环境 `supabase db reset` 后 `jobs_v3` 列数与生产一致（`information_schema.columns` 对比，差异 = 0）；② 5 个死字段有 `comment ... deprecated` 且不出现在任何 `select=` 列表（grep 证明）；③ `overview` 不再出现在详情 select；④ `0175` 文件头与实际执行状态一致并有执行日期；⑤ `AGENTS.md` 的岗位字段清单改成指向本文与 `jobs_v3` 实表。 |
| **【回滚】** | `add column if not exists` 幂等，回滚 = drop 新列；死字段只标 deprecated 不 drop，**回滚无风险**。 |
| **【影响面】** | 新环境部署、新人读 schema 的成本、同步写入带宽。 |
| **工作量** | **M** |
| **依赖** | 无。**迁移编号须与 T1/T2/T6 协商**（见 §3.3 编号说明），建议本卡用最后一个号。 |

### 5.1 本批次只发 8 张，其余明确挂账

P1 的「logo 数据回填 / `company_id` 回填 / 地点结构化 / facet 刷新修复 / 公司清单分页」与 P2 全部内容**不在本批任务卡内**——它们的验收门槛依赖 P0/P1 的产出，现在拆卡只会拆出「无法验收的卡」。建议在 P0 门槛达成后，按 §4 P1 的包含项再拆 5 张。

---

## 6. 风险与阻塞

> 判定口径：**「阻塞 P0」= 不做这件事，P0 的卡就无法验收或会做错方向。**

| # | 事项 | 状态 | 阻塞 P0？ | 会阻塞什么 | 谁在什么时候补 |
| --- | --- | --- | --- | --- | --- |
| 1 | `bls.gov` / `dol.gov` / `flag.dol.gov` / `api.bls.gov` 在本机全部 403（04 §8、03 §8） | 未验证（地区封锁） | **不阻塞** | P0 不接任何外部源。阻塞 P2 的基准与签证 v1 的**第一步** | P2 开工前换一台可达网络：下载 1 份 OEWS 州文件 + 1 份 LCA 季度文件，`head -1` 核对表头 |
| 2 | source ledger **75/75 家**的 `active_jobs` 与实时数全不一致（01 §4.2/§7.3） | 已确认不一致 | **不阻塞** | P1 的 logo 回填目标值、所有「覆盖率」的分母口径 | P1 门槛前先定义「按公司」还是「按岗位加权」，并把台账 `active_jobs` 改为可重算 |
| 3 | 141,439 条关闭岗位里有多少是**误关**未知（01 §8） | 未统计 | **不阻塞** | 所有以 `is_active` 为分母的数字的长期可信度；P1 门槛 #1/#2 的分母 | P1 抽 200 条官网复检，给出误关率区间并写进本文 |
| 4 | `.env.local` 是**本地只读代理指向生产库**（01 §1★） | 已确认 | **不阻塞**，但约束所有写操作流程 | 任何回填/迁移：必须生产 dry-run + 写入后生产字段证据 + 公网 API/页面抽样（AGENTS.md） | 每张数据卡开工前 |
| 5 | `docs/` 目录曾有写权限限制 | **已解除**（本文件即证） | 已规避 | — | — |
| 6 | 生产 `JOBS_DERIVE_FIELDS` 是否开启**未验证**（01 §8） | 未验证 | **部分阻塞 T6** | 若关闭，T6 的「写时派生」写进去也不会跑，T6 验收 ① 不成立 | T6 第一步：读生产进程环境或加启动日志自证；若关闭，T6 必须包含「打开开关」这一步 |
| 7 | `refresh_job_facets` 为何停更（已落后 4 天）**不确定**（01 §8） | 不确定 | **不阻塞**（P0 验收用 API total 与 facets API 互证，不依赖该表） | P1 门槛 #4 | P1 修单一调用点 + 加告警 |
| 8 | RPC `list_active_company_options` 是否被 PostgREST `db-max-rows` 截断在 1,000 行（02 §4.5） | 未确认（实测恰好 1,000 行） | **不阻塞** | 公司筛选完整度（P1） | P1 改为 DB distinct + 显式分页 |
| 9 | `0175` 到底是按文件执行还是手工执行（01 #34） | 不确定 | **不阻塞** | T8 的回写口径 | T8 以生产 `information_schema` 为准回写迁移，不猜 |
| 10 | google s2 对不存在域名返回 200 通用图（02 §4.5） | 未在本机验证 | **不阻塞 T5** | 无：T5 的 L-1 直接取消该来源作为一级图，结论不依赖此行为 | 有网环境 curl 一次即可，纯归档 |
| 11 | `supabase.liorvix.com`（存放 1,006 家 logo 的自建 Storage 域）对**终端用户**是否可达（02 §4.5） | 未验证（沙箱出网 TLS 全被拦） | **部分阻塞 T5 验收门槛 ⑤** | 若不可达，则连「有真 logo」的公司也会一级失败 → 影响「真 logo 占比」的判定 | T5 期间从用户网络抓 20 条基线并存档 |
| 12 | `requirements_structured` 的宿主机 cron 是否还在跑（01 §8） | 未验证 | **不阻塞** | P1 / T8 的完整性 | T8 附带抽样 `max(requirements_structured_at)` |

**结论**：12 项里 **0 项阻塞 P0 开工**，2 项（#6、#11）阻塞个别卡的**验收判定**，其余全部落在 P1/P2 或纯归档。P0 可以在当前环境下按今天的状态开工。

---

## 7. 附：与既有规范的关系与待办

### 7.1 本文没有做、需要有人补的事

1. **`docs/MASTER-PLAN.md` §4 的工作流登记**。`03-visa.md:3` 要求「由此衍生的任务先在 MASTER-PLAN §4 登记归属工作流」。**本次任务明确禁止改该文件**，故本文的 8 张卡**尚未登记**——这是开工前必须由文档所有者完成的一步，否则按 AGENTS.md「没有归属的计划不排期、不验收」。
2. **`MASTER-PLAN.md` §2 状态行的更新**（T1–T8 完成后）。同理，本次未改。
3. **`.env.local` 那句错注释**（§1.3 C1）：把「数据源：生产 Supabase（weqvdtdjdzmqflhwobec）」改为 `supabase.liorvix.com`，否则下一份审计还会引错。
4. **`AGENTS.md` 的 `jobs` 字段清单**：仍是 12 列的旧表定义，与 `jobs_v3` 的 76 列差 60+ 列。归 T8。

### 7.2 四份审计文档的落点索引（便于开工时回溯原文）

| 想查什么 | 去看 |
| --- | --- |
| 76 列全清单 + 每列读写状态与非空率 | `01-inventory.md` §2.2 |
| 37 条结构混乱的逐条证据 | `01-inventory.md` §6.1–§6.7 |
| 阻塞榜 Top 6 + 修复代价 | `01-inventory.md` §7.2 |
| 未验证事项（官方口径） | `01-inventory.md` §8 |
| 16 维筛选的逐项判定 | `02-frontend-filtering.md` §2.4 |
| 同名字段在不同页面的格式差异 | `02-frontend-filtering.md` §3.3 |
| 「不统一」12 条清单（N1–N12） | `02-frontend-filtering.md` §3.5 |
| logo 8 条取值路径 + 根因分层 + 被排除的可能 | `02-frontend-filtering.md` §4.1–§4.4 |
| 12 条 P0 的原始改法 | `02-frontend-filtering.md` §5 |
| 竞品怎么标签证 + LCA 字段表 | `03-visa.md` §2–§3 |
| `company_sponsorship` 建表 SQL | `03-visa.md` §6.1 |
| 签证 MVP 三段 + 明确不做 | `03-visa.md` §7 |
| 薪资现状实测（覆盖率 / 乱象 / 解析器成绩单） | `04-salary.md` §1 |
| 数据源三层对比 + ATS 载荷实测 | `04-salary.md` §2 |
| 9 列薪资语义 SQL | `04-salary.md` §3.2 |
| `wage_reference` 建表 SQL | `04-salary.md` §3.3 |
| 四态展示与 7 条硬约束 | `04-salary.md` §5.1 |

---

## 变更记录

| 日期 | 变更 | 作者 |
| --- | --- | --- |
| 2026-12-08 | 首版：收敛四份审计为诊断 + 6 条根因 + 三层模型 + P0/P1/P2 + 8 张任务卡 | 汇总任务（t-mxeavtt8-2j） |
