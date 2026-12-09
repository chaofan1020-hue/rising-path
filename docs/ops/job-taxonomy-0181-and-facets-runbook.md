# D1-1 + P0-2 生产执行手册：`0181_job_taxonomy.sql` 落库与 `refresh_job_facets()` 恢复

> **审批门槛**：本手册涉及生产数据库 DDL 与回填写入，**执行任何 SSH / `psql` 写入操作前必须先获得发布批准**。本文档由本地治理验证后整理，**尚未对生产库执行任何写操作**。
> **生产环境参数**（沿用 [job-derived-columns-runbook.md](job-derived-columns-runbook.md) 与 [job-filter-0173-runbook.md](job-filter-0173-runbook.md)）：
> - 主机：`ubuntu@43.172.117.125`，密钥 `secrets\正式发布服务器密钥.pem`
> - 数据库容器：`liorvix-supabase-db`，`psql -U postgres -d postgres`
> - 注意：**禁止**在日常维护中使用本地 `.env.local` 直接对生产做 `--write`（`.env.local` 默认指向 `127.0.0.1:5439` 只读代理）。

---

## 一、本地 Dry-Run 实测记录（只读，未连接生产）

在本地工作区实测结果如下：

1. **迁移文件选定与语法顺序 dry-run（通过）**：
   ```powershell
   .\node_modules\.bin\tsx.cmd scripts/migrate-supabase.ts --only=0181_job_taxonomy.sql --dry-run
   # exit 0: 待处理：0181_job_taxonomy.sql

   .\node_modules\.bin\tsx.cmd scripts/migrate-supabase.ts --only=0182_direction_taxonomy.sql --dry-run
   # exit 0: 待处理：0182_direction_taxonomy.sql
   ```
   注：`migrate-supabase.ts` 读取 `SUPABASE_DB_URL`（本地 `.env.local` 指向 `postgresql://127.0.0.1:5432/postgres`），`--dry-run` 不建立 DB 连接。

2. **回填脚本 `--dry-run`（当前受限于本地只读代理未启动）**：
   ```powershell
   .\node_modules\.bin\tsx.cmd scripts/backfill-employment-kind.ts --dry-run
   # 输出：connect ECONNREFUSED 127.0.0.1:5439（exit 1）

   .\node_modules\.bin\tsx.cmd scripts/backfill-direction.ts --dry-run
   # 输出：fetch failed -> 127.0.0.1:5439（exit 1）
   ```
   若需在本机通过只读代理预览待回填行数，需按 [../local-dev.md](../local-dev.md) 先启动 `127.0.0.1:5439` 只读代理后重跑上述两行 `--dry-run`（该代理拒绝一切非 GET 写入，不会改库）。

---

## 二、前置只读检查（2 分钟，审批后第一步执行）

```powershell
$preflightSql = @'
select count(*) as active_listed_rows
from public.jobs_v3
where is_active and display_status in ('listed', 'enriched');

select pid, state, left(query, 120) as query_prefix
from pg_stat_activity
where state = 'active' and query ilike '%jobs_v3%';

select dimension, count(*) as values, max(refreshed_at) as last_refreshed_at
from public.job_facet_counts
group by dimension
order by dimension;

select
  to_regclass('public.job_taxonomy') is not null as has_job_taxonomy,
  to_regclass('public.job_taxonomy_mapping') is not null as has_job_taxonomy_mapping,
  to_regclass('public.job_taxonomy_miss') is not null as has_job_taxonomy_miss,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'jobs_v3' and column_name = 'employment_kind'
  ) as has_employment_kind_col,
  exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_job_employment_kind_counts'
  ) as has_kind_counts_fn;
'@
$preflightSql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

前置通过标准：
- [ ] `pg_stat_activity` 中 `jobs_v3` 活跃写入为 0（若正在同步，等待当轮增量完成或暂避窗口）
- [ ] 服务器磁盘剩余 `≥ 5 GB`
- [ ] 确认 `has_job_taxonomy` 等状态，避免重复在并发窗口内操作

---

## 三、D1-1 生产执行清单：`0181_job_taxonomy.sql` + 用工类型回填

> **并发锁提示**：`supabase/migrations/0181_job_taxonomy.sql` 第 582–588 行包含一条事务内建索引：
> `create index if not exists jobs_v3_active_employment_kind_posted_idx on public.jobs_v3 ((coalesce(employment_kind, public.job_employment_kind(job_type::text))), posted_at desc nulls last, id desc) where is_active;`
> 在约 52–66 万行表上，事务内建索引会短暂持有写锁。
> - **方案 A（短停写窗口，最简单）**：确认无同步任务运行时，整文件单事务执行（`ON_ERROR_STOP=1`）。
> - **方案 B（零阻塞写入，推荐高峰期）**：先执行 0181 到第 577 行（不含 `create index` 和尾部 `commit;` 中的索引部分），提交后再在事务外单独执行 `create index concurrently if not exists jobs_v3_active_employment_kind_posted_idx ...`。

### Step 1：应用 DDL 迁移 `0181_job_taxonomy.sql`

```powershell
# 方案 A：整文件单事务应用（须确保前置检查 running_writes = 0）
Get-Content 'supabase\migrations\0181_job_taxonomy.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

（若同时需要推进 D1-2，`0182_direction_taxonomy.sql` 必须在 `0181` 成功后再单独排窗执行，切勿混批。）

### Step 2：核验 `jobs_search_v1` 列数与对象就绪

```powershell
$check0181Sql = @'
select count(*) as search_v1_cols
from information_schema.columns
where table_schema = 'public' and table_name = 'jobs_search_v1';

select code, jobs from public.get_job_employment_kind_counts() order by jobs desc;

select indisvalid, indisready
from pg_index
where indexrelid = 'public.jobs_v3_active_employment_kind_posted_idx'::regclass;
'@
$check0181Sql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

期望：
- `search_v1_cols = 79`（若已继续执行 `0182` 则为 `82`）
- `get_job_employment_kind_counts()` 返回 6 个 canonical code（`实习` / `校招` / `社招` / `兼职` / `合同` / `unknown`），且求和等于在招总行数
- 索引 `indisvalid = t` 且 `indisready = t`

### Step 3：执行存量回填 `backfill-employment-kind.ts`（先干跑，后分批写）

> 必须在具备生产写凭据的环境中执行（不可使用 `.env.local` 只读代理）。

```powershell
# 3a. 写入环境变量下先 dry-run 确认待回填总量与 20 条映射样本
DOTENV_CONFIG_PATH=.env.production .\node_modules\.bin\tsx.cmd scripts/backfill-employment-kind.ts --dry-run

# 3b. 分批回填（每批 500 行调用 apply_employment_kind RPC，可中断续跑）
DOTENV_CONFIG_PATH=.env.production .\node_modules\.bin\tsx.cmd scripts/backfill-employment-kind.ts --write
```

### Step 4：D1-1 上线验收（DB + 公网 API）

```powershell
# 4a. 检查回填剩余与未映射拼写日志
$verifyBackfillSql = @'
select
  count(*) filter (where employment_kind is null) as unbackfilled_rows,
  count(*) as total_rows
from public.jobs_v3;

select employment_kind, count(*)
from public.jobs_v3
where is_active and display_status in ('listed', 'enriched')
group by 1
order by 2 desc;

select raw_key, seen_count, last_seen_at
from public.job_taxonomy_miss
order by seen_count desc
limit 20;
'@
$verifyBackfillSql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

```powershell
# 4b. 公网 / 预发接口验收（需带登录态 cookie 或有效 Bearer token）
# 1) /api/jobs/facets 实时 employment_kind['实习'] 计数
# 2) /api/jobs?kind=实习&limit=1 的 pagination.total === facets 计数
# 3) /api/jobs?job_type=实习&limit=1 的 pagination.total === ?kind=实习 的 total
# 4) ?kind=兼职 与 ?kind=合同 均返回非 0 结果，且响应头与页面标签完全一致
```

### Step 5：D1-1 回滚方案

1. **代码侧秒级降级**：设置环境变量 `JOBS_CANONICAL_KIND=false` 并重启主站，`/api/jobs` 立即回退旧 `job_type` 谓词，无需动库。
2. **数据库回滚**（仅在代码回退且确认不再读取新列后按顺序执行，`job_type` / `employment_category` 原值一行未改）：
   ```sql
   begin;
   -- 先恢复 0176 的 jobs_search_v1 视图定义（因视图依赖 jobs_v3.employment_kind）
   -- （执行 0176_jobs_search_view_derived.sql 的 create or replace view + grant 语句）
   drop trigger if exists jobs_v3_employment_kind_sync on public.jobs_v3;
   drop function if exists public.jobs_v3_sync_employment_kind();
   drop function if exists public.apply_employment_kind(jsonb);
   drop function if exists public.get_job_employment_kind_counts();
   drop index if exists public.jobs_v3_active_employment_kind_posted_idx;
   alter table public.jobs_v3
     drop constraint if exists jobs_v3_employment_kind_check,
     drop column if exists employment_kind;
   drop table if exists public.job_taxonomy_miss;
   drop table if exists public.job_taxonomy_mapping;
   drop table if exists public.job_taxonomy;
   drop function if exists public.job_taxonomy_key(text);
   commit;
   ```

---

## 四、P0-2 生产执行清单：恢复 `refresh_job_facets()` 刷新与自动触发

### 4.1 已定位根因（来自代码与迁移文件证据）

1. **错误被静默吞掉**：`src/lib/job-feed-orchestrator.ts:575-583` 在同步有变更时通过 PostgREST `client.rpc('refresh_job_facets')`（`service_role`）调用刷新函数，失败仅 `console.warn('refresh_job_facets 失败，计数将保持旧值直到下次同步', facetError.message)`，同步状态仍记为正常。
2. **7 次全视图扫描 + Role Timeout**：`supabase/migrations/0177_facets_job_function.sql:20-62`（及 `0173`）在 `refresh_job_facets()` 内先全表 `delete from public.job_facet_counts`，随后连续执行 **7 次** `from public.jobs_search_v1 group by 1, 2`（无 `SET statement_timeout`）。在 ~52–53 万活跃行规模下，PostgREST `service_role` 请求容易触发 `statement_timeout`（`57014`），导致计数长期冻结在 `2026-12-04`（而 `postgres` 超级用户无 timeout，曾单次手动跑通）。

### Step 1：排查生产 `refresh_job_facets()` 现状与失败日志（只读）

```powershell
# 1a. 检查函数定义、角色超时配置与当前计数滞后天数
$diagFacetsSql = @'
select proname, prosecdef, proconfig, pg_get_functiondef(p.oid)
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and proname = 'refresh_job_facets';

select r.rolname, r.rolconfig
from pg_roles r
where r.rolname in ('postgres', 'service_role', 'authenticator');

select dimension, count(*) as rows, sum(jobs) as total_jobs,
       min(refreshed_at) as min_refreshed_at, max(refreshed_at) as max_refreshed_at
from public.job_facet_counts
group by 1
order by 1;
'@
$diagFacetsSql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"

# 1b. 在生产机查看同步进程最近日志中的 refresh_job_facets 报错原因
ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "journalctl -u 'liorvix*' --since '48 hours ago' | grep -i 'refresh_job_facets' | tail -n 30"
```

### Step 2：立即手动恢复 + 修复函数超时/单遍扫描瓶颈（审批后执行）

1. **先确认当前 `0177` 或 `job_facet_counts` 状态后，将 `refresh_job_facets()` 设为单遍 `GROUPING SETS` + `set statement_timeout = '120s'`（等价于原 7 维口径，但从 7 次扫表降为 1 次扫描，大幅降低 PostgREST RPC 超时概率）**：
   ```sql
   -- 注意：先确认生产库是否已合入 0177（是否包含 job_function 维度）。
   -- 以下函数保留 0177 的 7 个维度及排除 job_function='unknown' 的现有约束，仅合并为单次扫描并放宽函数内 timeout。
   create or replace function public.refresh_job_facets()
   returns void
   language plpgsql
   security definer
   set search_path = public
   set statement_timeout = '120s'
   as $fn$
   declare
     refreshed timestamptz := now();
   begin
     delete from public.job_facet_counts;

     insert into public.job_facet_counts (dimension, value, jobs, refreshed_at)
     select
       case
         when grouping(k) = 0 then 'employment_kind'
         when grouping(m) = 0 then 'workplace_mode'
         when grouping(b) = 0 then 'experience_band'
         when grouping(c) = 0 then 'country'
         when grouping(s) = 0 then 'has_salary'
         when grouping(p) = 0 then 'sponsorship'
         when grouping(f) = 0 then 'job_function'
       end as dimension,
       coalesce(k, m, b, c, s, p, f) as value,
       count(*)::int as jobs,
       refreshed as refreshed_at
     from (
       select
         coalesce(employment_kind::text, 'unknown') as k,
         coalesce(workplace_mode::text, 'unknown') as m,
         coalesce(experience_band::text, 'unknown') as b,
         coalesce(country_code::text, 'unknown') as c,
         coalesce(has_salary::text, 'false') as s,
         coalesce(sponsorship::text, 'unknown') as p,
         nullif(job_function::text, 'unknown') as f
       from public.jobs_search_v1
     ) base
     group by grouping sets ((k), (m), (b), (c), (s), (p), (f))
     having grouping(f) <> 0 or f is not null;
   end;
   $fn$;

   grant execute on function public.refresh_job_facets() to service_role;
   select public.refresh_job_facets();
   ```
   > **口径说明**：若需在 `job_facet_counts.job_function` 中也同步展示 `'unknown'` 桶计数（对齐 D1-3 中 `FUNCTION_VALUES` 含 `unknown`），可在团队确认后把上面 `nullif(job_function::text, 'unknown')` 改为 `coalesce(job_function::text, 'unknown')`；若沿用 `0177` 仅展示 13 个明确职能的面板策略，则保持 `nullif(..., 'unknown')` 不变。

2. **验证通过 `service_role` RPC 通道可执行不超时**（模拟 orchestrator 运行身份）：
   ```powershell
   $testServiceRoleSql = @'
   begin;
   set local role service_role;
   select public.refresh_job_facets();
   commit;
   '@
   $testServiceRoleSql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
     "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
   ```

3. **确认自动化定时触发正常**（增量同步有变更即自动触发；若长期无新写入，也可评估挂轻量 `cron` 兜底每小时刷新一次）。

### Step 3：P0-2 验收标准

1. **数据库 fresh 检查**：
   ```sql
   select dimension, count(*) as bucket_count, sum(jobs) as total_jobs,
          now() - max(refreshed_at) as staleness
   from public.job_facet_counts
   group by 1
   order by 1;
   ```
   - 所有维度 `staleness < interval '24 hours'`。
   - `workplace_mode` / `experience_band` / `country` / `has_salary` / `sponsorship` 各维度 `total_jobs` 与 `employment_kind` 实时总和一致（不再停在 `517,732`）。
2. **接口与联调验收**：
   - 刷新后 `/api/jobs/facets`（等待 5 分钟内存 TTL 或重启进程后）返回最新 `dimensions`，`employment_kind` 实时值与其余维度总量对齐。
   - 在 `liorvix-web/`（5300 + 5200）执行 `node scripts/preflight.mjs` 维持 **8 PASS / 0 FAIL**。
3. **回滚方案**：若新版单遍函数异常，直接重新执行 [supabase/migrations/0177_facets_job_function.sql](../../supabase/migrations/0177_facets_job_function.sql) 中的 `create or replace function public.refresh_job_facets()` 原定义即可无损回退。
