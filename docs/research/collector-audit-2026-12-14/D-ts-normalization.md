# D：本站 TS 解析 / 标准化 / 详情补全链路 审计（2026-12-14）

> 范围：`src/lib/job-connectors/{greenhouse,ashby,lever,phenom,oracle-hcm,fetch,sync,utils}.ts`、
> `src/lib/jobs-feed.ts`（`normalizeFeedItem`，连接器与 feed 两条 lane 共用）、`job-location.ts`、
> `job-deadline.ts`、`salary-parse.ts`、`job-jd-cleaner.ts`、`job-requirements-structure.ts`、
> `job-llm-extraction.ts`、`job-llm-promotion.ts`、`job-field-provenance.ts`、
> `scripts/backfill-connector-fields.ts`、`scripts/audit-job-fields.ts`。
> 全程只读：未改源码、未连数据库、未跑 backfill/sync。临时脚本写在 `tmp/`，用完已删除。

**证据类型标注**：`[code]` 读源码；`[run]` 本机执行脚本输出；`[live]` 本次真实 ATS 响应（小样本）；
`[fixture]` 仓库既有夹具；`[doc]` 既有文档基线。

## 0. 结论摘要

1. **`normalizeFeedItem` 会整条丢弃「地点未知 / 地点是占位符 / 多办公点无国家」的岗位**（`jobs-feed.ts:574-575`
   与 `isTargetRegion`）。`region` 为空时 `isTargetRegion('','')===false` → `return null`。
   `[run]` 占位符 `未注明`/`unknown`/空 三种输入全部 `kept=false`；`[live]` Greenhouse `stage`(KKR) 30 条样本里
   11 条被该过滤器丢弃，其中至少 3 条是**地点解析缺陷导致**（`Multiple Offices, Batesville, Des Moines, Hartford`
   这类美国岗位因缺国家名被判定为非目标地区）。这直接违反 runbook §3「不能因为一个未知地点让整家公司失败」，
   属于**丢失在招岗位（P0）**。
2. **连接器算出的 `employment_category` 在中途被丢弃并重算**：`normalizeFeedItem` 用 `inferJobType(item)`
   （只看 `title/employment_type/level`，且回落到**原始 `employment_type` 字符串**）覆盖连接器结果
   （`jobs-feed.ts:518-525, 644, 740-741`）。`[run]` 连接器给 `实习` 的岗位进 DB 后按标题重算；`[run]`
   `employment_type='Contract'` 的岗位最终 `employment_category='Contract'`（英文原值入库），
   `'Part-time'` 被判成 `社招`。**枚举列被污染 + 兼职被标成社招（P0 值错 / P1 覆盖率）**。
3. **`workplace_type` 由地点文本和整篇 JD 反推，且不处理否定式**：`[run]` `This role is not remote`
   与 `No remote work` 都解析成 `Remote`；`New York Office` → `On-site`；Phenom 把 `description`
   一起喂给 `normalizeWorkplace`（`phenom.ts:55-64`），任何 JD 里出现 remote/hybrid/office 字样都会改判。
   `[live]` Lever 30 条样本 24 条 `Hybrid`、Greenhouse 28/30 为 `null`（同一套规则、两种极端表现）。
   影响面：工作方式 43.65% 有值 `[doc]`，其中「来自标题/JD 反推」的部分全部是弱证据。
4. **「未知 vs 缺失」在链路里被压成同一类，但写法不统一**：连接器层是 `'未知'`（中文，`utils.ts:89`），
   `normalizeFeedItem` 的 location 是 `'unknown'`（英文，`jobs-feed.ts:574`），而显示层再把两者折叠成
   「未注明」（`job-display.ts:19-21`、`job-location.ts:16-28`）。`[doc]` 覆盖率报告里的
   「employment 52.78% / 工作方式 43.65%」把 `未知` 计为有值，**不能等同于「源里有这个字段」**。
5. **LLM 兜底不会覆盖 official 列，但会覆盖确定性解析出的 sections/skills**：`PROMOTABLE_COLUMNS` 只有
   `workplace_type`、`experience_min_years`，且两列都只在**空值**时写入（`job-llm-promotion.ts:250-290`）；
   但 `jd-llm-v2` 默认 `replaceSections=true`，LLM 的 `sections.*` / `facets.skills` 会**替换**段落解析器的结果
   （`job-llm-promotion.ts:200-248`）。官方 ATS 结构化字段不会被 LLM 改写（P0 风险不存在），
   但「结构化要求正文」存在被模型重写的路径。

## 1. 采集器清单与入口

| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
|---|---|---|---|---|---|
| greenhouse | `greenhouse.ts:37` `parseGreenhouseJob` | `boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true` | 是（单请求全量） | 否（列表已含 content） | `[code]` `fetch.ts:36` |
| ashby | `ashby.ts:30` `parseAshbyJob` | `api.ashbyhq.com/posting-api/job-board/{board}` | 是 | 否 | 支持 `boardAliases` 多 board 合并，按 external id 去重 `fetch.ts:346-362` |
| lever | `lever.ts:32` `parseLeverJob` | `api.lever.co/v0/postings/{board}?mode=json` | 是 | 否 | 同上 |
| phenom | `phenom.ts:40` `parsePhenomJob` | 官方 search 页内嵌 `phApp.ddo` | 是（按 `totalHits` 分页，`from`/`s`） | 是（仅 `detailJobIds` 命中） | `fetch.ts:205-331`；详情失败计数 `detailFailed/detailClosed/detailAmbiguous` |
| oracle_hcm | `oracle-hcm.ts:36` `parseOracleHcmJob` | `hcmRestApi/recruitingCEJobRequisitions` + `...Details` | 是（offset 循环，pageSize 100） | 是（并发 4） | 列表 + 详情按 `Id` 合并 `oracle-hcm.ts:144-173` |
| 共用写入 | `sync.ts:129` `syncConnectorBoard` | `normalizeFeedItem` → `syncJobRecords` | — | — | 写入需 `JOBS_CONNECTOR_WRITE_ENABLED=true`，默认 dry-run |

`[code]` 关键：连接器的产出**不是**直接入库，必须先过 `normalizeFeedItem`（feed lane 同一函数），
所以第 2、3、4 节的大部分问题不在连接器里，而在**共享标准化层**，影响面是全部 `collector_feed` 行（51.7 万 `[doc]`），
不只是 48 个注册 board。

## 2. 字段覆盖矩阵

`[run]` `tmp/audit-d-ts-live.ts`（每个 vendor 1 个 board，解析后取前 30 条统计）：

| vendor (board) | 收到 | 解析成功 | 解析丢 | 前 30 条里 workplace Remote/Hybrid/On-site/null | employment_category 分布 | salary | deadline | experience(min≠null) | 多地点 | 进 `normalizeFeedItem` 后被丢 |
|---|---|---|---|---|---|---|---|---|---|---|
| greenhouse (`stage`/KKR) | 124 | 124 | 0 | 1 / 0 / 1 / **28** | 社招 30 | 14 | 0 | 27 | 6 | **11** |
| ashby (`linear`) | 30 | 30 | 0 | **30** / 0 / 0 / 0 | 社招 30 | 0 | 0 | 23 | **19** | **8** |
| lever (`palantir`) | 309 | 309 | 0 | 1 / **24** / 5 / 0 | 社招 30 | 0 | 0 | 0 | 0 | 1 |

结论：
- `validConnectorUrl` 在这三个 board 上**没有**误杀（124/30/309 全部解析通过）`[live]`；误杀风险只在
  embed URL / board 根 URL 两种形态（见 D-11、D-12）。
- 真正丢岗位的是 `normalizeFeedItem` 的地区过滤器（D-01）：Greenhouse 11/30、Ashby 8/30。
- `employment_category` 30/30 都是同一个值 → 这些 board 上该字段**没有区分度**（规则只看 title/employment_type，
  三个 board 的岗位几乎都是 Full-time），不是「准确率 100%」。
- 三个 board `deadline` 全 0、Lever `experience` 全 0 —— 与 `[doc]` 全库 0.20% / 52.78% 的量级一致，
  本次样本不足以判断「源里有没有」，不作为结论。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| D-01 | **P0** | `jobs-feed.ts:574-575`（+`job-region-scope.ts` `isTargetRegion`） | `region` 落成 `unknown` 或占位符时整条岗位 `return null`，被静默丢弃；多办公点无国家名的美国岗位同样被丢 | `[run]` `未注明`/`unknown`/`null` 三种地点 → `kept=false`；`isTargetRegion('','')=false`；`[live]` KKR `Multiple Offices, Batesville, Des Moines, Hartford` 被丢弃 | 地区过滤改为「显式非目标地区才丢」：空/占位符/无国家 → 保留并标 `region=null`；对 `Multiple Offices` 类值先展开 `offices` 再判定 | 连接器 lane 抽样 3/30≈10% 岗位回归；`[doc]` 全库 location 覆盖 100%（因写 `unknown`），真实可展示地点率会下降但不再丢岗位 |
| D-02 | **P0** | `jobs-feed.ts:518-525, 640-644, 740-741` | 连接器 `employment_category`（`utils.ts:82-90`，含 description 信号）被 `inferJobType` 覆盖；`inferJobType` 未命中时**把原始 `employment_type` 字符串写进枚举列** | `[run]` `Contract` → `employment_category='Contract'`、`job_type='Contract'`；`Part-time` → `社招`；纯 JD 里写 summer internship → `未知`（连接器本可判 `实习`） | `inferJobType` 优先取 `item.employment_category`（连接器值），未命中回落 `未知` 而不是原文；`Part-time` 单独映射 | 修 1 处影响 100% feed 行；`[doc]` employment 52.78% 里有值的行中「原文入库」比例需一次 SQL 才能量化（§6 Q1） |
| D-03 | P1 | `jobs-feed.ts:641-644, 713` | `employment_category` 的证据被标成 `verified` + `official_payload`，但值是标题正则推出来的 | `[run]` intern 样本返回 `{"status":"verified","source":"official_payload"}` | 证据来源按实际推导链写 `official_description`/`rule`，不要把规则值标成结构化字段 | 影响后台字段可信度判定与 `backfill`「不覆盖已验证字段」的判定 |
| D-04 | P1 | `utils.ts:74-80`；`phenom.ts:55-64`；`jobs-feed.ts:660-672` | 工作方式由 location 文本 + 整篇 JD 反推，且 `remote|hybrid|on-site` 无否定处理 | `[run]` `This role is not remote`→`Remote`、`No remote work`→`Remote`、`New York Office`→`On-site` | 加否定窗口（`not remote`/`no remote`/`remote work is not`），JD 反推只在带 `hybrid|remote|on-site` 的独立句子内，且要求 `jd-cleaner` 的 `hasConflictingWorkplaceModes` 通过 | 工作方式 43.65% `[doc]` 中反推部分全部受影响；单条修复成本低 |
| D-05 | P1 | `utils.ts:62-72`；`jobs-feed.ts:574`；`job-location.ts:228-242` | 多地点先被 join 成 `"A, B, C, D"` 单串，再靠「逗号段数是否为偶数」猜配对；奇数段直接当单一地点；`region` 列 100 字符截断 | `[run]` `["Austin, TX","Denver, CO","Remote"]` → 单串；`[live]` Ashby 19/30 为多地点，`location[0]` 已含 4+ 逗号 | 连接器保留 `string[]`（`ConnectorJob.location` 本来就是数组），标准化层落数组列或 `|` 分隔的稳定编码，展示层再格式化 | Ashby 63% 岗位多地点；会同时改善地区过滤准确率 |
| D-06 | P1 | `lever.ts:41-46` | 只读 `categories.location`/`raw.locations`/`workplaceLocations`，**忽略 `categories.allLocations`**（Lever 官方多地点字段） | `[live]` Lever 响应含 `categories.allLocations:["Singapore, Singapore"]`，连接器未使用 | 把 `categories.allLocations` 加入 `normalizeLocations` 输入 | Lever board 多地点岗位（本次样本 0/30，全库未知） |
| D-07 | P1 | `greenhouse.ts:45-50`；`greenhouse.ts:96` | `location` 只取 `location.name`（常只有城市名），`offices[].location` 也常无国家，join 后无法判地区 | `[live]` `location[0]='Gurugram'`、`'Dublin'`、`'APAC'`、`'Global'`、`'Multiple Offices, Batesville, ...'` | 保留 `location.name` + `offices[].location` 原始结构，地区判定回落到 `offices` 里任一命中目标国家 | 与 D-01 叠加，是 KKR 30 条样本里 3 条被误丢的直接原因 |
| D-08 | P1 | `utils.ts:403-410`（`extractSalary`） | 只要文本里有币种 + 任意 2–7 位数字，就整段当薪资 | `[run]` `Compensation: competitive; $50 monthly wellness stipend`、`USD 2,500 referral bonus after 90 days`、`401k match up to 5%, $1000 training budget` 全部被接受 | 复用 `salary-parse.ts` 的 `parseSalaryRangeDetailed` 做准入（要求 range 或明确 period），拒绝 bonus/stipend/referral 上下文 | 薪资 14.16% `[doc]`；本机样本 14/30 有薪资，其中错值比例需 DB 抽样（§6 Q2） |
| D-09 | P1 | `utils.ts:89`；`jobs-feed.ts:574`；`sync.ts:75`；`backfill-connector-fields.ts:71` | 「未知」与「缺失」压成同一类且写法不一（`未知` / `unknown` / 空），下游靠字符串比较兜 | `[run]` 连接器 `Temporary`→`未知`；`normalizeFeedItem` 的 location 缺失→`unknown`；两处 `!== '未知'` 判断 | 标准化层统一为 `null`（缺失）与显式 `unknown`（源里写了未知）两种，`field_evidence` 里存原文 | 影响所有「覆盖率」统计口径与 `backfill` 的「缺失才补」判定 |
| D-10 | P2 | `job-deadline.ts:133-140` | 斜杠日期一律按 MM/DD 解释 | `[run]` `05/12/2026`→`2026-05-12`（UK 源应为 12-05）；`31/12/2026`→`null`（正确拒绝） | 按 source 的 locale 或 `date_posted` 推断；无法确定时拒绝 | 截止日期 0.20% `[doc]`，绝对量小；但错值风险是 P0 性质，只因量太小降级 |
| D-11 | P2 | `utils.ts:490-499` | Greenhouse `embed/job_app?for=&token=` 形态被判无效，整条岗位丢 | `[run]` `validConnectorUrl(...)` 返回 `false` | 增加 `token` 作为 job id 来源分支 | 仅影响使用 embed 链接的 board；本次 3 个 board 0 命中 `[live]` |
| D-12 | P2 | `ashby.ts:33,36`；`utils.ts:500` | `sourceUrl` 回落到 board 根 URL 时路径只有 1 段 → 全 board 岗位判无效并静默丢弃 | `[run]` `https://jobs.ashbyhq.com/acme` → `false`；`fetch.ts:360` 只统计 `dropped` 数量，不区分原因 | `dropped` 分原因计数（无 URL / URL 无效 / 无 title / 无 id），board 级 fallback 时直接报错 | 静默丢整板的风险（当前 3 个 board 未触发） |
| D-13 | P2 | `utils.ts:238-239, 368-374` | 「无经验」只认 `no|without (prior )?experience`；`no prior work experience necessary` 不认；`no experience` 产出 `min=0,max=0`，展示成「0-0 年」 | `[run]` 前者 `null`，后者 `{min:0,max:0}` | 扩充否定式；`max=0` 时按 `min=0,max=null` 存，UI 显示「不限」 | 经验 52.78% `[doc]`；0 值行数需 SQL（§6 Q3） |
| D-14 | P2 | `oracle-hcm.ts:84-85` | Oracle HCM 连接器 `status` 恒为 `open`，不看 `ExternalPostedEndDate` | `[code]` | 用 `PostingEndDate` 与详情存在性判 closed（只标状态，不改生命周期，符合 runbook） | Oracle board 全量 |
| D-15 | P2 | `backfill-connector-fields.ts:98-102` | `canBackfill` 只在「现有值缺失或未验证」时覆盖；而连接器 lane 的值在 `normalizeFeedItem` 里已被标 `verified`，因此**错误的官方值永远无法被更准的官方详情修正** | `[code]` `jobs-feed.ts:703-721` + `backfill:52-65` | 允许「同源但更强证据」升级（`official_payload` → 详情页 `official_detail_page`），或加 `--force-field` 白名单 | 影响所有字段修复型回填 |
| D-16 | P2 | `scripts/audit-job-fields.ts:18-25, 44-55` | 统计口径把 `未知` 当作「有值」、把 `experience_min_years=0` 当作「有经验」，审计数字系统性偏高 | `[code]` | `not(field,'is',null)` 之后再排除 `未知`/`unknown`；经验分 `>0` / `=0` 两桶 | 影响所有后续「覆盖率提升了多少」的验收口径 |
| D-17 | P2 | `job-llm-promotion.ts:200-248` | `jd-llm-v2` 默认 `replaceSections=true`，LLM 的 sections/skills **替换**确定性解析结果；列级仍是 additive | `[code]`+`[run]` `test-job-llm-promotion` 用例「jd-llm-v2 replaces noisy parser sections」 | 保持列级不覆盖（已实现）；段落替换应记录前值（`sections_prev`）或要求 LLM 段落数不少于解析器 | 影响有 `requirements_structured` 的行；不会污染 `salary/deadline/sponsorship`（明确 out of scope） |

### 3.1 关于「LLM 是否覆盖 official 值」的明确结论

`[code]` `PROMOTABLE_COLUMNS = ['workplace_type','experience_min_years']`（`job-llm-promotion.ts:67`），
且两者都在 `hasColumn(columns.x) === true` 时 `skipped: 'column_present'`（同文件 252、271）。
`experience_min_years=0` 也被视为有值（`hasColumn` 对数字用 `Number.isFinite`），所以「无经验」不会被 LLM 提升成有经验。
`salary_range`、`valid_through`、`sponsorship`、`is_active` 被注释明确排除（`:10-13`）。
→ **不存在 LLM 覆盖官方 ATS 结构化值的路径**；存在的是 `requirements_structured.sections/skills` 的替换（D-17）。

## 4. 准确度问题（值错了，不只是缺）

| 现象 | 输入 | 实际输出 | 应为 | 证据 |
|---|---|---|---|---|
| 否定式被判成 Remote | `This role is not remote` | `Remote` | 非 Remote（或 null） | `[run]` |
| 同上 | `No remote work` | `Remote` | 非 Remote | `[run]` |
| 城市名含 Office 被判 On-site | `New York Office` | `On-site` | 城市 | `[run]` |
| 兼职被判社招 | `Part-time` | `社招` | 兼职/合同 | `[run]` |
| 原始英文入库为分类 | `Contract` / `Temporary` | `employment_category='Contract'` | `未知` 或 `合同` | `[run]` |
| 连接器分类被覆盖 | 连接器 `实习`（来自 JD「summer internship」） | 进 DB 后按标题重算 → `未知`/`社招` | 保留连接器值 | `[run]` |
| 非薪资金额被当薪资 | `USD 2,500 referral bonus` | `salary_range` 整段 | `null` | `[run]` |
| 同上 | `$50 monthly wellness stipend` | `salary_range` 整段 | `null` | `[run]` |
| 斜杠日期月日互换 | `05/12/2026`（UK 语义） | `2026-05-12` | `2026-12-05` 或拒绝 | `[run]` |
| 美国岗位被丢 | `Multiple Offices, Batesville, Des Moines, Hartford` | 整条丢弃 | 保留（US） | `[live]`|

`[run]` 判为**正确**的行为（避免后续误改）：
- `0-2 years` → `{min:0,max:2}`；`2-4 years` → `{2,4}`；`6+ years` → `{6,null}`；`degree + 3 years` → `{3,null}`；
  `18-24 months … internal transfer` → `null`；`our product has 3 years` → `null`；
  `we have more than 30 years of investing experience` → `null`；`experience with Python` → `null`；
  `Advanced degree` → `null`；`10,000 hours` → `null`；`entry-level` → `{0,1}`。
- `extractSalaryFromDescription` 对「营收 + 薪资同段」只取薪资段并丢弃 revenue 上下文 → `null`（正确拒绝整串）。
- `salary-parse`: `€2.500 - €3.000 per month` → `period='month'`、`annualMin=30000`（正确）；无 period 的小额默认拒绝（`unstated_period`）。

## 5. 已查无问题（避免重复审计）

- `[run]` `test-job-connectors`（greenhouse/ashby/lever/phenom/oracle 各 20 条夹具全通过）、
  `test-job-location`、`test-job-employment-kind`、`test-job-deadline`、`test-job-jd-cleaner`、
  `test-job-llm-extraction`（20 PASS）、`test-job-llm-promotion`（17 PASS）、
  `test-job-standard-fields`、`test-job-detail-payload` 全部 `exit=0`。
- `[live]` `validConnectorUrl` 未误杀标准 URL：`boards.greenhouse.io/{b}/jobs/{id}`、
  `job-boards.greenhouse.io/...`、自定义域名 `?gh_jid=`、带 tracking 参数、`jobs.ashbyhq.com/{b}/{id}`、
  `jobs.lever.co/{b}/{id}` 及其 `/apply` 后缀全部 `true`。
- `[run]` `normalizeLocations` 对「完整 label + 城市碎片」去重正确（Phenom `location` 优先、`Boston, United States` 不重复）。
- `[code]` 连接器写入默认 dry-run（`JOBS_CONNECTOR_WRITE_ENABLED` 双闸门，`sync.ts:144-147`）；
  回填必须 `--limit` 才能写（`backfill-connector-fields.ts:184-189`）；`applyField` 不触碰 `is_active`。
- `[code]` `parseExperience` 有 `MAX_STORED_EXPERIENCE_YEARS=999.9` 与 intern 标题护栏（`utils.ts:382-395`），
  不会因上游脏值让整页 upsert 失败。
- `[code]` LLM 提升列级只增不改、`isPromotableWrite` 白名单守卫（`job-llm-promotion.ts:350-357`）。

## 6. 局限与未验证（含量化待办）

1. 本次**未连数据库**，所有「影响多少岗位」只能给抽样比例或口径，不能给全库计数。要量化请跑只读 SQL
   （目标环境须先确认 project ref，本报告不代为执行）：
   - **Q1**（D-02 枚举污染）：`select employment_category, count(*) from jobs_v3 where source_system='collector_feed' and is_active group by 1 order by 2 desc;`
     预期出现 `Temporary`/`Contract`/`Part-time`/`FullTime` 等非 `实习/校招/社招/未知` 值。
   - **Q2**（D-08 薪资误值）：`select count(*) from jobs_v3 where is_active and salary_range ~* '(bonus|stipend|referral|401k)' and source_system='collector_feed';`
   - **Q3**（D-13 经验 0 值）：`select count(*) filter (where experience_min_years=0 and coalesce(experience_max_years,-1)<=0) as zero_zero from jobs_v3 where is_active;`
   - **Q4**（D-01 误丢量）：上游 feed 中 `region='unknown'` 或地点为 `未注明` 的在招岗位数，与本站同 company 的在招数差值。
2. `[live]` 三个 board 的 `deadline` 全为 0、Lever `experience` 全为 0。**不能**据此判断「源里没有」——
   Lever 的 `descriptionPlain` 确实有 1228 字符正文（`[live]` 已确认），只是本次样本 JD 未写年限；
   需要按 source 分层抽样才能下结论。
3. 本次只跑了 3 个 board（greenhouse `stage`、ashby `linear`、lever `palantir`），**未覆盖 Phenom / Oracle HCM 的线上响应**，
   这两个 vendor 的结论全部来自 `[code]` 与既有 fixture。
4. `deploy/collector/connectors.py`（上游 254KB，30 个类）不在本报告范围；本站只用其 feed 输出。
   因此「上游已经丢掉的字段」无法从本站侧发现，需 A 组报告交叉。
5. 未验证 `jobs_v3.region` 的真实列长与 `employment_category` 的 CHECK 约束（`[doc]` 未记录）；D-02/D-05 的实际写入失败风险需一次 DDL 只读查询确认。

## 7. 测试执行结果

本机环境：Node `v24.20.0`，Windows PowerShell 7，`node_modules/tsx` 直接调用（`pnpm` 在受限沙箱下启动子进程被
EPERM 拦截，改用 `node node_modules/tsx/dist/cli.mjs <script>` 等价执行）。**只跑测试，未改任何被测文件。**

### 7.1 仓库既有测试（全部 PASS）

| 命令 | 结果 |
|---|---|
| `node node_modules/tsx/dist/cli.mjs scripts/test-job-connectors.ts` | `exit=0`，`job connector tests passed`（greenhouse/ashby/lever/phenom/oracle_hcm 各 20/20 夹具） |
| `... scripts/test-job-location.ts` | `exit=0`，`job location & display consistency tests passed` |
| `... scripts/test-job-employment-kind.ts` | `exit=0`，`job employment-kind tests passed` |
| `... scripts/test-job-deadline.ts` | `exit=0`，`job deadline tests passed` |
| `... scripts/test-job-jd-cleaner.ts` | `exit=0`，`all assertions passed` |
| `... scripts/test-job-llm-extraction.ts` | `exit=0`，`20 PASS, 0 FAIL` |
| `... scripts/test-job-llm-promotion.ts` | `exit=0`，`17 PASS, 0 FAIL`（含「jd-llm-v2 替换解析器 sections」用例，见 D-17） |
| `... scripts/test-job-standard-fields.ts` | `exit=0`，`job standard fields tests passed` |
| `... scripts/test-job-detail-payload.ts` | `exit=0`，`job-detail-payload/verify tests passed` |
| `... scripts/test-jobs-feed-location.ts` | **默认环境 `exit=1`**：`AssertionError: undefined !== 'Hybrid, New York, NY, New York, New York, United States'`（`scripts/test-jobs-feed-location.ts:29-37`）。加 `JOBS_FEED_ALLOW_LEGACY=true` 后 `exit=0` |

> 说明：仓库里**没有** `test-salary-parse.ts` / `test-job-requirements-structure.ts`（brief 中点名的这两个文件不存在）。
> 薪资与 requirements 的覆盖只在 `test-job-standard-fields` / `test-job-llm-*` 里间接触及。
> 缺口：`extractSalary`（`utils.ts:403`）**无任何测试**，D-08 属于纯无覆盖区。
>
> **既有测试红灯（与本次审计改动无关，本轮未改任何文件）**：`test-jobs-feed-location.ts` 的前几条用例
> 构造 `normalizeFeedItem` 时不带 `source_key`，而 `atsOnlyFeed()`（`jobs-feed.ts:44-46`）在
> `JOBS_FEED_V2_ENABLED !== 'false'` 且未允许 legacy 时要求 `source_key` 非空，因此整条返回 `null`。
> 即：**该测试文件是否变绿取决于环境变量，默认配置下是红的**。`[run]` 已双向验证（有/无
> `JOBS_FEED_ALLOW_LEGACY=true`）。这同时说明 D-01 同类「静默返回 null」的路径缺乏原因计数，
> 测试与线上都只能看到「少了一条」。

### 7.2 临时验证脚本（`tmp/`，已删除）

1. `tmp/audit-d-ts-probe.ts` —— 离线逐条验证 `parseExperience` / `normalizeEmploymentCategory` /
   `normalizeLocations` / `normalizeWorkplace` / `validConnectorUrl` / `extractSalary` /
   `parseJobDeadline` / `parseSalaryRangeDetailed` / 连接器 → `normalizeFeedItem` 的字段存活。
   关键输出见 §0、§4。
2. `tmp/audit-d-ts-region.ts` —— 验证地区过滤器对「地点未知」输入的行为：
   `未注明`/`unknown`/`null` → `kept=false`；`isTargetRegion('','')=false`；`Contract` 入库为 `Contract`。
3. `tmp/audit-d-ts-live.ts` —— 线上小样本（UA `Liorvix collector audit`，请求间隔 ≥1.2 s，每 vendor 1 board）：
   `[live]` greenhouse `stage` 124 条、ashby `linear` 30 条、lever `palantir` 309 条，解析丢 0，结果见 §2 表。
4. `tmp/audit-d-ts-live2.ts` —— 复核被丢岗位的原始 `location` 与 Lever payload 结构（确认
   `categories.allLocations` 未被使用、`descriptionPlain` 非空）。

### 7.3 修一条规则需要同步改的测试（避免被锁死）

| 修复 | 会被哪个测试锁死 | 需要改的断言 |
|---|---|---|
| D-01 地点缺失不再丢岗位 | `test-job-location`、`test-jobs-feed-location`（若存在 `test-jobs-feed-location`）、`test-job-connectors` 的 `region/drop` 断言 | 新增「`未注明`/空地点 → 保留 + region=null」用例，替换现有「被过滤」期望 |
| D-02 `employment_category` 优先取连接器值 | `test-job-employment-kind`、`test-job-connectors`（`expected.category`） | 现夹具把 `Contract/Temporary → 未知` 写死；改成 `合同` 或 `未知`，并补「连接器值不被覆盖」用例 |
| D-04 工作方式否定式 | `test-job-connectors`（`expected.workplace`）、`test-job-standard-fields` | 补 `not remote`/`no remote` 用例；Phenom 详情用例需把 workplace 证据来源从 `official_description` 改为 `official_payload` |
| D-08 `extractSalary` 收紧 | `test-job-standard-fields`（薪资样例） | 现无 `extractSalary` 直测，需新增「bonus/stipend 不得入库」负例 |
| D-10 斜杠日期 | `test-job-deadline` | 现有 `MM/DD` 期望需按 locale 分支化 |
| D-05 多地点改为数组 | `test-job-location`（`parseJobLocations` 偶数配对启发式）、`test-jobs-feed-location` | 偶数段配对用例要改为「结构化输入优先，启发式仅兜底」 |
| 任何涉及 `normalizeFeedItem` 的用例 | `test-jobs-feed-location`（默认环境已红） | 先修环境耦合：用例构造时补 `source_key`，或在测试入口显式设 `JOBS_FEED_ALLOW_LEGACY`；否则修改后的真实回归会被这条噪音掩盖 |
