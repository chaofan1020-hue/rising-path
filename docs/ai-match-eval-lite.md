# AI 选岗评测基座（R-1a · gold v2 / 指标三段拆分）

> 本卡只修评测尺子：**不改 `src/` 下任何代码、不改 `search_ai_match_candidates_v7`、不改数据库对象、不改 `./liorvix-web`**。
> 生产库只读：全部通过 `SELECT` 查询与导出，没有执行任何 DDL/DML。
> 标注仍是**规则种子**（`annotation = rule-seeded-v2`），不是人工标注；`review_queue` 里每一条都需要人工复核（见 §8）。

## 0. R-1a 改了什么（一句话版）

| 维度 | R-0（v1，作废） | R-1a（v2，现役） |
| --- | --- | --- |
| 数据源 | 旧库 `jobs`（已停用，最新岗位停在 2026-11-23） | 生产 `jobs_v3`（711,129 行，在招 567,668，最新 2026-12-14T05:32Z） |
| 标注宇宙 | 官方 240 条候选池 + 方向增广样本（按 `direction` 分页 × 若干页） | **方向过滤 + 地区判定 + 按 `created_at` 倒序的最新 6,000 条**；每条 gold 记录 `recency_rank` 与 `in_universe_window`（rank ≤ 1,200） |
| 地区判定 | `/,\s*(…|ca|de|…)\s*$/i` 把国家码当州码（`Montreal, QC, ca`、`Ulm, BW, de` 全判成美国） | 国家名/州码优先 + 非美国城市黑名单 + 歧义入 `uncertain`（`Markham, CA` 不再强行归类） |
| 角色词族 | `title + direction` 反推，`direction=SDE` 直接命中 engineering | **只看 `title`**，按最早命中取词族；P1 追加 `software` 子族（hardware/support/other → 直接 `rejected`） |
| 职级 | senior 只排除 `track=experienced`，实习漏网 | 追加排除 internship / summer associate / praktikum |
| 脏字段 | 不看 JD 正文 | JD 写 “5+ years” 而 `experience_min_years=2` → `uncertain`，不判 gold/rejected |
| 指标 | 单一 `retrieval_recall` + 全域 Recall@24 | **三段拆分**：`scope_recall` / `window_recall` / `rank_recall`；Recall@24 只在**有效 gold** 上算，分母显式打印 |

## 1. 文件与边界

| 文件 | 作用 |
| --- | --- |
| `scripts/fixtures/ai-match-eval/profiles.json` | 5 个评测画像（`profile` 对齐 `resumes.profile`，`segmentation` 对齐 `resumes.segmentation`）；`execution.directions` 同时是标注宇宙的方向过滤条件 |
| `scripts/fixtures/ai-match-eval/snapshot.json` | 每个画像的官方候选池快照（生产 RPC 240 条 + 岗位字段），`--offline` 的数据源 |
| `scripts/fixtures/ai-match-eval/gold-set.json` | `rule-seeded-v2` gold / disputed / uncertain / 全量 `review_queue` 判定明细 |
| `scripts/build-ai-match-eval-fixtures.ts` | 从生产 `jobs_v3` 生成快照与 gold（只读，不写库） |
| `scripts/test-ai-match-recall.ts` | 跑评测，输出三段拆分 / Recall@24 / noise_rate / sparse_bias / P95 |

改动只落在 `scripts/` 与 `docs/`。`snapshot.json` 的 `candidates` 是**生产 RPC 的真实输出**（不是复刻），因此 `pool_recall` / `rank_recall` 与线上候选池同源。

> 数据源注意：`.env.local` 里的 `SUPABASE_URL=http://127.0.0.1:5439` 是本地只读代理，当前**未启动**；脚本探测失败后会自动回退到 `.env.local` 里的 `UPSTREAM_SUPABASE_URL=https://supabase.liorvix.com`。另外 `search_ai_match_candidates_v7` 是 `SECURITY DEFINER` 且**没有授权给 PostgREST 角色**（REST 返回 42501），所以候选池必须用 psql 导出一次（见 §5）。

## 2. 五个画像

| id | 求职阶段 | 院校 | 专业匹配 | 地区 | 目标职能 | 关键差异 |
| --- | --- | --- | --- | --- | --- | --- |
| `p1-us-swe-newgrad` | 应届（senior） | Tier 1（Cornell） | 对口 | 美国 | 软件工程 | 大厂后端实习 + 全栈技能，校招主路径 |
| `p2-uk-finance-newgrad` | 应届（senior） | Tier 2（Warwick） | 相关 | 英国 | 金融 / 投行 | 数学跨金融，审计 + 风控实习 |
| `p3-cn-product-newgrad` | 应届（senior） | Tier 3（杭电） | 不相关 | 国内一线 | 产品 | 英语专业跨产品，大厂产品/运营实习 |
| `p4-sg-data-1to3y` | 1–3 年（experienced） | Tier 2（NUS） | 对口 | 新加坡 | 数据分析 | 3 年 Grab/Shopee 全职，社招 |
| `p5-us-marketing-1to3y` | 1–3 年（experienced） | Tier 3（UC Riverside） | 相关 | 美国 | 市场营销 | 2.4 年广告公司 + TikTok 增长，社招 |

`execution` 记录本轮搜索配置：地区标签、岗位类型（校招/社招）、签证偏好、`directions`（RPC 的方向优先排序，同时是标注宇宙的方向过滤），以及国内画像专用的 `goldRegionPatterns`（现役 RPC 没有国内 scope，P3 只能按 pattern 标注）。

## 3. gold 标注规则（v2 冻结）

标注者（以及生成种子的脚本）**不看模型分数**，只按下面五步判定；每条判定都写进 `review_queue`。

### 3.1 标注宇宙

1. 取 `jobs_v3` 中 `is_active = true` 且 `direction ∈ execution.directions` 的岗位，按 `created_at` 倒序分页。
2. 逐条做地区判定（§3.2），命中目标市场的进入宇宙，**最多取最新 6,000 条**。
3. `recency_rank` = 该岗位在上述序列中的 1-based 名次；`in_universe_window = recency_rank ≤ 1,200`（1,200 是现役 RPC 的每 scope 时间窗）。
4. 扫描深度由 `--max-scan-rows`（默认 40,000 行）限制；`universe.reached_target` 记录是否真的凑满 6,000 条，**没凑满不隐藏**（P2/P3/P4 都标了 `reached_target=false`）。

为什么这样定：R-0 §5.1 的反事实表显示，只有把「开窗单位」从全市场换成「方向」，P1 的 gold 才可能进池；用「方向过滤 + 最新 6,000」做标注宇宙，R-1b 修完召回后才能真实测出「窗口只开 1,200 条」损失了多少，而不是被标注宇宙掩盖。

### 3.2 地区判定（标注侧，不是 RPC 侧）

判定顺序（命中即返回，`region` 先做小写 + 重音折叠）：

1. **国家名**：`United States / USA / U.S. / Canada / United Kingdom / Germany / India / China / Singapore / Hong Kong …`。一条岗位里出现两个不同国家（例如 `Remote, Canada; Remote, United States`）→ `uncertain`（多市场岗无法判定）。
2. **明确美国标记**：`united states`、独立的 `us/usa/u.s.`、`remote - us`。
3. **美国州名全称**（`California`、`North Carolina` …）。
4. **大写无歧义州码**（`York, SC 29745`、`Bastrop, TX`、`US-MA-…` 里的 `US` 已在第 2 步命中）。
5. **末段代码**：
   - `us/usa` → 美国；无歧义州码（`tx/wa/ny/dc…`）→ 美国；
   - **歧义州码**（`al ar az ca co de ga id il in la ma md mo mt ne pa sc sd tn va`，同时也是 ISO 国家码）→ 先看前一段是不是加拿大/德国等的省份代码（`QC`、`BW`），再看城市是否在**美国城市表**或**非美国城市黑名单**里；两边都没有证据 → `uncertain`；
   - 加拿大省份码（`ON/QC/BC/AB…`）→ 加拿大；三位国家码（`CAN/SGP/DEU…`）→ 对应国家。
6. **城市表**：非美国城市（`Montreal`、`Toronto`、`Ulm`、`Bangalore`、`London`、`Wiesbaden` …）→ 对应国家；美国城市（约 300 个，含 `Hawthorne`、`Starbase`、`Menlo Park`）→ 美国。
7. 都没有信号 → `uncertain`（`region_evidence = unknown:…`）。

**歧义处理**：`Markham, CA` 这种「CA 既是加州州码又是加拿大国家码」的条目进 `uncertain`，`region_evidence` 写明「markham 位于安大略（加拿大），但 CA 既是加州州码又是加拿大国家码」；**不强行归类，也不用来凑 gold**。

**已知取舍**：与美国地名同名的英国城市（York / Bath / Gloucester / Cardiff / Reading / Warrington / Nottingham / Leicester / Coventry / Swansea）**故意不进黑名单**——`York, SC` 必须算美国，宁可在歧义档进人工复核。少数 `Georgia`（州 vs 国家）这类同名情况按州处理，由 `case 2` 的 `united states` 兜底。

### 3.3 职级判定

- 通用：`track = internship`（`job_type=实习` 或标题含 intern/internship/co-op/summer associate/summer analyst/praktikum）**一律不匹配**，应届与 1–3 年画像都一样；标题含 `Intern/实习` 同样排除。
- 应届（`careerStage=senior`）：标题不含 `Senior/Sr/Staff/Principal/Director/Head/VP/Chief/Lead`；`track ≠ experienced`；且满足其一：命中 entry signal（`New Grad/Graduate/Entry/Junior/Analyst/Associate/Engineer I…`）、`experience_min_years ≤ 1`、`job_type=校招`。
- 1–3 年（`careerStage=experienced`）：标题不含硬性高级词；非实习、非校招 program；`experience_min_years` 在 0.5–3 之间；字段缺失时允许非 Manager 岗位（与 v1 相同，`Manager` 只在这一档作为兜底条件，不在硬性高级词表里——这是代码与旧文档的已知偏差，R-1a 未改动）。

### 3.4 角色词族（只看 title）

- 词族顺序冻结：`product → finance → data → engineering → marketing → consulting → design → operations → sales → research`，但**先比较关键字在标题里的最早出现位置**，位置相同才按该顺序。这样 `Full Stack Engineer, Product Risk & Compliance` 归 engineering、`Portfolio Banker Associate — Asset-Based Lending` 归 finance。
- `direction` **完全不参与**判定（v1 的 `\bsde\b` 命中让采购分析师、医疗科学联络、现场服务、技术支持全部变成「软件工程 gold」）。
- 目标职能是 `engineering` 的画像（P1）再加一层 **software 子族**：
  - `software`：标题含 software/sde/swe/developer/backend/frontend/full-stack/devops/SRE/cloud engineer/cloud architect/forward deployed/security engineer/security operations/detection and response/qa engineer/sdet 等；
  - `hardware`：electrical/electronic/RF/FPGA/ASIC/silicon/physical design/analog/avionics/radar/mission systems/mechanical/hardware/PCB/circuit/semiconductor/field engineer/field service/controls engineer/mechatronics/civil/structural 等 → **`rejected`，理由写明「engineering 词族成立，但不属 software 子族」**；
  - `support`：support/technician/lift & transport/liaison/purchasing/procurement/coordinator 等 → 同样 `rejected`；
  - `other`：工程词族成立但没有可识别子族（如 `Reliability Engineer Level 2`、`NPI Engineer`）→ `rejected`。

### 3.5 判定结果四档（只有 `gold` 进 Recall 分母）

| verdict | 含义 | 计入 Recall 分母 |
| --- | --- | --- |
| `gold` | 地区 + 职级 + 角色三条同时满足，且未被公司上限挤出 | ✅ |
| `disputed` | 地区 + 角色成立、只有职级不成立（职级边界：`Software Engineer III`、`Staff …`、实习岗） | ❌ |
| `uncertain` | 地区无法判定（`Markham, CA` 类），或 **JD 经验年限与字段冲突**（JD 写 “5 or more years”，`experience_min_years=2`） | ❌ |
| `rejected` | 角色 / 地区 / 职级任一被规则明确否决（含 10 条边界硬件岗） | ❌ |

### 3.6 补采与 insufficient

- 只从上面定义的宇宙里按 `created_at` 倒序补采，同一套规则，**同一公司先限 3 条**。
- 3 条上限下不足 20 条时，按 v1 的阶梯放宽到 5 条、再不限（`company_cap_used` 记录实际档位）；放宽只改变**选哪几条有效 gold**，**绝不把 disputed/uncertain/rejected 放进 gold**。
- 放宽后仍 < 20 → `insufficient: true` + `insufficient_reason`，评测里照常计算但不静默补数。

### 3.7 已知局限

- 城市表、国家表是评测侧独立维护的启发式，和 `src/lib/job-region-scope.ts`、`src/lib/ai-match-role-aliases.ts` 不是同一份；边界词（`QAE Engineer`、`Physical Design Engineer` 被 `design` 先命中）仍需人工复核。
- `review_queue` 是全量判定明细的**抽样**：`decided`（gold/disputed/uncertain）全量保留，`rejected` 每画像最多 600 条（同标题同公司最多 2 条），`review_queue_truncated` 写明 kept/dropped。指标用的 `disputed_ids` / `uncertain_ids` 是**全量 id**，所以 `noise_rate` 不受抽样影响。
- `recency_rank` 在同一 `created_at` 大量并列时按分页顺序排定，没有做 `id` 级严格定序（误差不超过一页内的并列条数）。

## 4. 指标定义（三段拆分）

**分母**：`Recall@24` 的分母 = **有效 gold**（`gold[]` 且 `review_queue` 判定仍为 `gold`），`disputed / uncertain / rejected` 一律不计入；每次运行都会打印 `有效gold` 列的数值并给出合计分母。

| 指标 | 定义 | 方向 |
| --- | --- | --- |
| `Recall@24` | 每画像：Top24 命中的有效 gold 数 / 有效 gold 数；合计按有效 gold 加权 | 越高越好 |
| `scope_recall` | 有效 gold 中，**生产 `ai_match_region_scope()`**（`jobs_listing_v3.region_market`）把地区判进目标市场的比例（A 机制 ③：scope 函数） | 越高越好 |
| `window_recall` | 有效 gold 中 `recency_rank ≤ 1,200` 的比例（A 机制 ①：时间窗单位/宽度） | 越高越好 |
| `rank_recall` | 已进窗口且**进了 240 条候选池**的比例 = `窗口内且进池的 gold / 窗口内 gold`（A 机制 ③：240 名额） | 越高越好 |
| `rank_squeezed` | `1 − rank_recall`，被名额挤出的比例（保留用于与旧输出对照） | 越低越好 |
| `pool_recall` | 旧口径 `retrieval_recall`：有效 gold 进入 240 条候选池的比例（保留用于和 R-0 对照） | 诊断项 |
| `in_pool_recall_at_24` | 只在已进池的有效 gold 里算 Top24 命中率，把检索覆盖问题剥离后单独看排序 | 诊断项 |
| `noise_rate` | Top24 中既不是 gold、也不是 disputed、也不是 uncertain 的岗位占比；分母用实际返回条数 | 越低越好 |
| `sparse_bias` | 所有画像中 `description_length < 500` 的有效 gold 未进 Top24 的总数 | 越低越好 |
| `P95` | 每画像单次「检索 + 打分 + Top24 选择」的 P95；`--offline` 不含数据库 | 越低越好 |

`Top24` 复刻 API 的候选选择：`scoreMatchFeatures` → `feature_score` → `selectMatchCandidates(…, 24)`，与 `src/app/api/ai/match/route.ts` 一致；不调用模型解释，不产生积分消耗。

**口径提醒**：`rank_recall` 里的「有没有进池」用的是**现役 RPC**（全方向最新 1,200 → 240）。所以它现在同时吸收了「开窗单位不对」（A ①）和「240 名额不够」（A ③）两种损失；R-1b 把开窗改成按方向之后，`rank_recall` 才会收敛成纯粹的「240 名额」指标。R-1c 之前请把 `window_recall` 和 `rank_recall` 一起看。

## 5. 跑法

前置：`pnpm install`。「生产 `jobs_v3` + 只读」的完整重建分三步。

```bash
# 1) 生成候选池 SQL（只 SELECT；RPC 未授权给 PostgREST，只能走 psql）
pnpm tsx scripts/build-ai-match-eval-fixtures.ts --emit-pool-sql=tmp/pool.sql

# 2) 在部署机执行并取回 TSV（只读）
ssh -i <deploy-key> ubuntu@43.172.117.125 \
  "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -" \
  < tmp/pool.sql > tmp/pool.tsv

# 3) 生成 gold-set.json + snapshot.json（读 jobs_v3 + jobs_listing_v3）
pnpm tsx scripts/build-ai-match-eval-fixtures.ts \
  --env-file=.env.local --pool-export=tmp/pool.tsv --write

# 4) 离线基线（默认就是离线，不连库）
pnpm tsx scripts/test-ai-match-recall.ts --offline

# 5) CI / R-1 闸门：不达标退出码 1
pnpm tsx scripts/test-ai-match-recall.ts --offline --strict

# 6) 机器可读（含三段拆分与分母）
pnpm tsx scripts/test-ai-match-recall.ts --offline --json
```

常用可选参数：

- `--profile=p1-us-swe-newgrad`：只跑一个画像（生成 fixture 时也只重建该画像）。
- `--endpoint=https://supabase.liorvix.com`：显式指定 REST 端点；不传则用 `SUPABASE_REST_URL` / `SUPABASE_URL`，探测失败自动回退到 `UPSTREAM_SUPABASE_URL`。
- `--universe-size=6000` / `--window-size=1200` / `--max-scan-rows=40000` / `--page-size=1000`：宇宙与窗口参数（改了要在 §7 记录）。
- `--debug-samples=40`：打印宇宙前 N 条的逐条判定，用于排查规则。
- `--top=24` / `--repeat=20`：改变 Top-N 与 P95 采样次数。
- `--snapshot=…` / `--gold=…` / `--profiles=…`：换 fixture 路径。

## 6. 通过线（R-1 闸门）

| 指标 | 通过线 | 目标 |
| --- | --- | --- |
| Recall@24（有效 gold 分母） | ≥ 85% | 90% |
| noise_rate | ≤ 25% | — |
| sparse_bias | < 5 名 | — |
| P95 | < 500ms | — |

`--strict` 会在以下任一情况退出 1：任一判据不达标；或有画像 `not_computable` / `error`（有效 gold 为 0、快照缺失、RPC 失败都算）。R-1a 阶段基线是红的，R-1 合并前必须全绿。

## 7. 当前基线（R-1a · 2026-12-14）

数据来源：生产 `jobs_v3`（`https://supabase.liorvix.com`，容器 `liorvix-supabase-db`）。采样时 `jobs_v3` 共 711,129 行，`is_active = true` **567,668** 行，US scope 288,138 行，最新 `created_at = 2026-12-14T05:32:48Z`。最新 1,200 条 US 只跨 **2.6 天**（12-11T23:08Z → 12-14T05:32Z）。

命令：`pnpm tsx scripts/test-ai-match-recall.ts --offline`（`--offline` 只读 fixture，不连库）。`window = 1200`，宇宙目标 6,000 条。

| 画像 | 有效 gold（分母） | 命中@24 | Recall@24 | scope_recall | window_recall | rank_recall | pool_recall（旧口径） | noise_rate | 稀疏漏 | P95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 30 | 1 | 3.3% | 96.7%（29/30） | 40.0%（12/30） | 8.3%（1/12） | 3.3% | 58.8% | 2 | 31.3ms |
| p2-uk-finance-newgrad | 10 | 1 | 10.0% | 100%（10/10） | 70.0%（7/10） | 28.6%（2/7） | 20.0% | 91.7% | 0 | 35.8ms |
| p3-cn-product-newgrad | 0 | — | not_computable | — | — | — | — | — | — | — |
| p4-sg-data-1to3y | 30 | 1 | 3.3% | 100%（30/30） | 100%（30/30） | 43.3%（13/30） | 43.3% | 87.5% | 4 | 35.9ms |
| p5-us-marketing-1to3y | 30 | 0 | 0.0% | 96.7%（29/30） | 100%（30/30） | 0.0%（0/30） | 0.0% | 87.5% | 1 | 32.5ms |
| **合计（4 个可计算画像）** | **100** | **3** | **3.0%** | **98.0%（98/100）** | **79.0%（79/100）** | **20.3%（16/79）** | **16.0%** | **83.1%** | **7** | **35.9ms** |

> P95 是单次离线的「打分 + Top24 选择」耗时，每次运行波动约 ±5ms；判据只看 < 500ms。

标注宇宙与排除计数：

| 画像 | 宇宙 size / 目标 | 扫描行数 | 是否凑满 6,000 | disputed | uncertain | rejected（review_queue 抽样） | 补采后 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 6,000 / 6,000 | 13,000 | ✅ | 1,732 | 48 | 551 | 30 条（cap 3） |
| p2-uk-finance-newgrad | 1,512 / 6,000 | 40,000 | ❌（方向×英国太窄） | 221 | 62 | 618 | **10 条 → insufficient** |
| p3-cn-product-newgrad | 293 / 6,000 | 23,221 | ❌（方向只有 2.3 万行） | 62 | 46 | 211 | **0 条有效（62 条职级边界）** |
| p4-sg-data-1to3y | 345 / 6,000 | 40,000 | ❌（方向×新加坡太窄） | 61 | 63 | 364 | 30 条（cap 3） |
| p5-us-marketing-1to3y | 5,985 / 6,000 | 13,041 | 接近（MKT 方向约 1.3 万行） | 3,498 | 74 | 586 | 30 条（cap 3） |

基线结论：

- **尺子已经换了，分数没变好是应该的**：Recall@24 从 v1 的 14.8%（旧库）降到 3.0%，主要不是因为打分变差，而是因为分母换成了有效 gold、候选池换成了生产实时数据，且 v1 的分子里混着 B 类 gold。
- **A ①（时间窗）是 P1 的主漏因**：`window_recall = 40%`，即 30 条有效 gold 里有 18 条的 `recency_rank > 1,200`。把窗口按「方向」开之后，这 18 条才会回到窗口（R-0 反事实：方向过滤 + 最新 1,200 → 24/30）。
- **A ③（240 名额）紧随其后**：进窗的 12 条里只有 1 条进池（`rank_recall = 8.3%`）。P5 更极端：30 条全在窗口内，但 240 条池里 MKT 只有约 31 条（其余被 Finance/SDE 按 recency 填满），进池率 0%（`rank_recall = 0%`）。这与 R-0 §5.2 一致。
- **A ③（scope 函数）当前基本不是瓶颈**：`scope_recall = 98%（98/100）`，剩下 2 条是标注与线上判定口径的差（待人工复核）。⚠️ **「生产是否已应用 `0160`」存在矛盾，开工前必须核实**：R-1b-prep 直连生产实测 `ai_match_region_scope` 仍是 0160 前的旧版（4,865 字节、无州码），而本文的 98% 来自 `jobs_listing_v3.region_market` 字段、不是直接调用该函数。若 0160 确实未应用，R-1b 的 scope 迁移必须保留，优先级不下调。
- **三段是串行的乘法关系**：`Recall@24 ≈ scope_recall × window_recall × rank_recall × 池内排序命中率` = `98% × 79% × 20.3% × 16.0% ≈ 3.0%`，与实测一致。这条乘法链决定了 R-1c 的目标：只修召回最多到 ~60%，剩余缺口必须由打分引擎补。
- **P2 有效 gold 只有 10 条**：UK × Finance/Quant/Risk 的最新 40,000 行里只挖出 10 条满足三条规则的校招级金融岗（其余大多是 VP/Director/社招），v1 的 25 条是被 `direction` 命中规则抬出来的。按「不静默补数」标 `insufficient`。
- **P3 有效 gold 为 0**：宇宙里有 293 条国内产品岗，但 **62 条全部卡在职级**（都是社招，没有校招/应届信号），0 条满足三条规则。现役 RPC 也没有国内 scope，P3 仍是 `not_computable`，这是产品/数据缺口，不是打分问题。
- **noise_rate 83.1%**：P1 的 Top24 只有十几条通过硬条件，P2/P5 的池子里绝大多数是跨方向岗位（A ②）；v2 把 `disputed_ids` / `uncertain_ids` 全量喂给噪声口径，所以这个数字比 v1「只排除 15 条 disputed」更接近真实。
- **P95 通过**（36.9ms < 500ms）：离线「打分 + Top24 选择」本身不慢。

因此 R-1 的闸门当前是**红的**，且归因清楚：**先改开窗单位（A ①）、再压 240 名额里的跨方向噪声（A ②/③）**，然后才是打分权重。只改权重一个也过不了。

## 8. 人工复核流程（仍然必须做）

`annotation` 是 **`rule-seeded-v2`**：脚本是规则种子，不是人；**本次交付的 gold 仍标记为「需人工复核」**，复核完成前不要对外引用 Recall 数字。

复核入口：

1. `scripts/fixtures/ai-match-eval/gold-set.json` → `profiles.<id>.review_queue`：每条都有 `verdict`、三条命中情况（`region_match / stage_match / role_match`）、`region_market` + `region_evidence`（地区判定依据）、`role_family` + `role_subfamily`、`stage_track`、`deployed_scope` / `scope_correct`（线上函数怎么判）、`recency_rank` / `in_universe_window`、`reason`。
2. 重点先看两类：
   - `uncertain`：第一批是**经验年限冲突**（JD 正文年限 > 字段年限，理由里带 JD 数字），第二批是**地区歧义**（`Markham, CA` 一类）；
   - `rejected` 里 `reason` 含「但不属 software 子族」的条目：这是 10 条边界硬件岗的同类，确认评测口径要不要放宽到「engineering 即可」。
3. 争议岗位改 `disputed` 或 `uncertain`（移出 `gold`，不进分母），确认无误的留在 `gold`。
4. 复核人不需要看模型分数；只看地区、职级、角色三项证据。
5. 复核后把 `annotation` 从 `rule-seeded-v2` 改成 `human-reviewed-v2`，并在本文件 §7 记录复核人/日期。

> 复核时改 `gold[]` 但忘记改 `review_queue.verdict` 也不会静默出错：评测脚本会把 `review_queue` 判定不是 `gold` 的行从分母里剔除，并在输出里打印 `denominator_repairs`。

## 9. R-1 使用方式

- 改召回/打分前先跑一次 `--offline --strict`，保存基线与 `--json` 输出（JSON 里含 `summary.scope_recall / window_recall / rank_recall` 与显式分母）。
- 改完用同一份 `profiles.json` / `snapshot.json` / `gold-set.json` 重跑；不要在同一轮改尺子。
- 若必须补 gold，先单独提 PR 只改 fixture 并记录原因（含宇宙大小、扫描行数、`insufficient` 结论），再改召回/打分。
