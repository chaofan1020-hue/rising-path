# J · 让每个岗位都有城市：现状、取舍与实施方案

> 2026-12-14。前置结论来自 D1-9（country/薪资源头修复）与同日的城市表补录。
> 口径：上游采集机 `47.83.172.45:/opt/global-jobs`，`jobs` 表 820,900 行；
> 站点生产 `supabase.liorvix.com`，`jobs_v3` 711,165 行。

## 1. 现在为什么「没有城市」

岗位的「城市」从来没有作为字段存在过，只有一列自由文本 `jobs.location`：

| 位置 | 字段 | 现状 |
| --- | --- | --- |
| 上游采集机 | `jobs.location` | 自由文本，直接来自 ATS 的 `location.name`（`"Gütersloh, Nordrhein-Westfalen, de"`、`"Morrisville, North Carolina (NC), us"`、`"Remote"`、`"2 Locations"`） |
| 采集机 feed | `location` / `country` / `official_location` | 只有文本拼接，无结构化城市 |
| 站点 `jobs_v3` | `region` | `joinLocationParts([location, country])` 拼出来的展示串，没有 `city` 列 |
| 站点 API / 前端 | `region` | 直接显示整串，长到 100 字符（`region` 截断上限） |

所以「每个岗位都有城市」需要**新增一个字段并贯通四层**，不是改一个正则。

## 2. 可提取性实测（上游 820,660 条有 location 的行）

- 首段以字母开头的：**781,380（95.2%）** —— 这一档基本都能取出城市；
- 其余 39,280 条是 `Remote` / `Hybrid` / `2 Locations` / `Multiple Cities` / `n/a` 之类，
  本身不含城市，只能从 `raw_payload` 里的地点数组回捞（见 §4）。

## 3. 字段方案（推荐）

### 3.1 上游：新增 `jobs.city`

```python
# app/services.py
def infer_city(location: str | None) -> str | None: ...
```

规则（与 `infer_country` 共用同一套分词，保证两者对同一行的解释一致）：

1. 用 `infer_country` 的 `segs` 分词结果，**取第一个能识别为「城市」的段**；
2. 该段是州/省/国家名时跳过（`California, United States` 的城市是空的，不是 California）；
3. 去掉 `Office` / `HQ` / `Campus` / `Building …` 之类后缀；
4. 保留原文大小写与重音（`München` 不改写成 `Munich`），但输出前 `strip`；
5. 认不出返回 `NULL`，**绝不编造**。

`jobs.city` 建议 `varchar(80)`，加 `city_source`（`ats_location` / `payload_locations` / `null`）便于验收与回滚。

### 3.2 feed：多带两个字段

`GET /collector-api/integrations/v1/jobs` 增加 `city` 与 `city_source`。
站点侧 `normalizeFeedItem` 已按「白名单式」读取（`JobsFeedItem` 接口），加字段是纯增量，老站点读不到也不报错。

### 3.3 站点：`jobs_v3.city`

```sql
alter table public.jobs_v3 add column if not exists city text;
alter table public.jobs_v3 add column if not exists city_source text;
create index if not exists jobs_v3_city_idx on public.jobs_v3 (lower(city)) where is_active;
```

写入在 `src/lib/jobs-feed.ts` 的 `normalizeFeedItem` 里（`region` 旁边）。
展示层不动 `region`（现有筛选、`country_code` 触发器全部依赖它），城市只做**新增列**。

### 3.4 API / 前端

- `src/app/api/jobs/route.ts`：`SUMMARY_COLUMNS` / `DETAIL_COLUMNS` 加 `city`；
- `src/lib/job-card-v2.ts` / `job-detail-payload.ts` 透传；
- `liorvix-web` 卡片与详情页改为「城市 + 国家」两段式，`region` 退居「完整地点」次级信息。

## 4. 那 4%（以及 `Remote`）怎么办

按优先级：

1. **`raw_payload` 回捞**：`"2 Locations"` / `"Multiple Cities"` 行的原始 payload 里通常带地点数组
   （Greenhouse `offices`、Workday `additionalLocations`、Lever `categories.allLocations`）。
   做法：入库时把数组存成 `city_alternates text[]`，`city` 取数组第一个；
   「每个岗位都有城市」就落成「每个岗位都有主城市 + 备选城市列表」。
2. **Remote**：`location` 只有 `Remote` 时，`city = NULL`、`city_source = 'remote'`。
   前端显示「Remote」而不是留白——这是真实信息，不是缺失。
3. 仍然无法归档的长尾（公司园区名、`Statistician Network` 这类噪声）：`city = NULL`。

> 取舍：**不追求 100% 非空**。给 `"Statistician Network"` 硬编一个城市，比留空更糟。
> 目标是把非空率从 0 提到 ≥95%，并把剩下 5% 标成可解释的 `city_source`。

## 5. 存量回填（不需要改采集器就能先看到效果）

站点侧可以先跑一版「从 `region` 反推城市」的回填作为过渡，复用同一套规则：

```
scripts/backfill-jobs-v3-city.mjs
  1. 只读抽样 2,000 行 dry-run，人工核对 40 条；
  2. 分批 20,000 行写入 city / city_source，明细存 jobs_city_backfill_20261214（可单条 SQL 回滚）;
  3. 验收：活跃岗位 city 非空率、Top 30 城市分布、`Remote` 计数。
```

回填是**过渡**：真正的源头是 §3.1。两个都做不冲突——回填先让 UI 有数据，源头修好后新数据自带 city。

## 6. 验收标准

| 层 | 验收 |
| --- | --- |
| 上游 | `infer_city` 单测 + 真实样本回放：北京/上海/Remote/`2 Locations` 各 20 条人工核对；`city` 非空率 ≥ 95% |
| feed | 抽样 100 条，`city` 与上游 `jobs.city` 逐条相等 |
| 站点 | `jobs_v3.city` 回填后活跃岗位非空率 ≥ 95%；`country_code` / `region` / 上下架零变化 |
| 前端 | 卡片、详情、筛选三处只读 `city`，不再解析 `region` 字符串 |

## 7. 回滚

- 迁移只加列：`alter table public.jobs_v3 drop column city, drop column city_source;`
- 回填：`update public.jobs_v3 j set city = null, city_source = null from public.jobs_city_backfill_20261214 r where j.id = r.id and r.old_city is null;`
- 上游：`jobs.city` 列可留（不影响任何现有读取路径），代码 `git revert` 后新数据不再写入。

## 8. 工作量

| 段 | 估时 | 风险 |
| --- | --- | --- |
| 上游 `infer_city` + 单测 + 列 + 回填 | 0.5 天 | 低（纯新增列） |
| feed 加字段 | 0.2 天 | 低（增量字段） |
| 站点迁移 + `normalizeFeedItem` | 0.3 天 | 低（只加列） |
| 站点存量回填 | 0.3 天 | 中（71 万行写，需 dry-run） |
| 前端两处展示 | 0.3 天 | 低 |

合计约 1.6 人天，可以拆成两张卡：**上游源头**（前 3 段）+ **站点展示**（后 2 段）。
