# R-1c-window：6000 窗口 + 两阶段检索（1200 vs 6000 对比）

> 任务：R-1c-window。数据日期：2026-12-15（北京时间）。
> 评测命令不变：`AI_MATCH_SCORING_V2=1` + `test-ai-match-recall.ts --offline --top=30`。
> **一句话结论：6000 档把窗口和名额这两个检索缺口全部修好（`window_recall@6000` 100%、池覆盖 73% → 99%、`rank_recall` 100%），但今天直接测 6000 档的 Recall@30 是 33.0%（1200 档同日重测 50.0%）。原因是两档快照相隔 17.3 小时，而 v2 在 tier 内的排序 80% 看「新鲜度」——新帖子占了 62/120 个 Top-30 席位。剔除这段新增帖子做同代对照，6000 档 Recall@30 = 60.0%，比 1200 高 10pp。离 85% 还差 25pp，全部落在打分/排序（31 条 gate 通过的池内 gold 排在 31–170 名），名额和窗口都已不是瓶颈。**

---

## 0. 产物

| 文件 | 说明 |
|---|---|
| `supabase/migrations/0194_ai_match_retrieval_v8_light_6000.sql` | 新迁移：light 函数（10 列、无 body）+ v8 上限 1200→6000、9 列兼容包装。**只在本地 55434 执行过，生产待批准** |
| `supabase/migrations/rollback_0194_ai_match_retrieval_v8_light_6000.sql` | 回滚：0192 v8 函数体逐字恢复 + drop light 函数 |
| `scripts/verify-ai-match-retrieval-v8-light.sql` | 本地只读验证：列契约 / 权限 / 计划 / light==heavy 等价 / P95 |
| `scripts/verify-ai-match-light-export-sql.mjs` | 本地只读验证：导出用 inline SQL == light 函数（1200 与 6000） |
| `scripts/build-ai-match-eval-fixtures.ts` | 新增 `--emit-light-pool-sql` / `--body-limit` / `--snapshot-only`；light 的 source.note 如实写 1200 字截断 |
| `scripts/export-ai-match-pool-v8.ps1` | 新增 `-LightPool` / `-BodyLimit`；`-Limit` 放宽到 6000；pull 重试 6 次 + 每次校验 gzip 完整性 |
| `scripts/fixtures/ai-match-eval/snapshot-v8-6000.json` | 新快照（68.7 MB，24,076 行候选） |
| `docs/ai-match-window-6000.md` | 本文 |

未改动：`gold-set.json`、`profiles.json`、`snapshot.json`、`snapshot-v8-240.json`、`snapshot-v8-1200.json`、`src/lib/ai-match-scoring-v2.ts`、`./liorvix-web`、`docs/ai-match-eval-lite.md`。
`pnpm run validate`（ts-check + eslint）绿。

---

## 1. 迁移 0194（本地验证 PASS，生产 DDL 等主会话确认）

### 1.1 设计

| 项 | 0192 v8（现状） | 0194 |
|---|---|---|
| `p_limit` 上限 | 1200 | **6000** |
| 名额扫描上限 | 2400（= 2×1200） | `greatest(2400, result_limit*2)`；**`p_limit ≤ 1200` 时与 0192 完全一致** |
| 扫描期间的分支查询 | 4 段静态 SQL（A1/A2/B1/B2） | 不变，仍是 4 段静态 SQL，无动态 SQL，互不退化；scope 仍是严格等号进 Index Cond |
| 输出列 | 9 列（含 `description`/`requirements`） | 新函数 `search_ai_match_candidates_v8_light(...)` 10 列：`id / title / company / region / direction / job_type / experience_min_years / lexical_score / created_at / description_length`，**不 select 任何 body** |
| 兼容路径 | — | `search_ai_match_candidates_v8(...)` 同签名、同 9 列、同权限，函数体改为「light + 按主键回表取 body」；选择/排序契约与 quota 逻辑只有一份实现 |

两阶段：阶段 1 只取 light 10 列；阶段 2 由调用方对 Top-N（≤30）按 id 回表取 `description`/`requirements`。

### 1.2 必须说清的三个取舍

1. **`description_length` 没有存储列。** `jobs_v3` 里没有 `description_length` 列，而 `length(description)` 会解 TOAST（本地实测 6000 行 22ms vs 不碰 body 3ms）。light 函数的定义是：
   `description is null → 0`；`pg_column_size(description) ≤ 2048 → length(description)`（小 body 内联、精确）；否则 `pg_column_size(description)`（存储字节数，不 detoast，且 ≥ 字符数）。
   本地抽 200 行验证：`wrong_exact=0`、`wrong_upper=0`；对 `<500 sparse` 判定是精确的。需要精确字符数的调用方在阶段 2 读 body。
2. **v8 改成包装函数**，不复制四段 pool 逻辑：保证 light 与 9 列路径永远同选同序（本地 6 种参数形状 × 240/1200/6000 共 20,154 行逐行对齐：rows、order、lexical_score 全等）。回滚脚本恢复的是 0192 函数体逐字副本。
3. **`lexical_score` 仍然是 6000 行的主要成本**（见 §6）。light 分支只去掉了 body 投影，`ts_rank_cd(v.ai_match_search, query)` 仍在 6000 行上算；`ai_match_search` 本身是 ~7KB 的 TOASTed tsvector。这是实测发现，和简报里「慢在 description/requirements」的判断不完全一致。

### 1.3 本地 `liorvix-dev`（DB 55434）验证结果

`pwsh -File scripts/verify-ai-match-retrieval-v8-light.sql`（psql `ON_ERROR_STOP=1`）全部 PASS：

- §1 列契约：light 10 列且无 body；v8 仍是原 9 列；
- §2 权限：anon 无 execute；authenticated/service_role 有；v8 不变；
- §3 **SDE/us @6000 计划**：`Index Scan using jobs_v3_active_market_direction_idx`，`Index Cond` 含 scope + direction，**无 Sort、无 Seq Scan**（本地该分支只有 1300 行，limit 6000 仍走 index-ordered 扫描）；
- §4 四条分支计划：A1(scope) `jobs_v3_active_market_created_idx` 无 Sort；B1 无 Sort；B2(无 scope 的 PM) 在本地规划器选了 market_direction 索引 + quicksort（924 行，~1ms），**生产上实测改走 `jobs_v3_active_direction_created_idx` 且无 Sort**（见 §6）；A2（无 scope 无 direction）走 `jobs_v3_active_created_idx` + Incremental Sort（仅 id 并列时的 tie-breaker）——**这两个 Sort 是 0192 就有的规划器选择，不是 0194 引入的**；评测画像 5 个里有 4 个走 B1、p3 走 B2，B1/B2 在生产计划里都无 Sort；
- §5 等价：6 种参数形状 × 240/1200/6000，light == heavy（rows、order、lexical_score），共 20,154 行零差异；
- §6 时序（25 次，**用真实 p1 terms 以真正触发 `ts_rank_cd`**，本地描述被加载脚本截成 2000 字）：light 6000 P95 = **123.35 ms**（< 500ms PASS）；heavy 6000 P95 = 136.9 ms；light SDE/us（1300 行）P95 ≈ 29 ms。
- 另：`node scripts/verify-ai-match-light-export-sql.mjs` PASS（1200 与 6000 下 inline 导出 SQL 与 light 函数逐行等价，5 个画像 5366/6772 行）。

### 1.4 生产只读实测（未做任何 DDL；线上仍是 0189+0192）

只读 `EXPLAIN (ANALYZE, BUFFERS)` / 计时（`SELECT` only）：

- **6000 档 pool 分支计划全部 Index Scan**：
  - SDE/us limit 6000 → `jobs_v3_active_market_direction_idx`，6000 行 16.2ms；
  - MKT/us → 同索引 15.2ms；
  - uk/Finance limit 4000（p2 三分支时 branch_scan=4000）→ 9.7ms；
  - PM 无 scope limit 6000（p3，B2）→ `jobs_v3_active_direction_created_idx`，**无 Sort** 14.2ms；
- 6000 行 light 形状（无 body、带 ts_rank）：p1 p50 **323ms / p95 363ms**（热缓存）；另一轮 5 个画像 p50 240–327ms、p95 674–914ms（冷缓存时 2–3 次尖刺）。本地验收口径（55434）P95=123ms 通过，**生产规模的 6000 档 P95 目前在 500ms 边缘**，原因见 §6。
- 同一批数据、带 body + `left(...,1200)` + `row_to_json` 的导出语句：p1 1778ms、p2 1537ms、p3 777ms、p4 110ms、p5 892ms。**body 投影才是导出语句里的大头**（在线请求只需 Top-30 回表，所以 light 路径省掉的正是这 1–1.8s）。

---

## 2. 6000 快照怎么来的（只读，gzip + 重试）

生产上还没有 light 函数（DDL 待批准），所以导出走**只读 inline SQL**：`--emit-light-pool-sql` 把 light 函数的四段分支（A1/A2/B1/B2）+ 相同 quota 算术用字面量参数展开，再在 `chosen` 之后 join `jobs_v3` 取 `left(description,1200)` / `left(requirements,1200)`；不调用任何函数、不建表、不写数据。等价性由上面的本地验证脚本保证（也验证过：函数 0192 的 9 列 heavy 与 0192 的 1200 结果一致）。

```
pnpm tsx scripts/build-ai-match-eval-fixtures.ts --emit-light-pool-sql=tmp/ai-match-pool/pool-v8-light-6000.emit.sql --retrieval-limit=6000 --body-limit=1200
pwsh -File scripts/export-ai-match-pool-v8.ps1 -Limit 6000 -LightPool -MeasureTiming
# → ssh 上传 → docker exec psql（SELECT only）→ 服务端 gzip -9 → scp 回传（6 次重试 + 每次校验 gzip 完整性）→ 本地逐行 JSON 校验
pnpm tsx scripts/build-ai-match-eval-fixtures.ts --pool-export=tmp/ai-match-pool/pool-v8-light-6000.tsv ^
  --rpc-name=search_ai_match_candidates_v8_light --retrieval-limit=6000 ^
  --out-snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-6000.json --snapshot-only --write
```

- 导出：5 个画像共 **24,076 行**，TSV 48.1MB → **gzip 11.9MB**，服务端导出耗时 13.3s；行数 p1 6000 / p2 5201 / p3 6000 / p4 875 / p5 6000（p2、p4 是分支池子见底，不是截断）。
- `description` 与 `requirements` 在 SQL 层各截断到 **1200 字**（`left()`，按码点）；`snapshot-v8-6000.json` 68.7 MB。
- 截断对照：把 `snapshot-v8-1200.json` 的 description/requirements 派生截到 1200 再评测（tmp 派生文件，原文件未动）→ 1200 档指标完全不变（50.0% / noise 40.0% / sparse 4），**1200↔6000 的差异不是 body 截断造成的**。
- 生产侧的耗时来自只读 `SELECT`；`-MeasureTiming` 的逐画像时间是「导出语句」时间（含 body 截断与 JSON），不是纯检索时间。
- 快照构建用 `--snapshot-only`：只做检索池 + REST 补元数据（session 里 `hydrate` 的 6,000×4+875 行），**不重跑 universe/gold 标注**，gold 保持 14:26 冻结版；`gold-set.json` 未被写入。

---

## 3. 评测结果

命令：`$env:AI_MATCH_SCORING_V2='1'; pnpm tsx scripts/test-ai-match-recall.ts --offline --snapshot=<...> --top=30`
（脚本打印的列名仍是 `Recall@24` 等历史标签，实际分母是 `--top=30`。）

### 3.1 汇总（100 条有效 gold；p3 有效 gold=0 不可计算，p2 为 insufficient 但仍计入）

| 指标 | **v8 1200 @30（今日重测）** | **v8 6000 @30（今日）** | **6000 同代对照 @30** |
|---|---|---|---|
| **Recall@30** | **50.0%**（50/100） | **33.0%**（33/100） | **60.0%**（60/100） |
| 池覆盖 `pool_recall` | 73.0% | **99.0%** | **99.0%** |
| `window_recall`（gold 侧冻结 window=1200） | 79.0% | 79.0% | 79.0% |
| **`window_recall@6000`**（派生：gold `recency_rank ≤ 6000`） | 79.0% | **100.0%** | **100.0%** |
| `rank_recall`（harness 口径，window=1200） | 91.1% | **100.0%** | **100.0%** |
| `rank_recall@6000`（池内 gold / 全部 100） | 73.0% | **99.0%** | **99.0%** |
| 池内排序 `in_pool_recall_at_top` | 68.5%（50/73） | 33.3%（33/99） | **60.6%**（60/99） |
| noise_rate | 40.0%（48/120） | 58.3%（70/120） | **23.3%**（28/120） |
| sparse_bias | 4 | 4 | 3 |
| P95（离线打分，含 20 次重复取 P95） | 157.2 ms | 493.7 ms | 467.1 ms |

> 「6000 同代对照」= 把 6000 快照里 `created_at > 2026-12-14T07:26:59.884Z`（1200 快照最新一条）的 1,671 条候选去掉后重跑，用于隔离「两档快照相隔 17.3 小时」的时间偏移；原快照文件未改，派生文件在 `tmp/ai-match-pool/snapshot-v8-6000-cutoff-at-1200.json`。

**`window_recall` 为什么不会出现在 harness 的 6000 快照输出里**：harness 从 `gold-set.json` 的冻结 `window_size`（1200）和每个画像 `universe.window_size`（1200）取窗口，不看快照 limit；`gold-set.json` 按约束不能改。6000 档的窗口数是从 gold 侧 `recency_rank ≤ 6000` 直接统计的：100/100 = 100%（100 条 gold 的 `recency_rank` 全部 ≤ 6000，gold 宇宙目标本来就是 6000）。

### 3.2 逐画像

**v8 1200 @30**

| 画像 | 有效 gold | 命中 | Recall@30 | noise | 池内排序 | P95 |
|---|---|---|---|---|---|---|
| p1 美国 SDE 应届 | 30 | 5 | 16.7% | 66.7% | 55.6% | 161.8 ms |
| p2 英国金融 应届（insufficient） | 10 | 4 | 40.0% | 70.0% | 80.0% | 145.1 ms |
| p3 国内产品 应届 | — | — | NOT_COMPUTABLE（有效 gold=0） | — | — | — |
| p4 新加坡 Data 1–3y | 30 | 23 | 76.7% | 13.3% | 76.7% | 115.4 ms |
| p5 美国市场 1–3y | 30 | 18 | 60.0% | 10.0% | 62.1% | 147.5 ms |
| **合计** | 100 | 50 | **50.0%** | 40.0% | 68.5% | 161.8 ms |

**v8 6000 @30（今日，含 17.3 小时新增帖子）**

| 画像 | 有效 gold | 命中 | Recall@30 | noise | 池内排序 | P95 |
|---|---|---|---|---|---|---|
| p1 | 30 | 0 | **0.0%** | 100.0% | 0.0% | 488.5 ms |
| p2 | 10 | 9 | **90.0%** | 23.3% | 90.0% | 439.3 ms |
| p4 | 30 | 23 | 76.7% | 20.0% | 76.7% | 70.3 ms |
| p5 | 30 | 1 | **3.3%** | 90.0% | 3.3% | 474.0 ms |
| **合计** | 100 | 33 | **33.0%** | 58.3% | 33.3% | 488.5 ms |

**v8 6000 @30（同代对照）**

| 画像 | 有效 gold | 命中 | Recall@30 | noise | 池内排序 | P95 |
|---|---|---|---|---|---|---|
| p1 | 30 | 9 | **30.0%** | 53.3% | 31.0% | 417.9 ms |
| p2 | 10 | 9 | **90.0%** | 13.3% | 90.0% | 399.6 ms |
| p4 | 30 | 24 | 80.0% | 16.7% | 80.0% | 72.2 ms |
| p5 | 30 | 18 | 60.0% | 10.0% | 60.0% | 458.3 ms |
| **合计** | 100 | 60 | **60.0%** | 23.3% | 60.6% | 467.1 ms |

注：1200 档同代基线 = 1200 快照本身（50.0%）；6000 同代对照 vs 1200：**+10pp**（p1 +13.3 / p2 +50 / p4 +3.3 / p5 0）。

### 3.3 1200 → 6000 逐项变化

| 项 | 1200 | 6000 | 变化 |
|---|---|---|---|
| Recall@30 | 50.0% | 33.0%（同代 60.0%） | -17pp（同代 +10pp） |
| 窗口覆盖（gold 进窗口） | 79.0% | **100.0%** | **+21pp，口径缺口修完** |
| 池覆盖（gold 进池） | 73.0% | **99.0%** | **+26pp，名额缺口修完** |
| 落入池内的 gold 被 Top-30 选中 | 68.5% | 33.3%（同代 60.6%） | -35.2pp（同代 -8pp） |
| 非 gold 占比 | 40.0% | 58.3%（同代 23.3%） | +18.3pp（同代 -16.7pp） |
| 离线打分 P95 | 157.2 ms | 493.7 ms | 池子 5×，打分时间 ~3×（同代 467ms） |

---

## 4. 缺口分解：85% 还差多少、差在哪

同代 6000 对照（100 条有效 gold，**Recall = 60**）逐条拆：

| 段落 | 条数 | 说明 |
|---|---|---|
| **命中 Top-30** | **60** | Recall@30 = 60.0% |
| **打分/排序 丢掉** | **31** | gate 通过、池内、但排在 Top-30 之外；名次分布 31–170（p1 16 条、p4 5 条、p5 10 条、p2 0 条）。其中 p2 0 条是因为 p2 只有 10 条 gold 且 9 条已命中。 |
| **v2 质量门排除** | **8** | `experience` 3 条（p1 2、p2 1）+ `job_type` 5 条（p1 2、p4 1、p5 2）。这是 v2 的主动过滤：gold 规则（地区/职级/角色）放行的岗位被 v2 的门（经验下限 / 招聘类型）挡住了。 |
| **池外（1 条）** | **1** | p1 gold 700804（`recency_rank` 1643，SDE/us 宇宙内）。生产核实：该行现在 `is_active=t / is_closed=f / listed`，但 `direction` 现在是 **ML/AI**（标注时 gold 里记的是 SDE）→ p1 的 SDE 分支永远取不到。是**品类漂移**，不是检索缺陷；重跑 gold 规则即可自愈。 |
| 合计 | 60+31+8+1 = **100** | |

**结论：名额（0 条）和窗口（0 条）在 6000 档已经清零；没有任何 gold 因为方向配额/深度没进池（除品类漂移那 1 条）。剩下 40pp 里，31pp 是排序打分、8pp 是质量门（与 gold 规则的冲突）、1pp 是数据漂移。**

- 若把 31 条「gate 通过但被排到 30 名外」的 gold 全部拉回 Top-30 → Recall 91%（100-8-1）→ **能过 85%**。即 **85% 需要的 25pp 全部在排序/打分里**，不需要再扩池、不需要改名额。
- 若要连 8 条质量门也拿回 → 最多 99%（还需处理质量门与 gold 规则的口径冲突）。
- p2 的 `insufficient` 是**分母结构**问题而非瓶颈：它的 10 条 gold 在 6000 档已 9 条命中（同代 90%）；p3 有效 gold=0 不进分母。合计分母仍是 100（30+10+30+30）。

### 4.1 为什么「今天直接测 6000」只有 33.0%

不是检索退化了，而是**快照时间偏移 + v2 排序的新鲜度权重**：

- 1200 快照生成于 `2026-12-14T07:58:58Z`（导出 15:39–15:45 北京时间），6000 快照生成于 `2026-12-15T01:38:39Z`（导出 09:31），相隔 **17.3 小时**；
- v2 的 tier 内排序权重是 `freshness 0.8 / stage 0.1 / role 0.05 / skill 0.05`，`freshness = 0.5^(ageDays/21)` 用**运行时的 `Date.now()`**，不是快照时间；gold 是 14:26 冻结的，只会「变老」；
- 6000 快照里多出的新帖子把 Top-30 占满：4 个可计算画像的 120 个 Top-30 席位里，**62 个是 1200 快照之后新建的岗位**（p1 30/30、p2 5/30、p4 1/30、p5 26/30）；p1 的 Top-30 全是 age 中位数 **0.1 天** 的新帖，gold age 中位数 4.1 天；p5 是 0.3 天 vs 4.2 天；
- 同一个 1200 快照今天重测是 50.0%，比简报的 52.0% 低 2pp（多过了 1 天，gold 又老了一天）—— **这套评测本身会随日历漂移**，跨天比较必须同代对照或冻结 `now`。

**影响：6000 档把「窗口/名额」修好了，但 v2 的新鲜度主导排序意味着「池子越深，金标越容易被更晚出现的新帖挤下去」。** 要真正把 6000 池的 99% 覆盖兑现成 Recall，需要改排序打分（不是继续扩窗），见 §7。

---

## 5. 性能：6000 档的 TOAST 账（实测修正）

| 场景 | 本地 55434 | 生产只读实测 |
|---|---|---|
| 6000 档 pool 分支（SDE/us，limit 6000） | Index Scan，1300 行 ~0.5–6ms | `jobs_v3_active_market_direction_idx`，6000 行 **16.2ms**，无 Sort |
| 6000 档 **light**（无 body，带真实 terms 的 `ts_rank_cd`） | P95 **123.4ms**（A2 6000 行） | p1 p50 323ms / p95 **363ms**（热缓存）；冷缓存一轮 p95 674–914ms |
| 6000 档 **heavy**（9 列含 body） | P95 136.9ms（本地 body 仅 2000 字） | 导出语句（含 body `left()` + JSON）p1 **1778ms**、p2 1537、p5 892、p3 777、p4 110 |
| 现役 v8 函数 p_limit=1200（SDE/us） | 41ms 级 | p50 41ms / p95 42ms（热） |

**实测发现（对简报判断的修正）**：6000 行的主要成本**不是** `description`/`requirements` 的投影，而是 `ts_rank_cd(v.ai_match_search, query)` —— `ai_match_search` 在 `jobs_v3` 里是一个平均 **7.4KB（文本 8.7KB）的 TOASTed tsvector**（同批行 description 平均 5.5K 字符 / 存储 3.3KB）。6,000 行排序要为每行解压这个 tsvector，约 300ms；description/requirements 在 `count(*)` 计划里会被裁剪，真正投影出来时才多出 ~1.4s（导出语句 1.78s vs light 形状 0.33s）。

- 本地验收口径的 **P95 < 500ms 通过**（123ms，真实 terms）。
- 生产规模下 light 6000 热缓存 P95 ≈ 363ms（p1）< 500ms，但余量小，冷缓存会短时超过 500ms。
- **要稳定地把 6000 档压到 500ms 以下**，下一步要在排序契约或存储上选一个：① `lexical_score` 不对全部 6000 行算（先按 recency 取 Top-K 再算词法分 → 会改变「按 lexical_score 排序」契约）；② 给 `ai_match_search` 减重/预计算（如只对 title+短摘要建 tsvector，或加轻量列/索引 → 需要 DDL + 回填，生产 DDL 另行审批）。本次 0194 不改排序契约，只做两阶段检索。

---

## 6. 风险与待主会话拍板

1. **生产 DDL 尚未执行**：0194（light 函数 + v8 上限 6000 + v8 包装）只在本地 55434 验证通过。上生产需要主会话确认后 `psql -f supabase/migrations/0194_ai_match_retrieval_v8_light_6000.sql`，回滚用 `rollback_0194_...sql`；线上现在**没有任何调用方**切到 light/v8（`route.ts` 仍走 v7，本轮未改）。
2. **6000 快照是只读 inline SQL 导出**：因为 DDL 未上生产，快照不是直接调 light 函数得到的；等价性在本地已逐行验证（1200/6000），light 函数上线后可用 `--emit-pool-sql --rpc-name=search_ai_match_candidates_v8_light` 重新导出复核。
3. **评测会随日历漂移**：v2 用 `Date.now()` 算 freshness，gold 冻结；1200 档今天 50.0%（简报 52.0%）。跨天比较请用同代对照或冻结 `now`（本轮未改打分/评测脚本）。
4. **p1 的 gold 700804 direction 已从 SDE 漂到 ML/AI**（1pp）；如重跑 gold 标注可自愈。
5. **`gold-set.json` 的 `window_size` 仍是 1200**：harness 打印的 `window_recall`/`rank_recall` 恒为 1200 口径；6000 窗口数只能派生统计（`window_recall@6000` = 100%、`rank_recall@6000` = 99%）。要让 harness 直接输出 6000 口径需改 gold 或评测口径，属主会话决策。
6. **6000 档排序成本**：离线打分 P95 493.7ms（6000 池，20 次重复）；生产真实链路还要叠加 light 检索 ~300–360ms（热），合计临近 1s；`--strict` 判据在 6000 档会 FAIL（Recall/noise 不达标，P95 视运行而定），属预期。

---

## 7. 复现命令

```powershell
# 1) 本地验证（DB 55434；0194 已 apply；不改生产）
pwsh -NoProfile -File .\tmp\run-verify-0194.ps1          # scripts/verify-ai-match-retrieval-v8-light.sql
node scripts/verify-ai-match-light-export-sql.mjs

# 2) 6000 导出（只读生产；gzip + 6 次重试 + gzip 完整性校验）
pwsh -File scripts/export-ai-match-pool-v8.ps1 -Limit 6000 -LightPool -MeasureTiming

# 3) 生成快照（gold 不动；只写 snapshot）
pnpm tsx scripts/build-ai-match-eval-fixtures.ts --pool-export=tmp/ai-match-pool/pool-v8-light-6000.tsv `
  --rpc-name=search_ai_match_candidates_v8_light --retrieval-limit=6000 `
  --out-snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-6000.json --snapshot-only --write

# 4) 评测
$env:AI_MATCH_SCORING_V2='1'
pnpm tsx scripts/test-ai-match-recall.ts --offline --snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-6000.json --top=30
pnpm tsx scripts/test-ai-match-recall.ts --offline --snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-1200.json --top=30
# 同代对照（过滤 1200 快照之后新增的 1,671 条候选）
node tmp/derive-6000-cutoff.mjs
pwsh -NoProfile -File tmp/eval-6000-cutoff.ps1
```

（`tmp/` 下的派生文件与中间产物不提交；原始 `snapshot-v8-1200.json` 等未改动。）
