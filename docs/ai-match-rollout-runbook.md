# AI-match retrieval v8 上线手册（R-1b apply-prep）

> 任务卡：**R-1b-apply-prep** · 产出可逐条粘贴执行的生产上线包，并在本地从零演练。
> 状态：**本文只覆盖 `0160` 账本补记 → `0189` → `0192` 的上线动作**；本卡**不切** `src/app/api/ai/match/route.ts`（线上仍调 `search_ai_match_candidates_v7`）。
> 演练日期：2026-12-14。所有「预期输出」都是本机 `rollout_scratch_a`（14,856 条真实岗位副本）的**实测**输出，不是编的。
>
> **一句话结论**：`0189`+`0192` 的数据库侧上线是**低风险、可逆、无需停服**的；真正需要人盯的只有两件事——(a) 表达式索引会不会因为 `0160` 换过函数体而「内容过期」，(b) 两处账本登记（`0160` 补记、`0189/0192` 手工记账）。这两件事本文都有工具和门槛。

---

## 0. 一页速览

| 步骤 | 动作 | 写生产？ | 预计耗时 | 可回滚 | 失败即中止？ |
|---|---|---|---|---|---|
| 0 | 预检（函数 md5 / 依赖索引 / v8 与 0189 索引缺席 / 基线） | 否（只读） | < 5 s | N/A | 是 |
| 1 | 补 `0160` 账本记录（函数体不动） | 是（1 行 insert） | < 1 s | 是（delete 该行） | 是 |
| 2a | 表达式索引漂移探测（判断是否需要 REINDEX） | 否（只读） | ~23 s（生产实测） | N/A | 漂移>0 → 必须先 2b |
| 2b | `REINDEX INDEX CONCURRENTLY`（依赖 scope 的索引） | 是（重建索引） | **2–5 min** | 是（重建本身幂等） | 是（有残索引即停） |
| 3 | 应用 `0189`（v8 函数 + 两条索引） | 是（DDL） | 建索引 30–90 s | 是（`rollback_0189`） | 是 |
| 4 | 应用 `0192`（修 OR 守卫） | 是（create or replace） | < 1 s | 是（`rollback_0192`） | 是 |
| 5 | 跑验证脚本 §1–§8 + 登记 `0189/0192` 账本 | 是（仅账本 2 行） | ~20 s | 是（delete 两行） | 是 |
| 6 | v7 vs v8 只读对比（240 / 1200，MKT/US 与 SDE/US） | 否（只读） | < 5 s | N/A | 超 50 ms 停 |
| 7 | 回滚预案（本卡不切 v8，随时可执行） | 是（仅在需要时） | 1–3 min | — | — |

**整窗口合计**：乐观 3 分钟（跳过 2b），含 REINDEX 约 8–12 分钟；全程不锁写入、不停服。

---

## 1. 上生产前必须知道的五个事实（2026-12-14 实测）

| # | 事实 | 来源 / 备注 |
|---|---|---|
| 1 | 生产 `ai_match_region_scope(text)` **已经是 0160 版**：oid `4708184`、4,865 字节、`position('ak\|ct\|dc') = 1092`、`md5(pg_get_functiondef) = 17326fdc0bce089d41a3fe20d8f847b6` | 步骤 0 每次都会重算这个 md5；不一致就中止 |
| 2 | 生产**没有** `search_ai_match_candidates_v8`，**也没有** `jobs_v3_active_market_direction_idx` / `jobs_v3_active_direction_created_idx` | 步骤 0 断言 |
| 3 | 生产**已应用** `0190_job_country_code_parenthetical_and_trailing_country.sql` 与 `0191_jobs_v3_city.sql`，账本 149 行、`max(migration_key) = 0191_jobs_v3_city.sql` | ⚠️ 与 R-1b 简报里的「148 行 / max=0190」不同，也与 `0189` 文件头写的「账本停在 0167」不同。**以现场查询为准**，本手册不写死行数 |
| 4 | 依赖 `ai_match_region_scope` 的表达式索引是 **5 条**（不是 6 条）：`jobs_v3_active_market_created_idx`(49MB)、`market_feed`(171MB)、`market_type_feed`(202MB)、`region_group_created`(54MB)、`region_group_feed`(180MB)，全部 `indisvalid=t` | 第 6 条是 `0189` 要新建的 `market_direction`；先有 6 条的说法只在本地演练库成立 |
| 5 | 生产这 5 条索引**当前内容与 0160 函数体一致**（不是过期快照）：漂移探测 `us` 299,483 = 299,483、`canada` 14,572 = 14,572，`drift=0`，耗时 22.8 s | 说明历史上已经重建过（或建于 0160 之后）。所以步骤 2b 在生产**当前状态下可以判定为「无需执行」**；步骤 2a 的门槛就是用来做这个判断的 |

**仓库侧数字对照**：`jobs_v3` 711,212 行、`is_active + 未关闭 + listed/enriched` = 568,313 行；本地 `liorvix-dev`（55434 端口）14,856 行，已应用 0189+0192、账本 max 停在 `0167`。

> ⚠️ **命名冲突（已解决，2026-12-14 R-1b-rename）**：仓库里曾经有两个 `0191_*.sql`——本卡的 AI-match scope 修复（原 `0191_…`）与 `0191_jobs_v3_city.sql`（已上生产，生产账本 max 就是它）。`--from/--to` 是按**数字前缀**过滤，范围会同时命中两个 0191，所以本卡已改名为 **`0192_ai_match_retrieval_v8_scope_index_fix.sql`**（回滚脚本同步为 `rollback_0192_…sql`）；已上生产的 `0191_jobs_v3_city.sql` 一个字没动。迁移执行器 `scripts/migrate-supabase.ts` 的账本 key 是**完整文件名**，按完整文件名记账不受影响。**上线只允许用 `--only=完整文件名` 或 psql 单文件执行**，仍然不要用 `--from/--to` 范围（0168–0188 的积压会一起应用）。

---

## 2. 风险模型：为什么「函数体已经在了」还不够

`ai_match_region_scope(region)` 是 `IMMUTABLE`，被 5 条**表达式索引**当作索引列。表达式索引保存的是**建索引那一刻**的函数求值结果；PostgreSQL 在函数体重写后：

* **不会**把索引标成 `indisvalid = false`；
* **不会**在查询时重新求值索引列；
* **不会**给任何提示。

于是 `0160` 换了分类器之后，旧索引会按**旧**分类取行。实测（附录 B）：同一份 14,856 行数据、同一条 SQL、同一个计划（都走 `jobs_v3_active_market_created_idx`），只因为索引内容新旧不同：

* 最新 US 窗口的 1,200 个 id 哈希不同（`21fd8e88…` vs `64e0f52e…`）；
* `v7` 的 MKT/US/240 结果里 MKT 行数从 **21** 变成 **34**；
* `v8` 的「无方向 + scope=us」路径返回的 240 个 id 哈希不同（`a4fc6b27…` vs `873813ab…`）。

**关键结论**：这**不是** v8 引入的问题，而是**既有目录/筛选路径**（走这些 `0157` 索引的查询）都会静默返回错集合。所以步骤 2a 不是洁癖，是上线前唯一能发现这件事的检查——`scripts/verify-ai-match-retrieval-v8-index.sql` **抓不到**它（附录 B 有实证：在索引过期的库上，验证脚本 §1–§8 全 PASS）。

---

## 3. 步骤 0 · 预检（全部只读）

### 命令

```bash
# 在 VPS 上，或从本机经 SSH（密钥见 ops 的 .deploy.env / PROD_SSH_KEY）
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-00-preflight.sql
```

### 预期输出（生产实测，2026-12-14）

```
 seq | check_name ...                                          | expected | actual   | ok
-----+---------------------------------------------------------+----------+----------+----
   1 | jobs_v3 存在                                             | true     | true     | t
   2 | ai_match_region_scope(text) 存在                         | true     | true     | t
   3 | ai_match_region_scope 仍是 0160 的 md5                   | 17326fdc…| 17326fdc…| t
   4 | 0160 标记 ak|ct|dc 仍在函数体里（position > 0）          | true     | true     | t
   5 | ai_match_region_scope 是 IMMUTABLE（表达式索引前提）     | i        | i        | t
   6 | search_ai_match_candidates_v7 存在（回滚兜底/线上仍在用）| true     | true     | t
   7 | search_ai_match_candidates_v8 尚不存在                   | true     | true     | t
   8 | jobs_v3_active_market_direction_idx 尚不存在             | true     | true     | t
   9 | jobs_v3_active_direction_created_idx 尚不存在            | true     | true     | t
  10 | 账本里没有 0189_ai_match* 记录                           | 0        | 0        | t
  11 | 账本里没有 0192_ai_match* 记录                           | 0        | 0        | t
  12 | 依赖 scope 的表达式索引全部 indisvalid                   | 0        | 0        | t

--- baseline (record these numbers; do NOT assert them)
 jobs_v3_rows        | 711212
 jobs_v3_active_open | 568313
 ledger_rows         | 149
 ledger_max_key      | 0191_jobs_v3_city.sql
 ledger_has_0160     | 0

NOTICE: PREFLIGHT PASS: 0160 函数体未变、v8 与 0189 索引均不存在、账本干净、依赖索引全部 valid。可以进入步骤 1。
```

> 基线数字**只记录不比对**：采集器一直在往 `jobs_v3` 写，把行数写死进断言等于让手册过几小时就自爆。验收「零写入」用的是**本次变更前后的两次快照对比**，不是等于某个常数。

### 失败处置

| FAIL 项 | 含义 | 处置 |
|---|---|---|
| #1 | `jobs_v3` 不在 | 连错库了（可能连到云上旧库）。核对 `supabase.liorvix.com`、容器名 `liorvix-supabase-db` 后重来 |
| #2/#5 | scope 函数缺失或非 IMMUTABLE | `0160` 没真正落库，或有人改成了 `STABLE`。先恢复 `0160`（`create or replace`）并重建全部表达式索引，再从头预检 |
| #3 | md5 变了 | 有人改过分类器。**中止**，查清改动是否已合并进仓库 `0160`；若是，先更新 `0160` 与本手册的 md5 常量，再重新走步骤 0/2a |
| #4 | 函数体里没有州码分支 | 函数是 pre-0160 版本。中止，先应用 `0160` + 回填 + 重建索引 |
| #6 | v7 不在 | 回滚路径没了，先恢复 `0139/0167`，本次上线取消 |
| #7/#8/#9 | v8 或 0189 索引已存在 | 上一次应用是半截的。用 `scripts/ai-match-rollout-07-rollback-check.sql` 判断状态；必要时执行 `rollback_0189` + `rollback_0192` 回到干净态再重来 |
| #10/#11 | 账本已有我们的 key | 已经上过线。不要重复执行；直接跳到步骤 5/6 复核 |
| #12 | 有 `indisvalid=false` 的索引 | `CONCURRENTLY` 中断残骸。列出后 `drop index concurrently` 掉再重建，具体见步骤 2b |

**可回滚性**：本步全只读，无副作用。

---

## 4. 步骤 1 · 补 `0160` 账本记录（不动函数体）

### 命令

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-01-backfill-0160-ledger.sql
```

### 预期输出

```
 has_0160 | 0
NOTICE:  0160 ledger backfill: 函数体校验通过（md5=17326fdc0bce089d41a3fe20d8f847b6）
INSERT 0 1
 has_0160 | 1
```

重复执行：`INSERT 0 0`（幂等，`on conflict do nothing`）。

### 为什么不是重跑 `0160_…sql`

重跑会 `create or replace` 两个函数（内容相同，但没有必要），而且会让人误以为「函数体需要重新应用」。本步只写账本一行。脚本先校验 md5；**函数体不是 0160 版就直接报错**，不会把账本写成谎言。

### 失败处置

* 报 `函数体看起来是 0160 之前的版本` → 中止；先真正应用 `0160`（并重跑步骤 0/2a）。
* 报 `md5 与仓库 0160 不一致`（warning，不阻断）→ 有人有意改过分类器。停止，先合并仓库与生产的差异并更新 md5 常量。
* 团队规范是「账本只由迁移工具写」→ **跳过本步**，改为人工登记（同一句 `insert ... on conflict do nothing`），并在变更单注明；不补这条记录的后果是将来任何按账本跑的迁移都会认为 `0160` 未应用。

**可回滚性**：可逆。`delete from public.liorvix_migration_history where migration_key = '0160_job_region_scope_state_codes.sql';`

---

## 5. 步骤 2 · 表达式索引：先探测，再决定 REINDEX

### 5a · 漂移探测（只读门槛，**必须在步骤 3 之前**）

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-02-scope-index-drift.sql
```

原理：同一个 `REPEATABLE READ` 快照内取两个计数——**强制走索引**（`enable_seqscan=off`，结果由索引里存的 scope 值决定）与**强制全表**（关掉所有索引扫描，结果由函数**当前**求值决定）。两个数不等 = 索引内容是过期快照。快照隔离是为了排除采集器写入造成的 ±1 噪声。

### 预期输出（生产实测，22.8 s）

```
NOTICE:  DRIFT PROBE [us]: index_rows=299483 heap_rows=299483 drift=0 (consistent)
NOTICE:  DRIFT PROBE [canada]: index_rows=14572 heap_rows=14572 drift=0 (consistent)
NOTICE:  DRIFT PROBE PASS: 每一档索引计数 == 函数当前求值计数，表达式索引与 0160 函数体一致（无需 REINDEX）。
ROLLBACK
```

在**故意过期**的库上（附录 B 的 scratch_b）：

```
NOTICE:  DRIFT PROBE [us]: index_rows=4122 heap_rows=4900 drift=778 <-- INDEX IS STALE
NOTICE:  DRIFT PROBE [canada]: index_rows=8 heap_rows=0 drift=8 <-- INDEX IS STALE
ERROR:  DRIFT PROBE FAILED — 表达式索引内容与 0160 之后的函数体不一致，…
```

### 判定

| 结果 | 行动 |
|---|---|
| `drift=0`（两档都等） | 索引已是 0160 之后建的/重建过。**2b 可判定为 N/A**，在变更单写「漂移探测 PASS，索引无需重建」 |
| 任一行 `drift>0` | **必须执行 2b**；2b 完成后再跑一次本探测，必须 PASS 才能进步骤 3 |
| 探针本身报「scope 条件没进 Index Cond」「仍 Seq Scan」 | 索引缺失/统计过期，先确认 `0157` 索引在、`analyze public.jobs_v3` 跑过 |

> ⚠️ **顺序是硬约束**：`0189` 会新建两条**新函数体建的**索引，它们内容正确；在它们存在之后，计划器可能挑中那条新索引，从而让本探测「假 PASS」（附录 B 有实测：scratch_b 在 0189 之后 probe 返回 `drift=0`）。所以**探测只能在步骤 3 之前跑**。如果已经手滑先跑了 0189，处置：`drop index concurrently` 掉 0189 的两条索引 → 重跑探测 → 必要时 2b → 重新应用 0189。

### 5b · REINDEX（只在 5a 要求时执行）

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-02-reindex-scope-indexes.sql
```

脚本用 `\gexec` 从 `pg_index` 生成 `reindex index concurrently public.<每条依赖索引>`，**逐条自动提交**（`CONCURRENTLY` 不能进事务块；不要 `psql -1`、不要包 `begin`），最后 `analyze public.jobs_v3` 并把残索引列出来。

### 预期输出（本地实测；生产时间见 §12）

```
REINDEX   jobs_v3_active_market_created_idx          Time: 173.612 ms
REINDEX   jobs_v3_active_market_feed_idx             Time: 169.298 ms
REINDEX   jobs_v3_active_market_type_feed_idx        Time: 171.773 ms
REINDEX   jobs_v3_active_region_group_created_idx    Time: 276.567 ms
REINDEX   jobs_v3_active_region_group_feed_idx       Time: 286.049 ms
ANALYZE public.jobs_v3                               Time: 2165.841 ms
--- after (every row must be is_valid = t)           5 rows, all t
--- leftovers from an interrupted CONCURRENTLY build (must be empty)   0 rows
```

（顺序 = 脚本 `order by c.relname`，即按索引名字母序，不是按大小。）

### 失败处置

| 现象 | 含义 | 处置 |
|---|---|---|
| `REINDEX INDEX CONCURRENTLY cannot run inside a transaction block` | 被人包进了事务（`psql -1` / 外层 `begin`） | 去掉事务重跑；已建好的索引不受影响 |
| `pg_index.indisvalid = false` 或出现 `…_ccnew` 索引 | 上次构建中断。**旧索引仍然有效，线上不受影响** | 先 `drop index concurrently if exists public.<原名>_ccnew;`，再重跑本脚本。绝不要 `create index if not exists` 了事（它会看到同名 invalid 索引直接跳过，索引永远不生效） |
| 磁盘告急 | `CONCURRENTLY` 期间新旧索引并存，峰值 +652 MB（生产实测合计） | 先清磁盘或改窗口；不要在剩余空间 < 1 GB 时执行 |
| 建索引后第一批请求变慢 | 表达式列统计没更新 | 本脚本末尾已 `analyze`；若手工执行过 REINDEX，记得单独 `analyze public.jobs_v3` |

**可回滚性**：REINDEX 不改变语义，只刷新索引内容，**无需回滚**（重复执行也安全）。

---

## 6. 步骤 3 · 应用 `0189`

### 命令（二选一）

```bash
# A. 推荐：psql 单文件（可审阅、可逐句确认；之后必须做步骤 5 的账本登记）
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < supabase/migrations/0189_ai_match_retrieval_v8.sql

# B. 用迁移工具（自动登记账本，务必只给完整文件名）
pnpm db:migrate:admin --only=0189_ai_match_retrieval_v8.sql
```

### 预期输出

```
SET / BEGIN / DO / CREATE FUNCTION / COMMENT / REVOKE / REVOKE / GRANT / GRANT / COMMIT
SET
CREATE INDEX            -- jobs_v3_active_market_direction_idx（CONCURRENTLY，事务外）
CREATE INDEX            -- jobs_v3_active_direction_created_idx
ANALYZE
NOTIFY
```

随后核对（实测值）：

```sql
select to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)');  -- 非空
select c.relname, i.indisvalid from pg_index i join pg_class c on c.oid=i.indexrelid
 where c.relname in ('jobs_v3_active_market_direction_idx','jobs_v3_active_direction_created_idx');  -- 2 行，均 t
select position('is null or public.ai_match_region_scope'
  in lower(pg_get_functiondef('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure)));  -- 3710（这就是 0189 的 OR 守卫，步骤 4 会把它变成 0）
```

### 失败处置

| 现象 | 处置 |
|---|---|
| `public.jobs_v3 is missing` / `ai_match_region_scope is missing` / `v7 is missing` | 前置没到位。按报错回到 `0167/0139`、`0160`；本步中止 |
| `WARNING: 0189: ai_match_region_scope looks like the pre-0160 classifier` | 函数体不是 0160 版。**不要继续**：先应用 `0160` + 回填 + 重跑步骤 2a/2b，再回来 |
| 建索引时报 `canceled` / 连接断 | 检查 `pg_index` 有没有 `indisvalid=false` 的残索引；有就 drop 后重跑；函数部分已提交（`create or replace` 幂等） |
| 之后 `verify` §1 报索引 invalid | 同上，`CONCURRENTLY` 半截；按步骤 2b 的残索引处置 |
| 用范围跑迁移（`--from/--to`） | **禁止**：会把 0168–0188 的积压一起应用。只用 `--only` 或 psql 单文件 |

**可回滚性**：可逆。`supabase/migrations/rollback_0189_ai_match_retrieval_v8.sql`（drop v8 + drop 两条索引，`CONCURRENTLY`）。**v7 完全没被动过**，回滚后线上路径照旧。

---

## 7. 步骤 4 · 应用 `0192`

### 命令

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < supabase/migrations/0192_ai_match_retrieval_v8_scope_index_fix.sql
# 或 pnpm db:migrate:admin --only=0192_ai_match_retrieval_v8_scope_index_fix.sql
```

### 预期输出与断言

```
SET / BEGIN / DO / CREATE FUNCTION / COMMENT / REVOKE / REVOKE / GRANT / GRANT / COMMIT / NOTIFY
```

```sql
-- OR 守卫必须消失；严格等值必须正好 2 处（A1 无方向 + B1 有方向）
with d as (select regexp_replace(lower(pg_get_functiondef(
      'public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure)), '--[^\n]*', '', 'g') as def)
select position('is null or public.ai_match_region_scope' in def) as or_guard_pos,          -- 0
       (length(def) - length(replace(def,'ai_match_region_scope(v.region::text) = ss.scope','')))
         / length('ai_match_region_scope(v.region::text) = ss.scope') as strict_equalities;  -- 2
```

本地实测：`or_guard_pos = 3710 → 0`，`strict_equalities = 2`。

### 失败处置

| 现象 | 处置 |
|---|---|
| `WARNING: jobs_v3_active_market_direction_idx is missing` | 步骤 3 的索引段没跑（可能被中断）。补齐 `0189` 的 §2（两条 `create index concurrently`）后重跑 `0192` |
| 函数体里 `or` 守卫仍在（position > 0） | 有人回滚过 `0192` 或手工改过 body。重跑本步（`create or replace` 幂等） |
| 严格等值数 ≠ 2 | body 被手改。以仓库 `0192` 为准重放，不要在生产手改 |

**可回滚性**：可逆，且是**纯 body 回滚**：`rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql` 用 `create or replace` 恢复 `0189` 的 OR 守卫版本，函数 oid、grant、签名、输出列都不变。注意：0189 body 在 scope 路径上慢 19–700 倍（本地 62.7 ms / 308.8 ms vs 0.16 / 0.15 ms），**这条回滚只用于「0192 本身导致回归」**；若只是想把 v8 下线，用 `rollback_0189`。

---

## 8. 步骤 5 · 验证脚本 + 账本登记

### 5a · 验证

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/verify-ai-match-retrieval-v8-index.sql
```

### 预期输出（本地实测要点）

```
§1 objects                     : 函数 3 行（scope/v7/v8），两条索引 is_valid=t，invalid_index_gate ok=t
§2 expression-index deps       : scope_is_immutable=t, scope_has_state_codes_0160=t，依赖索引 6 条（含 0189 新建的 2 条）
§3 plan-shape assertion        : NOTICE PASS: index-ordered via jobs_v3_active_market_direction_idx, no Seq Scan, no Sort
§5 v7/v8 composition           : v7  240 / 21     (9.6 ms)
                                 v8  240 / 240    (3.2 ms)
                                 v8-1200 1200/1200 (10.4 ms)
                                 v8-sde 240 / 240 (2.5 ms)
§6 function-shape assertion    : NOTICE PASS: no OR guard, 2 strict equalities, 4 args / 9 OUT / STABLE+SECURITY DEFINER / cap 1200
§7 real-shape plan assertions  : NOTICE PASS ×4（B1、A1、B2、A2）
§8 EXPLAIN ANALYZE evidence    : B1 0.16 ms / A1 0.13 ms（本地，成本 off）
```

### 每个 § 失败意味着什么

| § | 断言 | 失败含义 | 处置 |
|---|---|---|---|
| §1 | 对象存在、索引 valid | `0189` 没应用完，或 `CONCURRENTLY` 中断留下 invalid 索引 | 补齐 `0189`；drop 残索引重建 |
| §2 | scope 函数 IMMUTABLE 且带 0160 州码；列出依赖索引 | 函数被改回/被降级，或索引缺失 | 恢复 `0160`；确认 5 条 `0157` 索引在。**注意 §2 只列索引、不判断内容新旧**（这正是步骤 2a 存在的理由） |
| §3 | 理想化查询（scope 常量内联）走 `market_direction` 索引、无 Seq、无 Sort | `0189` §2 未建索引，或 `analyze` 未跑 | 补建索引 + `analyze public.jobs_v3` |
| §4 | ANALYZE 证据 | 只影响可读性 | 无 |
| §5 | v7/v8 池子构成对照 | v8 的 `rows_in_direction ≠ rows_returned` = 方向窗口漏了别的方向 | 重新应用 `0192`；查 `direction_source` 是否被改动 |
| §6 | 函数体无 OR 守卫、正好 2 处严格等值、契约不变 | `0192` 未应用或被回滚 | 重跑步骤 4 |
| §7 | 用真实参数形状（scope 来自外层关系）做计划断言 | scope 落进 Filter 或出现 Sort = OR 守卫回来了 | 重跑 `0192`；再看 §3 排除索引问题 |
| §8 | ANALYZE 证据 | 只影响可读性 | 无 |

### 5b · 登记 `0189`/`0192` 账本（用 psql 执行时**必须**做）

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-05-register-ledger.sql
```

预期：`NOTICE: LEDGER REGISTER: … 可以登记` + `INSERT 0 2`；重复执行 `INSERT 0 0`。脚本先断言「v8 存在 + 两条索引 valid + OR 守卫已消失」，任一不满足就拒绝记账（宁可账本缺一条，也不要写假记录）。

> 若步骤 3/4 是用 `pnpm db:migrate:admin --only=…` 跑的，账本已自动写入，本步只需核对 `select migration_key ... like '0189_ai_match%' or like '0192_ai_match%'` 返回 2 行。

**可回滚性**：`delete from public.liorvix_migration_history where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%';`（回滚时必须做，见步骤 7）。

---

## 9. 步骤 6 · 只读对比验收

```bash
sudo -n docker exec -i liorvix-supabase-db \
  psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < scripts/ai-match-rollout-06-compare-v7-v8.sql
```

### 预期输出（本地 14,856 行副本实测）

```
NOTICE: v7  MKT/us/240   : rows=240 in_direction=21   11.17 ms
NOTICE: v8  MKT/us/240   : rows=240 in_direction=240  3.30 ms
NOTICE: v8  MKT/us/1200  : rows=1200 in_direction=1200 10.36 ms
NOTICE: v8  SDE/us/240   : rows=240 in_direction=240  2.35 ms
NOTICE: v8  SDE/us/1200  : rows=1200 in_direction=1200 10.51 ms
NOTICE: step 6 PASS: v8 方向纯度 4/4，最慢 10.51 ms（阈值 50 ms）。
```

判读要点：

1. **方向纯度**（`rows_in_direction = rows_returned`）是硬断言，4/4 必须成立；这是 R-0.5 §8 P0-3 的验收本体。
2. **v7 对照值**只是对照物：本地 240 行里只有 21 行 MKT；生产上会更低（1200 行全局窗口被 Finance 占据）。不要把它当断言。
3. **耗时阈值**：线上 `route.ts` 用的是 `MATCH_RETRIEVAL_LIMIT = 240`，所以真正的热路径是 240 行那一档；生产数据量是本地副本的 48 倍，**240 档的期望是个位数 ms**。`p_limit=1200` 是「上游把限额调高」后的未来档位（本卡不调），本地 10 ms 主要花在 1,200 行 TOAST 投影上。**任何一档 > 50 ms 就停下**：先看 `verify` §7/§8 的计划，确认 scope+direction 在 Index Cond 且无 Sort；再看 `analyze` 是否跑过。

### 失败处置

| 现象 | 处置 |
|---|---|
| 方向纯度不达标 | `0192` 的 `direction_source` / `partition by` 被改动 → 以仓库文件为准重放；不要手工 patch 函数体 |
| 耗时 > 50 ms | 先 `analyze public.jobs_v3`；仍慢则看 §7 计划（是否 Seq Scan / Sort / scope 落 Filter）。`0189`/`0192` 之外的因素（statistics target、work_mem）单独评估，**不要在这个窗口里调参** |
| v7 报错 | v7 是线上路径：立刻停止上线动作，先恢复 v7（`0139/0167`），再排查是不是 `0189` 的 grant/搜索路径影响 |

**可回滚性**：全只读，无副作用。

---

## 10. 步骤 7 · 回滚预案

### 顺序（严格执行）

```bash
# 0) 应用层：本卡**没有**切 route.ts，线上仍调 v7 —— 所以这一步为空。
#    如果将来别的卡把 route.ts 切到了 v8：先把那个字符串改回
#    'search_ai_match_candidates_v7' 并部署，再往下走。
#    理由：先删函数会让仍在调用 v8 的 API 每次请求 404。

# 1) 恢复 0189 body（可选；只有 0192 本身导致回归时才需要）
psql … -f - < supabase/migrations/rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql

# 2) drop v8 + 两条索引（CONCURRENTLY，不阻塞写入）
psql … -f - < supabase/migrations/rollback_0189_ai_match_retrieval_v8.sql

# 3) 删账本记录（两个 rollback 文件都**不**碰账本，见下）
delete from public.liorvix_migration_history
 where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%';

# 4) 核对
psql … -f - < scripts/ai-match-rollout-07-rollback-check.sql
```

`07-rollback-check` 预期：6/6 `ok=t` + `ROLLBACK CHECK PASS`（v8 删除、两条索引删除、v7 仍在、账本干净、依赖索引全部 valid）。

### 为什么必须删账本记录

`rollback_0189` / `rollback_0192` 都**不动** `liorvix_migration_history`。留着 key 的后果：`scripts/migrate-supabase.ts` 以 `migration_key = any(files)` 判定已应用，会**永远跳过**这两个文件——数据库回到旧状态，账本却宣称新状态已上线。这是回滚里最容易漏、也最难在事后发现的一步，所以 `07-rollback-check` 会把它当失败报出来并直接给出 delete 语句。

### 「即使新函数有问题，线上行为零变化」

本卡**不切** `route.ts`：`search_ai_match_candidates_v8` 上线后只是**存在**，没有任何调用方。所以：

* `0189/0192` 有 bug → 没有任何用户可见影响，回滚随时可做；
* 回滚不需要发布、不需要停服，`drop function` + `drop index concurrently` 即可；
* 唯一的线上影响是 `0189` 两条新索引带来的写放大（每次 INSERT/UPDATE 多维护两个 btree），量级可忽略，且回滚即消失。

**可回滚性**：本步本身即回滚；回滚可再重放（`0189`/`0192` 都是 `create or replace` + `if not exists`，幂等）。

---

## 11. 需要人工决策的点（共 6 个）

| # | 决策点 | 默认建议 | 影响 |
|---|---|---|---|
| 1 | 是否用本手册给 `0160` 补账本，还是走「账本只由迁移工具写」的人工登记 | 补记账本（幂等、可逆、防将来误重放） | 不补则将来按账本跑迁移会重放 `0160` |
| 2 | 步骤 2b 是否真的执行 REINDEX | 当前生产漂移探测 `drift=0` → **可判 N/A**；团队若要求「不确定就重建」，则在窗口内执行（2–5 min） | 执行 = 多 2–5 分钟 I/O + 652 MB 磁盘峰值；不执行 = 依赖 2a 的结论 |
| 3 | ~~两个 `0191_*.sql` 数字前缀冲突~~ → **已解决（R-1b-rename，2026-12-14）**：本卡改名为 `0192_ai_match_retrieval_v8_scope_index_fix.sql`（回滚脚本 `rollback_0192_…sql`），生产已应用的 `0191_jobs_v3_city.sql` 未动 | — | 文档、脚本里的 `\i`/路径/账本 `like` 模式已全部同步到 `0192` |
| 4 | 应用方式：psql 单文件，还是 `pnpm db:migrate:admin --only=…` | 生产用 psql（可审阅、`CONCURRENTLY` 行为明确）；**两者选一，psql 路径必须补 5b 登记** | 选 psql 但忘了 5b → 账本与实际不一致 |
| 5 | 是否在同窗口把 `MATCH_RETRIEVAL_LIMIT`（240 → 1200）调高 | **本卡不调**（明确约束），另开应用卡 | 调高后下游 scorer 看到 1200 个候选，耗时与成本都会变 |
| 6 | 是否接受 `CONCURRENTLY` 建索引（多扫一遍堆）而不是普通 `CREATE INDEX` | 接受 `CONCURRENTLY`（不阻塞采集器写入）；`0189` 文件本身已如此设计 | 普通建索引会持有写锁，采集同步器会被堵 |

---

## 12. 耗时与资源预估（REINDEX）

| 项 | 数值 | 依据 |
|---|---|---|
| 生产 `jobs_v3` | 711,212 行 / heap 1,581 MB / 总计 15 GB | 实测 |
| 活跃行（`is_active`，索引谓词） | 568,313 行 | 实测 |
| 单次全表 scope 求值 | **11.4 s**（711k 行） | 实测（`select count(*) filter (where ai_match_region_scope(region)='us') from jobs_v3`） |
| 依赖索引合计 | 652 MB（49+171+202+54+180） | 实测 |
| 每条 REINDEX 的 CPU（表达式求值） | ≈ 9 s（568k × ~16 µs） | 由 11.4 s/711k 行推算 |
| `CONCURRENTLY` 额外开销 | 两次堆遍历 + 新旧索引并存 | PostgreSQL 机制 |
| **单条索引预估** | **20–50 s** | 上述 CPU + 652 MB / 5 的 I/O |
| **5 条合计** | **2–5 min**（4 vCPU VPS；采集器持续写入时取上限） | 推算 |
| `ANALYZE public.jobs_v3` | 5–15 s | 本地 14,856 行 2.2 s，按 30k 采样放大 |
| 漂移探测 | 22.8 s（2 档） | 生产实测 |
| 磁盘峰值 | +652 MB | 实测索引合计 |
| 锁 | 无写锁；`SHARE UPDATE EXCLUSIVE`，不阻塞 DML | `CONCURRENTLY` 语义 |

> 预估没有在生产上执行 REINDEX 来验证（硬约束：生产只读）。本地同一脚本在 14,856 行副本上单条 0.17–0.29 s，可作为下限参照。

---

## 附录 A · 本地从零演练（`rollout_scratch_a`，步骤 0→6 实际输出）

### A.0 演练环境的搭建方式（可复现）

本地 `liorvix-dev`（`liorvix-dev-db`，55434）已经处于「0189/0192 已应用、账本 max=0167」的状态，**不能直接当上线前状态**。演练用两个**临时 scratch 库**（不碰 dev 实例）：

```bash
docker exec liorvix-dev-db createdb -U postgres rollout_scratch_a
docker exec liorvix-dev-db psql -U supabase_admin -d rollout_scratch_a -c "create extension if not exists pg_trgm"
# 为 public schema 里的 FK/RLS 引用补最小 auth stub（生产有完整 auth schema，本地 scratch 不需要）
#   create schema auth; create table auth.users(id uuid primary key, email text);
#   create function auth.uid()/role()/jwt()
docker exec liorvix-dev-db pg_dump -U postgres -d postgres --schema-only -n public --no-owner --no-privileges -f /tmp/sc_a_schema.sql
docker exec liorvix-dev-db pg_dump -U postgres -d postgres --data-only --disable-triggers \
  -t public.jobs_v3 -t public.liorvix_migration_history -f /tmp/sc_a_data.sql
# 去掉 dump 里的 CREATE SCHEMA public;（目标库已有），再以 supabase_admin 导入
sed -i '/^CREATE SCHEMA public;$/d' /tmp/sc_a_schema.sql
psql … -f /tmp/sc_a_schema.sql ; psql … -f /tmp/sc_a_data.sql     # 14,856 行
# 回到「上线前」状态：删 v8、删 0189 索引、删 0160/0189/0192 账本 key
```

> 为什么用 `supabase_admin`：本机 dev 栈的 `postgres` **不是** superuser（`rolsuper=f`），`--disable-triggers` 需要 superuser。生产 `liorvix-supabase-db` 的 `postgres` 是 superuser，命令里不需要改用户。

### A.1 步骤 0（预检）

```
R-1b step 0 · preflight (read-only)
 1 jobs_v3 存在                                   true  true  t
 2 ai_match_region_scope(text) 存在               true  true  t
 3 ai_match_region_scope 仍是 0160 的 md5         17326fdc… 17326fdc… t
 4 0160 标记 ak|ct|dc 仍在函数体里                true  true  t
 5 ai_match_region_scope 是 IMMUTABLE             i     i     t
 6 search_ai_match_candidates_v7 存在             true  true  t
 7 search_ai_match_candidates_v8 尚不存在         true  true  t
 8 jobs_v3_active_market_direction_idx 尚不存在   true  true  t
 9 jobs_v3_active_direction_created_idx 尚不存在  true  true  t
10 账本里没有 0189_ai_match* 记录                 0     0     t
 11 账本里没有 0192_ai_match* 记录                 0     0     t
12 依赖 scope 的表达式索引全部 indisvalid         0     0     t
--- baseline
 jobs_v3_rows 14856 | jobs_v3_active_open 14856 | ledger_rows 165
 ledger_max_key 0167_ai_match_jobs_v3.sql | ledger_has_0160 0
--- dependent indexes (5): market_created / market_feed / market_type_feed / region_group_created / region_group_feed，均 t，632–1160 kB
NOTICE: PREFLIGHT PASS: … 可以进入步骤 1。
```

### A.2 步骤 1（补 0160 账本）

```
 has_0160 | 0
NOTICE:  0160 ledger backfill: 函数体校验通过（md5=17326fdc0bce089d41a3fe20d8f847b6）
INSERT 0 1
 has_0160 | 1
 0160_job_region_scope_state_codes.sql | 2026-12-14 07:11:33.767044+00
--- 幂等重跑：INSERT 0 0，仍是 1 行、applied_at 不变
```

### A.3 步骤 2a（漂移探测，REINDEX 之前）

```
NOTICE:  DRIFT PROBE [us]: index_rows=4900 heap_rows=4900 drift=0 (consistent)
NOTICE:  DRIFT PROBE [canada]: index_rows=0 heap_rows=0 drift=0 (consistent)
NOTICE:  DRIFT PROBE PASS: … 表达式索引与 0160 函数体一致（无需 REINDEX）。
ROLLBACK
```

> 本地副本没有加拿大岗位，所以 `canada` 档是 0=0（不具信息量，但也不误报）；生产上该档是 14,572=14,572。`us` 档在本地就有 778 行的判别力（见附录 B）。

### A.4 步骤 2b（REINDEX，实测耗时）

```
REINDEX  jobs_v3_active_market_created_idx         173.612 ms
REINDEX  jobs_v3_active_market_feed_idx            169.298 ms
REINDEX  jobs_v3_active_market_type_feed_idx       171.773 ms
REINDEX  jobs_v3_active_region_group_created_idx   276.567 ms
REINDEX  jobs_v3_active_region_group_feed_idx      286.049 ms
ANALYZE public.jobs_v3                            2165.841 ms
--- after：5 条全部 is_valid=t（632/736/864/680/776 kB）
--- leftovers（_ccnew / invalid）：0 行
--- 重跑 2a：drift=0，PASS
```

### A.5 步骤 3（0189）

```
SET / BEGIN / DO / CREATE FUNCTION / COMMENT / REVOKE×2 / GRANT×2 / COMMIT
SET / CREATE INDEX / CREATE INDEX / ANALYZE / NOTIFY
核对：v8 存在；两条索引 indisvalid=t；or_guard_pos = 3710（0189 body 的 OR 守卫还在）
```

### A.6 步骤 4（0192）

```
SET / BEGIN / DO / CREATE FUNCTION / COMMENT / REVOKE×2 / GRANT×2 / COMMIT / NOTIFY
核对：or_guard_pos = 0；strict_equalities = 2
```

### A.7 步骤 5（验证 + 登记账本）

```
§3  NOTICE PASS: per-direction window is index-ordered via jobs_v3_active_market_direction_idx, no Seq Scan, no Sort
§5  v7       240 / 21         Time: 9.618 ms
    v8       240 / 240        Time: 3.171 ms
    v8-1200  1200 / 1200      Time: 10.355 ms
    v8-sde   240 / 240        Time: 2.486 ms
§6  NOTICE PASS: no OR scope guard, 2 strict scope equalities, 4 args / 9 OUT / STABLE+SECURITY DEFINER / cap 1200
§7  NOTICE PASS ×4（B1 → market_direction；A1 → market_created；B2 → direction_created；A2 → created，允许 Incremental Sort）
§8  B1 Execution Time 0.163 ms / A1 0.131 ms（本地，costs off）
--- 登记账本：INSERT 0 2；幂等重跑 INSERT 0 0
```

### A.8 步骤 6（只读对比）

```
v7  MKT/us/240   : rows=240 in_direction=21   11.17 ms
v8  MKT/us/240   : rows=240 in_direction=240  3.30 ms
v8  MKT/us/1200  : rows=1200 in_direction=1200 10.36 ms
v8  SDE/us/240   : rows=240 in_direction=240  2.35 ms
v8  SDE/us/1200  : rows=1200 in_direction=1200 10.51 ms
step 6 PASS: v8 方向纯度 4/4，最慢 10.51 ms（阈值 50 ms）。
```

### A.9 步骤 7（回滚演练，`rollout_scratch_b` 上执行）

```
rollback_0192：CREATE FUNCTION… / 核对 or_guard_pos = 3710（OR 守卫回来 = 回滚成功）
rollback_0189：NOTICE: v7 present, safe to drop v8 / DROP FUNCTION / DROP INDEX ×2 / NOTIFY
delete 账本 key：DELETE 0（本演练是用 psql 直接执行迁移、未登记 → 本来就没有；真实流程里步骤 5b 会有 2 行，此时应 DELETE 2）
07-rollback-check：6/6 ok=t + ROLLBACK CHECK PASS
```

---

## 附录 B · 「故意跳过 REINDEX」的反证实验（本次最重要的发现）

### B.1 实验构造

在 `rollout_scratch_b`（与 A 完全同一份 dump、同一份数据）上：

1. 把 `ai_match_region_scope` 换成 **pre-0160 函数体**（0160 文件底部的回滚注释原样）；
2. 用这份**旧函数体** `REINDEX` 全部 5 条表达式索引 → 索引内容 = 旧分类器的一致快照；
3. 再应用 **0160 的新函数体**，**不 REINDEX** → 索引内容过期、函数是新的（这就是「跳过步骤 2」的世界）；
4. 删 v8 / 0189 索引 / 0160 账本 key，回到与 A 相同的「上线前对象状态」；
5. 按 runbook 走：步骤 0 → 步骤 1 → **跳过步骤 2** → 步骤 3 → 步骤 4 → 步骤 5。

### B.2 结果 1：预检通过（它不管索引内容）

步骤 0 的 12 项全部 `t`——包括「依赖索引全部 `indisvalid`」。**预检和 `indisvalid` 都看不见过期内容**，这是设计使然（也是为什么必须有步骤 2a）。

### B.3 结果 2：新漂移探测能抓到

在步骤 3 之前跑 `scripts/ai-match-rollout-02-scope-index-drift.sql`：

```
NOTICE:  DRIFT PROBE [us]: index_rows=4122 heap_rows=4900 drift=778 <-- INDEX IS STALE
NOTICE:  DRIFT PROBE [canada]: index_rows=8 heap_rows=0 drift=8 <-- INDEX IS STALE
ERROR:  DRIFT PROBE FAILED — 表达式索引内容与 0160 之后的函数体不一致，
跳过 REINDEX 会让 v8 静默返回错集合。
每档计数:
  us: index=4122 heap=4900 drift=778
  canada: index=8 heap=0 drift=8
```

`778` 正好是「只有 0160 州码分支才认出来的 US 行」在本地副本里的数量级；`canada` 的 `8 vs 0` 是旧分类器把 8 行误判成 canada 而新分类器不再认。**探测有效。**

### B.4 结果 3：验证脚本抓不到（关键结论）

继续执行步骤 3、4，然后跑 `scripts/verify-ai-match-retrieval-v8-index.sql`：

```
§1 对象与 indisvalid                         PASS（过期索引仍然 valid）
§3 计划形状                                   PASS（仍走 market_direction 索引，无 Seq Scan、无 Sort）
§5 v7/v8 构成                                 v8 = 240/240、1200/1200 仍成立
§6 函数体无 OR 守卫、2 处严格等值             PASS
§7 四个分支的计划断言                         PASS ×4
§8 EXPLAIN ANALYZE 证据                      正常
→ 全 PASS
```

**结论：`verify-ai-match-retrieval-v8-index.sql` 不能发现「跳过 REINDEX」。** 它检查的是对象存在性、`indisvalid`、计划形状与函数体文本，没有任何一节比对**索引内容 vs 函数当前输出**。所以本手册补了 `scripts/ai-match-rollout-02-scope-index-drift.sql`，并把「在步骤 3 之前跑它」写成硬顺序。

### B.5 结果 4：过期索引真的会改变结果（不是理论风险）

同样数据、同样 SQL、同样计划（都走 `jobs_v3_active_market_created_idx`），只是索引内容新旧不同：

| 观测 | scratch_a（索引新鲜） | scratch_b（索引过期） |
|---|---|---|
| US 最新 1,200 行窗口的 id 集合 md5 | `21fd8e8858eeff4fdd6e294967a16136` | `64e0f52eb80af39d4abc90e088561fd9` |
| `v7` MKT/US/240 的 `in_direction` | 21 | **34** |
| `v8` 无方向 + scope=us / 240 的 id 集合 md5 | `a4fc6b2759f612628978732a6e889753` | **`873813ab9bd310ca4c4d1101474835b7`** |
| 漂移探测 us 档 | 4900 = 4900 | 4122 ≠ 4900 |

也就是说：**过期索引影响的不只是 v8，还包括线上正在用的 v7 / 目录筛选路径**——它们会静默换掉结果集，且没有任何报错。

### B.6 结果 5：顺序约束（为什么探测必须在步骤 3 之前）

在 `rollout_scratch_b` **已经应用 0189 之后**再跑漂移探测：

```
NOTICE:  DRIFT PROBE [us]: index_rows=4900 heap_rows=4900 drift=0 (consistent)
NOTICE:  DRIFT PROBE PASS
```

原因：`0189` 新建的 `jobs_v3_active_market_direction_idx` 是**用新函数体建的、内容正确**，计划器在「scope 等值」查询上可能改挑它 → 探测被新索引「救」成 PASS，而 `0157` 的旧索引依然是过期的。**所以：探测 → 必要时 REINDEX → 才允许应用 0189。** 若已经先跑了 0189：drop 掉 0189 的两条索引，重跑探测并处置，再重新应用 0189。

> 关于本实验的可信度：两次 dump 导入的数据完全相同（14,856 行、同一份 `pg_dump`），差异只有「索引是用旧函数体还是新函数体建的」。B.5 的窗口 md5 对比是在同一实例、同一数据、同一 plan 下做的，因此差异只能来自索引内容。

---

## 附录 C · SQL / 脚本清单

| 文件 | 用途 | 读/写 | 何时跑 |
|---|---|---|---|
| `scripts/ai-match-rollout-00-preflight.sql` | 步骤 0 的 12 项硬断言 + 基线 + 依赖索引清单 | 只读 | 上线第 1 步；回滚后再确认状态时也可用 |
| `scripts/ai-match-rollout-01-backfill-0160-ledger.sql` | 补 `0160` 账本一行（先校验函数体 md5） | 写 1 行 | 步骤 1 |
| `scripts/ai-match-rollout-02-scope-index-drift.sql` | **补上的保护**：索引内容 vs 函数当前输出的漂移探测 | 只读 | 步骤 2a；**必须早于步骤 3**；REINDEX 后再跑一次 |
| `scripts/ai-match-rollout-02-reindex-scope-indexes.sql` | 逐条 `REINDEX INDEX CONCURRENTLY` + `analyze` + 残索引检查 | 重建索引 | 步骤 2b（仅当 2a 失败或团队要求无条件重建） |
| `scripts/ai-match-rollout-05-register-ledger.sql` | 登记 `0189`/`0192` 账本（先断言对象到位） | 写 2 行 | 步骤 5b（用 psql 执行迁移时**必须**） |
| `scripts/ai-match-rollout-06-compare-v7-v8.sql` | v7 vs v8 只读对比（240/1200 × MKT/SDE，含方向纯度断言与 50 ms 阈值） | 只读 | 步骤 6；切 `route.ts` 前再跑一次 |
| `scripts/ai-match-rollout-07-rollback-check.sql` | 回滚后 6 项核对（含「账本 key 必须删掉」） | 只读 | 步骤 7 |
| `scripts/verify-ai-match-retrieval-v8-index.sql`（已有，未改） | §1–§8 上线验证 | 只读 | 步骤 5 |
| `supabase/migrations/0189_…sql`、`0192_…sql`、两个 `rollback_…sql`（已有，未改内容） | 被应用的对象本身 | DDL | 步骤 3/4/7 |

**没有修改**任何既有脚本/迁移的 SQL 内容（`0189`/`0192`/两个 rollback/验证脚本原样）；`0192` 与 `rollback_0192` 只是**重命名**（原 `0191_…`），见决策点 3。

---

## 附录 D · 与本卡简报的偏差、以及仍待确认的事

1. **账本数字已变**：简报写「148 行 / max=0190」，实测是 **149 行 / max=`0191_jobs_v3_city.sql`**（且 `0190`、`0191_jobs_v3_city` 均已应用）。`0189_…sql` 文件头写的「生产账本停在 0167，0168–0188 未应用」也已过期。→ 本手册不写死行数，步骤 0 现场记录基线；**严禁用范围跑迁移**。
2. **依赖索引是 5 条不是 6 条**：第 6 条是 `0189` 要新建的 `market_direction`。`0157` 时代的 5 条都在生产且 valid。
3. **生产索引当前不过期**：漂移探测 `us` / `canada` 两档 `drift=0`（22.8 s）。因此步骤 2b 在生产当前状态下可判 N/A；这与简报「步骤 2 必须 REINDEX」不同，属于**实测修正**——探测代码与执行路径都已就绪，需要时一条命令即可。
4. **`0192` 改名（原 `0191` 数字前缀冲突）**：本卡迁移已由 `0191_…`（AI-match v8 scope 修复）改名为 `0192_ai_match_…`（回滚脚本同步为 `rollback_0192_…`），冲突消除；生产已应用的 `0191_jobs_v3_city.sql` 一个字未动。细节见决策点 3。
5. **验证脚本的既有缺口未改代码**：`verify-ai-match-retrieval-v8-index.sql` 不检查索引内容新鲜度（附录 B 实证）。按本卡约束**没有修改它**，而是新增 `02-scope-index-drift.sql` 作为独立门槛；是否把该断言并入 §2，建议另开卡决定（需要同时更新 `§2` 的注释与 README）。
6. **`verify` §5 是「展示」不是「断言」**：只有文字说「Expected: rows_in_direction = rows_returned」，脚本里没有 `raise exception`。本手册的步骤 6 用 `06-compare-v7-v8.sql` 把它变成硬断言。
7. **演练环境的偏差**：scratch 库只还原了 `public` schema + `jobs_v3`/账本数据，`auth` 用最小 stub；生产是完整 Supabase schema。该偏差不影响本手册涉及的对象（`jobs_v3`、v7/v8、scope 函数、账本表）。
8. **生产 REINDEX 未实测**：2–5 min 是推算（依据见 §12）。上线窗口按上限预留。
9. **`0189` 的索引段会 `analyze public.jobs_v3`**：15 GB 表上这一步本身要 5–15 s，属于 `0189` 的既有行为，不在本手册控制范围内。
10. **本地 dev 实例的现状**（55434）：已应用 `0189`+`0192`、账本 max 仍是 `0167`（同样是「函数体/对象在、账本没记」的模式）。不要拿它当「上线前」环境复演；要么用本文附录 A 的方式建 scratch 库，要么先按步骤 7 回滚。
