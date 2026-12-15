# R-1e · 修复 v2 规则缺口（2026-12-15）

对应 `docs/MASTER-PLAN.md` §4 Phase 4 的 **R-1e** 卡：修 v2 规则缺口，验收为
Top30 硬条件不符 = 0、D = 0、p4 不退化；每一项规则有单测并可单独回退。

> 本文只记录**规则合格率**与机器审计结果。150 条 Top30 的人工复核尚未进行，
> 因此不声称人工 precision@30 已达标。

## 1. 提交清单（按顺序，均可单独 `git revert`）

R-1e 的规则提交位于 `feat/bulk-p0` 分支，基线为 `a248232`：

| 提交 | 内容 |
| --- | --- |
| `a96c220` | chore(ai-match): baseline v2 scoring before R-1e — 固化 v2 评分器、单测和审计脚本 |
| `284cdaf` | chore(ai-match): wire the v2 scoring flag into callers — v2 接线到现有调用方 |
| `6af8b6f` | refactor(ai-match): add role and stage gate codes — 新 `role`/`stage` 门码、`ai-match-rule-gaps.ts` 基础表、`test:ai-match-scoring-v2` |
| `78c6a54` | fix(ai-match): reject non-software engineering roles — p1 软件子族门 |
| `6010947` | fix(ai-match): require entry evidence for new-grad profiles — p2 应届 entry 证据门 |
| `596db7f` | fix(ai-match): block unknown markets for China searches — p3 中国目标未知市场门 |
| `944aa4c` | fix(ai-match): tighten 1-3y experience and manager gates — p5 经验上限与 Manager 职级门 |
| `236c04d` | fix(ai-match): honor JD minimum years in v2 gates — 结构化年限低于 JD 硬门槛时取较高值 |
| `1d59645` | feat(ai-match): add China retrieval scope for v8 light — p3 CN 检索 scope（JS + 0195 迁移 + rollback + 本地验证 SQL） |

## 2. 实现的规则（镜像冻结 gold 规则，不做新设计）

`src/lib/ai-match-rule-gaps.ts` 复刻 `scripts/build-ai-match-eval-fixtures.ts`
与 `scripts/audit-ai-match-top30.ts` 的冻结口径：

- **词族**：按标题中最早出现的关键字决定词族；`engineering` 子族顺序
  `hardware → support → software → other`（与 gold 同序，无 security 词族）。
- **role 门**（`6af8b6f`/`78c6a54`）：职位标题的 gold 词族必须与目标一致；
  目标是软件工程岗时，子族必须是 `software`。机械/电气/测试/Controls/硅设计
  硬件等标题不再作为软件岗放行；`Data Analyst` 这类跨族标题拦截；
  `Security Engineer` 归入 `engineering/software`（与 gold 一致）。
- **stage 门**（`6010947`/`944aa4c`）：
  - 应届（`senior`）：有 entry 证据（标题/职位类型/受众含 intern、new grad、
    graduate、entry-level、junior、analyst、associate、engineer i、trainee、
    实习/校招/应届/初级/管培等）或明确年限 ≤ 1 或 `job_type = 校招`；
    `Credit Specialist`、`Event Volunteer`、`Internal Audit - Executive Assistant`
    这类无 entry 证据的岗位拦截。**不再把“没有信号”当成应届匹配。**
  - 1–3 年（`experienced`）：拦截 intern、`HARD_SENIOR_TITLE`、graduate program；
    有明确年限时必须落在 0.5–3 年；年限未知时 Manager/经理标题拦截。
  - 应届画像的 `job_type` 门与 `track` 门保持不变。
- **经验上限**（`944aa4c`）：1–3 年画像的年限硬上限从
  `stageCeiling(3) + tolerance(1) + experienceYears`（p4 ≈ 7.25、p5 ≈ 6.83）
  收紧到 **4 年**；0.5–3 年的精确区间由 stage 门执行。
- **JD 最低年限**（`236c04d`）：`hardMinimumYears()` 取结构化
  `experience_min_years`、`experience_text` 中的年限硬门槛，以及 JD
  description/requirements 中 `N+ years`、`N or more years`、`at least N years`、
  `minimum N years` 的最高值；JD 中裸写的 “N years”（如 “founded 10 years ago”）
  不被采信。用于规则门而非排序软分，避免“字段写 1 年、JD 写 3+/5+ 年”的岗位
  流入 Top30。
- **地区门**（`596db7f`）：目标市场包含中国时，`jobMarket()` 无法判定的岗位
  返回 `region`；其他市场保持原来的“未知市场放行”设计。
- **CN 检索 scope**（`1d59645`）：
  - JS 新增 `configuredAiMatchRegionScopeKeys()` / `aiMatchTargetRegionScopeKeys()`，
    把 `国内一线`、`国内二三线`、`cn_t1`/`cn_t2` 等标签折叠为检索 scope `china`；
    `configuredRegionScopeKeys()` 保持不变（旧 `/api/ai/match` 仍走 v7 的六市场契约）。
  - 迁移 `0195_ai_match_region_scope_cn.sql` 新增只给 AI 检索用的
    `ai_match_region_scope_v2(region, country_code)`：`country_code = 'CN'`
    → `china`，其余委托给未改动的 `ai_match_region_scope()`；新增两个表达式索引
    `jobs_v3_active_market_created_v2_idx`、
    `jobs_v3_active_market_direction_v2_idx`；`search_ai_match_candidates_v8_light`
    只在 A1/B1 两个 scope 谓词改用 v2 函数，其余 0194 函数体逐字保留。
    `rollback_0195_ai_match_region_scope_cn.sql` 恢复 0194 函数体、删除两个索引与
    helper。v7、v8 兼容层与既有 `ai_match_region_scope` 的索引/语义不变。
  - **未对生产库执行任何 DDL**。0195 仅在本机 `liorvix-dev`（55434）应用并验证：
    3,295 条 active CN 岗位，`china` + `PM` + 6000 返回 **282** 条 CN PM；
    混合 `china,us` 包含 CN 且无重复；`us` 不泄漏 CN；`§5` 计划显示 A1/B1 使用
    两个新索引。验证脚本：`scripts/verify-ai-match-region-scope-cn.sql`。
  - `scripts/build-ai-match-eval-fixtures.ts`（当前工作树，随 R-1f 提交）已改用
    `configuredAiMatchRegionScopeKeys()`；R-1f 重建快照时 p3 才会带上 CN 候选池。

## 3. 前后数字（同一 `snapshot-v8-6000` 与同一 gold）

命令：

```powershell
$env:AI_MATCH_SCORING_V2='1'
pnpm exec tsx scripts/audit-ai-match-top30.ts --json=tmp/r1e-audit-detail.json
```

审计分类：A = 有效 gold；B = 规则合格但不在 gold；C = 通过 v2 gate 但有偏差；
D = 本不该出现。修复前取 `tmp/r1d-main.md`，修复后为本次审计。

| 画像 | Top30 前→后 | A 前→后 | B 前→后 | C 前→后 | D | Recall@30 前→后 | 规则 precision@30 前→后 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| p1-us-swe-newgrad | 30→30 | 0→18 | 2→10 | 28→2 | 0→0 | 0.0%→60.0% | 6.7%→93.3% |
| p2-uk-finance-newgrad | 30→30 | 9→9 | 4→21 | 17→0 | 0→0 | 90.0%→90.0% | 43.3%→100.0% |
| p3-cn-product-newgrad | 30→**0** | 0→0 | 0→0 | 30→0 | 0→0 | n/a→n/a | 0.0%→n/a |
| p4-sg-data-1to3y | 30→30 | 23→23 | 5→6 | 2→1 | 0→0 | 76.7%→76.7% | 93.3%→96.7% |
| p5-us-marketing-1to3y | 30→30 | 1→7 | 23→19 | 6→4 | 0→0 | 3.3%→23.3% | 80.0%→86.7% |
| **合计（5 画像）** | **150→120** | **33→57** | **34→56** | **83→7** | **0→0** | **33.0%→57.0%**（4 画像，100 条有效 gold） | **44.7%→94.2%**（120 条，p3 为 n/a） |

p4 不退化：A 23 不变，B 5→6，C 2→1，规则 precision 93.3%→96.7%。

p3 的 Top30 从 30 变成 0：冻结快照生成时 p3 的 `scopes=[]`，6000 条候选是
全市场 PM 岗位，修复前 30 条大多是非中国岗位/跨词族；CN scope 生效后重新拉取的
本机 dev 池（282 条 CN PM）里，经过 job_type / senior_title / role / stage /
region 门后没有一条满足「校招 · 产品 · 中国」的硬条件，于是输出空集而不是用
不符合硬条件的岗位填充。这与 gold 有效数为 0 一致。生产快照需要 R-1f 用
0195 生效后的库重建，才能得到生产口径的 p3 候选池。

## 4. 剩余 C 类（7 条）逐条说明

修复后审计 C = 7（6 条 region + 1 条 stage）。逐条核对后，它们不是 v2 规则
放行的“硬条件不符”，而是 **gold 标注器/字段口径的误差**，留待 R-1f 同代
gold 与 R-1g 人工复核确认：

| 画像 | 位置 | id | 标题 | 地区 | 审计原因 | 核对结论 |
| --- | --- | --- | --- | --- | --- | --- |
| p1 | 23 | 677591 | Flight Software Engineer I | Littleton, CO, United States | gold verdict=uncertain：region(unknown) | `CO` 被 gold 当歧义州码；文本含 `United States`，v2 判为美国 |
| p1 | 25 | 677203 | Entry level software engineer | Schaumburg, IL, More..., United States | gold verdict=rejected：region(other:il) | `IL` 被 gold 当作以色列；v2 判为美国 |
| p4 | 21 | 376747 | Data Centre Critical Infrastructure Engineer | Singapore | gold stage(experienced) 失败（字段 0 年） | JD/experience_text 写 `0-3 years`，v2 取 3 年，落在 1–3 年区间 |
| p5 | 11 | 724501 | Communications | North America | gold 重算 region 失败 | 泛北美标签，无法证明是美国；见下 |
| p5 | 21 | 715824 | Creative Marketing Strategist, Paid Social | Remote - North America | gold verdict=uncertain：region(unknown) | 同上，泛北美标签 |
| p5 | 24 | 711453 | Lifecycle & Retention Marketing Associate, eCommerce | Watsonville, CA, United States | gold verdict=uncertain：region(unknown) | `CA` 被 gold 当歧义州码；文本含 `United States` |
| p5 | 29 | 708855 | Digital Marketing Account Manager | Waltham, MA, United States | gold verdict=uncertain：region(unknown) | `MA` 被 gold 当歧义州码；文本含 `United States` |

4 条美国州缩写（CO/IL/CA/MA）和 1 条 0–3 年区间属于 gold 规则/字段口径误差；
v2 的判定在人工复核时应被接受。剩下 2 条 `North America` 是 v2 当前有意保留的
“美国目标接受宽泛北美标签”行为（与旧 `美国` 关键词表一致）。是否把“仅有
North America、无美国限定词”的岗位在 US 目标下也拦掉，是一个产品口径选择；
本轮未擅自收紧，建议在 R-1f/R-1g 的复核表里作为明确项让复核人判定。

因此：**显式硬条件不符 = 0；gold 重算 C = 7**。机器审计要等到 R-1f 修正
同代 gold 与 R-1g 人工复核后，才能给出“人工 precision@30”的最终数字。

## 5. v2 关闭时旧行为不变

- 所有新规则只存在于 `evaluateGatesWith`（v2 路径）；`matchExclusionReason` 在
  `AI_MATCH_SCORING_V2` 关闭时仍走原 v1 分支。`selectMatchCandidates` 的 v1
  配额/排序逻辑未改动。`configuredRegionScopeKeys()` 返回值保持不变；
  `testFlagDefaultsToV1` 通过。
- 在临时 worktree 检出 R-1e 之前的 `6010947`，用同一探针、同一
  `snapshot-v8-6000`，分别在旧代码与当前代码上以 v2 关闭运行 5 个画像的
  `selectMatchCandidates(..., 30)`；5 个画像的 Top30 ID 列表与 v1 拦截计数
  **逐位相同**（比较文件：`tmp/r1e-v1-old.json` 与 `tmp/r1e-v1-now.json`）。
- 0195 只影响迁移后的 `v8_light`（目前生产仍为 0194），v7 路由不受影响。

## 6. 测试与验证

```powershell
pnpm run test:ai-match-scoring-v2   # 通过
pnpm run validate                   # ts-check + eslint，通过
```

新增/覆盖的分画像用例：`testRoleFamilyGate`、`testEntryEvidenceGate`、
`testChinaRegionGate`、`testChinaRegionScopeKeys`、`testExperienceAndManagerGate`
（含 Manager、4 年上限、JD 最低年限、北美宽泛标签保留）。

SQL 验证（本机 `liorvix-dev`，**不是生产**）：

```powershell
Get-Content supabase/migrations/0195_ai_match_region_scope_cn.sql -Raw |
  docker exec -i liorvix-dev-db psql -U postgres -d postgres -X -v ON_ERROR_STOP=1
Get-Content scripts/verify-ai-match-region-scope-cn.sql -Raw |
  docker exec -i liorvix-dev-db psql -U postgres -d postgres -X -v ON_ERROR_STOP=1
```

结果：§1 分类矩阵 PASS；§2 两个表达式索引有效；§3 `china` PM = 282，
混合无重复，`us` 无 CN 泄漏；§4 Top30 排序契约 PASS；§5 A1/B1 使用新索引 PASS。

## 7. 遗留与下一步

1. **R-1f**：用 0195 生效后的库与同一代 gold 重建 snapshot（含 p3 的 CN scope 池），
   增加版本一致性失败即非零退出的评测命令；当前固定的 `snapshot-v8-6000` 与
   gold 仍相差约 19 小时，Recall@30 只能作诊断。
2. **R-1g**：导出 150 条 Top30 与 gold 复核表；7 条 C 类（尤其 2 条 North America）
   进入人工复核；人工签字前只报告“规则合格率”。
3. p3 在本机 dev 池里没有硬条件合格的校招产品岗，Top30 为空集；如果产品希望
   有结果，应先修正画像/数据源（例如校招 PM 供给），不要把空集用不匹配岗位填满。
4. 生产发布顺序：先应用迁移 0195（含 rollback 预案）→ 后端 flag 保持关闭 →
   上线 R-2b 的 v8_light + CN scope 调用方 → 按市场放量；R-1e 的 `v2` 规则修复
   已随 `AI_MATCH_SCORING_V2` 开关控制，可整体回退。
