# A 组：JSON / API 型 ATS 采集器审计（2026-12-14）

范围：`deploy/collector/connectors.py` — Greenhouse L916、Lever L1021、Ashby L1040、SmartRecruiters L1071、
SymphonyTalent L1131、Rss L1810、Sitemap L1936、PublicFeed L4228、Jibe L4671；基类 `Connector` L276、
`RawJob` L21、共用工具 `services.py` L702–L818（`_merge_structured_fields`）、L755–L780（`explicit_aliases`）。
约束按 `00-scope.md` §4 执行：只读、线上抽样 ≤3 board/vendor、请求间隔 ≥1 s、UA `Liorvix collector audit`；
本次未遇 403/429。证据类型逐条标注（code / live payload）。

## 0. 结论摘要

1. **Greenhouse 的薪资就在列表接口里，采集器一个字段都没读**（live payload，datadog board n=405）：
   `?content=true` 的列表 payload 中 `metadata` 有 `Pay Transparency Range`（`value_type=currency_range`，
   形如 `{unit: USD, min_value: 320000.0, max_value: 400000.0}`），405/405 条带该键、221/405 条有非空金额
   （54.6%）。`_greenhouse_metadata_value`（L895–L913）的匹配正则只有 workplace/employment 两类，
   **薪资 0 提取**。这是本次审计性价比最高的一条：一个 board 加 221 条薪资，不需要任何请求。
2. **Lever 的 `workplaceType`、`categories.commitment`、`additional`（薪资正文）全部被丢弃**（live payload，
   palantir n=309）：`workplaceType` 309/309 有值（hybrid 193 / onsite 115 / remote 1），`commitment` 309/309
   （Full-time 261 / Internship 46 / Fixed-Term 1 / Scholarship 1），`additional` 309/309 非空且其中含
   `The estimated salary range for this position is estimated to be $135,000 - $200,000/year`。
   `LeverConnector.fetch`（L1026–L1036）只取 `categories.location` 和 `categories.team`，其余三位一体丢失：
   **工作方式 0%、岗位类型 0%、薪资 0%**。
3. **RSS 2.0 分支把整段 description 写进了 `location`**（code，L1926）：`location = (item.findtext("description")
   or "").strip() or None`，同一行又把 `description` 置为 `None`。凡是 RSS 2.0（非 Atom）源，用户看到的
   "地点"是一段岗位描述正文，而 JD 是空的。这是本轮唯一确定的 **P0 值错误**。
4. **`SitemapConnector` 不支持 sitemap index，也不标记截断**（code，L2026–L2036）：只认 `<url><loc>` 节点，
   `<sitemapindex><sitemap><loc>` 会解析出 0 条并静默返回 `[]`（不抛错、无 `source_complete=false`），
   整家公司在目录里表现为"合法空板"；`max_jobs` 默认 1000 的截断同样不留标记。
5. **SmartRecruiters 不是"薪资缺失"，而是根本没有详情请求**（live payload + code）：列表 payload 里
   `defaultJobAd` 是布尔标志（实测 2/2 为 `bool`），JD 只在
   `/postings/{id}` 的 `jobAd.sections` 里；连接器 `SmartRecruitersConnector`（L1104–L1127）不发详情请求、
   `description` 恒为 `None`。同时 `typeOfEmployment`（"Full-time"）、`releasedDate`、
   `function`（"Sales"）、`industry` 100% 有值却全部丢弃；`experienceLevel` 虽 100% 存在但实测值全是
   "Not Applicable"，**不算损失**。样本极小（ServiceNow `totalFound=2`），见 §6。

## 1. 采集器清单与入口

| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
|---|---|---|---|---|---|
| Greenhouse | `GreenhouseConnector` L916 | `boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true`（多 board 合并） | 单次返回全量（cloudflare 553 / stripe 730 / datadog 405 均一次取回），无需翻页 | 否（list + content=true 已含正文，够用；但 `pay_input_ranges` / `departments` / `offices` 只在 `/jobs/{id}`） | 去重按 `job.id`（L987 `setdefault`），跨 board 合并安全 |
| Lever | `LeverConnector` L1021 | `api.lever.co/v0/postings/{site}?mode=json` | 单次全量（palantir 309 一次返回） | 否（`descriptionPlain` 已含正文） | `site` 直接取 URL 尾段，未清洗 query（L1023） |
| Ashby | `AshbyConnector` L1040 | `api.ashbyhq.com/posting-api/job-board/{board}` | 单次全量（openai 904 / ramp 185 / linear 30） | 否 | `payload = dict(j)` 原样保留整个 job 对象（L1046） |
| SmartRecruiters | `SmartRecruitersConnector` L1071 | `api.smartrecruiters.com/v1/companies/{company}/postings?limit=&offset=` | 是（`totalFound` + offset 循环 + 重复页检测 L1086） | **否** | 计数器不一致直接抛错（L1101–L1102） |
| SymphonyTalent | `SymphonyTalentConnector` L1131 | 配置的 JSONP `api_url`（`companyName/pageSize/offset/orderBy`） | 依赖 `totalHits`：缺失则 `total=0` → 只取第一页后 break（L1163–L1171） | 否 | 必须配置 `api_url` + `company_name`，否则直接抛错 |
| Rss | `RssConnector` L1810 | 配置 URL / `fetch_targets`（Atom 或 RSS 2.0，`ET.fromstring`） | 单文档，无翻页 | 否 | 两套分支行为差异极大（见 §4） |
| Sitemap | `SitemapConnector` L1936 | 配置的 `sitemap.xml` | 单文档；**不支持 sitemap index**；`max_jobs` 默认截断 1000 | 否（`detail_status=not_fetched`，上游受访问控制） | 标题/地点/部门由 URL slug 推断（L1944–L1994） |
| PublicFeed | `PublicFeedConnector` L4228 | 配置 `api_url`，单次 GET | **否，完全没有翻页** | 否 | 字段全由 `*_key` 配置映射 |
| Jibe | `JibeConnector` L4671 | `https://{host}/api/jobs?limit=&page=` | 是（`totalCount` + `seen_ids` + 空页保护 L4850–L4857） | 可选 `fetch_detail`（JSON-LD，L4775–L4807），默认不跑 | 详情 URL 路径硬编码 `/careers-home/jobs/{id}`（L4731） |

## 2. 字段覆盖矩阵

口径：**源有 %** = 该 vendor 抽到的真实 payload 中该字段非空的比例（分母见"样本"列）；**采集器提取** =
连接器写入 `RawJob`/`payload` 的比例或明确行为。`—` = 源里本来就没有。样本全部为 2026-12-14 11:20–11:40 CST 实测。

| vendor | 字段 | 源有（实测） | 采集器提取 | 备注 / 证据 |
|---|---|---|---|---|
| Greenhouse（datadog n=405 列表 + 30 条抽样 + 2 次 detail） | title | 100% | ✅ 100% | L989 |
| | location（主） | 100%（`location.name`） | ✅ 100% | L944–L945 |
| | location（多地点/offices） | detail 示例：`location.name="Paris, France"`，`offices=[Paris, "Remote - Switzerland"]`；另有 `location.name="New York, New York, USA; Pittsburgh, Pennsylvania, USA"` | ❌ offices 整块丢弃 | L944 只用 `location.name`；`offices` 从不上抛 |
| | workplace | —（无结构化字段；`metadata` 里 workplace 类键 0/30） | — 0% | 源本身没有，非缺陷 |
| | employment_type | **405/405**（`metadata` 键 `Time Type` = "Full time"；`Early Career Time Type` = "Internship"） | ❌ **0%** | L958 正则 `employment|job\s*type|commitment|schedule` 不匹配 "Time Type" |
| | experience / level | `metadata` 有 `IC or MG`="IC"（405/405） | ❌ 0% | L895 附近无 level 规则 |
| | salary | **键 405/405（100%），非空金额 221/405（54.6%）**；detail `pay_input_ranges` = `min_cents 32000000 / max_cents 40000000 / USD` | ❌ **0%** | L957 只匹配 workplace、L958 只匹配 employment；`pay|salary|compensation` 未进任何正则 |
| | deadline | `application_deadline` 键存在，非空 0/30 | ✅ 有则写（实际 0%） | L963–L965 |
| | posted_at | `first_published` 100%（另 `updated_at` 100%） | ✅ 100% | L954–L956 |
| | JD 全文 | `content` 100%（content=true） | ✅ 100% | L952；HTML 转义形态见 runbook §3 |
| Lever（palantir n=309 + leverdemo n=10） | title | 100% | ✅ | L1033 |
| | location | `categories.location` 100%；`allLocations` 100%（palantir 全为单地点） | ✅ 主地点 / ❌ 多地点列表 | L1034 只取 `.location` |
| | workplace | **309/309**（`workplaceType`：hybrid 193 / onsite 115 / remote 1） | ❌ **0%** | L1026–L1036 完全不读 `workplaceType` |
| | employment_type | **309/309**（`categories.commitment`） | ❌ **0%** | 同上；`department` 键 palantir 0%、leverdemo 6/10，也未读 |
| | experience | —（`categories.level` 本次 0/20） | — 0% | 源多数不发布 |
| | salary | `additional` 309/309 非空且含薪资段落；`salaryRange`（leverdemo 4/10，结构化 `{min,max,currency,interval}`） | ❌ **0%** | `additional` 与 `salaryRange` 均未读取 |
| | deadline | —（0/20） | — 0% | |
| | posted_at | `createdAt` 100% | ✅（写 `date_posted`，但未登记 `structured_field_sources`） | L1029–L1031 |
| | JD 全文 | `descriptionPlain` 100% | ✅ | L1027 |
| Ashby（openai n=904 + 30 条抽样） | title / location / department | 100% / 100% / 100% | ✅ / ✅ / ✅ | L1051–L1052 |
| | team | 100% | ❌ 0% | 只取 `department` |
| | workplace | **689/904（76.2%）**（Hybrid 635 / OnSite 28 / Remote 26 / null 215） | ❌ **0%** | L1050–L1052 未映射 |
| | employment_type | **904/904**（FullTime 903 / Contract 1） | ❌ 连接器未显式写 | 通用别名表含 `employmentType`（services L764），下游可能兜住——见 §6 局限 |
| | location（多地点） | `secondaryLocations` 176/904（19.5%），其中 68 条 ≥2 个 | ❌ 0% | 只取 `location` |
| | salary | **0/904**（无任何 comp/salary/pay 键） | — 0% | public posting-api 不暴露薪酬；`compensationTierSummary` 在该接口不存在 |
| | deadline | 0/904（`applicationDeadline` 不存在该键） | — 0% | |
| | posted_at | `publishedAt` 100% | ✅（L1047 兼容 `publishedAt`） | |
| | JD 全文 | `descriptionHtml` 100% | ✅ | L1052 |
| | 已下架过滤 | `isListed=false` **0/904** | 未过滤但无影响 | 实测无泄漏（见 §5） |
| SmartRecruiters（ServiceNow `totalFound=2`；Ubisoft/Visa 均 0） | title / location / department | 100% / 100% / 50% | ✅ / ✅（拼接缺陷见 §4） / ✅ | L1114–L1124 |
| | employment_type | **2/2**（`typeOfEmployment.label` = "Full-time"） | ❌ | 只存进 payload，未映射 `employment_type` |
| | posted_at | **2/2**（`releasedDate` = `2026-12-09T...`） | ❌ 未写 `date_posted` | L1104–L1127 无 posted 处理 |
| | function / industry | 2/2 / 2/2 | ❌ | 仅存于 payload |
| | experience | 2/2 存在，但值全为 "Not Applicable" | — 不算损失 | `experienceLevel.label` |
| | salary（含详情） | **0/2**：列表无 `compensation`，detail 键列表里也没有 `compensation` | — 0% | 与任务简报的假设相反 |
| | JD 全文 | 列表 `defaultJobAd` 是 **bool**；detail `jobAd.sections` 有 | ❌ **0%**（从不发详情请求） | L1125 `description=None` 写死 |
| Jibe（careers.amd.com n=100 / totalCount 1214） | title / location / department | 100% / 100% / 100% | ✅ / ✅ / ✅ | `_location` L4690、`_department` L4705 |
| | employment_type | **100/100** | ✅ | L4747–L4749 |
| | posted_at | `posted_date` 100% | ✅ | L4744–L4746 |
| | salary | `tags2/tags3` 带币种 **60/100**；`salary_value` 非零 0/100 | ✅ 60%（标签拼接）、`salary_*` 全 0 | L4750–L4759；实例 `USD $164,500.00/Yr. - USD $235,000.00/Yr.`；`tags5` 的金额被忽略 |
| | JD 全文 + 结构段 | `description`/`qualifications`/`responsibilities` 均在 payload | ✅ 全文；结构段仅透传 | L4732 |
| | 多地点 | `multipleLocations` 0/100 | — | 本次样本无 |
| | 可见性标志 | `external=False`、`internal=False`、`searchable=True`、`applyable=True` 全 100/100 | 未使用，无影响 | 见 §5 |
| Rss（无可用线上 board） | — | 未实测 | Atom：title/url/summary 或 content/published；**RSS 2.0：description → location** | 代码 L1896–L1933 |
| Sitemap（无可用线上 board） | — | 未实测 | title/location/department 全部由 slug 推断，`description=None` | 代码 L1944–L2049 |
| PublicFeed（配置型） | — | 未实测 | 由 `*_key` 配置映射 title/url/location/department/description | 代码 L4247–L4262 |
| SymphonyTalent（需租户配置） | — | 未实测 | title/seo_url/primary_city+state+country/primary_category/description | 代码 L1172–L1180 |

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| A-01 | P0 | `connectors.py:1926` | RSS 2.0 分支把 item 的 `description` 整段赋给 `RawJob.location`，同时 `description=None`（L1927） | code：`location = (item.findtext("description") or "").strip() or None`；Atom 分支同位置 `location` 恒 `None` | 只在有独立地点标签时填 location（配置 `location_tag` 或 `<category>`），description 回归正文 | 命中所有 RSS 2.0 源；错误值直接上列表页，属"展示错值" |
| A-02 | P0 | `connectors.py:2026-2036` | 只遍历 `<url><loc>`；`<sitemapindex>` 解析出 0 条后静默 `return []`，不抛错、不写 `source_complete=false`；`max_jobs`（默认 1000）截断同样无标记 | code | 识别 `sitemapindex` 递归取子 sitemap；截断时写 `source_complete=false` + `source_missing_count` | 命中所有"sitemap 分片"企业；否则整板 0 岗位 |
| A-03 | P1 | `connectors.py:957-962` | Greenhouse `metadata` 的 `Time Type` / `Early Career Time Type` 不被 employment 正则命中（`employment|job\s*type|commitment|schedule`） | live：datadog 405/405 有 `Time Type`="Full time"；采集器 0% | 正则加 `time\s*type|worker\s*type|full.?time|intern`；`Early Career Time Type` 优先 | datadog 单板 +405 条 `employment_type` |
| A-04 | P1 | `connectors.py:957`（缺薪资分支） | Greenhouse 列表 `metadata` 的 `Pay Transparency Range`（结构化 `currency_range`）从未被读 | live：datadog 键 405/405、非空 221/405；detail `pay_input_ranges` 亦未读 | 新增 `_greenhouse_metadata_currency(metadata)` → `salary_range`（`USD 320,000 - 400,000`），写 `structured_field_sources.salary_range=official_payload` | datadog 单板 +221 条薪资（54.6%）；全库薪资现状 14.16% |
| A-05 | P1 | `connectors.py:1026-1036` | Lever 丢弃 `workplaceType`、`categories.commitment`、`additional`、`salaryRange` | live：palantir workplaceType 309/309、commitment 309/309、additional 309/309 | 分别映射 `workplace_type` / `employment_type` / 薪资（`additional` 走正文抽取，`salaryRange` 直接拼 `{currency} {min}-{max}`） | palantir 单板 +309 工作方式、+309 岗位类型 |
| A-06 | P1 | `connectors.py:1050-1052` | Ashby 丢弃 `workplaceType`（76.2%）、`secondaryLocations`（19.5%）、`employmentType`（100%）、`team`（100%）、`address` | live：openai n=904 分布见 §2 | 直接映射各键；`secondaryLocations` → `additional_locations` | 单板 +689 工作方式、+176 多地点 |
| A-07 | P1 | `connectors.py:1114-1118` | SmartRecruiters 地点用 `city,region,country` 原始码拼接，`country` 是小写代码 → `"New York, NEW YORK, us"`，而 `fullLocation` 是 `"New York, NEW YORK, United States"` | live：ServiceNow 2/2 | 改成 `fullLocation` 优先（`city/region/country` 仅兜底），并对 `country` 做代码→国家名映射 | 全部 SR board 的地点可读性（当前值不假但难看） |
| A-08 | P1 | `connectors.py:1125` | SmartRecruiters `description` 恒 `None`，而 JD 在详情 `jobAd.sections`（列表 `defaultJobAd` 只是 bool） | live：2/2 `defaultJobAd=bool`；detail `jobAd.sections` 存在 | 复用已有 `fetch_detail` 模式（同 Jibe），或按 `postingUrl` 抓 JSON-LD；只对缺 JD 的岗位补 | 全部 SR board 的 JD（现为 0） |
| A-09 | P1 | `connectors.py:1131-1180` | SymphonyTalent 若响应缺 `totalHits`，`total=0`，第一页后即 `break`，无 `source_complete=false` | code L1163–L1171 | `total` 缺失时按"取到空页为止"翻页，并标记 `source_complete` 未知 | 命中缺 totalHits 的租户 |
| A-10 | P1 | `connectors.py:4236-4247` | PublicFeed 单次 GET，无翻页、无 `next` 跟随；`items_key` 与 `results` 都缺失时返回 `[]`（等同空板） | code | 支持 `next_key`/`page_param` 与 `max_pages`；无 items 时抛错 | 命中分页型公共 JSON 源 |
| A-11 | P1 | `connectors.py:4731` | Jibe 详情 URL 硬编码 `https://{host}/careers-home/jobs/{req_id}`，只对默认 Jibe 站点成立 | code；AMD 有 `detail_url_template` 配置可绕开 | 默认改为读 payload 的 `apply_url`/`slug`，模板仅作覆盖 | 新接入 Jibe 租户不会生成错链 |
| A-12 | P2 | `connectors.py:1101-1102` | SmartRecruiters `len(jobs) < totalFound` 直接抛错，整板判失败（可能因匿名可见性差异而非真丢页） | code | 降级为告警：保留已取到的岗位 + `source_complete=false` | 避免"差几条→整板红" |
| A-13 | P2 | `connectors.py:1045` / `L1026` | `data["jobs"]`（Ashby）与 `for j in data`（Lever）无响应类型校验，200 + 错误体时抛 `KeyError`/`AttributeError` | code | 加 `isinstance` 守卫，复用 L936 的写法 | 稳定性 |
| A-14 | P2 | `connectors.py:1023` | Lever `site` = URL 尾段，未去 query；`https://jobs.lever.co/palantir?utm=…` 会拼成无效 board | code（SmartRecruiters 已有 `smartrecruiters_company` 正则，L1057–L1068 可参照） | 抽一个 `lever_site()` 校验器 | 与 2026-09-17 UTM 事故同源 |
| A-15 | P2 | `connectors.py:1944-1947` | Sitemap 用 slug `.title()` 造标题（`sr-software-engineer` → `Sr Software Engineer`），`description=None` | code | 明确标注 `title_source=url_slug`，或对无详情源降低展示权重 | 可审计性 |
| A-16 | P2 | `connectors.py:895-913` + `L957-960` | `_greenhouse_metadata_value` 只跳过布尔；若企业发布"Remote: No"这类文本元数据，`"No"` 会被原样写成 `workplace_type` | code（本次样本未命中） | 对 workplace 值做白名单归一（remote/hybrid/onsite），未知值丢弃 | 防止把 "No" 当工作方式展示 |

## 4. 准确度问题（值错了，不只是缺）

1. **RSS 2.0：地点 = 正文**（`connectors.py:1926`，见 A-01）。这是本轮唯一的"确定错值"：`location` 列会存
   一段 HTML/纯文本，`description` 为空，等于把两列内容对调。
2. **SmartRecruiters 地点字符串降级**（L1114–L1118）：源同时给了 `fullLocation="New York, NEW YORK, United States"`
   与 `country="us"`，连接器选择拼接 `city/region/country`，产出 `"New York, NEW YORK, us"`。
   值是"同一地点的更差表达"，不是假地点，故定 P1 而非 P0。
3. **Greenhouse `offices` 与 `location.name` 的语义差**：detail 里 `location.name="Paris, France"`，`offices` 同时含
   `"Remote - Switzerland"`；连接器只取前者 → 一个可远程在瑞士的岗位在站上表现为纯巴黎岗。属"漏"，但后果是
   **地点展示不完整**（用户按 Remote 筛选会漏掉它），列在此处以区分于"字段缺失"。
4. **Sitemap `_infer_location` 的 `us` 令牌**（L1971）：`("us", "United States")` 用 `(?:^|-|-)us(?:-|$)` 匹配
   slug 尾段，`campus-us-2026`、`funds-us` 这类组织/项目后缀会被判成地点美国；`asia`/`emea`/`europe`
   则把大洲写进 `location`。这是"从 URL 猜地点"，与 runbook §3「不能因为一个未知地点…猜测」相冲突，建议加
   白名单或直接禁用短令牌。
5. **Greenhouse URL 兜底 + `url_hash` 先匹配会合并岗位**（`connectors.py:990` + `services.py:861`）：
   `j.get("absolute_url") or source_url` 一旦取不到 `absolute_url`，整板岗位共享同一 URL；而 `upsert_job`
   先按 `url_hash` 查已有岗位，后按 `external_job_id` → 后续岗位会命中第 1 条并被覆盖。**前置条件**：
   源缺 `absolute_url`（本次 3 个 board 均 100% 有值，故未触发）。列为 P2 观察项。
6. **Jibe 标签位语义未校验**（L4750–L4759）：`tags2`/`tags3` 拼成 `"min - max"`。本次 AMD 数据自洽
   （164,500 → 235,000），但同一行 `tags5` 还有第三个金额；若某租户用 `tags3` 存币种或频率，拼接就会产生
   `"USD $/Yr. - USD $/Yr."` 这类错值。建议先校验"两个标签都含金额且 min ≤ max"再拼。

## 5. 已查无问题（避免重复审计）

- **Ashby 不会把下架岗位当在招**：openai 904 条中 `isListed=false` 为 **0**；连接器未过滤该标志但目前无后果。
  建议保留观察，不要为它写过滤逻辑（会误杀）。
- **Jibe 没有内部岗位泄漏**：AMD 100 条中 `external=False` 100/100、`internal=False` 100/100、
  `searchable=True` 100/100、`applyable=True` 100/100。这些旗标本次是"恒值"，不构成可用过滤条件。
- **Greenhouse 截止日期不是采集器 bug**：`application_deadline` 键在列表 payload 里存在且 L963–L965 已读取，
  非空 0/30。全库 0.20% 的截止日期覆盖率来自"雇主不发布"，与 `docs/job-deadline-coverage-2026-12-07.md` 一致。
- **Jibe 薪资拼接与 runbook 记录一致**：`tags2/tags3` → `"USD $164,500.00/Yr. - USD $235,000.00/Yr."`，
  与 `docs/job-company-field-execution-log.md:355` 的 AMD 抽样一致，无需重修。
- **SmartRecruiters `ref` 处理正确**：实测 `ref` 为字符串 URL，且指向 `api.smartrecruiters.com`（不含
  `jobs.smartrecruiters.com`），代码 L1110–L1113 正确跳过并落到
  `https://jobs.smartrecruiters.com/{company}/{id}`。
- **Ashby / Jibe 翻页**：Ashby 单次调用即全量（openai 904 全返回）；Jibe `totalCount=1214`、`seen_ids`
  与 `reported_total` 对齐，截断风险已由 `source_complete` 表达。
- **Lever 单次返回全量**：palantir 309 条一次返回，无隐藏分页，`mode=json` 下不需要 `limit/offset`。

## 6. 局限与未验证

1. **标准化层源码不在本仓库**：`deploy/collector/` 只有 `connectors.py / services.py / bulk_poll.py /
   janitor.py / bulk_boards.py`；`app.structured_extract`（`extract_structured_fields`、`_normalize_compensation`）
   与 `app.models.Job.DATE_POSTED_ALIASES` 均缺，因此"连接器没写这个字段"之后的**下游兜底**无法逐行确认。
   本文所有"采集器提取 ❌"均指**连接器未写入**；是否有通用别名捞回，标注为待验证的只有
   Ashby `employmentType`（`services.py:764` 别名表含该键）与 SmartRecruiters `releasedDate`。
2. **SmartRecruiters 样本极小**：ServiceNow `totalFound=2`（2026-09 曾为 639），Ubisoft/Visa 均返回 0。
   表中 SR 的百分比不应外推；结论以"代码路径缺失"为主。
3. **Rss / Sitemap / PublicFeed / SymphonyTalent 无线上样本**：这四类的 board 清单在上游数据库里，
   本仓库无只读连接，故仅做代码分析，未做 payload 实测。
4. **Ashby 薪酬结论是"源没有"而非"采集器丢"**：openai/ramp/linear 三板 n=934 中 `compensation*` 键出现 0 次；
   简报提到的 `compensationTierSummary` 在该 public posting-api 上不存在（`src/lib/job-connectors/ashby.ts:66`
   读同一键，属该端点的死代码，供主会话参考）。
5. **Greenhouse `pay_input_ranges` 只在 `/jobs/{id}`**：列表接口 405 条全部为空数组；本文的 54.6% 来自
   `metadata.Pay Transparency Range`，两者是不同的字段，不要混用。
6. **一次 404 未计入失败**：Lever `mistral` board 返回 404（非有效 board），已排除出样本；全程无 403/429。
7. 采样时刻：2026-12-14 11:20–11:40 CST。招聘源每日变动，比例随季节漂移。

---

## 附录 A：复现命令

探测脚本为临时只读脚本（`tmp/ats_probe.py`、`tmp/ats_evidence.py`、`tmp/ats_followup.py`、`tmp/ats_last.py`），
不写库、不写生产。统一请求头 `User-Agent: Liorvix collector audit`，每次请求前置 `sleep 1.05`，
403/429 立即 `Stop` 并记录。

```powershell
# 1) 四个 vendor 的字段存在率（每 vendor ≤3 board）
python tmp\ats_probe.py greenhouse     tmp\greenhouse.json   # cloudflare / stripe / datadog
python tmp\ats_probe.py lever          tmp\lever.json        # palantir / leverdemo / mistral(404)
python tmp\ats_probe.py ashby          tmp\ashby.json         # openai / ramp / linear
python tmp\ats_probe.py smartrecruiters tmp\sr.json           # ServiceNow / Ubisoft / Visa
python tmp\ats_probe.py jibe           tmp\jibe.json          # careers.amd.com

# 2) 聚合为表格
python tmp\ats_agg.py tmp\greenhouse.json tmp\sr.json tmp\jibe.json

# 3) 具体取值证据（Lever 工作方式/薪资正文、Ashby 多地点）
python tmp\ats_evidence.py lever tmp\ev-lever.json

# 4) Greenhouse metadata 与 detail 对照（pay_input_ranges 只在 detail）
python tmp\ats_followup.py greenhouse tmp\fu-gh.json
python tmp\ats_gh_pay.py   tmp\gh-pay.json

# 5) 最后一轮：Greenhouse 薪资覆盖率、SR 列表 vs 详情、Ashby 旗标分布
python tmp\ats_last.py     tmp\last.json
```

等价的最小手工请求（可直接粘贴）：

```powershell
$ua = @{ 'User-Agent' = 'Liorvix collector audit' }
Invoke-RestMethod -Headers $ua 'https://boards-api.greenhouse.io/v1/boards/datadog/jobs?content=true'
Invoke-RestMethod -Headers $ua 'https://boards-api.greenhouse.io/v1/boards/datadog/jobs/6572669?pay_transparency=true'
Invoke-RestMethod -Headers $ua 'https://api.lever.co/v0/postings/palantir?mode=json'
Invoke-RestMethod -Headers $ua 'https://api.ashbyhq.com/posting-api/job-board/openai'
Invoke-RestMethod -Headers $ua 'https://api.smartrecruiters.com/v1/companies/ServiceNow/postings?limit=2'
Invoke-RestMethod -Headers $ua 'https://api.smartrecruiters.com/v1/companies/ServiceNow/postings/744000166240314'
Invoke-RestMethod -Headers $ua 'https://careers.amd.com/api/jobs?limit=100&page=1'
```
