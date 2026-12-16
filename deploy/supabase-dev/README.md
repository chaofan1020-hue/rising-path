# deploy/supabase-dev —— AI 选岗真实数据验证用的本地 dev 实例

与 `deploy/supabase-test`（可写测试栈，5440 / 55433）隔离的一套自托管 Supabase，
只为一件事：**把生产 `jobs_v3` 的真实子集拉到本地，在真实数据上对比
`search_ai_match_candidates_v7` / `_v8`**（任务 R-1b-local，结论写在
`docs/ai-match-retrieval-fix-plan.md` §5）。

## 端口

| 服务 | 宿主地址 | 说明 |
| --- | --- | --- |
| db（Postgres 17.6.1.136） | `127.0.0.1:55434` | psql / 脚本连这里 |
| gateway（nginx） | `http://127.0.0.1:5441` | `/auth/v1`、`/rest/v1`、`/storage/v1` |
| mailpit | `http://127.0.0.1:8026` | 本地收信箱，不外发 |

> 5439 不用：它是 `.env.local` 里的**生产只读代理**专用端口
> （`docs/test-environment.md`；`scripts/test-env/test-env.mjs` 的 `describeTarget()` 会直接拒绝 5439）。
> 5440 / 55433 / 8025 属于 test 栈，本目录不碰。

## 起停

```powershell
pwsh -File scripts/dev-ai-match.ps1                 # 幂等：起容器 → 角色引导 → 重放迁移到 0167
docker compose -f deploy/supabase-dev/docker-compose.yml ps
docker compose -f deploy/supabase-dev/docker-compose.yml stop     # 保留数据
docker compose -f deploy/supabase-dev/docker-compose.yml down     # 删容器，保留卷
```

`.env` 由脚本用 `scripts/migrate/generate-selfhost-secrets.mjs` 生成，已在 `.gitignore` 中；
`.env.example` 只保留端口与占位。数据卷：`liorvix-dev-db-data` / `liorvix-dev-storage-data`。

## Schema 口径

- 迁移只重放到 **0167**，与生产迁移账本一致；`0168–0188` 故意不应用。
- `0160` 已包含在重放里（生产也在 2026-12-14 应用了新版 scope 函数）。
- `0189`（v8 + 两条索引）由 `scripts/load-ai-match-realdata.ps1 -ApplyV8` 单独应用，
  应用后两条索引 `indisvalid = t`。
- 与生产的一处已知差异：本地缺 `jobs_set_company_id` 触发器（0184/0185 未应用），
  不在检索路径上。

## 数据

`scripts/load-ai-match-realdata.ps1` 导入 `scripts/export-ai-match-realdata.ps1` 拉回的四市场子集
（约 1.5 万条，us / uk / sg / cn，按 `(market, direction)` 分层）。导入后：

```sql
select count(*) from public.jobs_v3;                       -- 14,856
select count(*) from public.jobs_v3 where ai_match_search is null;  -- 0（触发器维护）
```

数据保留给后续任务用；要重来一遍就 `down -v` 后再跑 `scripts/dev-ai-match.ps1`。
