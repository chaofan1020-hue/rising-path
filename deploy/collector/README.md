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
| 2026-12-01 16:45 | `bulk_poll.py` + `connectors.py` | `.bak-r9-etag-20261201-160*` | 0.2 条件请求：etag 存 Redis，304 直接跳过解析与写入。304 命中 75.7 %，带宽 8.6 → 约 2.1 GB/小时 |
| 2026-12-02 09:24 | `bulk_poll.py` + `connectors.py` + `docker-compose.yml` | `.bak-r10-timeout-20261202-092417` / `docker-compose.yml.bak-r10-recycle-*` | 重板长尾修复：批量轮询超时 30 s → 120 s；bulk worker 的 `--max-tasks-per-child` 1 → 8（不再一拍结束就杀长尾） |
| 2026-12-02 10:29 | `bulk_poll.py` | `.bak-r13-lock-20261202-102922` | 一拍全局锁 TTL 5 分钟 → 90 秒：被杀的一拍不再造成 5 分钟空转（实测一次容器重建造成 5 分钟全停摆、1,574 块板逾期） |
| 2026-12-02 11:35 | `bulk_boards.py` | `.bak-r14-tier-*` | `TIER_INTERVAL` 由 600/900/1800/3600 改为 **243/378/840/1740**，与实测调优后的 `ats_boards.poll_interval_seconds` 对齐 |
| 2026-12-21 16:06 | `connectors.py` + `services.py` + `bulk_poll.py` | `.bak-q3-20261221-160655` | Stage Q3：Phenom 地点清洗 + RSS 2.0 错位修复 + 生命周期三守卫 + Workday/Lever/Ashby/JSON-LD 零额外请求全字段映射 + GH 大板上限 `1000→2500` |
| 2026-12-21 16:31 | `bulk_poll.py` + `connectors.py` + `tasks.py` + `docker-compose.yml` | `.bak-x1-20261221-163134` | Stage X1：`N=3` 分片调度（PG `hashtext` 隔离 + 独立锁 + 分厂商全局速率护栏，实测峰值 `1,061 板/分`、429=0）+ 变更率自适应轮询（`BULK_ADAPTIVE_SCHEDULE`）+ Greenhouse `≥500` 岗大板差量拉取（`BULK_GH_DELTA_ENABLED`，带宽降 92–95%、p50 `2.2s`） |
| 2026-12-22 14:20 | `workday_pacing.py` + `tasks.py` | `.bak-pod-cooldown-20261222-*` / `.bak-citadel-throttle-20261222-*` | 补全 `wd116` 到 `FRONT_DOOR_PODS` 并将 Workday 429 冷却由全局改为按 `wdN` pod 隔离（默认 15 分钟），解除 39 家 Workday 大厂阻塞；`crawl-citadel-sitemap` 由每 5 分钟降为每日 04:15 探测；库内调高 Lockheed Martin `max_pages` `300→800`、停用 State Street 失效副源与已并入 Grok Build 的 Cursor 死源 |
| 2026-12-23 11:18 | `main.py` | `.bak-board-summary-20261223-*` | 新增只读聚合接口 `GET /dashboard/board-health/summary`（~91ms），供 `/admin` 监控 6 大 ATS 厂商全部 7,159 块批量看板与前 50 块异常/停用看板明细 |

`bulk_poll.py`、`services.py`、`connectors.py` 是本目录中的参考副本，与服务器上 `/opt/global-jobs/app/` 下的同名文件一致。
`janitor.py` 是**宿主机脚本**（不烘进镜像，改完即生效），部署位置 `/opt/global-jobs/janitor.py`。

## 0.2 条件请求（ETag）

**为什么**：单板 payload 极大（`lever/jobgether` 54 MB、`greenhouse/spacex` 37 MB，
约 9 KB/岗位），全库 28.7 万岗位一轮全扫 ≈ 2.6 GB，按 3.3 轮/小时 ≈ **8.6 GB/小时
（约 200 GB/天）**。之前的 60 s+ 长尾主要是下载和解析，不是数据库。

**怎么做的**

- `connectors.py` 的 `get_json()` 在有条件状态时带 `If-None-Match`；304 抛 `NotModified`，
  200 时记录新 etag。状态放 **ContextVar**（`set/reset_conditional_get`），因为连接器是
  模块级单例、被 12 个 poll 线程共享，放实例属性会串板。
- `bulk_poll.py` 只对 `ETAG_VENDORS`（greenhouse / lever / ashby）开启；etag 存
  Redis `bulk:etag:{board_id}:{0|1}`（0/1 = listing 还是 content 模式，两者 URL 不同），
  TTL 7 天。**不改表**，etag 丢了只等于多一次全量 GET。
- 304 分支只刷新 `last_ok_at` / `next_poll_at`（带抖动）并保留 `posting_count`，
  不碰岗位行——语义与原有的"内容签名跳过"一致。
- 保险丝 `ETAG_FORCE_FULL_EVERY=20`：每 20 次轮询强制忽略缓存走完整 GET。厂商哪天给了
  错 etag，最多静默几小时，而不是永久不更新。

**验一下**

```bash
# 304 占比（应 >70%）
docker exec -i global-jobs-db-1 psql -U jobs -d jobs -X -tA -F'|' -c \
 "select http_status, count(*), round(100.0*count(*)/sum(count(*)) over (),1) pct,
         round(avg(duration_ms)) avg_ms
  from board_poll_runs where started_at > now() - interval '20 min'
  group by 1 order by 2 desc"

# etag 覆盖（应接近活跃板数）
REDIS=$(docker ps --format '{{.Names}}' | grep -m1 redis)
docker exec -i "$REDIS" redis-cli --scan --pattern 'bulk:etag:*' | wc -l
```

**注意冷启动**：刚上线时所有板都没有 etag，第一轮 100 % 走完整 GET，几分钟内把约
2.6 GB 拉一遍，网络会被打满，大板轮询会超时被杀并留下 `running` 僵死行
（本次 28 条，全在 10 分钟窗口内）。这是**一次性**的，janitor 会修掉；如果不想看到，
可分批预热（例如先给 1/5 的板开 `ETAG_VENDORS` 之外的方式），或者接受它。

**回滚**：删两个备份文件即可（`/opt/global-jobs/app/{connectors,bulk_poll}.py.bak-r9-etag-*`），
`ETAG_VENDORS=` 置空也能一键关闭条件请求而不回退代码。Redis 里的 `bulk:etag:*` 自动过期。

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

## 轮询档位最终值（r14）

| 档位 | 板数 | 间隔 | 需求 | 实测 p95 |
|---|---|---|---|---|
| S | 105 | **243 s**（4.1 分钟） | 25.9/分 | **4.38 分钟** |
| A | 345 | **378 s**（6.3 分钟） | 54.8/分 | **6.39 分钟** |
| B | 1,715 | **840 s**（14 分钟） | 122.5/分 | **13.00 分钟** |
| C | 2,915 | **1,740 s**（29 分钟） | 100.5/分 | **23.40 分钟** |
| 合计 | 5,080 | — | **303.7/分** | — |

调优过程（都是在修复 5 分钟锁停摆之后测的干净数据）：

1. **全档 ×0.90**（需求 328/分）→ S 4.78→4.45、A 7.55→5.90 变好，但 **C 28.69→29.55
   变差**，吞吐 274.7 仍低于需求，tick 耗时 p90 47 秒、max 52.2 秒顶着 52 秒预算。
   说明容量确实到顶，但把增量摊给长尾（B+C 占需求 68 %）是错的。
2. **只给 S/A 提速、B/C 回原值**（需求 303.7/分）→ **四档全部变好**：
   S −8 %、A −15 %、B −6 %、C −18 %，`over5 = 0`、超 2 倍间隔 0 块、
   15 分钟 0 失败 / 0 废置 / 0 限流。

**为什么不再往上加**：真实天花板是一拍的 `limit=400`（tick 预算 52 秒，
p50 35 / p90 45 / max 52 秒），需求 303.7 已经在它下面不远。继续加会把 tick 推过预算，
换来的是"丢拍"而不是"更快"。

### 一个必须堵的坑：`TIER_INTERVAL`

`app/bulk_boards.py` 里的 `TIER_INTERVAL` 不只用在新板子上——**重新导入板单时
它会把已有板子的 `poll_interval_seconds` 一起覆盖回旧值**。原来写的是
600/900/1800/3600 秒（即 10/15/30/60 分钟），一旦有人重跑导入，5,080 块板会整体
慢 2.5–3.7 倍，而且不会有任何报错。已改成 243/378/840/1740，与生产库一致，
以后调档位要记得**两边一起改**。

## 一拍全局锁的 TTL（r13）

`poll_due_boards()` 用 Redis 锁 `bulk:scheduler` 防止两拍重叠。这个锁的 TTL 原本是
**5 分钟**，问题在于：一拍如果被中途杀掉（容器重建、worker 被回收），锁不会被释放，
接下来 5 分钟里每一拍都直接返回 `already_running` —— 整队停摆 5 分钟。

2026-12-02 实测到两次：容器在 10:09:24 和 10:14:49 被重建，每次都造成约 5 分钟的
完全停摆，留下 1,574 块板逾期、C 档 p95 从 28 分钟涨到 48 分钟。**5 秒的事件造成了
5 分钟的伤害**，放大系数约 60 倍。

改成 `max(60, TICK_BUDGET_SECONDS + 38)` = 默认 **90 秒**，也就是"一拍预算 + 余量"，
把最坏情况从"丢 5 拍"压到"丢 1 拍"。上线时正好借容器重建验证了一次：重建后
`already_running` 计数为 0，下一拍立刻正常派发。

**顺带记一个误判**：那两次重建我一开始怀疑有看门狗在周期性拉起容器，查了 cron、
systemd timer、1Panel 计划任务、挂了 docker socket 的容器，之后静默观察 10 分钟
（`docker events` 过滤 global-jobs）——**零事件**，说明没有周期性重建源，
时间点与我自己的 `docker compose` 调用重合。教训是：先量清楚"是否还在发生"，
再去追"是谁"，否则会在错误的方向上查很久。

### 反向结论：轮询间隔不要再收紧

同期试过一次"把间隔整体收紧 10%"（需求 295 → 328 板/分，tick 预算 45 → 52 秒）。
测出来只有 249 板/分、C 档 p95 48 分钟、96 块板超过自身间隔 2 倍，于是回滚。
**但那次测量是无效的**：5 分钟的锁停摆吃掉了 20 分钟窗口里的 25%，328 × 0.75 ≈ 246，
正好等于实测的 249。所以"容量不够"这个结论并不成立。

不过修复锁之后也不再需要那个结论了：稳态实测 **322 板/分**、304 占 **98.8 %**、
8 分钟内 **0 失败 / 0 废置 / 0 限流**，p95 是 S 4.31 / A 5.29 / B 14.34 / C 21.21，
全部在目标线内且 C 档比 30 分钟的目标好 30 %。当前真实天花板是一拍的
`limit=400`（需求 295 只在它下面），再收紧 10 % 得不偿失，维持现状。

## 重板长尾修复（r10）

**症状**：`greenhouse/spacex` 16 小时内 140 次失败、**0 次成功**，`last_ok_at`
停在 10 小时前；全库最差新鲜度 618 分钟。同时每夜有约 2,000 条轮询（1 %）被标成
`janitor: worker restart` 废弃。

**两个独立原因**

1. **超时设得太紧**。`get_json()` 用的是交互式的 30 s 超时，而
   `greenhouse/spacex` 的列表接口 3.07 MB 要 **28.4 秒**（约 108 KB/s，该板就是慢），
   正好卡在边缘：每次都撞超时，于是进"超时 → 退避 → 再超时"的死循环。
   `andurilindustries` 同接口快时 0.26 s、慢时 >30 s，也是撞这个。
2. **tick 一结束就把长尾杀掉**。worker 用 `--max-tasks-per-child=1`，一拍 45 秒
   预算结束、进程立刻回收，凡还在跑的轮询全被杀 → 行留在 `running`，janitor 15 分钟
   后标成 `janitor: worker restart`。被杀的绝大多数就是上面这批慢板
   （spacex 131、anduril 93、databricks 42、jobgether 37）。

**改动**

- `connectors.py`：`get_json()` 的超时改为可从条件状态读取
  （`state["timeout"]`），默认仍是 30 s，不影响站点侧的交互抓取。
- `bulk_poll.py`：`BULK_HTTP_TIMEOUT`（默认 120 s）写进每次轮询的状态，
  采集侧统一放宽；非 ETag 厂商也会拿到这个状态（只是不带 `If-None-Match`）。
- `docker-compose.yml`：**只把 bulk worker** 的 `--max-tasks-per-child` 改成 8；
  通用 worker（`--concurrency=4`，处理其它队列）保持 1，不要把爆炸半径扩大。

**效果（修复后 15 分钟）**

| 指标 | 修前 | 修后 |
|---|---|---|
| `spacex` | 0 成功 / 140 失败，停滞 619 分钟 | 3,265 岗，86.4 s，失败 0，7 分钟前刚更新 |
| `andurilindustries` | 112 失败，停滞 368 分钟 | 2,623 岗，54.6 s，失败 0 |
| 全库最差新鲜度 | **618 分钟** | **8 分钟** |
| 被杀的废弃轮询 | 0.46 % | 0.16 % 且继续下降 |
| 304 占比 | 90.3 % | **98.5 %** |
| 积压 | — | `due_now 235 / over5 = 0`，一拍 277 全成功 |

**注意**：别用 `docker compose run` 直接调 `poll_ats_board()` 验证单板——那条路
不拿 per-board Redis 锁，会和舰队的同板轮询并发，撞 `uq_company_external_job`
唯一键（我踩过一次，误以为是数据 bug，实际 payload 内 3,265 个 id 无重复）。
要单板验证就走 `_poll_locked`，或者先把该板的 `next_poll_at` 推远。
另外 `docker compose run` 要加 `-T`，否则分配 TTY 会抓不到 stdout。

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
## 0.3 空板与 paused 板（r11，2026-12-02）

**问题**：`200 + {"jobs": []}` 是正常空板（公司暂时没岗位），但 GreenhouseConnector 会抛
`ValueError: Greenhouse returned an empty job snapshot`，累计 5 次后板子被置为 `paused`；
而 janitor 只复活 `disabled`，`paused` **只进不出**，公司就永久丢了。实测 `remotecom`
与 `internshiplist2000` 两块板卡在这里。

**改法**

- `connectors.py`：仅当 `raw_count == 0 and invalid == 0`（厂商确实返回空列表）时返回 `[]`；
  payload 非空却解不出岗位仍抛错——不能把"解析坏了"伪装成"没岗位"。
- `janitor.py`：复活遍历改为 `status in ('disabled','paused')`。disabled 需 ≥1 岗位证明存活，
  paused 只要探活 200 即复活（空板是合法状态）。

**验证**

```sql
-- 复活后的两块板应当是 success/204，且不再累加失败
select b.token, r.status, r.http_status, r.jobs_seen
from board_poll_runs r join ats_boards b on b.id = r.board_id
where b.token in ('remotecom','internshiplist2000') order by r.started_at desc limit 4;
-- 期望：0 paused
select status, count(*) from ats_boards group by 1;
```

**回退**：`/root/connectors.py.bak-r11-empty-*`、`/root/janitor.py.bak-r11-paused-*`，
恢复后 `docker compose build worker bulk-worker && docker compose up -d --no-deps worker bulk-worker`。

## 0.4 Shopify 列表页迁移（r11，2026-12-02）

Shopify 把岗位列表从 `/careers.data` 搬到了 `/careers/jobs.data`，旧地址只剩营销页，于是
shopify 连接器连续 226 次全部失败（`191` 个岗位从 10-29 起没再更新）。

字段改名：`locationName`→`location`、`departmentName`→`discipline`，卡片 `href` 是相对路径。
`_listing_postings` 现在把新卡片归一化回旧键，`_canonical_url` 接受 `href` 并补全域名；
详情页 `.data` 未变。另有 `https://www.shopify.com/careers/feed.xml`（113 条、含全文描述）
可作为后备数据源。

**验证**

```bash
docker exec -w /app -e PYTHONPATH=/app global-jobs-worker-1 \
  python3 /tmp/trigger_crawl.py <shopify_company_id>
# 期望 RESULT {'status': 'success', 'discovered': 113, ...}
```
