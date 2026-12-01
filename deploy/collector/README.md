# 上游采集器改动留档

这个目录**不是**本站点运行时的代码，只是上游采集机（`47.83.172.45`，`/opt/global-jobs`）上
被改过的小文件留档，目的是：服务器丢了也能重建、回滚有据可查。

## 部署形态

上游代码是**烘进镜像**的（Dockerfile `COPY app ./app`，没有 bind mount）。所以每次改动都是：

```bash
# 1. 改文件（先备份）
cp app/bulk_poll.py app/bulk_poll.py.bak-<变更名>-$(date +%Y%m%d-%H%M%S)
# 2. 重建并只重启那一个服务
docker compose build bulk-worker
docker compose up -d --no-deps bulk-worker
# 3. 清理重启残留（必做，否则每一拍都返回 already_running）
REDIS=$(docker ps --format '{{.Names}}' | grep -m1 redis)
docker exec -i "$REDIS" redis-cli del bulk:scheduler
for k in $(docker exec -i "$REDIS" redis-cli --scan --pattern 'bulk:board:*'); do
  docker exec -i "$REDIS" redis-cli del "$k" >/dev/null
done
docker exec -i global-jobs-db-1 psql -U jobs -d jobs -X -c \
  "update board_poll_runs set status='failed', finished_at=coalesce(finished_at, now()) \
   where status='running' and started_at < now() - interval '5 min'"
```

## 已部署的改动

| 日期 | 文件 | 备份后缀 | 内容 |
|---|---|---|---|
| 2026-12-01 14:45 | `bulk_poll.py` | `.bak-r6-tickbudget-20261201-144524` | tick 到 `BULK_TICK_BUDGET`（默认 45 s）即返回，不再等长尾板跑完；长尾靠 per-board 锁避免被下一拍重复轮询 |
| 2026-12-01 15:08 | `bulk_poll.py` | `.bak-r7-jitter-20261201-150838` | `next_poll_at` 加 ±`BULK_INTERVAL_JITTER`（默认 8 %）抖动，打断"同批轮询→同时到期"的惊群 |
| 2026-12-01 15:55 | `bulk_poll.py` + `services.py` | `.bak-r8-index-20261201-155532` | `ExistingJobIndex`：一个板只查一次已有岗位，`upsert_job` 命中索引不再查库。单板全量写 31.1 s → 11.1 s |

`bulk_poll.py`、`services.py` 是本目录中的参考副本，与服务器上 `/opt/global-jobs/app/` 下的同名文件一致。

**0.4 的回落语义（不要改坏）**：`upsert_job(known=...)` 命中索引就用缓存对象；**未命中必须回落到原来的两条查询**。
少了这个回落，"同一岗位已在别的 source_key 下存在"的情况会查不到，进而**重复创建岗位**。
验证办法：改前后对比该板岗位数、以及
`select count(*) from (select company_id, external_job_id from jobs where external_job_id is not null group by 1,2 having count(*) > 1) t`
必须为 0。

## 配套的数据库改动（不是代码）

```sql
-- 间隔下调，使 p95 有机会落进 SLA（p95 至少 ≈ 间隔）
update ats_boards set poll_interval_seconds = 270  where poll_interval_seconds = 300;   -- S
update ats_boards set poll_interval_seconds = 420  where poll_interval_seconds = 450;   -- A
update ats_boards set poll_interval_seconds = 840  where poll_interval_seconds = 900;   -- B
update ats_boards set poll_interval_seconds = 1740 where poll_interval_seconds = 1800;  -- C

-- 一次性把已经串成一堆的到期时间按各自间隔摊平
update ats_boards
   set next_poll_at = now() + (random() * poll_interval_seconds) * interval '1 second'
 where status = 'active';

-- 确认 404 的死板下线（可逆：改回 status='active' 即恢复）
update ats_boards set status = 'disabled'
 where consecutive_failures >= 3 and coalesce(last_error,'') like '%404%';
```

## 测出来的数（改前 → 改后）

| 指标 | 改前 | 改后 |
|---|---|---|
| 吞吐 | 258.9–267.6 board/min | **282.7 board/min** |
| 每分钟轮询波动 | 100 ↔ 398 | **205–334** |
| 队列 `due_now` / `over5` | 435 / 5 | **233 / 0** |
| S / A / B / C p95 新鲜度（分钟） | 5.7 / 7.8 / 15.5 / 30.0 | **4.3 / 7.2 / 14.1 / 28.2** |
| 最大单板轮询耗时 | 89.7 s | **31.1 s** |
| >60 s 的轮询 | 9 次/小时量级 | **0** |
| 429 / 5xx | 2 / 2（每 10 分钟） | **0 / 0** |

## 回滚

```bash
cd /opt/global-jobs
cp app/bulk_poll.py.bak-r6-tickbudget-20261201-144524 app/bulk_poll.py   # 回到只有 tick 预算之前
docker compose build bulk-worker && docker compose up -d --no-deps bulk-worker
# 再执行上面的"清理重启残留"
```

间隔与死板状态的回滚是反向 SQL（`270→300`、`disabled→active`）。抖动本身无害，
即使不回滚也不会造成比修复前更差的结果。
