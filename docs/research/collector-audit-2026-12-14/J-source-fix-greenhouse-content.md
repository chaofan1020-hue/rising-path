# J · 源头修复：Greenhouse 空壳 JD（bulk 车道 content 开关）

> 对应审计条目：**G-05**（ATS 轨 greenhouse 空壳行）、**A-03**（`Time Type` 不被识别）、**A-04**（`Pay Transparency Range` 从未被读）
> 执行时间：2026-12-14 14:12–14:20 CST。目标机：47.83.172.45 `/opt/global-jobs`。

---

## 1. 问题规模（比审计抽样大两个数量级）

审计报告 §G 的 803 条来自一次 feed 抽样；直接查采集机库才是全貌：

```sql
select count(*) as total,
       count(*) filter (where description is null or length(btrim(description)) < 50) as empty_jd,
       count(*) filter (where is_list_only) as list_only
from jobs where source_type = 'ats_greenhouse';
--  total  | empty_jd | list_only
-- 211207  |   211207 |    211207
```

**211,207 条 greenhouse 岗位 100% 没有正文**（全库 820,854 条，占 26%）。这批行的 `description=null` 意味着：AI 选岗没有输入、详情页只有标题、`data_completeness=partial`、结构化抽取（薪资/经验/截止日期）全部无从谈起。

同一批 feed 里 legacy 车道的 `greenhouse` 行（13,590 条）只有 1 条空 JD——说明问题不在 board 或 vendor，而在车道。

## 2. 根因

`bulk_poll.py:425` 对**所有** vendor 固定 `poll_ats_board(board_id, fetch_content=False)`；`connectors.py:932-935` 把这个开关翻译成 `?content=true` 后缀：

```python
fetch_content = bool(config.get("fetch_content", True))
suffix = "?content=true" if fetch_content else ""
```

- Lever / Ashby 的列表接口本身就带 `descriptionPlain` / `descriptionHtml`，所以它们 list-only 也有正文；
- **Greenhouse 的列表接口只有 `?content=true` 才返回 `content` 字段**，否则标题、地点、部门齐全，唯独没有正文。

## 3. 代价测量（决定阈值，不靠猜）

在容器内对真实 board 实测 `content=false` vs `content=true`：

| board | 岗位数 | 无 content | 带 content | 每岗 |
|---|---|---|---|---|
| oosmanagementcorp | 5,073 | 3.2 MB / 0.24 s | 23.1 MB / 13.4 s | 4.7 KB |
| svetness | 5,070 | 3.0 MB / 0.24 s | 37.3 MB / 1.1 s | 7.5 KB |
| prolificacademicltd | 4,276 | 2.6 MB / 0.20 s | 41.4 MB / 1.4 s | 9.9 KB |
| spacex | 3,484 | 3.1 MB / 0.21 s | 38.2 MB / 2.2 s | 11.2 KB |
| eosfitness | 2,932 | 2.0 MB / 0.21 s | 52.1 MB / 2.0 s | 18.2 KB |
| datadog | 405 | 0.5 MB / 0.19 s | 4.8 MB / 0.42 s | 12.2 KB |
| cloudflare | 552 | 0.5 MB / 0.34 s | 9.5 MB / 1.1 s | 17.6 KB |

board 规模分布（active 2,760 个）：

| 岗位数 | boards | 岗位 | 空 JD（按 board 归属） |
|---|---|---|---|
| ≤200 | 2,630 | 93,169 | — |
| 201-500 | 90 | 27,519 | — |
| 501-1,000 | 25 | 16,669 | 174,377（2,756 板） |
| 1,001-3,000 | 11 | 19,807 | 22,132（11 板） |
| >3,000 | 4 | 17,903 | 14,698（4 板） |

结论：**82.6% 的空 JD 集中在 ≤1000 岗的板**，而这类板单次 payload 上限约 13 MB。4 核 / 15 GB 的机器上同时跑 12 个 poll 时，把 24–53 MB 的大板也放进来才有OOM风险，因此按规模分开处理。

## 4. 改动

只改两个文件，`deploy/collector/` 下的参考副本与线上一致。

### 4.1 `bulk_poll.py`

```python
BULK_GREENHOUSE_CONTENT_MAX_JOBS = int(os.getenv("BULK_GREENHOUSE_CONTENT_MAX_JOBS", "") or 1000)

def _wants_content(board: AtsBoard) -> bool:
    if board.vendor != "greenhouse":
        return False
    limit = BULK_GREENHOUSE_CONTENT_MAX_JOBS
    if limit <= 0:
        return True
    count = board.posting_count
    return count is None or count <= limit
```

`poll_ats_board` 在拿到 board 后：`fetch_content = fetch_content or _wants_content(board)`。ETag key、`is_list_only` 都跟着这个最终值走。

`is_list_only` 原来是 `bool(job.is_list_only) or not fetch_content`——一旦置 True 永远回不去。改成按「这批有没有正文」重算：

```python
has_body = bool(raw.description and raw.description.strip())
job.is_list_only = (not fetch_content) or not has_body
```

这样 greenhouse 行会在第一次带 content 的轮询后翻成 `false`，而 Lever/Ashby 的语义不变（它们本来就是 list 车道，只是列表自带正文）。

### 4.2 `connectors.py`（同一次部署顺带修 A-03 / A-04）

- **A-03**：employment 正则加 `time\s*type|worker\s*type`。datadog 405/405 条 `Time Type="Full time"`，原来一条都读不到。
- **A-04**：新增 `_greenhouse_metadata_currency(metadata)`，读 `value_type=currency_range` 的元数据：

```json
{"name": "Pay Transparency Range", "value_type": "currency_range",
 "value": {"unit": "USD", "min_value": "320000.0", "max_value": "400000.0"}}
```

→ `salary_range = "USD 320,000 - 400,000"`，`structured_field_sources.salary_range = official_payload`。
边界：两侧都为空跳过；只有一侧就输出单值；`min > max` 自动交换；`unit` 大写，没有单位也不编。

## 5. 验证

### 5.1 部署前（容器内，非重建镜像）

```
_greenhouse_metadata_currency 6 个用例全过（含 null / 单边 / 倒置 / 无单位）
_wants_content 6 个用例全过（1000 含、1001 不含、posting_count 为 null 时按含处理、lever 恒 False）
live GreenhouseConnector.fetch(datadog, content=true):
  jobs=405  with_body>=300=405   salary=217   employment=405
  salary sample: USD 320,000 - 400,000 | source: official_payload
  detail_status: fetched_json
```

`detail_status` 变成 `fetched_json` 是顺带修好的：`_official_listing_payload` 只在正文 ≥300 字符时打这个标记，于是这批行也会从「待补详情」队列里出来。

### 5.2 部署后

| 时间（CST） | 指标 | 值 |
|---|---|---|
| 14:14 | 部署 | `bulk-worker` 与 `worker` 均重建重启，容器内文件 md5 与本地一致；`bulk:scheduler` 锁已清 |
| 14:20 | `board_poll_runs`（greenhouse，10 分钟） | 1,370 次：success 1,357、running 14、failed 0；平均 1.0 s，最长 54.5 s |
| 14:22 | 有正文的 `ats_greenhouse` 行 | 0 → **5,555**，`is_list_only=false` 5,637 |
| 14:26 | 同上 | **20,509**，`salary` 新格式 1,724 行，`employment_type` 54,232 行 |
| 14:31 | 容器内存 | bulk-worker 1.83 GiB 并稳定（此前 475 MB）；宿主可用 8 GiB；CPU 约 1 核 |
| 14:47 | 同上 | **95,957 / 218,384 = 43.9%** 有 ≥300 字正文（15 个大板已由顺序回填补齐） |
| 14:47 | `board_poll_runs`（全量，10 分钟） | success 341、running 29、failed 0 |

速率受轮询轮转限制而非本条逻辑：`ats_boards` 共 4,088 个板（greenhouse 2,760 / ashby 1,400 / lever 902），每块板只需带 content 成功一次，之后 ETag 304 不再下载正文。实测 14:14–14:31 之间只有 270 个 greenhouse 板轮到（约 15 板/分钟），所以剩余 12 万行要等轮转走完，而不是「跑满带宽」。

### 5.3 大板顺序回填

>1000 岗的 15 个板不走 bulk 车道，用 `tmp/backfill-gh-big.py` 顺序补：逐板取 `bulk:board:{id}` 锁（与调度器同一把），`poll_ats_board(id, fetch_content=True)`，板间 sleep 1s。

```
[1/15] oosmanagementcorp (5073) -> success changed=5073 missing=274 in 30.3s
[2/15] svetness (5070)        -> success changed=5070 missing=0   in 57.2s
[4/15] spacex (3484)          -> success changed=0    missing=437 in 93.0s
...
finished: 15/15 boards hydrated
```

第二轮（补两个被调度器占锁的板）复跑：已补的板 0.3–0.7s 返回 304，两个漏网的板各写入 1,235 / 1,020 行。说明 ETag 命中路径与首轮逻辑都正常。

注：`spacex` 报告 `changed=0` 但事后 `select count(*) filter (where length(description)>=300)` 显示该板 4,063 行里 3,642 行已有正文，`changed` 计数在这个板上不可信（`upsert_job` 走的是 `ExistingJobIndex` 命中分支），以库内计数为准。

## 6. 遗留

1. **正文是转义 HTML**：已写入的 96,896 条 description 全部以 `&lt;p&gt;` 开头（`raw_html=0`）。站点侧 `jobHtmlToPlainText` 明确处理这种形态（先 decode 再切块），所以不是线上 bug；但采集机的结构化抽取（薪资/经验/截止日期正则）会看到 `&lt;p&gt;` 噪声。可选修法：在 `GreenhouseConnector` 里对 `content` 做一次 `unescape`，与其它 connector 的 `_decode_official_html_text` 对齐。属下一批。
2. `content=true` 的板在 `BULK_HTTP_TIMEOUT`（默认 120 s）内完成；实测最慢 13.4 s，暂无超时。
3. 站点侧要等 feed 同步按 `updated_at` 把 21 万行重新走一遍，正文才会出现在 `jobs_v3`（同步游标按 `updated_at` 键集，回填行会自动排到最前面）。
4. 大板（>1000 岗）每次轮询仍是 list-only，所以它们的正文只在这次回填时抓过一次，之后不会随 board 更新。要持续更新得把 `BULK_GREENHOUSE_CONTENT_MAX_JOBS` 提到能覆盖它们，或给这些板单独排期重跑 `tmp/backfill-gh-big.py`。

## 7. 回滚

```bash
cd /opt/global-jobs
cp app/connectors.py.bak-r16-gh-content-20261214-1412 app/connectors.py
cp app/bulk_poll.py.bak-r16-gh-content-20261214-1412 app/bulk_poll.py
docker compose build worker bulk-worker && docker compose up -d --no-deps worker bulk-worker
docker exec global-jobs-redis-1 redis-cli del bulk:scheduler
```

已写入的正文不会被回滚清掉（`services.py` 保留更长的既有 description），所以回滚只是停止继续抓取，不会破坏数据。要撤销可配 `BULK_GREENHOUSE_CONTENT_MAX_JOBS=0`——注意 0 在代码里的语义是「不限」，不是「关闭」；真正关闭要把 `_wants_content` 改回 `False` 或回滚文件。
