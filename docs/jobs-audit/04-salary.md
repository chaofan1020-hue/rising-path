# 04 · 薪资（Salary）：数据源、结构化模型与展示边界

> **范围**：只处理「这个岗位给多少钱」以及「没写数字时用户该看到什么」。
> 签证/赞助判定在 [`03-visa.md`](./03-visa.md)，本文不重复，只在需要区分「薪资」与「prevailing wage」时引用它。
>
> **标记约定**：✅ 本次在本机实测/实抓 · 📄 来自官方文档或项目既有文档（未在本机复现）· ⚠️ 未验证，落地前必须补
>
> **写于** 2026-12-08。**只读调研，未改业务代码、未写数据库。**

---

## 0. 结论先行

**一句话**：先把「已有的 10.7 万条薪资文本」真正解析成数字（现在只解析了 7.3 万，抽样里 88% 的缺口用现成解析器就能补上），再谈接外部基准；外部官方数据只能做「同类岗位参考」，永远不能变成「这个岗位的薪资」。

1. **优先级最高的不是新数据源，是回填。** 生产库（本地实例口径）有 `salary_range` 文本的 106,857 条，只有 73,213 条有解析结果；剩下 33,647 条里有 **88.3% 现行解析器能直接读懂**（抽样 2,000）。这是「不花一分钱、不加一个外部依赖」就能把可用薪资从 7.3 万提到约 10.3 万的改动。
2. **外部官方数据只能做基准，不能做岗位事实。** OEWS/ASHE/Job Bank 给的是「SOC × 地区 × 岗位族」的统计分布，不是某个岗位的报价。写回 `jobs_v3.salary_range` 就是造数据——项目现有的 provenance 网关（`isVerifiedField`）本来就禁止这件事，本方案继续沿用。
3. **美国官方源在本机全部不可达**（`bls.gov` / `dol.gov` / `flag.dol.gov` / `api.bls.gov` 均返回 403，CloudFront/Akamai 按国家拦截）。所以「美国 OEWS / prevailing wage / LCA」这一层的参数是 📄 文档级，落地第一步必须在能访问的机器上下载一份真实文件核对表头。
4. **真正的一手薪资信号在 ATS 载荷里，而且各家差异极大**（✅ 实抓四家 ATS 公开接口）：Lever 把薪资放在 `additional` 命名块里，Ashby 写在正文散文里（公开 board API **没有** `compensationTierSummary`），Greenhouse 的 `metadata` **完全不含薪资**（只有 Cost Center / 地点 / 部门），只有进 JD 正文才有 `Compensation` 段。本项目抽样中薪资行几乎全部来自 `lever:*` 与 `ashby:*`，`greenhouse:*` 为 0——这决定了抓取优先级。
5. **pay transparency 是唯一能显著抬高「岗位自带薪资」比例的杠杆**，但它带来两个新问题：美国州法只要求「range」，很多是宽到失去意义的区间；欧盟/英国雇主开始在 JD 里写 **"Estimated annual salary"**（实测 Greenhouse 上 Cloudflare 的欧洲岗位原文如此），这个词必须映射到置信度和 UI 措辞上，不能当成企业承诺。
6. **聚合站（levels.fyi / Glassdoor / Indeed / Payscale）不要规划进产品链路**（✅ 实测）：levels.fyi 直接给人机验证（405 + CAPTCHA），robots 需要 JS 才能取；Glassdoor/Indeed/Payscale 的 robots 明确封禁职位与薪资路径，四家都没有面向第三方的公开薪资 API。用它们做「基准」既不稳定也不合规，最多人工查阅后当人工校准样本。
7. **字段模型**：在既有 0175 的 11 列之外补 7 列（basis / multi_band / estimated / source_tier / confidence / evidence / evidence_url / observed_at / parse_status），外加一张独立的官方基准表 `wage_reference`（不复用 `job_salary_benchmarks`，后者是「本站统计」，口径和 vintage 完全不同）。
8. **展示只有四种合法状态**，第四种是「不显示数字」。任何把基准值渲染成该岗位薪资的做法都是误导。

---

## 1. 本仓库现状（实测，决定了方案必须长什么样）

### 1.1 覆盖率

| 指标 | 数值 | 口径 |
|---|---:|---|
| 全表岗位 | 665,314 | ✅ `jobs_v3` |
| `salary_range` 非 null | 106,857（**16.06%**） | ✅ |
| 在招（`is_active`） | 523,875 | ✅ |
| 在招且 `salary_range` 非空 | 74,854（**14.29%**） | ✅ |
| 有薪资文本但无解析结果（`salary_min is null`） | **33,647** | ✅ |
| 其中抽样 2,000 条用现行解析器可解析 | 1,766（**88.3%**）→ 推算约 **29,700** 条可救回 | ✅ `tmp/salary-gap.ts` |
| 有解析结果的（全表 / 在招） | 73,213 / 70,782 | ✅ |

> **口径警告**：本次读的是 `.env.local` 指向的实例（`127.0.0.1:5439`），**未确认是生产库**；且与 `docs/job-field-coverage-report.md` 的旧口径（全表 516,871、有薪资 73,315 = 14.16%）不同。旧文档的 73,315 与本库的 73,213 高度接近，说明「已解析数」基本没动过，而表在长大——这本身就是「回填没跟上写入」的证据。
>
> **派生列结论**：`salary_period` 的分布是 `year` 17,567 / `hour` 8,617 / `month` 390 / 其余（day/week/biweek）27 条 / NULL 638,713，`salary_period_guessed=true` 46,558，`salary_currency` 覆盖与 `salary_min` 完全一致（73,213）——**0175 的列已经建好并且写过一次，但没有持续跑**。这是最容易拿到的增量。（注：33,644 与 33,647 的 3 行差异来自两条计数查询之间库仍在写入。）

### 1.2 `salary_range` 到底有多乱

✅ 5,000 条非空样本，把数字统一替换成 `N` 后得到 **116 种不同的写法规格（signature）**。前 10 名：

| 次数 | 形态 |
|---:|---|
| 2,232 | `$N,N - $N,N` |
| 1,182 | `$N - $N`（无千分位） |
| 301 | `$N,N.N - $N,N.N`（带小数） |
| 208 | `$N,N to $N,N` |
| 159 | `$N,N.N-N,N.N`（连字符无空格） |
| 125 | `$N-$N` |
| 107 | `$N,N - $N,N; $N,N - $N,N; $N,N - $N,N`（3 档） |
| 100 | `$N,N - $N,N; $N,N - $N,N`（2 档） |
| 60 | `$ N,N.N - $ N.NN`（`$` 后有空格） |
| 53 | `$N,N to $N,N,`（尾部逗号） |

维度统计（同批 5,000 条）：

| 特征 | 命中 | 说明 |
|---|---:|---|
| 带千分位逗号 | 3,558（71%） | 主流 |
| `;` 分隔的多档区间 | **393（7.9%）** | **当前解析器会取 min-of-min / max-of-max，把区间人为拉宽** |
| 单值（无范围） | 23（0.5%） | `$55 - $55`、`$62 - $62` |
| 明确写 "per hour" | 23（0.5%） | 与「无单位小时价」是两回事 |
| 明确写 "per year" | 5（0.1%） | 绝大多数不写周期 |
| `min: / max: / currency: / interval:` 结构化文本 | 0 | 极少数 feed 才有（旧文档记过 1 条） |
| "Competitive / 面议 / DOE" | 0 | 这批数据里没有软文，不用为它设计分支 |

### 1.3 解析器现在的真实成绩单

✅ 9,000 条跨窗口样本（id 升序头/尾 + 中位）跑 `src/lib/salary-parse.ts`：

| 指标 | 数值 | 占比 |
|---|---:|---:|
| 解析成功 | 8,250 | **91.7%** |
| 拒收 | 750 | 8.3% |
| 周期未写、按年假设（`periodGuessed`） | 7,178 | 87.0% |
| 明确写了周期 | 1,072 | 13.0% |
| 币种缺失 | 0 | 0% |
| 解析出年化 < 1 万（疑似错标） | 25 | 0.3% |

币种：USD 7,947 / EUR 195 / GBP 64 / CAD 41 / CNY 2 / SGD 1。周期：未写按时年 7,178 / year 760 / hour 299 / month 13。

**拒收样本暴露了 4 个真 bug 和 1 个系统性缺陷**（都在这次抽样里出现，建议一并进 P0）：

| 现象 | 例子 | 根因 | 处理 |
|---|---|---|---|
| `per hour` 紧贴数字被吞 | `$19.15per hour` | `\b(?:per\|an\|a\|/)\s*hour` 要求 `per` 前有词边界，`15per` 不满足 | 数字后缀前后都允许无空格；或先插空格 |
| 截断串冒充薪资 | `000 - $31`、`800 - $117` | 上游把多档串切断了 | 拒收（现在已拒收，正确）；但要计入 `parse_status=truncated` 供监控 |
| 预算当成薪资 | `$90-120M` | 金额量级像公司营收/融资 | 已拒收，正确；补一条「M 后缀 + 量级 >200M → 预算」的显式规则，避免将来放开后缀时误判 |
| 小数币种被弃 | `USD 27 - USD 48.8` | 无周期 + max<1000 → 按「Level 4」规则拒收 | 有显式币种 + 小数时，允许按时薪（置信度 0.45），这是最常见的时薪写法 |
| **多档区间压成一个区间** | `$23.13 to $57.43; $24.42 to $51.15; ...` | `min = min(all)`, `max = max(all)` | **应取第一档（或按地区匹配），并置 `salary_multi_band=true`**；压成 23–64 是把 4 个地区/4 个级别揉成一条假区间 |

### 1.4 已有的底子（不要重造）

| 资产 | 位置 | 现状 |
|---|---|---|
| 解析器 | `src/lib/salary-parse.ts` | 258 行，纯函数，24 条回归断言；已处理 6 个历史坑（万/千单位共享、`m` 后缀误判、欧式小数点、裸小数字、双周薪、词内连字符） |
| 派生列 | `supabase/migrations/0175_derived_columns.sql` | 9 列 + 部分索引 + `apply_salary_parse(jsonb)` 批写函数 |
| 回填脚本 | `scripts/backfill-salary.ts` | 三个开关（默认按年、`--infer-hourly`、`--infer-currency`），默认 dry-run |
| 本站基准 | `0172_job_salary_benchmarks.sql` + `scripts/build-salary-benchmarks.ts` | `direction × country_code × experience_band`，p25/p50/p75，样本 <30 的桶不写 |
| 卡片渲染 | `src/lib/job-card-v2.ts` `readSalaryView` / `formatSalaryView` | 输出 `$157K–184K/年`，时薪单独标 `/时` |
| 详情页基准块 | `src/lib/language-context.tsx` `jobDetail.salaryBenchmark*` | 已有「参考年薪 · 基于 N 个同类岗位」「不是该岗位公布的薪资」 |
| provenance 网关 | `src/lib/job-field-provenance.ts` + `job-detail-payload.ts` | 未验证来源的 `salary_range` 会被置 null（已有测试 `test-job-detail-payload.ts`） |

**判断**：这个仓库缺的不是「再写一个解析器」，而是 ①把解析变成写入链路的一部分（现在是一次性脚本）②把「岗位事实」和「统计基准」在字段层彻底分开 ③补上「原文自称估算」这种语义。

---

## 2. 数据源对比表

### 2.1 总表

| # | 数据源 | 粒度 | 覆盖/地区 | 更新频率 | 获取方式 | 授权 | 能做岗位级？ | 本机可达 | 评级 |
|---|---|---|---|---|---|---|---|---|---|
| A1 | BLS **OEWS**（职业就业工资统计） | SOC 2018 六位 × 州/MSA/全国；年化 + 时薪；p10/25/50/75/90 + mean | 美国 | 年度（5 月参考期，次年春发布） | 批量 zip（nat/state/MSA 分文件），无需 key | 联邦作品，可再分发 | ❌ 只能基准 | ❌ 403 | 🟢 基准首选 |
| A2 | DOL **OFLC Prevailing Wage**（现行工资） | SOC × 工作地点 × **Level I–IV** | 美国 | 年度（通常 7/1 生效） | OFLC Wage Search（网页查询）；底层仍来自 OES | 联邦作品 | ❌ 用于「合规下限」参考 | ❌ 403 | 🟡 场景窄 |
| A3 | DOL **LCA 披露数据**（含 `WAGE_RATE_OF_PAY_FROM/TO`） | 单条申请：雇主 × 职位 × SOC × 工作地 × 报价 + prevailing wage + `PW_WAGE_LEVEL` | 美国（H-1B/H-1B1/E-3） | 季度（滞后 1–2 季度） | 季度 csv/xlsx 下载，**无 API** | 联邦作品，可再分发（注来源+FY/Q） | ✅ **「同公司同岗位实际报价」的最强公开证据** | ❌ 403 | 🟢 高价值，字段见 `03-visa.md` §3.1 |
| A4 | 英国 **ONS ASHE** | SOC2020 **四位** × 地区（含 Table 15 = region × 4-digit）× 全职/兼职 × 百分位 | 英国 | 年度（含 revised / provisional 两版） | ONS 网站 xlsx（Table 14/15/3/2…）+ **beta API** 可取数据集与版本元数据 | Open Government Licence v3.0 | ❌ 只能基准 | ✅ API 200 | 🟢 基准首选（英国） |
| A5 | 加拿大 **Job Bank**（ESDC 工资报告） | NOC 2021 × 地区（省/经济区）× low/median/high | 加拿大 | 年度/滚动更新 | 网页查询（JS 应用）；**无公开批量 API** | 加拿大政府开放数据（需查具体许可） | ❌ 只能基准 | ✅ 页面 200（`/api/v1/wages` 返回 500，说明无该端点） | 🟡 手工/低频 |
| B1 | **Pay transparency 法规** | JD 内强制披露的 range（雇主自报） | 美国多州 + 欧盟指令 | 法规随生效日变化 | 从 JD 正文解析（**本质上还是 ATS 抓取**） | 公开网页 | ✅ 岗位级，但**只有区间、通常是 base** | — | 🟢 真正的岗位级增量 |
| B2 | **ATS 载荷**（Greenhouse/Lever/Ashby/Workday/Oracle/Phenom） | 岗位级 | 全区域 | 随岗位发布 | 各 ATS 公开接口 / 详情页 | 公开接口，按各自条款 | ✅ 最权威的「岗位事实」 | ✅ 实测四家 | 🟢 **首选岗位级来源** |
| C1 | levels.fyi | 公司 × level × 职能（自报） | 全球（科技为主） | 持续 | **无公开 API**；robots 与人机验证 | 条款禁止抓取 | ⚠️ 只能做人工校准 | ❌ 405 + CAPTCHA | 🔴 不接入 |
| C2 | Glassdoor | 公司 × 职位 估算 + 自报 | 全球 | 持续 | 无公开 API；robots 大量 Disallow | 条款禁止抓取/再分发 | ❌ | 部分可达（robots 可读） | 🔴 不接入 |
| C3 | Indeed | 职位 + 部分估算 | 全球 | 持续 | 有「Publisher」合作计划，非公开免费 API | 严格 | ❌ | robots 明确封 `/api/fetch/mc-anon`、`/api/getrecjobs`、`/cmp/_/` 等 | 🔴 不接入（除非走商务合作） |
| C4 | Payscale | 职位 × 地区 薪酬调研 | 全球 | 持续 | 无公开 API；robots 封 `/by_Job`、`/Job-Listings` | 商业授权 | ❌ | robots 可读 | 🔴 不接入（要买授权） |

### 2.2 美国官方三源：怎么用才对

- **A1 OEWS 是本方案唯一推荐的「美国基准」主源**：它是**统计分布**（p10–p90），正好对应 UI 上「参考区间」；不含公司、不含单个岗位。
  - 已知限制：OEWS 统计的是「在职者工资」，包含所有经验层，直接拿来对一个 senior 岗位会偏低；所以基准表必须带 `experience_band`，且本仓库已有 `experience_min_years` 可用于分桶（`job_salary_benchmarks` 已经在做）。
  - **重要**：OEWS 是**年度**数据，不是实时；任何展示都要带 `source_vintage`（如 `May 2024`），否则用户会以为这是当前行情。
- **A2 prevailing wage** 的定位是「合规下限」，不是市场价。它只对「这个岗位能不能办 H-1B / 是否达到 Level x」有意义（→ 交回 `03-visa.md` 的领域），**不该出现在薪资卡片上**。
- **A3 LCA 的 `WAGE_RATE_OF_PAY_FROM/TO` 是唯一公开的「某公司给某岗位报了多少」**，但它有三个硬偏置：①只覆盖愿意 sponsor 的岗位；②同一职位常有多个 worksite 行，需要去重；③报的是**base wage**，不含股权奖金。用法：`公司 × SOC × 州` 的中位数，作为「该公司该岗位的实付水平」参考，**仍然不能写到具体岗位行上**（岗位与 LCA 之间没有主键，只能靠公司+职位+地点匹配，误配率不低）。

### 2.3 英国 ASHE（本次实测可达）

| 项 | 内容 |
|---|---|
| 数据形态 | 年度 xlsx 系列表；**Table 14 = 4 位 SOC 职业**，**Table 15 = 地区 × 4 位 SOC**，Table 2/3 = 2 位 SOC |
| 百分位 | 有（ASHE 的 percentile timeseries 单独发布），与 OEWS 的 p10–p90 结构可对齐 |
| 时间口径 | 年度（含 revised / provisional 两版，实测数据集标题里出现「2025 revised and 2026 provisional」） |
| 程序化获取 | ✅ `https://api.beta.ons.gov.uk/v1/datasets`、`/v1/search?contentType=dataset&q=...` 返回 200；拿到 dataset/edition/version 后可取下载链接 |
| 落地建议 | 一年一次手工/半自动更新即可，不需要常驻抓取 |

### 2.4 加拿大 Job Bank

页面可达（`/trend-analysis/search-wages` 200），但整页由 JS 渲染，工资报告要按 NOC + 地区逐个查；实测 `/api/v1/wages` 无此端点（500）。**结论：加拿大基准本轮不做自动接入**，先用「无基准」状态（见 §5 state D）或人工 Excel 导入，等美国/英国跑通再补。

### 2.5 招聘侧：pay transparency 与 ATS 字段

#### (a) pay transparency 法规（📄 文档级，本轮未能直连各州站点核验——`cdle.colorado.gov` 明确返回「按国家封锁」）

| 辖区 | 生效 | 覆盖门槛 | 要求（要点） | 对本项目的意义 |
|---|---|---|---|---|
| 科罗拉多 CO | 2021-01-01 | 所有雇主（含远程可填补岗位） | 发布时须含薪酬区间与福利概述 | 最早、覆盖最宽 → 该州岗位「自带薪资」比例应显著更高 |
| 加州 CA | 2023-01-01（SB 1162） | 15 人以上 | 须含 pay scale；100 人以上另有薪酬数据报送 | 岗位基数最大 |
| 华盛顿 WA | 2023-01-01 | 15 人以上 | 须含工资区间与福利概述 | — |
| 纽约市 NYC | 2022-11-01（LL 32） | 4 人以上 | 须含 minimum/maximum salary | 门槛最低 → 覆盖率最明显 |
| 纽约州 NY | 2023-09-17 | 4 人以上 | 同上（州级） | — |
| 新泽西 NJ | 2025 年起（2024 年立法） | 10 人以上 | 须含 hourly/annual 区间与福利 | 新增量 |
| 其他 | 2024–2025 陆续：IL / MN / MD / HI / MA / VT / DC 等 | 多为 15+ | 类似 | 逐年扩面 |

> ⚠️ **生效日与门槛必须以官方原文为准**（本轮受地区封锁未能逐一核验）。产品上不要写死「某州一定有」，用「该州法规年份」作为抓取/展示的提示条件即可。

#### (b) ATS 载荷实测（✅ 本次真实抓取，这是本文最硬的一手证据）

| ATS | 入口 | 结构里有薪资字段？ | 实测证据 |
|---|---|---|---|
| **Greenhouse** | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=false` | ❌ **`metadata` 里没有** | Cloudflare 540 条：metadata 名只有 `Cost Center` / `Job Posting Location` / `Career Site Department`；Databricks 838 条只有 `Company Assignment` / `Career Page Posting Category`；Stripe 742 条 metadata 为空。**三家 0 条薪资字段** |
| **Greenhouse** | 同上，`content=true` / 单岗位详情 | ⚠️ 只在 **JD 正文**有 `Compensation` 段 | Cloudflare 抽 12 条：6 条有 compensation 句；其中部分是「Compensation may be adjusted depending on work location」**没有数字**；欧洲岗位写 **"Estimated annual salary is between €144,000 - €198,000"**（瑞典岗位 `SEK 982,000 - 1,351,000`） |
| **Lever** | `api.lever.co/v0/postings/{org}?mode=json` | ❌ 无顶层字段；⚠️ 在 `additional[]` 命名块 | Palantir：`additional` 里有 `Salary` 块，正文 *"The estimated salary range for this position is estimated to be $135,000 - $200,000/year."* → **必须解析命名块，且要吃到 `estimated` 语义** |
| **Ashby** | `api.ashbyhq.com/posting-api/job-board/{org}` | ❌ **公开 board API 无 `compensationTierSummary`** | Runway：返回字段只有 id/title/department/team/employmentType/location/publishedAt/isRemote/workplaceType/address/jobUrl/applicationDeadline?/descriptionHtml/descriptionPlain；薪资只在正文散文 *"base salary range ... is $190,000-$230,000"* |
| **Ashby（鉴权 API）** | `jobPosting.list` | 📄 有 `compensationTierSummary` / `compensation` | 需要 API key，⚠️ 本轮无凭据，未验证 |
| **Workday** | `/wday/cxs/{tenant}/{site}/jobs` | ⚠️ 社区常见做法是正文解析；部分租户有 `compensation` 字段但非标准 | ⚠️ 本项目**没有** Workday connector，未验证 |
| **Oracle HCM** | 本项目已有 `oracle-hcm.ts` | ✅ 读 `SalaryRange` / `Compensation`（若有）+ 正文兜底 | 见 `src/lib/job-connectors/oracle-hcm.ts:51` |
| **Phenom** | 本项目已有 `phenom.ts` | ⚠️ 只走正文解析 | 见 `src/lib/job-connectors/phenom.ts:71` |

**本项目自己的抓取结果印证了上表**（✅ 抽样：在招 3,000 行按 `source_key` 聚合）：

| source_key 前缀 | 抽样行数 | 其中带薪资 |
|---|---:|---:|
| `greenhouse:*`（15 家板） | ≈525 | **0** |
| `lever:*` | 若干 | 占比最高（单板 5–9 条） |
| `ashby:*` | 若干 | 次高（4–8 条） |

→ **结论：抓取顺序应是 Lever → Ashby → Oracle/Phenom（正文）→ Greenhouse（正文）**。现在把 Greenhouse 排在前面「因为公司多」是反的，效率最低。

> 与项目既有策略的一致性：`src/lib/job-connectors/company-profiles.ts` 里 `salary_range: ['structured', 'detail']` 已经规定「薪资不从列表层取」——这是对的，本方案沿用；本文补的是「structured 层只有 Lever/Ashby/Oracle 真的可能有」。

### 2.6 聚合站：为什么全部排除

| 站点 | 实测 | 结论 |
|---|---|---|
| levels.fyi | `robots.txt` 返回 405 + **Human Verification（JS CAPTCHA）**；`/js/salaryData.json` 同样被人机验证拦截 | 反爬主动，**不可编程获取** |
| Glassdoor | robots 可读，但 Disallow 覆盖 `/about/*`、`/*?*hostSite=*` 等大量路径；条款禁止抓取与再分发 | 法务风险 > 收益 |
| Indeed | robots 明确 Disallow `/api/fetch/mc-anon`、`/api/getrecjobs`、`/cmp/_/`、`/viewjob` 相关聚合路径；Only way 是 Publisher 合作 | 商务合作才有稳定数据 |
| Payscale | robots Disallow `/by_Job`、`/Job-Listings`、`/content/report/*`；数据是商业调研产品 | 需付费授权 |

**共同风险（即使能拿到也不要用于产品）**：自报样本偏差（只有愿意晒的人）、level 映射不可靠（各公司 level 体系不同）、时间衰减（2–3 年前的股票价格）、以及「把别人的估算当成这个岗位的薪资」的合规与信任风险。

---

## 3. 推荐的薪资字段模型

### 3.1 五条设计原则

1. **岗位事实与统计基准物理分离**：`jobs_v3.salary_*` 只放「这个岗位自己说了什么」；基准进独立表 `wage_reference` / `job_salary_benchmarks`。**永不互相写回**（沿用既有 provenance 红线）。
2. **原文可回溯**：每个解析结果都能回答「这句话哪来的」——`salary_evidence`（命中句 ≤200 字）+ `salary_evidence_url`。
3. **确定性优先于覆盖率**：宁可不解析，也不要造数字。拒收是正确答案，不是失败。
4. **币种与周期是必填的语义，不是可选项**：区间可以缺 max，但「$」不能猜成 USD 而不留痕（`salary_currency_inferred`）。
5. **置信度是序数，不是概率**：`confidence` 只用于排序与 UI 强度，不要在产品里说「95% 可信」。

### 3.2 `jobs_v3` 增列（SQL，建议编号 0180）

```sql
-- 0180: salary semantics on top of the 0175 derived columns.
-- All additive; rollback = drop the columns / drop the table below.
begin;

alter table public.jobs_v3
  -- 'base' | 'total_comp' | 'unknown'：JD 说没说含不含股权/奖金
  add column if not exists salary_basis text,
  -- 原文含多档区间（多地区/多级别），当前只落第一档，标记以免被当成完整区间
  add column if not exists salary_multi_band boolean,
  -- 雇主自己在原文里用了 estimated / 估算 / 参考 等词
  add column if not exists salary_estimated boolean,
  -- 这一行薪资的"身份"：招聘页原文 / 州法强制披露 / LCA 实付 / 本站统计
  add column if not exists salary_source_tier text,
  -- 序数置信度 0..1（不是概率），打分规则见 docs/jobs-audit/04-salary.md §3.5
  add column if not exists salary_confidence numeric(3, 2),
  -- 命中的原句（≤200 字），用于详情页"查看原文"与人工复核
  add column if not exists salary_evidence text,
  add column if not exists salary_evidence_url text,
  add column if not exists salary_observed_at timestamptz,
  -- parsed | refused_unstated_period | refused_ambiguous | refused_out_of_range
  --        | refused_truncated | no_text
  add column if not exists salary_parse_status text;

-- Constraints are re-run on every migration; drop then add so the file is idempotent.
alter table public.jobs_v3
  drop constraint if exists jobs_v3_salary_confidence_range,
  drop constraint if exists jobs_v3_salary_source_tier_valid,
  drop constraint if exists jobs_v3_salary_basis_valid,
  drop constraint if exists jobs_v3_salary_parse_status_valid;

alter table public.jobs_v3
  add constraint jobs_v3_salary_confidence_range
    check (salary_confidence is null or (salary_confidence >= 0 and salary_confidence <= 1)),
  add constraint jobs_v3_salary_source_tier_valid
    check (salary_source_tier is null or salary_source_tier in
      ('employer_posting', 'mandated_disclosure', 'lca_offer', 'benchmark')),
  add constraint jobs_v3_salary_basis_valid
    check (salary_basis is null or salary_basis in ('base', 'total_comp', 'unknown')),
  add constraint jobs_v3_salary_parse_status_valid
    check (salary_parse_status is null or salary_parse_status in
      ('parsed', 'refused_unstated_period', 'refused_ambiguous',
       'refused_out_of_range', 'refused_truncated', 'no_text'));

comment on column public.jobs_v3.salary_basis is
  'base = JD 明确说 base salary；total_comp = 含股权/奖金；unknown = 没说。';
comment on column public.jobs_v3.salary_estimated is
  'True when the posting itself calls the number an estimate ("Estimated annual salary is between ...").';
comment on column public.jobs_v3.salary_parse_status is
  'Terminal outcome of the parser. Every row with a non-empty salary_range must have one.';

create index if not exists jobs_v3_salary_confidence_idx
  on public.jobs_v3 (salary_confidence)
  where salary_annual_min is not null and salary_confidence >= 0.6;

commit;
```

> 说明：`salary_basis / estimated / multi_band` 是本次实测发现的三个真实语义缺口——现有 11 列里没有任何一列能表达「雇主说是估算」和「这是 4 档里的第 1 档」。

### 3.3 官方基准表 `wage_reference`（与本站统计分开）

```sql
-- 0181: official wage benchmarks, keyed by occupation code + region.
-- Deliberately NOT merged into job_salary_benchmarks (that one is our own
-- catalogue's statistics; this one is BLS/ONS/ESDC reference data with a vintage).
begin;

create table if not exists public.wage_reference (
  id bigserial primary key,
  country_code text not null,                  -- 'US' | 'GB' | 'CA'
  occupation_system text not null,             -- 'SOC2018' | 'SOC2020-UK' | 'NOC2021'
  occupation_code text not null,               -- '15-1252' | '2134' | '21231'
  region_code text not null,                   -- 'US' | 'US-CA' | 'US-CA-SF' | 'UK' | 'E12000007' | 'CA-ON'
  experience_band text not null default 'any', -- any | entry | mid | senior | lead
  period text not null,                        -- 'year' | 'hour'
  currency text not null,                      -- 'USD' | 'GBP' | 'CAD'
  p10 numeric, p25 numeric, p50 numeric, p75 numeric, p90 numeric,
  mean numeric,
  source text not null,                        -- 'bls_oews' | 'ons_ashe' | 'esdc_jobbank' | 'dol_pw'
  source_vintage text not null,                -- 'May 2024' | 'ASHE 2025 provisional'
  sample_basis text,                           -- 'all employees' | 'full-time only'
  source_url text,
  fetched_at timestamptz not null default now(),
  constraint wage_reference_unique unique
    (country_code, occupation_system, occupation_code, region_code,
     experience_band, period, currency, source, source_vintage)
);

comment on table public.wage_reference is
  'Official occupation wage benchmarks (BLS OEWS / ONS ASHE / ESDC). Statistics only: never a per-job fact, never written back to jobs_v3.';

create index if not exists wage_reference_lookup_idx
  on public.wage_reference (country_code, occupation_code, region_code, experience_band);

alter table public.wage_reference enable row level security;
drop policy if exists wage_reference_read on public.wage_reference;
create policy wage_reference_read on public.wage_reference for select using (true);
grant select on public.wage_reference to anon, authenticated;

commit;
```

**为什么不复用 `job_salary_benchmarks`**：那张表主键是 `direction × country × experience_band`（本站自己的 `direction` 词表），没有 SOC、没有 vintage、没有百分位外沿；混进去会导致「官方数据和本站统计无法区分来源」，而来源恰恰是展示层最需要的东西。

### 3.4 岗位 → SOC/NOC 的映射（基准能否用上的前提）

| 步骤 | 做法 | 备注 |
|---|---|---|
| 1 | 用现有 `job_function`（0175 已建，14 类）+ `title` 关键词出候选 SOC 组 | 不要一步到位精确到 6 位 SOC |
| 2 | `country_code + region` → OEWS 的州/MSA / ASHE 的 region | 映射表可手工维护（几十行） |
| 3 | `experience_min_years` → `experience_band`（<1 entry / 2–4 mid / 5–7 senior / 8+ lead） | 与 0172 的桶定义保持一致 |
| 4 | 都失败 → 基准为空，展示走 state D | 宁可空，不要用全国平均硬套 |

### 3.5 置信度打分（确定性规则，可解释）

从 0.90 起算，按下表加/减，最后夹到 `[0.20, 0.95]`。**它是序数**：只用于排序、四态判定和「进不进筛选」，不要在产品文案里写成百分比。

| 条件 | 调整 | 依据 |
|---|---:|---|
| 结构化字段直出（`official_payload`，如 Lever `additional` / Oracle `SalaryRange`） | +0.05 | 不是从散文里抠的 |
| 只在 JD 正文命中 | +0.00 | 默认基线 |
| 币种显式写明（`USD`/`€`/`£` 或明确符号） | +0.00 | 默认已要求 |
| 币种按 `country_code` 推断 | −0.15 | 加拿大/新加坡裸 `$` 会错 |
| 周期显式写明（`per year` / `per hour` / `/annum`） | +0.05 | — |
| 周期靠量级推断（`$21.00 - $30.00` → 时薪） | −0.25 | 错一次就是 2080 倍 |
| 周期未写、按年假设 | −0.10 | 87% 的行属于此类，但证据强（97% 落在 60k 以上） |
| 原文自称 estimated / 估算 / 约 | −0.15 | 雇主自己都不确定 |
| 多档区间被压成一条 | −0.10 | 区间过宽 |
| 区间宽比 `max/min > 2.5` | −0.05 | 典型是「$80K–250K」通稿 |
| 年化后 < 20K 或 > 600K | −0.20 | 量级异常（币种或周期大概率错） |
| 量级与 `job_function` 明显不符（如 engineering 出现 `$18/时`） | −0.10 | 用现有 0175 的 `job_function` 做一致性检查 |

分档用途：`≥0.80` → state A 候选；`0.50–0.80` → state B（加「约」）；`<0.50` → 只进详情页弱提示，不进筛选与排序。

---

## 4. 解析规则（raw → structured）

### 4.1 流水线（每步失败都有明确结局，不静默）

```
salary_range (text)
  → [1] 归一化（Unicode 连字符/不换行空格/千分位/货币符号）
  → [2] 语义标记（estimated? base vs total comp? multi-band? 是否预算/营收串?）
  → [3] 抽金额（区间、单值、万/千/k/m 后缀、欧式小数点）
  → [4] 周期（显式 → 推断 → 假设年，三级留痕）
  → [5] 币种（显式 → 符号 → 按国家推断，三级留痕）
  → [6] 年化 + 合理性校验（时薪 ×2080 / 日 ×260 / 周 ×52 / 双周 ×26 / 月 ×12）
  → [7] 落库：数值 + provenance + confidence + evidence 原句
```

### 4.2 硬规则（含本轮新发现）

| 规则 | 内容 | 例子 |
|---|---|---|
| R1 | **无周期 + max < 1000**：默认拒收；**但若带显式币种且有小数**，判为时薪并记 `period_inferred=true` | `USD 27 - USD 48.8` → 时薪，conf 0.45 |
| R2 | **多档区间**（`;` 分隔 ≥2 段）：取第一段为主值，`salary_multi_band=true`；若各段 min/max 差异 >30%，置信度 ×0.8 | `$23.13 to $57.43; $24.42 to $51.15` → 23.13–57.43，标 multi_band |
| R3 | **截断串**：首段不以 `$`/数字开头，或长度 <6 且不含完整数字对 → `refused_truncated` | `000 - $31`、`800 - $117` |
| R4 | **预算/营收串**：出现 `M` 后缀且量级 > 10,000,000 → 拒收（不是薪资） | `$90-120M` |
| R5 | **`per hour` 紧贴数字**：`(\d)(per\|an\|a)(hour\|year)` 之间允许零空格 | `$19.15per hour` |
| R6 | **年化上限 2.5M**：超过即拒收（现有逻辑），并记 `refused_out_of_range` | — |
| R7 | **零下界**：`0.00 - $157,450` 的 0 当作缺失，不当作 $0 下限（现有逻辑） | — |
| R8 | **周期未写**：按年假设但必须 `period_guessed=true`，UI 不显示「/年」 | 87% 的行走这条 |
| R9 | **欧元/欧陆小数**：`€42.800` 三位一组按千分位；`49,34` 两位按小数（现有逻辑） | — |
| R10 | **estimated 语义**：命中 `estimated\|estimate\|估算\|预估\|约` → `salary_estimated=true`，置信度 ×0.75，UI 措辞改为「约」 | 实测 Greenhouse 欧洲岗位、Lever Palantir 均出现 |
| R11 | **basis**：命中 `base salary\|base pay\|含股权\|equity\|bonus\|total compensation` → `salary_basis`，UI 需要说明含不含 | Cloudflare/Ashby 正文都写 "base salary only" |

### 4.3 解析失败怎么办（五种结局，不许有第六种「猜一个」）

| 结局 | 条件 | 落库 | 展示 |
|---|---|---|---|
| 成功 | 有金额 + 有或可推周期 | `salary_min/max/annual_*` + confidence | state A/B |
| 拒收-周期不明 | 小区间无单位 | `salary_parse_status='refused_unstated_period'`，数值列 null | 若在职且州法要求 → 进人工复核队列；否则 state C/D |
| 拒收-有歧义 | 多来源冲突、无法判定是薪资 | `refused_ambiguous` | state C/D |
| 拒收-越界 | 量级不合理 | `refused_out_of_range` | state D |
| 无文本 | `salary_range` 空 | `no_text` | state C/D |

**人工复核队列**：只收「在 pay transparency 辖区 + 有文本但拒收 + 该岗位为 S/A 档」的交集，控制在每天几十条量级，用现有 admin 面板承载。

### 4.4 写入链路（这是真正的修复）

现在的问题不是解析器，而是**解析是一次性脚本**。建议：

```
ingest（jobs_feed / connectors / backfill-official-job-details）
   └─ 写完 salary_range 后，同一事务内调用 deriveSalary()（复用 src/lib/salary-parse.ts）
       └─ 写 salary_* 派生列 + confidence + evidence
nightly：只重跑「salary_range 变了 或 salary_parse_status is null」的行（分区扫描，带上限）
```

验收 SQL（可直接跑）：

```sql
-- 1) 回填覆盖率：应 >95% 的非空文本都有结论（parsed 或某个 refused_*）
select salary_parse_status, count(*)
from public.jobs_v3
where nullif(btrim(salary_range), '') is not null
group by 1 order by 2 desc;

-- 2) 不该存在的组合：有文本却没状态
select count(*) from public.jobs_v3
where nullif(btrim(salary_range), '') is not null and salary_parse_status is null;

-- 3) 已解析但缺币种/周期留痕（应为 0）
select count(*) from public.jobs_v3
where salary_min is not null and (salary_currency is null or salary_period is null and salary_period_guessed is null);
```

---

## 5. 展示策略（四种状态，没有第五种）

### 5.1 状态机

| state | 条件 | 主展示 | 副文案（必须出现） | 视觉强度 |
|---|---|---|---|---|
| **A. 岗位披露** | `salary_annual_*` 有值，`salary_source_tier ∈ {employer_posting, mandated_disclosure}`，`confidence ≥ 0.8`，`estimated=false` | `$135K–200K/年` | 「来自招聘页原文」+ 可点「查看原文」 | 强（正常字号） |
| **B. 岗位披露但为估算** | 同上，但 `salary_estimated=true` 或 `confidence 0.5–0.8` 或 `multi_band=true` | `约 $135K–200K/年` | 「雇主在原文中标注为估算区间」/「该岗位含多档区间，此为最低一档」 | 中（加「约」） |
| **C. 未披露 → 基准** | 无 `salary_annual_*`，且 `wage_reference` 或 `job_salary_benchmarks` 有 n≥30 的桶 | `参考 $120K–170K/年`（区间用 p25–p75） | 「同类岗位参考区间 · 基于 {{n}} 个岗位 · {{vintage}}」「**不是该岗位公布的薪资**」 | 中弱（灰底/小字，与 A 明确区分） |
| **D. 什么都没有** | 上述都不满足 | `薪资未公开` | 不出现任何数字 | 弱 |

**硬约束（写进代码评审清单）**

1. **A/B 与 C 不能同屏并列成一行**：要么「岗位薪资」，要么「参考区间」，否则用户会把参考读成岗位事实。
2. **C 态禁止出现「该岗位」字样**，只能用「同类岗位」「该职能」。
3. **不制造假精度**：`$135,000` 不要渲染成 `$135,432`；区间四舍五入到 1K。
4. **时薪不年化展示**：`$20–24/时` 保持原样，年化值只用于筛选与排序（`salary_annual_*`），避免「$41,600–49,920/年」这种把兼职岗位放大成全职的错觉。
5. **周期靠假设的不写「/年」**（87% 的行属于此类）：`$135K–200K` 就够，加 `/年` 等于替雇主承诺。
6. **跨币种不比较、不排序**：筛选器按 `country_code` 先分域。
7. **confidence < 0.5 一律不进筛选，只在详情页以弱提示出现**。

### 5.2 AI 选岗里怎么用（与 `src/lib/ai-match-scoring.ts` 对齐）

| 情形 | 用法 |
|---|---|
| A/B 态 | 用 `salary_annual_min/max` 做「薪资匹配度」软分（用户期望区间落在岗位区间内 → 满分） |
| C 态 | 只能用基准做「该地区该职能是否高于用户预期」的粗判，且 prompt 里必须带「这是参考区间不是该岗位」 |
| D 态 | **不计分、不提及**，不允许模型用地区常识补一个数字 |

> 现有 `ai-match-scoring.ts` 已经有 `fieldStatus(job.salary_range, ...)` 的前置逻辑，改造成本低：把「有没有文本」升级成「四态 + confidence」。

---

## 6. MVP 顺序

| 阶段 | 内容 | 验收 | 回滚 |
|---|---|---|---|
| **P0（1 周，收益最大）** | ① 解析进写入链路（ingest 内同步派生）② 一次性补齐 33,647 条缺口（抽样验证 88% 可解析）③ 修 4 个解析 bug（R1/R3/R4/R5）+ 多档区间 R2 ④ 补 `salary_parse_status` 与监控 SQL | 非空文本的 `salary_parse_status` 覆盖率 100%；`salary_min` 从 73,213 提升到 ≥95,000；`test-salary-parse.ts` 新增 8 条断言全绿；抽样 200 条人工对照误差 ≤2% | 只写新列；回滚 = 重跑旧版本解析器覆盖 + `drop column salary_parse_status` |
| **P1（2 周）** | ① `wage_reference` 建表 ② 导入 OEWS（美国）+ ASHE（英国）③ 岗位 → SOC/NOC × region 映射 ④ 上线 state C 展示与文案 | 有基准的岗位占比 ≥60%（美英）；C 态页面抽样 20 条，区间与 OEWS/ASHE 原始表可对账；A/B/C/D 四态互斥测试 | `drop table wage_reference`；C 态功能开关 `SALARY_BENCHMARK_UI=false` |
| **P2（3–4 周）** | ① LCA `WAGE_RATE_OF_PAY` 聚合（公司×SOC×州）② pay transparency 州标记 + 抓取优先级调整（Lever/Ashby 先行）③ `salary_confidence` 参与排序 | 置信度分桶分布合理（≥0.8 的占比与人工复核一致率 ≥85%）；LCA 聚合无跨公司串号 | 各特性独立开关 |

### 明确不做（比做哪些更重要）

- ❌ 把 OEWS/ASHE/Job Bank **写回** `jobs_v3.salary_range`（造数据 + 违反 provenance 网关）。
- ❌ 抓 levels.fyi / Glassdoor / Indeed / Payscale（反爬 + 条款 + 自报偏差）。
- ❌ 用 LLM 从 JD 里「读出」薪资数字（现有正则+规则已 91.7%，LLM 只用于极少数冲突复核，且必须人工签字）。
- ❌ 用 prevailing wage 当展示薪资（它是合规下限，会系统性偏低）。
- ❌ 在没有 vintage 的情况下展示任何基准（用户会把 2022 年的 OEWS 当今天行情）。
- ❌ 给 D 态岗位编一个「行业平均」显示（现有 D 态文案「薪资未公开」已经是正确答案）。

---

## 7. 风险与合规

| 风险 | 说明 | 缓解 |
|---|---|---|
| 把基准当岗位薪资 | 最容易被投诉/误导的点 | 四态硬隔离 + C 态文案固定（已有 `jobDetail.salaryBenchmarkNote`） |
| pay transparency 误判 | 州法门槛（人数）、生效日、远程可填补岗位规则都可能变 | 只做「提示」不做「承诺」；州规则表带版本号与来源链接 |
| 雇主「估算」被当成承诺 | 实测 Lever/Greenhouse 原文就写 estimated | `salary_estimated` → 文案加「约」+ 副标说明 |
| 时薪年化误导 | 兼职/零售岗位年化后放大 2080 倍观感 | 展示保留原周期，年化只做筛选 |
| 多档区间压缩 | 现在会生成过宽区间（23–64/h） | R2 规则 + `multi_band` 标记 |
| LCA 匹配错公司 | 公司名变体、子公司、代理律所 | 只做公司级聚合，不做岗位级；带 `match_method` |
| 数据 vintage 过期 | OEWS 年度、LCA 季度滞后 | `source_vintage` 必填，UI 显示年份，超过 24 个月不展示 |
| 币种推断错误 | 裸 `$` 在 CA/SG/AU | `salary_currency_inferred=true`，筛选器排除或单独标注 |

---

## 8. 本次未验证（落地前必须补）

| 项 | 为什么没验证 | 怎么补 |
|---|---|---|
| OEWS / OFLC / LCA 的真实表头与字段名 | 本机对 `*.bls.gov` / `*.dol.gov` 全部 403（地区封锁） | 在可访问的机器下载一份 OEWS 州文件 + 一份 LCA 季度文件，`head -1` 核对；差额写回本文 §2 |
| 各州 pay transparency 的生效日与门槛 | `cdle.colorado.gov` 明确「按国家封锁」，其余站点 404 | 官方原文逐个截图归档，做成 `pay_transparency_rules` 小表 |
| Ashby 鉴权 API 的 `compensationTierSummary` | 无 API key | 用一家合作客户 key 打一次 `jobPosting.list` |
| Workday 是否有结构化 comp 字段 | 本项目无 Workday connector | 挑 2–3 个 Workday 租户实测 cxs 接口 |
| ONS ASHE 具体 xlsx 的表号/列名 | 只验证到数据集元数据层 | 下 Table 14/15 各一份 |
| Job Bank 是否有可编程入口 | 页面 JS 渲染，`/api/v1/wages` 500 | 找 ESDC 开放数据目录 |
| `.env.local` 是否指向生产库 | 指向 `127.0.0.1:5439` | 与运维确认；本文所有 DB 数字都按「该实例」口径标注 |

---

## 9. 参考

- BLS OEWS 下载入口：<https://www.bls.gov/oes/oes_dl.htm>（📄，本机 403）
- BLS 公开 API：<https://api.bls.gov/publicAPI/v2/>（📄，本机 403）
- DOL OFLC 绩效/披露数据：<https://flag.dol.gov/performance-data>（📄，本机 403；字段见 `03-visa.md` §3.1）
- DOL OFLC 现行工资查询：<https://flag.dol.gov/wage-data/wage-search>（📄，本机 403）
- ONS 数据集 API：<https://api.beta.ons.gov.uk/v1/datasets>（✅ 200）
- ONS ASHE 数据集检索：`https://api.beta.ons.gov.uk/v1/search?contentType=dataset&q=hours+and+earnings`（✅ 200，含 Table 14 = 4 位 SOC、Table 15 = 地区 × 4 位 SOC）
- 加拿大 Job Bank 工资比较：<https://www.jobbank.gc.ca/trend-analysis/search-wages>（✅ 200，JS 渲染）
- Greenhouse Job Board API：<https://boards-api.greenhouse.io/v1/boards/{token}/jobs>（✅ 实抓 3 家，metadata 无薪资）
- Lever Postings API：<https://api.lever.co/v0/postings/{org}?mode=json>（✅ 实抓 Palantir，薪资在 `additional[].text == "Salary"`）
- Ashby Public Job Board API：<https://api.ashbyhq.com/posting-api/job-board/{org}>（✅ 实抓 Runway，公开接口无结构化薪资）
- Ashby 官方 API 文档：<https://developers.ashbyhq.com/>（📄；具体页本轮 404，需再定位 `jobPosting.list`）
- levels.fyi robots（人机验证）：<https://www.levels.fyi/robots.txt>（✅ 405 + CAPTCHA）
- Glassdoor robots：<https://www.glassdoor.com/robots.txt>（✅ 200）
- Indeed robots：<https://www.indeed.com/robots.txt>（✅ 200，封 `/api/fetch/mc-anon`、`/api/getrecjobs`、`/cmp/_/`）
- Payscale robots：<https://www.payscale.com/robots.txt>（✅ 200，封 `/by_Job`、`/Job-Listings`）
- 仓库内相关文件：`src/lib/salary-parse.ts`、`supabase/migrations/0172_job_salary_benchmarks.sql`、`0175_derived_columns.sql`、`scripts/backfill-salary.ts`、`scripts/build-salary-benchmarks.ts`、`src/lib/job-card-v2.ts`、`src/lib/job-connectors/{greenhouse,lever,ashby,oracle-hcm,phenom}.ts`、`docs/job-filter-s7-salary-dryrun.md`、`docs/job-field-coverage-report.md`

**本次实测脚本（临时产物，可复跑，未纳入业务代码）**：`tmp/salary-probe.mjs`（形态抽样）、`tmp/salary-parse-stats.ts`（解析器成绩单）、`tmp/salary-gap.ts`（未解析缺口可救回率）、`tmp/salary-derived-state.mjs`（派生列状态）、`tmp/probe-ats.mjs` / `tmp/probe-greenhouse-content.mjs`（ATS 薪资字段实测）、`tmp/probe-web.mjs` / `tmp/probe-web2.mjs` / `tmp/probe-ons.mjs`（外部源可达性）。

---

## 10. 给下一个任务的入口

1. **先做 P0，别先拉外部数据**：`tmp/salary-gap.ts` 已经证明 3.3 万条缺口里 88% 用现成解析器就能补；这一步不需要任何新依赖、不涉及任何外部授权。
2. **解析要进写入链路**，否则三个月后又会出现一次「33,647 条没解析」。落点在 `src/lib/job-sync.ts` 与 `scripts/backfill-official-job-details.ts` 写完 `salary_range` 之后。
3. **多档区间（7.9%）必须在 P0 修**：现在的 min-of-min/max-of-max 会产出「$23–64/时」这种把 4 个级别揉一起的假区间，比没有薪资更危险。
4. **P1 的第一件事是映射，不是下载**：OEWS 4,000 行数据好拿，难的是「岗位 → SOC × region」。先用现有 `job_function` + `country_code` 做一版粗糙映射，量出覆盖率再决定要不要上更细的模型。
5. **把「雇主说是估算」当成一级字段**：这是本轮实测里最意外的发现（Lever/Greenhouse 都在用 `Estimated` 措辞），它同时影响置信度、文案合规和用户信任。
