# S1 执行手册：应用 0173 词表层

> 这一步**写生产**，必须先拿到 D1 批准。手册写成"照着敲就能跑、跑完能验收、坏了能退"。
> 环境：`ubuntu@43.172.117.125`，容器 `liorvix-supabase-db`，PostgreSQL 17.6。
> 现库：12 GB，`jobs_v3` 11 GB，磁盘剩余 20 GB（建索引需约 0.2 GB，充裕）。

## 0. 前置检查（2 分钟）

```powershell
# a) 夹具快照（跑完 S1 再跑一次，用于对比）
Get-Content 'tmp\db\s0-fixtures.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -"
```

- [ ] `all_listed` 有值，和 `docs/job-filter-baseline.md` 同量级
- [ ] 磁盘剩余 ≥ 5 GB
- [ ] 当前没有正在跑的岗位同步（`select count(*) from pg_stat_activity where state='active' and query ilike '%jobs_v3%';` → 0）

## 1. 应用 DDL：函数 + 视图 + 计数表（单事务，秒级）

把 `supabase/migrations/0173_job_search_facets.sql` 的**前半部分**（到 `grant execute on function public.refresh_job_facets()` 为止，
不含 4 条 `create index`）单独执行。整体包在事务里，出错自动回滚：

```powershell
Get-Content 'tmp\db\0173-part-a.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

`-v ON_ERROR_STOP=1` 是关键：中途失败不会继续建后面的对象。

## 2. 建索引（4 条，`CONCURRENTLY`，逐条执行，不锁写）

```powershell
Get-Content 'tmp\db\0173-indexes.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

预计每条 10–30 秒（参考：现有 trgm 索引 91 MB / 42 MB）。期间写入不受阻。

## 3. 刷新计数（约 0.3 秒）

```powershell
ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
  "sudo docker exec liorvix-supabase-db psql -U postgres -d postgres -c 'select refresh_job_facets();'"
```

## 4. 验收（逐条对，任何一条 FAIL 就执行第 6 步回滚）

```powershell
Get-Content 'tmp\db\0173-verify.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -"
```

| # | 检查 | 通过标准 |
| --- | --- | --- |
| 1 | 六个对象存在 | 全 `t` |
| 2 | 四个索引有效 | `indisvalid = t` 且 `indisready = t` |
| 3 | 视图行数 = 源行数 | `pass = t`（约 517k） |
| 4 | 计数表按维度分布 | 6 个 dimension，无空值 |
| 5 | 每维度求和 = 视图行数 | 三个数字相等 |
| 6 | 词表分布 | 与基线预测一致（kind 社招≈32.4万、unknown≈14.7万；mode unknown≈29万） |
| 7 | 源表未被写 | `n_tup_ins/upd/del` 与步骤 0 记录相同 |

## 5. 接口冒烟（应用已上线 facet 路由）

```powershell
curl.exe -s "https://<生产域名>/api/jobs/facets" -H "Authorization: Bearer <任意有效 token>"
```

- 期望：`{"dimensions":{"employment_kind":[...],"workplace_mode":[...],...},"total":516xxx}`
- 未登录期望 401/403（不是 500）

## 6. 回滚（1 分钟）

```powershell
Get-Content 'tmp\db\0173-rollback.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -"
```

只删新增对象，不碰 `jobs_v3`。回滚后再跑一次步骤 0 的夹具，`all_listed` 应不变。

## 7. 失败模式与处置

| 现象 | 原因 | 处置 |
| --- | --- | --- |
| 索引构建卡住 > 5 分钟 | 长事务挡住了 `CONCURRENTLY` | `select * from pg_stat_activity where state <> 'idle'` 找阻塞者；`pg_cancel_backend` 后再建 |
| 留下 `indisvalid = f` 的索引 | `CONCURRENTLY` 中断 | `drop index concurrently <name>;` 再重建 |
| 计数求和 ≠ 视图行数 | `refresh_job_facets` 中途失败（部分插入） | 重跑 `refresh_job_facets()`（函数开头先 `delete`，可重复执行） |
| 视图行数 ≠ 源行数 | 迁移在同步过程中执行 | 等一个同步周期后重查；两者差异 = 期间新增/下架，不代表失败 |

## 8. 回执（跑完填这里，作为 S2 的输入）

```
执行时间：
S1 前 all_listed：
S1 后 all_listed：
kind 分布：     社招 / 实习 / 校招 / 兼职 / 合同 / unknown
mode 分布：     remote / hybrid / onsite / unknown
band 分布：     0-1 / 2 / 3-4 / 5-7 / 8+ / unknown
4 个索引耗时：
refresh_job_facets() 耗时：
facets 接口响应：   __ ms
```
