# H：线上岗位页实测 — JSON-LD 字段覆盖与错值（2026-12-14）

> 证据类型：除标注外，本文件所有数字均为 **live payload**（2026-12-14 12:00 前后实抓 128 个生产岗位页 HTML）。
> 只读实测：未改源码、未写库、未调参数。抽样脚本与原始样本留在 `tmp/live/`、`tmp/deep-extract.mjs`、`tmp/deep2.mjs`。
> 本报告测的是**用户/爬虫实际拿到的那份 HTML**，不是 `src/lib/jobs-feed.ts` 的逻辑推断。

## 0. 结论摘要（5 条）

1. **JSON-LD 里薪资与截止日期的覆盖率是 0%，不是低，是没有。** 128/128 页都有合法 `JobPosting`，
   但 `baseSalary` 出现 0 次、`validThrough` 出现 0 次、`jobLocationType` 只有 2 次（1.6%）。
   即 AI/GEO/Google Jobs 抓取侧完全看不到薪资与截止日期，与"展示层有 19.5% 薪资"不是同一个口径。
2. **展示层薪资覆盖率 19.5%（25/128），但 25 条里有 24 条（96%）的值本身不可直接展示。**
   19 条带 `$$` 双前缀（`$$136,600.00 - 142,500.00`）、3 条是原始 API 字符串
   （`min: 200000; max: 350000; currency: USD; interval: per-year-salary`）、2 条丢了首位数字
   （`0.00 To USD 175,500.00`）、1 条多一位（`$151,400.000`）。这是**把错误值端给用户**的 P0。
3. **截止日期覆盖率 0.0%（0/128），Sponsor 有结论 8.6%（11/128）。**
   `is_active=true` / `is_closed=false` 在 128/128 上成立且没有任何 `deadline`，
   说明线上这一批岗位在结构上"永远不会过期"——生命周期保护在当前样本里无法被观察到。
4. **枚举字段脏在 DB 层，干净在 JSON-LD 层。** JSON-LD 的 `employmentType` 89/128 全部是
   canonical 值（`FULL_TIME` 80 / `INTERN` 5 / `PART_TIME` 2 / `CONTRACTOR` 2），0 个中英混用、0 个非规范值；
   而页面内嵌的 DB 列 `employment_type` 有 13 种原始写法（`Full time` / `full-time` / `Full-Time` /
   `FullTime` / `['Full-time']` / JD 句子碎片），`workplace_type` 有 14 种原始写法（含 `Remote`/`remote` 并存、
   `onsite`/`On-site`/`OnSite`/`on site` 并存）。**规范化做在 JSON-LD 出口，没做在 DB 落库。**
5. **来源差异极大且方向反直觉：workday 薪资 50%（15/30），greenhouse 只有 8%（2/25)，
   但 greenhouse 有 60%（15/25）的 JD 正文里明明写着金额。** 也就是说 greenhouse 的缺口主要是
   **提取没做**，不是源里没有；workday 是唯一把薪资结构化出来的来源。

## 1. 采集器清单与入口（本次实测的抽样口径）

| 项 | 值 |
|---|---|
| 抽样源 | `https://liorvix.com/sitemap/jobs-{0..21}.xml`，实测 22 片共约 544,837 条（21×25000 + 19,837） |
| 抽中分片 | 0 / 3 / 6 / 9 / 12 / 15 / 18 / 21，每片随机 16 条，共 **128** 条 |
| id 覆盖区间 | 4,311 → 716,038（每片实测跨度见 §6 附表，覆盖全库 id 跨度 43–70 万+ 的 8 个等距段） |
| 请求方式 | 串行、间隔 1.1 s、`User-Agent: Liorvix collector audit`，单页 30 s 超时 |
| 中断条件 | 429 即停 —— 实际**未触发**（128/128 无 429，无 403） |
| 抽样时间 | 2026-12-14 11:55–12:02（Asia/Shanghai） |

本次抽样命中 8 类来源（按页面内嵌 `job_url`/`source_url` 的主机名归因）：

| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
|---|---|---|---|---|---|
| workday | `deploy/collector/connectors.py` L2579 | `*.myworkdayjobs.com` | 不适用（按 id 抽样） | 是（单页 200） | 30/128，薪资覆盖最高 50% |
| lever | 同文件 L1021 | `jobs.lever.co` | 同上 | 是 | 27/128，workplace 覆盖 100% |
| greenhouse | 同文件 L916 | `boards.greenhouse.io` / `job-boards.greenhouse.io` | 同上 | 是 | 25/128，JD 有金额但字段空 15 条 |
| 企业官网自有 | `Official` L754 / `Beesite` L1567 等 | 各公司域名 | 同上 | 是 | 24/128，最杂 |
| ashby | 同文件 L1040 | `jobs.ashbyhq.com` | 同上 | 是 | 10/128，workplace 90%、employment_type 100% |
| oracle | 同文件 L1183 | `*.oraclecloud.com` | 同上 | 是 | 7/128，只有 employment_type |
| smartrecruiters | 同文件 L1071 | `jobs.smartrecruiters.com` | 同上 | 是 | 4/128 |
| eightfold | 同文件 L2284 | `*.eightfold.ai` | 同上 | 是 | 1/128，样本不足，不作结论 |

> 归因口径说明：页面上给用户的申请按钮是**站内跳转** `/api/jobs/{id}/open`（128/128），
> 页面 HTML 里不出现 ATS 域名；ATS 域名只能从同一份 HTML 内嵌的 RSC 数据
> （`job_url`/`source_url` 字段）里读到。所以"从页面的申请链接取主机名"这一步，
> 在**当前实现下取不到外链域名**，必须走内嵌数据——这条本身是个可观测性问题（见 §4 D6）。

## 2. 字段覆盖矩阵

### 2.1 JSON-LD `JobPosting` 实测字段清单（**本次新增小节**）

对 128 页所有 `<script type="application/ld+json">` 做并集，出现的字段只有 11 个：

| 字段 | 出现页数 | 覆盖率 | 说明 |
|---|---|---|---|
| `@context` / `@type` | 128 / 128 | 100% | `schema.org` / `JobPosting`，单页恰好 1 个 JobPosting，0 个解析错误 |
| `title` | 128 | 100% | 与页面内嵌 DB 的 `title` **逐字相同 128/128** |
| `description` | 128 | 100% | 纯文本（非 HTML），长度见 §2.3 |
| `hiringOrganization.name` | 128 | 100% | 有值 |
| `identifier` | 128 | 100% | 有值（岗位 id） |
| `url` | 128 | 100% | 站内 `/jobs/{id}` |
| `datePosted` | 128 | 100% | 全部可被 `Date.parse` 解析（128/128） |
| `jobLocation` | 128 | 100% | 只到 locality/region 级 |
| `employmentType` | 89 | 69.5% | 全部 canonical 枚举 |
| `jobLocationType` | 2 | 1.6% | 仅 2 页是 `TELECOMMUTE`，其余**字段缺失**（不是空值） |
| **`baseSalary`** | **0** | **0.0%** | 不存在 |
| **`validThrough`** | **0** | **0.0%** | 不存在 |
| `directApply` / `applicantLocationRequirements` / `experienceRequirements` / `educationRequirements` / `industry` / `skills` | 0 | 0.0% | 均未输出 |

**结论**：这份 JSON-LD 是"最小合规"版本——够让 Google 判为 JobPosting，但把最有商业价值的
两个字段（薪资、截止日期）整体留空，同时也不输出远程标记。用户侧展示层有的薪资（19.5%）
根本没有传导到结构化数据层，这是**两层之间断了链条**，不是"源里没有"。

### 2.2 展示层（页面内嵌 DB 行）覆盖矩阵

| 字段 | 有值页数 | 覆盖率 | 备注/证据 |
|---|---|---|---|
| title | 128/128 | 100% | 无空标题、无 `Untitled`（0 条） |
| description（JD 正文） | 128/128 | 100% | JSON-LD 描述长度 <200 字 = 0 条 |
| location | 128/128 | 100% | — |
| salary_range | 25/128 | **19.5%** | 其中 24/25 值不可直接展示（§4 D1） |
| deadline | 0/128 | **0.0%** | 与基线 0.20% 同向 |
| sponsorship | 11/128 有结论 | **8.6%** | `unknown` 117（91.4%）、`no` 10、`yes` 1 |
| workplace_type | 58/128 | **45.3%** | 70 页缺失；有值的 58 条含 14 种原始写法（其中 2 条是 JD 句子碎片） |
| employment_type | 60/128 | **46.9%** | 68 页缺失；有值的 60 条含 13 种原始写法（其中 2 条是 JD/列表碎片） |
| experience_requirement | 0/128 | 0.0% | 本样本全空 |
| is_active / is_closed | 128 / 128 | 100% | 全 `true` / 全 `false`，无一条下架 |

### 2.3 `description` 长度分位（JSON-LD 纯文本字符数，N=128）

| min | p10 | p25 | p50 | p75 | p90 | max | mean |
|---|---|---|---|---|---|---|---|
| 248 | 849 | 2,205 | **4,302** | 5,765 | 7,784 | 13,616 | 4,386 |

**<200 字 = 0 条**（0.0%），最短一条 248 字。JD 正文是当前线上最健康的字段。

### 2.4 按来源拆分的覆盖差异（交叉看，样本小，只给频数不外推）

| 来源 | n | salary_range | deadline | workplace_type | employment_type | JD 正文含金额 |
|---|---|---|---|---|---|---|
| workday | 30 | **15 (50.0%)** | 0 | 10 (33.3%) | 21 (70.0%) | 18 (60.0%) |
| lever | 27 | 3 (11.1%) | 0 | **27 (100%)** | 3 (11.1%) | 5 (18.5%) |
| greenhouse | 25 | 2 (8.0%) | 0 | 0 (0.0%) | 4 (16.0%) | **15 (60.0%)** |
| 企业官网自有 | 24 | 3 (12.5%) | 0 | 10 (41.7%) | 12 (50.0%) | 3 (12.5%) |
| ashby | 10 | 2 (20.0%) | 0 | 9 (90.0%) | **10 (100%)** | 3 (30.0%) |
| oracle | 7 | 0 | 0 | 0 | 7 (100%) | 0 |
| smartrecruiters | 4 | 0 | 0 | 2 | 3 | 0 |
| eightfold | 1 | 0 | 0 | 0 | 0 | 1 |
| **合计** | **128** | **25 (19.5%)** | **0** | **58 (45.3%)** | **60 (46.9%)** | **45 (35.2%)** |

读法（三条，都是 live payload）：
- **workday 是唯一薪资结构化过半的来源**（50%），也是唯一 `moneyInText`(60%) 与 `salary_range`(50%) 接近的来源 → 它的提取链路大致通了。
- **greenhouse 的差距最大**：`moneyInText` 60% vs `salary_range` 8%，**52 个百分点**的缺口 → 源里有、采集器没提。
- **lever 反向**：`workplace_type` 100%、`employment_type` 仅 11% → 这家把远程类型给出来了，却没给雇佣类型。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| D1 | **P0** | 展示层 salary_range（来源 `deploy/collector/services.py` 标准化 + 本仓 `jobs-feed.ts` 直出） | 19/25 条薪资带 `$$` 双前缀；3 条把原始 API 串 `min: 200000; max: 350000; currency: USD; interval: per-year-salary` 原样端给用户 | live payload，25 条全量见 §6 附表 | 展示层加"数值区间"解析器：按 `min/max/currency/interval` 与 `$x - $y` 两种形态归一，解析失败就**不展示**而不是直出原文 | 19.5% 岗位薪资从"错值"变"正确值"，或至少从"错值"变"不展示"，覆盖 24/128 页 |
| D2 | **P0** | 展示层 workplace_type / employment_type | 各 2 条把 JD 句子碎片写进枚举字段：`This is a full-time, salary position based onsite `、`Saint John, New Brunswick, Canada\nHours:\n37.5\nLine`、`: Monday-Wednesday, 10:00 AM - 6:00 PM\nMake Every `、`['Full-time']` | live payload（4 条，逐条可复现） | 落库前做枚举白名单校验，不在白名单就置空；`['Full-time']` 说明有 Python `str(list)` 被写入 | 4/128 页（3.1%）不再展示乱码；白名单同时把 27 种原始写法收敛到 4 类 |
| D3 | **P1** | `src/lib/jobs-feed.ts` 的 JSON-LD 输出（或 `job-official-detail` 补字段链路） | JSON-LD 完全不输出 `baseSalary` / `validThrough` / `jobLocationType`，而展示层已有 19.5% / 0% / 45.3% | live payload 128/128 | 把展示层已规范化的 salary/validThrough/远程标记映射进 JSON-LD；只输出可解析值 | 让 19.5% 薪资、45.3% 远程标记进入 AI/搜索引擎可见面 |
| D4 | **P1** | greenhouse 提取链路（`connectors.py` L916） | JD 正文含金额 15/25（60%），`salary_range` 仅 2/25（8%） | live payload 按来源交叉 | 解析 JD 正文里的 `$X - $Y` / `per year` / `per hour` 段落，写入时标 `salary_source=official_description` | 单来源 +52pp 薪资覆盖（本样本 13 条） |
| D5 | **P1** | 截止日期链路（全来源） | `deadline` 0/128，而 8 页正文出现 `deadline/apply by/截止` 字样 | live payload | 同 D4：从正文与 ATS 字段抽 `validThrough`；抽不到就保持空，禁止猜 | 0.20% → 个位数百分比量级 |
| D6 | P2 | 岗位页申请按钮 | 128/128 页申请链接都是站内 `/api/jobs/{id}/open`，HTML 内无 ATS 外链域名，来源只能从内嵌 RSC 数据读 | live payload | 保留跳转但把外链域名同时写进 `sameAs`/`url` 之外的可观测属性，便于归因与审计 | 审计可自助，不影响用户 |
| D7 | P2 | JD 渲染 | 70 字正文片段在可见 DOM 中出现 ≥2 次的有 86/123 页（69.9%），2 次 57 页、3 次 25 页 | live payload（DOM 计数，非渲染确认） | 先确认是否为响应式双份渲染（CSS 隐藏），若是则忽略 | 若确为双份渲染，是 HTML 体积与 SEO 重复内容问题 |

## 4. 准确度问题（值错了，不只是缺）

**A. JSON-LD 与页面可见文案是否一致** → 一致。JSON-LD `title` 与 DB 行 `title` 逐字相同 **128/128**；
`title` 出现在可见正文里 127/128（唯一例外 `/jobs/544876`，标题未出现在可见文本）。
无"JSON-LD 说一套、页面写另一套"的情况。**JSON-LD 的问题是缺字段，不是错字段。**

**B. employmentType 中英混用** → **未发现**。JSON-LD 侧 0 条含 CJK、0 条非 canonical；
中文/英文枚举混用发生在 DB 列（`Full time` vs `full-time` vs `FullTime` 是大小写/分隔符混用，
不是中英混用）。所以"中英枚举混用"这条假设在本样本中**不成立**。

**C. "not remote / no remote" 与 `jobLocationType=remote` 矛盾** → **未发现**（0 条）。
仅 2 页有 `jobLocationType`，128 页描述里 0 处出现 `not remote`/`no remote`/`非远程`。
这条假设在本样本中**不成立**，样本量也不足以否决它在全库的存在。

**D. `baseSalary` 出现 `","` / `Competitive` / 纯数字无币种周期** → JSON-LD `baseSalary` 0 条，
所以这三类缺陷在 JSON-LD 层**无从发生**；它们全部发生在 DB 的 `salary_range` 列，且形态比预期更糟：
```
$$136,600.00 - 142,500.00              ← $$ 双前缀（19/25）
$$200,000 to $250,000                  ← 区间两端只补了一个 $（19/25 同族）
$$113,600.00-$151,400.000              ← 末位多一个 0
0.00 To USD 175,500.00                 ← 首位数字丢失（2/25）
min: 200000; max: 350000; currency: USD; interval: per-year-salary   ← 原始 API 串（3/25）
$$17.15 - $34.25                       ← 时薪但无周期（16/25 无周期）
```
统计：25 条中 `$$` 双前缀 19、无周期 16、无币种符号 4、原始 API 串 3、首位丢数字 2、多一位 1。
**能直接展示的只有 1 条。**

**E. `validThrough` 早于 `datePosted`** → 不可测（`validThrough` 0 条）。
但要注意反向风险：128/128 全 `is_active=true` 且 0 条 `deadline`，**没有一条能过期**。

**F. 同一岗位在页面重复渲染** → 见 D7：69.9% 的页面正文片段在 DOM 中出现 ≥2 次。
因未做可视确认（无法区分 `hidden md:block` 双份响应式渲染），**只记为待确认**，不算已证实缺陷。

**G. 回退文案** → 全样本 **0 次**出现 `薪资未注明` / `Sponsor 未注明` / `未核实` / `薪资面议`。
`Competitive` 在 JD 正文出现 11/128（8.6%）、可见文本 28/128（21.9%）。
**当前展示策略是"没有就空着"，不是"没有就写回退文案"** —— 这与"页面上满地 '薪资未注明'"的假设相反。

## 5. 已查无问题（避免重复审计）

- **可用性**：128/128 全 HTTP 200，**0 个 404 / 0 个 410 / 0 个超时 / 0 个 429**。
  sitemap 里的 URL 在本样本中**没有失效**——不能因为过去个别 404 就推断 sitemap 质量差。
- **页面耗时**（含 TTFB 的总耗时，128 次实测）：mean 965 ms、p50 838 ms、p90 1,289 ms、
  p99 2,975 ms、max 4,103 ms。只有 1 页超过 4 s，无 >10 s 的尾延迟。
- **标题质量**：空标题 0、`Untitled` 0、标题与 DB 不一致 0。
- **JSON-LD 合法性**：128/128 可 `JSON.parse`，0 个语法错误，单页恰好 1 个 JobPosting，
  无重复注入、无 `@graph` 嵌套异常。
- **JD 正文完整度**：0 条 <200 字，p10 仍有 849 字。
- **HTML 体积**：单页 ~95 KB（样本 95,225 B），无异常膨胀。

## 6. 局限与未验证

1. **样本只覆盖 128 条 / 全库约 54.5 万条（0.023%）**。8 个等距分片、每片 16 条，
   只能说明"这 8 段 id 区间的表现"，**不外推到全库**；尤其 eightfold（1 条）、smartrecruiters（4 条）、
   oracle（7 条）不足以支撑任何来源级结论。
2. **8 个分片内 id 跨度**（实测抽样上下界）：shard0 4,311–105,279；shard3 193,965–224,520；
   shard6 286,275–310,799；shard9 375,179–402,385；shard12 461,662–485,026；
   shard15 544,876–568,340；shard18 620,946–645,893；shard21 699,029–716,038。
3. **"JD 正文含金额" 是正则启发式**（`$`/`£`/`€` + 数字，或数字 + `per year|/hr|annually`），
   可能命中非薪资金额（预算、门槛、奖金上限），所以 §2.4 的 `moneyInText` 是**上限估计**；
   对 §4-D4 的 greenhouse 52pp 缺口方向不构成影响，但绝对数可能偏高。
4. **重复渲染（D7）未做可视确认**：只数了 DOM 出现次数，未区分 CSS 隐藏的双份渲染。
   `tmp/live/deep2.json` 里有逐页 `occ` 计数可复核。
5. **未验证的假设**：JSON-LD 不输出 `baseSalary` 是"有意省略（避免错值）"还是"忘了接"。
   本任务只测现象。若是有意省略，D3 的修复前提要先解决 D1——**先把值修对，再往结构化数据里放**，
   否则等于把 19/25 的错值放大到搜索面。
6. **样本时间窗内的动态性**：`is_active`/`is_closed` 全绿只代表 12:00 这一刻；
   `last_verified_at` 在样本中已见到 2026-08-31 与 2026-11-27 两种，说明并非全量新鲜。

### 复现
- 抽样与抓取：`tmp/live-audit.mjs`（分片→随机抽样→串行抓取，写 `tmp/live/pages.jsonl`）
- JSON-LD 统计：`tmp/live-stats.mjs` → `tmp/live/stats.json`
- 内嵌 DB 行 + 枚举/薪资缺陷：`tmp/deep-extract.mjs`、`tmp/deep2.mjs` → `tmp/live/deep*.json`
- 原始 HTML 样本：`tmp/live/sample.html`；128 页正文：`tmp/live/pages.jsonl`
