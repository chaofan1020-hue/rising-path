# F 组：生产库字段覆盖率与准确度（按来源拆分）（2026-12-14）

> 性质：**只读**审计。全程 `BEGIN READ ONLY` 事务，未执行任何写操作、未跑 backfill / sync / close / maintenance 脚本。
> 数据源：`.env.production.local` 的 `SUPABASE_DB_URL`（Supabase 项目 `weqvdtdjdzmqflhwobec`，pooler `aws-0-us-west-1`）。
> 核对时点：2026-12-14 11:23–11:55 (+08:00) / 2026-12-14 03:23–03:55 UTC。
> 报告内不含任何密钥或连接串。

## 0. 结论摘要

1. **连的确实是生产库，但它已经停更 21 天**。`current_database()=postgres`、PostgreSQL 17.6、`jobs` 23.06 万行 / 在招 11.41 万行，全部 `source_system='collector_feed'`。然而 `max(created_at)=2026-11-23 07:19Z`、`max(updated_at)=08:17Z`，**距核对时点 21 天零写入**。所以「最近 7 天新增批次」在库里是 **0 条**；本报告改用**快照最后 7 天（11-17~11-23）**的 15,898 条新增做「新鲜批次」对照。证据类型：DB row。
2. **字段覆盖率高度依赖来源，全库平均值没有意义**。薪资从 lever/avature 的 **0.0%** 到 workday 的 **37.9%**、greenhouse 的 **28.2%**；工作方式从 avature **8.6%** 到 ashby **85.4%**；雇佣类型从 eightfold **6.4%** 到 ashby **100%**。全库口径（薪资 26.2%、工作方式 35.4%、经验 71.8%、截止 1.02%）是把 37.7% 的 workday 和 36.2% 的 official_other 平均出来的，不能用来指导修复。证据类型：DB aggregate。
3. **截止日期是结构性缺口，不是普遍缺失**：workday 0.8%、greenhouse 0.3%、oracle 1.0%、eightfold 2.5%，而 **smartrecruiters / ashby / lever / linkedin / avature 五家恒为 0.0%（共 11,800 条在招）**。这五家的连接器压根没取 `valid_through`，属于「源里可能有、我们没提」的可修项。证据类型：DB aggregate。
4. **值污染比缺值更危险（会把错值给用户）**：`workplace_type` 有 26+ 种写法（`Onsite/onsite/OnSite/on-site/On-Site/on site/Onsite Only`…），其中 **963 条混入了多行正文**（典型：`Toronto, Ontario, Canada\nHours:\n37.5\nLine of Busin`，158 条）；`employment_type` 有 **700 条**同类污染（典型：`Regular (PERM)\nRemote Work Available: No\nCompany D`，集中在 smartrecruiters 537 条）；**168 条经验区间是反转的**（`min=5.0 > max=1.0`）。证据类型：DB row。
5. **准确度抽样确认了 3 类真错、1 类陈旧**：源站有薪资而库为空 1 条（greenhouse `230841` Anduril，页面含 `$147,000`–`$213,000`，库 `salary_range=null`）；源站 404 而库仍 `is_active=true` 1 条（ashby `230823` Saronic）；`workplace_type=Remote` 但源文写 `Remote Work Available: No` 2 条（smartrecruiters `230831/230832`）；另有 766 条 `valid_through` 已过期仍在架。14 次线上抓取中 1 次 404、2 次 JS 空壳（oracle）记为「不可核对」而非「错」。证据类型：live payload + DB row。
6. **本库没有来源列**：`jobs` 表不存在 `vendor` / `ats` / `board` / `source_type` 列，本报告的来源维度全部由 `source_url`（回退 `job_url`）**主机名反推**。36.2%（41,246 条）落在 `official_other`，无法再细分到 `connectors.py` 的具体类——这本身是「按来源归因」这件事的硬限制。证据类型：information_schema + 推导。

## 1. 环境确认与采集器清单

### 1.1 环境（必读，先说清连的是谁）

| 项 | `.env.production.local` | `.env.local` |
|---|---|---|
| 目标 | Supabase `weqvdtdjdzmqflhwobec` | `http://127.0.0.1:<本地端口>` |
| `SUPABASE_DB_URL` | pooler `aws-0-us-west-1.pooler.supabase.com:6543`，user 前缀 `postgres.<项目ref>`，密码已设 | host 含 `127.0.0.1`，本地 dev |

- 本轮**连的是生产**（`weqvdtdjdzmqflhwobec`），连接成功、耗时 1.5 s，`current_database()=postgres`、`version()=PostgreSQL 17.6`、`rolsuper=false`（非超级用户）。所有查询包在 `BEGIN READ ONLY` 里，只发 `SELECT`。
- **本库不存在 `jobs_v3`**：`information_schema.tables` 里作业表只有 `jobs`（基表）与 `jobs_listing`（视图，`jobs` + 地区映射函数，无额外字段）。`scripts/audit-jobs-fields.ts`、`scripts/audit-job-field-phase1.ts` 里写的 `jobs_v3` 在这个项目里查不到，跑那两条脚本会直接报 relation 不存在。**建议后续脚本按 `AUDIT_JOBS_TABLE` 环境变量切换**（`audit-jobs-fields.ts` 已支持该变量，默认值需从 `jobs_v3` 改成 `jobs`）。
- 本库也**没有** `country_code`、`company_profile`、`requirements_structured`、`first_seen_at` / `last_seen_at` 这些 12-08 基线用到的列。`docs/job-field-coverage-report.md` 的 `country_code 90.21%`、`公司简介正文 ~35%`、`结构化要求 60%` 等结论**无法在本库复核**，它们来自旧 API `127.0.0.1:5200` 背后的另一套库（该库 12-08 报 517,732 条，本库 230,550 条，不是同一个实例）。这是本报告与基线数字不可直接相减的根本原因。

### 1.2 快照口径

| 指标 | 值 | 说明 |
|---|---|---|
| `jobs` 总行数 | 230,550 | 全部 `source_system='collector_feed'` |
| 在招（`is_active`） | 114,086 | |
| 已关闭（`is_closed`） | 116,464 | **恒等于非在招**：`is_active=false` 的行 100% `is_closed=true`，反之 `active_and_closed=0` |
| 公司数 | 169 | `count(distinct company)` |
| `min/max(created_at)` | 2026-08-21 / **2026-11-23 07:19Z** | 停更 21 天 |
| `max(updated_at)` | 2026-11-23 08:17Z | 同上 |
| `max(last_verified_at)` | 2026-11-23 07:19Z | 在招行 100% 有值，但 **113,968/114,086（99.9%）已超 21 天** |
| 表体积 | 4,227 MB（heap 406 MB + TOAST） | 正文表，故任何 `description` 全表扫描都极慢（单次约 200–300 s），本报告正文类指标改用 `TABLESAMPLE` |

「最近 7 天新增」在冻结库里恒为 0，因此下文用 **`created_at >= 2026-11-17` 的 15,898 条**（占在招 13.9%）代表「最新一批」，与全库存量对照。这个替代口径必须跟着数字一起引用，否则会被误读成「当前采集现状」。

### 1.3 采集器清单（来源维度 = URL 主机名反推）

| vendor | 在招 | 占比 | 主机样本 | 对应 `deploy/collector/connectors.py` |
|---|---|---|---|---|
| workday | 43,002 | 37.7% | `*.myworkdayjobs.com`（`globalhr.wd5` 4,651、`ngc.wd1` 3,970、`citi.wd5` 2,069…） | Workday L2579 |
| official_other | 41,246 | 36.2% | `www.amazon.jobs` 16,904、`careers.ibm.com` 4,894、`jobs.apple.com` 3,461、`www.google.com` 2,105、`apply.careers.microsoft.com` 1,579、`www.metacareers.com` 1,218、`www.accenture.com` 1,026、其余长尾 | Amazon L3049 / Google L3358 / Microsoft L3512 / Apple L3675 / Meta L3907 / IBM L4886 / Accenture L4080 / Official L754 等，**host 无法唯一映射** |
| oracle | 9,346 | 8.2% | `jpmc.fa.oraclecloud.com` 6,095、`eeho.fa.us2.oraclecloud.com` 2,264 | OracleHCM L1183 |
| smartrecruiters | 7,904 | 6.9% | `jobs.smartrecruiters.com` | SmartRecruiters L1071 |
| greenhouse | 7,547 | 6.6% | `boards.greenhouse.io` 6,345、`job-boards.greenhouse.io` 1,202 | Greenhouse L916 |
| ashby | 3,215 | 2.8% | `jobs.ashbyhq.com` | Ashby L1040 |
| eightfold | 1,145 | 1.0% | `morganstanley.eightfold.ai` 等 | Eightfold L2284 |
| lever | 294 | 0.3% | `jobs.lever.co` | Lever L1021 |
| linkedin | 248 | 0.2% | `linkedin.com` | **无对应 connector**，疑似 PublicFeed / Rss 流入，待查 |
| avature | 139 | 0.1% | `*.avature.net` | Avature L1483 |
| **合计** | **114,086** | 100% | | 十类之外无剩余 |

未出现在在招集合里的 ATS：Phenom、ICIMS、Taleo、SuccessFactors、Jobvite、Brassring、Jobgether、Avature 之外的 B 组（TalentBrew / Beesite / TalentGateway / McKinsey / Bain / GoldmanSachs 等）——要么 0 条，要么被 `official_other` 吸收后无法区分（McKinsey / GoldmanSachs 的 `official` 类被归入 `official_other`）。

## 2. 字段覆盖矩阵

### 2.1 全库在招（分母=该来源在招条数）

| 来源 | 在招 | 薪资 | 截止日期(任意) | 截止日期(未过期) | 工作方式 | 雇佣类型 | 雇佣类别有效 | 经验(数值) | 地区 | posted_at | Sponsor 有结论 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| workday | 43,002 | 37.9% (16,281) | 0.8% (328) | 0.2% (89) | 36.9% (15,881) | 43.0% (18,493) | 94.7% (40,741) | 73.1% (31,415) | 100.0% | 100.0% (43,000) | 1.5% (648) |
| official_other | 41,246 | 23.3% (9,604) | 1.7% (685) | 0.5% (213) | 32.6% (13,459) | 54.7% (22,562) | 73.5% (30,336) | 71.2% (29,361) | 100.0% | 92.1% (37,967) | 2.8% (1,164) |
| oracle | 9,346 | 6.0% (564) | 1.0% (96) | 0.5% (49) | 10.9% (1,020) | 64.1% (5,989) | 86.3% (8,063) | 68.4% (6,393) | 100.0% | 100.0% (9,346) | 0.3% (32) |
| smartrecruiters | 7,904 | 12.1% (959) | **0.0%** (0) | 0.0% (0) | 39.5% (3,123) | 74.1% (5,853) | 96.9% (7,662) | 61.1% (4,827) | 100.0% | **0.0%** (0) | 0.2% (18) |
| greenhouse | 7,547 | 28.2% (2,125) | 0.3% (21) | 0.2% (13) | 45.9% (3,461) | 87.4% (6,594) | 94.9% (7,162) | 86.6% (6,537) | 100.0% | 100.0% (7,547) | 5.5% (412) |
| ashby | 3,215 | 7.6% (243) | **0.0%** (0) | 0.0% (0) | **85.4%** (2,746) | 100.0% (3,215) | 100.0% (3,215) | 72.7% (2,337) | 100.0% | 100.0% (3,215) | 0.3% (10) |
| eightfold | 1,145 | 12.1% (138) | 2.5% (29) | 2.5% (29) | 15.9% (182) | **6.4%** (73) | 76.0% (870) | 60.8% (696) | 100.0% | 100.0% (1,145) | 0.0% (0) |
| lever | 294 | **0.0%** (0) | 0.0% (0) | 0.0% (0) | 100.0% (294) | 9.2% (27) | 46.6% (137) | 12.6% (37) | 100.0% | 99.7% (293) | 0.0% (0) |
| linkedin | 248 | 8.1% (20) | 0.0% (0) | 0.0% (0) | 100.0% (248) | 94.4% (234) | 99.2% (246) | 87.1% (216) | 100.0% | 100.0% (248) | 0.8% (2) |
| avature | 139 | **0.0%** (0) | 0.0% (0) | 0.0% (0) | 8.6% (12) | 13.7% (19) | 57.6% (80) | 89.9% (125) | 100.0% | **0.0%** (0) | 0.0% (0) |
| **合计** | **114,086** | **26.2%** (29,934) | **1.02%** (1,159) | **0.34%** (393) | **35.4%** (40,426) | **55.3%** (63,059) | **86.3%** (98,512) | **71.8%** (81,944) | 100.0% (114,086) | 90.1% (102,761) | **2.0%** (2,286) |

口径说明：
- `雇佣类别有效` = `employment_category` 非空且不是「未知 / unknown」。
- `经验(数值)` = `experience_min_years or experience_max_years` 非空。**每个来源的 `经验(数值)` 与 `experience_text` 非空数完全相等**（如 workday 31,415 = 31,415），说明两者同源同覆盖，不是独立信号，不要当成「多一层兜底」。
- `Sponsor 有结论` = `sponsorship ∈ {yes,no}`。全库 `unknown` **111,800（98.0%）**、`no` 2,109、`yes` 177。**`require_yes` 筛选在全库只能命中 177 条（0.16%）**。
- 薪资此处只统计「本岗明示（`salary_range` 非空）」；`salary_benchmark` 一类参考薪不在 `jobs` 表，无法统计。

### 2.2 新鲜批次（`created_at >= 2026-11-17`，快照最后 7 天）

| 来源 | 新增在招 | 薪资 | 截止 | 工作方式 | 雇佣类型 | 经验 |
|---|---|---|---|---|---|---|
| workday | 6,578 | 30.4% | 0.0% | 34.8% | 39.8% | 69.4% |
| official_other | 6,056 | 17.9% | 1.4% | 52.4% | 37.9% | 50.0% |
| smartrecruiters | 1,307 | 17.3% | 0.0% | 48.4% | 83.8% | 69.4% |
| oracle | 1,011 | 5.2% | 2.6% | 11.3% | 73.8% | 69.6% |
| greenhouse | 617 | 33.9% | 0.6% | 50.2% | 88.8% | 85.7% |
| ashby | 234 | 6.0% | 0.0% | 88.9% | 100.0% | 72.2% |
| eightfold | 72 | 15.3% | 4.2% | 27.8% | 1.4% | 52.8% |
| avature | 14 | 0.0% | 0.0% | 0.0% | 7.1% | 100.0% |
| lever | 9 | 0.0% | 0.0% | 100.0% | 0.0% | 0.0% |
| linkedin | 0 | — | — | — | — | — |
| **合计** | **15,898** | **22.6%** | **0.8%** | **42.5%** | **47.4%** | **62.6%** |

对读：新鲜批次薪资 **22.6% < 全库 26.2%**（workday 30.4% vs 37.9%、official_other 17.9% vs 23.3%），经验 **62.6% vs 71.8%**。**新入库的批次质量更差**，不是老数据拖低平均；工作方式反而更好（42.5% vs 35.4%）。所以不能用「重新采集一遍就好了」作为修复假设。

### 2.3 JD 正文（`TABLESAMPLE SYSTEM (5)`，约 5,772 行）

| vendor | 样本在招 | 正文非空 | ≥200 字 | 长度 p50 | 长度 p90 |
|---|---|---|---|---|---|
| workday | 2,080 | 96.4% | 96.4% | 6,176 | 9,254 |
| official_other | 2,062 | 99.95% | 99.95% | 3,182 | 6,825 |
| oracle | 479 | 100% | 99.8% | 3,701 | 5,947 |
| smartrecruiters | 403 | 100% | 100% | 6,011 | 8,709 |
| greenhouse | 346 | 100% | 100% | 7,274 | 9,954 |
| ashby | 203 | 100% | 100% | 5,794 | 7,936 |
| eightfold | 58 | 100% | 100% | 6,038 | 8,839 |
| linkedin | 15 | 100% | 100% | 8,524 | 12,526 |
| avature | 15 | 100% | 100% | 5,352 | 6,689 |
| lever | 11 | 100% | 100% | 1,904 | 2,465 |

- JD 正文不是瓶颈（96–100%），**唯一有空洞的是 workday 3.6%（约 1,550 条）正文为空**；lever 的 p50 只有 1,904 字（Palantir 系，源站正文本身短，属正常）。
- `requirements` 列未单独统计（本轮 `field_hygiene` 因正则语法在中途失败，未取到该项），**列为未完成项**，见 §6。

## 3. 缺陷清单（按严重度）

| ID | 严重度 | 位置 | 现象 | 证据 | 修复方向 | 预估收益 |
|---|---|---|---|---|---|---|
| F1 | P0 | 数据层 `workplace_type` | 26+ 写法并存，**963 条混入多行正文**。最高频污染 `Toronto, Ontario, Canada\nHours:\n37.5\nLine of Busin`（158 条）、`New York, New York, United States of America\nHours`（74 条），全部来自 workday（865 条） | DB row：`workplace_values` 分布 + `wp_dirty` 计数 | 解析层加值域白名单 + 多行截断；标准化层统一为 `remote / hybrid / onsite / in-office` 四值 | 直接消除 963 条错值；顺带把 26 种写法收口，前端正则兜底可以下线 |
| F2 | P0 | 数据层 `employment_type` | **700 条混入正文**：`Regular (PERM)\nRemote Work Available: No\nCompany D`，smartrecruiters 537 条（占其 6.8%）、workday 89、official_other 63、greenhouse 10、oracle 1 | DB row（`230831`、`230832` 实测） | 同上：值域白名单 + 截断，非法值置 null 而不是截断后保留 | 700 条错值 → 0（占在招 0.61%） |
| F3 | P0 | 数据层 `workplace_type` vs 源站 | `230831`/`230832`（Renesas, smartrecruiters）库中 `workplace_type='Remote'`，但同一行 `employment_type` 泄漏出的源文写着 `Remote Work Available: No` | DB row 自相矛盾 | 与 F1 同修；上线前对 `workplace_type` 加来源优先级，SmartRecruiters 只信 `remoteWorkAvailable` 字段 | 2 条已知，实际影响面未知（见 §6） |
| F4 | P0 | 数据层 `experience_min/max` | **168 条区间反转**（`min=5.0 > max=1.0`），smartrecruiters 138（占其数值经验 2.9%）、workday 15、official_other 13、oracle 1、avature 1 | DB row（`230834` AbbVie 5.0 vs 1.0） | 解析层加 `min<=max` 断言；违约时交换或置 null 并记 evidence | 168 条，且这类值会直接喂给 AI 选岗分层 |
| F5 | P1 | 数据层 `experience_text` | 文本**从词中间开始**：`230906` 起于 `ting Procedures`、`230907` 起于 `remier Banker LP role`、`230908` 起于 `n also must meet` | DB row | 抽取窗口向前回溯到句首（或按 `\n`/句号切分），避免半句 | 影响 workday 3.1 万条经验文本的可读性 |
| F6 | P1 | 采集层 `valid_through` | **smartrecruiters / ashby / lever / linkedin / avature 五家恒 0.0%**（合计 11,800 条在招），而这五家都在 `connectors.py` 里有结构化 payload（Ashby `publishedDate`/`applicationDeadline`、SmartRecruiters `releasedDate` 等） | DB aggregate | 逐 connector 按 12-07 文档「只走结构化字段」路线补 `valid_through`，不做页面文本重抓 | 若五家都能取到，截止日期全库从 1.02% → 最高 11% 量级（需先验证源字段是否存在） |
| F7 | P1 | 数据层 `sponsorship` | 有结论仅 **2.0%**（yes 177 / no 2,109），`unknown` 98.0%。比 12-08 基线的 7.91% 更差（不同库，见 §1.1） | DB aggregate | 维持「unknown 不渲染成 no」；优先做公司级历史证据，而不是逐岗抓 | `require_yes` 目前全库仅 177 条可命中，筛选器近乎失效 |
| F8 | P1 | 数据层 `posted_at` | smartrecruiters **0.0%**（7,904 条）、avature **0.0%**（139 条）、official_other 92.1%，其余 100% | DB aggregate | 这两家的 payload 里都有发布日期字段，属低成本补全 | 影响「最新岗位」排序与 `posted_older_180d` 判断，是当前 6,722 条过期岗无法自动识别的部分原因 |
| F9 | P2 | 生命周期 | **766 条 `valid_through < now()` 仍在架**（workday 239、official_other 472、oracle 47、greenhouse 8），占在招 0.67% | DB aggregate | 上下架判断加入「截止日期已过」分支（注意 runbook 禁止因字段解析异常直接改状态，需单独的显式规则） | 766 条，直接减少用户点进去发现关闭的比例 |
| F10 | P2 | 去重 | `(company, lower(title))` 相同的在招组 **9,563 个 / 35,720 行，冗余 26,157 行（22.9%）**。其中含合法多地点发布（如 Palantir 同一岗位 NY / DC 各一条） | DB aggregate | 先按 `(company,title,region)` 重算一次再定论；真正重复的再加 url 归一 | 上限 26,157 行，真实值需二次统计（见 §6） |

## 4. 准确度问题（值错了，不只是缺）

抽样方法：按来源各取 10 条在招（`row_number() over (partition by vendor order by created_at desc, id desc)`，即各来源最新 10 条），共 100 条入库样本；线上核对只对 5 个来源取 2–3 条（14 次请求，间隔 ≥1.1 s，UA `Liorvix collector audit`），遵守 00-scope §4「每 vendor ≤3 board、≤30 岗位」。

### 4.1 线上核对结果（14 条）

| vendor | 岗位 id | 抓取结果 | 核对结论 |
|---|---|---|---|
| greenhouse | 230841 | 200 / 105 KB | **错（漏字段）**：页面含 `$147,000` 与 `$213,000`（Anduril 薪资区间），库中 `salary_range=null`。标题未命中（页面标题做了改写），地点命中 |
| greenhouse | 230840 | 200 / 84 KB | 通过：标题、地点（Sydney）均在页面 |
| greenhouse | 230822 | 200 / 97 KB | 通过：地点（Singapore）在页面；标题为改写形式 |
| ashby | 230823 | **404** | **错（陈旧）**：源站已下架，库中 `is_active=true`、`workplace_type='OnSite'` |
| ashby | 230821 | 200 / 43 KB | 通过（标题命中）；地点为 JS 渲染，不可核对 |
| ashby | 230820 | 200 / 40 KB | 通过（标题命中）；地点同上 |
| smartrecruiters | 230839 | 200 / 115 KB | 通过：标题、地点命中 |
| smartrecruiters | 230838 | 200 / 110 KB | **可疑**：库 `workplace_type='Remote'`，页面**通篇无 remote/hybrid/onsite 字样** |
| smartrecruiters | 230837 | 200 / 115 KB | 通过：标题、地点命中 |
| eightfold | 230796 | 200 / 35 KB | 通过：标题、地点命中，页面 `onsite` 与库 `workplace_type=onsite` 一致 |
| eightfold | 230228 | 200 / 254 KB | 不可核对：页面为整站 SPA，含全公司 `onsite/hybrid/on-site` 混排，无法定位本岗 |
| eightfold | 230227 | 200 / 261 KB | 不可核对：同上 |
| oracle | 230848 | 200 / 19 KB | **不可核对**：JS 空壳，标题与地点都不在 HTML 里 |
| oracle | 230847 | 200 / 19 KB | 不可核对：同上 |

汇总：**确认错误 2 条**（1 条薪资源有库无、1 条下架仍在架）、**可疑 1 条**（工作方式与源站无据）、**通过 5 条**、**不可核对 6 条**（含 2 条 SPA、2 条 JS 空壳、2 条地点/标题仅部分可读）。
按 00-scope 口径，抽样失败必须记「不可核对」：**6/14 = 42.9% 不可核对**，样本量不足以给错误率，本报告只把「错」当作**存在性证据**，不外推比例。

### 4.2 库内自证的值错误（不依赖线上）

- `workplace_type` 含多行正文 963 条、`employment_type` 700 条、经验反转 168 条（F1/F2/F4），这些是**确定性错值**，不需要抽样外推。
- `employment_category` 未发现正文污染（`cat_dirty=0`），但「未知」占比很高：全库 98,512/114,086 有效（86.3%），official_other 只有 73.5%、lever 46.6%、avature 57.6% 有效。
- 地点形态不统一：同一 country 有 `Singapore` / `Singapore, sg` / `SG - Singapore` 三种写法（`230822`、`230834`、`230910`）。本库没有 `country_code` 列，**国家准确度无法度量**。

## 5. 已查无问题（避免重复审计）

- **JD 正文**：非空率 96–100%，`≥200 字` 口径与「非空」几乎一致 → 不存在「有正文但是空壳」的问题（除 workday 3.6% 真空）。
- **地区文本**：在招 114,086 条 `region` 非空率 **100%**，无一缺失。
- **`is_closed` 与 `is_active` 一致性**：`active_and_closed=0`、`is_active=false` 116,464 条全部 `is_closed=true`，两标志无矛盾，**不存在「已关闭仍可被列表读到」的条数**（列表按 `is_active` 走）。
- **`last_verified_at` 缺失**：在招行 `verified_null=0`，全部有值（问题只是值太旧，见 F/§1.2）。
- **`employment_category` 值污染**：0 条含换行/超长，此字段只需处理「未知」语义，不需要清洗格式。
- **来源维度完整性**：10 类 vendor 覆盖 114,086 条，与 `is_active` 总数完全相等，无未归类的空 host 行。

## 6. 局限与未验证

1. **最大的局限：数据冻结在 2026-11-23**。本报告所有「在招」数字是 11-23 快照，不是 12-14 现状。若生产已换库（例如 feed 改指向另一个 Supabase 项目），本报告 §2 的矩阵需整体重跑。**建议主会话先确认生产 feed 是否已停止，再决定这些数字能否进汇总报告的主表。**
2. **「最近 7 天新增」不是真·最近 7 天**，而是快照最后 7 天（11-17~11-23，15,898 条）。真实最近 7 天为 0 条。
3. **来源维度是 URL 主机名反推的**，与 `connectors.py` 的类不是一一对应：36.2% 的 `official_other` 内含 Amazon/Google/Microsoft/Apple/Meta/IBM/Accenture 等多个 connector，无法拆分。若要按 connector 归因，必须先在上游写入 `vendor`/`board` 列（或从 `external_job_id` 格式反推，未做）。
4. **未取到 `requirements` 非空率**：`field_hygiene` 那次查询因 Postgres 正则语法（`(?i)` 内联标志不被 ARE 接受）报错，整批回滚，`requirements` 与部分脏值明细未取到；`workplace_type`/`employment_type`/经验反转的脏值计数已用另一条修正后的查询补齐（本文数字以修正版为准）。
5. **重复 22.9% 是上限，不是真实重复率**：`(company, lower(title))` 会把「同岗位多地点」算成重复。需再按 `(company,title,region)` 重算。
6. **准确度抽样只到存在性，不到比例**：14 条线上核对里 6 条不可核对（SPA / JS 空壳），错误率不可估。oracle 与 eightfold 的正文/字段需走官方 JSON 接口（`/hcmRestApi/...`、`/api/v1/...`）才能核对，本轮未做。
7. **未验证**：`salary_benchmark`（不在本库）、`company_profile`（本库无此列）、Sponsor 的 `likely` 态（需 `company_sponsorship_history`，未查）、`field_evidence` 的 `verified_without_value` 比例（12-08 报告提过 1/20）未在本库重测。

## 附录 A：SQL 摘要（全部只读）

所有查询均在 `BEGIN READ ONLY` 事务内执行；`pg` 连接参数 `application_name='liorvix-readonly-audit'`、`statement_timeout` 60–300 s。**连接串与密钥不写入报告。**

```sql
-- A1 身份核验
select current_database(), current_user, version(),
       (select count(*) from public.jobs) as jobs_rows;

-- A2 表清单 / 列清单（确认没有 jobs_v3、没有 country_code / company_profile）
select table_schema, table_name, table_type
from information_schema.tables
where table_schema not in ('pg_catalog','information_schema') order by 1,2;

select column_name, data_type from information_schema.columns
where table_schema='public' and table_name='jobs' order by ordinal_position;

-- A3 快照新鲜度（发现停更 21 天）
select min(created_at), max(created_at), max(posted_at), max(updated_at),
       max(last_verified_at), now(), count(*) from public.jobs;

-- A4 来源维度：主机名反推 + 分类（节选；完整 CASE 见 tmp/audit-f/main2.mjs）
select case
         when h ~ '(^|\.)greenhouse\.io$' then 'greenhouse'
         when h ~ '(^|\.)lever\.co$'      then 'lever'
         when h ~ 'ashbyhq\.com$'         then 'ashby'
         when h ~ 'myworkdayjobs\.com$'   then 'workday'
         when h ~ 'oraclecloud\.com$'     then 'oracle'
         when h ~ 'smartrecruiters\.com$' then 'smartrecruiters'
         when h ~ 'eightfold\.(ai|com)$'  then 'eightfold'
         when h ~ 'avature\.net$'         then 'avature'
         when h ~ 'linkedin\.com$'        then 'linkedin'
         else 'official_other' end as vendor,
       count(*) filter (where is_active) as active
from (
  select is_active,
         lower(substring(coalesce(nullif(btrim(source_url),''), nullif(btrim(job_url),''))
                         from '://([^/:]+)')) as h
  from public.jobs
) t group by 1 order by 2 desc;

-- A5 字段覆盖聚合（一条语句多 FILTER，单次扫描；避免 where is_active 触发宽表随机 IO）
select count(*) filter (where is_active) as active,
       count(*) filter (where is_active and nullif(btrim(coalesce(salary_range,'')),'') is not null) as has_salary,
       count(*) filter (where is_active and valid_through is not null) as has_deadline,
       count(*) filter (where is_active and valid_through >= now()) as deadline_future,
       count(*) filter (where is_active and nullif(btrim(coalesce(workplace_type,'')),'') is not null) as has_workplace,
       count(*) filter (where is_active and (experience_min_years is not null
                                          or experience_max_years is not null)) as has_experience,
       count(*) filter (where is_active and sponsorship in ('yes','no')) as sponsor_conclusion
from public.jobs;

-- A6 正文类指标走块采样（全表 description 扫描约 200–300 s，不可用于常规审计）
select length(description) as dlen from public.jobs tablesample system (5);

-- A7 值域卫生
select workplace_type, count(*) from public.jobs
where is_active and workplace_type is not null group by 1 order by 2 desc limit 20;

select count(*) filter (where position(chr(10) in employment_type) > 0
                          or length(employment_type) > 30) as emp_dirty,
       count(*) filter (where experience_min_years > experience_max_years) as exp_inverted
from public.jobs where is_active;

-- A8 重复与陈旧
select count(*) filter (where c>1) dup_groups, sum(c-1) filter (where c>1) extra_rows
from (select company, btrim(lower(title)) t, count(*) c
      from public.jobs where is_active group by 1,2) x;

select count(*) filter (where is_active and last_verified_at < now() - interval '21 days') as stale_21d,
       count(*) filter (where is_active and valid_through < now()) as expired_but_active
from public.jobs;
```

复现脚本（本轮临时文件，未提交）：`tmp/audit-f/{probe,schema,overview,plan,plan2,state,main2,samples2,extra,hygiene,live-check,gen-table}.mjs`。
性能备忘：`jobs` 表 4.2 GB（TOAST 占 3.8 GB），任何碰 `description` 的全表查询 200–300 s；纯标量聚合 13–90 s；`top_hosts` 93 s。
