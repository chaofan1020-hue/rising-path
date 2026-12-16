# AI 选岗召回修复方案（R-1b-prep）

> 状态：**只写方案与迁移文件，未执行任何生产 DDL/DML**。本文所有生产数字来自 2026-12-14 对
> `supabase.liorvix.com`（自托管，`public.jobs_v3`）的只读查询（`select` / `pg_get_functiondef`），
> 没有写操作、没有建索引、没有应用迁移。
>
> 对应任务卡：`docs/MASTER-PLAN.md` §Phase 3B **R-1b**（① 开窗单位 ② 0160 scope ③ score 不进池）。
> 根因依据：`docs/ai-match-retrieval-gap.md`（R-0.5）§5、§8。
>
> 交付物：
> - `supabase/migrations/0189_ai_match_retrieval_v8.sql`
> - `supabase/migrations/rollback_0189_ai_match_retrieval_v8.sql`
> - `scripts/verify-ai-match-retrieval-v8-index.sql`
> - 本文（§1 导出方案 / §2 改动说明 / §3 回滚 / §4 验证清单）

---

## 0. 结论先行

| 问题 | 结论 |
| --- | --- |
| 仓库里有没有生产访问路径？ | **有，已实测可用**。见 §1.1：SSH `ubuntu@43.172.117.125` + 仓库外密钥 → `sudo docker exec liorvix-supabase-db psql`；另有 PostgREST 只读代理（5439）与 `.env.local` 的 `SUPABASE_DB_URL`（需 SSH 隧道）。 |
| 目标库现状与简报一致吗？ | 一致，但**补到了三条关键差异**：① `0160` 在生产**未应用**（scope 函数仍是旧版）；② 生产迁移账本停在 **0167**，`0168–0188` 未应用；③ `jobs_v3` 里**没有** `(scope, direction, created_at)` 索引 → `0189` 要补的正是缺的那条。**（2026-12-14 晚复核：① 已被推翻——函数体**已是** 0160 新版，只是账本没记；② 账本已到 0190。证据与结论见 §7 第 6 条。§0–§4 的原始表述保留不动，仅此标注。）** |
| R-0.5 的 A 机制在新库还成立吗？ | **逐条成立**，且数值更极端：最新 1200 条 US 岗位只覆盖 **2.6 天**，其中 Finance 667 / SDE 305 / **MKT 21**；MKT 画像在 240 条候选池里最多只能看到 21 条本方向岗位。 |
| 三处改动能对上 A 机制吗？ | 能，逐条映射见 §2.4。预期收益引用 R-0.5 §5.1 反事实表。 |
| 本次做了什么验证？ | 在**隔离 scratch 库**（`127.0.0.1:55433` 测试栈上新建 `v8_verify`，用完即弃）灌入 16.6 万条合成岗位，`0160` → `0167` → `0189` → 验证脚本 → 回滚 → 重放全部通过。未碰生产、未碰 5439 代理。 |

---

## 1. 生产 → 本地：导出方案

### 1.1 已确认的访问路径（仓库内实证，非猜测）

| 路径 | 证据（文件:行） | 能拿到什么 | 是否需要额外凭据 |
| --- | --- | --- | --- |
| **SSH + 容器内 psql**（推荐） | `.deploy.env`（`PROD_HOST`/`PROD_SSH_KEY`）、`docs/deployment.md:247-248`、`scripts/collector-remote.mjs:4-10`、`scripts/jobs-v3-cutover-precheck.sh:13` | 函数定义、表结构、索引、行数、任意只读 SQL、`pg_dump` | 只需仓库外的私钥文件（本机已存在，见下） |
| **PostgREST 只读代理** | `.env.local`（`SUPABASE_URL=http://127.0.0.1:5439`、`UPSTREAM_SUPABASE_URL=https://supabase.liorvix.com`）、`scripts/dev-supabase-proxy.mjs`、`docs/local-dev.md:15-17` | OpenAPI 列清单（`GET /rest/v1/`）、行数（`Prefer: count=exact`）、分页样本、只读 RPC（仅 `get_/list_/search_/find_` 前缀） | 无需新凭据；但**拿不到函数定义与索引定义** |
| **SSH 隧道 + 直连 5432** | `.env.local` 的 `SUPABASE_DB_URL=postgresql://supabase_admin:***@127.0.0.1:5432/postgres`；生产 db 只绑 `127.0.0.1:5432`（`deploy/supabase/README.md:39`） | 同 SSH 路径，但本地任意客户端可连（pgAdmin/DBeaver/tsx 脚本） | 私钥 + 服务器上的 `supabase_admin` 口令 |

本机实测（2026-12-14）：

```
ssh -i D:\liorvix-archive-20261119\secrets\正式发布服务器密钥.pem \
    -o BatchMode=yes ubuntu@43.172.117.125 'echo CONNECTED'
# → CONNECTED
```

密钥路径与 `.deploy.env` 一致；`docker` 需要 `sudo -n`（`ubuntu` 用户不在 docker 组），与
`scripts/jobs-v3-*-*.sh` 里 `sudo -n docker exec` 的写法一致。

### 1.2 服务器端命令块（可直接复制粘贴）

> 全部只读。把下面四段分别粘到服务器 shell（SSH 登录后）执行，产物写到 `/tmp/ai-match-export/`。
> 建议先 `mkdir -p /tmp/ai-match-export`。

**S0 · 体检（容器名 / 版本 / 表 / 账本）**

```bash
sudo -n docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -i supabase-db

sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At -F '|' -c "
select 'jobs_v3_rows', count(*),
       count(*) filter (where is_active) as active,
       count(*) filter (where is_active and is_closed is not true
                        and display_status in ('listed','enriched')) as live,
       max(created_at) as newest
  from public.jobs_v3;
select 'market', coalesce(public.ai_match_region_scope(region::text),'<null>'), count(*)
  from public.jobs_v3
 where is_active and is_closed is not true and display_status in ('listed','enriched')
 group by 2 order by 3 desc;
select 'ledger_max', max(migration_key) from public.liorvix_migration_history;
select 'size', pg_size_pretty(pg_total_relation_size('public.jobs_v3'));
"
```

**S1 · 函数定义（线上实际定义，不要用仓库文件代替）**

```bash
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At \
  -c "select pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure);" \
  > /tmp/ai-match-export/fn_ai_match_region_scope.sql

sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At \
  -c "select pg_get_functiondef('public.job_region_matches_target(text)'::regprocedure);" \
  > /tmp/ai-match-export/fn_job_region_matches_target.sql

sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At \
  -c "select pg_get_functiondef('public.search_ai_match_candidates_v7(text[],text[],text[],integer)'::regprocedure);" \
  > /tmp/ai-match-export/fn_search_ai_match_candidates_v7.sql

# 判断线上 scope 是不是 0160 之后的新版：有 US 州码就是新版
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At -c "
select case when position('ak|ct|dc' in lower(pg_get_functiondef(
         'public.ai_match_region_scope(text)'::regprocedure))) > 0
            then 'scope=0160_new' else 'scope=pre_0160_OLD' end;"
```

**S2 · 表结构 + 索引 + 行数**

```bash
# 整表 DDL（列、约束、索引、触发器、注释）；--schema-only 不含数据
sudo -n docker exec -i liorvix-supabase-db pg_dump \
  -U postgres -d postgres --schema-only --table=public.jobs_v3 \
  > /tmp/ai-match-export/jobs_v3_schema.sql

# 索引清单（人读版，确认没有 (scope,direction,created_at)）
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At \
  -c "select indexdef from pg_indexes where schemaname='public' and tablename='jobs_v3' order by 1;" \
  > /tmp/ai-match-export/jobs_v3_indexes.txt

# 列清单（含类型）
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At -F '|' -c "
select column_name, data_type, is_nullable, column_default
  from information_schema.columns
 where table_schema='public' and table_name='jobs_v3' order by ordinal_position;" \
  > /tmp/ai-match-export/jobs_v3_columns.txt

# 迁移应用情况（确认 0160 / 0168+ 是否已应用）
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -At \
  -c "select migration_key from public.liorvix_migration_history order by 1;" \
  > /tmp/ai-match-export/migration_history.txt
```

> `jobs_v3_schema.sql` 是给评审/审计与灾备比对用的，**不是**本地 dry-run 的建库来源
> （直接恢复会遇到触发器函数的依赖顺序问题）。本地副本库用 §1.3 的 `template postgres`
> 复制测试栈 schema —— 那份 schema 已经由仓库迁移生成，触发器与索引都是真实形态。

**S3 · 四市场分层样本（US / UK / SG / CN，按 direction 分层，每市场 ≤ 400/方向）**

先落 SQL，再执行（`\copy` 是 psql 客户端命令，必须走 `-f -` 从 stdin 读，不能塞进 `-c`）：

```bash
cat > /tmp/ai-match-export/export_samples.sql <<'SQL'
\copy (
  with base as (
    select j.id, j.title, j.company, j.region, j.direction, j.job_type,
           j.experience_min_years, j.is_closed, j.display_status, j.is_active,
           j.created_at,
           left(coalesce(j.description, ''), 2000) as description,
           case
             when public.ai_match_region_scope(j.region::text) = 'us'        then 'us'
             when public.ai_match_region_scope(j.region::text) = 'uk'        then 'uk'
             when public.ai_match_region_scope(j.region::text) = 'singapore' then 'sg'
             when j.region ~* '(china|shanghai|beijing|shenzhen|hangzhou|guangzhou|中国|上海|北京|深圳|杭州|广州)'
                                                                             then 'cn'
           end as market
      from public.jobs_v3 j
     where j.is_active
       and j.is_closed is not true
       and j.display_status in ('listed', 'enriched')
  ),
  picked as (
    select b.*,
           row_number() over (
             partition by b.market, coalesce(b.direction, '<null>')
             order by b.created_at desc, b.id desc
           ) as rn
      from base b
     where b.market is not null
  )
  select market, id, title, company, region, direction, job_type,
         experience_min_years, description, is_closed, display_status,
         is_active, created_at
    from picked
   where rn <= 400
   order by market, direction, created_at desc
) to stdout with (format csv, header true)
SQL

sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X \
  -v ON_ERROR_STOP=1 -f - < /tmp/ai-match-export/export_samples.sql \
  > /tmp/ai-match-export/ai_match_samples.csv

# 抽样自检：每市场 / 每方向的行数
wc -l /tmp/ai-match-export/ai_match_samples.csv
head -2 /tmp/ai-match-export/ai_match_samples.csv
# 每市场/每方向的实际条数在本地导入后核（§1.3 第 5 步），不在服务器上二次扫表。
```

> 口径说明：
> - **分层单位是 `(market, direction)`**，每格取最新 400 条 → US/UK/SG 通常各 3,000–5,000 条
>   （US 实测 11 个方向 → 最多 4,400）。CN 没有 `region_scope`（RPC 的 scope 集合里没有国内），
>   所以 CN 用 `region` 正则识别；若某市场总量不足 3,000 条，导出全部并在交付说明里写明实际条数
>   （不造数、不重复计数）。
> - 必带字段：`region`、`created_at`、`is_active`、`direction`、`job_type`、
>   `experience_min_years`、`title`、`company`、`description`（截断 2000 字符）、
>   `is_closed`、`display_status`（`jobs_v3` 上两者都存在，见 §0 实测）。
> - 只要 `is_active and is_closed is not true and display_status in ('listed','enriched')`，
>   与 RPC 的硬条件一致；这样样本能直接喂 R-1a 的评测与 v8 dry-run。
> - 需要 `requirements` 时在 select 里加 `left(coalesce(j.requirements,''),2000)`（同样 2000 截断）。

**S4 · 打包 + 校验**

```bash
cd /tmp/ai-match-export && sha256sum * | tee SHA256SUMS
ls -lh /tmp/ai-match-export
```

### 1.3 本地命令块（PowerShell，可直接粘贴）

> 前置：本地测试栈在跑（`pnpm test:env up`，DB=`127.0.0.1:55433`）。它的 schema 已经是仓库最新
> （`liorvix_migration_history` max = `0188`，含 `jobs_v3` 与全部触发器），所以**不要**用生产
> schema dump 建库 —— 直接 `template postgres` 复制一份副本库，既隔离又不破坏测试库。
> `.env.local` 的 5439 是**生产只读代理**，任何 `\copy … from` / `insert` 都不许指向它。

```powershell
$key   = 'D:\liorvix-archive-20261119\secrets\正式发布服务器密钥.pem'
$prod  = 'ubuntu@43.172.117.125'
$out   = 'D:\UserFiles\Desktop\rising path项目\tmp\ai-match-export'
$psql  = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
$env:PGPASSWORD = '<本地测试栈 postgres 口令，见 deploy/supabase-test/.env 的 POSTGRES_PASSWORD>'
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 1) 取回服务器端产物（文件是 ubuntu 用户写的，不需要 sudo）
scp -i $key "${prod}:/tmp/ai-match-export/*" $out/

# 2) 副本库：测试栈 schema 的完整拷贝（模板复制要求没有活动连接）
& $psql -h 127.0.0.1 -p 55433 -U postgres -d postgres -X `
  -c 'drop database if exists ai_match_dryrun with (force)'
& $psql -h 127.0.0.1 -p 55433 -U postgres -d postgres -X `
  -c 'create database ai_match_dryrun template postgres'

# 3) 样本表（列顺序必须与 CSV 完全一致：\copy 是位置映射）
$ddl = @'
create table if not exists public.ai_match_samples (
  market text,
  id integer primary key,
  title text,
  company text,
  region text,
  direction text,
  job_type text,
  experience_min_years numeric,
  description text,
  is_closed boolean,
  display_status text,
  is_active boolean,
  created_at timestamptz
);
'@
$ddl | Set-Content -Encoding utf8 "$out\create_samples.sql"
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X -v ON_ERROR_STOP=1 `
  -f "$out\create_samples.sql"
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X -v ON_ERROR_STOP=1 `
  -c "\copy public.ai_match_samples from '$out\ai_match_samples.csv' with (format csv, header true)"

# 4) 样本灌进 jobs_v3 本体（显式列名；ai_match_search 由 jobs_v3_sync_search 触发器补齐）
$ins = @'
insert into public.jobs_v3
  (id, title, company, region, direction, job_type, experience_min_years,
   description, is_closed, display_status, is_active, created_at)
select id, title, company, region, direction, job_type, experience_min_years,
       description, is_closed, display_status, is_active, created_at
  from public.ai_match_samples
on conflict (id) do nothing;
'@
$ins | Set-Content -Encoding utf8 "$out\load_samples.sql"
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X -v ON_ERROR_STOP=1 `
  -f "$out\load_samples.sql"

# 5) 校验：每市场条数 + jobs_v3 行数
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X `
  -c "select market, count(*) from public.ai_match_samples group by 1 order by 1;" `
  -c "select count(*) as jobs_v3_rows from public.jobs_v3;" `
  -c "select count(*) as missing_search from public.jobs_v3 where ai_match_search is null or ai_match_search = '';"

# 6) 应用 0189 并跑验证（这是 R-1b 上线前最接近生产的一次演练）
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X -v ON_ERROR_STOP=1 `
  -f 'supabase\migrations\0189_ai_match_retrieval_v8.sql'
& $psql -h 127.0.0.1 -p 55433 -U postgres -d ai_match_dryrun -X -v ON_ERROR_STOP=1 `
  -f 'scripts\verify-ai-match-retrieval-v8-index.sql'
```

> 说明：
> - 第 4 步的 `insert … select` 会触发 `jobs_v3` 的 7 个业务触发器（派生列、tsvector、
>   scope 回写 `job_ai_match_scopes`）。样本只有 1.5 万行量级，无需关触发器；`public.jobs`
>   在生产与本地都已被 0164/0165 移除，反向 shadow 不会写回旧表。
> - 如果 `create database … template postgres` 报「有活动连接」：先断掉连到 `postgres` 的客户端，
>   或改用 `pg_dump -Fc postgres | pg_restore -d ai_match_dryrun`。
> - 副本库只用于 dry-run，验证完 `drop database ai_match_dryrun with (force)` 即可。
> - 若要做 **R-1a 的离线评测**，只需要 `ai_match_samples`（第 2–3 步），不必灌 `jobs_v3`。

### 1.4 如果 SSH 路径不可用：需要用户提供什么

本次**不需要**用户补凭据（路径已通）。若将来换机/换钥，最小清单是：

1. **只读数据库连接**（任选其一）：
   - `postgresql://<user>:<pw>@<host>:5432/postgres` 的 **只读角色**，且允许 `pg_get_functiondef`、
     `pg_dump --schema-only`、`COPY (SELECT ...) TO STDOUT`；
   - 或一台能 SSH 的跳板机 + 容器内 `psql` 的执行权限。
2. **确认目标库**（`https://supabase.liorvix.com` 的 `jobs_v3`），避免再次误连已停用的
   `weqvdtdjdzmqflhwobec`（`.env.production.local`，`jobs` 表 230k、停更 21 天）。
3. **角色要求**：导出 `public` 用 `postgres` 即可；若还要导 `auth/storage` 元数据才需要
   `supabase_admin`（`deploy/supabase/README.md:182`）。
4. 明确 `0160` 是否允许在目标库应用（本方案假设**由 R-1b 主任务**单独批准并执行）。

只有 PostgREST 代理（5439）可用时的降级方案：`GET /rest/v1/` 拿列清单、`Prefer: count=exact`
拿行数、`limit/offset` 分页拿样本；**函数定义、索引定义、`pg_dump` 拿不到** —— 这三项只能由
用户按 §1.2 的 S1/S2 命令块在服务器上执行后贴回。

### 1.5 安全边界

- 所有 SQL 只读；样本导出用 `\copy (select …) to stdout`，不建临时表、不 `update`。
- 全程 `-v ON_ERROR_STOP=1`，`statement_timeout` 由会话默认值兜底；导出窗口选业务低峰。
- 不把 service role key / 数据库口令写进任何文件；`SUPABASE_DB_URL` 走 tunnel 时只在本机环境变量。
- 样本落本地 `ai_match_dryrun`（55433 测试栈）；**禁止**把样本灌回 5439（那是生产只读代理）。

---

## 2. 三处改动（迁移 `0189_ai_match_retrieval_v8.sql`）

### 2.1 改动 ①：开窗单位从「全市场最新 N」改为「该方向最新 N」

**改法**：把 `p_directions` 展开成一个关系（`direction_source`），每个 `LATERAL` 分支只比对一个值
（`v.direction = ds.dir`），窗口 = `per_branch_quota`（默认 `p_limit / scopes / directions`，单分支时
就是 `p_limit` 本身）。

**为什么不是 `direction = any(array)`**：0139 §16–18 记录过「窄方向凑不满 LIMIT」，它的解法是删过滤；
正确解法是补索引。但有一个实现细节必须写死：**PostgreSQL 17 不会把 `ScalarArrayOpExpr` 转成
pathkey**，写成 `direction = any(p_directions)` 时，即使有完全匹配的索引，计划里仍会多出一个
`Sort`，并且要读完整组匹配行（本地实测：480 行的窗口读了 30,000 行、8.5 ms；改成单值等值后
480 行、92 buffers、0.19 ms）。所以 v8 用「方向关系 × LATERAL」展开，而不是把数组塞进等值条件。

**配额与兜底**：`per_scope_quota = p_limit / scopes`、`per_branch_quota = per_scope / directions`；
每个分支最多扫 2×配额（单分支时只扫 1×），`fill_rank` 先放各分支前配额，再用其它分支的旧行填满空位，
保证 Legal（US 只有 3,538 条）这种窄方向不会把整次请求拖成空结果。

### 2.2 改动 ③：`score` 不再决定「是否进池」

**改法**：池的成员**只由 recency 决定**（`row_number()` 按 `(scope, direction)` 分区、
`created_at desc, id desc` 排序，`recency_rank <= quota`）；`ts_rank_cd` 只出现在最终投影与
输出排序里（`order by lexical_score desc, created_at desc`），不参与 `WHERE`。

**为什么**：R-0.5 §4 实测 P1 的 240 条池里 **125 条关键词分 = 0**、P5 是 **226/240**，池的边界其实是
「0 分组里的 recency 截断」——等于用关键词覆盖率筛池。反事实也证明关键词选池更差：见 §2.4 表格的
「方向过滤 + 1200 窗 + 关键词选 240」一行（P1 5/30、P5 11/30，均劣于纯 recency 的 10/30、29/30）。

### 2.3 改动 ②（配套）：索引 + `IMMUTABLE` 判断

**索引**（`0189` 第 2 段，`CONCURRENTLY`，事务外执行）：

```sql
create index concurrently if not exists jobs_v3_active_market_direction_idx
  on public.jobs_v3 (
    public.ai_match_region_scope(region::text),   -- 前缀 = scope 等值
    direction,                                    -- 第二段 = 分支的等值条件
    created_at desc, id desc                      -- 与分支 ORDER BY 完全一致
  )
  where is_active;                                -- 与分支的 is_active = true 对齐
```

另加一条 `jobs_v3_active_direction_created_idx (direction, created_at desc, id desc) where is_active`，
覆盖「有方向、无 region scope」的调用（`regionScopes` 为空时，老的 `jobs_v3_direction_active_idx`
只能过滤不能保证顺序，会多一次 Sort）。

**`ai_match_region_scope` 是不是 `IMMUTABLE`？——是，可以建表达式索引。依据与风险：**

| 证据 | 内容 |
| --- | --- |
| 声明 | `0041_ai_match_region_scope_and_constraint.sql:20` 与 `0160_job_region_scope_state_codes.sql:33` 都是 `language sql immutable parallel safe`；`0189` 的前置 `DO` 块会在**不是** `i` 时直接 `raise exception`。 |
| 线上先例 | 生产 `jobs_v3` 上已有 **5 条**基于 `ai_match_region_scope(...)` 的表达式索引（`jobs_v3_active_market_created_idx`、`…_market_feed`、`…_market_type_feed`、`…_region_group_created`、`…_region_group_feed`，见 `0157`）。`public.jobs` 已被 `0164`/`0165` 移除，`0041` 那条索引随表一起消失，所以新索引必须建在 `jobs_v3` 上。这是既有做法，不是新赌注。 |
| 函数纯度 | 函数体只对入参做 `lower/translate/regex`，不读表、不读 GUC、不依赖时区（`immutable` 的语义成立）。 |

**真正的风险不是「能不能建」，而是「建完会不会静默失真」**：PostgreSQL 不会因为函数体变化而重建
表达式索引。`0160` 改写了函数体；任何在 `0160` 之前建好的 scope 表达式索引都会保留**旧值**，
`REINDEX` 之前索引扫描会漏行。因此 `0189` 的注释把顺序写成硬约束：

1. 先应用 `0160` + `jobs-region-backfill.sql`（回填 `matches_target_region`/scope）；
2. 再 `REINDEX` 所有依赖 `ai_match_region_scope` 的索引（先查：`select indexrelid::regclass,
   pg_get_indexdef(indexrelid) from pg_index where pg_get_indexdef(indexrelid) ilike
   '%ai_match_region_scope%';`）；
3. 最后建 `0189` 的两条新索引（它们的表达式自然就是新函数体）。

`0189` 的前置检查会在函数体还是旧版时 `raise warning`（不阻断，因为 scratch 库也要能只跑 0189）。

**替代方案（若团队不接受 REINDEX 纪律）**：

| 方案 | 做法 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. 存列 + 触发器 | 加 `region_scope text`，`insert/update of region` 时写值，索引建在普通列上 | 多一列 + 回填 71 万行 + 一个触发器；索引永不「失真」 | 最稳，但本次不选：`jobs_v3` 已经 15 GB、TOAST 占 11 GB，加列会再写一遍表 |
| B. 生成列 `generated always as (ai_match_region_scope(region)) stored` | 与表达式索引同样依赖 `IMMUTABLE` | 仍要重写整表；函数一变仍需重建 | 不比 A 好 |
| C. 维持表达式索引 + REINDEX 纪律（**本次选择**） | 迁移注释 + 验证脚本 §2 都会列出依赖索引 | 每次改 scope 函数都要 REINDEX 3 组索引（生产 71 万行，估计各 30–90 s，`CONCURRENTLY` 可在线） | 与仓库现状一致，改动最小 |

### 2.4 预期收益：逐条对上 R-0.5 的 A 机制 ①②③

R-0.5 §2 把 23 条 A 类缺口拆成：**时间窗 20 条**（P1 3 / P5 17）、**scope 漏判 2 条**、**240 名额挤出 1 条**。
本文的改动与它们的对应关系：

| R-0.5 A 机制 | `0189` 的对应改动 | R-0.5 §5.1 反事实（同一份 gold、同一套排序） | 生产新库的同构证据 |
| --- | --- | --- | --- |
| **① 全市场最新 1200 的时间窗**（20/23 条） | §2.1 开窗改为「该方向最新 N」 | 现状（全方向 1200 → 240）：P1 **5/30**、P5 **4/30**；方向过滤后最新 240：P1 **10/30**、P5 **29/30**；方向过滤后最新 1200：P1 **24/30**、P5 **30/30** | 最新 1200 条 US 只覆盖 **2.6 天**（12-11 23:08Z → 12-14 05:17Z），其中 **Finance 667 / SDE 305 / MKT 21** —— MKT 画像在 240 池里最多只见 21 条本方向岗位，与 R-0.5 的 P5 机制完全同构 |
| **② `direction` 只排序不过滤**（P5 池 86% 噪声） | 同 ①：direction 变成开窗维度；`direction_rank` 这个排序字段随 v7 一起退役 | P5：窗口只有 33 条 MKT（< 240），剩余 207 个名额被跨方向填满 → `noise_rate` 70.8% 的直接来源 | 新库 MKT 占比 US 的 2.1%（5,913/288,109）；在 240 池里若不按方向开窗，本方向最多 21/240 ≈ 8.8% |
| **③ 240 名额由 recency + 关键词分决定** | §2.2：score 只做池内排序；池成员只看 recency | 「方向过滤 + 1200 窗 + 关键词选 240」：P1 **5/30**、P5 **11/30**（比纯 recency 更差） | P1 现役池内 125/240 分 = 0、P5 226/240 分 = 0（旧库）；新库 `ai_match_search` 567,662 行全部非空，机制不变 |
| **scope 旧版**（13,415 条 `City, ST` 不可见 + 62 条误判 `uk`） | **不在 `0189` 里**：这是 `0160` + 回填，R-1b 单独应用；`0189` 只负责让新 scope 函数与索引保持一致 | 应用 0160 后 US 库存 +18%，但**必须与 ① 同时上**，否则 1200 窗覆盖的时间会更短（R-0.5 §8 P0-2 已写明） | 生产 `scope` 函数**仍是旧版**（`position('ak|ct|dc')=0`，4,865 字节）；NULL scope 活跃岗 **227,425 / 567,646 = 40.1%** —— 旧库的 26,209/114,086 = 23.0%，新库更严重 |

**验收口径提醒**（与 MASTER-PLAN R-1b 一致）：

- P5 进池 ≥ 29/30、P1 ≥ 24/30 这两条目标对应的是**两个不同窗口**：P5 在 `p_limit=240` 就能到 29/30；
  P1 的 24/30 需要 `p_limit=1200`（「方向过滤后最新 1200」那一行）。
- `0189` 把 `p_limit` 上限从 300 提到 **1200**，但**不改调用方**：`route.ts` 仍传 240。
  因此上线 `0189` 后的**立即收益**是 P5 4→29/30、P1 5→10/30；要拿到 P1 24/30，必须在 R-1b 里
  显式把 `MATCH_RETRIEVAL_LIMIT` 提到 600–1200，并接受下游打分候选数变多（成本决策，见 §5）。
- P95 基线：R-0 的 35.8 ms 是离线脚本，不是线上 RPC；`0189` 的验收要自己测线上
  `search_ai_match_candidates_v7` 的 P95（部署前）和 `…_v8` 的 P95（部署后），目标「不劣化」。

---

## 3. 回滚

分三级，按「应用 → 函数 → 数据」顺序，**先应用后数据库**：

### 3.1 应用层（必须最先）

```ts
// src/app/api/ai/match/route.ts:717
client.rpc('search_ai_match_candidates_v8', { ... })   // ← 改回 'search_ai_match_candidates_v7'
```

改回并重新部署；离线评测脚本（`scripts/test-ai-match-recall.ts` 等）里如已切到 v8 同样回退。
**只回滚数据库不回滚应用**会让每个请求 404（PGRST202）。

### 3.2 数据库层

```bash
# 生产：通过 SSH 执行（只 drop v8 与两条新索引，v7 一行不动）
sudo -n docker exec -i liorvix-supabase-db psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
  -f - < supabase/migrations/rollback_0189_ai_match_retrieval_v8.sql
```

脚本行为：`DO` 块先断言 v7 存在（不存在就 `raise exception`，避免在错误状态上继续）→
`drop function if exists …_v8` → 事务外 `drop index concurrently` 两条新索引 → `notify pgrst`。
末尾附了 4 条只读校验（v8 已删、v7 仍在、索引为 0、v7 可调用）。

### 3.3 `0160` 的回滚

`0160` **不是** `0189` 的一部分，回滚它要单独执行 `0160` 文件末尾注释里的两份旧定义，然后：

```bash
reindex index concurrently public.jobs_v3_active_market_created_idx;
# 以及所有依赖 ai_match_region_scope 的索引（见 §2.3 的查询）
```

不做 REINDEX 会把「旧函数 + 新索引值」这种混合状态留在库里，比不回滚更危险。

### 3.4 不可回滚 / 要注意

- 索引删除是**可逆但费时**的（重建 71 万行约 1–3 分钟，`CONCURRENTLY` 不锁写）。
- `0189` 不写任何业务数据，没有数据需要恢复。
- 如果 `CREATE INDEX CONCURRENTLY` 中途被杀，会留下 `indisvalid = false` 的残索引，且
  `if not exists` 会当成已存在直接跳过 → 验证脚本 §1 的 `invalid_index_gate` 就是查这个；
  修复：`drop index concurrently <name>;` 再重跑 `0189` 第 2 段。

---

## 4. 验证清单

### 4.1 本地已完成（本次执行，scratch 库 `v8_verify`，用完即弃）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 0160 语法 | `psql -f 0160_…sql` | ✅ `CREATE FUNCTION ×2 / COMMIT` |
| 0167 语法（现役 v7） | `psql -f 0167_…sql` | ✅ |
| `0189` 语法 + 幂等 | `psql -f 0189_…sql` ×2 | ✅ 第二次全部 `if not exists` 空转，索引仍为 2 条 |
| 函数 / 索引存在 | 验证脚本 §1 | ✅ v8 存在、`provolatile=s`、`prosecdef=t`；两条索引 `is_valid=t` |
| `IMMUTABLE` 判断 | 验证脚本 §2 | ✅ `scope_is_immutable=t`；依赖索引被正确列出 |
| 计划形状 | 验证脚本 §3（`EXPLAIN (FORMAT JSON)` + 断言） | ✅ **PASS**：`Index Scan using jobs_v3_active_market_direction_idx`，无 `Seq Scan`、无 `Sort` |
| 窗口成本 | `EXPLAIN (ANALYZE, BUFFERS)` | 480 行 / 92 buffers / **0.19 ms**（`limit 480` 立即停止索引扫描） |
| 无 scope 路径 | 同上 | `Index Scan using jobs_v3_active_direction_created_idx`，480 行 / 125 buffers / 0.24 ms |
| v7 vs v8 池组成 | 验证脚本 §5 | 同一组 MKT/US 参数：**v7 = 96/240 是本方向，v8 = 240/240**；`p_limit=1200` 时 v8 = 1200/1200；SDE 组 v8 = 240/240 |
| 墙钟 | 同上（`\timing`） | v7 49 ms、v8 16 ms（16.6 万条合成库，仅作相对比较） |
| 回滚 | `psql -f rollback_0189…sql` | ✅ v8 删除、v7 保留、两条索引删除（`leftover_indexes=0`） |
| 回滚后再应用 | 重跑 `0189` | ✅ 索引回到 2 条 |

> 合成数据的分布是刻意按生产复刻的：US 55% Finance / 25% SDE / 8% MKT，其余 4 个市场按
> UK-London / SG / CN-Shanghai 铺开，`created_at` 按 id 递减 → 「最新 1200 条 US」里 Finance 占多数，
> 正是 R-0.5 描述的机制。

### 4.2 生产上线前必须跑（按顺序，任一步不过就停）

| # | 检查 | 命令 / 判据 |
| --- | --- | --- |
| 1 | 生产现状快照 | §1.2 S0：行数、market 分布、`max(migration_key)`、`scope=pre_0160` 还是 `0160_new` |
| 2 | 导出线上函数定义 | §1.2 S1 三个文件非空；`search_ai_match_candidates_v7` 里必须出现 `jobs_v3`（否则目标库不是 0167 状态） |
| 3 | 应用 `0160` + 回填 | 由 R-1b 主任务执行；完成后重跑 §1.2 S0，确认 `scope=0160_new` |
| 4 | `REINDEX` 所有 scope 表达式索引 | §2.3 的查询列出全部依赖索引，逐个 `reindex index concurrently` |
| 5 | 应用 `0189` | 只用 `psql -f`（或 `pnpm db:migrate:admin --only=0189…`），**不要**跑 `0168–0188` 积压；确认 `CREATE INDEX CONCURRENTLY` 完成且无 WARNING |
| 6 | 验证脚本 | `sudo -n docker exec -i liorvix-supabase-db psql … -f - < scripts/verify-ai-match-retrieval-v8-index.sql`：§1 ok、§3 PASS、§5 `v8 rows_in_direction = rows_returned` |
| 7 | 索引生效 | 验证脚本 §4：`Index Scan using jobs_v3_active_market_direction_idx`，`Buffers` 在百位数、`Execution Time` 个位数 ms；不得出现 `Seq Scan on jobs_v3` |
| 8 | 计划无 Sort | §3 断言已覆盖；若人工看 §4 输出，分支内不应有 `Sort`（窗口函数那层的小 Sort 是预期的，只在 ≤2,400 行上） |
| 9 | 应用层切换 | `route.ts` 改 v8 → 部署 → 冒烟：MKT/US 请求的 `direction` 全为 MKT、SDE/US 全为 SDE |
| 10 | P95 不劣化 | 部署前后各测 20 次 `search_ai_match_candidates_v7` / `v8`（同一组参数），P95 不高于部署前 1.2× |
| 11 | 回滚演练 | 在 staging（55433 或复制库）跑一遍 §3，确认 30 秒内可回到 v7 |

### 4.3 本地一键复现本次验证

```powershell
# 本机测试栈（55433）上的隔离演练；合成数据用完即弃
& $psql -h 127.0.0.1 -p 55433 -U postgres -d postgres -X -c 'create database v8_verify'
# 1) 0160 + 0167（现役 v7）→ 建 jobs/jobs_v3 stub + 按 US 55% Finance / 25% SDE / 8% MKT 灌 16.6 万行
# 2) 应用 0189            → 两条索引建好
# 3) -f scripts\verify-ai-match-retrieval-v8-index.sql   → §1 ok / §3 PASS / §5 组成正确
# 4) -f supabase\migrations\rollback_0189_ai_match_retrieval_v8.sql → v8 与索引消失、v7 保留
# 5) 重跑 0189（幂等）    → 索引回到 2 条
```

---

## 5. 真实数据验证（R-1b-local，2026-12-14 执行）

> 本节由 **R-1b-local** 追加：把生产 `jobs_v3` 的四市场真实子集拉到本地隔离实例，在同一份数据上跑 v7 与 v8。
> §1–§4 是方案与合成数据验证，未改动；生产侧只执行了 SELECT / `pg_dump --schema-only` / `COPY … TO STDOUT`。

### 5.1 本地实例与 schema 对齐

本地起了一套**与 test 栈隔离**的 `liorvix-dev`（`deploy/supabase-dev/`，project/容器/卷/网络全部独立）：

| 项 | 值 |
| --- | --- |
| 数据库 | `127.0.0.1:55434`（容器 `liorvix-dev-db`，`supabase/postgres:17.6.1.136`） |
| 网关 | `127.0.0.1:5441`（nginx，`/auth/v1`、`/rest/v1`、`/storage/v1`） |
| Mailpit | `127.0.0.1:8026` |
| 数据卷 | `liorvix-dev-db-data` / `liorvix-dev-storage-data` |

> **没有用 5439**：`.env.local` 的 5439 是生产只读代理专用（`docs/test-environment.md`、`scripts/test-env/test-env.mjs` 的
> `describeTarget()` 会直接拒绝 5439）。dev 实例沿用 test 栈的端口约定：网关 544x、数据库 554xx。

Schema 对齐方式：**不是**恢复生产 dump，而是用 `scripts/migrate-supabase.ts --from=0 --to=167` 重放仓库迁移，
使账本停在 **0167**（与生产一致），`0168–0188` 故意不应用。随后导入真实样本、按 §4.2 顺序应用 `0189`。

口径差异（都记下来，别当成 bug）：

1. **生产 scope 函数已经是 0160 新版**：2026-12-14 实测 `position('ak|ct|dc' in pg_get_functiondef(...)) > 0`，
   而简报里「`ai_match_region_scope` 是 0160 之前的旧版」已过时（有人先应用了 0160，账本仍停在 0167）。本地重放包含
   0160，两侧分类器一致，所以本次对比**不包含**「0160 带来的 US 库存 +18%」那部分收益。
2. **生产账本 0167，但触发器是 7 个**（含 `jobs_set_company_id`、`jobs_sync_country_code`），说明 0168–0188 里有对象
   被**账本外手工应用**过；本地 0167 只有 6 个触发器（缺 `jobs_set_company_id`，即 0184/0185）。少的是 `company_id`
   回填，不在 v7/v8 的检索路径上。
3. 本地 `0157` 的 scope 表达式索引是在**空表**上建的、又在 0160 之后才开始进数据，因此不存在「函数换了、索引值还是旧的」；
   生产应用 0160 之后仍然必须按 §2.3 逐个 `REINDEX`。
4. **（R-1b-0191 追加，2026-12-14 晚）** 上面「生产账本 0167」已经过时：生产 `liorvix_migration_history`
   当前 **148 行、最大 `0190_job_country_code_parenthetical_and_trailing_country.sql`**，但 `0160%` 仍 **0 条记录**。
   同时生产上 `search_ai_match_candidates_v8` **不存在**、`0189` 的两条索引也**不存在**（`jobs_v3_active_market_created_idx`
   与 `jobs_v3_direction_active_idx` 在，是 0157 的旧索引）。也就是说账本会「跳着记」——有人按文件手工应用过迁移，
   账本不能当作「某迁移有没有上」的判据，`pg_proc` / `pg_index` 才是。

### 5.2 生产只读导出

脚本：`scripts/export-ai-match-realdata.ps1`（SSH + `sudo -n docker exec liorvix-supabase-db psql`）与
`scripts/export-ai-match-realdata.sql`（按 `(market, direction)` 取最新 K 条，`COPY … TO STDOUT`）。

| 市场 | 条数 | 取数口径（每个方向最新 K 条） |
| --- | --- | --- |
| us | 4,900 | MKT 1,300 / SDE 1,300 / Finance 700 / 其余 8 方向各 200 |
| uk | 3,406 | Finance 1,300 / Quant 446 / Risk 660（库存不足 K）/ 其余各 125 |
| sg | 3,140 | 每方向 600（Data 465、ML/AI 377 等全部在内） |
| cn | 3,410 | 每方向 1,000（`cn` 没有 scope，按 `region` 正则识别） |
| **合计** | **14,856** | `description` / `requirements` 各截断 2,000 字符 |

K 不统一是刻意的：① v8 的 **方向窗口**要能在 `p_limit=1200` 时填满，MKT/SDE 各需 ≥1,200 条；② v7 的**全方向 1200 窗口**
要能与生产同构，所以 Finance ≥700、长尾 ≥200 —— 这样样本里「最新 1200 条 US」就是生产那 1200 条。实测本地窗口构成
Finance 668 / SDE 305 / Consulting 50 / ML-AI 44 / PM 38 / Data 38 / Risk 27 / **MKT 21** / Legal 5 / IBD 2 / Quant 2，
与生产（Finance 667 / SDE 305 / MKT 21，共 1,200，时间跨度 12-11 23:08Z → 12-14 05:47Z）同构。

**生产没被写**的证据：导出前 711,152 行（05:32Z）、导出后 711,159 行（05:53Z），+7 行全部是采集器新插入
（`created_at > 导出时刻` 的行数 = 6）；迁移账本仍 `0167`，`search_ai_match_candidates_v8` 仍不存在。全程
只有 `SELECT` / `pg_dump --schema-only` / `COPY … TO STDOUT`，产物 SHA256 与服务器端一致。

### 5.3 导入结果与 0189 验证

`scripts/load-ai-match-realdata.ps1`：staging 表 → `insert into public.jobs_v3`（本地 6 个触发器负责
`ai_match_search`、`matches_target_region`、`lane`、`job_ai_match_scopes`）→ `analyze`。

| 检查 | 结果 |
| --- | --- |
| `jobs_v3` 行数 | 14,856 |
| `ai_match_search` 为空 | **0**（触发器维护，不是生成列；`title + direction + requirements + description`） |
| `jobs_v3` region 回填不一致 | **0**（`set region = region` 重跑触发器；`0164/0165` 之后已无 `public.jobs`，脚本用 v3 等价写法） |
| `job_ai_match_scopes` | 11,511 行（CN 的子集没有 scope，符合预期） |
| 0189 两条索引 | `jobs_v3_active_market_direction_idx` 704 kB、`jobs_v3_active_direction_created_idx` 608 kB，`indisvalid = t` |
| v8 函数属性 | `provolatile = s`、`prosecdef = t`；`ai_match_region_scope` 仍 `IMMUTABLE` |
| `verify-ai-match-retrieval-v8-index.sql` | §1 ok、**§3 PASS**（`Index Scan using jobs_v3_active_market_direction_idx`，无 Seq Scan / Sort）、§5 组成正确 |

### 5.4 v7 vs v8（真实数据，gold = rule-seeded-v2）

gold 来源：`scripts/fixtures/ai-match-eval/gold-set.json`（`version=2`、`annotation=rule-seeded-v2`、
sha256 `648cb781fd875cd3fff5cfa10f34fbb048a7ac995fdcb7ea31a79d4c79a608d9`），只用 `gold` 数组。
（R-1a 在本次执行期间仍在改这个文件：更早的快照 `8bd46ed8…` 只差 p1 的 `689915→713416` 与 p5 的
`692778→705284`，命中数只差 p1 一条（10→11），结论不变；下面的数字绑定上面这个 sha。）
`p_terms` 传空数组：两个函数的池成员都不受关键词影响（v7 排序里 score 只在 `direction_rank` 之后、v8 只用 score 排池内顺序），
这样对比只反映 0189 的三处改动。耗时是 1 次预热后 3 次的中位数（14,856 行副本，仅作相对比较）。

| 参数组 | 函数 | 返回总行数 | **本方向行数** | 不同方向数 | gold 命中 | 中位耗时 |
| --- | --- | --- | --- | --- | --- | --- |
| ① MKT / us / 240 | v7 | 240 | **21** | 9 | 0/30 | 1.4 ms |
| ① MKT / us / 240 | **v8** | 240 | **240** | 1 | 29/30 | 30.2 ms |
| ② SDE / us / 240 | v7 | 240 | 240 | 1 | 0/30 | 1.0 ms |
| ② SDE / us / 240 | **v8** | 240 | 240 | 1 | 0/30 | 61.3 ms |
| ③ MKT / us / 1200 | v7 | **300**（v7 上限） | **32** | 9 | 1/30 | 1.3 ms |
| ③ MKT / us / 1200 | **v8** | **1,200** | **1,200** | 1 | 29/30 | 32.7 ms |
| ④ SDE / us / 1200 | v7 | **300**（v7 上限） | 300 | 1 | 1/30 | 1.1 ms |
| ④ SDE / us / 1200 | **v8** | **1,200** | **1,200** | 1 | 11/30 | 62.5 ms |

**结论：v8 解决了「MKT 只能看到 21 条」**。同一份真实数据、同一组参数：

- `MKT / us / 240`：v7 返回 240 条里只有 **21 条**是 MKT（其余 219 条是 Finance/SDE/Risk…共 9 个方向）；
  v8 返回 **240/240** 全是 MKT。
- `MKT / us / 1200`：v8 把候选池**填满 1,200 条本方向岗位**；v7 因函数内 `least(p_limit, 300)` 上限只返回 300 条，
  其中 MKT 仅 32 条。`SDE / us / 1200` 同样 1,200/1,200。
- `SDE / us / 240` 两版都是 240 条 SDE —— 因为 SDE 本身密集，v7 的全市场窗口里 SDE 占比就高；这一组不构成差异证据，
  真正的差异在 MKT 这类稀疏方向。

gold 命中要连口径一起读：

- **p5（MKT）**：30 条 gold 的 `recency_rank` 在 30–220，v8@240 就能全部覆盖；本地只导出了其中 **29** 条，
  第 30 条 `id=702950` 的 region 是 **"Greater Cincinnati"**，`ai_match_region_scope()` 返回 NULL（既没有州码也没有
  国家/城市白名单命中），它根本不会进 `us` 分支 —— 属于**分类器漏判（scope gap）**，不是检索漏召。所以 v8 的 29/30
  等于「分类器可见的 29 条全部命中」；v7@240 是 0/30、v7@300 是 1/30。
- **p1（SDE）**：30 条 gold 的 `recency_rank` 是 251–2669（gold 宇宙 6,000、评估窗口 1,200）。本地导出了其中
  **13** 条；按导出时刻重算，**11** 条落在 1,200 窗口内，另 2 条在 1,237/1,292。v8@1200 命中 11 条
  = **窗口内 11/11**；v8@240 命中 0 是正确行为（所有 gold 的 rank 都 > 240）。

### 5.5 部署阻塞项：scope 分支的实际计划不是索引有序（本次发现，需 0190）

`verify-ai-match-retrieval-v8-index.sql` §3/§4 的断言用的是**去掉空 scope 守卫**的等价查询，计划里两段条件都进了
`Index Cond`（0.4 ms）。但 v8 函数体里写的是：

```sql
and (ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)
```

`OR` 让 scope 等值条件**无法下推成索引条件**。在生产上只跑 `EXPLAIN`（不执行）看到的计划是：

```
Index Scan using jobs_v3_direction_active_idx on jobs_v3 v
  Index Cond: ((direction)::text = d.dir)
  Filter: (... AND ((s.scope IS NULL) OR (ai_match_region_scope((region)::text) = s.scope)))
-> Sort (Sort Key: v.created_at DESC, v.id DESC)
```

即：**把该 direction 的全部行扫完 → 排序 → 再取 240**，`LIMIT` 无法让索引扫描提前停止。本地副本上的量化：

| 调用 | 中位耗时 |
| --- | --- |
| v8 `SDE/us/240`（现状，带 OR 守卫） | **61.3 ms** |
| v7 `SDE/us/240` | 1.0 ms |
| v8 `SDE/us/240`（`p_region_scopes = '{}'`，走无 scope 分支） | 2.9 ms |
| 把 OR 守卫换成严格等值 `= ss.scope` 的同体函数（临时探针，已删除） | **1.4 ms（44×）** |

生产风险：本地 SDE 只有 3,025 行；生产仅 US 的 SDE 就 65,924 行（方向总数更多）。若生产也落到这个形状，`p_limit=240`
的调用会从毫秒级变成数百 ms 到秒级，§4.2 #10 的「P95 不劣化」会直接失败。**这条必须在应用层切 v8 之前修掉**。

本节的修复建议原写成「0190」，实际落地在 **0191**（`0190` 已被
`0190_job_country_code_parenthetical_and_trailing_country.sql` 占用）；随后因 `0191` 已被已上生产的
`0191_jobs_v3_city.sql` 占用，R-1b-rename（2026-12-14）把它改名为
`0192_ai_match_retrieval_v8_scope_index_fix.sql`（只改文件名与文本引用，SQL 未动；下文的 0192 即此文件）。
修法：按 `cardinality(scope_list)` 拆分支 ——
有 scope 时用严格等值 `= ss.scope`（走 `jobs_v3_active_market_direction_idx` 的 scope 前缀 / `…market_created_idx`），
无 scope 时用不带 scope 条件的窗口（走 `…active_direction_created_idx` / `…active_created_idx`）。
改完已重跑 §4.2 #7/#8/#10 的本地等价项，并给出修前/修后数字 —— 见 **§5.7**。

### 5.6 复现

```powershell
# 1) 起/复用本地 dev 实例（deploy/supabase-dev，DB 55434 / 网关 5441；幂等）
pwsh -File scripts/dev-ai-match.ps1

# 2) 只读导出（SSH 路径与 .deploy.env 一致；产物落 tmp/ai-match-realdata/export）
pwsh -File scripts/export-ai-match-realdata.ps1

# 3) 导入 + 应用 0189 + 跑验证脚本
pwsh -File scripts/load-ai-match-realdata.ps1 -ApplyV8

# 4) v7 vs v8 对比（含 gold）
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -f scripts/compare-ai-match-v7-v8.sql
```

dev 实例与导入的数据**保留**给后续任务用；test 栈（5440 / 55433）的容器未做任何改动。

### 5.7 修复落地：`0192`（scope 谓词进 Index Cond）+ 修前 / 修后（R-1b-0191，2026-12-14）

> 本节由 **R-1b-0191** 追加。§1–§4 与 §5.1–§5.6 的内容未改动；`0189` 与 `rollback_0189_…` 的历史内容也未改动 ——
> 修复是**新增**迁移 `supabase/migrations/0192_ai_match_retrieval_v8_scope_index_fix.sql`（+ 配套
> `rollback_0192_…sql`）。版本号最终用 0192 而不是 §5.5 里写的 0190：`0190` 已被
> `0190_job_country_code_parenthetical_and_trailing_country.sql` 占用，`0191` 已被已上生产的
> `0191_jobs_v3_city.sql` 占用（本卡原先叫 `0191_…`，R-1b-rename 后改名为 0192，SQL 文本未改）。

#### 5.7.1 改法：按 `cardinality(scope_list)` 拆成四个静态分支

`0189` 用 `(ss.scope is null or public.ai_match_region_scope(v.region::text) = ss.scope)` 让一条语句同时服务
「有 scope / 无 scope」两种调用，代价是 disjunction 不进索引条件。`0192` 改成四条**各自静态**的语句
（静态 SQL 才能让 plpgsql 缓存计划；动态 SQL 会每次重规划）：

| 分支 | 条件 | scope 谓词 | 期望索引 |
| --- | --- | --- | --- |
| A1 | 无方向 + 有 scope | 严格等值 `= ss.scope` | `jobs_v3_active_market_created_idx` |
| A2 | 无方向 + 无 scope | **没有** scope 谓词 | `jobs_v3_active_created_idx` |
| B1 | 有方向 + 有 scope | 严格等值 `= ss.scope` | `jobs_v3_active_market_direction_idx` |
| B2 | 有方向 + 无 scope | **没有** scope 谓词 | `jobs_v3_active_direction_created_idx` |

配额算术（`per_scope_quota` / `per_branch_quota` / 2× 读取窗 / `fill_rank`）、9 列输出、4 个入参、
`STABLE SECURITY DEFINER`、`p_limit ≤ 1200`、`order by lexical_score desc, created_at desc, id desc`
全部按 `0189` 原样保留 —— 四条分支只差 pool 的 `WHERE`（和 `ranked` 的 `PARTITION BY`）。

顺带一处防御性收紧：`p_region_scopes` / `p_directions` 里的 **NULL 元素**在分支判定前被丢弃。`0189` 里一个
NULL scope 元素会走「全放行」那一侧，等于把整市场都灌进来（实测见 §5.7.5）。
scope 值同时用 `distinct` 去重（`0189` 把原始数组直接 unnest 成 `scope_source`）：重复的 scope 值会开两次相同窗口、
把 per-scope 配额砍半，还可能让同一个岗位占掉两个结果名额。生产调用方传的是去重后的 scope
（`route.ts` → `configuredRegionScopeKeys()`），所以这条同样只影响退化输入。

#### 5.7.2 真实数据 4 组参数：修前 vs 修后（本地 `liorvix-dev`，14,856 行，gold = rule-seeded-v2）

耗时是 1 次预热 + 3 次的中位数（库内 `clock_timestamp()`，不含 psql 往返）；召回口径与 §5.4 完全一致。

| 参数组 | 函数 | 修前 `0189` 体 | **修后 `0192`** | 提速 | 返回行 / 本方向 | gold |
| --- | --- | --- | --- | --- | --- | --- |
| ① MKT / us / 240 | v8 | 29.98 ms | **0.88 ms** | **34×** | 240 / **240** | 29/30 |
| ② SDE / us / 240 | v8 | 60.56 ms | **0.88 ms** | **69×** | 240 / **240** | 0/30 |
| ③ MKT / us / 1200 | v8 | 32.49 ms | **2.97 ms** | **11×** | **1,200 / 1,200** | 29/30 |
| ④ SDE / us / 1200 | v8 | 63.84 ms | **2.65 ms** | **24×** | **1,200 / 1,200** | 11/30 |
| ①–④ 对照 | v7 | 1.41 / 0.95 / 1.40 / 1.21 ms | 未改动 | — | 21/240、300（上限）等 | 0/30、1/30 |

（同机另一轮复跑 `0192` 为 1.04 / 1.13 / 3.01 / 2.59 ms —— 与上表差在 shared buffers 有没有热、以及单次 0.1 ms 级噪声；
两轮结论一致：**v8 从 30–64 ms 回到 1–3 ms**。）

**召回完全没变**：240/240、1200/1200、MKT gold 29/30、SDE@1200 gold 11/30，与 §5.4 逐格相同；
v8 耗时回到个位数 ms，与 v7 同一量级（v8 多做的是窗口+配额+按 score 排池，1–3 ms 是合理代价）。

#### 5.7.3 计划形状：scope 进 Index Cond 了吗（本地 14,856 行，`EXPLAIN (ANALYZE, BUFFERS)`）

四条分支的真实形状（scope 值来自外层 `unnest`，是**参数**，不是可以被折叠掉的常量）：

| 分支 | 修前 `0189`（OR 守卫） | **修后 `0192`** |
| --- | --- | --- |
| B1 方向 + scope | 62.7 ms，`Sort`，`Index Cond: direction`，scope 落在 **Filter** | **0.16 ms**，`Index Cond: (ai_match_region_scope(region) = s.scope) AND (direction = d.dir)`，**无 Sort** |
| A1 scope、无方向 | **308.8 ms，`Seq Scan` + `Sort`** | **0.15 ms**，`Index Cond: ai_match_region_scope(region) = s.scope`（`jobs_v3_active_market_created_idx`），**无 Sort** |
| B2 方向、无 scope | 2.9 ms（§5.5 实测） | **0.13 ms**，`Index Cond: direction`（`…active_direction_created_idx`），无 Sort |
| A2 无方向无 scope | 与 A1 同构的 Seq Scan + Sort（未单独计时） | **0.34 ms**，`jobs_v3_active_created_idx` + `Incremental Sort`（只对已读的 244 行按 id 打破平手；**唯一**保留排序节点的分支，验证脚本 §7 已把它写成唯一豁免） |

结论直说：**修复后 `Index Cond` 里有 scope**（B1 是 scope + direction 同时在内，A1 是 scope 单独在内），
四条分支里没有一条扫全表，B1/A1/B2 连 `Sort` 都没有。

#### 5.7.4 验证脚本加强：让这类回归再也过不去

`scripts/verify-ai-match-retrieval-v8-index.sql` **保留原有 §1–§5 一字未动**（§3 那条不带 OR 的断言按简报要求保留），
新增三节：

- **§6 函数体文本断言**（读 `pg_get_functiondef`）：OR 守卫必须不存在；必须正好有 **2 处**严格等值
  `ai_match_region_scope(v.region::text) = ss.scope`（A1 + B1，多一处说明无 scope 分支又去过滤 scope 了，
  少一处说明某分支静默返回整个市场）；顺带钉住契约：4 入参 / 9 个 OUT 列 / `STABLE` + `SECURITY DEFINER` / 上限 1200。
  断言前会剥掉 `--` 注释——理由写在脚本注释里：`0192` 的注释**会提到**被删掉的守卫（"Equivalent to A1 with
  `ss.scope is null`"），不剥注释就会让好文档把自己的断言弄红。**§3 抓不到这类回归正是因为它只描述理想查询。**
- **§7 真实形状的计划断言**：四条分支各 `EXPLAIN (FORMAT JSON)`，递归 JSON 计划树后断言 —— 无 `Seq Scan`、
  `ai_match_region_scope` 只能出现在 `Index Cond`（出现 `Filter` 即 FAIL）、无 `Sort`（A2 的 `Incremental Sort` 是唯一豁免）、
  命中的索引与预期一致。
- **§8 证据段**：B1 / A1 的 `EXPLAIN (ANALYZE, BUFFERS)`，供人眼复核。

**断言真的抓得住**（回滚往返实测）：把 `rollback_0192_…sql` 跑一遍恢复 `0189` 体 →
验证脚本在 §6 立刻 `ERROR: FAIL: the OR scope guard is back …`（psql 退出码 3）→ 重跑 `0192` →
§3/§6/§7 全 PASS（退出码 0）；`0192` 连跑两次幂等。

#### 5.7.5 行为等价性：21 组参数逐行相同

把 `0189` 体在 dev 上以临时函数 `…_v8_pre0191_probe` 还原（用完即删），与 `0192` 在同一份数据上对比
**有序输出**（`id` + `lexical_score`，按函数契约的 `order by lexical_score desc, created_at desc, id desc` 取哈希）：

| 覆盖面 | 组数 | 结果 |
| --- | --- | --- |
| 无方向 × {无 scope, us, us+uk, us+uk+sg} × {24, 240, 1200} | 7 | 逐行一致 |
| 单/多方向 + 有 scope × {us, us+uk, sg} × {240, 1200}，含窄方向 Legal / Legal+IBD | 9 | 逐行一致 |
| 单方向 + 无 scope（SDE）× {240, 1200} | 2 | 逐行一致 |
| 多方向 + 无 scope（MKT+SDE、MKT+SDE+Data） | 2 | 逐行一致 |
| 边界：`p_limit=5000`（应被 1200 上限截断） | 1 | 逐行一致（都是 1,200） |
| **合计** | **21** | **21/21 一致** |

唯一有意的差异是 NULL 数组元素：`p_region_scopes = array[null, 'us']` 时 `0189` 返回 240 行里 **25 行不是 us**
（NULL 分支把其它市场也灌进来了），`0192` 返回 **0 行非 us**。生产调用方不会传 NULL
（`src/app/api/ai/match/route.ts:712` 走 `configuredRegionScopeKeys()`），这项收紧不影响线上行为。

#### 5.7.6 生产现状（本次只读实测，2026-12-14 晚）

| 项 | 值 |
| --- | --- |
| `search_ai_match_candidates_v8` | **不存在**（生产仍是 v7 现役；应用侧 `route.ts:717` 也仍调 v7） |
| `0189` 的两条索引 | **不存在**（只有 0157 的 `jobs_v3_active_market_created_idx`、`jobs_v3_direction_active_idx`） |
| 迁移账本 | 148 行，最大 `0190_…country.sql`；`0160%` **0 条** |
| scope 函数 | oid **4708184**、`pg_get_functiondef` **4,865 字节**、`provolatile=i`、`proparallel=s` → 见 §7 第 6 条 |

所以上线顺序仍是：`0160`（已在，但账本没记 → 不要重复应用，先补账本或明确记这一笔）→ `REINDEX` 依赖
`ai_match_region_scope` 的索引 → `0189`（建函数 + 两条索引）→ **`0192`**（修 scope 谓词）→ 验证脚本 → 应用层切 v8。

#### 5.7.7 复现

```powershell
# dev 实例已在跑（DB 55434 / 网关 5441，14,856 行真实岗位，已应用 0189）
# 1) 修前基线（0189 体）：跑一次对比，记录数字
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 -f scripts/compare-ai-match-v7-v8.sql

# 2) 应用修复
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 `
     -f supabase/migrations/0192_ai_match_retrieval_v8_scope_index_fix.sql

# 3) 修后对比 + 验证（§1 ok / §3 PASS / §5 组成 / §6 PASS / §7 四条分支全 PASS）
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 -f scripts/compare-ai-match-v7-v8.sql
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 -f scripts/verify-ai-match-retrieval-v8-index.sql

# 4) 回滚演练（可选）：跑完 §6 应变红，重跑 0192 恢复
psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 `
     -f supabase/migrations/rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql
```

## 6. 本任务没做 / 交给 R-1b 主任务

1. **`route.ts` 切 v8**（`src/app/api/ai/match/route.ts:717`，一行字符串）——本任务只写迁移，
   不改应用代码。
2. **`MATCH_RETRIEVAL_LIMIT` 240 → 600/1200 的决策**：这是 P1 从 10/30 走到 24/30 的唯一开关，
   但会让下游打分候选数 ×2.5–5，属于产品/成本决策，必须在 R-1b 里显式批准。
3. **应用 `0160` + `jobs-region-backfill.sql`**：仓库里已有，本任务只把它写进顺序约束。
4. **`0168–0188` 的积压**：生产账本停在 0167。`0189` 不依赖 0168–0188（它只依赖 `jobs_v3`、
   scope 函数、v7），但**应用顺序要在 R-1b 里决定**：要么先补 0168–0188，要么手工 `--only=0189`。
   本方案假定后者（最小变更），并在 §4.2 #5 写明。
5. **R-1a 的标注 v2 + 三段指标**重新跑基线；`0189` 上线后重跑 §2.4 的对照。
6. **不涉及**：`scripts/fixtures/ai-match-eval/*`、`docs/ai-match-eval-lite.md`、
   `docs/ai-match-retrieval-gap.md`、`./liorvix-web`（R-1a 正在改 / 硬约束）。

---

## 7. 假设与不确定（不猜）

1. **`0189` 选「新函数名 v8」而不是原地替换 v7**：理由是零停机 + 回滚最简（丢函数即可）。
   代价是应用必须显式切名；如果团队更希望「同名替换」，把 `0189` 里的函数名改成
   `search_ai_match_candidates_v7`、把回滚脚本改成恢复 `0167` 的函数体即可，索引与逻辑不变。
2. **`p_limit` 上限 1200** 是按反事实表「方向过滤后最新 1200」选的；如果下游无法接受 1200 条候选，
   保持 240 也能拿到 P5 29/30、P1 10/30，只是 P1 的验收目标要相应下调。
3. **样本条数**（每市场 3000–5000）取决于该市场实际库存与方向数；CN 在 `jobs_v3` 里没有 scope，
   只能按 `region` 正则识别，实际条数可能低于 3000 —— 交付时如实写实际条数，不补造。
4. **生产 `public.jobs` 已不存在**（实测 `to_regclass('public.jobs') = null`：`0164` 把表移进
   `archive` schema、`0165` drop 掉归档并删了 `public.jobs`；账本也停在 0167，说明两步都已应用）。
   `0189` 与验证脚本都不依赖它 —— 脚本已改成不硬转 `regclass`，这也是为什么样本可以直接灌
   `jobs_v3` 而不会被反向 shadow 写回旧表。
5. **`jobs_v3` 的 15 GB 里 TOAST 约 11 GB**：`0189` 的新索引只索引 `(scope, direction, created_at, id)`，
   不索引 `ai_match_search`/`description`，因此索引体积预计与现有
   `jobs_v3_active_market_created_idx` 同量级（数百 MB 以内），不会复制 0139 记录过的 TOAST 放大问题。
6. **`0160` 到底应用了没 —— 确定答案：函数体已更新，账本未记录（不是「没应用」）。**
   （§7 本条由 **R-1b-0191** 在 2026-12-14 晚用生产**只读**查询定案，取代上面 §0/§5.1 的两种冲突说法。
   用到的探针只有 `select pg_get_functiondef(...)`、`pg_proc`、`pg_index`、`liorvix_migration_history`。）

   | 证据（生产，只读） | 实测值 |
   | --- | --- |
   | `public.ai_match_region_scope(text)` 的 oid | **4708184** |
   | `pg_get_functiondef(...)` 长度 | **4,865 字节**（`provolatile=i`、`proparallel=s`、owner `postgres`） |
   | 函数体里的 US 州码分支 | 有：`v ~* ',\s*(ak\|ct\|dc\|fl\|hi\|ia\|ks\|ky\|…\|mp)([^a-z]\|$)'`，`position('ak\|ct\|dc')` = **1092** |
   | 与仓库 `0160_job_region_scope_state_codes.sql` 重放体的指纹 | **`md5(pg_get_functiondef)` 完全相同 = `17326fdc0bce089d41a3fe20d8f847b6`**（`job_region_matches_target` 也一致 = `355d04c34a6b3d8bb51c300ee625a00a`） |
   | 账本 `liorvix_migration_history` 里的 `0160%` 记录 | **0 条**（全库 148 行，最大 `0190_…country.sql`） |

   **结论：`0160` 的函数体已经应用到生产，但迁移账本里没有这一笔记录。**
   也就是说：任何只看账本判断版本的流程（`--from=0` 重放、`--only=` 补迁、把账本当版本号的巡检）
   都会误以为 `0160` 没上；判断 `0160` 是否生效必须用 `pg_get_functiondef` / 函数体指纹，不能用账本。

   **两个任务的结论为什么相反**：两条结论其实都测了「4,865 字节」这个同一个数字 —— 它就是 `0160` 函数体的大小。
   分歧出在州码探针的形态：生产函数体里的州码只以 `ak|ct|dc|…` 这种**管道交替**形式出现，
   实测 `position('''ak''' …)` = 0、`position('alabama' …)` = 0；用带引号或州全名的写法去探会得到「无州码」的假阴性，
   于是「4,865 + 无州码」被读成「旧版」。**R-1b-prep 的「旧版」判定是探针假阴性，不是另一个函数。**
   `0189` 文件里的前置 WARNING 用的正是 `position('ak|ct|dc')`，所以它不会误报。

   顺带两条与本节相关的状态更正（都是只读实测）：生产账本最大已到 **0190**（不再是 §0 写的 0167）；
   生产**没有** `search_ai_match_candidates_v8`、也**没有** `0189` 的两条新索引 —— 即 `0189`/`0192` 都还没上，
   上线时 `0160` 不需要重跑（函数体已在），但因为它改过函数体，
   **应用 `0160` 之前建好的 scope 表达式索引必须在同一窗口 `REINDEX`**（§2.3 的依赖查询）。
