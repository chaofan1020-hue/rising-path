# 岗位采集器准确度 / 完整度审计（2026-12-14）

> 性质：只读审计。未改任何源码、未写任何库、未重启服务。
> 范围：上游采集器（`deploy/collector/`，30 个 Connector 类）+ 本站 TS 解析/标准化层（`src/lib/job-connectors/`、`jobs-feed.ts` 等）+ 写入与生命周期（`services.py`、`bulk_poll.py`、`janitor.py`）。
> 方法：6 组并行审计（A–F），A–E 为「读源码 + 线上真响应抽样 / 本地执行验证」，F 为生产库只读查询。分项报告见
> `docs/research/collector-audit-2026-12-14/`，本文只做汇总、排序与修正。
> 证据类型逐条标注：`code` 读源码、`live` 线上真实响应、`replay` 用线上响应回放采集器逻辑、`run` 本机执行、`db` 只读查询、`doc` 既有文档。

---

## 0. 结论

1. **提升空间很大，而且主因不是「源里没有」，是「源里有、采集器没读」。** 实测到了可以直接拿、却完全没被读取的结构化字段：Greenhouse 薪资键（datadog 单板 405 条中 221 条有金额，54.6%）、Lever 工作方式/雇佣类型（palantir 309/309）、Ashby 工作方式（openai 689/904，76.2%）、Workday `remoteType`/`timeType`/`startDate`（两租户实测有值）、JSON-LD 的 `baseSalary`/`validThrough`/`datePosted`。这些字段**不需要多一次请求**，只改映射。
2. **比「缺字段」更该先修的是「错值」。** 已确认会展示错值的路径 7 条（§3），其中 Phenom 详情把干净地点写成碎片串、Workday `Flex` 被当地点推成 Onsite、本站把 `Part-time` 判成社招、`Contract` 原样写进中文枚举列 —— 这几条都是「用户在页面上看到错误信息」，优先级高于覆盖率。
3. **生命周期存在批量误关风险。** 上游把「fetch 成功但只拿到一部分」当作完整快照，并据此关闭没出现的岗位；单行解析异常（标题空/URL 缺 scheme）既不进 `seen_ids`，又参与关闭分母。一次坏翻页即可把在招岗位整批关掉（§5）。
4. **截止日期只有 0.20%，不是「采集不到」，是逐层被削。** ATS 车道不抓详情（约 25.9 万行 list-only）、`valid_through` 写库时不保留空值、上游「截止日期合理性」与本站「信任门禁」两次过滤 —— 源头有值也会被清成 null（§5）。
5. **F 组的「生产库停更 21 天」是误判，必须在此纠正**：它连的是**归档的 v2 `public.jobs` 表**（23.06 万行、冻结在 2026-11-23），不是线上在用的 `jobs_v3`。线上目录约 55 万条且在更新（sitemap 22 个分片、`lastmod` 到 2026-12-14T03:27Z；12-08 基线样本 id 为 67 万段，F 样本 id 为 23 万段）。F 的覆盖率数字**不能当现状**，但它暴露的脏值形态与本文的代码结论互相印证。
6. **补测了两层「现状」后，优先级变了**（§9）：在上游 feed 的 12,893 条与线上 128 个岗位页里，最严重的不是「某字段缺」，而是 **`country` 51.3% 被填成州代码/城市**、**薪资 96% 的非空值不可直接展示**、**Greenhouse 的 ATS 车道整批是空壳（JD 100% 空）**、**JSON-LD 不输出薪资与截止日期**。这四条都直接影响筛选、展示和搜索可见性。

---

## 1. 一句话取舍

| 问题类型 | 现状 | 本轮判断 |
|---|---|---|
| 结构化字段可得但没读 | A/B/C 组实测到 10+ 个 | **先做，成本最低，收益按 board 可量化** |
| 反推/启发式导致的错值 | D 组已用输入输出对证实 | **先做，属于「错值」而非「缺值」** |
| 详情覆盖不足 | ATS 车道不抓详情，25.9 万行 list-only | 结构化字段补完后再做，成本高 |
| 截止日期 | 0.20%，多层削值 | 先修「不该清空」，再谈覆盖率 |
| 生命周期误关 | 代码路径存在，无线上计数 | 加守卫即可，风险收益比最高之一 |

---

## 2. 覆盖矩阵：源里有 vs 采集器提取（实测）

> 分母均为 2026-12-14 线上真实响应；`—` = 源里本来没有；`❌` = 源有但连接器未读取/未映射。

| 采集器 | 样本（live） | 工作方式 | 雇佣类型 | 薪资 | 截止日期 | 上架日期 | 多地点 |
|---|---|---|---|---|---|---|---|
| Greenhouse | datadog 405 条 | 源无结构化字段 | **405/405 `Time Type` ❌** | **键 405/405、有金额 221（54.6%）❌** | 键在、非空 0 | ✓ | `offices` ❌ |
| Lever | palantir 309 条 | 连接器未写，但**下游别名表接住（feed 实测 100%）** | **`commitment` 未进别名表（feed 仅 21%）** | `additional` 309/309 含薪资段；feed 薪资 55.1% 但有效值 50.8% | 源无 | ✓ | `allLocations` ❌ |
| Ashby | openai 904 条 | **689/904（76.2%）**；feed 实测 97.6% | **下游别名接住（feed 100%）** | 0（源确实没有） | 源无 | ✓ | `secondaryLocations` 176（19.5%）❌ |
| Workday | workday 364 / zillow 219 | **`remoteType` 有值 ❌**（列表也未映射） | **`timeType` 有值 ❌** | 租户未开，未验证 | `endDate` 两租户无，代码无分支 | **`startDate` 绝对日期有值 ❌，仅用相对 `postedOn`** | `additionalLocations` 未读 |
| Phenom | BCG 959 / Cisco 1447 | 列表偶尔有、详情 `RemoteType` **详情不取 ❌** | 列表 `type` ✓、详情不取 ❌ | 详情 `compensationRange` ❌ | 源无 `validThrough` | ✓ | `multi_location` 列表有、**详情修复后丢弃 ❌** |
| Oracle HCM | JPM 6136 / Lazard 39 | 连接器能取，但 **feed 实测仅 1.1%** | 同上，**feed 仅 1.6%** | **feed 仅 0.6%** | 同上，feed 0.4% | ✓ | `secondaryLocations` ✓ |
| SmartRecruiters | ServiceNow 2 条（样本小） | 列表无 | `typeOfEmployment` 有 ❌ | 列表/详情均无 | 源无 | `releasedDate` 有 ❌ | — |
| Official（JSON-LD） | 代码 | `jobLocationType` ❌ | `employmentType` ❌ | **`baseSalary` ❌** | **`validThrough` ❌** | **`datePosted` ❌** | `addressRegion` ❌ |
| Accenture | 1116 条 | `remoteType` 在 payload ❌ | `employeeType` ❌ | — | — | `postedDateText` ❌ | ✓ |
| Amazon | TLS 拦，未取到 | `is_remote` ❌ | `job_schedule_type` ✓ | `pay_range` ❌ | — | ✓ | `locations[]` ✓ |
| Apple | US+CA 全量对账 | `homeOffice` ❌ | `apple_job_type`（实为投递管道，非雇佣类型） | 详情可能有 ❌ | — | `postDateInGMT` ✓ | 拼接后被 500 字静默截断 |
| Meta | 1421 条 | — | — | 部分州在详情，未结构化 ❌ | — | 源无 | `locations[]` ✓ |
| IBM | 5122 条 | ✓ | `field_keyword_18` 是职级，非雇佣类型 | — | `expiredate` 是占位（+4 年），不采 ✓（正确） | ✓ | — |

**读法**：Greenhouse / Lever / Ashby / Workday 四家的缺口是「映射一行的事」；SmartRecruiters 是「少一次详情请求」；Official 是「JSON-LD 标准字段一个都没取」。
**校准（G 组实测 feed 后）**：`services.py:755-780` 的别名表会把 payload 里的 `workplaceType`/`employmentType` 拉回标准列，所以 Lever/Ashby 的「工作方式/雇佣类型」在 feed 里是有值的（Lever 工作方式 100%、Ashby 雇佣类型 100%）；真正的洞是 Lever 的 `commitment`、Greenhouse 的 ATS 车道、Oracle 的详情车道（见 §10）。

---

## 3. 准确性：会展示错值的 7 条（优先修）

| # | 现象 | 输入 → 实际输出 | 位置 | 证据 |
|---|---|---|---|---|
| 1 | **Phenom 详情把干净地点写成碎片串**，且因「更长者胜」必然覆盖列表值 | `Bangkok, Bangkok, Thailand` → `Bangkok, Bangkok, Thailand; Bangkok, Bangkok; Thailand; Bangkok` | `connectors.py:542-549` + `services.py:1813-1815` | `replay`（BCG / Cisco 线上真响应） |
| 2 | **Workday `Flex`（混合）被当地点推成 Onsite** | `remoteType=Flex`、`USA, IL, Chicago` → 页面显示 Onsite | `connectors.py:2718-2736` | `live` + `code` |
| 3 | **RSS 2.0 把正文写进「地点」，同时把正文置空** | `<description>` → `RawJob.location`，`description=None` | `connectors.py:1926-1927` | `code`（P0，命中所有 RSS 2.0 源） |
| 4 | **本站把 `Part-time` 判成「社招」，把 `Contract` 原文写进中文枚举列** | `Part-time` → `社招`；`Contract` → `employment_category='Contract'` | `jobs-feed.ts:518-525, 640-644, 740-741` | `run` |
| 5 | **工作方式不处理否定式** | `This role is not remote` / `No remote work` → `Remote`；`New York Office` → `On-site` | `utils.ts:74-80`；`phenom.ts:55-64` | `run` |
| 6 | **非薪资金额被当薪资** | `USD 2,500 referral bonus`、`$50 monthly wellness stipend` → `salary_range` 整段 | `utils.ts:403-410` | `run`（该函数无任何测试） |
| 7 | **斜杠日期一律按美式解释** | `05/12/2026`（UK 语义）→ `2026-05-12` | `job-deadline.ts:133-140` | `run` |

附加（F 组在归档 v2 表里确认、`jobs_v3` 待复核的值污染形态）：`workplace_type`/`employment_type` 混入多行正文（963 / 700 条），`experience_min > max`（168 条）。这类问题只要解析层没有值域白名单，就会再次产生，建议一并加白名单（remote/hybrid/onsite、Full-time/Part-time/Intern/Contract），非法值置 null 而不是截断保留。

---

## 4. 完整度：按 ROI 排序的提升项

| 优先级 | 采集器/层 | 改动 | 预期收益（可量化口径） | 成本 |
|---|---|---|---|---|
| **P0** | Greenhouse（上游） | 读 `metadata.Pay Transparency Range`（`currency_range`）与 `Time Type`/`Early Career Time Type` | 单板 datadog：+221 条薪资（54.6%）、+405 条雇佣类型；本站 TS 已能取到（`greenhouse.ts:61-66`），直接回移 | 低（1 个函数） |
| **P0** | 本站标准化层 | `employment_category` 优先取连接器值，未命中回落「未知」而非原文；`Part-time` 单独映射 | 影响 100% feed 行；消除英文枚举污染 | 低 |
| **P0** | 上游生命周期 | 「成功但短」不再视为完整快照；invalid 行不进关闭分母；关闭文案正则加正文长度约束 | 消除批量误关（§5） | 低-中 |
| **P1** | Workday（上游） | 映射 `remoteType→workplace_type`、`timeType→employment_type`、`startDate→posted_at`、`endDate→valid_through`（先抽样确认哪些租户暴露） | 最大企业源（账本口径 54 租户）；工作方式/雇佣类型/日期一次性补齐 | 低 |
| **P1** | Lever（上游） | 映射 `workplaceType`、`categories.commitment`、`additional`（薪资文本）、`categories.allLocations` | palantir 单板：+309 工作方式、+309 雇佣类型、薪资文本可得 | 低 |
| **P1** | Ashby（上游） | 映射 `workplaceType`（76.2%）、`employmentType`（100%）、`secondaryLocations`（19.5%）、`team` | openai 单板 +689 / +904 / +176 | 低 |
| **P1** | Official JSON-LD（上游） | 直接取 `baseSalary`、`validThrough`、`datePosted`、`employmentType`、`jobLocationType` | 所有走 JSON-LD 的板一次性提升三项覆盖率 | 低 |
| **P1** | SmartRecruiters（上游） | 列表 `defaultJobAd` 只是布尔 → 必须逐岗抓 `/postings/{id}` 的 `jobAd.sections` | 该源 JD 从 0 → 100%（样本小，先小批验证） | 中（请求量×岗数） |
| **P1** | Phenom（上游） | 详情整体并入 payload（照 `fetch.ts:269-304`），再取 `RemoteType`/`type`/`compensationRange`/`multi_location`；详情地点不要覆盖列表 | 地点错值归零 + 工作方式/雇佣类型从「碰运气」变「必得」 | 中 |
| **P1** | 截止日期链路 | 写库保留已有 `valid_through`（`job-sync.ts:455-457` 现在每次清空）；详情补抓定向到「无截止日期」行（`include_structured_missing` 已有但默认关） | 0.20% 的结构性原因之一；不改口径也能止跌 | 低-中 |
| **P1** | 多地点 | 保留 `string[]` 到最后，别先 join 成单串再靠「逗号段数」猜 | Ashby 63% 多地点、地区筛选准确率 | 中 |
| **P2** | Sitemap / PublicFeed | 支持 `sitemapindex` 递归；分页 JSON 源支持 `next`/`page` | 目前会静默返回 0 条（空板） | 低 |
| **P2** | ICIMS / Bain / Official / Meta / Accenture / Apple / Amazon | 翻页、详情通道、`pay_range`、`standardWeeklyHours`、`yearsOfExperience` 等长尾映射 | 长尾，逐项小 | 中 |
| **P2** | 地区闸门 | 地点为空/占位符/多办公点无国家时**不要丢岗位**，标 `region=null` | 抽样中 Greenhouse 3/30、Ashby 部分被误丢（受 `JOBS_FEED_REGION_FILTER` 取值影响，见 §7） | 低 |

> 路径说明：上游指 `deploy/collector/connectors.py`（服务器 `/opt/global-jobs/app/`，`47.83.172.45`）；本站指 `src/lib/`。

---

## 5. 链路级结构问题（比单点字段更值得先定策略）

1. **详情车道对 ATS 基本关闭**：`DETAIL_PAGE_SOURCES` 不含 greenhouse/lever/ashby，批量车道固定 `fetch_content=False`，落库 `is_list_only=True`。按账本「ATS OPEN 258,653」估算，约 **25.9 万行**没有详情正文通道，也就拿不到只出现在详情里的薪资/截止日期（`services.py:1449-1456`、`bulk_poll.py:425`）。
2. **一次「成功但短」的抓取能批量关岗**：`fetched_count > 0` 即 `source_complete=True`，未出现的旧岗位被判 `source_missing_on_complete_crawl` 关闭；单行 `invalid` 只 `continue`，不进 `seen_ids`，同轮被判缺失（`services.py:1053-1063, 1181-1185, 1373-1394`）。
3. **详情值会被列表刷新覆盖，而证据列不更新**：结构化字段「空值才填」，但顶层 payload 是 `{**existing, **incoming}` 无条件覆盖，`structured_field_sources` 仍写着 `official_payload` —— 下游信任门禁会放行更差的值（`services.py:804-815, 908-918`）。
4. **截止日期被削三次**：上游合理性过滤 → 本站信任门禁 → 写库不保留空值（`services.py:697-711`、`jobs-feed.ts:604-629`、`job-sync.ts:455-457`）。
5. **`employment_category` 算两遍，后一遍更差**：连接器基于 JD 的分类被 `inferJobType` 用标题覆盖，未命中时把原始英文写进枚举列（`jobs-feed.ts:518-525`）。
6. **「未知」与「缺失」没有统一语义**：连接器写 `'未知'`、feed 写 `'unknown'`、展示层再折叠成「未注明」，覆盖率统计因此系统性偏高（`utils.ts:89`、`jobs-feed.ts:574`、`job-display.ts`）。
7. **两套解析器并存且结论不一致**：同为公司官网，上游 Python 与本站 TS 在 Phenom 上差 6 个字段（TS 更全，B 组 §5 有对照表）。建议把 TS 的映射策略作为上游的参照实现，避免长期双维护、双标准。

---

## 6. 已确认「不是问题 / 别投入」

- **JD 正文不是瓶颈**：v3 抽样 96–100% 非空且 ≥200 字（F 组在归档表同结论），只有 Workday 约 3.6% 真空。
- **Ashby 没有薪资可提**：openai/ramp/linear 934 条中 `compensation*` 键 0 次；`src/lib/job-connectors/ashby.ts:66` 读的 `compensationTierSummary` 在公开 posting-api 上不存在，属死代码。
- **Greenhouse 截止日期不是 bug**：`application_deadline` 键在，非空 0/30；全库 0.20% 来自雇主不发布。
- **LLM 不会覆盖官方值**：`PROMOTABLE_COLUMNS` 只有 `workplace_type`、`experience_min_years`，且仅在空值时写；`salary/valid_through/sponsorship/is_active` 明确排除。风险只在 `requirements_structured.sections` 被 LLM 替换。
- **既有测试基线是绿的**（连接器 5×20 夹具、location、employment-kind、deadline、jd-cleaner、llm 两个均 PASS），唯一红灯是 `test-jobs-feed-location.ts` 依赖环境变量（默认配置下必红），与数据无关，但会掩盖同类「静默返回 null」的问题。
- **翻页与去重**：Ashby 单次全量、Jibe 有 `seen_ids` 对账、SmartRecruiters `ref` 处理正确、`is_active`/`is_closed` 无矛盾。

---

## 7. 待确认（进入实施前必须先钉死）

1. **生产 `jobs_v3` 按来源拆分的覆盖率没有测到**。`.env.production.local` 指向的 Supabase 项目里只有归档的 `public.jobs`（F 组已证明），线上 `jobs_v3` 在另一实例。需要一个只读脚本：按 `source_url` 主机归类，统计薪资/截止日期/工作方式/雇佣类型/经验/正文非空率 —— 这是后续所有「提升了多少」的验收基线。
2. **部署版本与仓库副本是否一致**。`deploy/collector/README.md` 声明「参考副本与服务器一致」，最后记录到 2026-12-02；之后线上是否有改动未知，改代码前先 `diff`。
3. **`JOBS_FEED_REGION_FILTER` 的生产取值**。仓库 env 未设（默认 `target`，会丢非目标地区与地点未知的岗位），但线上目录存在日本/印度岗位，说明生产可能是 `all`。两种取值下 D-01 的严重度差一个数量级。
4. **Workday 哪些租户暴露 `endDate`/`payRate`**：54 个租户里没有抽样到，不能承诺截止日期收益。
5. **`app/structured_extract.py` 不在本仓库**：上游「连接器没写字段」之后是否还有通用别名兜底，无法逐行确认（A 组已把相关性列进局限）。

---

## 8. 建议的落地顺序

**第一批（1–2 天，全部是映射/守卫，不改架构）**
1. Phenom 详情地点不再覆盖列表地点 + `multi_location` 落数组（错值）。
2. RSS 2.0 的 `location`/`description` 对调修正。
3. Workday `remoteType`/`timeType`/`startDate` 映射。
4. 本站 `employment_category` 不被覆盖、`Part-time` 修正。
5. 生命周期三守卫：短快照不关、invalid 行不参与关闭、关闭文案加正文长度约束。

**第二批（3–5 天，覆盖率）**

6. Greenhouse 薪资 + Time Type；Lever 三项；Ashby 三项；Official JSON-LD 五项。
7. `valid_through` 写库保留 + 定向详情补抓开关打开（先 1 个低风险源试跑）。
8. 多地点结构化保留；地区闸门改为「明确非目标才丢」。

**第三批（结构性）**

9. ATS 车道详情回填的独立批次（按 `is_list_only` 与「无薪资/无截止日期」优先）。
10. SmartRecruiters 详情、Phenom 详情整体并入、值域白名单。
11. 统一「未知 vs 缺失」语义与审计口径（`audit-job-fields.ts` 现在把 `未知`/`experience=0` 当有值，数字系统性偏高）。

**每条的验收口径**：固定 board 的「字段非空率 before/after」+ 错值样本归零 + 补测试（`test-job-connectors`、`test-job-location`、`test-jobs-feed-location`、新增 `extractSalary` 负例），并且在 `jobs_v3` 只读抽样里复核，不以归档表数字交差。

> 排期前按 `AGENTS.md` 在 `docs/MASTER-PLAN.md` §4 登记任务卡；本报告只做诊断与优先级，不代替任务卡。

---

## 9. 线上现状实测（G / H，2026-12-14 12:00 前后）

> 口径说明：G 打的是**上游 feed**（`hfscareer.com/collector-api`，`scope=ats` 7,500 条 + `scope=all` 5,000 条 + 3 个定向 board 393 条 = **12,893 条 / 251 board**），它是 `jobs_v3` 的唯一数据来源；
> H 抓的是**线上岗位页** 128 个（sitemap 8 个分片各 16 条，id 4,311–716,038），是 `jobs_v3` 的展示出口。
> 两者都不是直接 `SELECT jobs_v3`，但分别代表「写进去的」与「用户拿到的」，可以直接用于定位现状缺口。

### 9.1 feed 侧：按来源的现状（ATS 轨 7,893 条）

| 来源 | n | 薪资非空 / 有效 | 截止日期 | 工作方式 | 雇佣类型 | 上架日期形态 | country 异常 | JD 空 |
|---|---|---|---|---|---|---|---|---|
| lever | 6,967 | 55.1% / 50.8% | 0.0% | 100% | 21.0% | **100% 毫秒纪元串** | **54.9%** | 1.5% |
| greenhouse | 803 | **0.0% / 0.0%** | 0.5% | 3.6% | 58.8% | 100% ISO | 28.1% | **100%** |
| ashby | 123 | 19.5% / 0.8% | 0.0% | 97.6% | 100% | 100% ISO | 0% | 0% |
| 合计 | 7,893 | 48.9% / 44.9% | 0.1% | 90.2% | 26.1% | 88.3% 毫秒串 | **51.3%** | 11.5% |

legacy 轨（5,000 条）：workday 3,094（薪资 25%、**上架日期 98.9% 是 `Posted N Days Ago`**、JD 56.7% 只有 8–37 字 teaser）、oracle_hcm 856（**薪资 0.6%、工作方式 1.1%、雇佣类型 1.6%**）、avature 239（**截止日期 28.9% 有真实日期**，推翻「五家恒 0」）、greenhouse 186（薪资 43.5%、JD 7,362 字）。

### 9.2 页面侧：128 个岗位页的出口质量

| 指标 | 实测 | 说明 |
|---|---|---|
| JSON-LD `JobPosting` | 128/128 | 合法，但只有 11 个字段 |
| `baseSalary` / `validThrough` / `jobLocationType` | **0 / 0 / 2** | 搜索与 AI 抓取完全看不到薪资、截止日期、远程标记 |
| 展示层薪资 | 25/128（19.5%） | **其中 24 条不可直接展示**：19 条 `$$` 双前缀、3 条原始 API 串、2 条丢首位 |
| 截止日期 | 0/128 | 与 0.20% 基线同向 |
| Sponsor 有结论 | 11/128（8.6%） | unknown 91.4% |
| 工作方式 / 雇佣类型 | 45.3% / 46.9% | 值域分别有 14 / 13 种写法，含 2 条 JD 句子碎片、`['Full-time']` |
| JD 正文 | 128/128，p50=4,302 字 | 最健康字段 |
| 来源差异（关键） | workday 薪资 50%、greenhouse 8%（但 60% 的 JD 里写着金额）、lever 工作方式 100% | greenhouse 是「有金额、没提取」 |

### 9.3 因此新增/上调的提升项

| 优先级 | 问题 | 证据 | 改法 | 收益 |
|---|---|---|---|---|
| **P0** | `country` 被填成州代码/州名/城市：ATS 轨 51.3%、legacy 轨 18.0%（`Lisle, IL`→`IL`、`San Francisco, California`→`California`） | feed 实测 | 只接受 ISO-3166 国家或别名；州代码降级写 `region/state` | 地区筛选、国家 facet、分层规则全部依赖它 |
| **P0** | 薪资垃圾值 626 条（`","` 455、截断 `"$7"` 171）；同一字段 ≥4 种串形（含 `max` 在 `min` 前） | feed 实测 | 解析后校验「数字 + 周期」，失败写 null；统一序列化 | 覆盖率统计不再虚高，前端不再吃错值 |
| **P0** | 展示层 24/25 条薪资不可直接展示 | 页面实测 | 展示前按「区间/币种/周期」归一，失败不展示 | 19.5% 的薪资从错值变正确值或不展示 |
| **P0** | Greenhouse ATS 车道空壳：803 条 JD 全空、薪资 0、`is_list_only=100%`；同厂 legacy 43.5% 薪资 | feed 实测 | 这条车道走 `content=true` 详情；或至少补 `Pay Transparency Range` | +803 条 JD，约 +43% 薪资 |
| **P1** | JSON-LD 缺 `baseSalary`/`validThrough`/`jobLocationType` | 页面实测 | 把展示层已规范化的值映射进去，不可解析的不输出 | 薪资与远程标记进入搜索/AI 可见面 |
| **P1** | 上架日期三种形态：毫秒串 88.3%、`Posted N Days Ago` 98.9%、date-only 20.7% | feed 实测 | 上游统一 ISO-8601；相对串在采集时刻换算成绝对时间 | 排序、新鲜度、`posted_older_180d` 可信 |
| **P1** | 枚举未归一：`employment_type` 13 种、`workplace_type` 14 种，含 JD 碎片与 `['Full-time']` | feed + 页面 | 落库前白名单，非法值置 null | 筛选桶不再重复，页面不再出现乱码 |
| **P1** | Oracle 结构化字段近乎为零（薪资 0.6%、工作方式 1.1%、雇佣 1.6%），与「连接器能取详情」矛盾 | feed 实测 | 查详情车道是否覆盖 oracle（`detail_status` 分布） | 8.2% 的岗位量 |
| **P2** | feed 顺序按 vendor 聚簇：前 7,500 条 lever 占 92.9%，其余 6 家 ATS 0 条 | feed 实测 | 排序轮转，或提供 `source_type` 过滤（当前 `scope=ats` 下被忽略） | 有界翻页的消费方不再只看到 lever |
| **P2** | `feed_updated_at` 冻结在 11-24，7,500 条 ATS 行 0 条 ≥ 12-01 | feed 实测 | 若将来用 `since=` 增量，会空转；先确认语义 | 预防性 |
| **P2** | 申请按钮 128/128 都是站内 `/api/jobs/{id}/open`，HTML 无外链域名 | 页面实测 | 外链域名写进可观测属性 | 来源归因与审计 |

**校准结论**：A/B/C 组「连接器没写」的判断在 feed 层**部分被下游别名表接住**（Lever/Ashby 的工作方式与 Ashby 的雇佣类型），真正没有被接住的是 Lever `commitment`、Workday `remoteType/timeType/startDate`（feed 里仍来自正文推断或无值）、Greenhouse 的 ATS 车道、Oracle 的详情车道。后续排期以本节为准，§4 的「按 connector 计」只作为定位手段。

---

## 附录：分项报告

| 组 | 文件 | 覆盖 |
|---|---|---|
| A | `docs/research/collector-audit-2026-12-14/A-json-ats.md` | Greenhouse / Lever / Ashby / SmartRecruiters / SymphonyTalent / RSS / Sitemap / PublicFeed / Jibe |
| B | `docs/research/collector-audit-2026-12-14/B-enterprise-sites.md` | Phenom / Oracle HCM / Eightfold / Avature / TalentBrew / Beesite / TalentGateway / ICIMS / Shopify / McKinsey / Bain / GS / Rothschild / Official |
| C | `.../C-workday-bigtech.md` | Workday + Amazon / Google / Microsoft / Apple / Meta / IBM / Accenture + 限流补丁 |
| D | `.../D-ts-normalization.md` | 本站连接器、`normalizeFeedItem`、地点/薪资/经验/截止日期解析、LLM 兜底 |
| E | `.../E-write-lifecycle.md` | `services.py`、`bulk_poll.py`、`janitor.py`、feed 消费端、误关路径 |
| F | `.../F-db-coverage.md` | 生产库只读聚合（**归档 v2 表**，覆盖率数字不可当现状，脏值形态可参考） |
| G | `.../G-feed-live.md` | 上游 feed 12,893 条：按来源覆盖率、垃圾值、日期形态、country 异常、审计断言校准 |
| H | `.../H-live-pages.md` | 线上 128 个岗位页：JSON-LD 字段、展示层薪资错值、枚举脏值、来源差异 |
