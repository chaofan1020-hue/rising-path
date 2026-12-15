# R-1d 审计：v2 Top-30 的实际组成（Recall 是否测错了东西）

> 只读审计：只读 `scripts/fixtures/ai-match-eval/{profiles,snapshot-v8-6000,gold-set}.json`，**未改** `gold-set.json` / `profiles.json` / `snapshot*.json` / `src/lib/ai-match-scoring-v2.ts` / 评测脚本逻辑，未连接或写入生产库，未改 `liorvix-web`。
> 新增一次性分析脚本 `scripts/audit-ai-match-top30.ts`（只读，不改评测指标）。

## 0. 一句话结论

- 5 个画像 × Top30 = **150 条**：**A gold 33（22.0%）· B 合格但不在 gold 34（22.7%）· C 通过 v2 gate 但有偏差 83（55.3%）· D 不该出现 0（0%）**。
- 4 个可算 Recall 的画像（p1/p2/p4/p5，120 条）：A 33（27.5%）· B 34（28.3%）· C 53（44.2%）· D 0；**Recall@30 = 33.0%（33/100）**。
- **C 是最大桶，D=0**：v2 的门没有「漏」（Top30 里没有一条是被现有 gate 拦住又混进来的）；但门/特征不够细：p1 把硬件/其他工程当软件工程（21/28），p2 把非应届职能放进来（17/17），p3 把 29/30 海外产品岗放进来，p5 把 manager/高职级放进来（4/6）。
- **B 整体没有占大头（22.7%）**，但 **p5 单独 76.7%（23/30）**。B 的 34 条中有 **27 条（79.4%）`created_at` 晚于冻结 gold 宇宙的最新时间** —— 本次 Recall 偏低的**第一大原因是 gold 与 snapshot 版本漂移（gold 比 snapshot 早约 19 小时）**，不是「打分差」。
- **同代对照（剔除快照中比 gold 新的 1,671 条候选）Recall@30 = 60.0%，但 B 只有 9 条（6.0%）、C 仍 81 条（54.0%）、D=0**。所以 33% ↔ 60% 的差是版本漂移；60% ↔ 85% 的差在排序/特征（C 类非 gold 岗位占掉 Top30 席位）。
- **85% 作为单一验收目标问错了问题**，但不代表推荐已够好。建议拆成三个独立指标：**gate 通过率 / 同版本匹配度（precision@30）/ 新鲜度**，并修下面列出的四个真实特征缺口。

## 1. 口径与数据版本

| 项 | 值 |
| --- | --- |
| 候选池 | `snapshot-v8-6000.json`（v8_light，`p_limit=6000`，description/requirements 各截 1200 字） |
| 快照生成时间 | **2026-12-15T01:38:39Z** |
| gold | `gold-set.json` v2，`annotation=rule-seeded-v2`，**生成于 2026-12-14T06:18:02Z**（比快照早约 19h20m），`window_size=1200` |
| 候选数 | p1 6000 / p2 5201 / p3 6000 / p4 875 / p5 6000 |
| 有效 gold | p1 30 / p2 10 / p3 0 / p4 30 / p5 30（`denominator_repairs=0`） |
| 打分 | `AI_MATCH_SCORING_V2=1`（v2），与 `scripts/test-ai-match-recall.ts` 同一路径：sponsorship 过滤 → `scoreMatchFeatures` → `selectMatchCandidates(..., top=30)` |
| p3 的 Top30 | 评测脚本在 `effectiveGold=0` 时提前返回不排序；审计脚本用同一打分+选择逻辑单独跑了 p3 的 Top30 用于分类 |

**分类定义（本审计实际执行的）**

| 类别 | 定义 |
| --- | --- |
| A · gold | 在有效 gold（`gold[]` 且 review_queue verdict 仍为 gold）里 |
| B · 合格但不在 gold | 不在 A；通过 v2 选择门；并且按**冻结的 gold 标注规则**（地区 + 职级 + 角色词族/software 子族）也通过 → 只是没被选进 `gold[]`（公司上限 3 条、冻结后才出现、或不在本次 30 条名额里） |
| C · 通过 gate 但有偏差 | 不在 A；通过 v2 选择门；但 gold 标注规则失败（词族/子族、职级、地区、JD 年限冲突） |
| D · 不该出现 | 被 v2 选择门（`matchExclusionReason`）拦住、却仍出现在 Top30 里 |

> 说明：v2 的 gate 本身不含「词族」。任务简报里的 C 把「词族/职级/职能不一致」算作通过 gate 后的偏差，本审计沿用这个切分：gate 用 v2 选择门的真实规则，词族/子族与职级证据用 gold 标注规则判定。
>
> `review_queue` 对 **gold 候选是全量的**（p1 58、p4 35、p5 990 条 verdict=gold 都在队列里），但 rejected 是抽样（每画像最多 600 条、同标题同公司最多 2 条）。Top30 中 **107/150 不在 review_queue**，主要因为快照比 gold 新；这些行的 B/C 是按同一套冻结规则**重算**的，不是官方 verdict（见 §10）。

## 2. 分类结果

| 画像 | Top30 | A gold | B 合格但不在 gold | C 通过 gate 有偏差 | D 不该出现 | 有效 gold | Recall@30 | 规则 precision@30 (A+B)/30 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 30 | 0 (0.0%) | 2 (6.7%) | 28 (93.3%) | 0 | 30 | 0.0% | 6.7% |
| p2-uk-finance-newgrad | 30 | 9 (30.0%) | 4 (13.3%) | 17 (56.7%) | 0 | 10 | 90.0% | 43.3% |
| p3-cn-product-newgrad | 30 | 0 (0.0%) | 0 (0.0%) | 30 (100.0%) | 0 | 0 | n/a | 0.0% |
| p4-sg-data-1to3y | 30 | 23 (76.7%) | 5 (16.7%) | 2 (6.7%) | 0 | 30 | 76.7% | 93.3% |
| p5-us-marketing-1to3y | 30 | 1 (3.3%) | 23 (76.7%) | 6 (20.0%) | 0 | 30 | 3.3% | 80.0% |
| **合计（5 画像）** | **150** | **33 (22.0%)** | **34 (22.7%)** | **83 (55.3%)** | **0 (0%)** | **100**（4 画像） | **33.0%**（4 画像） | **44.7%** |
| **合计（4 个可算画像）** | **120** | **33 (27.5%)** | **34 (28.3%)** | **53 (44.2%)** | **0 (0%)** | **100** | **33.0%** | **55.8%** |

**D 类明细：无（0/150）。** 对 150 条逐条重跑 `matchExclusionReason(job, candidateProfile)`，全部返回 `null`。Top30 选择器本身在选岗前就过滤 gate，所以 D=0 是「按构造 + 复核」的结果。

> ⚠️ p3 的 29 条「地区错误」不算 D：v2 的 `jobMarket()` 只认 US/CA、UK、AU、SG、HK、中国城市，`Bangalore / Romania / Mexico / India / Dubai` 等**判不出市场时一律放行**（设计如此：宁放行不误杀）。它通过了 v2 gate，但按 gold 地区规则失败 → 归 **C-region**。这不是泄漏，是门的设计缺口。

**与任务简报的差异**：简报写「Recall@30 = 60%」，本次在 `snapshot-v8-6000.json` 上实测是 **33.0%**；这个 60% 来自另一份**同代对照**派生快照（见 §5.1），不是原始 `snapshot-v8-6000.json`。在 `snapshot-v8-1200.json` 上是 50.0%（5+4+23+18=50/100）。R-1c 文档里的 **63.0%** 是 1200 档「**池内排序命中率**（in-pool rank hit rate）」，不是 Recall@30。

## 3. C 类拆分：哪个特征没区分开

**子类（按优先级 role → stage → region 归类，互斥）**

| 子类 | 定义 | 全 5 画像 | p1 | p2 | p3 | p4 | p5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C-role-same-family-wrong-subfamily | 词族对、子族错（如 engineering/hardware、engineering/other） | 21 | 21 | 0 | 0 | 0 | 0 |
| C-role-cross-family | 跨词族 | 17 | 0 | 0 | 16 | 1 | 0 |
| C-stage-unproven | 职级无法证明为校招/1–3 年（track=unknown，无 entry 证据） | 31 | 7 | 17 | 7 | 0 | 0 |
| C-stage-higher | 职级更高（experienced） | 5 | 0 | 0 | 0 | 1 | 4 |
| C-region | 地区不符或无法判定 | 9 | 0 | 0 | 7 | 0 | 2 |
| **合计** | | **83** | **28** | **17** | **30** | **2** | **6** |

**独立失败计数（同一条 C 可能同时 fail 多个维度）**

| 画像 | C 总数 | role 失败 | stage 失败 | region 失败 | 其中职位更高 | 其中更低（实习） |
| --- | --- | --- | --- | --- | --- | --- |
| p1 | 28 | 21 | 15 | 0 | 0 | 0 |
| p2 | 17 | 0 | 17 | 0 | 0 | 0 |
| p3 | 30 | 16 | 16 | 29 | 0 | 0 |
| p4 | 2 | 1 | 1 | 0 | 1 | 0 |
| p5 | 6 | 0 | 4 | 2 | 4 | 0 |
| **合计** | **83** | **38** | **53** | **31** | **5** | **0** |

**逐画像判读**

- **p1（SWE 应届）**：21 条是「同词族、非 software 子族」—— `Test Engineer I, Structures Test`、`Electrical Engineer, Facilities Infrastructure`、`Mechanical Commissioning Engineer`、`Controls Engineer`、`CAD Software Engineer, Silicon Design Infrastructure`、`GPU DE Engineer`、`ASICS Engineer`、`#Engineer - Modem Technologies` 等；另 7 条是 software 岗但职级证据不足（`Software Engineer, iOS`、`Cloud Engineer`、`File Systems Software Engineer` 等，`job_type=FULL_TIME/未知`、`track unknown`、`min years` 缺失或无 entry 信号）。**v2 的 role 信号只到 `roleFamilyOfTitle`（engineering），同词族 role=0.75、tier=0；它不区分「软件工程师」与「机械/电气/测试工程师」**。这是 p1 的 Top30 里 21 条不达标的直接原因。
- **p2（英国金融应届）**：17 条全是职级证据不足 —— `Internal Audit - Executive Assistant`、`Finance Admin Assistant`、`Credit Specialist`、`Governance and Compliance Support Officer`、`Chartered Financial Planner`、`Quantitative Strategist`、`Portfolio Financing and Optimization Trader`、多条 `Private Equity Investor Relations Event Volunteer/Conference Volunteer`。**v2 只挡显式 senior 标题，不要求应届证据**（`senior` 画像下 gold 要求 entry 信号 / `min≤1` / `job_type=校招`）。这 17 条在 v2 里是 track=unknown → TRACK_FIT 0.75 → tier 0。**特征没区分开：entry-level 证据 / stage track**。
- **p3（国内产品应届）**：**29/30 地区不对**（Bangalore、Bucharest、Mexico、India、Switzerland、France、Thailand、Brazil、Portugal、Dubai、Saudi…），16 条跨词族（operations/data/design/marketing/other：`Graduate Project Manager`、`UX Writer`、`Product Marketing Analyst`、`Measurement Technician`、`Production Technician`…），唯一一条中国岗（`Guangzhou, China` 的 `Visual Design Artist`，rank 5）也被 gold 判为 design/unknown。**根因是检索与地区门**：p3 的 RPC `scopes=[]`（没有国内 scope），v2 对判不出市场的地区放行。这不是 gold 新鲜度问题。
- **p4（新加坡数据分析 1–3 年）**：只有 2 条 C：`Growth Data Analyst`（gold 规则因「growth 先出现」判 marketing → rejected；v2 按别名判 direct/alias，**产品上 v2 更合理**）和 `Data Centre Critical Infrastructure Engineer`（experienced，gold stage 拒绝）。**p4 的 Top30 规则 precision 93.3%，问题基本不在 v2；反而是 gold 的 data 词族过宽**（gold 里还有 `Data Center Technician` / `Data Curation Specialist` / `Data Cloud Account Partner` 之类）。
- **p5（美国市场营销 1–3 年）**：4 条 manager/experienced（`Content & Editorial Manager`、`Manager, Consumer Integrated Marketing`、`Manager, Talent Brand and Creator Marketing`、`YouTube Content Creator and Channel Manager`）+ 2 条地区 `North America`/`Remote - North America`（gold 判无法判定）。**v2 的经验上限 = stageCeiling(3) + tolerance(1) + experienceYears(2.83) ≈ 6.83 年**，且 seniority 门只挡 senior/lead/staff/director/head/vp/chief（不挡 `Manager`）→ 4–6 年要求/Manager 岗也能过。

## 4. recency_rank 分布

### 4.1 gold 的 recency_rank（确认 gold 是不是「最新那批」）

| 画像 | n | min | 中位数 | P90 | max | rank > 1200 的条数 | 最新 gold 的 created_at |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 30 | 263 | **1325** | 2505 | 2584 | 18 / 30 | 2026-12-11T23:33:48Z |
| p2-uk-finance-newgrad | 10 | 18 | 1088 | 1352 | 1384 | 3 / 10 | 2026-12-11T22:47:58Z |
| p3-cn-product-newgrad | 0 | — | — | — | — | — | — |
| p4-sg-data-1to3y | 30 | 6 | 196 | 292 | 303 | 0 / 30 | 2026-12-11T16:02:58Z |
| p5-us-marketing-1to3y | 30 | 32 | 139 | 194 | 218 | 0 / 30 | 2026-12-11T22:38:05Z |

**结论：gold 不是「宇宙里最新 30 条」，而是「按 `created_at` 倒序扫到的前 30 条满足地区+职级+角色规则的岗位（同公司上限 3 条）」**。

- p1 的 universe 6000 条里 `eligible_count=58`（58 条规则通过），`gold[]` 取最前面的 30 条；因为前 262 名未通过规则，所以 gold 的 rank 落在 **263–2584**，中位数 1325 已经超出 1200 时间窗（这正是 R-1a `window_recall=p1 40%` 的来源）。
- p5 的 universe 5985 条里 `eligible_count=990`，只取最前面 30 条 → gold 的 rank 是 **32–218**。
- 所以简报里 B 的机制「因为 `recency_rank > 30`」不准确：真正的机制是「排名在**第 30 个规则合格岗位**之后」，这个分界可以是 rank 218（p5），也可以是 rank 2584（p1）；而且还有公司上限 3 条的二次截断（p1 另有 28 条、p4 5 条、p5 960 条 verdict=gold 因公司上限没进 `gold[]`）。

### 4.2 Top30 的 recency_rank

| 画像 | 有 rank 条数 | min | 中位数 | P90 | max | 无 rank 条数 |
| --- | --- | --- | --- | --- | --- | --- |
| p1 | 0 / 30 | — | — | — | — | 30 |
| p2 | 13 / 30 | 18 | 1080 | 1352 | 1384 | 17 |
| p3 | 1 / 30 | 5 | 5 | 5 | 5 | 29 |
| p4 | 25 / 30 | 6 | 138 | 283 | 319 | 5 |
| p5 | 2 / 30 | 32 | 32 | 34 | 34 | 28 |
| **合计** | **41 / 150** | — | — | — | — | **109** |

`recency_rank` 只存在于冻结 gold 宇宙（`review_queue`）里；**109/150 条 Top30 没有 rank**，因为它们在冻结时还没有进入 gold 宇宙（见 §5）。有 rank 的 41 条里：p2 中位 1080（贴近 p2 gold 中位 1088，符合「取最前面的合格岗」），p4 中位 138，p5 中位 32。**单凭这套冻结 fixture 无法给出全部 150 条的 recency_rank 分布**；缺失本身就是版本漂移的证据。

## 5. 版本漂移：本次最大的混淆变量

- gold 生成于 **2026-12-14T06:18:02Z**；`snapshot-v8-6000.json` 生成于 **2026-12-15T01:38:39Z**（晚约 19h20m）。
- 各画像 gold 宇宙最新时间：p1 `2026-12-14T06:16:39Z`、p2 `2026-12-13T22:27:26Z`、p3 `2026-12-11T22:33:14Z`、p4 `2026-12-14T03:03:42Z`、p5 `2026-12-14T05:17:24Z`。
- **Top30 中 `created_at` 晚于 gold 宇宙最新时间**：p1 **30/30**、p2 5/30、p3 17/30、p4 1/30、p5 **26/30** → **79/150（52.7%）**；4 个可算画像 62/120（51.7%）。
- Top30 中不在 `review_queue`：**107/150**；只有 41/150 有 `recency_rank`；在冻结 `review_queue` 里的只有 43/150。
- **B 的 34 条**：27 条（79.4%）`created_at` 晚于 gold 宇宙最新；1 条（p4 `329148 Data Engineer`，rank 319）在冻结宇宙内但被公司 3 条上限挤出；其余 6 条不在 review_queue（大概率冻结后才入库或落在抽样外）。
- **p1 的 0%**：p1 Top30 的 created_at 全部是 Dec 14 16:32–Dec 15 00:38，而 p1 最新的 gold 是 Dec 11 23:33。**任何按新鲜度排序的推荐器都会把 Dec 14 的新岗排到前面，而冻结 gold 里根本没有这些岗位** → 这部分是确定的机械性失分。但 p1 的 30 条里也只有 2 条（`Full Stack Engineer`、`Software Engineer, Systems`）符合 gold 规则，28 条仍因 subfamily/stage 不达标 —— 所以 p1 的低分是「版本漂移 + 规则口径」叠加，不全是漂移。

### 5.1 同代对照：解释「跨代 33% / 同代 60%」

主会话另有一份派生快照 `tmp/ai-match-pool/snapshot-v8-6000-cutoff-at-1200.json`：从 `snapshot-v8-6000.json` 中删掉 `created_at > 2026-12-14T07:26:59.884Z`（1200 快照最新一条）的 1,671 条候选，让候选池与 gold 同一时代。用同一审计脚本重跑（`--snapshot=...`），结果：

| 画像 | Top30 | A | B | C | D | 有效 gold | Recall@30 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 30 | 9 (30.0%) | 0 | 21 (70.0%) | 0 | 30 | 30.0% |
| p2-uk-finance-newgrad | 30 | 9 (30.0%) | 3 (10.0%) | 18 (60.0%) | 0 | 10 | 90.0% |
| p3-cn-product-newgrad | 30 | 0 | 0 | 30 (100.0%) | 0 | 0 | n/a |
| p4-sg-data-1to3y | 30 | 24 (80.0%) | 4 (13.3%) | 2 (6.7%) | 0 | 30 | 80.0% |
| p5-us-marketing-1to3y | 30 | 18 (60.0%) | 2 (6.7%) | 10 (33.3%) | 0 | 30 | 60.0% |
| **合计（5 画像）** | **150** | **60 (40.0%)** | **9 (6.0%)** | **81 (54.0%)** | **0** | 100（4 画像） | **60.0%** |
| **合计（4 个可算画像）** | **120** | **60 (50.0%)** | **9 (7.5%)** | **51 (42.5%)** | **0** | 100 | **60.0%** |

- 同代 Recall@30 = **60.0%（60/100）**，与 R-1c-window 文档一致；缓存 `tmp/audit-eval-6000.json` 的 33% 是原始 `snapshot-v8-6000.json`（跨代）的结果。我用评测脚本重跑两份快照，`top_ids` 集合完全一致（p2 仅顺序因并列打破略有不同），**p1 hits=0 可复现**；不是评测时间点不同造成的。
- 同代下 B 从 **34（22.7%）降到 9（6.0%）** —— 跨代多出来的 25 条 B 几乎全是「冻结后才出现的合格岗位」。C 仍是最大桶（同代 54.0%）。
- 同代池覆盖 99/100 条 gold，Top30 命中 60 条：**没进 Top30 的 39 条 gold 全部在候选池里但排在 Top30 之后**（p1 20、p2 1、p4 6、p5 12）。所以同代 60%→85% 的 25pp 缺口在**排序/特征**：C 类非 gold 岗位占了 81 个 Top30 席位（同代），把这些位置换回 gold 才能上 85%。
- **对假设的修正**：「gold 只是新鲜度标签」只解释了跨代 B 的 34 条里约 25 条；同代下 B 只有 6%，而 C 占 54% —— 剩余问题主要是 v2 的特征/门与 gold 标注规则不一致（software 子族、entry 证据、未知地区、Manager/经验上限）。

## 6. 非 gold 岗位特征

- 非 gold 共 **117 条**；**117/117 与画像同 direction**（snapshot 的 RPC 本身就按 `execution.directions` 过滤，direction 不是漏因）。
- **跨词族 17 条**：p3 16 条、p4 1 条；p1/p2/p5 均为 0（它们都是同大词族内的子族/职级问题）。
- **同一 direction、职位更高/更低**：C 中 stage 失败独立计数 53 条 —— **更高（experienced）5 条**（p4 1、p5 4）、**更低（实习）0 条**、**无法证明为应届/1–3 年（unknown）48 条**。按优先级子类口径是 stage-unproven 31 条 + stage-higher 5 条。
- **同词族但子族/职能不对 21 条**（全部 p1）。所以 p1 的问题不是「跨词族」，而是「词族内没有 software 子族区分」。

## 7. 口径敏感性：为什么 85% 不能当唯一目标

| 口径 | 分子 / 分母 | 值 |
| --- | --- | --- |
| Recall@30（现役，有效 gold 分母） | 33 / 100（4 个可算画像） | **33.0%** |
| 规则 precision@30 = 符合 gold 规则（A+B）/ Top30 | 67 / 150；4 画像 67 / 120 | **44.7%；55.8%** |
| 宽口径：v2 gate 通过 + 地区正确 + 目标词族/子族正确（stage 未证明也算） | 91 / 150；4 画像 91 / 120 | **60.7%；75.8%** |
| D 率（gate 泄漏） | 0 / 150 | **0%** |

同一份 Top30 可以按口径读出 33% / 44.7% / 60.7% / D=0。**85% 的达成与否，很大程度取决于标签怎么定义，而不是推荐质量**。

## 8. 结论：85% 这个目标是不是问错了问题

**是，作为单一验收目标问错了。** 但不是因为推荐已经够好，而是三个结构问题：

1. **版本漂移**：gold 比 snapshot 早 19 小时冻结，79/150 Top30 晚于 gold 宇宙最新时间（p1 30/30），数学上不可能命中。即使推荐 100% 正确、100% 按新鲜度排序，Recall 也会随时间机械性下降。这是**测量设计 bug**，不是模型问题。
2. **gold 同时编码了四个东西**：规则合格（地区+职级+角色/子族）、新鲜度（按 rank 取前 30 个合格岗）、公司上限 3 条、以及冻结时刻。Recall 把这四个混在一个数里；p5 的 990 条合格岗只取 30 条、p1 的中位 rank 1325 都说明「新鲜度 + 名额」能主导分数。
3. **口径极不稳定**：33% → 44.7% → 60.7% → 91%（如果反过来把非 gold 也算命中）都说得通。85% 这个门槛可以被「重定义标签」达到或达不到，不适合作为唯一发布闸门。

**同代对照进一步说明 85% 不是单纯被「新鲜度口径」压低**：把候选池切到与 gold 同时代后（§5.1），Recall@30 从 33.0% 升到 **60.0%**，但组成是 A 60 / B 9 / C 81 / D 0——B 只有 6.0%，C 仍占 54.0%，81 个 Top30 席位被不满足 gold 规则的非 gold 岗位占着。版本漂移解释的是 33% → 60% 的 27pp；60% → 85% 的 25pp 仍在**排序/特征**（C），不是新鲜度。所以「85% 是问错了问题」与「匹配质量确实有偏差」两件事同时成立。

**但低 Recall 也不全是尺子问题**：跨代 C=55.3%（4 个可算画像 44.2%），同代 C=54.0%，且 D=0。真实偏差集中在：
- p3：29/30 地区不对（RPC 无国内 scope + v2 对未知市场放行）——**最大的真实垃圾来源**；
- p1：21/30 是硬件/其他工程而非 software（v2 role 信号没有 software 子族）；
- p2：17/30 无法证明为应届（v2 gate 不要求 entry 证据，只挡 senior 标题）；
- p5：4/30 manager/experienced + 2/30 地区 unknown（经验上限 ≈6.83 年、Manager 不挡）；
- p4：规则 precision 93.3%，基本健康；2 条 C 中 1 条是 gold 规则把 `Growth Data Analyst` 判成 marketing（产品上 v2 更对），另 1 条是职级 experienced。

**「Top30 里有多少其实也合格」**：

- 严格按 gold 规则（地区+职级+词族/子族）：**B = 34/150 = 22.7%**（4 个可算画像 34/120 = 28.3%）；加上已命中的 A，**符合 gold 规则的共 67/150 = 44.7%**（4 画像 55.8%）。
- 分画像 B：**p5 23/30（76.7%）、p4 5/30（16.7%）、p2 4/30（13.3%）、p1 2/30（6.7%）、p3 0/30**。所以「B 占大头」只在 p5 成立；整体是 C 占大头。
- 另有 24 条（p1 7 + p2 17）通过 gate、地区与词族正确，但职级无法证明为应届（C-stage-unproven）；是否算「合格」需要产品判断——我倾向：p1 的 7 条 software 岗可算（只是没有 entry 字样），p2 的 17 条多数不算（`Executive Assistant`、`Event Volunteer`、`Trader` 等并非应届目标职能）。

## 9. gold 构造方式的改法建议

1. **同步冻结（必做，成本最低）**：snapshot 与 gold 必须同一版本；任何 `--snapshot` 重建（如 6000 档）都要同时重跑 gold 标注，或让 eval 直接拒绝版本不一致的 fixture。当前 19 小时漂移让 79/150 Top30 天然不可能命中；临时可用「截断到同代」的派生快照（§5.1）做对照，但不应长期靠手工派生。
2. **双标签（推荐）**：
   - `eligible`（硬条件，二值）：地区、工作类型、职级带、词族/子族、sponsorship、经验上限 → 用来算 **gate 通过率 / precision@30**；
   - `freshness`（created_at / recency_rank）→ **独立指标**（中位年龄、≤7 天占比、≤24 小时占比），不再塞进 Recall 分母；
   - `relevance`（匹配度：职能/技能/偏好）→ 独立指标，上线后用真实点击/收藏校准。
3. **如果保留 Recall**：从候选池按**时间桶**抽 gold（每个时间桶固定 N 条），而不是只取最新 30 条；只比较同一版本、同一时间桶。否则新鲜度会永远主导。
4. **人工复核优先级**：p4 的 `Data Center Technician` / `Data Curation Specialist` / `Data Strategist` 等（gold 的 data 词族过宽）；p1 的 hardware 边界；p2 只有 10 条 gold（insufficient）；p3 没有 gold（不可计算）。
5. **验收组合（替代单一 85% Recall@30）**：
   - D 率 = 0（当前 0/150；建议把 p3 的地区、p5 的 Manager/经验上限纳入后复测）；
   - 规则 precision@30 = (A+B)/30（当前 44.7% / 4 画像 55.8%）；
   - Freshness：中位发布年龄 / ≤7 天占比；
   - Recall 仅作同版本、同时间桶的诊断项。
6. **按本次审计的具体特征缺口修 v2**（在换尺子之后再做）：
   - p1：role 信号加 **software 子族**（hardware/other 降档），避免机械/电气/测试工程师占满 tier 0；
   - p2：应届画像要求 **entry 证据**（entry 标题 / min≤1 / 校招）或把 `track=unknown` 从 tier 0 降档；
   - p5：收紧经验上限（当前 `3 + 1 + 2.83 = 6.83` 年），并把 `Manager` 纳入 1–3 年画像的 seniority 门；
   - p3：补国内 scope / 让「判不出市场」在目标市场为 CN 时不再无条件放行（否则 29/30 是海外岗）。

## 10. 假设与局限

- **重算 vs 官方标注**：107/150 条 Top30 不在冻结 `review_queue` 里（快照比 gold 新）。这些行的 B/C 是用 builder 里冻结的规则（同一套正则/职级判定）重算的，不是人工/冻结 verdict；地区回退用 `goldRegionPatterns`（已观察到的 p1/p2/p4/p5 Top30 行都带对应国家/城市关键字）。B/C 的具体条数对规则边界（如 `Manager`、`track=unknown`）敏感。
- p3 的 Top30 不是 `test-ai-match-recall.ts` 输出的（gold=0 时脚本提前返回），是审计脚本用同一打分+选择逻辑补跑的。
- `snapshot-v8-6000.json` 的 description/requirements 截到 1200 字，会影响 skill 信号（不参与本审计的 role/gate 分类）。
- 未连库、未改生产、未改评测脚本指标；`gold-set.json` 仍是 `rule-seeded-v2`，人工复核尚未完成，所有结论继承这一前提。
- 复现：
  ```powershell
  $env:AI_MATCH_SCORING_V2='1'
  pnpm tsx scripts/audit-ai-match-top30.ts --json=tmp/r1d-audit-detail.json
  # 同代对照（派生快照：剔除 1200 快照之后新增的 1,671 条候选）
  pnpm tsx scripts/audit-ai-match-top30.ts --snapshot=tmp/ai-match-pool/snapshot-v8-6000-cutoff-at-1200.json --json=tmp/r1d-audit-detail-cutoff.json
  # 基线对照（同一 v2 + top30）
  pnpm tsx scripts/test-ai-match-recall.ts --offline --snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-6000.json --top=30
  ```

## 附录：Top30 逐条明细

> 类别后括号是子类；`标注 verdict` 为 `—` 表示该行不在冻结 `review_queue` 中（B/C 为规则重算）；`recency_rank` 为 `—` 表示不在冻结 gold 宇宙。

### p1-us-swe-newgrad（应届 Tier1 对口 美国 软件工程）

A=0 · B=2 · C=28 · D=0（有效 gold 30 条，Recall@30 = 0.0%）

| # | id | 标题 | 地区 | 标注 verdict | recency_rank | 类别 | 判定依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 729847 | Test Engineer I, Structures Test | Long Beach, California, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 2 | 729551 | Triton Compiler and Kernel Software Engineer | Albuquerque, New Mexico, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 3 | 727559 | Demo Engineer | Remote - US Central, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 4 | 726236 | Full Stack Engineer | Westlake, TX, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 5 | 729698 | #Engineer - Modem Technologies | San Diego, California, United States of America | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 6 | 729605 | CAD Software Engineer, Silicon Design Infrastructure | Austin, United States of America | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 7 | 729588 | File Systems Software Engineer | Cupertino, California, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 8 | 729559 | DDR PHY AMS Engineer | Boxborough, Massachusetts, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 9 | 729543 | Software Engineer, Systems | Bellevue, WA, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 10 | 729540 | Software Engineer, iOS - Standalone Apps | Menlo Park, CA, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 11 | 729083 | Server Lifecycle Automation Engineer | New York, New York, United States of America | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 12 | 727895 | Cloud Engineer | Colorado Springs, CO, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 13 | 726815 | Junior Opto-Mechanical Engineer | Danbury, CT, US, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 14 | 726170 | Entry-Level Environmental Engineer, Geologist, or Scientist | Arlington, VA, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 15 | 724797 | Software Developer (Systems Software) | Chantilly, Virginia, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 16 | 729892 | Test Engineer, Integration (Starship) | Starbase, TX, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 17 | 729702 | GPU DE Engineer | San Diego, California, United States of America | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 18 | 729705 | ASICS Engineer | San Diego, California, United States of America | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 19 | 729678 | Engineer - Physical Methods | US - California - Thousand Oaks, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 20 | 729608 | Embedded Firmware Engineer - Image Signal Processor (ISP) | Cupertino, United States of America | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 21 | 729553 | ROCm Compiler Optimization Engineer | Austin, Texas, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 22 | 729343 | Automation & Controls Engineer, Launch Pad (Starship) | Starbase, TX, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 23 | 728897 | Application Architect-Red Hat Cloud | Dallas, US, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 24 | 728882 | Application Developer-RDBMS | Dallas, US, United States | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 25 | 728764 | Project - Managed Services Engineer II | Seattle, Washington, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 26 | 728430 | Controls Engineer | Merrimack, NH, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 27 | 728329 | Productivity Engineer | Santa Clara, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |
| 28 | 727847 | Electrical Engineer, Facilities Infrastructure | Cape Canaveral, FL, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 29 | 727642 | Mechanical Commissioning Engineer | New Albany, Ohio, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/hardware） |
| 30 | 727636 | CSA Commissioning Engineer | New Albany, Ohio, United States | — | — | C (C-role-same-family-wrong-subfamily) | 词族同、子族错（engineering/other） |

### p2-uk-finance-newgrad（应届 Tier2 相关 英国 金融）

A=9 · B=4 · C=17 · D=0（有效 gold 10 条，Recall@30 = 90.0%）

| # | id | 标题 | 地区 | 标注 verdict | recency_rank | 类别 | 判定依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 723203 | Finance Graduate (GDP - September 2027 Start) | Harlow, Essex, United Kingdom | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 2 | 721138 | Internal Audit - Executive Assistant - Birmingham | Birmingham, West Midlands, England, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 3 | 723385 | Credit Specialist - Involuntary Prepayment Workstream | London (GB), United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 4 | 721402 | Finance Admin Assistant | UK, United Kingdom | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 5 | 721539 | High Yield Credit Sector Specialist | London United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 6 | 714128 | Execution Quant Analyst - Commodities | London, United Kingdom | gold | 18 | A | 有效 gold |
| 7 | 696715 | Graduate Compliance Associate | London, United Kingdom | gold | 293 | A | 有效 gold |
| 8 | 702822 | Finance Business Partner - People & Workforce Planning | Munich - Berlin - London | disputed | 201 | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 9 | 699662 | Governance and Compliance Support Officer | Pontypool, South Wales, United Kingdom | disputed | 236 | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 10 | 696097 | Chartered Financial Planner | Bristol, United Kingdom | disputed | 319 | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 11 | 699558 | Quantitative Strategist, Trading and Client Controls | London, United Kingdom | disputed | 238 | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 12 | 686889 | Portfolio Financing and Optimization Trader | London United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 13 | 684206 | Finance Assistant - Group Finance | London, England, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 14 | 661963 | Financial Analyst, Amazon Leo | GB, London | gold | 1146 | A | 有效 gold |
| 15 | 664177 | Analyst, Trading Operations | London, Great Britain, United Kingdom | gold | 1080 | A | 有效 gold |
| 16 | 663875 | Treasury Analyst | London, United Kingdom | gold | 1088 | A | 有效 gold |
| 17 | 661275 | New Business Executive at Private Equity Insights | London, United Kingdom | gold | 1183 | A | 有效 gold |
| 18 | 650248 | Junior Execution Quant | London, United Kingdom | gold | 1384 | A | 有效 gold |
| 19 | 652642 | Client - Citi Institutional Credit Management, Full Time Analyst, London, UK 2027 | London United Kingdom | gold | 1283 | A | 有效 gold |
| 20 | 651055 | Treasury Analyst | GB - London, United Kingdom | gold | 1352 | A | 有效 gold |
| 21 | 641404 | Financial Analyst | United Kingdom London Full time Analyst/Executive/Investment Analyst | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 22 | 654747 | Finance Analyst | London, United Kingdom | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 23 | 648980 | Corporate Finance Event Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 24 | 648796 | Private Equity Investor Relations Event Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 25 | 648795 | Private Equity Investor Relations Conference Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 26 | 648793 | Private Equity Investor Conference Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 27 | 648725 | Private Equity Investor Relations Event Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 28 | 648724 | Private Equity Investor Relations Conference Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 29 | 648664 | Private Equity Investor Relations Event Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 30 | 648661 | Private Equity Investor Relations Conference Volunteer | London, United Kingdom | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |

### p3-cn-product-newgrad（应届 Tier3 跨专业 国内一线 产品）

A=0 · B=0 · C=30 · D=0（有效 gold 0 条，Recall@30 = n/a）

| # | id | 标题 | 地区 | 标注 verdict | recency_rank | 类别 | 判定依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 724805 | Product Analyst | Bangalore, India | — | — | C (C-region) | 地区不符/无法判定（Bangalore, India） |
| 2 | 718786 | P2P Process Product Owner (f/m/x) | Bucharest, Romania | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 3 | 710941 | 206899 - Product Owner | Mexico | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 4 | 703984 | 206897 - Product Owner (Técnico) | Mexico City, Mexico City, Mexico | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 5 | 673100 | Product Owner / Game Designer (Crash & Instant Games ONLY) | India | — | — | C (C-region) | 地区不符/无法判定（India） |
| 6 | 663393 | SAP Product Analyst | Switzerland | — | — | C (C-region) | 地区不符/无法判定（Switzerland） |
| 7 | 644722 | Junior Product Manager - Apprenticeship (f/m/d) | Lille, Upline, Nord, France | — | — | C (C-region) | 地区不符/无法判定（Lille, Upline, Nord, France） |
| 8 | 649123 | Product Operations Analyst | Bangkok, Thailand | — | — | C (C-region) | 地区不符/无法判定（Bangkok, Thailand） |
| 9 | 635715 | Product Operations Administrator (Product Operations) (3 months contract) | Bangkok, Thailand | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 10 | 626750 | Product Owner - PIX | Brazil- São Paulo | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 11 | 608146 | Product Owner Pleno - Campinas/SP | Campinas, São Paulo, Brasil, Brazil | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 12 | 607534 | Product Analyst - ComparaJá | Lisbon, Portugal | — | — | C (C-region) | 地区不符/无法判定（Lisbon, Portugal） |
| 13 | 597031 | Technical Product Owner (TPO) – Mobile App (Flutter) \| Presencial CDMX | Santa Catarina, Nuevo León, Brazil | — | — | C (C-stage-unproven) | 职级无法证明为 校招（unknown） |
| 14 | 728538 | 2027 MBA University Graduate - Product Manager | 2 Locations | — | — | C (C-region) | 地区不符/无法判定（2 Locations） |
| 15 | 723198 | Graduate Project Manager – Advanced Products  (GDP - September 2027 Start) | Glenrothes, Fife | — | — | C (C-role-cross-family) | 跨词族（operations） |
| 16 | 721185 | Corporate Planning & Management-Bengaluru-Analyst-Business Intelligence | Bengaluru, Karnataka, India | — | — | C (C-role-cross-family) | 跨词族（data） |
| 17 | 719555 | UX Writer | Hybrid, Hybrid | — | — | C (C-role-cross-family) | 跨词族（design） |
| 18 | 724432 | Product Marketing Analyst 4 | Czech Republic; BRNO, Czech Republic; PRAGUE, Czech Republic, Czechia | — | — | C (C-role-cross-family) | 跨词族（marketing） |
| 19 | 723625 | Measurement Technician (m/w/d) | Parsdorf, Bavaria, Germany | — | — | C (C-role-cross-family) | 跨词族（other） |
| 20 | 723618 | Ingénieur d'application Medtech - Mako Product Specialist - Loire (H/F) | Lyon, France | — | — | C (C-role-cross-family) | 跨词族（other） |
| 21 | 721230 | Vetőmag üzemi folyamat támogató munkatárs | Mezőtúr, hu, Hungary | — | — | C (C-role-cross-family) | 跨词族（other） |
| 22 | 720755 | Production Technician | Spain- Sevilla (TDY) | — | — | C (C-role-cross-family) | 跨词族（other） |
| 23 | 719261 | Product Trainer-2 | India | — | — | C (C-role-cross-family) | 跨词族（other） |
| 24 | 716657 | Graduate Program, Product - ComparaJá | Lisbon, Portugal | — | — | C (C-role-cross-family) | 跨词族（other） |
| 25 | 716032 | Product Specialist Immunology | Dubai, Dubai, ae, United Arab Emirates | — | — | C (C-role-cross-family) | 跨词族（other） |
| 26 | 715981 | Production Operator | Saudi Arabia | — | — | C (C-role-cross-family) | 跨词族（other） |
| 27 | 714769 | Bilingual Subrogation Analyst (English/French) | 7 Locations | uncertain | — | C (C-role-cross-family) | 跨词族（other） |
| 28 | 705656 | Visual Design Artist - Unpublished R&D Product (Contract) | Guangzhou, China | rejected | 5 | C (C-role-cross-family) | 跨词族（design） |
| 29 | 714628 | Especialista de producto - Hibrido (CDMX) | Mexico City, Mexico City, Mexico | — | — | C (C-role-cross-family) | 跨词族（other） |
| 30 | 708943 | MECATRONICO DE MANUTENÇÃO I - 36869 36909 | Campinas, SP, br, Brazil | — | — | C (C-role-cross-family) | 跨词族（other） |

### p4-sg-data-1to3y（1–3 年 Tier2 对口 新加坡 数据分析）

A=23 · B=5 · C=2 · D=0（有效 gold 30 条，Recall@30 = 76.7%）

| # | id | 标题 | 地区 | 标注 verdict | recency_rank | 类别 | 判定依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 720735 | Data Center Technician, Data Center Server Operations | Singapore | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 2 | 708998 | Data Center Technician, Global Server Operations | Singapore | gold | 6 | A | 有效 gold |
| 3 | 696160 | Market Data Analyst | Singapore, Singapore | gold | 18 | A | 有效 gold |
| 4 | 695437 | Data Entry Administrator & Business Analyst | Singapore | gold | 20 | A | 有效 gold |
| 5 | 694914 | Data Modeller – Data Vault 2.0 | Singapore | gold | 21 | A | 有效 gold |
| 6 | 670161 | Machine Learning Engineer | Singapore | gold | 52 | A | 有效 gold |
| 7 | 647748 | Data Curation Specialist | Singapore | gold | 70 | A | 有效 gold |
| 8 | 641559 | Analytics Product Group, Technology Product (Aladdin), Vice President | Tokyo, JP Singapore, Singapore | gold | 72 | A | 有效 gold |
| 9 | 640833 | Data Center Technician, Third Party Data Centers | Singapore | gold | 73 | A | 有效 gold |
| 10 | 636864 | Data Scientist | Singapore - Singapore | gold | 82 | A | 有效 gold |
| 11 | 635466 | Data Engineer (Data & Systems Engineering) | Singapore, Singapore | gold | 89 | A | 有效 gold |
| 12 | 622997 | Localization AI Innovation Specialist, Data Center Learning Localization | SG, Singapore | gold | 99 | A | 有效 gold |
| 13 | 572323 | Data Strategist, Investor Sales APJ (Pre-Sales & Post Sales) | Singapore | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 14 | 574208 | Data Centre Engineer | Singapore | gold | 119 | A | 有效 gold |
| 15 | 366876 | Growth Data Analyst | Singapore | rejected | 239 | C (C-role-cross-family) | 跨词族（marketing） |
| 16 | 334176 | Data Analyst | Singapore | gold | 303 | A | 有效 gold |
| 17 | 376743 | Data Scientist – AI Fintech | Singapore | gold | 226 | A | 有效 gold |
| 18 | 329148 | Data Engineer | Singapore | gold | 319 | B | gold 规则通过，但被同公司 3 条上限挤出 gold[] |
| 19 | 552945 | AI Data Engineer | Singapore, sg | gold | 138 | A | 有效 gold |
| 20 | 387324 | Data Analyst | Singapore | gold | 209 | A | 有效 gold |
| 21 | 383911 | Data Analyst | Singapore | gold | 210 | A | 有效 gold |
| 22 | 379418 | Machine Learning Engineer (Speech/Audio) | Singapore | gold | 211 | A | 有效 gold |
| 23 | 378916 | Analytics Engineer | Singapore | gold | 214 | A | 有效 gold |
| 24 | 353267 | Data Analyst - OpenData Commercial - Asia Pacific | Singapore - Singapore | gold | 283 | A | 有效 gold |
| 25 | 453829 | Visual Data Curation Specialist | Singapore | gold | 202 | A | 有效 gold |
| 26 | 376774 | Collibra Data Lineage Engineer | Singapore | gold | 224 | A | 有效 gold |
| 27 | 376747 | Data Centre Critical Infrastructure Engineer | Singapore | — | — | C (C-stage-higher) | 职级更高（experienced） |
| 28 | 266944 | Data Engineer (Managed Service) | Singapore | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 29 | 266940 | Data Engineer | Singapore | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 30 | 365342 | Data Engineer (Big Data Processing) | Singapore, Singapore | gold | 256 | A | 有效 gold |

### p5-us-marketing-1to3y（1–3 年 Tier3 相关 美国 市场营销）

A=1 · B=23 · C=6 · D=0（有效 gold 30 条，Recall@30 = 3.3%）

| # | id | 标题 | 地区 | 标注 verdict | recency_rank | 类别 | 判定依据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 727986 | Content Marketing Manager | United States, Remote | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 2 | 729869 | Partner Marketing | San Francisco, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 3 | 729108 | Brand Associate | Chicago, Illinois, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 4 | 728432 | Manager, Digital Marketing | Boston, MA, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 5 | 726770 | Channel Marketing Manager, NorAm | Remote, US, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 6 | 724465 | Growth Marketing Associate | New York City, NY or Cambridge, MA, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 7 | 727811 | Account-Based Marketing Integrated Campaign Specialist | Remote - US, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 8 | 727776 | Content & Editorial Manager | San Francisco, CA, United States | — | — | C (C-stage-higher) | 职级更高（experienced） |
| 9 | 727243 | Downstream Marketing Associate, Hip (Hybrid) | Mahwah, New Jersey, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 10 | 726768 | Event Marketing Specialist, EMEA | Remote, US, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 11 | 726359 | Lifecycle Marketing Specialist | Seattle, WA, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 12 | 726041 | Manager, Consumer Integrated Marketing, Strategic Bets | New York, NY; San Francisco, CA; Seattle, WA; Los Angeles, CA, United States | — | — | C (C-stage-higher) | 职级更高（experienced） |
| 13 | 725911 | Field Marketing Specialist | Chicago, Illinois, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 14 | 725648 | Manager, Talent Brand and Creator Marketing | Remote-US, United States | — | — | C (C-stage-higher) | 职级更高（experienced） |
| 15 | 724958 | Manager, Brand Ambassador - Oklahoma City | Oklahoma City, OK, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 16 | 724501 | Communications | North America | — | — | C (C-region) | 地区不符/无法判定（North America） |
| 17 | 724453 | Vertical Marketing Specialist | New York City, NY, US, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 18 | 730117 | Regional Marketing Specialist (NY, NJ, MA, DMV) | Remote, Think Academy US Online, San Jose, California, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 19 | 729958 | Marketing Content Producer | Dallas, TX, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 20 | 728770 | Executive Communications Specialist | United States (Multiple Locations) | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 21 | 727885 | Marketing Specialist | Denver, Colorado, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 22 | 720615 | Manager, Lifecycle Marketing | United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 23 | 727644 | Demand Generation Specialist | United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 24 | 727490 | Coordinator, Influencer Marketing | New York, NY, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 25 | 727270 | Marketing Multimedia Specialist | Hickory, North Carolina, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 26 | 719275 | Short-Form Content Editor | Remote, United States | — | — | B | gold 规则通过；created_at 晚于冻结 gold 宇宙（冻结后才出现） |
| 27 | 716903 | Content & Design Coordinator | United States | — | — | B | gold 规则重算通过，但不在 gold[] / review_queue 抽样中 |
| 28 | 715824 | Creative Marketing Strategist, Paid Social | Remote - North America | uncertain | — | C (C-region) | 地区不符/无法判定（Remote - North America） |
| 29 | 713986 | Content Producer | San Francisco, United States | gold | 32 | A | 有效 gold |
| 30 | 713805 | YouTube Content Creator and Channel Manager | Palo Alto HQ, United States | disputed | 34 | C (C-stage-higher) | 职级更高（experienced） |

