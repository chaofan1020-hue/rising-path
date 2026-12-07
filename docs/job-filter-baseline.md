# 岗位筛选 · S0 基线（冻结于 2026-12-04 09:40）

> 这份文件是后面每一步的"尺子"。S1–S5 任何改动之后，重跑同一套夹具，
> 与这里逐行对比：**没有解释的差异 = 回归**。
>
> 数据在持续增长（仓库每小时同步），所以绝对值只用于"同一时刻的对照"，
> 判断改造成效看的是**结构差异**（例如归一化后 实习 应显著增加），不是绝对相等。

---

## 1. 回归夹具（16 项计数 + 2 项首屏指纹）

复跑命令：

```powershell
Get-Content -LiteralPath 'tmp\db\s0-fixtures.sql' -Raw |
  ssh -i 'secrets\正式发布服务器密钥.pem' ubuntu@43.172.117.125 `
    "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -At -f -" |
  Where-Object { $_ -match '\|' } |
  Set-Content -LiteralPath 'tmp\filter-fixtures-current.txt' -Encoding utf8
```

对比：`Compare-Object (Get-Content tmp\filter-fixtures-baseline.txt) (Get-Content tmp\filter-fixtures-current.txt)`

| 夹具 | 基线（2026-12-04 09:40） |
| --- | --- |
| all_listed | 516,999 |
| search_engineer | 113,331 |
| jobtype_intern | **13,203** |
| jobtype_newgrad | 11,229 |
| workplace_remote | **80,579** |
| country_us | 285,292 |
| country_gb | 24,269 |
| direction_sde | 117,117 |
| direction_finance | **277,011** |
| sponsor_yes | 4,869 |
| sponsor_no | 36,105 |
| salary_known | 72,960 |
| posted_24h | 9,820 |
| combo_us_remote | **37,669** |
| combo_us_intern | **6,596** |

首屏指纹（`posted_at desc, id desc` 前 5 条）：

```
search_engineer  646291,646290,646287,646283,646282
combo_us_remote  646205,646106,646083,578241,646056
```

### 改造后应该怎么变（预期，不是断言）

| 夹具 | 预期方向 | 原因 |
| --- | --- | --- |
| jobtype_intern | **↑ 明显** | 现在只认中文"实习"，`Internship`/`intern`/`Trainee` 全被漏掉 |
| workplace_remote | **↑ 小幅** | 现在匹配 `ilike 'remote'`，`Work from home`/`WFH` 算不进来 |
| combo_us_remote | ↑ | 同上 |
| sponsor_yes | 不变 | 该字段已是规范枚举 |
| direction_finance | **↓ 大幅** | S6 重归类后，兜底桶会被拆开 |
| all_listed | 不变 | 不增删业务行 |

---

## 2. 性能基线（每形态 3 次取中位数，生产只读）

复跑：`tmp/db/s0-perf.sql` + `node tmp/parse-perf.mjs`（输出 `tmp/filter-perf-baseline.json`）

| 形态 | 中位数 | 三次采样 | 走的路 |
| --- | --- | --- | --- |
| A 关键词 `%engineer%`（命中 11.3 万） | **252 ms** | 252 / 257 / 228 | trgm bitmap → 11 万行回表 |
| B 国家+类型（US + 实习） | **18.5 ms** | 25.4 / 18.5 / 17.7 | 国家索引，命中窄 |
| C 工作模式模糊 + 国家 | **312 ms** | 323 / 311 / 312 | 模糊匹配用不了 btree，全表 |
| D facet 聚合（按国家分组） | **277 ms** | 275 / 277 / 280 | 全表 HashAggregate |
| E 深翻页（offset 400） | **258 ms** | 258 / 264 / 254 | 排序 + 丢弃前 400 行 |

### 目标（S2/S3/S5 之后）

| 形态 | 目标 | 靠什么 |
| --- | --- | --- |
| A 关键词 | ≤ 150 ms | 结果集不变，但排序改为 `(posted_at,id)` 索引序，省掉 Sort |
| B 国家+类型 | ≤ 30 ms | 已有国家索引，复合索引补齐 |
| C 工作模式 | **≤ 50 ms** | 等值 + 表达式索引（现在的模糊匹配是 312ms，收益最大的一项） |
| D facet | **≤ 20 ms** | 预计算表（现在是每请求 277ms） |
| E 深翻页 | ≤ 60 ms | 游标分页（现在是 258ms 且随页数线性变差） |

---

## 3. 视觉基线

| 文件 | 内容 |
| --- | --- |
| `tmp/baseline/page-1440x900.png` | 列表页桌面首屏（预览路由，真实组件） |
| `tmp/baseline/page-390x844.png` | 列表页移动首屏 |

> `/jobs` 本身在登录墙后，无法直接截图；预览路由渲染的是同一套组件，
> 差异只在于数据源（夹具 vs API）。

## 4. 已知限制（写在这里，避免后面误判）

1. **计数随时间漂移**：仓库持续同步，两次运行之间 `all_listed` 会差几十到几百。对比时先看比例，再看绝对值。
2. **性能受缓存影响**：三次采样是同一连接内的热缓存结果；冷缓存会慢 20–40%。跨版本对比必须同方法同缓存状态。
3. **生产是唯一环境**：没有预发库，S1 的 DDL 只能在生产上执行（新增对象，可回滚）。这是 D1 需要你批准的原因。

---

## 5. S1 执行结果（2026-12-04 09:42，生产）

0173 已应用。整个过程：前置检查 1 条命令 → 事务内建对象（秒级）→ 4 个 `CREATE INDEX CONCURRENTLY` **8.0 秒** → `refresh_job_facets()` **7.0 秒** → 验收 7 项全过。

### 验收

| 检查 | 结果 |
| --- | --- |
| 六个对象存在 | ✅ 全 t |
| 四个索引有效（`indisvalid`/`indisready`） | ✅ 全 t |
| 视图行数 = 源行数 | ✅ 517,366 = 517,366 |
| 6 个维度的计数之和 = 视图行数 | ✅ 全部 517,366 |
| 源表未被写 | ✅ 行数一致；`n_tup_*` 增量来自同期同步任务 |
| 词表分布 | ✅ 与预测一致（见下） |

词表分布（S1 后实测）：

| 维度 | 分布 |
| --- | --- |
| employment_kind | 社招 324,191 · unknown 147,520 · 实习 13,359 · 校招 11,235 · 合同 10,796 · 兼职 10,265 |
| workplace_mode | unknown 291,420 · onsite 90,503 · remote 80,846 · hybrid 54,597 |
| experience_band | unknown 244,557 · 5-7 78,186 · 8+ 61,546 · 2 60,711 · 3-4 53,469 · 0-1 18,897 |

### 性能：新谓词 vs 基线

| 形态 | 基线（原始字符串） | S1 后（规范值 + 表达式索引） | 倍数 |
| --- | --- | --- | --- |
| 国家 + 类型（US + 实习） | 18.5 ms | **0.31 ms** | 60× |
| 工作模式（remote + US） | **312 ms**（全表） | **0.36 ms**（索引扫描） | **870×** |
| facet 计数读取 | 277 ms（每次聚合） | **0.19 ms**（读预计算表） | **1,460×** |

计划确认：两条查询都走 `Index Scan using jobs_v3_active_country_kind_posted_idx` / `jobs_v3_active_mode_posted_idx`，**没有出现 Seq Scan**。

### 一处需要修正我自己的预测

我在 S0 里写"归一化后 实习 应显著增加"。实测只从 13,219 → 13,359（**+1.1%**），remote 从 80,596 → 80,846（**+0.3%**）。

原因：上游行情源大多已经先归一过一遍，落到 `job_type` 的尾部脏值多是 `Part-time`、`Contract` 这类**本来就不该算作"实习"**的值，而不是拼写变体。

所以 S1 的真实价值要重新表述：

1. **不是**"多捞回几万岗位"（只多 1%），
2. **而是**（a）筛选语义从此只有一个解释，不再随上游拼写漂移；（b）同样一次筛选从 312ms 变成 0.36ms；（c）后面加维度（经验档、薪资）不必再动查询结构。

这个修正已同步到 `job-filter-rollout-plan.md` 的 S1 验收说明——原来的验收写的是"显著增加"，属于我的判断错误，按实测改掉了。