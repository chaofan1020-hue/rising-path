# C 组：Workday 与大厂官网采集器 审计（2026-12-14）

> 范围：`deploy/collector/connectors.py` 的 `WorkdayConnector`(L2579)、`AmazonJobsConnector`(L3049)、
> `GoogleCareersConnector`(L3358)、`MicrosoftCareersConnector`(L3512)、`AppleCareersConnector`(L3675)、
> `MetaCareersConnector`(L3907)、`AccentureConnector`(L4080)、`IBMCareersConnector`(L4886)，
> 以及限流补丁 `deploy/workday-429/`。
> 只读审计：未改源码、未写库、未执行 `deploy/workday-429/` 下任何脚本（仅阅读）。
> 证据类型标注：`code` = 读源码；`live` = 2026-12-14 线上真实响应（UA `Liorvix collector audit`）；
> `doc` = 既有文档；`infer` = 仅代码推理、未触发。

## 0. 结论摘要

1. **Workday 详情里最值钱的结构化字段，采集器一个都没写进标准列**：线上两租户实测
   `remoteType`（`Flex`/`Remote`）、`timeType`（`Full Time`）、`startDate`（`2026-12-11`，绝对日期）
   都真实存在（`live`），但 `WorkdayConnector.raw_job` / `fetch_detail` 只取 title/location/department/
   jobDescription（`code` `connectors.py:2718-2764`），其余原样留在 `raw_payload`。下游
   `services.py:764-770` 的别名表也**不含** `timeType`、`endDate`、`payRange`，且把 `remoteType`
   映射到 `remote_type` 而不是展示/筛选用 `workplace_type`。→ Workday（54 个租户、量最大的企业源）
   的「工作方式 / 雇佣类型 / 截止日期 / 薪资」四项基本为 0 覆盖，不是源里没有。
2. **Workday 的岗位主键在多数租户上是「标题+城市」拼出来的 URL 路径**：两个实测租户的列表项都
   没有 `jobPostingId`（`live`：列表项键只有 `bulletFields/externalPath/locationsText/postedOn/
   remoteType/title`），`raw_job` 于是回落 `externalPath` 当外部 ID（`code` L2719-2720）。标题一改
   （Workday 的 `externalPath` 含标题 slug）就是一条新岗位，产生重复行而不是更新。稳定 requisition
   号就在 `bulletFields[0]`（实测 `JR-0112460` / `P751869`），未被使用。
3. **`postedOn` 是相对时间（实测 `Posted 2 Days Ago`），绝对日期 `startDate` 反而被丢掉**。
   下游 `src/lib/jobs-feed.ts:249-296` 把相对串换算成「抓取时刻 −N 天」，`Posted 30+ Days Ago`
   被钳到恰好 30 天（`code` L279-283）。结果：Workday 岗位的 `posted_at` 永远停在 2–30 天前，
   老岗位不会自然变老。
4. **大厂里 Apple / IBM / Amazon 相对完整，Google / Meta / Microsoft / Accenture 各有明确缺口**：
   Apple 有绝对 `postDateInGMT`（`live`）且 US+CA 全量对账；IBM 的 `field_keyword_17=Hybrid`
   已经映射到 `workplaceType`（`code` L4949）但 `expiredate` 是 `effectivedate+4 年`的占位
   （`live`：2026-09-18 → 2030-09-18）；Meta 列表快照只有
   `id/title/locations/teams/sub_teams`（`live`，1421 条），无日期、无薪资、无雇佣类型；
   Google `ds:1` 的 row[12..14] 还有未被提取的 `[unix_ts, 整数]` 三元组（疑似薪酬/统计槽位，
   语义未验证，不猜值）；Microsoft 首请求即 429（`live`）。
5. **限流补丁本身工作方式正确（前门域 + 全局 1 req/s + 429 全局 1h 冷却），但代价被低估**：
   `prod_workday_pacing.py:123-133,161-193` 用一个 Redis 槽把**所有** Workday 请求串成 1 次/秒，
   任意一个租户 429 就把**全局**冷却键写 1 小时；而 `fetch` 是「全有或全无」——429 抛出
   `WorkdayCooldown` 时整个 board 一条都不落库（`code` L2819 只捕获 `httpx.HTTPError/ValueError`）。
   `preflight_all_workday.md` 显示 54 租户里约 45 个在 jobs 域返回 429（`doc`），说明这不是边缘情况。

## 1. 采集器清单与入口

| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
|---|---|---|---|---|---|
| Workday | `connectors.py:2579` | POST `{pod}.myworkdaysite.com/wday/cxs/{tenant}/{site}/jobs`（或 `{tenant}.{pod}.myworkdayjobs.com/...`）→ GET 同前缀 + `externalPath` | 是，但有 2000/页上限与分区逻辑（见 §3 C-05/C-06） | 是，`fetch_detail` L2739；仅在 `workday_is_paused()==False` 时纳入修复队列（`services.py:1632-1635`） | 每页硬上限 20（L2773）；limit>20 官方回 400 |
| Amazon | `connectors.py:3049` | GET `amazon.jobs/en/search.json`（offset + `hits`） | 分国家 × 品类分区，10k 上限，`__capped` 标记（L3264-3312） | 否（列表已带 `description_short`，详情靠通用链接修复） | 本轮 `live` 被 TLS 拦（SSL EOF），只有 HTML 页可访问 |
| Google | `connectors.py:3358` | GET `google.com/about/careers/applications/jobs/results/?page=N`，解析 `AF_initDataCallback ds:1` | 是，`total` 槽位 2785、页 20 条（`live`） | 否（列表 row[10] 已是 1.4–2.1KB 正文） | 响应 1.4MB，>1MB 默认安全上限的特例 |
| Microsoft | `connectors.py:3512` | GET `apply.careers.microsoft.com/api/pcsx/search` → `position_details` | 是（`count` + `start`） | 是，`fetch_detail` L3549 | 本轮首请求 429（`live`） |
| Apple | `connectors.py:3675` | POST `jobs.apple.com/api/v1/search` → `api/v1/jobDetails/{id}` | 是，逐 location 对账 `totalRecords`（L3857-3875） | 是，`fetch_detail` L3747（拼接 description/responsibilities/qualifications/teamNames） | 范围仅 US + CA（L3685），其余地区不采 |
| Meta | `connectors.py:3907` | GET 落地页取 LSD → POST `metacareers.com/graphql`（`all_jobs` 一次返回） | 无分页，1421 条全量（`live`） | 否内置；靠 `DETAIL_PAGE_SOURCES` 的通用 HTML 详情（`services.py:1451`） | 列表项字段极少（§2） |
| IBM | `connectors.py:4886` | GET `www-api.ibm.com/.../appid/careers/responseFormat/json`（`fr`/`nr`） | 是（5122 总数，`live`） | 否（`description` 已在列表里） | Avature HTML 被 WAF 202，JSON 是官方源 |
| Accenture | `connectors.py:4080` | POST `accenture.com/api/accenture/elastic/findjobs`（`startIndex`/`maxResultSize`） | 是（`totalHits.total=1116`，`overMaxHits=False`，`live`） | 否（列表带 `jobDescription` 全文） | 按国家站分片，`{0}` 模板替换成 `us-en` |

## 2. 字段覆盖矩阵

### 2.1 Workday（实测租户）

线上样本：`workday/Workday`（wd5.myworkdaysite.com，`total=364`）与
`zillow/Zillow_Group_External`（`total=219`）。各取 2 页列表 + 1 个详情，间隔 ≥1.2s，未触发 429。

| 源字段（详情 `jobPostingInfo`） | 源里有? | 采集器提取? | 落到哪 | 备注/证据 |
|---|---|---|---|---|
| `title` / `jobPostingId` | 是 | 是（title 覆盖详情 title） | `RawJob.title` → `Job.title` | `live` 两租户均返回 |
| `location` / `jobRequisitionLocation` | 是 | 是（`locationsText`/`location`/URL path 二级回落） | `RawJob.location` → `Job.location` | `raw_job` L2725-2731；URL path 兜底是官方 `/job/<city>/` 段 |
| `remoteType` | **是**（`Flex`、`Remote`） | **否** | 仅 `payload`（列表 payload 里也是原样） | 采集器不读；`services.py:766` 只映射 `remote_type`，展示/筛选用 `workplace_type`（L765） |
| `timeType` | **是**（`Full Time`/`Full time`） | **否** | 仅 `payload` | `services.py:764` 的 `employment_type` 别名表无 `timeType` |
| `startDate` | **是**（`2026-12-11`，绝对日期） | **否** | 仅 `payload` | 可替代 `postedOn` 做 `posted_at`，未用 |
| `endDate` | 实测两租户无此键 | 否（即便有也不读） | — | 代码里没有任何 `endDate` 分支；`valid_through` 别名（`services.py:772`）也不含它 |
| `postedOn` | 是（相对，`Posted 2 Days Ago`） | 间接：留在 payload，由本站 `parseFeedPostedAt` 换算 | `payload.postedOn`（非 `date_posted` 标准键） | 换算带来 ±1 天误差与 30 天钳制（§4） |
| `jobRequisitionId` / `jobReqId` | `jobReqId` 有 | **否** | 仅 `payload` | 稳定 requisition 号；列表侧对应 `bulletFields[0]` |
| `additionalLocations` | 实测两租户无 | 否（有也不读） | — | `raw_job` 只认单值 `locationsText` |
| `jobDescription` | 是（实测 9835 / 10006 字符） | 是（全文） | `RawJob.description` → `Job.description` | 无截断；`detail_status="fetched"`（L2757）属受信详情 |
| `payRate` / `payRange` / `compensation` | 实测两租户无 | 否（有也不读） | — | 加州/科罗拉多等租户常见，需另测；代码侧无任何薪资键 |
| `country` | 是（`{descriptor:'United States of America'}`） | 否 | — | 由 `Job.location` 末段 `infer_country` 兜底（`services.py:118-122`） |

**结论**：Workday 源的结构化字段丰富度远高于采集器覆盖面；缺口集中在
「工作方式、雇佣类型、绝对 posted 日期、截止日期、薪资、requisition 主键」六项（全部 `code`+`live` 双证据）。

### 2.2 大厂官网

| vendor | title | location | workplace | employment_type | experience | salary | deadline | posted_at | JD 全文 |
|---|---|---|---|---|---|---|---|---|---|
| Amazon | 有/提 | `locations` 数组→`; ` 拼接；优先单值 `location`（提） | 字段 `is_remote` 存在但未映射 | `job_schedule_type`→`employment_type`（提） | 文本内（未结构化） | 部分岗 `pay_range`，**未提** | 无 | `posted_date`→`date_posted`（提） | `description`/`description_short`，详情靠修复 |
| Google | 有/提 | row[9] 多值 `; ` 拼接（提）；row[18]/row[15] 的附加地点提示**未提** | 无显式字段 | 无显式字段 | row[4] qualifications 原文（提，不结构化年限） | row[12..14] 有未命名数值三元组，**未提且语义未验证** | 无 | 未见标准 posted 字段（row[12] 的 ts 疑似） | row[10] 1.4–2.1KB + responsibilities/qualifications（提） |
| Microsoft | 有/提 | `locations`+`standardizedLocations` `; ` 拼接（提） | 无 | 列表 `positions` 自带键（`dict(position)` 透传，别名命中与否取决于键名） | 正文 | 未见 | 未见 | `postedTs`（若存在则随 payload 透传，未验证） | 详情 `jobDescription`（提，L3561-3564） |
| Apple | 有/提 | 全部 `locations` 拼接 `city, state, country`（提） | 无（`homeOffice` 存在未用） | `type` 只存 `apple_job_type`（实测 `PIPE`，非雇佣类型）；`standardWeeklyHours` 未用 | 正文 | 详情可能有，**未提** | 无 | `postDateInGMT`（绝对 ISO）→`date_posted`（提） | `jobSummary`→详情四段拼接（提，截断风险见 C-11） |
| Meta | 有/提 | `locations` 多值 `; ` 拼接（提） | 无 | 无 | 正文 | 部分州有，**列表无、详情未结构化提取** | 无 | 无 | 列表 `description=None`（L3980），靠通用 HTML 详情 |
| IBM | 有/提 | `field_keyword_19` 单值（提） | `field_keyword_17`→`workplaceType`（提，L4949） | `field_keyword_18` 是职级（`Professional`），非雇佣类型 | 正文 | 未见 | `expiredate` = 占位值，代码注释明确不采（L4894） | `dcdate`/`effectivedate`→`PostedDate`（提） | `description`（列表内，长度待核） |
| Accenture | 有/提 | `location` 数组 ` \| ` 拼接 + 国家追加（提） | `remoteType` 在 payload 里但**未映射到 workplace_type** | `employeeType`/`jobTypeDescription`/`jobScheduleDescription` **未提** | `yearsOfExperience` **未提** | 未见 | 无 | `postedDateText`/`updateDate` **未提** | `jobDescription` 全文（提） |

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| C-01 | P0 | `connectors.py:2718-2736,2756-2764` | Workday 详情 `remoteType` 未写入 `workplace_type`；下游只能从地点文本猜，`Flex`/`Hybrid` 角色落成 Onsite | `live`：workday 租户 `remoteType=Flex` + `location=USA, IL, Chicago`；`code`：`raw_job`/`fetch_detail` 无 workplace 分支；对照 Oracle `L1264`、Phenom `L4458` 均显式写 `payload["workplace_type"]` | 详情/列表有 `remoteType` 时写 `workplace_type`，并保留 `remote_type=remoteType` 原文 | 54 租户全量；工作方式当前 43.65% 覆盖率里 Workday 贡献接近 0（`doc` job-field-coverage-report） |
| C-02 | P0 | `connectors.py:2719-2720` | 无 `jobPostingId` 的租户用 `externalPath` 当外部 ID；标题变→路径变→变成新岗位（重复而非更新），旧记录可能被当关闭 | `live`：两租户列表页 `jobPostingId: null`，键集含 `externalPath`/`bulletFields`；`code` L2719 | 用 `bulletFields[0]`（实测 `JR-0112460`、`P751869`）或详情 `jobReqId` 作外部 ID，`externalPath` 只作 URL | 消重 + 生命周期稳定；Workday 是最大源，重复行会污染 open_jobs 与收藏/投递引用 |
| C-03 | P1 | `connectors.py:2724-2725`；`src/lib/jobs-feed.ts:276-296` | `postedOn` 相对时间被换算成「抓取时刻 −N 天」，`Posted 30+ Days Ago` 被钳为恰好 30 天；同一岗位每次同步都会漂移 | `live`：`postedOn="Posted 2 Days Ago"`；`code` L279-283 `Math.min(...,3650)` + 相对基准 `now`；`doc` job-company-field-execution-log:1737 记录了同一换算 | 优先用绝对 `startDate`；无法拿到绝对日期时保留相对串并标注「相对」，不写 `posted_at` | 上架时间准确度；影响「最新岗位」排序与新老判断 |
| C-04 | P1 | `connectors.py:2744-2750` | 详情重试的退避是死代码：`break` 之后才是 `await asyncio.sleep(...)`，重试实际是立刻重发（默认 3 次） | `code` L2748-2750 缩进：`break` 在同一 `if` 分支内、`sleep` 永不执行 | 把 `sleep` 移到 `break` 之前 | 429/5xx 时把瞬时压力放大 3 倍；与 C-05 叠加易触发全局冷却 |
| C-05 | P1 | `deploy/workday-429/prod_workday_pacing.py:161-193`；`connectors.py:2819-2824` | 任意租户 429 → 写全局冷却键 1 小时；`fetch_page` 只捕获 `httpx.HTTPError/ValueError`，`WorkdayCooldown` 直接冒泡 → 整个 board 全有或全无 | `code` L189-192 + L2819；`doc` preflight 54 租户中约 45 个 jobs 域 429 | 把 `WorkdayCooldown` 当「本 board 推迟」处理并保留已抓到的页；冷却键按 tenant 分片 | 一次 429 目前能让全部 Workday 停摆 1 小时，且该轮零产出 |
| C-06 | P1 | `prod_workday_pacing.py:17,123-133,166-171` | 全局单槽 1 req/s（`REQUEST_INTERVAL_MS=1000`），与 `listing_concurrency=4` 形成排队；54 租户 × 平均页数 + 详情修复，单轮时长以小时计 | `code` | 按租户分钟级令牌桶替代全局串行；详情与列表分池 | Workday 是量最大的源，吞吐直接决定「全量刷新」周期 |
| C-07 | P1 | `connectors.py:2724-2725`；`services.py:764` | `timeType`（`Full Time`）不进 `employment_type`；别名表只有 `EmploymentType/JobSchedule/WorkerType/JobType/employmentType` | `live`：`timeType="Full Time"`；`code` L764 | 加 `timeType` 别名或显式写 `payload["employment_type"]` | 雇佣类型筛选与卡片文案；Workday 岗位现在一律「未知」 |
| C-08 | P1 | `connectors.py:2724-2725`；`services.py:778` | Workday `endDate` 不进 `application_deadline`/`valid_through`；别名表无 `endDate` | `code` L772/778；实测两租户无该键（→ 覆盖面待测） | 先用多租户抽样确认哪些租户暴露 `endDate`，再按「官方字段 + 证据」接入 | 截止日期当前全库 0.20%（`doc`），Workday 是最可能补上的源 |
| C-09 | P1 | `connectors.py:4102-4129` | Accenture 的 `remoteType`/`employeeType`/`postedDateText`/`yearsOfExperience` 都在响应里，但 payload 之外没有标准键 | `live`：item 键含这些字段（`feedCity="Multiple Locations"`、`location` 4 城） | 复用 Workday 同款标准键映射 | 1116 条美国岗位的工作方式/雇佣类型/经验/上架时间 |
| C-10 | P1 | `connectors.py:3961-3982`；`services.py:1451` | Meta 列表只有 `id/title/locations/teams/sub_teams`，无日期/薪资/雇佣类型；`description=None` 依赖通用 HTML 详情，部分州的薪资区间在详情页且无结构化提取 | `live`：1421 条 `all_jobs`，item 键仅 5 个 | Meta GraphQL 有 job detail 查询；或详情页加薪资段解析 | Meta 岗位的薪资（CA/WA/NY/CO）与上架时间 |
| C-11 | P2 | `connectors.py:3690-3703,3713-3744` | Apple `location` 由所有 `locations` 拼接，`dict.fromkeys` 去重后仍可能超长，落库时 `_limit_text(...,500)`（`services.py:848`）静默截断；`isMultiLocation` 未用 | `code` L3690-3703 + `services.py:848`；`live` 首条为全国岗（`city=""`，只剩 `United States of America`） | 全国/多地点岗用官方 `isMultiLocation` 标注，地点列表限长时保留前 N + 计数 | 多地点岗位地点显示不全/误导 |
| C-12 | P2 | `connectors.py:3725-3729` | Apple 只把 `type` 存进 `apple_job_type`（实测 `PIPE`，是投递管道不是雇佣类型），`standardWeeklyHours`（20/40h，可判兼职）未用 | `live`：`type="PIPE"`、`standardWeeklyHours` 存在 | `standardWeeklyHours<40` 或官方字段给 part-time 标记 | 兼职岗被当全职 |
| C-13 | P2 | `connectors.py:2865` | `query_total is None` 分支里 `pages[offset - len(pages.get(offset, []))]` 在 offset 未入表时会 `KeyError`（`pages[offset]`） | `code`（未触发：实测两租户都有 `total`） | 改成 `pages.get(prev_offset)` 判空 | 少数不返回 `total` 的租户会整轮崩（`infer`） |
| C-14 | P2 | `connectors.py:3493` | Google `provider_cap` 用 `len(jobs) >= max_pages*page_size` 判上限，但同一轮里 `jobs` 是**去重后**的；重页场景会把「翻完了」误判成「被截断」 | `code` | 用 `len(raw_jobs)` 判上限 | 只影响 `source_complete` 标记，不影响取数 |
| C-15 | P2 | `connectors.py:3512-3671` | Microsoft 公共 API 对匿名爬虫首请求即 429（`live`），`fetch` 里 3 次重试间隔 0.5/1.0s，随后整 board 失败；无 `Retry-After` 处理 | `live`：`429` + body `Please try again later` | 读 `Retry-After`、加长退避、该 source 降频 | Microsoft 目前只能靠重试撞运气 |
| C-16 | P2 | `connectors.py:3260-3295` | Amazon `pay_range`（部分岗）未映射；国家分片上限 10k，超限只标 `__capped` 不补分片 | `code`；`live` 未取到（TLS 拦） | 加 `pay_range`→`compensation`；超额国家再按 `business_category`+地点细分 | Amazon 薪资字段与 >10k 的完整性 |

## 4. 准确度问题（值错了，不只是缺）

1. **`remoteType` 被地点覆盖成 Onsite**（C-01）。真实样本：`workday/Workday` 的
   `Regional Sales Director, Medium Enterprise - FSI`，详情 `remoteType=Flex`、
   `location="USA, IL, Chicago"`（`live`，2026-12-14 抓取）。`Flex` 是混合办公，但采集器不传
   `remoteType`，下游只能从 `USA, IL, Chicago` 推断 → 展示为 Onsite。同一租户另一样本
   `zillow/.../Sales Consultant, SMB, Dotloop` 的 `remoteType=Remote` 之所以碰巧正确，是因为
   地点文本恰好是 `Remote-USA`（可被文本规则识别），不是字段生效。
2. **`posted_at` 系统性偏移且不老化**（C-03）。`Posted 2 Days Ago` → `now-2d`；`Posted 30+ Days
   Ago` → `now-30d`（钳制）。真实样本 `live`：两租户首条都是 `Posted 2 Days Ago`，而官方
   `startDate=2026-12-11`（绝对）。当前实现每天重新换算，等于把「上架时间」当成「最近 30 天内」，
   老岗位永远显示 30 天前；这也是「按发布时间排序」把旧岗位顶到前面的机制性原因。
3. **Workday `external_job_id` 不稳定**（C-02）。`live`：`externalPath` 为
   `/job/USA-IL-Chicago/Regional-Sales-Director--Medium-Enterprise---FSI_JR-0112460`，
   其中标题段会随岗位改名变化；`JR-0112460` 才是稳定号却只在 `bulletFields`。后果是重复岗位 +
   旧的重复行随后被判「不再出现」→ 误关闭。
4. **IBM `expiredate` 是 +4 年占位**（已防住，仅记录）。`live`：
   `effectivedate=2026-09-18`、`expiredate=2030-09-18T00:00:00Z`，正好 +4 年；代码注释
   `connectors.py:4894` 明确「Do not treat expiredate as an application deadline」且未提取 → 正确。
   若后续有人「顺手补截止日期」，会立刻造出一批 2030 年的假截止日。
5. **Accenture `feedCity="Multiple Locations"` 与 `location` 数组并存**（`live`）。采集器取了
   `location` 数组（4 城，正确），没有落 `feedCity`，这是对的；但 4 城拼接 + 「, United States」
   再经 500 字符截断，多城岗位尾部城市会丢（C-11 同源问题）。
6. **Apple 全国岗只剩国家名**（`live`）：`locations=[{city:"", stateProvince:"", name:"United
   States", level:1}]` → 拼接结果 `United States of America`。不是「单城市」错误，而是把「全国/未定
   城市」显示成国家，配合卡片「地点」字段会像一条无城市岗位。

## 5. 已查无问题（避免重复审计）

- **Workday 分页取全**：`limit` 被硬钳到 20（L2773），`offset` 按 `total` 铺满；实测第 2 页正常
  返回 20 条。第 2 页响应里 `total` 回 0（`live`），但代码只在首页读 `total`（L2831）、
  后续页仅用 `page_total>0` 更新（L2847-2849），**不受影响**。
- **Workday 详情 URL 拼接**：`detail_api_url` 去掉尾部 `/jobs` 再拼 `externalPath`（L2677-2685），
  实测 `https://wd5.myworkdaysite.com/wday/cxs/workday/Workday/job/...` 返回 200，与列表同源。
- **Workday JD 全文**：详情 `jobDescription` 实测 9835/10006 字符，未截断；`detail_status="fetched"`
  属 `VERIFIED_DETAIL_STATUSES`（`services.py:415-420`），后续列表刷新不会把正文覆盖成摘要。
- **Workday 部门提取很保守**：`extract_department` 拒数字/URL/日期/地点（L2634-2675），实测
  `bulletFields=["JR-0112460"]` 被正确拒绝，没有把 requisition 号当部门。
- **Workday capped 叶子不标 complete**：`partition_cap` 命中但无法再分面时返回 `complete=False`
  （L2985-2989），不会因截断而关闭岗位。`preflight` 里 2000 上限租户（Abbott/Applied
  Materials/Hitachi/Leidos 等）走的就是这条保守路径。
- **Apple 分页对账**：`totalRecords=4796`（`live`），代码在每页后校验 `fetched>=reported`，
  不足直接 `raise`（L3857-3875），不静默少拿；空首页也显式报错（L3854）。
- **IBM `expiredate` 不采**、**IBM `field_keyword_17`→`workplaceType`**（`live`：`Hybrid`）已接通。
- **Accenture 完整性标记**：`overMaxHits=False` 且 `len(jobs)>=total` 才 `complete`（L4191-4211），
  实测 `totalHits={"total":1116,"overMaxHits":"False"}`，无静默截断。
- **Meta 快照完整性**：`all_jobs` 一次返回 1421 条且无分页参数，`source_complete=True` 与官方
  行为一致（L4066-4076）；GraphQL 无 `errors`（`live`）。
- **Google 大响应**：1.4MB 页面在受控 2MB 上限内解析成功（`live`），`ds:1` 20 行/页、
  `total=2785`，分页终止条件正确（L3472-3481）。

## 6. 局限与未验证

1. **Amazon 线上抽样失败**：`amazon.jobs/en/search.json` 对审计 UA 直接 TLS `UNEXPECTED_EOF`
   （两次尝试，均在同一握手阶段），HTML 页可访问（`live`）。故 Amazon 的
   `pay_range`/`posted_date`/`locations` 真实形态**未在本轮验证**，结论仅来自 `code`；
   `docs/job-company-field-connector-runbook.md:93` 也记录了 Amazon 因 404 比例过高暂停回填。
2. **Microsoft 只拿到 429**（`live`），`positions` 的实际键名（`employmentType`/`postedTs` 是否
   存在、是否 camelCase）未验证；§2.2 中 Microsoft 行按「透传 + 别名」推断，标为未验证。
3. **Workday 只测了 2 个租户**（`workday`、`zillow`，均 wd5），`endDate`/`additionalLocations`/
   `payRange` 的租户分布未知；C-08/C-01 的收益估算依赖「其他租户也暴露」这一假设，**未验证**。
   按简报约束（单租户 ≤2 页列表 + ≤3 详情）主动停止，未扩大抽样。
4. **上游 feed 的字段投影未在仓库内**：`app/structured_extract.py`、`app/models.py`、
   `app/workday_pacing.py`（仓库里只有 `deploy/workday-429/prod_workday_pacing.py` 参考实现）
   均不在本仓库副本中，因此「payload 键 → 上游 DB 列」的最后一跳只能按 `services.py` 的别名表
   与 `_FEED_STRUCTURED_FIELDS` 推断。若上游实际用别的模块投影，C-01/C-07 的「落列」结论需要
   以线上 `/api/jobs` 抽样复核（本轮无凭据，未做）。
5. **Google `ds:1` row[12..14] 的语义未验证**：4 条样本里都是 `[unix_ts, 整数]` 三元组
   （如 `[1796908110, 224000000]`、`[1797026793, 688000000]`），最小/最大值比在 1.22–5.3 之间，
   既像薪资区间也像统计计数。按「不猜字段值」约束，本文只记录「有未提取槽位」，**不给出薪资结论**。
6. 未读生产库、未调用上游 feed、未执行 `deploy/workday-429/` 下任何脚本；`preflight_all_workday.md`
   的 429 分布是 2026-11-19 的历史结论，本轮只做了 `doc` 引用。
