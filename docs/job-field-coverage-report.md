# 岗位事实字段覆盖率：上线前真实抽样（2026-12-08）

> 性质：只读数据质量审计。未改代码、未写库、未提交。
> 数据源：旧 API `http://127.0.0.1:5200`（本机只读视图），数据时点 2026-12-08 10:03–10:08 (+08:00)。
> 样本：列表首页 100 条 + 深页对照 100 条 + 详情 20 条（另补 4 条正向/边界样本）+ 全库聚合 facets（517,732 条）。
> 复现命令见 §6；限制与未验证项见 §7。

## 0. 结论

- **唯一真正"零覆盖"的是截止日期**：列表 0/100、深页 0/100、详情 0/20，全库也只有 0.20%（1,045/513,641，见 `docs/job-deadline-coverage-2026-12-07.md`）。100 条抽样的期望命中是 0.2 条，抽到 0 条不意外。
- **Sponsor 有结论的只有 7.91%**（yes 4,870 + no 36,070），**92.09% 是显式 unknown**。这不是"没采到"而是"采集到了但值是未知"，前端 `require_yes` 筛选在全库只能命中 4,870 条。
- **薪资"本岗明示"14.16%，但"详情页能看到数字"接近 100%**：详情接口在本岗无薪资时返回 `salary_benchmark`（p50），20/20 都有值；两个口径必须分开说。
- **首屏 100 条不能代表全库**：这 100 条全部是 12-08 09:03–09:59 入库的同一批采集，薪资只有 4.0%，深页（offset 199,900）11.0%，全库 facets 14.16%。用首屏估全库会低估 3.5 倍。
- **"字段有值"≠"值可用"**：`company_profile` 70% 有对象，但只有 35% 有正文，另有 35% 是 `profile_status=pending` 的空壳；`employment_category` 100% 有字符串，其中 41% 是显式「未知」。
- 展示层已有安全回退（薪资「薪资未注明」、Sponsor「Sponsor 未注明」、公司「未提供」），但**工作方式与截止日期没有回退文案**——缺值时整段不渲染，用户无法区分"岗位没有"与"我们没核实"。

## 1. 样本与方法

### 1.1 实际请求

| # | 请求 | 返回 | 字节 | 耗时 |
|---|------|------|------|------|
| 1 | `GET /api/jobs?page=1&limit=100&summary=1` | 100 条（`pagination.total=523,078`） | 215,761 | 9.47 s |
| 2 | `GET /api/jobs?page=2000&limit=100&summary=1`（offset 199,900，偏差对照） | 100 条 | 230,956 | 14.34 s |
| 3 | `GET /api/jobs/{id}` × 24 | 24 条详情，全部 200 | 2,480–23,538 | 0.81–4.67 s/条（20 条主样本合计 30.57 s） |
| 4 | `GET /api/jobs/facets` | 全库聚合，`total=517,732` | 5,497 | 0.34 s |

- 详情抽样：对首页 100 条的 id **按步长 5** 取 20 个，即 `670432, 670427, 670422, 670417, 670412, 670407, 670402, 670397, 670392, 670387, 670382, 670377, 670372, 670367, 670362, 670357, 670352, 670347, 670342, 670337`。共 19 家公司（Jobgether 占 2 条），方向 Finance 9 / SDE 6 / ML-AI 2 / PM 2 / Data 1，国家 US 9 / JP 3 / IN 2 / CA·AU·CN 各 1 / 空 3。
- 补充样本（不计入 20 条分母）：`670405`、`670370`（有明示薪资的两个格式）、`670431`、`670424`（remote / onsite 正向证据）。

### 1.2 口径与假设

1. **数据身份**：该端口返回 `total=523,078`，高于 12-07 文档记录的 513,641，判断为同一生产库的较新时点只读视图；未直连 Supabase，所有结论限定为"旧 API 返回"。facets 的 `total=517,732` 与列表 total 差 5,346（1.0%），推断 facets 只统计在招子集，未验证。
2. **时间基准**：`now = 2026-12-08 10:05 +08:00`；「过期」= `valid_through < now`。
3. **Sponsor 口径修正**：API 实际值域是 `yes / no / unknown`，不是简报里的 `verified / historical / unknown`。UI 再映射为 `explicit / likely / no / unknown`（`src/lib/job-card-v2.ts:37,408-424`），其中 `likely` 依赖 `company_sponsorship_history`，详情接口不返回，故无法抽样。本报告一律按 **yes+no = 有明确结论** 统计。
4. **「缺失」与「有值但未知」分开计**：缺失 = `null`/空串；有值但未知 = 显式 `unknown`/`未知` 枚举，或 `company_profile` 对象存在但 `description` 空、`profile_status=pending`。
5. 百分比一律使用当层分母；100 条样本给 Wilson 95% 区间，20 条样本只用于字段形态与值域，不用于估全库比例。
6. **偏差声明**：首页 100 条 `first_seen_at` 全部落在 2026-12-08 09:03–09:59（同一轮采集），Finance 方向占 54%；深页 100 条 `first_seen_at` 为 07-16–09-15，Finance 占 31%。

## 2. 覆盖率

### 2.1 总表

| 字段 | 列表 100 有值% | 详情 20 有值% | 全库（facets，517,732） | 口径与缺失判定 |
|------|----------------|----------------|--------------------------|----------------|
| 薪资 · 本岗明示 | **4.0%**（4/100） | **0.0%**（0/20） | **14.16%**（73,315） | `salary_range` 非空；含结构化与自由文本两种格式 |
| 薪资 · 仅参考 | 列表不返回 | **100%**（20/20） | 未统计 | `salary_benchmark.p50` 有值；仅当本岗无 `salary_range` 时返回 |
| 薪资 · 任一可见 | ≥4.0% | 100% | — | 明示 ∪ 参考 |
| 截止日期 · 有效 | **0.0%**（0/100） | **0.0%**（0/20） | **0.20%**（1,045/513,641，12-07 生产库，非本次接口） | `valid_through` 非空且 ≥ now |
| 截止日期 · 已过期 | 0 | 0 | — | 无值，故无过期可统计 |
| Sponsor · 有结论（yes/no） | **0.0%**（0/100） | **0.0%**（0/20） | **7.91%**（40,940；yes 0.94% + no 6.97%） | `sponsorship ∈ {yes,no}` |
| Sponsor · 显式 unknown | 100%（100/100） | 100%（20/20） | 92.09%（476,792） | 字段存在、值未知，不是缺失 |
| Sponsor · UI 的 likely | 无法测 | 无法测 | 无法测 | 需 `company_sponsorship_history`，接口不返回 |
| 经验 · 数值 | **57.0%**（57/100） | **60.0%**（12/20） | **52.78%**（`experience_band ≠ unknown`） | `experience_min_years` 或 `max` 非空 |
| 经验 · 文本 | 列表不返回 | 0.0%（0/20） | — | `experience_text` 非空；20/20 恒空 |
| 工作方式 | **46.0%**（46/100） | **30.0%**（6/20） | **43.65%**（225,988） | `workplace_type` 非空；值域未归一 |
| 地点 · 文本 | 100%（100/100） | 100%（20/20） | — | `region` 非空 |
| 地点 · 国家码 | 列表不返回 | 85.0%（17/20） | 90.21%（467,070） | `country_code` 非空 |
| 公司简介 · 对象 | 列表不带 | 70.0%（14/20） | — | `company_profile ≠ null` |
| 公司简介 · 有正文 | **32.0%**（32/100，卡片 `oneLiner`） | **35.0%**（7/20，`description`） | — | 正文非空；pending 空壳不计 |
| JD 正文 | 92.0%（92/100） | 90.0%（18/20） | — | `description` 非空 |
| 结构化要求 | 列表不返回 | 60.0%（12/20） | — | `requirements_structured.section_count ≥ 1` |
| 雇佣类别 · 有效值 | 59.0%（59/100） | 60.0%（12/20） | unknown 28.47% | 非空且 ≠「未知」；列表另有 41% 显式「未知」 |
| 雇佣类型 | 21.0%（21/100） | 15.0%（3/20） | — | 非空；值域 `FullTime / Full-time / Regular / contract` 未归一 |

Wilson 95% 区间（100 条）：薪资 1.6–9.8、经验 47.2–66.3、工作方式 36.6–55.7、JD 85.0–95.9、截止 0–3.7、公司 oneLiner 23.7–41.7。（20 条）：经验 38.7–78.1、工作方式 14.5–51.9、简介正文 18.1–56.7、benchmark 83.9–100。区间宽度说明 20 条详情只适合看"形态"，比例请用 facets。

### 2.2 facets 与列表交叉验证

| 字段 | facets 全库 | 首页 100 | 深页 100 | 判断 |
|------|-------------|----------|----------|------|
| 薪资本岗明示 | 14.16% | 4.0% | 11.0% | 首页是异常低端；**全库以 14.16% 为准** |
| 工作方式 | 43.65% | 46.0% | 48.0% | 三处一致 |
| 经验 | 52.78% | 57.0% | 73.0% | 首页偏低、深页偏高，全库居中 |
| Sponsor unknown | 92.09% | 100% | 100% | 一致，unknown 是绝对多数 |
| Sponsor 有结论 | 7.91% | 0% | 0% | 一致（抽样期望 <1 条） |
| 截止日期 | 0.20%（12-07 文档） | 0% | 0% | 一致 |
| 雇佣类别 unknown | 28.47% | 41% | — | 批次差异（新入库批次 unknown 更多），非矛盾 |

facets 的 `has_salary=true` 与源码注释「only ~14% of the catalogue has a salary string」（`src/lib/salary-parse.ts:5`）互相印证。

### 2.3 首屏为什么只有 4% 薪资

- 首页 100 条 `first_seen_at` 全部在 09:03–09:59，是同一轮采集的新入库批次；深页（offset 199,900）的 `first_seen_at` 是 07-16–09-15。
- 方向结构也不同：首页 Finance 54% / SDE 26%，深页 Finance 31% / ML-AI 22% / SDE 21%。首页偏金融，但这只是结构差异，不能据此推断方向与薪资覆盖率的因果。
- 来源结构（首页，按 `job_url` 主机）：Greenhouse 31、Lever 23、Ashby 10、boards.greenhouse 6、Workday 各站点 11、其他公司官网 19。4 条有薪资的分布在 Loft Orbital（Ashby）×2、CESO、Clera，**样本太小，不能归因到某个 ATS**。
- 结论：首屏只能说明"最新批次覆盖率低"，不能代表全库；全库薪资缺口按 14.16% 记。

## 3. 典型缺失案例

### 3.1 缺失（字段为 null / 空串）

| 岗位 id | 公司 · 岗位 | 有值 | 缺失 |
|---------|-------------|------|------|
| 670432 | REGENT · Modeling & Simulation Engineer | region、description、country US、employment_type、benchmark p50=160,500 | salary_range、valid_through、sponsorship 结论、workplace_type、经验数值、company_profile |
| 670412 | Netskope · Sr. Cloud Support Engineer | region、country JP、benchmark p50=159,500 | **description 空**、salary_range、valid_through、sponsorship、workplace、经验、company_profile |
| 670392 | Jobgether · QA Engineer（India） | description 1,027 字、经验 3 年、workplace=remote、requirements 2 节 | salary_range、valid_through、sponsorship、company_profile |
| 670427 | Jobgether · Engineering Manager, Authorization | 经验 12 年、workplace=remote、description 1,072 字 | salary_range、valid_through、sponsorship、company_profile |
| 670377 | ALTEN Technology USA · Technical Program Manager | workplace=Onsite、benchmark country n=2,485 p50=177,300 | **description 空**、salary_range、deadline、sponsorship、经验、company_profile（pending 空壳） |

`670412` 是信息量最少的样本：详情页只剩标题、地点、申请链接和参考薪，JD 正文都没有。首页共 8 条空 JD（`670416`、`670412`、`670377`、`670369`、`670366`、`670363`、`670345`、`670344`），集中在 Netskope / Coupang / Akuna。

### 3.2 有值长什么样（正向证据）

| 岗位 id | 公司 · 岗位 | 证据 |
|---------|-------------|------|
| 670405 | Loft Orbital · Senior Electrical Systems Engineer | `salary_range = "min: 150000; max: 200000; currency: USD; interval: per-year-salary"`，`salary_source=official_payload`；有明示时 `salary_benchmark=null` |
| 670370 | Clera · Senior Systems Integration Engineer | `salary_range = "$200,000 to $350,000 annually"`，`salary_source=official_description`；`company_profile` ok，domain=clera.io |
| 670362 | SpaceX · Sr. Process Safety Engineer | 经验 5 年、`industry=Aerospace & Defense`、benchmark country n=4,318 p50=166,500、简介 74 字 |
| 670347 | Monks · Data Specialist | 简介 ok（144 字）、description 4,900 字、benchmark country n=4,173 p50=157,500 |

两个格式并存是事实：`official_payload` 写结构化串，`official_description` 写自由文本。`parseSalaryRange`（`src/lib/salary-parse.ts`）设计上两者都要吃，本次未做运行时验证（见 §7）。

### 3.3 字段存在但值未知（不是缺失）

| 现象 | 数量 | 证据 |
|------|------|------|
| `sponsorship="unknown"` | 20/20（详情）、全库 92.09% | 670432、670427、670397 等全部如此 |
| `employment_category="未知"` | 列表 41/100；详情 8/20 | 670422、670417、670412、670392、670387、670382、670347、670337 |
| `company_profile` 对象 + `description` 空 + `profile_status=pending` | 7/20 | 670337、670342、670357、670377、670387、670417、670422 |
| `experience_text` 字段存在但恒空 | 20/20 | 全部详情返回 `null` |
| 证据说已验证、值却为空 | 1/20 | 670432：`field_evidence.experience = verified / official_description`，但 `experience_min/max/text` 全空 |
| `valid_through` 空且 `deadline` 证据 = `pending_recheck` | 20/20 | 与 12-07 文档「有证据无值」是同一类问题 |

670370 另有一处需要人工核查的疑点：`company_profile.description` 是罗马尼亚语的建站/电商服务商文案（"Realizare site-uri web premium…"），与该岗位（加州系统集成工程师）不匹配，疑似域名或简介错配。本次不判定对错，仅标注。

## 4. 对前端的影响

| UI 位置 | 触发条件 | 用户看到 | 代码 |
|---------|----------|----------|------|
| 列表卡片薪资 | `salary_range` 为空或解析失败 | 灰字「薪资未注明」 | `src/components/job-card-v2.tsx:151,175`；文案 `src/lib/language-context.tsx:1596` |
| 列表卡片 Sponsor | `kind=unknown` | 「Sponsor 未注明」 | `job-card-v2.tsx:124`；`language-context.tsx:1613` |
| 列表卡片办公方式 | `card.location.workModel=null` | **整段不渲染**（无「未标注」） | `job-card-v2.tsx:139` |
| 详情页薪资 | `salaryLabel=null` | 「薪资未注明」大字 + 下方参考薪卡片 | `src/components/job-detail/job-detail-ui.tsx:539`；`job-detail-view.tsx:980-982` |
| 详情页参考薪 | 有 benchmark 且本岗无薪资 | 「参考年薪 · 基于 N 个同类岗位」「本站同类岗位统计的中位区间，不是该岗位公布的薪资」 | `job-detail-ui.tsx:548-573`；`language-context.tsx:1653-1655` |
| 详情页截止日期 | `deadlineLabel` 与 `remaining` 都 null | **整行不渲染** | `src/app/jobs/[id]/job-detail-view.tsx:517-519,986-990` |
| 详情页 Sponsor 面板 | `kind=unknown` | 「Sponsor 未注明」+ 免责声明，不显示依据 | `job-detail-ui.tsx:463-491` |
| 详情页公司 | 简介抓不到 | 「未提供」（明确不猜） | `job-detail-view.tsx:1009` |
| 卡片职级 | `level` 由标题/年限推导 | 75% 卡片有职级，经验缺失时仍显示；详情不显示年限 | `src/lib/job-card-v2.ts:176-206` |

要点：

1. **有回退文案的只有薪资、Sponsor、公司简介**。办公方式缺 54%，截止日期缺 99.8%，两者都是"静默缺省"用户看不到任何提示。建议统一改成「未核实」而不是"不渲染/不适用"——现在用户会把"我们没采到"读成"这个岗位不需要坐班/没有截止日期"。
2. **Sponsor unknown 92.09% 会让筛选式功能失效**：AI 选岗的 `require_yes` 在全库只有 4,870 条可命中（0.94%）。建议筛选器直接显示命中数或"多数岗位未标注"，避免用户以为筛选坏了。
3. **参考薪把"详情页没薪资"降到了接近 0**，且文案明确标注"不是该岗位公布的薪资"，口径是干净的。风险在参考值本身：`scope=any-country` 的 10/20 会用全球池子（如 670392 印度岗，n=5,024，p50=137,500），跨国可比性弱；`scope=country` 的样本量在 359–31,076 之间，359 的 country 池（670352）也偏小。
4. **`readWorkModel` 会拿 region 文本兜底推断**（`job-card-v2.ts:152-172,580`），但本样本里 54 条 workplace 为空的岗位，region 中没有任何 remote/hybrid/onsite 线索（实测 0 条可补），所以 UI 的办公方式基本等于 `workplace_type` 的覆盖率。
5. **工作方式值域未归一**：`Remote / remote / OnSite / onsite / hybrid / On-Site` 六种写法并存，列表接口返回原值，靠前端正则归一才没出问题。这属于数据层该收口的地方，不应长期依赖展示层容错。
6. **`company_profile` 空壳（70% 有对象、35% 有正文）**：若右侧栏按"对象存在"渲染，会出现空白卡片；建议 API 层把 `profile_status=pending` 且 `description` 空的归一为 `null`。

## 5. 建议

### 5.1 采集优先级

| 优先级 | 字段 | 当前 | 建议动作 |
|--------|------|------|----------|
| P0 | 截止日期 | 0.20% | 只走连接器结构化字段（Workday `endDate`、Oracle HCM、Phenom、Greenhouse/Lever/Ashby payload）；页面文本重抓实测 500 页只出 1 条（12-07 文档），不要投入。展示侧继续只放 verified。 |
| P0 | Sponsor | 有结论 7.91% | 逐岗抓 JD 成本高；先做**公司级历史证据**（`company_sponsorship_history` → UI `likely`），它的采集面比逐岗小一个量级。unknown 永远不能渲染成 no，现有 `readSponsorshipV2` 已保证。 |
| P1 | 薪资 | 14.16% | 详情页有 benchmark 兜底，用户可见度不差；先补"已采集未回写"的结构化 payload（3 条 official_payload 说明通道是通的），再谈全量回填。 |
| P1 | 工作方式 | 43.65% | 连接器 location/payload 里顺带取（Greenhouse `location.name`、Workday `remoteType`），不需要逐页抓。remote 是留学生强需求，优先。 |
| P2 | 公司简介 | 正文 ~35% | 先修归一（空壳→null）+ 抽 50 条验 domain 准确性（670370 已暴露疑似错配），再谈覆盖率。 |
| P2 | 经验 | 52.78% | 缺口集中在 Finance feed；前端有标题推导兜底，可后置。 |
| P3 | JD 正文 | 92% | 8 条空 JD 按来源重抓（Netskope / Coupang / Akuna）。 |

### 5.2 上线前是否需要回填

- **不阻断上线**：没有字段会被错误展示——unknown 不会被渲染成 no，参考薪有明确免责文案，公司简介抓不到显示「未提供」。
- **上线前建议做的不是回填，是修展示**（三项，成本远低于回填）：
  1. 办公方式、截止日期补「未核实」文案（当前是静默不渲染）；
  2. `company_profile` 空壳归一为 `null`，避免空白卡片；
  3. AI 选岗的 Sponsor 筛选显示命中数（全库 yes 仅 4,870）。
- **不建议上线前做大回填**：截止日期回填按 12-07 测算需复核 750 万页量级，ROI 最差；该文档已定 3% 目标与连接器路径。

### 5.3 可接受的未知率阈值（建议值，需产品确认）

| 字段 | 当前 | 建议上线门槛 | 理由 |
|------|------|--------------|------|
| 薪资本岗明示 | 14.16% | ≥20% | 详情页有参考薪兜底，卡片「薪资未注明」可容忍到 80% |
| 截止日期 | 0.20% | 不设门槛，只做展示门控；3% 作季度目标 | 官网本身多数不写（实测 0.2%） |
| Sponsor unknown | 92.09% | ≤90%（有结论 ≥10%） | 低于此，`require_yes` 筛选形同虚设 |
| 工作方式 | 43.65% | ≥60% | 远程/坐班是硬筛选条件 |
| 公司简介正文 | ~35% | ≥60% | 详情页右侧栏信息密度 |
| 经验 | 52.78% | ≥70% | AI 选岗分层输入 |

以上阈值为本报告基于数据分布的判断，**不是产品定过的指标**，需要产品/运营确认后再写进验收。

## 6. 复现脚本片段

PowerShell（本机 7.x）：

```powershell
$base = 'http://127.0.0.1:5200'

# 1) 列表（9–15 s，215 KB）
$list = Invoke-RestMethod "$base/api/jobs?page=1&limit=100&summary=1"

# 2) 步长 5 抽 20 个 id，逐条详情（0.8–4.7 s/条）
$ids = 0,5,10,15,20,25,30,35,40,45,50,55,60,65,70,75,80,85,90,95 |
  ForEach-Object { $list.jobs[$_].id }
$details = foreach ($id in $ids) { Invoke-RestMethod "$base/api/jobs/$id" }

# 3) 全库聚合（0.3 s）
$facets = Invoke-RestMethod "$base/api/jobs/facets"

# 4) 覆盖率计算
$n = $list.jobs.Count
@{
  salary     = ($list.jobs | Where-Object { $_.salary_range }).Count
  deadline   = ($list.jobs | Where-Object { $_.valid_through }).Count
  experience = ($list.jobs | Where-Object { $null -ne $_.experience_min_years -or $null -ne $_.experience_max_years }).Count
  workplace  = ($list.jobs | Where-Object { $_.workplace_type }).Count
  region     = ($list.jobs | Where-Object { $_.region }).Count
} | ForEach-Object { '{0}: {1}/{2} = {3:P1}' -f $_.Key, $_.Value, $n, ($_.Value / $n) }
```

curl + jq（Git Bash / WSL）：

```bash
BASE=http://127.0.0.1:5200
curl -s "$BASE/api/jobs?page=1&limit=100&summary=1" -o list.json
curl -s "$BASE/api/jobs/facets" -o facets.json

jq '.pagination' list.json
jq '[.jobs[] | select(.salary_range != null and .salary_range != "")] | length' list.json
jq '[.jobs[] | select(.valid_through != null and .valid_through != "")] | length' list.json
jq '.dimensions.has_salary' facets.json
jq '.dimensions.sponsorship, .dimensions.workplace_mode, .dimensions.experience_band' facets.json

# 详情循环（步长 5）
jq -r '.jobs | to_entries[] | select(.key % 5 == 0) | .value.id' list.json |
  while read -r id; do curl -s "$BASE/api/jobs/$id" -o "d_$id.json"; done
```

实测耗时范围：列表 9.47 s / 14.34 s（首页 / 深页），详情 0.81–4.67 s（20 条合计 30.57 s），facets 0.34 s。列表接口慢，单次请求按 120 s 超时设置。

## 7. 未做与限制

- 未连接 Supabase 生产库，未执行 SQL；全库数字只来自 `facets` 与 `docs/job-deadline-coverage-2026-12-07.md`。
- 未抽样 `company_sponsorship_history`，UI 的 `likely`（历史推断）态无法测量；因此 Sponsor 的"有结论率"只覆盖 yes/no 两态。
- 20 条详情样本量小（区间宽），只用于字段形态与值域，不用于估全库比例。
- 未验证下一轮 feed 同步后首屏薪资是否回升（本轮观察窗口只有几分钟）。
- 未做 `parseSalaryRange` 的运行时验证：沙箱禁止 node 子进程管道（`node --version` 即失败），无法执行 tsx 脚本。两种薪资格式能否解析是基于源码判断，建议补单测固定（`src/lib/salary-parse.ts`）。
- 670370 的公司简介疑似错配只做标注，未核查原始官网。
