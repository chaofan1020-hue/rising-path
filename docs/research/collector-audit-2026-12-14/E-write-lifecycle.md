# E：上游写入/标准化层与生命周期判定 审计（2026-12-14）

> 范围：`deploy/collector/services.py`（2,134 行）、`deploy/collector/bulk_poll.py`（542 行）、
> `deploy/collector/janitor.py`（220 行）、`scripts/sync-jobs-feed.ts`（29 行）、
> `src/lib/job-feed-orchestrator.ts`（614 行），以及消费端实际做映射的
> `src/lib/jobs-feed.ts` / `src/lib/job-sync.ts`（**超出简报点名的两个文件**，但
> 「拉 feed 时丢不丢字段」的答案只在这里，故一并读、并标注）。
> 全部结论来自读代码（code）；未连接任何数据库、未执行任何脚本。凡标「估算」的都没有实测。

## 0. 结论摘要

1. **上游「完整采集」的门槛几乎等于「这次 fetch 没抛异常」**。`_source_count_observation`
   对除 `official` 以外的所有来源，在 `fetched_count > 0` 时直接把 `canonical = fetched_count`
   并把 `source_complete` 判为 `True`（`services.py:1053-1063`），于是
   `coverage_warning` 不会产生、关闭门禁打开（`services.py:1373-1394`）：**任何「成功但只返回
   一部分」的翻页，都会把没出现的老岗位判为 `source_missing_on_complete_crawl` 关掉**。
   这是本层最大的误关来源（P0，code）。
2. **单行解析异常会被「静默跳过 + 关闭」双重惩罚**：`_listing_state` 判 `invalid` 的行只计入
   `rejected_count` 后 `continue`（`services.py:1181-1185`），既不进 `seen_ids`，也不阻断本轮
   关闭（`services.py:1379`）；标题为空/变成 `Untitled`/`Job`/`Position`、URL 缺 scheme 的解析
   退化，都会让**仍在招的岗位被关**（P0，code；触发概率取决于 connector 解析质量，见 A/B/C 组）。
3. **详情页是唯一能补薪资/截止日期的入口，而这条入口对 ATS 大批量车道基本关闭**：
   `DETAIL_PAGE_SOURCES` 不含 `greenhouse/lever/ashby`（`services.py:1449-1456`），批量车道
   又固定 `fetch_content=False`（`bulk_poll.py:425`）→ 落库 `is_list_only=True`
   （`bulk_poll.py:232`）。按 11-30 账本「ATS OPEN 258,653 + 5,084 board」，这批行既没有
   详情正文，也没有走 `repair_job_details` 的资格（`services.py:1685-1692`）（估算影响面：
   约 25.9 万行，占 active 的 6 成上下）。
4. **字段冲突规则是「先到先得」，而 payload 合并是「后到覆盖」**，两者相反：结构化字段只在
   空值时填充（`services.py:804-815`），但顶层 payload 用
   `{**existing_payload, **incoming_payload}` 无条件覆盖（`services.py:920`），只有
   `DETAIL_METADATA_KEYS` 白名单被保护（`services.py:909-917`、`529-552`）。
   结果是：一次 listing 刷新可以把详情页已确认的薪资/截止日期覆盖成更差的值，而
   `structured_field_sources` 仍写着 `official_payload` —— **证据列会撒谎**（P0，code）。
5. **本站消费端不落 `department`/`level`，并用字面量兜底值把缺失固化**：
   `normalizeFeedItem` 的返回体没有 department/level（`src/lib/jobs-feed.ts:732-780`），
   而 `location || 'unknown'`（`:574`）、`job_type` 的 `'未知'`（`:524`）一旦写入，就被
   `job-sync.ts:458-462` 的「非空即保留」规则永久固化；`valid_through` 反而**不做保留**
   （`job-sync.ts:455-457`），每次同步无条件清空——这是截止日期只有 0.20% 的直接机制之一。

## 1. 写入/标准化入口清单

| 入口 | 位置 | 触发方式 | 关闭能力 | 备注 |
|---|---|---|---|---|
| `upsert_job` | `services.py:821-964` | 所有 cfg 车道的唯一写入口 | **不能**（每次写入都 `status=OPEN, closed_at=None`，`services.py:939`） | 重开只能靠这里：`was_closed` → `reopened` 事件（`:943-951`） |
| `crawl_company` | `services.py:1106-1420` | 公司级（legacy 车道） | 能：显式 closed（`:1186-1217`）+ 完整快照缺失（`:1373-1394`） | 一批 jobs 在内存里攒到本轮结束才 commit（`:1419`） |
| `bulk_poll.poll_ats_board` | `bulk_poll.py:103-335` | board 级（ATS 车道，Celery beat） | **不能**：只累加 `missing_streak`（`:258-259`） | docstring 明说 "without closing anything"（`:1`） |
| `repair_job_details` | `services.py:1617-1850` | 定时/运维批次 | 能：详情 404/410/关闭文案 → 直接关（`:1760-1780`） | 默认 batch 250（`:1617`），并发信号量 2（`:1734`） |
| `enrich_job` / `backfill_structured_fields` / `promote_listing_teasers` | `:1853-1911` / `:1914-2008` / `:2011-2058` | 批次回填 | 不能 | teaser 只替换更长的描述（`:2037-2039`） |
| `janitor.py` | `janitor.py:114-216` | cron `*/30`（`:37-38`） | 只关 **board**，不关 job | 404/410 需现场探测（`:151-159`），`disabled` 复活需 ≥1 个岗位（`:181`） |
| `sync_jobs_feed` / `runJobFeedSync` | `src/lib/jobs-feed.ts:1010`、`job-feed-orchestrator.ts:243` | 本站 5 分钟 worker | 能：feed 关闭信号直接关（`jobs-feed.ts:1073-1141`） | 只在自己 lane 内关（`:442-447`） |
| `finalize_job_feed_reconcile(batch)` | `supabase/migrations/0170:20-98` | 人工全量对账 | 单次版在 `missing_feed_checks>=2` 时关（`:49`）；**batch 版永远 `closed:0`**（`:96`） | orchestrator 只调 batch（`job-feed-orchestrator.ts:516`） |

## 2. 字段映射矩阵（RawJob → 上游表 → 本站 v3）

| 字段 | 上游怎么来 | 上游落库位置 | 冲突规则 | 本站消费 | 证据列 |
|---|---|---|---|---|---|
| title | connector；空 → `"Untitled"` | `job.title`（`services.py:834`） | 每次覆盖 | `title`，空则整行丢弃 | 无 |
| description | `raw.description` vs `_official_description(payload)` 取更长（`:839-841`） | `job.description` | 已有更长则保留（`:888-890`）；`replace_longer` 仅当「描述变长且本次是详情」（`:928-930`） | 去 HTML 后 ≤50k（`jobs-feed.ts:748`） | `description_source/status`（`:931-933`、`2040-2041`） |
| location | `raw.location or payload` 取一（`:842-849`） | `job.location` | 详情 location 只在不空或更长时替换（`:1813-1816`） | 与 country/offices 拼接（`jobs-feed.ts:568-574`），空 → `'unknown'` | `structured_field_sources.location` |
| country | **不是采集字段**，由 `infer_country(location)` 取最后一个分隔段（`:118-122`） | `job.country` | 每次重算 | 参与地区闸门 `isTargetRegion`（`jobs-feed.ts:575`） | 无 |
| department | `raw.department or payload_department`（`:849`） | `job.department` | 已存在优先；否则三档推断 `published/inferred/legacy_unknown`（`:893-907`） | **不落库**：返回体无该字段（`jobs-feed.ts:732-780`），`jobs_v3` 也没有 `department` 列（migrations 全库无匹配） | `department_status` / `department_source` |
| source_url / external_job_id | connector | `job.*`（`:918`） | 每次覆盖；`url_hash` 唯一 | `job_url`/`source_url`（`jobs-feed.ts:763-764`） | 无 |
| posted_at | payload `date_posted` | 只在 `raw_payload.date_posted` | — | `parseFeedPostedAt`，解析失败→null（`:771`） | `feed_has_date_posted` |
| valid_through / application_deadline | payload / 描述 | **只在 `raw_payload`**（顶层仍是 JSON 列） | `_plausible_application_deadline` 不合格直接删（`:707-711`、`801-802`） | 需过硬门禁（`jobs-feed.ts:604-629`） | `structured_field_sources`、`deadline_source` |
| salary / compensation | payload / 描述 | `raw_payload`（`_normalize_compensation`，未知→删除而不是 0，`:712-720`） | 同上 | 需货币+金额+周期三段都过（`jobs-feed.ts:382-395`） | `salary_source` |
| experience | payload 显式字段 / 描述规则 / LLM | `raw_payload` + 规则写列 | 显式 > 文本规则 > LLM（`:1861-1898`） | `parseExperience` 再推断一次（`jobs-feed.ts:527-551`） | `enrichment_field_sources` |
| workplace / employment_type | payload 别名表（`:764-767`） | `raw_payload` | 空值填充 | 需 `isCompanyFieldEvidenceTrusted`（`:643`、`:663-665`） | `field_evidence.fields.*` |
| visa_sponsorship | payload 布尔 / 正则 True|False（`:398-411`） | `job.visa_sponsorship` | 现有值优先 | 布尔直传，文本再解析（`jobs-feed.ts:692-701`） | `text_rule` / `official_description` |
| required/preferred_skills | payload/描述抽取 | `job.required_skills` 等（`:952-955`、`1824-1827`） | 只在空时写 | 拼成 `requirements` 文本（`jobs-feed.ts:576-581`） | 无逐项来源 |
| level / job_function / industry | 标题规则（`:383-395`）、函数→行业映射（`:1889-1892`） | `job.level` / `job.job_function` / `job.industry` | 现有值优先 | **level 不落库**，只能间接影响 `job_type`；`job_function` 仅用于 `direction`（`jobs-feed.ts:510-516`） | `enrichment_metadata_source` |
| is_list_only / source_key / source_tier / missing_streak | 批量车道专有 | `bulk_poll.py:229-232`、`:259` | 每次覆盖（`source_key` 会被后跑的 board 覆盖，`:229`） | feed 有 `is_list_only`/`source_key`（`jobs-feed.ts:681-689`） | 无 |

**默认值/兜底清单（会写进库的字面量）**：`"Untitled"`（`services.py:834`）、
`'unknown'`（location，`jobs-feed.ts:574`）、`'未知'`（job_type，`jobs-feed.ts:524`）、
`'B'`（source_tier 兜底，`jobs-feed.ts:678`）、`'留学生'`（audience 硬编码，`jobs-feed.ts:739`）。
没有 `NULL` 兜底导致的「假有值」只有一个：`department` 的 `published/inferred/legacy_unknown`
三态里 `legacy_unknown` 表示「有值但来源不明」（`services.py:898-899`）。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| E-01 | P0 | `services.py:1053-1063` + `:1373-1394` | 「成功但短」的快照被当作完整，缺口行整批关闭 | code：`inferred = fetched_count; source_complete=True` 后 `coverage_warning` 恒为 None | 只有 connector 显式声明 `source_complete=True`（分页读到空页且页数>0）才允许关；否则一律记 `missing_streak` 不关 | 直接减误关；按 11-25 事故（L1/balance 记录）同类量级估算，一次坏翻页可达百行级 |
| E-02 | P0 | `services.py:1181-1185` + `:1379` | 单行解析异常（invalid）不进 `seen_ids`，同轮被判「缺失」关掉 | code：`continue` 在 `listing_state=="invalid"` 分支 | invalid 行若命中已有 job（url/external_id），应视为「已见但本轮解析失败」，写 `parse_error_streak`，不参与关闭分母 | 与 A/B/C 组解析缺陷数成正比 |
| E-03 | P0 | `services.py:920` | payload 后到覆盖：listing 刷新可覆盖详情页已确认的薪资/截止日期，`structured_field_sources` 不更新 | code：`{**existing_payload, **incoming_payload}`；白名单只有 `DETAIL_METADATA_KEYS`（`:529-552`） | 对 `_FEED_STRUCTURED_FIELDS`（`:35-42`）也做「更差者不覆盖」，或在合并时保留 `detail_payload` 优先 | 薪资/截止日期是用户可见字段，被降级即等于错值 |
| E-04 | P0 | `services.py:1525-1536` + `:1760-1780` | 200 页面只要命中 `_CLOSED_TEXT_RE`（`:430-438`）就判 closed 并立即关岗 | code：正则第二臂 `position filled / job expired / no longer accepting applications` 无上下文约束 | 至少要求同页同时无 JD 正文（`len(description)<300`）且无申请按钮结构；或降级为 `missing_streak` | JD 里出现「岗位已关闭」类叙述即误关 |
| E-05 | P1 | `services.py:1449-1456` + `bulk_poll.py:425` | ATS 车道不抓详情、不在详情修复白名单 → 无正文、无薪资、无截止日期 | code：`DETAIL_PAGE_SOURCES` 无 gh/lever/ashby；`_poll_locked` 固定 `fetch_content=False` | 增加「ATS 车道详情回填」专用批次（按 tier 抽样、`is_list_only` 优先） | 估算 25.9 万行（账本 ATS OPEN 258,653）正文/薪资可得性 |
| E-06 | P1 | `services.py:1649-1652` | 一旦 `detail_status ∈ VERIFIED`，正文 ≥300 就永不再抓 → 详情页后续变更（薪资、截止日期、地点）永久错过 | code：`quality_gap` 要求 `short_body_gap` 或未验证 | 对 `valid_through` 为空 / `salary` 为空的行做「结构化补抓」定向批次（`include_structured_missing` 已存在，`:1653-1664`，但默认关） | 直接对应薪资 14.16%、截止 0.20% 两个已量化缺口 |
| E-07 | P1 | `services.py:908-918` + `:1377` | enrichment-only 来源若带详情，会把 `job.source_type` 改成该来源 → 该 job 之后永远不在任何 lane 的关闭集合里（僵尸在招） | code：`effective_source_type = source_type or company.connector_type`（`:908`）无 lane 保护 | `source_type` 与 `listing_lane` 分离；关闭按 lane 而不是按最近写入者 | 僵尸岗位会长期占用 active 计数 |
| E-08 | P1 | `services.py:1159-1161`、`:1162-1164` | 同一公司多来源按 `external_job_id or url` **全局**去重，`setdefault` 只留先到的一条；跨来源 ID 撞号会丢行、同岗位则丢后一来源的字段 | code：去重键不含 `source_type` | 去重键加 `source_type`，跨来源合并走 payload 合并而不是丢弃 | 估算：多来源公司（T2 里 27 家官方连接器 + ATS 并存）全部受影响 |
| E-09 | P1 | `services.py:864-869` | 无稳定 ID 时才用 `identity_hash(company,title,location)`，location 变了即换身份 → 同岗位重复行 | code：`candidate_identity = identity_hash(...location)`（`:851`） | 无 external_id 时用 (company,title) + 归一化 location 城市级 | 重复率指标目前 0，故收益小（P2 亦可） |
| E-10 | P1 | `bulk_poll.py:232`、`:229` | `is_list_only` 与 `source_key` 每次被后轮覆盖；同一 URL 出现在两个 board 时行归属在 board 间来回跳 | code：两处都是无条件赋值 | `is_list_only` 只在首次写入时定档（或按 content 覆盖率），`source_key` 冲突时保留首个并记 `duplicate_boards` | 影响 closing 归属与 `is_list_only` 卫生度 |
| E-11 | P1 | `janitor.py:61-63`、`:145-168` | 只有连续失败 ≥2 才探测；但 `paused`（5 次失败）后 `board` 不再轮询，问题 board 的岗位永久停更（不关也不更新） | code：`:320-321` 暂停 + `:175-189` 复活逻辑需 200 才恢复 | 暂停 board 的 job 打 `stale` 标记并进入 `display-only` 降权，而不是当作 OPEN | 与 S03 的 TTL 设计衔接 |
| E-12 | P2 | `services.py:118-122` | `country` 取 location 最后一段：`"New York, NY"` → `NY`；`"Remote - US"` → 整串 | code | 用国家/州词典 + ATS 的 `country` 字段优先 | 影响地区闸门与筛选（`jobs-feed.ts:575` 会因此丢行） |
| E-13 | P2 | `workers` 契约缺口 | `finalize_job_feed_reconcile_batch` 永不关闭（`0170:96`），而 orchestrator 只调它（`job-feed-orchestrator.ts:516`）→ 本站 reconcile 只「标记缺失」不关闭 | code | 明确二选一：要么补关闭批次，要么删掉 0060 之后的死逻辑 | 目前不误关，但 `missing_feed_checks` 会无限累加 |

## 4. 准确度问题（值错了，不只是缺）

1. **证据列可能与实际值不符**（E-03）：`structured_field_sources[key]` 只在「空值填充」时写
   （`services.py:806`），但值本身可能已被后到的 listing 覆盖（`:920`）。下游 `jobs-feed.ts`
   的 `isCompanyFieldEvidenceTrusted` 完全依赖这列（`:634-665`），因此**错误的证据列会让错误
   的值通过信任门禁**。
2. **推断值写进列但没有档位区分**：`job.industry` 由 `job_function` 硬映射（`services.py:1889-1892`），
   `job.level` 由标题正则（`:383-395`），`visa_sponsorship=False` 由正则（`:398-409`）。三者都写了
   `enrichment_field_sources`，但枚举只有 `title_rule/text_rule/llm`，没有「置信度」。
3. **描述长度优先于来源优先**：`:839-841` 与 `:888-890` 都用 `len()` 决定谁赢。一个 4,000 字的
   营销 teaser（Phenom 常见 ~200 字，但部分 ATS 的 listing content 可达数千字）会压过 1,200 字的
   真实 JD 正文；`promote_listing_teasers` 同理（`:2037-2039`）。
4. **`infer_country` 的错值会变成筛选结果**：本站 `isTargetRegion`（`jobs-feed.ts:575`）
   直接消费这个拼出来的 `country`，错值同时导致「该进的被丢」与「不该进的进来」。
5. **截止日期被「清理」两次**：上游 `_plausible_application_deadline` 丢掉 >160 字/无日期的值
   （`services.py:697-699`），本站再用 `resolveJobDeadline` 的信任门禁过滤（`jobs-feed.ts:604-629`），
   且 `valid_through` 在写库时**不做空值保留**（`job-sync.ts:455-457`）。这是 0.20% 的结构性原因，
   不是采集端「没抓到」——源头有值也会被逐层削掉。

## 5. 误关风险路径（额外要求）

### 路径 1：坏翻页 → 整批误关（最可能造成批量误关）

```
connector.fetch() 只返回第 1 页（第 2 页 429/超时被吞）           → 不抛异常
_source_count_observation: fetched_count>0 且非 official          → canonical=fetched_count,
                                                                     source_complete=True   (:1053-1063)
run.expected_count == completeness_discovered                     → coverage_warning = None (:1363)
if not completeness_errors and not coverage_warning:              → 门禁打开             (:1373)
    for job in open_jobs: if id not in seen_ids → status=CLOSED   (:1379-1381)
```
- 触发条件：connector 内部分页异常被吞（**待 A/B/C 组确认每个 connector 是否 raise**；
  本层只看得到 `except Exception` 把整个 source 记为 `completeness_errors`，`:1150-1155`，
  那才是唯一能拦住关闭的东西）。
- 放大因素：`_snapshot_signature` 只在「整板字节完全一致」时跳过（`bulk_poll.py:178-197`），
  一次返回半页 → 签名必然不同 → 全流程照跑 → 大面积 `missing_streak`。

### 路径 2：单行解析退化 → 单点误关

```
raw.title 变成 ""/"Job"/"Position"  或  raw.url 无 scheme         → _listing_state = invalid (:521-522, :519-520)
rejected_count += 1; continue                                     → 不 upsert、不进 seen_ids (:1181-1185)
若该 URL/ID 命中已有 OPEN 行…                                      → 注意：invalid 行连 existing 查询都没做
→ 该 job 在 open_jobs 里、id 不在 seen_ids                        → CLOSED (:1379-1381)
```
- 关键点：invalid 分支**没有**像 closed 分支那样先查 existing（对比 `:1189-1197`）。
  也就是说「同一个岗位，昨天能解析、今天解析退化」= 直接被关。

### 路径 3：详情页 404/关闭文案 → 关岗（`repair_job_details`）

```
_fetch_missing_detail: 404/410 → LINK_HEALTH_CLOSED               (:483-484)
  或 正文命中 _CLOSED_TEXT_RE → availability=closed               (:1525-1536)
  或 Oracle 空 requisition → closed                              (:1582-1594)
→ repair_job_details: availability=="closed" → status=CLOSED      (:1760-1780)
```
- 这条路径**不看列表是否仍在**。上游 11-25 之后加的「上游确认门禁」在 `313d988` 里，
  但它守的是本站 link-close 那条路径（见 F 组），**守不到上游这条**。
- 反例保护（说明作者已知风险）：`_BLOCKED_TEXT_RE` 不判关闭（`:1537-1548`）、
  无正文 → `open_unverified` 而不是 closed（`:1549-1564`）、timeout/unknown 都不关（`:1595-1602`）。

### 路径 4：`upsert_job` 无条件重开

```
job.status, closed_at = OPEN, None                                (:939)
was_closed → 记 "reopened" 事件                                    (:943-951)
```
- 只要该 board 还列着这条 job，任何一次轮到它都会重开——**包括上一轮刚被路径 1/3 误关的行**。
  这解释了账本里「误关后能自愈」的现象（11-25 恢复 25 条、11-27 恢复 73 条），
  但也意味着误关/重开在 feed 里是一对抖动事件，应该是可观测指标。

### 路径 5：本站 reconcile 不会误关（已确认安全）

```
orchestrator → finalize_job_feed_reconcile_batch → missing_feed_checks+1，closed 恒 0   (0170:78-96)
单次版 finalize_job_feed_reconcile 才会在 >=2 次缺失时关                            (0170:41-53)
orchestrator 只调 batch 版                                                        (job-feed-orchestrator.ts:516)
且 reconcile 默认关闭，需 JOBS_ALLOW_FULL_RECONCILE=true                           (:260-262)
```
- 结论：**本站不会因为「feed 里没出现」而关岗**；能关本站行的只有 feed 的显式关闭信号
  （`hasFeedCloseSignal`，`jobs-feed.ts:837-843`）与 410（`:853-854`）。

### 路径 6：feed 关闭信号在本站无二次确认

```
isClosedItem(item) → true （sync_action=close / status=closed / closed_at 非空 / 410）
→ closeGroups 按 (company, source_key) 聚合                                     (jobs-feed.ts:1072-1096)
→ 直接 is_active=false, is_closed=true                                          (:1110-1141)
```
- 注释明确「collector is authoritative」（`:847-850`）：上游说关就关，本站不再复核。
  因此 E-01/E-02/E-04 的任何误关都会**一站到底**传到用户面前。

## 6. 已查无问题（避免重复审计）

- `upsert_job` 的幂等与去重顺序合理：url_hash → (company, external_id) → identity 兜底，
  且 identity 兜底**只在没有稳定 ID 时**启用（`services.py:859-869`），并解释了为什么
  （同一 title/location 可以是两个 requisition，`:864-868`）。
- 批量车道的 `missing_streak` 只累加不关闭（`bulk_poll.py:258-259`），方向正确。
- 304/签名跳过时不会误判缺失：`jobs_to_write=[]` 时**整段缺失统计被跳过**
  （`bulk_poll.py:199`、`:249`），不会产生虚假 `missing_streak`。
- `NotModified` 与 `not_modified` 两条路径都保留 `board.posting_count`（`:265`），不污染看板。
- 失败退避与暂停合理：5 次失败 → `paused`，指数退避上限 6 h（`bulk_poll.py:313-321`）。
- `janitor` 不相信历史错误字符串，404/410 必须现场探测（`janitor.py:8-13`、`:151-159`）；
  空板不退役（`:11-14`）；暂停板可以 200 复活（`:170-189`）。
- 关闭**按 lane 隔离**：本站 `applyCloseLane` 用 `source_key` 严格匹配
  （`jobs-feed.ts:442-447`），跨 lane 关闭不可能。
- 本站对「上游关但官网还开着」的处理是**降级为 unknown 等人工核验**，不是直接关
  （`jobs-feed.ts:583-594`）；写库时保留正文/薪资/地点等旧值（`job-sync.ts:444-481`）。
- 经验/技能/薪资三处都做了「不猜」处理：`_normalize_compensation` 未知→删除而非 0
  （`services.py:712-720`）、`_plausible_application_deadline` 拒绝整段正文
  （`:689-699`）、LLM 只在空值时填（`:1895-1898`）。

## 7. 数量级依据（估算方法与口径）

| 量 | 值 | 依据 |
|---|---|---|
| ATS 车道在招行 | 258,653（11-30 账本） | 文档；用于估算 E-05 影响面 |
| board 数 | 5,084（E3）/ 3,050（11-30） | 文档；`poll_due_boards` 每次最多 200 板（`bulk_poll.py:440`、`:476`） |
| 单板写入成本 | 31.1 s / 5,058 帖，其中 18.6 s 为 2 次/岗查询 | 代码注释里的实测（`services.py:854-858`、`bulk_poll.py:396-404`） |
| 详情修复吞吐 | 250 行/轮（`services.py:1617`），并发 2（`:1734`） | 若按小时调度 ≈6,000 行/天（估算）→ 覆盖 258k 需 ≈43 天，且前提是这些行**在**白名单内（现在不在） |
| ETag 全量强制间隔 | 20 次轮询（`bulk_poll.py:371`） | S 档间隔 300 s → ≈100 分钟一次全量（估算，间隔以 `ats_boards.poll_interval_seconds` 为准） |
| 签名信任上限 | 12 h（`bulk_poll.py:50`） | 代码常量 |
| 迟到/抖动 | jitter ±8%（`:359`）、tick 预算 45 s（`:350`） | 代码常量 |
| janitor 探测频率 | 每 30 分钟，探测全部 `active&failures>=2` + 全部 `disabled/paused` | `janitor.py:37-38`、`:145-189`（无上限，板数增长后需关注运行时长；估算：每板 1 次 30 s 超时上限，最坏 O(N)×30 s） |
| 字段覆盖率基线 | 全库 51.7 万；薪资 14.16%、截止 0.20% | `docs/job-field-coverage-report.md`（本轮未重测） |

## 8. 局限与未验证

1. **`app/models.py`、`app/structured_extract.py`、`app/tasks.py` 不在本仓库副本内**
   （`deploy/collector/` 只有 connectors/services/bulk_poll/janitor/bulk_boards）。因此：
   Job 表的完整列清单、`extract_structured_fields` 的抽取优先级、以及「谁在什么时候调用
   `repair_job_details` / `backfill_structured_fields`」**无法从代码确认**，本文按调用签名推断调度。
2. **connector 分页异常是否被吞**（E-01 的触发条件）属于 A/B/C 组范围，本文只给出本层
   的可观测事实：唯一能拦关闭的是「fetch 抛异常」（`services.py:1150-1155`）。
3. **没有实测**：所有百分比、耗时、行数均来自代码常量或 00-scope §3 的既有文档；
   未连接任何数据库（生产/本地都未连），未执行任何脚本。
4. **`jobs_v3` 是否曾有 department 列**：本轮 grep 全部 `supabase/migrations/*.sql` 无
   `department` 匹配；若历史迁移已 drop，结论不变（消费端不写）。
5. `src/lib/jobs-feed.ts` / `src/lib/job-sync.ts` 不在简报点名的两个文件内，但「消费端丢字段」
   的答案只在那里；若 F 组已覆盖同一结论，以 F 组为准、本文只保留交叉引用。
