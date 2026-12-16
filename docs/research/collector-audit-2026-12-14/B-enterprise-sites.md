# B 组：企业招聘站采集器审计（2026-12-14）

> 范围：`deploy/collector/connectors.py` 中 14 个 HTML/私有 JSON 型企业站采集器；对照本站 Phase 2 解析器
> `src/lib/job-connectors/phenom.ts`、`oracle-hcm.ts`、`fetch.ts`。
> 证据类型标注：**code** = 读源码；**live** = 2026-12-14 线上真实响应；**replay** = 用线上真响应回放采集器自身代码逻辑；
> **db/doc** = 仓库文档。本轮只读，未改任何源码，未写库。

## 0. 结论摘要

1. **P0 值错误：Phenom 详情修复会把干净的地点改写成碎片串。** 采集器在 Phenom 详情页把
   `location / cityStateCountry / address / cityState / country / state / city` 七个字段全部拼进同一个字符串
   （`connectors.py:542-549`），再由 `services.py:1814` 按「更长者胜」覆盖 `job.location`。线上回放结果：
   BCG 一条岗位干净地点 `Bangkok, Bangkok, Thailand` 被改成
   `Bangkok, Bangkok, Thailand; Bangkok, Bangkok; Thailand; Bangkok`（**replay**）。
2. **P1 完整度：Phenom 列表只给约 300 字符摘要，全量 JD（实测 6.1–6.8 KB）只能靠异步 detail 修复补**，
   而该修复路径只回填 description / postedDate / location / department，**不取 `RemoteType`、`type`、
   `compensationRange`、`multi_location`、`targetHireDate`**（`connectors.py:536-560`，**code+live**）。
   Cisco/BCG 详情 JSON 里这 5 个字段都在（**live**）。
3. **P1 完整度：Oracle HCM 的 JD 与截止日期都取到了，但 6136 条岗位的 board 要 62 次列表请求/轮**，
   且详情修复是逐岗 1 请求、4 并发；`TotalJobsCount` 抖动时靠 `coverage_retry_passes` 重跑整轮
   （`connectors.py:1382-1445`，**code+live**）。JPM 实测 `TotalJobsCount=6136`、单页 100，
   Lazard 39 条一页取全（**live**）。
4. **P1 准确度：三个采集器完全不翻页或无详情通道。** `ICIMSConnector`（L3038）只发 1 个 GET、
   不翻页、不在 `DETAIL_PAGE_SOURCES`；`BainConnector`、`OfficialConnector` 同样没有详情补抓
   （`services.py:1449-1456`），JD 只能取列表里那一份（**code**）。
5. **P2 结构风险：TalentBrew / Avature / Rothschild 全靠私有 CSS 类名定位**（如
   `section3__search-results-li`、`article--result`、`roths-career-office-event-card`），站点换主题即 0 条，
   且是**抛错**而非降级（**code**）。

## 1. 采集器清单与入口

| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
|---|---|---|---|---|---|
| Phenom | `PhenomConnector` L603 | 公开搜索页 HTML 内嵌 `phApp.ddo` → `eagerLoadRefineSearch.data.jobs` | 是（`from=page*size&s=1`），**硬上限** page_size 10 × max_pages 500 = 5000 行；不足 total 直接 `raise`（L727-728） | 否（连接器内不抓）；靠修复循环走通用 HTML 详情 | live：BCG totalHits 959、Cisco 1447，第 2 页与第 1 页 0 重叠，翻页机制有效 |
| Official | `OfficialConnector` L754 | 单页 `application/ld+json` JobPosting | **否**（只请求 1 次） | 否 | 无翻页概念，只在页面自带 JSON-LD 时有效 |
| Goldman Sachs | `GoldmanSachsConnector` L779 | `api-higher.gs.com` GraphQL `roleSearch` | 是（pageSize 100，按 `totalCount` 循环） | 是（不在连接器内，`goldman_sachs` ∈ DETAIL_PAGE_SOURCES，通用 HTML） | 列表 GraphQL 只要 title/locations/jobType，`description=None`（L837） |
| TalentBrew | `TalentBrewConnector` L844 | 搜索页 `#search-results` 的 `data-*` → `/results` AJAX 片段 | 是（`data-total-pages`，无上限） | 是（通用 HTML 详情） | `description=None`（L892）；分页 URL 默认 `source_url + /results` |
| Oracle HCM | `OracleHCMConnector` L1183 | `recruitingCEJobRequisitions?finder=findReqs;siteNumber=…,limit,offset` | 是（limit 100，按 `TotalJobsCount` 循环 + 6 次边界重试 + 1 轮全覆盖重跑） | 是，**连接器内**用 `recruitingCEJobRequisitionDetails`（L1272-1322） | live：JPM `TotalJobsCount=6136`；Lazard 39 条一页取全 |
| Avature | `AvatureConnector` L1483 | 搜索页 HTML `article--result` 卡片 | 是（每批 8 页并发，空页/重复页停） | 是（通用 HTML 详情） | `999+` 时降级为"翻到空页为止"（L1522-1548） |
| Beesite | `BeesiteConnector` L1567 | `SearchParameters.FirstItem/CountItem` JSON | 是（按 `SearchResultCountAll`） | 是，`/jobhtml/{id}.json`（L1633-1662） | 详情缺 HTML 时标 `detail_unavailable`（不冒充详情） |
| Talent Gateway | `TalentGatewayConnector` L1709 | 搜索页隐藏域 `preLoadJSON` + `ProcessSortAndShowMoreJobs` AJAX | 是（`JobsCount` 算页数） | 是（通用 HTML 详情） | 依赖 `__RequestVerificationToken` 反爬令牌 |
| Rothschild | `RothschildWebConnector` L2103 | 列表页 `roths-career-office-event-card` 卡片 | 部分（max_pages 默认 20、page_size 50；`len(parser.jobs) < page_size` 才停） | 是（通用 HTML 详情；`tal.net` 链接会改写成官方列表页） | 若服务端每页条数小于配置值会提前停 |
| Bain | `BainConnector` L2165 | 私有 JSON `results/totalResults` | 是（pageSize ≤100，按 `totalResults`） | **否**（`bain` 不在 DETAIL_PAGE_SOURCES） | JD 只能来自 `JobDescription` 字段 |
| McKinsey | `McKinseyConnector` L2210 | 私有 JSON `docs/numFound` | 是（pageSize ≤100，`start` 每次 +1） | 否 | JD 由 `whoYouWillWorkWith + whatYouWillDo + yourBackground` 拼成（L2224-2234），是本组少见的"列表即正文" |
| Eightfold | `EightfoldConnector` L2284 | PCS `/api/pcsx/search`（`start/num`，num 固定 10）+ `position_details` | 是（按 `count`，`timestamp`→`relevance` 双排序兜底，`max_pages` 可截断并打标） | 是，`position_details` JSON（L2390-2425） | 唯一显式记录 `source_coverage_note`（截断原因）的类之一 |
| ICIMS | `ICIMSConnector` L3038 | 租户公开 JSON `api_url` 单次 GET | **否**（无翻页） | 否 | 只认 `jobs/results` 顶层数组；无 `description` 就整批无正文 |
| Shopify Careers | `ShopifyCareersConnector` L4272 | `/careers/jobs.data`（Turbo 流）+ `careers/sitemap.xml` 交叉校验 | 是（列表 + sitemap 双通道对账） | 是，逐岗 `.data`（3 并发，失败降级 `not_fetched` 并记原因） | 唯一同时提取 薪资/截止日期/工作方式/雇佣类型 的企业站类 |

## 2. 字段覆盖矩阵

约定：`源里有?` 以 2026-12-14 线上响应为准；`提取?` 以 `connectors.py` 连接器本体为准（**不含** `services.py` 的
通用文本抽取层 `app/structured_extract.py`，该模块不在本仓库副本内，见 §6）。

| vendor | title | location | workplace | employment_type | experience | salary | deadline | posted_at | JD 全文 |
|---|---|---|---|---|---|---|---|---|---|
| Phenom | 源✓ / 取✓ | 源✓（`location` + `multi_location[]`）/ 列表取✓，**详情修复会把地点拼碎并覆盖**（P0） | 源✓（`RemoteType`）/ **列表不取**（L677 只在有值时写，列表行 BCG 无此键、Cisco 有）/ 详情修复不取 | 源✓（`type`）/ 列表取✓（L674）/ 详情不取 | 源✗（仅正文） | 源✓（Cisco `compensationRange`，实测为 `-`）/ **两类都不取** | 源✗（无 `validThrough`；仅有 `targetHireDate`）/ 不取 | 源✓（`postedDate`）/ 列表✓、详情✓ | 列表仅 `descriptionTeaser`（≈300 字符）；详情实测 6.1–6.8 KB，靠修复循环补 |
| Oracle HCM | 源✓ / 取✓ | 源✓（`PrimaryLocation` + `secondaryLocations` + `otherWorkLocations`）/ 取✓ | 源✓（`WorkplaceType`/`WorkplaceTypeCode`）/ 详情取✓（L1265→`workplace_type`） | 源✓（`JobSchedule`/`WorkerType`/`JobType`）/ 详情取✓（L1264） | 源△（`Experience` 字段多数租户为 null）/ 取裸文本，不解析年限 | 源△（只有正文里的 "$145,000-$165,000" 文本；无结构化字段）/ 连接器不取 | 源✓（`ExternalPostedEndDate`，Lazard 实测 `2027-01-15`）/ 详情取✓（L1267） | 源✓（`ExternalPostedStartDate`）/ 取✓ | 列表 `ShortDescriptionStr`（≈260 字符）→ 详情 `ExternalDescriptionStr`（实测 6.0 KB / Lazard 15.2 KB） |
| Eightfold | ✓/✓ | 源✓ / 取✓（`locations[]` 全部拼接，L2316-2335） | 源✓（`workLocationOption`）/ 取✓ | 不取 | 不取 | 不取 | 不取 | 源✓（`postedTs`/`date_posted`，含秒级时间戳换算）/ 取✓ | 列表 `job_description`；详情 `position_details` |
| Shopify | ✓/✓ | 源✓ / 取✓ | ✓/取✓（含 `isRemote→Remote`，L4457-4463） | ✓/取✓ | 不取 | ✓/取✓（`compensationTierSummary`，且尊重 `shouldDisplayCompensation`，L4466-4481） | ✓/取✓（`applicationDeadline`，且拒绝早于发布日的脏值，L4484-4491） | ✓/取✓ | 逐岗 `.data` 的 `descriptionPlain`/`descriptionHtml` |
| TalentBrew | ✓/✓ | ✓/✓ | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 连接器不取（`None`），靠通用 HTML 详情 |
| Avature | ✓/✓ | 源✓（副标题尾部）/ 取✓ 但为启发式（`parts[-1]`，L1554） | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 靠通用 HTML 详情 |
| Talent Gateway | ✓/✓ | ✓/✓ | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 源✓（`Questions.jobdescription`，L1747） |
| McKinsey | ✓/✓ | ✓/✓（`cities` 全部拼接，`countries` 未用） | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 源✓（三段拼接，L2224-2234） |
| Bain | ✓/✓ | ✓/✓（`Location` 数组全部拼接） | ✗/— | △（`EmployeeType` 被塞进 department 位，L2204） | ✗/— | ✗/— | ✗/— | ✗/— | 源✓（`JobDescription`）；**无详情通道** |
| Goldman Sachs | ✓/✓ | ✓/✓（多地点 `city,state,country` 拼接） | ✗/— | 源✓（`jobType.description` 在 payload 里）/ 未映射到标准字段 | ✗/— | ✗/— | ✗/— | ✗/— | 连接器不取，靠通用 HTML 详情 |
| Rothschild | ✓/✓ | ✓/✓ | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 靠通用 HTML 详情 |
| ICIMS | ✓/✓ | ✓/✓ | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | ✗/— | 视租户 JSON 是否带 `description`，**无补救通道** |
| Official (JSON-LD) | ✓/✓ | 取 `addressLocality + addressCountry`（**丢 `addressRegion`**，L768-772） | ✗/— | ✗/— | ✗/— | ✗/—（JSON-LD 常有 `baseSalary`，未取） | ✗/—（JSON-LD 常有 `validThrough`，未取） | ✗/—（JSON-LD 常有 `datePosted`，未取） | ✓/✓（`description` 原文） |

> `OfficialConnector` 是整组里 JSON-LD 覆盖最差的一个：JobPosting 标准字段 `baseSalary`、`validThrough`、
> `datePosted`、`employmentType`、`jobLocationType` 全部在手边却不取（L764-776，**code**）。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| B-01 | P0 | `connectors.py:542-549` + `services.py:1813-1815` | Phenom 详情把 7 个地点字段全拼成一条，且因"更长者胜"覆盖干净地点 | replay：BCG `Bangkok, Bangkok, Thailand` → `…; Bangkok, Bangkok; Thailand; Bangkok`；Cisco 4 段重复 | 详情地点改用 `multi_location[].location`，或干脆不让详情覆盖列表地点；国家/城市分开存 | 影响所有 Phenom board 的 location 展示与地区筛选（BCG 959 + Cisco 1447 条） |
| B-02 | P0 | `connectors.py:544-549` | 详情修复丢掉 `multi_location` 数组，多地点岗位退化成"只有第一城" | live：BCG 该岗 `multi_location` 有 6 个城市，修复后只剩曼谷一串 | 与 B-01 同修：详情写 `additional_locations` | 多地点岗位的地区召回 |
| B-03 | P1 | `connectors.py:536-560` | Phenom 详情只回填 description/postedDate/location/department，不取 `RemoteType`、`type`、`compensationRange`、`targetHireDate`、`jobFamily` | live：Cisco 详情 `RemoteType=Hybrid`、`type=Full time`、`jobFamily=Sales Engineering`；BCG `jobType`/`category` | 照 `fetch.ts:269-304` 的合并策略，把详情 JSON 整体并入 payload，再在标准层按别名单取 | Phenom 占本组岗位大头；工作方式/雇佣类型从"列表碰运气"变成"详情必得" |
| B-04 | P1 | `services.py:764-767`（别名表） | 即使 payload 里已有 Phenom 的 `type`、`RemoteType`，别名表不含这两个键，标准字段仍为空 | code：`employment_type` 别名只有 `EmploymentType/JobSchedule/WorkerType/WorkerTypeName/JobType/employmentType`；`workplace_type` 别名无 `RemoteType` | 别名表补 `type`、`RemoteType`（Phenom 专用，需与 `jobType` 区分） | 与 B-03 叠加，Cisco 类 board 的 workplace/employment 覆盖可直接拉满 |
| B-05 | P1 | `connectors.py:3038-3046` | ICIMS 只发一次 GET，不翻页、无详情通道 | code：无 offset/page 循环；`icims` 不在 `DETAIL_PAGE_SOURCES`（`services.py:1449`） | 至少按租户 `totalCount` 翻页；把详情页加进通用通道 | 该租户若 >1 页，漏岗比例 = 1 - 单页/总数 |
| B-06 | P1 | `services.py:1449-1456` | Bain、Official、ICIMS 无详情修复；Bain/Official 的 JD 只有列表里那一份，Official 若 JSON-LD 无 `description` 就整批无正文 | code | 把三类加入 `DETAIL_PAGE_SOURCES` | Bain/Official 的 JD 覆盖率 |
| B-07 | P1 | `connectors.py:754-776` | OfficialConnector 不取 JSON-LD 的 `baseSalary`/`validThrough`/`datePosted`/`employmentType`/`jobLocationType` | code | 直接映射 JSON-LD 标准字段 | 一次性提升所有走 JSON-LD 的 board 的 薪资/截止日期 覆盖 |
| B-08 | P1 | `connectors.py:727-728` | Phenom 抓取数少于 `totalHits` 就整批 `raise`，**不做部分入库** | code；live 两站今天未触发（959/1447 均取全） | 改成"部分成功 + `source_complete=false`"，与 Eightfold/Shopify 的既有做法一致 | 一次抖动=整个 board 空一天，风险大于收益 |
| B-09 | P2 | `connectors.py:132-137,150-156`（TalentBrew） | 依赖 `section3__search-results-li`/`section3__job-title`/`#search-results` 等主题类名，命中不了就抛 "did not contain public search-result metadata" | code | 增加 JSON/microdata 兜底；解析失败降级而非整批失败 | 站点改版即可恢复，不必等人工修 |
| B-10 | P2 | `connectors.py:199-215`（Avature）、`2068-2082`（Rothschild） | 同样依赖单一 CSS 类名；Avature 把"第一个 `paragraph_inner-span`"当地点，副标题按 `|` 切、`parts[-1]` 当地点、`parts[-2]` 当部门 | code | 类名容错 + 明确的地点/部门标签 | 一次改版会静默产出 `location=部门名` 之类的错值 |
| B-11 | P2 | `connectors.py:2148` | Rothschild 以 `len(parser.jobs) < page_size` 判断末页；若服务端每页条数小于配置 50，会提前停止 | code | 用页面上的总数/页码，而非常量 page_size | 漏页 |
| B-12 | P2 | `connectors.py:1554-1561` | Avature 用副标题切分猜地点/部门；Deloitte 的 "Multiple Locations" 是硬编码特判 | code | 改为结构化字段（Avature 的 `data-*` 或详情页） | 错值率 |
| B-13 | P2 | `connectors.py:2272-2273` | McKinsey 只拼 `cities`，完全不用 `countries`；跨国的岗位会丢失国家 | live 未验证（本轮未打 McKinsey） | `cities` 缺国家时补 `countries[i]` | 地区筛选准确性 |
| B-14 | P2 | `connectors.py:2204` | Bain 把 `EmployeeType` 塞进 department 位（`category or item.get("EmployeeType")`） | code | 分开映射 | department 值污染 |

## 4. 准确度问题（值错了，不只是缺）

1. **Phenom 地点碎片化（B-01/B-02）** —— 已用线上真响应回放采集器代码验证，不是推测：
   - 输入（详情 `jobDetail.data.job`）：`location = "Bangkok, Bangkok, Thailand"`、`cityStateCountry = "Bangkok, Bangkok, Thailand"`、
     `country = "Thailand"`、`city = "Bangkok"`、`multi_location = [6 个城市]`。
   - 采集器产出：`Bangkok, Bangkok, Thailand; Bangkok, Bangkok; Thailand; Bangkok`。
   - 落库路径：`services.py:1813-1815` 只在 `detail_location` 比原值**更长**时才覆盖 —— 碎片串必然更长，故必然覆盖。
   - 同一逻辑对 Cisco 产生 `Singapore, Central Singapore, Singapore; Singapore 117372 Central Singapore, Singapore; Singapore, Central Singapore; Singapore; Central Singapore`。
2. **多地点退化为单城（B-02）** —— 列表阶段 `_location()`（L629-644）本来会把 `multi_location` 全部拼上；
   详情修复后反而只剩第一城的碎片。即"修复让数据变差"，与 `docs/job-deadline-coverage-2026-12-07.md` 的
   同类教训一致。
3. **「更长的 CSV 串」不等于「更全的地点」** —— `services.py:1814` 的长度启发式同时可用于任何
   `detail_location`：任一 ATS 若详情返回 `City, State, Country` 而列表返回 `City`，会覆盖（合理）；
   但若详情返回噪声串，也会覆盖（Phenom 就是后者）。建议改为"结构化地点数组优先，字符串仅在空值时补"。
4. **Bain 的 department 被雇佣类型污染（B-14）** —— `category or item.get("EmployeeType")` 会让
   "Full-time" 这类值进 department 字段。
5. **GPA/经验年限误判** —— 本轮**未发现**采集器把 "Advanced"、"Senior" 之类词直接当经验年限的代码路径
   （连接器层不解析年限；是否由 `app/structured_extract.py` 解析无法核实，见 §6）。**不作为已确认缺陷**。
6. **关闭日期被当成发布时间** —— 本轮**未发现**。Oracle 的 `ExternalPostedEndDate` → `valid_through`、
   `ExternalPostedStartDate` → `date_posted` 映射正确（L1266-1267、`services.py:772`）；Shopify 还显式
   拒绝"截止日期早于发布日"的脏值（L4484-4491）。这一点优于仓库整体 0.20% 的截止日期覆盖率成因。

## 5. 与本站 Phase 2 连接器对比（同一家公司，两条链路）

| 字段 | 上游 Python（Phenom） | 本站 `phenom.ts` + `fetch.ts` | 谁更全 |
|---|---|---|---|
| 列表翻页 | `from/s` 每页 10，上限 5000 行，不足即整批失败（L690-728） | `fetch.ts:209-228` 同款 `from/s` 翻页 | 平手（TS 无整批 raise） |
| 逐岗详情 | 靠调度修复（通用 HTML），1 岗 1 请求，非确定性 | `fetch.ts:269-304` 在连接器内 4 并发逐岗取详情，并校验 `jobSeqNo` 一致 | **本站** |
| JD 正文 | 详情 HTML 的 DOM 文本（`_VisibleTextParser`，含页面其余可见文本，L594-601） | 详情页 `phApp.ddo.jobDetail.data.job.description` 原文 | **本站**（结构化、不混页面噪声） |
| location | 列表 ✓；详情会写坏（B-01） | `phenom.ts:24-37` 用 `multi_location_array` 的 `location` 标签，并优先完整标签、避免重复拼接 | **本站** |
| workplace | 列表 `RemoteType` 偶尔有；详情修复后丢弃 | `phenom.ts:55-64` 用 `RemoteType/workplaceType/isRemote/正文` 多源归一 | **本站** |
| employment_type | 列表 `type` ✓ | `phenom.ts:65` 取 `type/employmentType/jobTypeValue` | 平手 |
| experience 年限 | 不解析 | `phenom.ts:70` `parseExperience([title, description])` 输出 `min/max/text` | **本站** |
| salary | 不取 | `phenom.ts:71` `extractSalaryFromDescription(detailDescription)` | **本站** |
| deadline | 取 `applicationDeadline` 键（Phenom 通常没有） | `phenom.ts:72` 同键 + 正文兜底 | **本站** |
| 关闭态识别 | 无（`jobVisibility` 不判断） | `phenom.ts:105-106` `/closed|archived|expired/` → `sync_action=close` | **本站** |

| 字段 | 上游 Python（Oracle HCM） | 本站 `oracle-hcm.ts` | 谁更全 |
|---|---|---|---|
| 列表翻页 | limit 100 + 边界重试 + 覆盖率重跑（L1382-1445），能容忍一次抖动 | `oracle-hcm.ts:130-142` limit 100 循环，`rows.length===0` 即停（无重试） | **上游**（更稳） |
| 详情 | 连接器内 `fetch_detail`，3 次重试（L1285-1296） | 4 并发、失败仅计数（`oracle-hcm.ts:152-167`） | 上游重试更细；本站并发更高 |
| location | `PrimaryLocation + secondaryLocations + otherWorkLocations`（L1472-1475） | `PrimaryLocation + workLocation + secondaryLocations`（`oracle-hcm.ts:32`） | **上游**（多 `otherWorkLocations`） |
| workplace | `WorkplaceType/WorkplaceTypeCode`（L1265） | 同（`oracle-hcm.ts:46`） | 平手 |
| employment_type | `JobSchedule/WorkerType/JobType`（L1264） | `JobSchedule/ContractType/WorkerType/JobType`（`oracle-hcm.ts:53`） | **本站**（多 `ContractType`） |
| experience / salary | 只回填结构化 `Experience` 裸文本；薪资不从正文抽 | `parseExperience([ExternalQualificationsStr, ExternalDescriptionStr, JobLevel, StudyLevel])`（L47）+ `extractSalary(SalaryRange/Compensation)` 再回退正文（L51） | **本站** |
| deadline | `ExternalPostedEndDate`（L1267） | `ExternalPostedEndDate/PostingEndDate/ApplicationDeadline`（L52） | **本站**（多两个别名） |
| date_posted | `ExternalPostedStartDate`（L1266） | 同 + `PostedDate`（L86） | **本站** |

> 一句话结论：**Oracle HCM 两条链路基本对齐（上游在翻页鲁棒性和 location 维度略胜，本站胜在年限/薪资/别名）；
> Phenom 两条链路差距最大 —— 上游把详情修复做成了"有损工程"，本站是"结构化详情 + 多字段归一"，
> 差距集中在 `workplace / experience / salary / deadline / additional_locations / 关闭态` 六个字段。**

## 6. 已查无问题（避免重复审计）

1. Oracle HCM 的 `ExternalPostedEndDate → valid_through`、`ExternalPostedStartDate → date_posted` 映射正确，
   不存在"关闭日期当发布时间"（L1266-1267，live 验证 Lazard `2027-01-15`）。
2. Shopify 的 `_deadline()` 会拒绝早于 `publishedDate` 的脏值，并尊重 `shouldDisplayCompensation`
   才输出薪资（L4466-4491）—— 是本组字段治理最规范的一个。
3. `_official_listing_payload()`（L31-48）用 300 字符门槛区分"列表摘要"与"官方详情"，避免 teaser 冒充详情，
   方向正确；Phenom / Eightfold / McKinsey / Shopify 都用了它。
4. Eightfold 的 `max_pages` 截断会写 `source_coverage_note` 并在 `source_complete` 上置 false（L2565-2575），
   不会把截断伪装成完整快照。
5. Avature 对 `999+` 的处理（翻到空页/重复页为止）不是缺陷，是合理的降级。
6. `_VisibleTextParser`（L314-340）忽略 `script/style/nav/header/footer/form`，JD 抽取不会把导航栏当正文 ——
   这条常见坑在本组**不存在**。

## 7. 局限与未验证

1. **`app/structured_extract.py` 不在本仓库副本内**（`services.py:22` 从 `app.structured_extract` 导入
   `extract_structured_fields` 等）。因此"薪资/经验/截止日期是否被下游正则从正文抽出"**无法在仓库内核实**。
   本文所有"取/不取"结论都严格限定在**连接器层**；若该模块能补抽，§2 的 ✗ 项实际落库值可能非空，
   但**抽取质量（误判）无法评价**。
2. **线上抽样范围**（未超 §4 约束）：Phenom 2 board（BCG、Cisco）各 2 页 + 各 1 详情；Oracle 2 board
   （JPMorgan `CX_1001`、Lazard `CX_1`）各 1 页 + 各 1 详情。请求间隔 ≥1.2 s，UA `Liorvix collector audit`，
   未出现 403/429。BCG 959、Cisco 1447、JPM 6136、Lazard 39 —— 前三个 board 都**没有把全部岗位抓完**
   （受"≤30 岗位/vendor"约束），因此"是否真实取全"只对 Lazard（39 条一页取全）可断言。
3. **McKinsey 的 `start += 1`（L2262）语义未实测**：若该 API 的 `start` 是"页码"则正确，若是"偏移量"
   则会漏 99/100 的岗位。本条列为待验证假设，不当缺陷计。
4. **Goldman Sachs / TalentBrew / Avature / Rothschild 的详情正文质量未抽样**：只确认了它们走通用
   `fetch_public_detail`（JSON-LD → Phenom DDO → TAL → 可见文本的优先级链），未对具体站点验证
   "页面其余可见文本是否被误当 JD"。
5. **未验证 `type`/`RemoteType` 别名缺失（B-04）对最终落库的实际影响**：需要 `structured_extract`
   的 `_payload_value` 语义才能定论，故按 P1 而非 P0 计。
6. 本文未重做全库字段覆盖率抽样（按 00-scope §3 引用 `docs/job-field-coverage-report.md` 的既有数字）。
