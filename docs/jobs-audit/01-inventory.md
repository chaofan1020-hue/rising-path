# 岗位信息盘点（01 · 数据结构与数据管道现状）

- 盘点时间：**2026-12-08 14:00–14:15（Asia/Shanghai）**
- 盘点方式：**只读**。数据库侧只发 `GET`（经本地只读代理直连生产库）；未执行任何 `INSERT/UPDATE/DELETE/DDL`；未改任何代码。
- 数据环境：`http://127.0.0.1:5439` → **生产库**（判定依据见 §1）
- 结论一句话：**采集与同步是"能跑的生产级管道"，但字段层仍是"自由文本 + 关键词猜测"的半成品——能上线展示，不能上线筛选。**

---

## 0. 五分钟版

| 问题 | 结论 |
| --- | --- |
| 岗位表现在叫什么 | `public.jobs_v3`（`public.jobs` 已于 2026-11-30 归档并 drop，见 §2.1） |
| 多少列 | **76 列**，其中 4 列无迁移文件（外挂 SQL 加的），**5 列事实死字段** |
| 在招岗位 | 全表 **665,332** 行，其中在招 **523,890**、关闭 **141,439** |
| 接进来的公司 | 台账里 **75 家**，但只覆盖 **15.73%** 的在招岗位；其余 84% 无来源登记 |
| 管道分层 | 探测 ✅（在上游黑盒）/ 解析 ⚠️（每公司一个手写函数）/ 标准化 ❌（`direction`、`job_type` 靠正则猜）/ 同步 ✅ / 展示 ⚠️（双读模型 + 证据门控） |
| 能在前端筛选吗 | 方向、地区、职位类型都能"筛"，但**筛的是猜出来的值**：`direction` 53.9% 落到默认值 `Finance` |
| 阻塞榜单 | 见 §7.2（Top 6） |

**三个最扎眼的数字**

1. `direction`（方向）是正则推断的，**282,378 / 523,890 = 53.9% 落到兜底值 `Finance`**（`src/lib/jobs-feed.ts:506-519`）。
2. `job_type` / `employment_category` 同一列系里同时存在中文枚举与英文原文：`job_type` 口径 `社招 323,570`、`未知 140,526`、`contract 1,733`、`Contract 2,683`、`Part-time 4,975`、`full-time 1`。
3. `valid_through`（截止日期）**4,560 / 523,890 = 0.87%**，其中 `deadline_source` 是官方证据链的只有 4,560 条；这就是"截止日期筛选等于没有"的根因。

---

## 1. 环境判定（先说清楚数字是哪来的）

`.env.local` 里写的是 `SUPABASE_URL=http://127.0.0.1:5439`，看起来像本地库，**实际不是**：

| 证据 | 内容 |
| --- | --- |
| `docs/local-dev.md:15-26` | "SUPABASE_URL=http://127.0.0.1:5439 … scripts/dev-supabase-proxy.mjs（只读代理）… 转发到 https://supabase.liorvix.com（VPS 上自托管的 Supabase，**真实生产库**）" |
| `scripts/dev-supabase-proxy.mjs:3-19,29-37` | 代理实现：`UPSTREAM = process.env.UPSTREAM_SUPABASE_URL`（`.env.local` 中 = `https://supabase.liorvix.com`）；只放行 `GET/HEAD/OPTIONS` 与 `get_*/list_*/search_*/find_*` 只读 RPC，其余写操作 403 |
| `.env.local` 其他键 | `JOBS_SYNC_DISABLED=true`（本地关同步）、`SUPABASE_DB_URL=postgres…`（未使用） |
| `.env.production.local` | `SUPABASE_URL=https://weqvdtdjdzmqflhwobec.supabase.co` —— `docs/local-dev.md:23-26` 明确它"是**迁移前的 Cloud 回滚副本**（v2 schema，没有 `display_status` 等列），直连会 500"，**不是生产库** |

**因此：本报告的覆盖率数字 = 生产库实时读数**，不是镜像、不是测试库。
交叉验证：文档 `docs/job-field-coverage-report.md:46` 记录 12-08 全库薪资 14.16%，本次实测 14.29%（同期岗位数从 517,732 涨到 523,890），量级一致。

**只读保证**：本次所有请求都是 `GET /rest/v1/...`；代理对写操作返回 403，且任务要求不写库。
**读数漂移**：active 行数在几分钟内会变（同步每 10 分钟跑一轮，最近一轮 `job_sync_runs#220450` 于 14:00:07 写入 1,208 条），下文百分比取同一批查询的口径，误差 < 0.1%。

---

## 2. 表结构现状

### 2.1 只有一张岗位表，而且已经改过名

- `supabase/migrations/0001_initial_schema.sql:24-47` 建 `public.jobs`（22 列）。
- `0143_jobs_v3_schema.sql:7-24` 以 `like public.jobs including defaults` 建 `public.jobs_v3`，加 `lane / closure_evidence / canonical_job_id`，并加 `check (lane in ('ats','legacy'))`。
- `0163_jobs_v3_write_ready.sql` 把业务触发器、`ai_match_search` 维护、双向影子全搬到 `jobs_v3`。
- `0164_jobs_archive.sql` / `0165_jobs_archive_drop.sql`：`public.jobs` 移入 `archive` 再 drop，12 个外键改指 `jobs_v3`。
- 生产已于 **2026-11-30 10:37–10:42** 执行（`docs/job-acquisition-progress.md:88,1006-1008`），本次实测 `GET /rest/v1/jobs` 返回 404、`jobs_v3` 正常 → **确认 `public.jobs` 已不存在**。
- 代码侧开关默认已改 v3：`src/lib/job-read-source.ts:11-19`、`src/lib/job-write-source.ts:21-32`。

> 盘点结论：**任何人再说"jobs 表"都要先确认指的是 `jobs_v3`**。AGENTS.md 里那份 `jobs` 字段清单（id/title/company/region/direction/audience/description/requirements/salary_range/job_url/created_at/updated_at）已经过期 70 多列。

### 2.2 76 列全清单（含读写状态与实测非空率）

口径：`is_active = true`，N = 523,890（同一批查询）。

| # | 列 | 类型 / 默认 | 约束 | 谁在写 | 非空率 | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `id` | serial / `nextval(jobs_id_seq)` | PK，12 张表 FK 指向它 | 同步 upsert 不写（库生成） | 100% | ✅ 在用 |
| 2 | `title` | varchar(255) NOT NULL | | 三方来源 | 100% | ✅ |
| 3 | `company` | varchar(255) NOT NULL | 触发器 `set_job_company_config_id` | 三方来源（**字符串，不是 FK**） | 100% | ⚠️ 同名异写 |
| 4 | `company_config_id` | integer | FK→`company_config(id)` ON DELETE SET NULL | 触发器 | **0%**（523,886 条为 NULL） | 💀 **死字段**（`company_config` 表 0 行） |
| 5 | `region` | varchar(100) NOT NULL | 索引 | `jobs-feed.ts:699`（拼接地点串，截 100 字符） | 100% | ⚠️ 自由文本 |
| 6 | `direction` | varchar(100) NOT NULL | 索引 | `jobs-feed.ts:700`（**正则推断**） | 100% | ⚠️ 猜测值 |
| 7 | `audience` | varchar(100) NOT NULL | 索引 | `jobs-feed.ts:701`（**硬编码 `'留学生'`**） | 100% | 💀 常量字段 |
| 8 | `job_type` | varchar(50) | 索引 | `jobs-feed.ts:702`（中文枚举） | 100% | ⚠️ 与 `employment_category` 重复 |
| 9 | `description` | text | | 三方来源（HTML 已清洗，≤50k） | 85.62% | ✅ |
| 10 | `overview` | text | | **永远写 `null`**（`jobs-feed.ts:714`） | **0%** | 💀 **死字段** |
| 11 | `responsibilities` | text | | **永远写 `null`**（`jobs-feed.ts:715`），仅官方详情回填碰 | **0.95%** | 💀 近乎死 |
| 12 | `requirements` | text | | 三方 `required_skills` 拼接 | 70.86% | ✅ |
| 13 | `nice_to_have` | text | | 三方 `preferred_skills` | 6.90% | ⚠️ 稀疏 |
| 14 | `salary_range` | varchar(100) | | `jobs-feed.ts:378-391`（白名单证据 + 币种/金额/周期三要素） | 14.29% | ⚠️ 自由文本 |
| 15 | `job_url` | text | 索引 | 三方 `source_url` | 99.999% | ✅ |
| 16 | `source_url` | text | | 同上 | 99.999% | ✅（与 `job_url` 重复） |
| 17 | `sponsorship` | varchar(20) | | `jobs-feed.ts:727`（`yes/no/unknown`） | 100%（值几乎全是 unknown） | ⚠️ 见 §7 |
| 18 | `is_active` | boolean NOT NULL default true | 大量部分索引 | 同步 + 生命周期 worker | — | ✅ |
| 19 | `is_closed` | boolean NOT NULL default false | | 同上 | — | ✅ |
| 20 | `last_verified_at` | timestamptz | | 同步 | — | ⚠️ 语义＝"上次对账" |
| 21 | `created_at` | timestamptz NOT NULL default now() | 索引 | 库 | — | ⚠️ **入库时间，不是发布时间** |
| 22 | `updated_at` | timestamptz（可空） | 索引 | 同步 | — | ⚠️ 可空；在招行 **29,659 条（5.66%）为 NULL** |
| 23 | `source_system` | varchar(50)（0020） | 索引 | `'collector_feed'` / `'official:*'` | 100% | ✅ |
| 24 | `external_job_id` | text（0020） | 旧唯一索引随 `public.jobs` 已 drop | 三方 | — | ⚠️ legacy 无唯一约束 |
| 25 | `valid_through` | timestamptz（0020） | 索引（0055） | 仅官方证据（`jobs-feed.ts:626-632`） | **0.87%** | ⚠️ 见 §7 |
| 26 | `missing_from_feed_at` | timestamptz（0020） | | 对账 | — | ✅ |
| 27 | `missing_feed_checks` | integer NOT NULL default 0（0020） | | 对账 | — | ✅ |
| 28 | `last_link_checked_at` | timestamptz（0020） | | 链接健康 | — | ✅ |
| 29 | `last_link_status` | integer（0020） | | 链接健康 | — | ✅ |
| 30 | `link_check_failures` | integer NOT NULL default 0（0020） | | 链接健康 | — | ✅ |
| 31 | `ai_match_search` | tsvector | GIN 索引 | **触发器**算（`0163:142-160`） | — | ✅ 派生 |
| 32 | `experience_requirement` | varchar | | 仅人工投稿（`0170:133-139`） | **1.35%** | 💀 与 #40-42 重复 |
| 33 | `employment_type` | varchar(50)（0078） | 部分索引 | 三方白名单 | 46.00% | ⚠️ 与 #8/#39 三义 |
| 34 | `workplace_type` | varchar(50)（0078） | 部分索引 | 三方 + 推断（`jobs-feed.ts:655-660`） | 44.00% | ⚠️ |
| 35 | `deadline_source` | varchar(64)（0078） | | 证据链 | 0.87% | ✅ 设计正确、覆盖极低 |
| 36 | `salary_source` | varchar(64)（0078） | | 证据链 | 14.29% | ✅ |
| 37 | `location_source` | varchar(64)（0078） | | 证据链 | 高（官方 payload 主流） | ✅ |
| 38 | `field_evidence` | jsonb NOT NULL default `'{}'`（0078） | | 同步（`jobs-feed.ts:680-693`） | 99.999% | ✅ 但**每行 1.8KB**，列表接口要剔除 |
| 39 | `employment_category` | varchar(20)（0082） | 部分索引 | `jobs-feed.ts:637,703`（与 #8 同源） | 100% | ⚠️ **纯重复** |
| 40 | `experience_min_years` | numeric(4,1)（0082） | 部分索引 | 正则解析（`jobs-feed.ts:530-554`） | 54.07% | ⚠️ 半可信 |
| 41 | `experience_max_years` | numeric(4,1)（0082） | | 同上 | 低 | ⚠️ |
| 42 | `experience_text` | varchar(500)（0082） | | 同上（截 500 字符的 JD 切片） | 54.07% | ⚠️ **是 JD 片段，不是"经验要求"** |
| 43 | `deadline_time_zone` | varchar(64)（0084） | | 回填脚本 | 极低 | ⚠️ 语义正确、几乎没人填 |
| 44 | `posted_at` | timestamptz（0109） | 部分索引 | `parseFeedPostedAt`（`jobs-feed.ts:245-339`） | 95.87% | ✅ |
| 45 | `matches_target_region` | boolean（0127） | 部分索引 | **触发器**（`0127:11-25`） | 60.42% | ✅ 派生 |
| 46 | `source_key` | varchar(120)（0140） | 索引；ATS 唯一键的一半 | 三方（`greenhouse:coupang`） | 62.75% | ✅ |
| 47 | `first_seen_at` | timestamptz（0140） | | 同步（只保留最早） | 100% | ✅ |
| 48 | `last_seen_at` | timestamptz（0140） | 部分索引 | 同步（只保留最新） | 100% | ✅ |
| 49 | `detail_fetched_at` | timestamptz（0140） | | **全仓库无写入点** | **0%** | 💀 **死字段** |
| 50 | `display_status` | varchar(20) NOT NULL default `'listed'`（0140） | 部分索引 | 同步恒写 `'listed'` | 100% | ⚠️ `enriched/stale/manual_hold` 基本没被用（enriched 仅 2,510 条） |
| 51 | `source_tier` | char(1) NOT NULL default `'B'`（0140） | | 三方 / 兜底 B | 100% | ✅ |
| 52 | `dedupe_group_id` | text（0140） | 部分索引（全 NULL，无意义） | **无写入点** | 0% | 💀 **死字段** |
| 53 | `apply_url` | text（0141） | | 三方 | 99.50% | ✅ |
| 54 | `source_updated_at` | timestamptz（0141） | | 三方 | 低 | ⚠️ |
| 55 | `snapshot_id` | text（0141） | | 三方 | 62.75% | ⚠️ 运维信息，不该进前端 |
| 56 | `is_list_only` | boolean NOT NULL default false（0141） | | 三方 | 62.75% 为 true | ✅ |
| 57 | `lane` | varchar(10) check(ats/legacy)（0143） | 索引 | **触发器**（`0163:128`） | 100% | ✅ |
| 58 | `closure_evidence` | jsonb NOT NULL default `'{}'`（0143） | | **触发器**（`0163:105-120`） | — | ✅ |
| 59 | `canonical_job_id` | integer（0143） | | **无写入点**（"reserved"） | 0% | 💀 **死字段** |
| 60 | `country_code` | char(2)（0161） | 索引 | **触发器从 `region` 反解**（`0161:2085-2110` + 1,610 条词表） | 90.09% | ⚠️ 由自由文本反推 |
| 61 | `continent` | text（0161） | | 同上 | 90.09% | ⚠️ |
| 62 | `requirements_structured` | jsonb（**无迁移文件**） | | 宿主机 cron 脚本 | 99.998% | ⚠️ 结构不可从 migrations 复现 |
| 63 | `requirements_structured_at` | timestamptz（**无迁移文件**） | | 同上 | 99.998% | ⚠️ |
| 64 | `requirements_parser_version` | text（**无迁移文件**） | | 同上 | 99.998% | ⚠️ |
| 65 | `job_function` | text（0175） | 部分索引 | 回填 + `JOBS_DERIVE_FIELDS`（**默认关**） | 95.25% | ⚠️ 新行会漏（24,904 条为 NULL） |
| 66 | `job_function_confidence` | text（0175） | | 同上 | 95.25%（`none` 195,172 条） | ⚠️ |
| 67 | `job_function_reason` | text（0175） | | 同上 | — | ✅ 可追溯 |
| 68-73 | `salary_min/max/currency/period/annual_min/annual_max` | numeric/text（0175） | 部分索引 | 回填；`deriveJobFields` 受开关控制 | 13.51%（annual_min） | ⚠️ |
| 74-76 | `salary_period_guessed/period_inferred/currency_inferred` | boolean（0175） | | 同上 | — | ✅ 诚实的溯源位 |

### 2.3 外挂 SQL：4 列不在 migrations 里

`requirements_structured` / `requirements_structured_at` / `requirements_parser_version` 只有一份**文档形式的 DDL**（`docs/job-requirements-structuring.md:115-120`），生产是"直接在库里加列 + 宿主机 cron 回填"（同文档 :128-131、:144）。
`experience_requirement` 连文档 DDL 都没有，只在 `0170:133` 有人工投稿写入。

→ **后果：`supabase/migrations/` 不是 schema 的唯一真相**。新环境从 migrations 重建会得到一张缺 4 列的表，而代码（`job-detail-payload`、`jobs_search_v1` 视图）依赖这几列。

### 2.4 派生对象（读模型三件套）

| 对象 | 作用 | 定义位置 | 备注 |
| --- | --- | --- | --- |
| `jobs_listing_v3` | 列表快路径（`jobs_v3.*` + `region_market`/`region_group`） | `0151`；列实测 **63 个** | 复刻了 `ai_match_region_scope()`；**不含**派生薪资/职能列 |
| `jobs_search_v1` | 规范筛选模型（`employment_kind`/`workplace_mode`/`experience_band`/`has_salary`/`job_function`/`salary_*`） | `0174`+`0176` | 筛选真正读的是它（`api/jobs/route.ts:513-536`） |
| `job_facet_counts` | 预计算 facet 计数（dimension/value/jobs） | `0173`，同步末尾 `refresh_job_facets` 刷新（`job-feed-orchestrator.ts:575-583`） | 本次读数 `refreshed_at=2026-12-04T03:29Z` → **已落后 4 天** |
| `job_function_counts` | 0175 的验收视图（非物化） | `0175:139-143` | 分析用 |

> **风险**：同一份岗位有两个"规范读模型"。`jobs_listing_v3` 没有 `has_salary`，所以 `sort=salary` 必须切到 `jobs_search_v1`（`api/jobs/route.ts:533-536`）；一旦视图重建漏列，排序会静默降级成 `posted`。

---

## 3. 数据管道分层现状

```
[L0 官方源探测]  →  [L1 解析]  →  [L2 标准化]  →  [L3 同步写入]  →  [L4 生命周期]  →  [L5 展示]
  上游采集器(黑盒)    每公司手写     正则/关键词猜测    job-sync.ts     链接健康+TTL     两个读模型+证据门控
  hfscareer.com       详情解析器     direction/job_type  upsert jobs_v3  maintenance      api/jobs
```

### L0 官方源探测 —— ✅ 存在，但**不在本仓库**

- 主路径是"上游采集服务 + 本仓库消费 feed"：
  `src/lib/jobs-feed.ts:23-24` `DEFAULT_FEED_URL='https://hfscareer.com/collector-api/integrations/v1/jobs'`、`JOBS_FEED_SOURCE='collector_feed'`；`.env.local` 配了 `JOBS_FEED_URL`+`JOBS_FEED_API_KEY`。
- 本仓库只做"翻页 + 游标 + 落库"：`job-feed-orchestrator.ts:243-614`，上游 3,050 board / 258,653 ATS OPEN 等事实见 `docs/job-acquisition-progress.md:36`。
- **仓内自己的探测层**存在但只服务 5 类 ATS：`src/lib/job-connectors/{greenhouse,ashby,lever,oracle-hcm,phenom}.ts` + `index.ts:26-38`（按 hostname 识别），台账见 `job_company_sources`（75 行）。
- 判定：**探测层成熟度最高**，但"哪家公司有什么源"的登记与实际岗位数是脱节的（见 §6.2）。

### L1 解析 —— ⚠️ 半成品：**每家公司一个手写函数**

- 通用解析：`jobs-feed.ts:556-743`（HTML 清洗 → 字段映射）、`src/lib/job-content.ts`（实体解码）。
- ATS 解析：5 个 connector 各自 `parse*Job` / `parse*Board`（`job-connectors/index.ts:40-62`）。
- **官方详情页解析：`src/lib/job-official-detail.ts` 里 11 个公司专属函数 + 1 个通用入口**——`googleDetailsFromVisibleText:156`、`deloitteDetailsFromText:176`、`goldmanDetailsFromText:202`（含 `base salary` 正则 `:209`）、`amazonDetailsFromText:220`、`jefferiesDetailsFromText:249`、`evercoreDetailsFromText:299`、`bainDetailsFromText:324`、`twoSigmaDetailsFromText:350`、`blackrockDetailsFromText:375`、`deutscheBankDetailsFromApi:403`、`brassRingDetailsFromQuestions:450`，统一由 `extractOfficialJobDetails:488` 分发。
- 运行方式：宿主机 worker，每 2 分钟一轮（`job-background-worker.ts:12` + `runOfficialDetailsCycle`），游标表 `job_sync_state` 的 `official:*` 行。
- 判定：**这不是"解析层"，这是 12 个一次性脚本的集合**。新增一家 = 新增一个函数 + 一组 fixture（runbook 要求每家 ≥20 条：`docs/job-company-field-connector-runbook.md:99`），扩展成本线性。

### L2 标准化 —— ❌ 缺失最严重的一层（详见 §7）

- 标准化逻辑散落在 `jobs-feed.ts` 一处，且核心枚举是**正则推断 + 兜底值**：
  - `inferDirection`（:506-519）：11 条关键词规则，**兜底返回 `'Finance'`**。
  - `inferJobType`（:521-528）：返回中文 `实习/校招/社招/未知`，兜底把上游 `employment_type` 原样截 50 字符。
  - `audience`：硬编码 `'留学生'`（:701），字段存在但零信息。
  - `experience`：优先用上游数值，否则 `parseExperience()` 从 title/description 正则抠（:530-554）。
  - 地点：`normalizeFeedLocation`（:341-362）把对象/数组拍平成 `"city, state, country"` 字符串，再由**数据库触发器**反推 `country_code`（`0161:2085-2110`）。
- 唯一"标准化得不错"的是**薪资**：`salary-parse.ts:1-19` 明确了"不猜、零边界置空、按年归一"三条规则，并留下 `periodGuessed/periodInferred/currencyInferred` 三个溯源位。

### L3 同步写入 —— ✅ 生产级（这层做得最好）

- 幂等键：ATS 车道 `(source_key, external_job_id)` 唯一（`0143:28-30`）；写入 upsert `onConflict: 'id'`（`job-sync.ts:855-861`）。
- 字段合并策略是一整套"不许上游擦掉已验证值"的规则：`job-sync.ts:427-546`（正文不降级 :440-447、可选字段保留 :454-458、地点不被弱来源覆盖 :469-477、`first_seen_at/last_seen_at` 单调 :481-496、`field_evidence` 合并 :497-520、**截止日期单独一条规则** :521-537）。
- 失败隔离：行级失败进 `job_sync_failures`（现 3,829 条待处理），页级失败才扣游标（`job-feed-orchestrator.ts:48-50,441-443`）。
- 租约：`claim_job_sync/release_job_sync` + 15s 心跳（`:186-206,298-313`）。
- 观测：`job_sync_runs` 已 220,450 行，最近一轮 14:00:07 `success`（1,208 upsert / 3 页 / 27 批）。
- 判定：**这层可以照原样上线**。

### L4 生命周期 —— ✅ 有，规则偏保守

- `maintainJobLifecycle`（`src/lib/job-maintenance.ts:182`）+ 链接健康（`0056`、`job-link-health.ts`）+ TTL worker（`job-ttl-worker.ts`，每 6 小时）。
- 关闭口径被刻意收紧：只认"上游 close 事件 + 官网 404/410"，缺失检测不自动关（`0060_stop_missing_feed_auto_close.sql`），`closure_evidence` 记录证据（`0163:105-120`）。
- 代价：`is_closed` 141,439 条里有一部分是历史遗留，`docs/job-acquisition-progress.md` 专门记过"死链复检"事故。

### L5 展示 —— ⚠️ 双读模型 + 证据门控，功能齐但字段不足

- 读接口：`src/app/api/jobs/route.ts:988` GET；`jobListingReadTable()`/`jobReadTable()` 二选一（:517-518），筛选类查询走 `jobs_search_v1`（:513）。
- 展示门控：`api/jobs/route.ts:838-847` 对 `salary_range`/`valid_through`/`region` 逐个过 `isVerifiedField(...)`；详情侧 `job-detail-payload.ts:150-161` 同样处理 → **没有证据就不显示**，方向正确。
- 参考薪兜底：`salary-benchmark.ts:1-8`（从自家库统计 p25/p50/p75，不伪造本岗数字；`job_salary_benchmarks` 220 行）。
- 副作用已收敛：`api/jobs/[id]/route.ts:144-147` 注释明确"GET 不再触发外部校验与写库"，只有 `JOBS_DETAIL_VERIFY_ON_GET=1` 才恢复旧行为（`scripts/dev-supabase-proxy.mjs:16-17` 的注释已过期）。

---

## 4. 接进来的公司与来源（75 家）

### 4.1 台账类型分布（`job_company_sources`，75 行，全部 `is_active=true`）

| 来源类型 | 家数 | 代表 |
| --- | --- | --- |
| `greenhouse` | 24 | Cloudflare、Stripe、Databricks、OpenAI… |
| `workday` | 20 | Amazon(注：实为 `amazon_jobs`)、NVIDIA、Intel、State Street、Wells Fargo… |
| `ashby` | 8 | Cursor、Notion、Ramp、Vanta… |
| `oracle_hcm` | 3 | JPMorgan Chase、Jefferies、Lazard |
| `phenom` | 2 | BCG、Oliver Wyman |
| 单家适配（18 种） | 18 | Google、Meta、Microsoft、Apple、Goldman Sachs、Morgan Stanley、Deloitte、UBS、BlackRock、Bain、Citadel(sitemap)… |

状态分布：`configured_connector` 53 / `source_family_identified` 21（**只认出了源族，没有连接器**）/ `discovery_required` 1（McKinsey）。

### 4.2 台账只覆盖 15.73% 的岗位

| 指标 | 值 |
| --- | --- |
| 台账公司数 | 75 |
| 这 75 家的在招岗位合计 | **82,429** |
| 全库在招 | 523,890 |
| **占比** | **15.73%** |

剩余 **84%** 的岗位来自没有来源登记的公司/板子（例如聚合站 `Jobgether` 单家 6,709 条在招，台账里根本没有它）。

同时台账的 `active_jobs` **75/75 家全部与实时数不一致**（含 ±2 的小偏差），且方向不固定：

| 公司 | 台账 `active_jobs` | 实测在招 | 偏差 |
| --- | --- | --- | --- |
| State Street | 222 | 2,945 | ×13.3 |
| Accenture | 2,475 | 1,252 | ×0.51 |
| JPMorgan Chase | 10,578 | 8,208 | ×0.78 |
| Bank of America | 506 | 2,326 | ×4.6 |
| Adobe | 79 | 334 | ×4.2 |

→ 台账的"岗位数"不能当验收指标用；且 Accenture/JPMorgan 曾出现"登记数 > 实时数"，说明**去重与关闭规则改过之后没有回填台账**。

### 4.3 来源字段差异是怎么处理的

三层机制，都是"手工维护"：

1. **按公司白名单信任来源**：`src/lib/job-company-field-rules.ts:10-148`，18 家公司各自列出 `officialHosts` + 允许的证据源（如 Amazon 允许 `official_payload`/`official_detail_page`，Morgan Stanley 只允许 `official_payload`/`official_description`）。
2. **按公司写解析函数**：`job-official-detail.ts`（见 L1）。
3. **台账里记每家公司每字段的覆盖率**：`job_company_sources.field_coverage`（jsonb，含 `verified / pending_recheck / rejected_legacy / unavailable_on_official_source` 四态 + 百分比）。

例：Accenture 台账 `salary.verified=745 (30.1%)`、`deadline.verified=0`、`location.rejected_legacy=846 (34.2%)`；Amazon `location.rejected_legacy=17,858 (85.8%)`。
→ **这套"字段证据四态"设计是好的**，问题在于它只覆盖 75 家、且没有回写到 `jobs_v3` 的可见性判定（判可见性的仍只有 `isVerifiedField` + `validateFieldEvidence`）。

---

## 5. 覆盖率（生产只读实测，N=523,890 在招）

| 字段 | 有值 | 覆盖率 | 口径 / 备注 |
| --- | --- | --- | --- |
| `title` / `company` / `region` / `direction` / `audience` / `job_type` | 全量 | 100% | NOT NULL，不代表质量 |
| `job_url` | 523,890 | 99.999% | |
| `apply_url` | 521,368 | 99.50% | |
| `description` | 448,536 | 85.62% | 非空串 |
| `requirements` | 371,222 | 70.86% | |
| `requirements_structured` | 523,890 | 99.998% | 但有 53.5% 分不出"职责"块（`docs/job-requirements-structuring.md:155`） |
| `posted_at` | 502,252 | 95.87% | 近 30 天 198,315（37.86%） |
| `country_code` | 471,980 | 90.09% | **从 `region` 字符串反推** |
| `employment_category` | 523,873 | ~100% | 其中 `未知` **140,533（26.83%）**、`社招` 323,597、`实习` 13,504、`校招` 11,929、`contract` 1,733 |
| `audience` | 523,890 | 100% | 值恒为 `留学生`（零信息） |
| `job_function` | 498,988 | 95.25% | `unknown` 195,173（37.25%）；`confidence=none` 195,172 |
| `experience_min_years` | 283,286 | 54.07% | 与 `experience_text` 同源、同率 |
| `experience_text` | 283,286 | 54.07% | 内容是 JD 切片，不是"经验要求" |
| `experience_requirement`（旧列） | 7,066 | 1.35% | 与上面三列重复 |
| `employment_type` | 240,960 | 46.00% | |
| `workplace_type` | 230,630 | 44.00% | |
| `salary_range` | 74,854 | **14.29%** | 自由文本 |
| `salary_annual_min` | 70,783 | 13.51% | 结构化后可排序的 |
| `salary_range` 有值但解析失败 | 4,072 | 5.4%（占薪资行） | 解析器边界 |
| `sponsorship` | 523,890 | 100% | **`unknown` 484,999（92.58%）**；yes 4,828（0.92%）+ no 34,059（6.50%）→ **有结论 7.42%** |
| `valid_through` | 4,560 | **0.87%** | 其中 `deadline_source` 全为官方证据 |
| `overview` | 0 | **0%** | 死字段 |
| `responsibilities` | 4,965 | 0.95% | 近乎死 |
| `nice_to_have` | 36,141 | 6.90% | |
| `detail_fetched_at` | 0 | **0%** | 死字段 |
| `dedupe_group_id` | 0 | **0%** | 死字段 |
| `canonical_job_id` | 0 | **0%** | 死字段 |
| `company_config_id` | 0 | **0%** | 死字段 |

**分布（facet，`job_facet_counts`，12-04 快照）**

| 维度 | 分布 |
| --- | --- |
| 国家 | US 285,735 / unknown 50,662 / IN 28,795 / GB 24,278 / CA 15,645 / DE 10,629 / AU 7,468 / FR 6,969 / SG 6,745 / CN 6,538 |
| lane | ats 328,722 / legacy 195,168 |
| source_tier | S 93,734 / A 66,745 / B 322,904 / C 40,507 |
| employment_kind | 社招 330,302 / unknown 146,749 / 实习 13,673 / 校招 11,930 / 兼职 10,673 / 合同 10,563 |
| experience_band | unknown 240,592 / 5-7 80,015 / 2 63,833 / 8+ 62,932 / 3-4 55,337 / 0-1 21,181 |
| workplace_mode | unknown 298,053 / onsite 92,511 / remote 77,239 / hybrid 56,087 |
| has_salary | true 74,855 / false 449,035 |

**公司层**

| 指标 | 值 |
| --- | --- |
| `companies` 行数 | **5,228** |
| `logo_status=ok` | **1,006（19.24%）** / pending 3,994 / missing 220 / error 8 |
| `logo_url` 非空 | 1,011（19.34%） |
| `domain` 为空 | 4,176（79.87%） |
| `profile_status=ok` | 776（14.84%） |
| `company_config` | **0 行**（旧公司表，已被 `companies` 取代） |
| `job_salary_benchmarks` | 220 行（参考薪桶） |
| `job_country_taxonomy` | 1,610 个 token |

> 口径提醒：MASTER-PLAN §2.1（12-04）写"公司档案 0 行 / logo 42 行"，那是 **0178/0179 回填之前**。现在 `companies` 已有 5,228 行、1,006 家有 logo——**文档落后于库 4 天**，G1 的"logo ≥60%"仍远未达标（19.24%），但起点已不是 0。

---

## 6. 为什么"乱"：逐条证据

### 6.1 自由文本当枚举用

| # | 现象 | 证据 |
| --- | --- | --- |
| 1 | `direction` 无枚举约束，值由 11 条正则决定，**兜底 `Finance`** | `jobs-feed.ts:506-519`；实测 `Finance` 282,378（53.9%）、`SDE` 118,278（22.6%）、`ML/AI` 25,589、`Data` 27,527、`PM` 21,906、`Consulting` 15,726、`MKT` 11,735、`Risk` 10,680、`Legal` 4,992、`Quant` 3,331、`IBD/S&T` 1,744 |
| 2 | 前端映射表里认的方向（`Design/Hardware/Security/MLE/Research/Fullstack/Frontend`）**库里 0 条** | `api/jobs/route.ts:113-136` 映射键 vs 实测全为 0 |
| 3 | `job_type` 同一列混中文枚举与英文原文，还有大小写重复 | `jobs-feed.ts:521-528`；实测 `社招 323,570 / 未知 140,526 / 实习 13,520 / 校招 11,929 / Part-time 4,975 / Contract 2,683 / contract 1,733 / full-time 1` |
| 4 | `employment_category` 与 `job_type` 由同一个函数产出，**两列完全重复** | `jobs-feed.ts:637,702-703`（`inferJobType(item)` 调两次）；`employment_category varchar(20)` 比 `job_type varchar(50)` 更窄，长值会被截断 |
| 5 | `audience` 是常量 `'留学生'` | `jobs-feed.ts:701`；`0140` 之前它是必填维度 |
| 6 | `display_status` 声明四态 `listed/enriched/stale/manual_hold`，实际只写 `listed` | `0140:9,34`；`jobs-feed.ts:677`；实测 enriched 2,510（0.48%），stale/manual_hold 0；但默认目录又靠它过滤（`api/jobs/route.ts:555`），一旦上游写进别的值，岗位会**静默从列表消失** |
| 6b | 筛选直接 `eq` 这个混合值列：`job_type=实习` 只命中字面量"实习"，`Internship`（0 条）/`contract`（1,733 条）永远不会被"实习/全职"按钮选中 | `api/jobs/route.ts:558` |

### 6.2 同义字段重复 / 死字段

| # | 现象 | 证据 |
| --- | --- | --- |
| 7 | 经验有 **4 套**写法：`experience_requirement`(varchar) / `experience_min_years`+`max` / `experience_text` / `requirements_structured.experience` | `0082:5-7`、`0170:133`、`jobs-feed.ts:530-554`；实测 1.35% vs 54.07% vs 54.07% |
| 8 | 公司有 **3 套**：`company`(字符串) / `company_config_id`(FK, 0%) / `companies`(5,228 行，无 FK) | `0001:27-28`、`0178_companies.sql`；实测 `company_config_id` 全 NULL |
| 9 | 链接有 2 套：`job_url` 与 `source_url` 99.999% 相同 | `jobs-feed.ts:725-726` 同值两次写 |
| 10 | 薪资有 2 套：`salary_range`(文本) + `salary_*`(6 列结构化)，13.51/14.29 不一致 | `0175:52-65` |
| 11 | 时间有 6 套且语义重叠：`created_at`(入库) / `posted_at`(发布) / `valid_through`(截止) / `source_updated_at`(上游变更) / `first_seen_at` / `last_seen_at` | `0109:3` 注释明确"`posted_at` 只记录不参与生命周期"，但列表默认排序用 `created_at`（`api/jobs/route.ts:539-543`）→ **"新岗位"其实是"刚被我们抓到"** |
| 12 | `overview` / `detail_fetched_at` / `dedupe_group_id` / `canonical_job_id` / `company_config_id` 全 0% | `jobs-feed.ts:714`；全仓库 grep 无写入点 |

### 6.3 单位 / 币种 / 量纲不统一

| # | 现象 | 证据 |
| --- | --- | --- |
| 13 | `salary_range` 是自由文本，带 `$20/hr`、`€40k-67k`、`$0.00 - $157,450.00`（占位 0）等多种形态 | `salary-parse.ts:1-19` 注释原文承认这些形态 |
| 14 | **60.5% 的薪资行没有说话周期**，靠假设"年"补出来的（45,269 / 74,855） | 实测 `salary_period_guessed=true` 45,269；`0175:69-70` |
| 15 | 3,685 条薪资的币种是从国家码**推断**的（裸 `$` → USD/CAD/AUD） | `0175:73-74`；实测 `salary_currency_inferred=3,685` |
| 16 | 5,775 条周期是按数量级**猜**成小时的 | `salary-parse.ts:24-28`、`0175:71-72` |
| 17 | 薪资列宽度不一致：解析器允许 ≤160 字符（`jobs-feed.ts:386`），列类型是 `varchar(100)`（`0001:38`）→ 超长会整行写入失败 | 两处宽度不匹配 |
| 18 | 经验数值精度 `numeric(4,1)`（最大 999.9），上游 `5 years` 与 `18-24 months` 都要先归一 | `0082:5-6`、`jobs-feed.ts:531-535` |

### 6.4 多来源公司名不一致

| # | 现象 | 证据 |
| --- | --- | --- |
| 19 | 公司名是字符串，无唯一实体；聚合站被当成雇主 | 实测 `company='Jobgether'` 6,709 条在招（聚合站），`Coupang` 的 `source_key` 却是 `greenhouse:coupang` |
| 20 | 别名只存在于字段证据规则里（18 家），不参与写入 | `job-company-field-rules.ts:12-147` 的 `aliases` 只用于 `getJobCompanyFieldRule` 查规则，不用于归并 `company` |
| 21 | `companies`（5,228）与 `jobs_v3.company` 没有外键，靠名字对齐；`companies.name` 与 `display_name` 并存但 `display_name` 全空 | 实测 `display_name=''`；`0178_companies.sql` |
| 22 | 同一岗位在多个国家/城市各生成一条（地区爆炸） | 实测同一标题 `Senior Platform Security Engineer` 在 NL/IT/PT/RO 各一条，描述逐字相同 |

### 6.5 时间字段语义不清

| # | 现象 | 证据 |
| --- | --- | --- |
| 23 | 默认列表排序是 `created_at`（**入库时间**），不是 `posted_at` | `api/jobs/route.ts:539-543`（无 sort 参数时的默认分支）；只有 `diverseFeed` 才按 `updated_at`（:523-527）、`sort=posted` 才按 `posted_at`（:528-532） |
| 24 | `created_at` 同一批采集的行完全相同（批插入），等于按批次排序而非按时间 | 抽样所见：`id` 671391–671402 共 12 行的 `created_at` 均为 `2026-12-08T05:49:44.696347+00:00` |
| 25 | `valid_through` 类型是 `timestamptz` 但业务含义是"日期"；时区靠 `deadline_time_zone` 单列补，而它几乎没人填 | `0084:4-17` 专为 Morgan Stanley 加了一列 |
| 26 | `updated_at` 可空（`0001:46` 无 default），**在招行里有 29,659 条（5.66%）为 NULL** | 实测 `is_active=true AND updated_at IS NULL` |

### 6.6 地区粒度不一致

| # | 现象 | 证据 |
| --- | --- | --- |
| 27 | `region` 同一列同时存"国家名""ISO 码""城市, 国家""城市, 州" | 实测 `US` 1,611 / `United States` 5,089 / `Netherlands` 397 / `Stockholm, Sweden` 599 / `Seoul, South Korea` 835 / `London, UK` 949 / `New York, NY` 3,109（`region='未注明'` 目前 0 条，虽然 `jobs-feed.ts:577` 会写这个兜底值） |
| 28 | 国家不是独立字段，而是**从 `region` 字符串反推**（1,610 token 词表 + 多级回退） | `0161:1715-2021`（`job_country_code`）+ `:2085-2110` 触发器 |
| 29 | 前端地区筛选靠 `ilike '%keyword%'` 拼 OR 串（最多几十个关键词）；命中依赖文案碰巧包含城市名 | `api/jobs/route.ts:78-110`（关键词表）、`:583-599`（拼 OR） |
| 30 | 地区大类映射只有 23 个硬编码字符串，其余原样返回 | `api/jobs/route.ts:47-76,137-139` |
| 31 | 地点截断到 100 字符，多地点岗位被截 | `jobs-feed.ts:699`（`location.substring(0,100)`）、`0001:29` |

### 6.7 其他结构风险

| # | 现象 | 证据 |
| --- | --- | --- |
| 32 | legacy 车道（195,168 条）**没有唯一约束**，只靠 `(company, source_system, external_job_id)` 手工匹 | `0143:28-30` 唯一索引带 `where lane='ats'`；`0140:31` 注释"legacy 行 source_key 为 null" |
| 33 | 4 列漂移在 migrations 之外（见 §2.3） | `docs/job-requirements-structuring.md:115-120` |
| 34 | `0175` 文件头写"STATUS: NOT APPLIED"，但生产已有列 + 95% 覆盖 → **文件头过期**（或列是另一次手工执行加的） | `0175_derived_columns.sql:3-5` vs 实测 `job_function` 存在 |
| 35 | 派生列依赖环境开关，默认关：新入库行不会算 `job_function`/`salary_*` | `job-derived-fields.ts:21-26`；实测 `job_function` 为 NULL 的 24,904 条 |
| 36 | `field_evidence` 每行约 1.8KB，列表接口必须显式剔除 | `api/jobs/route.ts:180-191` 注释与实现 |
| 37 | 两个规范读模型（`jobs_listing_v3` / `jobs_search_v1`）并存，缺列时静默降级 | `api/jobs/route.ts:511-536,679-684` |

---

## 7. 结论：现在处于什么阶段

### 7.1 阶段判定：**可上线的"展示型目录"，不是"可筛选的人才市场"**

| 维度 | 判定 | 依据 |
| --- | --- | --- |
| 采集/同步 | 🟢 生产级 | 220,450 次运行、页级失败隔离、游标+租约+心跳、每 10 分钟一轮 |
| 生命周期 | 🟢 生产级（偏保守） | 只认官方关闭证据，`closure_evidence` 留痕 |
| 字段结构 | 🟡 半成品 | 76 列里 5 列死、4 列无迁移、3 组重复语义 |
| 标准化 | 🔴 原型级 | 方向/类型/地区全靠正则与兜底值；`Finance` 占 53.9% |
| 覆盖率 | 🟡 卡片够用、筛选不够 | 薪资 14.29%、截止 0.87%、赞助有结论 7.42% |
| 前端展示 | 🟡 可用但薄 | 有证据门控（对的），但 77.8% 岗位只有 1–2 段正文（`MASTER-PLAN.md:83`） |

一句话：**"能让人看到 52 万条真岗位"，但"没法让人按方向/薪资/赞助可信地筛出想要的"。**

### 7.2 阻塞"筛选"和"前端统一展示"的 Top 6（按影响排序）

| 排序 | 问题 | 影响 | 修复代价 |
| --- | --- | --- | --- |
| **P0** | **`direction` 是猜测值且 53.9% 落到兜底 `Finance`** —— 方向筛选实际只在 46% 的岗位上有效，且"Finance"里混着无法归类的长尾 | 方向是产品第一筛选项（`MASTER-PLAN.md:147` W1a），现在筛选结果的错误率不可控；AI 选岗的召回也吃这个字段 | **中**：① 把 `direction` 改成"上游显式值优先 + 规则次之 + 兜底 `unknown`"三态（不再兜 `Finance`）；② 用 `job_function`（已有 95% 覆盖、带 confidence）替代正则重算；③ 回填 + 前端展示 `unknown` 分组。需 1 次全量回填 + 1 次前端文案调整 |
| **P0** | **`job_type` / `employment_category` / `employment_type` 三列语义纠缠，值是中英混合自由文本** | 卡片上的"实习/校招/社招"标签与筛选不一致；英文岗位直接显示 `contract`/`Part-time`；`unknown` 26.8% | **中**：定一层 `employment_kind ∈ {intern, new_grad, experienced, contract, part_time, unknown}` 的映射函数（现有 `inferJobType` 改造），三列合并成 1 列 + 保留原文列；回填 52 万行（可分批） |
| **P1** | **`region` 是自由文本，国家靠反推，地区筛选靠 `ilike` 关键词** | 地区粒度不一致（国家/城市/ISO 混存），"北美"筛选的召回不可解释；新增来源一改文案筛选就漏 | **大**：建 `location` 结构化（city/state/country 三列 + 规范 id），解析层产出结构化地点，`region` 降级为展示串；需要新迁移 + 解析改造 + 回填 + 索引重建（表 7.9G） |
| **P1** | **截止日期只有 0.87%，且依赖"官方描述里有明确标签"** | 截止日期筛选等于没有；用户无法知道"什么时候必须投" | **中/大**：短期只做展示不做筛选（现状已如此）；要提覆盖率必须走连接器结构化字段（Workday `endDate`、Oracle HCM、Greenhouse/Lever/Ashby payload），按 `docs/job-field-coverage-report.md:156` 的结论，页面文本重抓 ROI 极低 |
| **P2** | **公司实体缺失**：`company` 是字符串、`company_config_id` 全空、`companies` 无 FK、logo 只有 19.24% | 无法做"公司主页/公司级筛选/logo 卡片"；同名异写会产生重复公司；G1 的"logo ≥60%"无法达成 | **中**：把 `jobs_v3.company` → `companies.id` 建 FK 并回填（5,228 实体已在），logo 抓取/人工补齐 4,222 家。代价主要在数据运营而非代码 |
| **P2** | **死字段与重复字段继续消费写入带宽和认知**：`overview`/`detail_fetched_at`/`dedupe_group_id`/`canonical_job_id`/`company_config_id` 全 0%，`responsibilities` 0.95%，`experience_requirement` 1.35% | 每次同步多传/多写无意义列；新人读 schema 会以为这些字段在用；`overview` 还被详情接口 select | **小**：一次迁移 drop/标注 deprecated + 从 `DETAIL_COLUMNS`/同步白名单移除；**注意** `company_config` 还有 FK 与触发器，需先确认无读方 |

### 7.3 顺带发现（不在 Top 6 但会影响验收）

1. **台账数字不可信**：75 家的 `active_jobs` 与实时在招数**全部不一致**（State Street 222 vs 2,945、Accenture 2,475 vs 1,252、JPMorgan 10,578 vs 8,208），不能拿它当覆盖率分母或验收依据。
2. **`job_facet_counts` 落后 4 天**（`refreshed_at=12-04T03:29Z`），而同步末尾本应刷新（`job-feed-orchestrator.ts:575-583`）；说明 `refresh_job_facets` 近期一直失败或没被调用 → 前端 facet 计数与真实库不一致。
3. **公司覆盖率的分母是"公司"还是"岗位"没说清**：19.24% 是按公司算；若按岗位算，Top 1000 家覆盖 80.5%（`MASTER-PLAN.md:120`），两个口径差很远，验收指标必须先统一。

---

## 8. 未验证 / 不确定（明确标注，不猜）

| 项 | 状态 |
| --- | --- |
| 生产 `JOBS_DERIVE_FIELDS` 是否开启 | **未验证**（无法读生产进程环境）。若不开启，`job_function` 的 95.25% 只是回填存量，新行会持续为 NULL |
| `requirements_structured` 的 cron 是否还在跑 | **未验证**（宿主机 crontab 不可从仓库确认）；`requirements_structured_at` 最大值未抽样 |
| `refresh_job_facets` 为何停更 | **不确定**：可能是 RPC 失败被 `console.warn` 吞掉（`job-feed-orchestrator.ts:578-580`） |
| `0175` 到底是否按文件执行 | **不确定**：文件头写 NOT APPLIED，但列与视图都在；可能另有手工执行记录 |
| 关闭的 141,439 条里有多少是误关 | **未统计**（需要抽样官网复检，超出只读盘点范围） |
| 生产 `supabase.liorvix.com` 的 DB 版本 / 扩展 | 未查（只走 PostgREST，不连 psql） |
| 前端各页面对这些字段的实际消费 | 只查了 API 层；`workspace-app/`（独立前端）未逐页核对 |

---

## 附录 A：复现命令（全部只读）

```powershell
# 0) 先确认代理在跑（只读代理 → 生产库）
Test-NetConnection 127.0.0.1 -Port 5439

# 1) 行数（Prefer: count=exact 读 Content-Range）
#    $base 来自 .env.local 的 SUPABASE_URL，$key 来自 SUPABASE_SERVICE_ROLE_KEY
GET $base/rest/v1/jobs_v3?select=id&limit=1
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&limit=1

# 2) 字段覆盖率（示例：薪资 / 截止 / 赞助）
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&salary_range=neq.&limit=1
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&valid_through=not.is.null&limit=1
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&sponsorship=eq.unknown&limit=1

# 3) 枚举分布（示例）
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&direction=eq.Finance&limit=1
GET $base/rest/v1/jobs_v3?select=id&is_active=eq.true&job_type=eq.合同&limit=1

# 4) facet 快照与新鲜度
GET $base/rest/v1/job_facet_counts?select=dimension,value,jobs,refreshed_at&limit=200
GET $base/rest/v1/job_sync_runs?select=*&order=id.desc&limit=3

# 5) 来源台账
GET $base/rest/v1/job_company_sources?select=company_name,source_type,status,active_jobs,official_expected_jobs&limit=100
GET $base/rest/v1/companies?select=id,logo_status,profile_status,domain&limit=5
```

## 附录 B：本次盘点的文件依据

- Schema：`supabase/migrations/0001,0020,0049,0055,0056,0078,0082,0084,0109,0127,0140,0141,0143,0161,0163,0164,0165,0175,0178`
- 管道：`src/lib/jobs-feed.ts`、`job-sync.ts`、`job-feed-orchestrator.ts`、`job-background-worker.ts`、`job-official-detail.ts`、`job-connectors/*`、`job-deadline.ts`、`salary-parse.ts`、`job-function.ts`、`job-derived-fields.ts`、`job-maintenance.ts`
- 展示：`src/app/api/jobs/route.ts`、`src/app/api/jobs/[id]/route.ts`、`job-detail-payload.ts`、`job-region-scope.ts`、`job-read-source.ts`、`job-write-source.ts`、`salary-benchmark.ts`
- 文档：`docs/MASTER-PLAN.md`（§2.1/§4.1）、`docs/job-company-field-connector-runbook.md`、`docs/job-company-onboarding-runbook.md`、`docs/job-field-coverage-report.md`、`docs/job-acquisition-progress.md`、`docs/job-requirements-structuring.md`、`docs/local-dev.md`
