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
`janitor.py` 是**宿主机脚本**（不烘进镜像，改完即生效），部署位置 `/opt/global-jobs/janitor.py`。

## janitor.py：死板巡检 + 遥测保留期

```bash
# 上线位置与权限
scp janitor.py root@<host>:/opt/global-jobs/janitor.py && chmod 755 ...

# cron（已安装）
*/30 * * * * flock -n /tmp/jobs-janitor.lock nice -n 19 \
    python3 /opt/global-jobs/janitor.py >> /var/log/jobs-janitor.log 2>&1
```

每一轮做四件事：

1. **修复僵死的 `running` 行**：Celery worker 用 `--max-tasks-per-child=1`，tick 一返回 child 就被回收，
   会把还在跑的长尾线程一起杀掉。实测 2 小时约 21 条 / 约 34,000 次轮询（0.06%），所以靠巡检修行即可——
   不能为了等长尾而把 tick 撑着，那正是 tick 预算要去掉的东西。
2. **下线确认死亡的板**：`consecutive_failures >= 2` 的板做一次**实时 HTTP 探测**，只有当场 404/410 才
   置 `disabled`。绝不凭历史错误字符串下线，避免把一次抖动当死亡。
3. **复活回来的板**：所有 `disabled` 板每轮探测一次，若返回 200 且 ≥1 个岗位就恢复 `active`、
   清零失败计数、`next_poll_at=now()`。**这才是下线安全的前提**——公司换回来一小时内就能重新采到。
4. **遥测保留期**：`board_poll_runs` 留 14 天、`crawl_runs` 留 30 天，按 5,000 行一批删，避免长锁。
   新鲜度来自 `ats_boards.last_ok_at`，删旧 run 只丢历史，不影响覆盖。

**判据上的一条重要区分**：`200 + 空数组` **不是死板**（公司暂时没岗位）。实测有 5 个这种板
（`greenhouse/internshiplist2000`、`greenhouse/remotecom`、`lever/daniels-sharpsmart`、`lever/deputy`、
`lever/shieldai`），下线它们等于永久丢掉这家公司，所以只当"暂时空"处理，不碰。

首次运行效果：`greenhouse/C/route06`（实测 404）下线，`crawl_runs` 85,525 → 35,050 行。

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
