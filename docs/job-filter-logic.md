# 岗位筛选逻辑：竞品实测 + 我们库的实测 + 落地方案

> **一句话结论**：我们缺的不是"筛选 UI"，是**可筛选的数据**。
> 竞品的筛选之所以看起来"什么都能筛"，是因为入库时就把每个维度归一成了枚举；
> 我们的 `job_type` / `workplace_type` 还是上游原始字符串，`direction` 有 54% 是兜底桶。
> 在原始字符串上拼 SQL，只会得到"筛了等于没筛"。所以顺序必须是
> **先归一化（数据层）→ 再建索引（查询层）→ 再算计数（展示层）→ 最后才是筛选条**。

实测时间：2026-12-04。所有数字来自生产库只读查询与真实浏览器抓包，脚本在 `tmp/db/`、`tmp/jr/`。

---

## 一、竞品是怎么实现的（实测抓包）

在真实浏览器里打开 Jobright 列表页并点开一个筛选项，抓到的请求是：

```
POST /swan/recommend/visitor-search?lite=false&searchType=job_title&count=20&position=0

{
  "jobTaxonomyList": [{ "taxonomyId": "00-00-00",
                        "title": "Backend Engineer,Java Engineer,Python Engineer,..." }],
  "jobTypes": [1],
  "seniority": [],
  "workModel": [2],
  "locations": [{ "city": "Within US", "radiusRange": 0 }],
  "companies": []
}
```

响应：`{ success, errorCode, errorMsg, result: { jobList: [...20 条], impId, jobNum: "12345" } }`

从这条真实请求能读出四个设计决定：

| 决定 | 证据 | 对我们的含义 |
| --- | --- | --- |
| 筛选是**数组枚举**，不是自由文本 | `jobTypes:[1]`、`workModel:[2]`、`seniority:[]` | 多选是原生能力，不需要 UNION 字符串 |
| 维度用**数字 ID**，展示文案在别处 | `jobTypes:1` 对应 Full-time，`workModel:2` 对应 Remote | 枚举必须在入库时归一，否则 ID 无从谈起 |
| 分页是 **count + position** | `?count=20&position=0` | 游标式翻页，不是深 offset |
| 计数**不在列表响应里** | 响应只有 `jobNum` 总数，没有 "每个 facet 多少条" | 计数是另一条链路（预计算/字典），不是每请求 GROUP BY |

另外它有一个字典接口 `GET /swan/filter/open/cities` → `result` 是 **19,206 个城市对象**（不是带计数的 facet）。
也就是说：**城市字典和结果计数是分开的**，字典可以缓存很久，计数另算。

这份契约值得抄的是"形态"（数组、枚举、游标、总数字段），不值得抄的是"数字 ID"——我们没有 SEO 压力，
可读 slug（`?kind=实习&mode=remote`）对排障和分享都更友好。

---

## 二、我们的库长什么样（生产实测）

### 2.1 规模与状态

| 指标 | 数量 |
| --- | --- |
| `jobs_v3` 总行数 | 640,101 |
| 在架且可展示（`is_active` + `listed/enriched`） | **516,871** |
| 目标地区（`matches_target_region`） | 420,627 |

### 2.2 每个筛选维度的真实质量

| 维度 | 现状 | 能不能直接筛 |
| --- | --- | --- |
| `job_type` | 社招 317,392 · **未知 141,144** · 实习 13,194 · 校招 11,228 · 之后是 `Regular` 5,177、`Part-time` 4,826、`Contract` 2,678、`FULL_TIME` 1,507… 数百种拼法 | ❌ 只能匹配 4 个规范值，一筛就漏掉 27% |
| `employment_category` | 与 `job_type` **相同**（516,871 行里 515,456 行完全一致） | ❌ 冗余列，不提供新信息 |
| `employment_type` | **284,118 行为空（55%）**，其余 `Full time` / `FullTime` / `Full-time` / `full-time` 各算一种 | ❌ 没有归一，等值匹配必然漏 |
| `workplace_type` | **286,805 行为空（55%）**；`Remote` 46,302 + `remote` 33,945、`onsite` 42,885 + `OnSite` 18,010 + `Onsite` 10,293 + `on-site` 6,461… | ❌ 同一含义 6 种拼法 |
| `sponsorship` | unknown 475,891（92%）、no 36,111、**yes 只有 4,869（0.94%）** | ⚠️ 能筛，但只能当"明确注明"用，不能当"会担保" |
| `audience` | 516,871 行**全部是"留学生"** | ❌ 恒等式，筛了等于没筛 |
| `direction` | **Finance 276,940（54%）**，SDE 117,076，Data 26,915… | ❌ 见下 |
| `experience_min_years` | **244,366 行为空（47%）** | ⚠️ 只能"有值才筛" |
| `salary_range` | 有值 72,952 / 516,871 = **14.1%** | ⚠️ 薪资筛选会砍掉 86% 的库 |
| `posted_at` | <1 天 9,723 · 1–7 天 56,215 · 7–30 天 135,715 · **30 天以上 293,065** · 空 22,153 | ✅ 可用，但要容忍一半是旧岗 |

### 2.3 最严重的一处：`direction` 是兜底桶

抽 12 条 `direction='Finance'` 的岗位标题：

```
Partner Customer Success Manager / Instructional Designer / Coordinador de Aduanas /
Entry Level Lab Assistant - Cytogenetics/FISH Wet Lab / Registered Behavior Technician /
Licensed Clinical Mental Health Therapist / Senior Sales Representative ...
```

按标题关键词交叉验证：

| direction | 岗位数 | 标题含 engineer/developer | 标题含 analyst/finance/account |
| --- | --- | --- | --- |
| Finance | 276,940 | **0** | 33,417 |
| SDE | 117,076 | 99,185 | 2,485 |
| Data | 26,915 | 8,373 | 2,620 |

结论：**"Finance" 不是金融，是"没分类"**。现在如果按方向筛选，选 Finance 会得到 27 万个
注册行为技术员和海关协调员。这一维在修复前**不能暴露给用户**。

---

## 三、性能实测：为什么不能"边筛边算"

在生产库跑真实形态的查询（`EXPLAIN ANALYZE`）：

| 查询形态 | 执行时间 | 走的是什么 | 诊断 |
| --- | --- | --- | --- |
| 关键词（title/company ILIKE） | **81 ms** | `jobs_v3_active_title_trgm_idx` bitmap | ✅ 三元组索引有效 |
| `direction='Finance' + country='US'` | **275 ms** | Parallel Index Scan `jobs_v3_audience_active_idx`，扫 139,256 buffers | ❌ 没吃到方向/国家索引，≈全表 |
| `workplace_type ILIKE 'remote'` | **268 ms** | 同上，全表扫 | ❌ 前缀模糊匹配用不了 btree |
| 一次 facet 计数（country GROUP BY） | **292 ms / 139k buffers** | 全表扫 + HashAggregate | ❌ 每请求算一次就是 300ms 起步 |
| 全库 facet 构建（6 个维度） | **~272 ms** | 全表扫 | 可接受，但**只能按同步周期跑一次**，不能按请求跑 |

对比：`job_country_filter_counts()` 现在就是这么算的——每次冷启动一次全表聚合。
列表页一旦要"每个维度带数量"，按请求算是不可行的。

---

## 四、落地方案（四层，逐层可验收）

### 第 1 层：数据层——把原始字符串折叠成稳定词表

新增迁移 [`0173_job_search_facets.sql`](../supabase/migrations/0173_job_search_facets.sql)：

- `job_employment_kind(text)` → `实习 / 校招 / 社招 / 兼职 / 合同 / unknown`
- `job_workplace_mode(text)` → `remote / hybrid / onsite / unknown`
- `job_experience_band(numeric)` → `0-1 / 2 / 3-4 / 5-7 / 8+ / unknown`
- `job_has_salary(text)` → boolean
- 视图 `jobs_search_v1`：只读投影，**不改任何源数据行**
- 表 `job_facet_counts(dimension, value, jobs)` + `refresh_job_facets()`

在生产数据上验证这套词表的覆盖率（只读跑同样的 CASE）：

| 维度 | 折叠后分布 |
| --- | --- |
| kind | 社招 323,977 · **unknown 147,278（28.5%）** · 实习 13,334 · 校招 11,228 · 合同 10,796 · 兼职 10,258 |
| mode | **unknown 290,966（56%）** · onsite 90,491 · remote 80,827 · hybrid 54,587 |
| band | **unknown 244,335（47%）** · 5-7 78,124 · 8+ 61,480 · 2 60,649 · 3-4 53,434 · 0-1 18,849 |

注意 kind 的 unknown 仍有 28.5%：那 14 万个 `未知` 是上游就没给，**不是我们解析失败**。
这决定了 UI 措辞：不能写"实习/校招/社招"三选一，要写"岗位类型（可含未分类）"，并允许用户显式包含 unknown。

### 第 2 层：查询层——等值 + 复合索引 + 游标分页

把谓词从 `ILIKE '%remote%'` 换成 `workplace_mode = 'remote'`，并建表达式索引：

```sql
create index concurrently jobs_v3_active_country_kind_posted_idx
  on public.jobs_v3 (country_code, job_employment_kind(job_type), posted_at desc nulls last, id desc)
  where is_active;
```

> ⚠️ 生产执行时必须用 `CONCURRENTLY` 且**不能放在事务里**（迁移文件里写的是普通 `create index`，
> 上线时由 DBA 单独跑，或接受短暂写锁）。640k 行，单索引预计几十秒。

分页改成 `(posted_at, id)` 游标：

```sql
where (posted_at, id) < (:last_posted_at, :last_id)
order by posted_at desc nulls last, id desc
limit 20
```

深翻页不再随页数变慢（现在 `offset` 翻到第 20 页就是 400 行之后的全表排序）。

### 第 3 层：计数层——预计算，按需刷新

- `refresh_job_facets()` 在每次岗位同步结束后跑一次（约 272ms，异步，无锁风险）。
- `GET /api/jobs/facets` 只读 `job_facet_counts`（一次主键扫描，< 20ms），配 `Cache-Control: private, max-age=300`。
- 计数是**全库计数**，不是"当前筛选组合下的计数"。这是刻意的：组合计数要么预计算组合爆炸，
  要么每请求全表扫。竞品同样只返回总数（`jobNum`），不给每个 facet 的组合计数。

### 第 4 层：状态层——一份契约，三处复用

新增 [`src/lib/job-filter-params.ts`](../src/lib/job-filter-params.ts)，把 URL ⇄ 类型 ⇄ 存储谓词收在一处：

```
?q=backend&kind=实习,校招&mode=remote,hybrid&band=0-1
 &country=US,GB&continent=north_america&sponsor=yes&salary=1&posted=7d&sort=posted&page=1
```

规则（已有断言覆盖，`tmp/check-job-filters.ts` 全绿）：

1. 未知值**丢弃不报错**——旧链接降级为"无该条件"，而不是 400；
2. 去重、限长（q ≤ 120 字符、多变体 ≤ 20 个）、`limit` 夹在 1–50；
3. 国家码统一大写、只收两位字母；
4. 只序列化非默认值，默认状态 URL 干净（`''`）；
5. `posted` 的相对时间在服务端用**注入的时钟**解析成绝对时间，保证可测试。

---

## 五、接口契约（改完之后）

```
GET /api/jobs?q=&kind=&mode=&band=&country=&continent=&sponsor=&salary=&posted=&sort=&page=&limit=
GET /api/jobs/facets            → { employment_kind: [{value,jobs}], workplace_mode: [...], ... }
```

- 列表返回：`{ jobs: [...], pagination: { total, total_is_estimate, next_cursor } }`
- 筛选参数与响应字段同名同义，前端不需要二次翻译
- 保留旧参数（`job_type`/`sponsorship`）一个发布周期做兼容，之后删除

---

## 六、分阶段落地

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| **P0**（本次已交付草稿） | 0173 迁移 + `job-filter-params.ts` + 契约断言 | 迁移可在预发跑通；断言全绿；词表分布与本文一致 |
| **P1** | 应用迁移（需批准）+ `/api/jobs` 切到新谓词 + `/api/jobs/facets` | `country+kind+mode` 查询计划不再全表扫；facet 接口 < 20ms |
| **P2** | 前端接 URL 状态（列表页已有 `FilterSelect`/`BrowseRail`）+ 计数显示 | 刷新/分享/后退都保持筛选态 |
| **P3** | 修 `direction`（按标题+技能重新归类，跑批 dry-run 后回填） | Finance 从 54% 降到合理区间，抽样 100 条人工核对 |
| **P4** | 薪资数值化（`salary_min/max` + 币种/周期） | 覆盖率从 14% 提升后，再开薪资滑块 |

---

## 七、明确不做

1. **不做每请求的组合 facet 计数**（300ms/次，且组合爆炸）。
2. **不在 `direction` 修好前暴露方向作为主筛选**——它现在是垃圾桶，暴露即误导。
3. **不做"Sponsor 友好"= 会担保**的措辞：`yes` 只有 0.94%，`unknown` 92%，只能说"明确注明提供担保"。
4. **不用市场均价去补空缺薪资**——那是基准数据（`job_salary_benchmarks`），不是岗位字段，两者不能混进筛选。
5. **不引入 Elasticsearch**：500k 行 + 4 个索引在 Postgres 里够用，多一套系统只是多一处不一致。
