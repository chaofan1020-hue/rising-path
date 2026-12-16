# R-1g · 人工复核表导出与导入统计（2026-12-16）

对应 R-1 的人工复核环节：把同代冻结夹具的 **实际 Top30** 与 **gold 边界项**
导出成可填写的复核表，填写后严格校验并分别汇报“机器口径”和“人工口径”。

> **当前状态：人工复核尚未完成；本次导出的 103 行 Top30 与 397 行 gold 复核表的
> verdict 全为空。** 在全部 Top30 行填写完成并签名之前，只能称**规则合格率**，
> 不能称人工 precision@30，也不能写成“R-1 已过闸门”。

本次夹具代次为 `r1f-20261215T092802626Z-4034b2f1`，导出的逻辑抽样、打分与排名
全部复用 R-1f 的 `evaluateEvalProfiles()`，不另写一套打分或排序。

## 1. 命令

Windows PowerShell、仓库根目录：

```powershell
# 1) 导出（默认 profiles / r1f snapshot / r1f gold；默认输出 tmp/r1g-review）
pnpm exec tsx scripts/export-ai-match-review.ts

# 可选覆盖路径；正式 R-1g 复核必须保持 top=30
pnpm exec tsx scripts/export-ai-match-review.ts `
  --profiles=scripts/fixtures/ai-match-eval/profiles.json `
  --snapshot=scripts/fixtures/ai-match-eval/r1f/snapshot-v8-6000.json `
  --gold=scripts/fixtures/ai-match-eval/r1f/gold-set.json `
  --out-dir=tmp/r1g-review `
  --top=30

# 2) 填写 top30-review.csv 与 gold-review.csv 的人工列后，导入并校验
pnpm exec tsx scripts/import-ai-match-review.ts `
  --top30=tmp/r1g-review/top30-review.csv `
  --gold=tmp/r1g-review/gold-review.csv `
  --manifest=tmp/r1g-review/manifest.json `
  --reviewer="<复核人>" `
  --reviewed-at=2026-12-16 `
  --json=tmp/r1g-review/import-report.json

# 3) 离线单测（BOM/CRLF、枚举、缺失/重复/新增行、签名门槛、统计口径等）
pnpm exec tsx scripts/test-ai-match-review-table.ts

# 4) R-1f 同代 CLI 对照（用于确认导出没有改变机器结果）
pnpm exec tsx scripts/test-ai-match-recall.ts --offline `
  --snapshot=scripts/fixtures/ai-match-eval/r1f/snapshot-v8-6000.json `
  --gold=scripts/fixtures/ai-match-eval/r1f/gold-set.json `
  --json=tmp/r1g-review/r1f-cli-check.json
```

导出脚本和 R-1f CLI 都会在进程内设置 `AI_MATCH_SCORING_V2=1`，裸命令即可运行。
导入脚本不会打分、不会查库、不会改 CSV；它只校验并统计。

## 2. 产出文件（`tmp/r1g-review/`，证据不提交）

`tmp/` 已被 gitignore，因此这些文件是本次复核的**过程证据**，不入库；仓库里只提交
脚本和本文档。需要长期留存的已签署复核结果应另行存档，并连同 `manifest.json`
一起保存。

| 文件 | 内容 | 本次基线 |
| --- | --- | --- |
| `top30-review.csv` | 实际到达的 Top30 岗位，机器列只读，人工列留空 | 103 条数据 + 1 行表头 |
| `gold-review.csv` | 有效 gold + uncertain/disputed 边界项，人工列留空 | 397 条数据 + 1 行表头 |
| `top30-details.json` | 上述岗位的完整 JD / requirements / 年限 / 薪酬等快照，`jobs` 按 id 索引 | 103 个岗位 |
| `manifest.json` | `generation_id`、来源路径、条数、A/B/C/D 计数、CSV 表头对应的机器键、文件 sha256 | 1 份 |

CSV 固定为 **UTF-8 BOM + CRLF**；字段含逗号、双引号、CR/LF 或首尾空白时按
RFC4180 加引号。导入同时接受带/不带 BOM、CRLF/LF、引号内换行。

本次实际机器结果（以 `manifest.json` 为准）：

| 画像 | 实际条数 | A | B | C | D | 规则合格率 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| p1-us-swe-newgrad | 13 | 13 | 0 | 0 | 0 | 100.0% |
| p2-uk-finance-newgrad | 30 | 21 | 7 | 2 | 0 | 93.3% |
| p3-cn-product-newgrad | 0 | 0 | 0 | 0 | 0 | n/a |
| p4-sg-data-1to3y | 30 | 24 | 6 | 0 | 0 | 100.0% |
| p5-us-marketing-1to3y | 30 | 21 | 5 | 4 | 0 | 86.7% |
| **合计** | **103** | **79** | **18** | **6** | **0** | **94.2%** |

`gold-review.csv` 共 **397** 行：有效 gold **105** 行 + 边界 **292** 行
（`uncertain` 142 + `disputed` 150）。有效 gold 的定义与评测一致：
`gold[]` 中 `review_queue` 判定为 `gold`（或 `review_queue` 没有该岗位）；
边界项是 `review_queue` 判定为 `uncertain` 或 `disputed` 的岗位。

## 3. 为什么 Top30 是 103 条，而不是 5 × 30 = 150 条

Top30 是**实际到达**的结果，不是“每个画像硬凑 30 条”：

- p1 只有 13 条通过全部硬条件门；
- p3（应届 · 产品 · 中国一线）在有效 CN 检索池里没有满足硬条件的岗位，实际 0 条
  且有效 gold 也为 0；
- p2 / p4 / p5 各 30 条；
- 103 = 13 + 30 + 0 + 30 + 30。

没有用 C/D 或“不合格岗位”补齐到 150。R-1f CLI 在同一 snapshot / gold 上重跑，
本次 manifest 的画像条数和 A/B/C/D 与 CLI 输出逐项一致（p1 13、p2 30、p3 0、
p4 30、p5 30；合计 103 / A79 / B18 / C6 / D0）。

p3 在合并的 `top30-review.csv` 中**不产生任何数据行**；统计条数为 0、机器规则合格率
与人工 precision 均为 n/a，不进入任何合计分母。若某次导出所有画像都是 0 条，
CSV 仍保留表头，但不会凭空生成岗位行。

## 4. 列含义

### 4.1 `top30-review.csv`

| 列 | 含义 |
| --- | --- |
| `review_key` | 唯一行键：`<generation_id>\|<profile>\|<job_id>\|<position>`，用于判断缺失/重复/新增 |
| `generation_id` | 夹具代次，必须与 `manifest.json` 一致 |
| `profile` / `profile_label` | 画像 id 与可读名 |
| `position` | 该画像内的实际排名，从 1 开始 |
| `job_id` | 岗位 id |
| `title` / `company` / `region` | 岗位标题、公司、地区（导出时的快照值） |
| `direction` / `job_type` | 方向与职位类型（如校招/社招） |
| `experience_min_years` / `experience_max_years` / `experience_text` | 结构化年限字段与原文；复核时结合 JD 判断 |
| `created_at` | 岗位创建时间（用于判断新鲜度） |
| `machine_category` | 机器分类：A 有效 gold；B 规则通过但不在 gold；C 通过 v2 选择门但有 gold 角色/stage/region/uncertain 偏差；D 本不该出现。**导入时校验，不得修改** |
| `machine_c_subtype` | C 类的偏差子型（如 `C-stage-higher` / `C-role-cross-family`） |
| `machine_reason` | 机器分类原因，仅供复核参考 |
| `machine_in_gold` | 机器判断该岗位是否在有效 gold 中 |
| `machine_queue_verdict` | gold 的 `review_queue` 判定（gold / uncertain / disputed / rejected；无条目时为空） |
| `machine_role_family` | gold 角色词族 |
| `machine_stage_track` | gold 职级轨道（如 entry / experienced） |
| `machine_recency_rank` | gold 新鲜度排名 |
| `review_verdict` | **人工填写**：空=待复核；`合格` / `硬条件不符` / `仅职级未证明` |
| `review_notes` | **人工填写**：复核依据，建议写清楚哪条 JD/字段不支持或支持 |
| `reviewer` | **人工填写**：复核人；表内签名时每一行都要填 |
| `reviewed_at` | **人工填写**：复核日期，`YYYY-MM-DD` 或 ISO 时间；表内签名时每一行都要填 |

导入会校验 `review_key`、`generation_id`、`profile`、`position`、`job_id` 与
`machine_category` 是否和 manifest 一致。其他机器/快照列是导出时的证据，
改动它们不会被当作新的人工结论（统计只读人工列），但会让复核追溯失真，请勿修改。

### 4.2 `gold-review.csv`

列分组如下：

- 标识：`review_key`、`generation_id`、`profile`、`job_id`、`title`、`company`、`region`；
- gold 证据：`queue_verdict`、`in_gold`、`row_source`、`gold_role_family`、
  `gold_role_subfamily`、`role_match`、`stage_match`、`region_match`、`stage_track`、
  `region_market`、`region_evidence`、`reason`、`recency_rank`、`in_universe_window`；
- 人工：`review_verdict`、`review_notes`、`reviewer`、`reviewed_at`（含义同上）。

`row_source` 取 `effective_gold` / `boundary_uncertain` / `boundary_disputed`；
`in_gold` 与 `queue_verdict` 在导入时与 manifest 校验，不得修改。

gold 复核的 verdict 语义与 Top30 不完全相同：

- **有效 gold 行（`in_gold=true`）**：`合格` = 维持 gold；
  `硬条件不符` / `仅职级未证明` = 建议从 gold 移出。
- **边界行（`in_gold=false`，`uncertain`/`disputed`）**：`合格` = 复核认为达标，
  建议纳入 gold；另外两个枚举 = 建议维持排除。

gold 复核表**只做独立汇报**（已复核 / 待复核 / 覆盖率 / 确认 / 移除，
并按 `in_gold` 与 `row_source` 分桶），**不进入 Top30 人工 precision 的分母**。

## 5. 两套口径与最终人工 precision

导入报告固定先打印机器口径，再打印人工口径：

1. **机器口径（规则合格率）**：`规则合格率 = (A + B) / 实际条数`，并列出 A/B/C/D。
   这是规则通过率，不是人工复核结论，不能称为人工 precision。
2. **人工口径**：
   - 逐画像与合计统计 `合格` / `硬条件不符` / `仅职级未证明`、已填数、待复核数、覆盖率；
   - 覆盖率为“已填行 / 实际条数”（0 条画像为 n/a）；
   - 只有在**全部必填 Top30 行都填写了 verdict，且已签名**时才产出
     `final_precision_at_30` 与各画像 `human_precision_at_30`；
   - 人工 precision@30 的分母是**实际 Top30 条数**（包括另外两个枚举），
     不是“只算填了合格/硬条件不符的行”，也不是 150；
   - p3 等 0 条画像为 n/a，不补数据、不进入分母。

签名有两种等价方式：

- **表内签名**：每一行的 `reviewer` 与 `reviewed_at` 都非空；
- **命令行签名**：同时提供 `--reviewer=` 与 `--reviewed-at=`（只给一个会校验失败）。
  若同时存在，报告展示命令行签名值。

任一条件不满足时，最终人工 precision 为 `null`，报告输出 `final_precision_blockers`
（如“top30 仍有 N/M 行待复核”“表内 reviewer 缺失 N 行”），并标注
“部分样本，不作 R-1 闸门”。仓库/评审记录中不得把中间覆盖率或机器规则合格率
改写成“最终人工 precision”。

## 6. 校验与失败行为

`scripts/import-ai-match-review.ts` 在下列情况以非零退出、不产出统计，并打印全部错误
及行号（缺行错误给出 `review_key` 和画像/位置/岗位）：

- manifest / CSV 的 `generation_id` 或 `review_key` 前缀不一致；
- 重复 `review_key`、缺失行、新增/未知行、列数或表头不匹配；
- 人工枚举不在 `空 / 合格 / 硬条件不符 / 仅职级未证明` 中；
- `reviewed_at` 非法（命令行或表内）；
- `machine_category`、gold 的 `queue_verdict` / `in_gold` / `row_source` 被改；
- CSV 引号未闭合等格式错误；
- 命令行签名只提供一个参数。

空的复核表（合法文件、verdict 全空）导入成功并报告 0 已填 / 全部待复核，
但不会产出最终人工 precision。

## 7. 已知限制

### 7.1 freshness 使用运行时时间

v2 的新鲜度判断使用运行时 `Date.now()`。**跨天重跑**（或系统时钟变化）可能让
Top30 的排序或入选发生微调。因此：

- 每份复核表必须和同一次导出的 `manifest.json` 一起使用；
- 若重跑后 `review_key` 集合变化，导入会报缺失/新增行，此时应重新导出并重新复核，
  不要把不同导出批次的结果拼接；
- `manifest.json` 记录本次 `exported_at` 与完整的行键清单，导入只认它，不按“当前时间”
  重新排名。

### 7.2 数据与适用范围

- 夹具来自本机 dev 镜像离线快照（不是生产库）；导出/导入/测试都不访问生产库、
  不发网络请求；
- 这是 R-1 的人工复核辅助流程，不是生产线上 AI 匹配的实时准确率承诺；
- 离线单测中的合成 verdict 只用于验证校验与统计逻辑，不是真实人工结论，
  不能引用为真实复核结果。

## 8. 当前交付状态

- 导出已完成：`top30-review.csv` 103 条、`gold-review.csv` 397 条、
  `top30-details.json` 103 个岗位、`manifest.json` 1 份；人工列全部为空。
- 空白表导入验证成功：机器口径 94.2%、103 条；人工状态 0/103 已填、103 待复核，
  最终人工 precision 未产出（原因：无 verdict、无签名）。
- `pnpm exec tsx scripts/test-ai-match-review-table.ts` 全部通过，覆盖统计、
  签名门槛、校验与错误行号。
- **人工复核尚未完成，当前只能称规则合格率（94.2%），不能称人工 precision，
  不能写 R-1 已过闸门。**
