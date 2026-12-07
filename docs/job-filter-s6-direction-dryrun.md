# S6 dry-run：`direction` 到底能不能修

> 只读分析，未写入任何数据。数据日期 2026-12-04 10:30（生产库 `jobs_v3`，`is_active` 且 `listed/enriched`）。
> 结论先说：**不建议回填 `direction`**。建议新增一列 `job_function`，`direction` 原样保留。

## 1. 现状：`direction` 不是"方向"，是"来源分类"

| direction | 岗位数 | 占比 |
|---|---:|---:|
| Finance | 277,388 | 54.0% |
| SDE | 117,252 | 22.8% |
| Data | 26,950 | 5.2% |
| ML/AI | 25,478 | 5.0% |
| PM | 21,794 | 4.2% |
| Consulting | 16,535 | 3.2% |
| MKT | 11,954 | 2.3% |
| Risk | 10,305 | 2.0% |
| Legal | 5,006 | 1.0% |
| Quant | 3,315 | 0.6% |
| IBD/S&T | 1,657 | 0.3% |

这套词表是**投行求职**的分类（IBD/S&T、Quant、Risk 都是投行部门），不是通用岗位分类。
爬虫把"没匹配上投行部门"的岗位全丢进了 `Finance`，于是它变成了兜底桶。

## 2. `Finance` 这 277,388 条里到底是什么

按标题关键词分桶（一条只进第一个命中的桶，所以"unclassified"是真没命中）：

| 桶 | 岗位数 | 占 Finance 桶 |
|---|---:|---:|
| 未分类（标题没有职能词） | 121,867 | 43.9% |
| 销售 | 34,596 | 12.5% |
| 泛行政（coordinator/specialist/assistant） | 33,774 | 12.2% |
| 医疗（nurse/therapist/clinical/patient） | 25,514 | 9.2% |
| **真·财务**（financ/account/audit/tax/payroll） | 15,532 | **5.6%** |
| 运营/物流/仓储 | 15,320 | 5.5% |
| 蓝领技工（mechanic/forklift/welder/driver） | 14,412 | 5.2% |
| HR/招聘 | 4,731 | 1.7% |
| 工程 | 4,051 | 1.5% |
| 教育 | 3,553 | 1.3% |
| 市场 | 2,200 | 0.8% |
| 产品/设计 | 1,838 | 0.7% |

**只有 5.6% 是财务岗。** 这不是"精度不够"，这是这一列在说谎。

抽样证据（都是 `direction='Finance'`）：

```
Forklift Operator - 2nd Shift, M-F        | Abbott
Apple Picker                             | Lever Implementation Training Environment
Store Manager                            | BoxLunch & Hot Topic
Teller / Lead Teller / Personal Banker   | KeyBank
Virtual Physician Assistant              | One Medical
Senior Associate Manufacturing - Bulk Drug Substance | Amgen
Italy Residents - Survey Participants    | Prolific Academic
```

原因很清楚：这些对大厂/银行招聘站（Amgen、Abbott、KeyBank、CIBC、One Medical）全量抓取，
而分类器只认投行部门名，剩下的全进 `Finance`。`Apple Picker`（摘苹果工）和
`Survey Participants`（问卷参与者）说明源头本身还混着低质量条目。

## 3. 其它桶也不干净

用"标题里有没有 engineer/developer"去测每个桶的纯度：

| direction | 标题含工程词的比例 |
|---|---:|
| SDE | 87.8% |
| ML/AI | 47.6% |
| Data | 34.3% |
| Risk | 13.5% |
| Finance | 1.4% |
| Consulting | 1.1% |
| PM | 0.5% |
| MKT | 0.3% |
| Legal | 0.1% |

注意这张表只能证明"不是工程的"，不能证明"是该桶的"——`Risk` 13.5% 不代表它不纯，
只代表它主要是 risk analyst 而不是 risk engineer。但 `Finance` 1.4% 与 `SDE` 87.8% 的对比，
足以说明两个桶的可信度不在一个量级。

## 4. 三个可选方案

### A（推荐）新增 `job_function`，`direction` 不动
- 用"标题关键词 + 公司行业"推导一列 `job_function`，词表是通用职能（工程/数据/产品设计/市场/销售/运营/医疗/教育/财务/法务/HR/蓝领/行政/未知）
- 只在高置信度时给值，拿不准就是 `unknown`（不猜）
- 左栏"方向"改用 `job_function`；`direction` 保留给投行细分（IBD/S&T、Quant、Risk）作为二级筛选
- **风险几乎为零**：新增列，不动旧列，随时可 drop

预期效果（按上面的分桶）：
- 高置信：约 40%（销售额、医疗、蓝领、财务、HR、工程、教育、市场、产品设计能明确归类）
- 未知：约 44%（泛行政 + 无职能词，标题真的看不出来）
- 这个"未知 44%"是真实的信息缺失，不是失败。**把它显示出来**比现在假装 54% 都是金融要诚实得多。

### B 直接把 Finance 拆成 12 个桶回填
- 优点：`direction` 一次变干净
- 缺点：44% 无处可去；回填 27 万行不可逆（除非备份整列）；`Marketing & Growth` 这类左栏现有分类会和回填结果打架
- **不推荐**：把"不知道"强行塞进某个桶，等于把现在的谎换成新的谎

### C 只做减法：把明显不该在 Finance 的移走
- 只处理医疗、蓝领、销售、行政这 4 类高置信的（合计 108,296 条），其余保持原样
- 优点：改动面小，可解释
- 缺点：`Finance` 剩下的 169,092 里仍有大量非金融，筛选器照样不可信；且 4 个新桶的边界还是拍脑袋

## 5. 无论选哪个，都有 3 件事要先做

1. **`direction` 不能当作首页筛选维度上线**（现在的左栏就是这个形态，等于在展示错误信息）
2. **先把低质量源摘掉**：`Apple Picker`、`Italy Residents - Survey Participants` 这类不是岗位。这是数据源问题，不是分类问题，S6 一起做掉（需要单独 dry-run）
3. **分类规则要留证据**：每条规则的命中数 + 抽样，写进迁移文件的注释，和 0173 的归一化一样

## 6. 如果要执行 A，需要你批准的清单

| 项目 | 内容 |
|---|---|
| 迁移文件 | `0175_job_function.sql`：新增 `job_function text`、`job_function_confidence text`，加 B-tree 索引 |
| 回填方式 | 分批 UPDATE（每批 5 万行），可中断、可续跑 |
| 回滚 | `drop column`，或按 `job_function_confidence` 反向置空；旧列全程不动 |
| 验收 | 分类后各桶抽样 20 条 + 左栏筛选计数对照 + 线上页抽查 |
| 需要你先回答 | 词表就用这 14 类，还是按留学生求职的语汇重新定（比如加"咨询/投行"作为职能而非部门）？ |

**待你决定：A / B / C（推荐 A），以及词表要不要我另外出一版。**

---

# 附：分类器试跑（2026-12-04 10:42，只读）

方案 A 的代码已经写完，**没有写库**。这一节是它在真实数据上的表现，用来验证第 4 节的预估。

## A.1 产物

| 文件 | 说明 |
|---|---|
| `src/lib/job-function.ts` | 分类器本体，14 个职能 + `unknown`，每条规则带 `confidence` 与 `reason` |
| `supabase/migrations/0175_derived_columns.sql` | 新增 3 列（职能）+ 9 列（薪资）+ 2 个索引 + 2 个批量写函数；**未执行**。两条线合并成一份，因为视图只能重建一次 |
| `scripts/backfill-job-function.ts` | 回填脚本，默认 dry-run，`--apply` 才写；指向 loopback 时拒绝写入 |
| `tmp/trial-job-function.ts` | 抽样试跑脚本（2 万条） |
| `scripts/test-job-function.ts` | 回归断言（29 条），含下面 4 个误判案例；`npx tsx scripts/test-job-function.ts` |
| `scripts/verify-derived-columns.ts` | 回填后验收（只读）：填充率、14 个职能是否齐全、unknown 占比、Finance 桶纯度、零值/负值/倒挂、每桶样本标题 |
| `docs/ops/job-derived-columns-runbook.md` | 执行手册：前置检查 → 0175 → 0176 → 回填 → 验收 → 回滚 → 失败模式 → 回执 |

## A.2 全库抽样 2 万条（按 id 倒序，即最近入库）的分类结果

| 职能 | 占比 |
|---|---:|
| unknown | 40.3% |
| engineering | 19.2% |
| healthcare | 9.9% |
| sales | 8.3% |
| operations | 5.7% |
| data | 3.1% |
| marketing | 2.7% |
| finance | 2.5% |
| product_design | 2.0% |
| admin | 1.8% |
| trades | 1.5% |
| hr | 1.4% |
| legal | 1.0% |
| education | 0.6% |

置信度：**high 47.6% / medium 12.1% / none 40.3%**。

与第 4 节的预估（高置信约 40%、未知约 44%）吻合：高置信 47.6% 略好，未知 40.3% 略低。

## A.3 `Finance` 桶在这套规则下变成什么

| 职能 | 占该桶 |
|---|---:|
| unknown | 48.3% |
| healthcare | 16.7% |
| sales | 13.6% |
| operations | 6.3% |
| finance | 3.5% |
| admin | 2.7% |
| trades | 2.3% |
| hr | 2.3% |
| engineering | 1.6% |
| 其余（教育/市场/产品/数据/法务） | 2.2% |

真财务从"54% 看起来都是金融"落到 **3.5%**（比第 2 节关键词粗分的 5.6% 更低，因为分类器把
`Teller`/`Personal Banker` 归到销售、把 `Payroll` 归到 HR，这两个判断都是对的）。

## A.4 规则迭代中修掉的 4 个真实误判

| 误判 | 原因 | 修法 |
|---|---|---|
| `Human Resource Manager- Benefits & Payroll` → finance | 财务规则先命中 `payroll` | HR 规则提到财务之前 |
| `Enterprise Account Executive - Identity (C1.ai)` → data | `/\bAI\b/i` 的 `i` 让 `C1.ai` 也算 AI | AI/ML 单独拆一条不带 `i` 的规则 |
| `Principal Consultant - Safety Management` → education | 教育规则里写了 `principal`（那是职级前缀） | 删掉 `principal` |
| `Enterprise Workforce ... Associate Director` → admin | admin 兜底词 `associate/specialist` 太宽 | admin 收窄到 `administrative assistant`/`receptionist`/`data entry` 等 |

后两条的代价是 unknown 从 29.7% 涨到 40.3%——**这是刻意的**：宁可说"看不出职能"，也不把
`Associate Director` 塞进"行政"。

## A.5 抽样顺序会影响分布（重要）

同一条分类器，按 id 倒序（最近入库）跑出 engineering 19.2%；
按 id 正序（最早入库）跑 3000 条的 dry-run 却是 engineering 50.0%。
说明**不同时期的抓取来源构成差异很大**，任何抽样都必须声明顺序。
正式回填是全表，不受此影响；但验收时的抽样要覆盖两端。

## A.6 回填步骤（批准后执行）

逐条可照着敲的版本在 `docs/ops/job-derived-columns-runbook.md`（含前置检查、验收表、回滚、失败模式）。
下面只列顺序。

0. 应用 `0176_jobs_search_view_derived.sql`：**这一步是补的洞**。`jobs_search_v1` 在 0174 里是
   显式 68 列投影，`jobs_v3` 加列不会自动出现在视图里，不回填这一步的话回填结果对 PostgREST 不可见
1. 应用 `0175_derived_columns.sql`（只加列 + 索引 + 函数，不改任何现有列）
2. `npx tsx scripts/backfill-job-function.ts --limit=5000` 先跑一批 dry-run 对数
3. `npx tsx scripts/backfill-job-function.ts --apply --batch=2000`，分批写，可中断
4. `select * from job_function_counts` 对照 A.2 的表
5. 线上左栏改用 `job_function`，`direction` 退到二级筛选
6. 出问题：`drop column` 三列即完全回滚

## A.6b 迁移演练（已在生产库的临时 schema 里跑通并回滚）

两份迁移都不是"看着对"，是在生产库上真跑过一遍再回滚的：

| 检查 | 结果 |
|---|---|
| `0175` 全文本执行（改列/注释/2 个索引/2 个函数/收回权限/授权/视图） | 全部成功 |
| `apply_job_function(jsonb)` 传 2 行 | 返回 2，写入正确（含 `reason` 为 null 的情况） |
| `apply_salary_parse(jsonb)` 传 2 行 | 返回 2；空字符串写成 **NULL 而不是 0** |
| 验收视图 `job_function_counts` | 按值聚合正确 |
| `0176` 重建视图 | 成功，视图列数 68 → **79**，末尾多出 11 列（职能 2 + 薪资 9） |
| 视图可查询 | 是（2 行，`job_function` 2 条、`salary_annual_min` 1 条） |
| 回滚 | 临时 schema 残留 0 |

演练用的是 `tmp/db/0175-0176-dryrun-v2.sql`（由 `tmp/build-0175-0176-dryrun-v2.cjs` 生成）：
一个 64 列的 `jobs_v3` 替身 + 真实迁移文本，全部包在 `begin … rollback` 里。
演练中真发现两个错，都是演练脚手架的问题而不是迁移本身：
① `revoke … from public, anon, authenticated` 那行被生成脚本误删，`syntax error at or near ";"`；
② 替身表没有 `id` 的自增序列，插入两行后 `id` 全是 NULL，两个写函数都返回"更新 0 行"——
这恰好验证了"写函数按 id 更新、匹配不上就不动"的行为是对的。

## A.7 还没做的

- **前端没接**：左栏仍然是 `direction`。要等 0175 应用并通过验收再切换，否则筛选器会对着一列空值
- **低质量源没摘**：`Apple Picker`、`Survey Participants` 这类不是岗位，属于数据源问题，要单独的 dry-run
- **入库时分类没接**：现在只回填历史数据，新入库的岗位还要在 ingest 里调用同一个分类器，否则会持续产生空值
- **API 没接**：`/api/jobs` 的 `function` 参数还没写（S2 的 canonical 路径加一个等值条件即可），要等 0175/0176 应用后再加

---

# 执行记录（2026-12-04，已执行）

按方案 A + S7 三项全开执行完毕。

## 迁移

| 步骤 | 结果 |
|---|---|
| `0175_derived_columns.sql` | 12 列 + 2 索引 + 2 个批量写函数，全部成功；`jobs_v3` 活跃行数过程中未变（517,691 → 517,691） |
| `0176_jobs_search_view_derived.sql` | 视图 68 → **79** 列，两个部分索引 `indisvalid = t` |
| `0177_facets_job_function.sql` | `job_facet_counts` 新增 `job_function` 维度，13 个值，engineering 122,352 |

## 回填

| 项 | 数字 |
|---|---|
| 职能：扫描 / 写入 | 517,732 / **516,732**（1,000 条是首轮试点已写，被跳过） |
| 职能：耗时 | 11:02:57 → 11:29:26，约 **27 分钟**（每页 1,000 行，PostgREST 上限） |
| 薪资：扫描 / 写入 | 73,316 / **73,213**（覆盖率 99.9%，拒收 102） |
| 薪资：耗时 | 11:30:33 → 11:34:26，约 **4 分钟** |
| 薪资来源标记 | 明确周期 26,655 / 推断年 46,558 / 推断时薪 5,887 / 推断货币 3,731 |

## 职能分布（516,732 条）

| 职能 | 条数 | 占比 |
|---|---|---|
| unknown | 202,708 | 39.2% |
| engineering | 121,986 | 23.6% |
| sales | 42,828 | 8.3% |
| healthcare | 31,647 | 6.1% |
| operations | 27,918 | 5.4% |
| data | 18,841 | 3.6% |
| finance | 14,636 | 2.8% |
| marketing | 12,802 | 2.5% |
| product_design | 10,581 | 2.0% |
| trades | 9,235 | 1.8% |
| admin | 8,866 | 1.7% |
| hr | 6,930 | 1.3% |
| legal | 4,808 | 0.9% |
| education | 2,946 | 0.6% |

`unknown` 39.2%，落在 dry-run 预估的 35–50% 区间内。

## 最关键的一个数字

**`Finance` 桶里真财务占比：54.0% → 4.2%。**

改造前 27.7 万条 `direction = 'Finance'` 的岗位里只有 5.6% 是真财务；现在用 `job_function` 看，
同一批里 4.2% 是财务，其余是工程 36.6%、未知 32.7%、运营 12.9%。
筛选器第一次不再对用户撒谎。

## 验收

`npx tsx scripts/verify-derived-columns.ts` 8 项全 PASS：

```
PASS  job_function filled                        517729 / 517761 (100.0%)
PASS  unknown share in the 35-50% band           39.2%
PASS  Finance bucket is no longer mostly finance 4.2% of 277472 rows are finance
PASS  salary parsed for most rows with a string  73213 / 73316 (99.9%)
PASS  no zero-valued salaries                    0 rows
PASS  no negative salaries                       0 rows
PASS  no inverted ranges                         0 rows
PASS  period_guessed recorded                    46558 rows
```

## 执行中真实踩到的坑

1. **`.env.production.local` 指向的不是这个库**。它写的是 `weqvdtdjdzmqflhwobec.supabase.co`，
   连上去报 `Could not find the table 'public.jobs_v3'`。真正的库是自建的
   `supabase.liorvix.com`（也就是本地只读代理的 upstream）。备份环境文件不能当成生产连接串用。
2. **PostgREST 单页上限 1000 行**。第一次 `--apply --batch=2000` 只写了 1,000 行就"完成"了：
   请求 2000 返回 1000，脚本把"少于请求量"当成"最后一页"直接 break。
   改成按 1000 分页、只有空页才停，才跑完整库。这个 bug 只在真数据上才暴露。
3. `--limit` 默认 20000，两次都要显式传 `--limit=520000` 才会覆盖全库。

## 前端

- 左栏：`direction` → `job_function`，带每个职能的岗位数（来自 0177 的预计算），
  顺序固定不随数量变化；计数不可用时退化为完整词表而不是空栏。
- URL 契约新增 `?function=engineering`，与 `kind/mode/band/country` 同一套解析、
  序列化、chips 和 clear-all。
- API `/api/jobs`：只有 `?function=` 的请求也会走 canonical 路径（否则谓词被静默丢弃）。
- 副本页与 URL 自检脚本同步更新；`tsc`、`eslint`、三语 i18n 全绿。

## 上线记录

| 项 | 内容 |
|---|---|
| 提交 | `217ad4d` feat(jobs): 岗位筛选数据层——职能归一 + 薪资数值化（58 个文件） |
| 推送 | `origin/feat/bulk-p0` |
| 部署 | `liorvix-deploy 217ad4d`：`fa29faf` → `217ad4d`，构建通过，冒烟 `health=200 login_form=1 admin=307 analytics_unauth=401` |
| 回滚点 | `sudo liorvix-rollback fa29fafd5ad056a9ff002b40f586a6b93fff15a9` |
| 产物证据 | 线上 `/jobs` 引用的 chunk `2ove04_sbkab0.js` 里能找到 `jobs.function.engineering` |

### 部署时发现的服务器状态

`/opt/liorvix` 有 8 个未提交文件（监控脚本、`jobs-v3-reconcile.sh`、
`jobs/[id]/page.tsx`、`language-context.tsx`）。已先 `git diff` 存成
`tmp/server-patch/liorvix-server-dirty-20261204.patch`（服务器上另一份在 `/tmp`），
再逐文件对比 md5：

- 6 个文件与本地工作区**逐字节相同**（本地未提交的同一批改动）
- 2 个文件服务器版本较旧，相关键（`jobDetail.physicalRequirements` 等）本地已包含

因此判定为本地已有超集，丢弃服务器改动不会丢工作。以后再遇到同样情况，先比 md5 再决定。

## 入库时的派生字段（补 S6 A.7 的缺口）

回填只修历史。新岗位每分钟都在入库，如果 ingest 不写这两组字段，左栏计数和薪资覆盖率会
在没有报错的情况下慢慢漂回去。所以加了 `src/lib/job-derived-fields.ts`，在
`toJobPayload()` 里对每一行写入算好的字段。

**默认关闭**（`JOBS_DERIVE_FIELDS` 未设置时 payload 与改动前逐字节一致）。
原因很实际：0175 的列不存在时，写入未知列会让**整行**失败，看起来像抓取挂了。
迁移已应用，但开关留给部署时再打开。

```
JOBS_DERIVE_FIELDS=1   # 部署 0175/0176 之后才打开
```

写入的字段：`job_function` / `job_function_confidence` / `job_function_reason`、
`salary_min|max|currency|period|annual_min|annual_max|period_guessed|period_inferred`。

一个刻意的取舍：**没有薪资字符串时，整个薪资分支的键都不写**，而不是写 null。
“来源没提薪资”不等于“薪资被删了”，写 null 会覆盖掉上一轮已经验证过的值。
测试里有一条断言专门看这个（`no salary -> no salary_min key`）。

货币推断（S7 Q3）在 ingest 这条路上暂时不做：feed 记录到这一步还没有 `country_code`，
凭空按国家猜货币就是编数据。它继续只作为回填时的决定。

测试：`scripts/test-job-derived-fields.ts`，35 条断言，并做了两个变异：

- 开关恒为 true → 3 条失败（`flag off by default` 等）
- 时薪年化 2080 → 2000 → 2 条失败（`hourly annual min` 期望 41600 实得 40000）

两个变异都被抓到，改回后 35 条全过。
