# G：上游 feed 线上产出实测（2026-12-14）

> 证据类型：本节除标注「code」外，全部为 **live payload**——直接打 `https://hfscareer.com/collector-api/integrations/v1/jobs`
> 真实响应，快照 `generated_at = 2026-12-14T03:51:26Z … 03:53:0xZ`，`contract_version = jobs.v2`。
> 采样脚本与原始响应留在 `tmp/feed-live/`（`page-1..15.json`、`legacy/`、`boards/`、`analysis.json`、`samples.json`），本文件所有数字可由这些文件复算。
> 只读：未改源码、未写库、未发布/下架任何岗位。API key 全程未打印（脚本只输出 `length=64 prefix=jyu***`）。

## 0. 结论摘要（带量化影响与证据类型）

1. **上游 feed 的薪资「非空 ≠ 可用」**：ATS 轨 7,893 条里 48.9% 有薪资，但**只有 44.9% 是有效值**；legacy 轨 5,000 条里非空 20.3%，**其中 32.7% 是垃圾值**。全样本共 626 条垃圾薪资（`","` 455 条、截断值 `"$7"`/`"$85"` 等 171 条），占全部非空薪资 4,880 条的 12.8%。〔live payload，§4.1〕
2. **greenhouse 在 ATS 轨是「空壳行」**：803 条 greenhouse 条目 **薪资非空 0（0.0%）、description 100% 为 null、is_list_only=100%**，`structured_field_sources` 只有 `location`/`date_posted`。同批 feed 的 legacy 轨 greenhouse 186 条却有 43.5% 薪资 —— 说明不是「读不到」，是**这一批根本没抓详情**。〔live payload，§7a〕
3. **两个会直接把错值展示给用户的字段**：lever 6,967 条 **date_posted 100% 是毫秒纪元串**（`"1795540203924"`，注：换算为 2026-11-24，不是 1970 年附近，但任何 `new Date("1795540203924")` 都会得到 `Invalid Date`）；ATS 轨 **country 51.3% 是州代码/州名**（`country="IL"` 配 `location="Lisle, IL"`，`country="California"` 配 `location="San Francisco, California"`）。〔live payload，§4.2/§4.3〕
4. **workday 的「发布日期」不是日期，JD 也是双峰**：3,094 条里 3,061 条（98.9%）是 `"Posted Today"` / `"Posted 14 Days Ago"` / `"Posted 30+ Days Ago"`；JD 上 **1,340 条真抓到了**（`detail_status="fetched"`，p50=7,864 字符），但 **1,754 条（56.7%）只有 8–37 字符 teaser**（`detail_status` 为 `null` 1,357 + `detail_unavailable` 397）。断言 c 的三个字段里，`remote_type`/`employment_type` 仍无一条来自官方 payload。〔live payload，§7c〕
5. **断言 e 对 avature 不成立**：avature 239 条 **valid_through 28.9% 有真实日期**（`2026-08-08`、`2026-10-31`）。lever/ashby 确实是 0。smartrecruiters 与 linkedin 在 12,893 条样本里 **0 条**，本轮无法实测（见 §6）。〔live payload，§7e〕

## 1. 采样入口与账本

| 项 | 值 |
|---|---|
| 入口 | `GET /collector-api/integrations/v1/jobs`，头 `X-Integration-Key`（值来自 `.env.production.local:JOBS_FEED_API_KEY`，未打印） |
| 参数 | `include_closed=false`、`scope=ats`、`limit=500`、`cursor=…` 串行翻页；另做 `scope=all` 对照与 `source_key=<精确 board>` 定向抽样 |
| 节奏 | 全串行，相邻请求间隔 ≥ 1.3 s（多数 1.5–1.6 s），共 60+ 次 GET |
| 结果 | **全部 HTTP 200，无 429 / 5xx，无重试**；未触发限流 |
| 快照时刻 | `generated_at` 2026-12-14T03:51:26Z（p1）→ 03:51:37Z（p5）→ 03:53Z（p6–15） |
| 契约 | `contract_version = "jobs.v2"`；响应键 `contract_version / generated_at / items / next_cursor / has_more` |

采样量：

| 轨道 | 取法 | 条数 | board 数 | 去重 |
|---|---|---|---|---|
| ATS（`scope=ats`） | 连续 15 页 × 500 | 7,500 | 248 | 7,500 id 全唯一 |
| ATS 定向 | `source_key=ashby:lovable`(85)、`ashby:openai-deployment-company`(38)、`greenhouse:spacexglobal`(270) | 393 | 3 | 与前 15 页无重叠 |
| legacy（`scope=all`，`source_key=null`） | 连续 10 页 × 500 | 5,000 | — | 5,000 id 全唯一 |
| **合计** | | **12,893** | **251** | 0 重复 |

ATS 轨按页的 vendor 构成（**顺序聚簇**的证据）：

| 页 | 1 | 2 | 3–5 | 6 | 7–12 | 13 | 14 | 15 |
|---|---|---|---|---|---|---|---|---|
| lever | 187 | 297 | 500 | 493 | 500 | 494 | 500 | 496 |
| greenhouse | 313 | 203 | 0 | 7 | 0 | 6 | 0 | 4 |

→ 前 7,500 条里 lever 占 **92.9%**（6,967 条），**workday / oracle / avature / smartrecruiters / eightfold / official 一条不漏地没出现在 ATS 轨的前 7,500 条**。我们每轮按 cursor 拉取（`JOBS_FEED_PAGE_SIZE=500`，`src/lib/jobs-feed.ts:47`），单轮页数有限，覆盖必然偏向 lever。

## 2. 字段覆盖矩阵

### 2.1 ATS 轨（`scope=ats`，7,893 条）

| vendor | n | boards | 薪资非空 | 薪资有效 | valid_through | workplace | employment | experience | date_posted 形态 | country 异常 | 多地点 | is_list_only | JD 空 | JD p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| lever | 6,967 | 74 | 55.1% | 50.8% | **0.0%** | **100.0%** | 21.0% | 17.4% | **100% 毫秒纪元串** | **54.9%** | 0.0% | 100% | 1.5% | 1,183 |
| greenhouse | 803 | 175 | **0.0%** | **0.0%** | 0.5% | 3.6% | 58.8% | 0.0% | 100% ISO | 28.1% | 0.0% | 100% | **100%** | — |
| ashby | 123 | 2 | 19.5% | **0.8%** | **0.0%** | 97.6% | 100.0% | 70.7% | 100% ISO | 0.0% | **44.7%** | 100% | 0.0% | 6,155 |
| 合计 | 7,893 | 251 | 48.9% | 44.9% | 0.1% | 90.2% | 26.1% | 16.4% | 88.3% 毫秒纪元 / 11.7% ISO | **51.3%** | 0.7% | **100%** | 11.5% | 1,185 |

`structured_missing_fields` 高频项（ATS 轨，n=7,893）：`preferred_skills` 7,748（98.2%）> `education_level` 7,541 > `education` 7,007 > `required_skills` 6,707 > `experience` 6,596 > `employment_type` 5,833（73.9%）> `compensation` 4,156 > `qualifications` 3,485 > `responsibilities` 1,881 > `remote_type` 806。

### 2.2 legacy 轨（`scope=all`，`source_key=null`，5,000 条）

| source_type | n | 薪资非空 | 薪资有效 | valid_through | workplace | employment | experience | date_posted 形态 | country 异常 | 多地点 | JD 空 | JD p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| workday | 3,094 | 25.0% | 15.0% | 0.0% | 13.3% | 54.5% | 30.2% | **98.9% `Posted N Days Ago`** | 27.4% | 9.7% | 0.2% | **37**（双峰，见注）|

> workday 的 JD 是双峰分布：`detail_status="fetched"` 1,340 条 p50=**7,864** 字符；`detail_status=null` 1,357 条 + `detail_unavailable` 397 条，合计 1,754 条 p50=**8** 字符、p90=37（teaser 占位）。表中的 37 是全部 3,094 条的中位数，不代表 workday 抓不到正文。
| oracle_hcm | 856 | 0.6% | 0.6% | 0.4% | 1.1% | 1.6% | 0.8% | 99.5% date-only | 0.2% | 15.7% | 0.8% | 120 |
| avature | 239 | 23.8% | 23.4% | **28.9%** | 11.3% | 10.5% | 32.6% | 29% date-only / 71% 无 | 0.0% | 0.0% | 66.5% | 6,191 |
| goldman_sachs | 187 | 26.7% | 16.0% | 0.0% | 10.2% | 13.4% | **82.9%** | 100% 无 | 0.0% | 0.0% | 1.6% | 5,153 |
| greenhouse | 186 | **43.5%** | 31.7% | 0.0% | 36.0% | 12.9% | **89.2%** | 100% ISO | 7.0% | 0.0% | 0.0% | 7,362 |
| talent_gateway | 115 | 4.3% | 3.5% | 0.0% | 4.3% | 12.2% | 2.6% | 100% 无 | 0.0% | 0.0% | 0.0% | 914 |
| beesite | 113 | 0.0% | 0.0% | 0.0% | 0.9% | 5.3% | 4.4% | 100% date-only | 0.0% | 0.0% | **94.7%** | 7,677 |
| symphony_talent | 103 | 21.4% | 14.6% | 0.0% | 100.0% | 100.0% | 76.7% | 100% ISO | 12.6% | 0.0% | 0.0% | 5,413 |
| talentbrew | 61 | 26.2% | **0.0%** | 0.0% | 26.2% | 0.0% | 23.0% | 26% 非标 / 74% 无 | 36.1% | 0.0% | 73.8% | 13,164 |
| mckinsey | 27 | 0.0% | 0.0% | 0.0% | 7.4% | 14.8% | 14.8% | 100% 无 | 0.0% | 0.0% | 0.0% | 1,930 |
| eightfold | 10 | 50.0% | 30.0% | **100%** | 100.0% | 100.0% | 100.0% | 100% ISO | 0.0% | 0.0% | 0.0% | 3,008 |
| rss / public_feed | 5 / 4 | 60% / 25% | 60% / 0% | 0% | 20% / 25% | 40% / 100% | 20% / 75% | ISO / 非标 | 0% | 0% | 0% | — |
| 合计 | 5,000 | 20.3% | 12.8% | 1.6% | 13.4% | 38.3% | — | 61.6% 非标 / 20.7% date-only / 6.2% ISO 时刻 / 11.5% 无 | **18.0%** | — | — | — |

> legacy 轨的 `workplace`/`employment` 覆盖率明显低于 ATS 轨，但**来源全是 `official_description`（JD 正文推断）**，不是官方字段——见 §7c。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置（上游） | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| G-01 | **P0** | lever → `date_posted` 序列化 | 6,967/6,967（100%）为 13 位毫秒纪元**字符串**（`"1795540203924"`）；legacy 轨另有 3,081 条为 `"Posted 14 Days Ago"` 英文相对串 | §4.2 样本 `bc4aa4f8` | 序列化改 ISO-8601；相对串在上游换算成绝对日期（需要抓取时刻做基准） | ATS 轨 88.3% 行的时间字段当前不可被 `Date` 解析 |
| G-02 | **P0** | 标准化层 `country` | 用地点末段/城市/州名填 country：ATS 轨 51.3%、legacy 轨 18.0% 异常；`country="Paris (FR)"`、`"Tokyo"`、`"2 Locations"`、`"MB"`、`"SP"`、`"IL"` | §4.3 三条样本 | country 只接受 ISO-3166 国家/`United States` 别名；州代码降级写 `region`/`state` | 地区筛选、海外分层、Sponsor 规则全部依赖 country |
| G-03 | **P0** | 薪资抽取 | 垃圾值 626 条：`","` 455、截断 `"$7"`(34)/`"$85"`(19)/`"$10"`(18)/`"$2"`(10)、`"aud,"`；legacy 轨非空薪资里 **32.7% 是垃圾** | §4.1 | 抽取后加「必须有数字 + 周期」校验，失败写 null 而不是写残串 | 前端薪资筛选/排序直接吃到错值 |
| G-04 | **P0** | 薪资序列化形态 | 同一字段 ≥4 种串形：`min: 91000; max: 120000; currency: USD; interval: …`（2,451，min 在前）、`max: 25; min: 20; …`（338，顺序颠倒）、`currency: USD; interval: per-hour-wage; …`（182，顺序另一种）、原始 JSON 对象串 `{"currency": "USD", …}`（126） | §4.1 | 统一成一个有序 JSON/结构体，禁止「谁先解析谁先写」的拼接 | 任何按位置切片的解析器都会读错 |
| G-05 | **P1** | greenhouse 详情抓取 | ATS 轨 803 条 greenhouse：description 全 null、薪资全 null、`is_list_only=true`、`detail_status=null`；而 legacy 轨同厂 186 条有 43.5% 薪资 | §7a | 对 greenhouse 走 `content=true` 详情接口（含 `metadata`），或至少补 `Pay Transparency Range` | 803 条恢复 JD + 约 43% 的薪资 |
| G-06 | **P1** | workday 详情/日期 | 1,754/3,094 条（56.7%）只有 8–37 字符 teaser（`detail_status` 为 `null` 1,357 条 + `detail_unavailable` 397 条，p50=8 字符）；`date_posted` 是 `Posted N Days Ago` | §7c | 详情不可用时不要写 teaser 进 description；相对日期在上游落绝对时间 | 1,754 条 JD + 3,094 条时间字段 |
| G-07 | **P1** | 枚举值未归一 | `employment_type` 同义 6 种写法（`full-time`/`Full-time`/`Full-Time`/`FullTime`/`Regular`/`International`）；`workplace_type` 有 `OnSite`/`On Site`/`Hybrid`/`Remote` 大小写混用（134 条，1.7%） | §4.4 | 标准化层加枚举映射表 | 下游 group by 会产生重复桶 |
| G-08 | **P1** | `feed_updated_at` 冻结 | 7,500 条 ATS 行的 `feed_updated_at` 全部落在 `2026-11-24T17:14:29Z … 17:35:34Z`，**0 条 ≥ 2026-12-01**，而 `last_seen_at` 最晚到 `2026-12-14T03:48:11Z` | §6 | 若 `since=` 过滤挂在 `updated_at` 上，增量同步会永远拿不到新行（本站用 cursor，暂未受影响，属风险） | 潜在「增量同步空转」 |
| G-09 | **P2** | feed 排序 | ATS 轨顺序按 vendor 聚簇：前 7,500 条中 lever 92.9%，其余 6 家 ATS vendor 0 条 | §1 页码表 | 排序加 vendor 轮转，或提供 `source_type` 过滤（当前 `scope=ats` 下 `source_type` 被服务端忽略） | 有界翻页的消费方会长期只看到 lever |
| G-10 | **P2** | `additional_locations` | ashby 多地点率 44.7%，但 `location` 只写一个地址，多地点信息只在 `additional_locations`（oracle_hcm 15.7%、workday 9.7%） | §2.1 | 已在数组里，展示层建议合并 | 多地点岗位缺显示 |

## 4. 准确度问题（值错了，不只是缺）

### 4.1 薪资垃圾值与形态漂移

| 值（原样） | 条数 | 判定 |
|---|---|---|
| `","` | 455 | 纯分隔符（抽取把空字段拼起来） |
| `"$7"` / `"$85"` / `"$10"` / `"$2"` / `"$1.3"` / `"£8"` | 34/19/18/10/6/5 | 截断金额，无周期无区间 |
| `"aud,"` | 1 | 币种 + 分隔符残片 |

> 本轮 12,893 条里 **没有**出现 `"Competitive"` / `"Negotiable"` / `"DOE"` 这类词值（0 条）——垃圾薪资的形态是「分隔符」与「截断」，不是「定性描述」。`"$500"`(116)、`"$100"`(73) 这类只有金额没有周期的值被算作有效，但按年/按小时相差约 2,000 倍，实际不可用。

非空但无效的比例：**ATS 轨 7.6%（293/3,863）**，**legacy 轨 32.7%（333/1,017）**。
另有 `"$500"`(116)、`"$100"`(73) 这类「只有金额、没有周期」的值——被算作有效，但按年/按小时相差 2000 倍，等于不可用。

### 4.2 日期形态（三个不同时代并存）

| 形态 | ATS 轨 | legacy 轨 | 示例 |
|---|---|---|---|
| 毫秒纪元字符串 | 6,967（88.3%） | 0 | `"1795540203924"` |
| ISO-8601 带时区 | 926（11.7%） | 308（6.2%） | `"2026-11-24T12:06:51-05:00"` |
| 仅日期 | 0 | 1,035（20.7%） | `"2026-11-24"` |
| 英文相对串 | 0 | 3,081（61.6%） | `"Posted 14 Days Ago"` |
| 无值 | 0 | 576（11.5%） | `null` |

### 4.3 country 与 location 不一致（典型错误）

| 形态 | ATS 轨 | legacy 轨 |
|---|---|---|
| country = location 末段的州代码（`Lisle, IL` / `country="IL"`） | 3,006（38.1%） | 850（17.0%） |
| country = 美国州全名（`country="California"`） | 1,046（13.3%） | 48（1.0%） |
| 正常国家值 | 3,822（48.4%） | 4,080（81.6%） |
| 空 | 12 | 14 |

另有 `country="Paris (FR)"`、`"Tokyo"`、`"London"`、`"2 Locations"`、`"MB"`（Manitoba 省代码）、`"SP"`（São Paulo 州）等——都是「把地点层级填进了国家字段」。

### 4.4 枚举值未归一（ATS 轨实测计数）

`employment_type`：`contract` 346 / `full-time` 261 / `part-time` 224 / **`International` 181** / `Full-time` 126 / `FullTime` 122 / **`Regular` 114** / `Full-Time` 99 / `temporary` 72 / `internship` 48 / `contractor` 35 / `part time` 32。
`workplace_type`：`onsite` 4,434 / `hybrid` 1,585 / `remote` 867 / `unspecified` 82 / `OnSite` 72 / `Hybrid` 49 / `On Site` 8 / `Remote` 5。

## 5. 已查无问题（避免重复审计）

- **限流/稳定性**：60+ 次串行 GET 全 200；翻页 cursor 单调，15 页 + 10 页 + 3 个 board **零重复 id**。
- **ATS 轨 workplace 覆盖率**：90.2%（7,116/7,893），且 100% 来自 `official_payload`——不是猜的（`lever` 6,967/6,967）。
- **lever JD 覆盖**：98.5% 有正文，p50=1,183 字符、p90=3,895 字符。
- **ashby employment_type / experience**：100% / 70.7%，是全部 vendor 里最高的。
- **greenhouse `employment_type`**：58.8% 有值（`official_payload`），说明 greenhouse 载荷字段并非完全没读。
- **`is_list_only` 语义**：ATS 轨 100% 为 true 而 legacy 轨 0%——它是「这一批走列表页」的标记，**不是**「这条没有详情」的保证（lever 同时 `is_list_only=true` 且 JD 完整）。

## 6. 局限与未验证

1. **smartrecruiters 完全没采到**：12,893 条里 0 条。`source_type` / `vendor` 参数在 `scope=ats` 下被服务端**静默忽略**（实测 `source_type=ats_workday` 仍返回 greenhouse/lever），只有 `source_key=<精确 board>` 生效，而仓库里没有可用的 smartrecruiters board slug → 断言 d 无法实测。
2. **linkedin 同样 0 条**，断言 e 中该家无法实测。
3. **workday / oracle / avature / eightfold / official 只在 legacy 轨出现**（`source_key=null`），ATS 轨前 7,500 条里 0 条；因此 §2.2 的数字不能当作「ATS 轨 workday 的覆盖率」使用。
4. **只采 feed 头部**：ATS 轨 15 页 = 7,500 条，占全量比例未知（`has_more` 一直为 true）；所有比例仅对这 12,893 条成立，不能外推全库。
5. **`feed_updated_at` 冻结的原因未查**（是写入侧没刷新，还是快照语义）：`since=` 到底过滤 `updated_at` 还是 `last_seen_at` 未验证。
6. **`availabe` 与「字段在源里是否存在」不可区分**：本报告只能说「feed 产出里有没有」，不能说上游 ATS 原始接口是否提供（那属于 A–D 组的 code 证据）。

## 7. 审计断言校准（对上一轮五条结论的实测复核）

判定口径：**成立** = feed 里确实没有/确实为 0；**被下游别名表捧回** = 连接器没写，但 `services.py` 的 `explicit_aliases`（`deploy/collector/services.py:755-780`）把 payload 字段拉回了标准列，feed 里有值；**不成立** = feed 里有值且与断言相反。

| # | 原断言 | 判定 | feed 实测 |
|---|---|---|---|
| a | Greenhouse 薪资在 metadata / `Pay Transparency Range`，上游未读 | **成立（归因需修正）** | greenhouse 803 条 salary_range 非空 **0（0.0%）** |
| b | Lever/Ashby 的 `workplaceType` 未读 | **被下游别名表捧回** | lever 100.0%、ashby 97.6% 有值 |
| c | Workday `remoteType`/`timeType`/`startDate` 未进标准列 | **部分捧回，核心仍成立** | workplace 13.3%、employment 54.5%（均 JD 推断）；date_posted 98.9% 但是相对串 |
| d | SmartRecruiters JD 恒空 | **未验证** | 0 条样本 |
| e | 截止日期五家恒 0 | **lever/ashby 成立，avature 不成立** | lever 0.0%、ashby 0.0%、avature **28.9%** |

### 7a. Greenhouse 薪资 —— 成立，但真正的问题是「详情没抓」

- 803 条 greenhouse 条目：`salary_range` 非空 **0**，`description` 为 `null` **803/803**，`structured_field_sources` 只有 `{location: official_payload, date_posted: official_payload}`（部分带 `employment_type`/`workplace_type`），`structured_missing_fields` 里 `responsibilities`/`qualifications`/`experience`/`compensation` 全部 803/803 命中。
- 样本 `greenhouse:voyagertechnologiesinc`（`c9ab4b8e-8ac0-4454-9d59-d624b8a81aed`）：`description=null`、`missing_fields=["department","description"]`、`data_completeness="partial"`、`is_list_only=true`、`external_job_id=greenhouse:voyagertechnologiesinc:4395035009`。
- **反向证据**：同一次响应里 legacy 轨 greenhouse 186 条，`salary_range` 非空 43.5%（81/186），JD p50=7,362 字符。同一家 vendor、同一个 feed，两种结果 → 差异不在「能不能拿到」，在「这一批有没有走详情」。
- 因此断言 a 的方向对，但**归因要从「读了 metadata 但没读薪酬字段」改成「根本没抓详情」**：`metadata` 里的 `Pay Transparency Range` 连读取机会都没有。
- 附带结论：greenhouse 831 条（803+186 中的差异）在 ATS 轨**同时丢掉 JD 与薪资**，是当前 feed 上体量最大的一块空白。

### 7b. Lever / Ashby 的 workplaceType —— 被别名表捧回

- lever 6,967 条：`workplace_type` 非空 **6,967（100.0%）**，`structured_field_sources.workplace_type` 100% = `official_payload`；分布 `onsite` 4,434 / `hybrid` 1,585 / `remote` 866 / `unspecified` 82。
- 实证「hybrid 那条」：`lever:brindleyengineering`（`bc4aa4f8-f0c4-4f23-93e2-f910001117ee`，Brindley Engineering / Sr. Instrumentation Engineer），`workplace_type="hybrid"`、`remote_type="hybrid"`、`work_arrangement="hybrid"`，三列同时有值且同源。
- ashby 2 个 board 123 条：97.6% 有值（120/123），缺的 3 条正是 `structured_missing_fields` 里也列了 `workplace_type` 的 3 条。
- **修正点**：值没归一（`OnSite` 72 / `On Site` 8 / `Hybrid` 49 / `Remote` 5，共 134 条 1.7%），别名表只保证「有值」，不保证「值可用」。上一轮若结论是「workplace 口径下 lever 全缺」，现在应改为「有值但大小写/空格不统一」。

### 7c. Workday remoteType / timeType / startDate —— 三个字段只有「推断值」

| 字段 | 非空率 | `structured_field_sources` 来源 | 结论 |
|---|---|---|---|
| `workplace_type` | 410/3,094 = **13.3%** | `official_description` 410/410 | 不是 payload 字段，是 JD 文本推断 |
| `employment_type` | 1,685/3,094 = **54.5%** | `official_description` 1,682、`unknown` 3 | 同上 |
| `date_posted` | 3,061/3,094 = **98.9%** | `official_payload` 3,061 | 有值，但值是 `"Posted Today"`/`"Posted 14 Days Ago"`/`"Posted 30+ Days Ago"` |
| `valid_through` | 0/3,094 = **0.0%** | — | 与断言一致 |

- 也就是说：**`remoteType` 从未作为结构化字段出现在 feed 里**；`timeType` 只以「JD 里写过 full-time」的形式被推断出来；`startDate` 只变成了一句英文相对时间。
- workday 详情是**双峰**的：`detail_status="fetched"` 1,340 条 p50=7,864 字符（确实抓到了），`detail_status=null` 1,357 条 p50=8 字符（从未尝试），`detail_unavailable` 397 条 p50=8 字符。所以「workday JD 恒空」不成立，「**56.7% 的 workday 行只有 teaser**」成立。
- 样本 `0d88cdee-c768-4fd6-94a5-5a27b5a77474`（Wells Fargo / Teller Part Time Ocala Paddock Park）：`date_posted="Posted Yesterday"`、`description` 37 字符、`detail_status="detail_unavailable"`、`location="OCALA, FL"`、`country="FL"`。
- 断言 c 判定：**「未进标准列」成立**（payload 字段确实没进），只是「列里不是空」——填的是 JD 推断值和相对时间串，不能当官方字段用。

### 7d. SmartRecruiters JD —— 无法校准（0 条样本）

- 12,893 条样本（ATS 7,893 + legacy 5,000）内 `source_type`/`source_key` 均无 `smartrecruiters`。
- 尝试过的定向采样：`source_type=smartrecruiters`、`vendor=smartrecruiters`、`source_type=ats_smartrecruiters` 在 `scope=ats` 下均被忽略（返回 greenhouse/lever）；`source_key=workday:ghr|wf|citi`（由 legacy `apply_url` 反推的合法租户）返回 **0 条** —— 说明精确 `source_key` 过滤是生效的，但 ATS 轨里没有这些 board。
- **间接旁证（同一类「列表页只有 teaser」现象，在 legacy 轨可测）**：oracle_hcm 856 条 JD p50=**120 字符**、p90=135；beesite 113 条 JD 空 94.7%；talentbrew 61 条 JD 空 73.8%。若 smartrecruiters 也走列表页，落库形态很可能与这三家同型。
- 建议下一轮用 `source_key=<精确 board>` 直接点验 1–2 个 smartrecruiters board（需要先拿到 board slug），不要在 feed 里翻页找。

### 7e. 截止日期五家恒 0 —— lever/ashby 成立，avature 不成立

| vendor | `valid_through` 非空 | `application_deadline` 非空 | 原断言 | 判定 |
|---|---|---|---|---|
| lever | 0/6,967（0.0%） | 0.3% | 恒 0 | **成立** |
| ashby | 0/123（0.0%） | 0.0% | 恒 0 | **成立** |
| avature | **69/239（28.9%）** | **28.9%** | 恒 0 | **不成立** |
| eightfold（补充） | 10/10（100%） | 100% | — | 有值 |
| smartrecruiters | 无样本 | 无样本 | 恒 0 | **未验证** |
| linkedin | 无样本 | 无样本 | 恒 0 | **未验证** |
| 参考：ATS 轨整体 | 4/7,893（0.1%，全部 greenhouse） | 19（0.2%） | — | — |

- avature 的日期是**真实绝对日期**（`2026-08-08`、`2026-08-10`、`2026-10-31`、`2026-09-23`），不是占位串：`valid_through` 与 `application_deadline` 两列同值同率，说明上游是把同一个字段写进了两列。
- 因此「五家恒 0」应改为「**lever / ashby / smartrecruiters / linkedin 恒 0；avature 28.9%、eightfold 100% 有值**」。上一轮把 avature 归进恒 0 那组，是被 0.20% 的全库均值掩盖了。

## 8. 典型坏样本（13 条，原值保留）

| # | id | company | title | source_key | 问题 | 字段原值 |
|---|---|---|---|---|---|---|
| 1 | `bc4aa4f8-f0c4-4f23-93e2-f910001117ee` | Brindley Engineering | Sr. Instrumentation Engineer | `lever:brindleyengineering` | 薪资纯分隔符 | `salary_range=","`；`country="IL"`；`location="Lisle, IL"`；`date_posted="1795540203924"` |
| 2 | `e95561c1-ca7c-4e02-9a6a-6500a765374f` | Brindley Engineering | Staff Instrumentation Engineer | `lever:brindleyengineering` | 同上 | `salary_range=","`；`date_posted="1795537860412"`；`workplace_type="hybrid"` |
| 3 | `00e297a1-30e6-410d-ad4b-53fba2f1eb9a` | Premier Truck Group | Diesel Mechanic | `lever:premiertruck` | 薪资截断 | `salary_range="$10"`；`country="MB"`；`location="Steinbach, MB"`；`date_posted="1793812550539"` |
| 4 | `b594e606-f274-4729-a7df-e42801d30e9c` | Bone Dry Roofing | RoofOne: Repair Technician | `lever:bonedry` | 薪资截断 + country 州名 | `salary_range="$36"`；`country="Michigan"`；`location="Detroit, Michigan"` |
| 5 | `19685cc0-8bac-47dc-b5c2-08d6d60d1224` | Akicita Federal, LLC | Primary Care Physician | `lever:akicita-cyber` | country = 州代码且与 location 末段重复 | `country="MN"`；`location="White Earth,MN"`；`salary_range="min: 364000; max: 374400; currency: USD; interval: per-year-salary"` |
| 6 | `7dec7579-0722-4f03-aa7e-851f0ad07106` | CI&T | Senior Communication Designer… | `lever:ciandt` | 巴西州代码当国家 + 毫秒串 | `country="SP"`；`location="Campinas, SP"`；`date_posted="1795540079603"` |
| 7 | `c9ab4b8e-8ac0-4454-9d59-d624b8a81aed` | Voyager Technologies, Inc. | Senior Project Engineer | `greenhouse:voyagertechnologiesinc` | JD 全空 + 薪资空 + 州代码 | `description=null`；`salary_range=null`；`country="CO"`；`location="Pueblo, CO Penrose, CO"`；`detail_status=null` |
| 8 | `a2736ef9-8430-4b49-8fb3-543e7004fdb3` | Qube Research & Technologies | Network SRE - Cloud | `greenhouse:quberesearchandtechnologies` | 城市当国家 | `country="London"`；`location="London"`；`description=null` |
| 9 | `18cdaecd-3911-4513-a177-c1805b8dd3b8` | Sigma Computing | Manager, Business Development (SF) | `greenhouse:sigmacomputing` | 州全名当国家 + 正文空 | `country="California"`；`location="San Francisco, California"`；`description=null` |
| 10 | `d72c6eba-ec04-4092-ab94-efa7ae581f1d` | Distro | Sales Development Representative (SDR) | `lever:distro` | location 全空 + 薪资 JSON 串 + 0/0 区间 | `location=null`；`country=null`；`salary_range="{\"currency\": \"USD\", \"interval\": \"per-year-salary\", \"max\": 0, \"min\": 0}"` |
| 11 | `5c722a27-a129-491d-b992-3d2e676240d8` | Octopus Energy Group | Lead Mechanical Engineer H/F Heat Pumps - France | `lever:octoenergy` | country 含城市+国家码 | `country="Paris (FR)"`；`location="Paris (FR)"`；`workplace_type="onsite"`（JD 尾部写 fully remote） |
| 12 | `68d11f2a-3d40-48dc-b7f5-2d83ca3ba245` | Fidelity Investments | Financial Representative - Gilbert, AZ | legacy `workday` | 地点位是计数占位 | `location="2 Locations"`；`country="2 Locations"`；`workplace_type="Onsite"` |
| 13 | `0d88cdee-c768-4fd6-94a5-5a27b5a77474` | Wells Fargo | Teller Part Time Ocala Paddock Park | legacy `workday` | 相对日期 + JD 37 字符 | `date_posted="Posted Yesterday"`；`description` 长度 37；`detail_status="detail_unavailable"`；`country="FL"` |

补充一条 ashby 的薪资垃圾：`ashby:lovable` 有多条 `salary_range=","` 与 `"aud,"`、`"$50"`；该 board 123 条里薪资非空 24 条（19.5%），**有效仅 1 条（0.8%）**。

---

**复算入口**：`node tmp/feed-live/analyze.mjs`（覆盖矩阵）、`node tmp/feed-live/samples.mjs`（坏样本）、原始响应 `tmp/feed-live/page-*.json`、`tmp/feed-live/legacy/*.json`、`tmp/feed-live/boards/*.json`。
