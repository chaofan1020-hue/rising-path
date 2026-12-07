# S6 + S7 执行手册：派生列（职能 + 薪资）

> 这一步**写生产**，必须先拿到 D1 批准（S6 选 A/B/C、S7 选分段还是一次上）。
> 环境：`ubuntu@43.172.117.125`，容器 `liorvix-supabase-db`，PostgreSQL 17.6。
> 现库：12 GB，`jobs_v3` 11 GB，活跃行 517,661。
> 迁移与脚本已经演练过（含回滚），见 `docs/job-filter-s6-direction-dryrun.md` A.6b。

## 0. 前置检查（2 分钟）

```powershell
$sql = @'
select count(*) as active_rows from public.jobs_v3 where is_active and display_status in ('listed','enriched');
select count(*) as running_writes from pg_stat_activity where state='active' and query ilike '%jobs_v3%';
select pg_size_pretty(pg_database_size('postgres')) as db_size;
'@
$sql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -"
```

- [ ] `active_rows` 在 51 万量级
- [ ] `running_writes` = 0（有岗位同步在跑就等一个周期）
- [ ] 磁盘剩余 ≥ 5 GB（两个部分索引共约 20 MB，不构成压力）

## 1. 应用 0175：列 + 索引 + 批量写函数（单事务，约 15 秒）

```powershell
Get-Content 'supabase\migrations\0175_derived_columns.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

`ON_ERROR_STOP=1` 是关键：中途失败不会继续建后面的对象，也不会留下半个函数。

里面有两条 `create index`（非 CONCURRENTLY）。11 GB 表上约 5–10 秒，期间**写入被阻塞**。
如果要求零阻塞，先手动改成 `create index concurrently`（每条单独执行，不能在事务里），
再跳过迁移里的这两条。

## 2. 应用 0176：重建视图（单事务，秒级）

```powershell
Get-Content 'supabase\migrations\0176_jobs_search_view_derived.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

这一步之前，`jobs_search_v1` 只有 68 列；之后就多 11 列（职能 2 + 薪资 9）。

验证：

```powershell
$sql = "select count(*) from information_schema.columns where table_schema='public' and table_name='jobs_search_v1';"
$sql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -"
```

期望 **79**。

## 3. 回填职能（先 dry-run，再写）

```powershell
# 3a. 先看 5000 条的分布和置信度，不写
npx tsx scripts/backfill-job-function.ts --limit=5000
```

期望：`unknown` 落在 35–50%，`high` 置信度接近一半。和 `docs/job-filter-s6-direction-dryrun.md` A.2 对得上再往下。

```powershell
# 3b. 写（约 4–8 分钟，518k 行 / 每批 2000）
npx tsx scripts/backfill-job-function.ts --apply --batch=2000
```

中途断了可以直接重跑：脚本默认跳过已有值的行；要全部重算加 `--redo`。

## 4. 回填薪资（开关分批）

```powershell
# 4a. dry-run，先只开货币推断（Q1 默认已开 + Q3）
npx tsx scripts/backfill-salary.ts --limit=5000 --infer-currency
```

```powershell
# 4b. 写
npx tsx scripts/backfill-salary.ts --apply --batch=2000 --infer-currency
```

观察一轮（页面/接口抽样）后再决定是否加 `--infer-hourly`：

```powershell
npx tsx scripts/backfill-salary.ts --apply --batch=2000 --infer-currency --infer-hourly
```

加 `--infer-hourly` 时，`salary_period_inferred = true` 的行会从 0 涨到约 1,600 条（抽样外推）。

## 5. 验收（任何一条 FAIL 就执行第 7 步回滚）

一键脚本（只读，打印 PASS/FAIL + 每个职能 5 条样本标题）：

```powershell
npx tsx scripts/verify-derived-columns.ts --sample=5
```

| # | 检查 | 通过标准 |
| --- | --- | --- |
| 1 | `job_function` 填充率 | ≥ 99%（每条活跃行都分类过） |
| 2 | 14 个职能都有行 | 无 0 行 |
| 3 | `unknown` 占比 | 35–50% |
| 4 | `Finance` 桶里真财务占比 | < 10%（改造前是 54%，目标已达成） |
| 5 | 薪资覆盖率 | ≥ 90% 的「有字符串」行 |
| 6 | 零值/负值/倒挂 | 各 0 行 |
| 7 | `period_guessed` 有记录 | > 0 |

再人工看样本：脚本会打印每个职能最新 5 条标题和命中的规则。**这一步不能省**——
数字对不代表分类对，得看着标题点头。

## 6. 接口冒烟

```powershell
curl.exe -s "https://<生产域名>/api/jobs?limit=5" | Select-Object -First 1
```

- 期望：正常返回列表，`has_salary` 与薪资字段一致
- 期望：`/api/jobs/facets` 的响应时间没有因为视图重建变慢（重建前测得 0.19 ms）

## 7. 回滚

```powershell
$sql = @'
begin;
drop function if exists public.apply_job_function(jsonb);
drop function if exists public.apply_salary_parse(jsonb);
drop view if exists public.job_function_counts;
alter table public.jobs_v3
  drop column if exists job_function,
  drop column if exists job_function_confidence,
  drop column if exists job_function_reason,
  drop column if exists salary_min,
  drop column if exists salary_max,
  drop column if exists salary_currency,
  drop column if exists salary_period,
  drop column if exists salary_annual_min,
  drop column if exists salary_annual_max,
  drop column if exists salary_period_guessed,
  drop column if exists salary_period_inferred,
  drop column if exists salary_currency_inferred;
commit;
'@
$sql | ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

**但视图必须一起退**：`0176` 引用了这 11 列，只删列的话视图会失效（查询直接报错）。
完整回滚是「先按 0174 重建视图，再执行上面的 drop」。反过来如果只想退视图、
保留列，重新跑 0174 的投影即可。

只删新增对象，不碰 `jobs_v3` 的任何既有数据。

## 8. 失败模式与处置

| 现象 | 原因 | 处置 |
| --- | --- | --- |
| 视图重建后查询报 `column ... does not exist` | 0175 没成功，0176 却跑了 | 补 0175 后重跑 0176 |
| `backfill` 报 `42703` | 0175 没应用 | 先跑第 1 步 |
| 回填很慢（> 20 分钟） | 每批 2000 太大，`apply_*` 函数被长事务挤住 | 降到 `--batch=500` |
| `unknown` 占比 > 55% | 分类器规则没生效（旧版本代码） | 用 `--redo` 重跑，确认 `job_function_reason` 有值 |
| 薪资覆盖率 < 85% | `--infer-curreny` 拼错（静默忽略未知开关） | 检查启动日志里打印的 `switches` 行 |
| `indisvalid = f` 的索引 | 建索引时被同步阻塞 | `drop index <name>;` 重建 |

## 9. 回执（2026-12-04 已执行，这就是实际结果）

```
执行时间：          2026-12-04 11:02–11:35（Asia/Shanghai）
0175 耗时：         单次 psql 会话内与 0176 合计约 20 秒
0176 后视图列数：   79
job_function：      unknown 39.2% / 共 516,732 条写入
Finance 桶真财务占比：  4.2%（改造前 54.0%）
薪资覆盖率：        99.9%（73,316 行里写出 73,213 行）
period_inferred=true：   5,887 行
currency_inferred=true： 3,731 行
period_guessed=true：    46,558 行
verify 脚本结果：   8 条 PASS / 0 条 FAIL
回填耗时：          职能约 27 分钟（517k 行），薪资约 4 分钟（73k 行）
```

补充记录（下次照着做能省时间）：

- `.env.production.local` 里的 `SUPABASE_URL` 指向 `weqvdtdjdzmqflhwobec.supabase.co`，
  **不是**这个库；真正的库是 `supabase.liorvix.com`（本地代理的 upstream）。
- 回填脚本必须 `--limit=520000`，默认 20,000 只覆盖一小部分。
- PostgREST 单页最多 1,000 行，脚本已按 1,000 分页。
