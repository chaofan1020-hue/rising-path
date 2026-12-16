# 岗位采集器准确度 / 完整度审计 · 共享范围与约束（2026-12-14）

> 本文件是所有审计子任务的共同事实来源。分项报告写在同目录 `A-*.md` … `F-*.md`，由主会话汇总成
> `docs/job-collector-accuracy-audit-2026-12-14.md`。
> 审计目标是**找提升空间**，不是改代码：本轮禁止修改任何源码。

## 1. 系统拓扑（事实）

| 角色 | 位置 | 说明 |
|---|---|---|
| 上游采集站 | 另一台 4C/14G 机器，Celery worker | 轮询约 5k 个 board，代码参考副本在本仓库 `deploy/collector/` |
| 上游采集器实现 | `deploy/collector/connectors.py`（254 KB，30 个 Connector 子类） | 每个 ATS / 企业招聘站一个类，产出 `RawJob`（同文件 L21） |
| 上游写入 / 标准化 | `deploy/collector/services.py`（110 KB）、`bulk_poll.py`（26 KB） | RawJob → 上游 Postgres；字段优先级、去重、上下架 |
| 本站 | 本仓库 | 每 5 分钟拉上游 feed，upsert 进 `jobs_v3`，再由 `src/lib/jobs-feed.ts` 出 API |
| 本站官方详情（可选） | `src/lib/job-official-detail.ts`、`scripts/backfill-official-job-details.ts` | 对部分公司重抓官网详情补字段 |
| 本站注册连接器（Phase 2） | `src/lib/job-connectors/` | 仅 48 个公司/board，作为官方来源补充 |

## 2. 采集器清单（`deploy/collector/connectors.py` 行号，2026-12-14 时点）

JSON/API 型 ATS（A 组）：
- Greenhouse L916、Lever L1021、Ashby L1040、SmartRecruiters L1071、SymphonyTalent L1131、
  PublicFeed L4228、Rss L1810、Sitemap L1936、Jibe L4671

企业招聘站（HTML / 私有 JSON，B 组）：
- Phenom L603、OracleHCM L1183、Eightfold L2284、Avature L1483、TalentBrew L844、
  Beesite L1567、TalentGateway L1709、ICIMS L3038、ShopifyCareers L4272、McKinsey L2210、
  Bain L2165、GoldmanSachs L779、RothschildWeb L2103、Official L754

Workday 与大厂官方（C 组）：
- Workday L2579（限流补丁在 `deploy/workday-429/`）、Amazon L3049、Google L3358、
  Microsoft L3512、Apple L3675、Meta L3907、IBM L4886、Accenture L4080

## 3. 必读基线（避免重复发现、避免与既有结论冲突）

- `docs/job-field-coverage-report.md` —— 2026-12-08 只读覆盖率抽样（全库 51.7 万条；薪资 14.16%、
  截止日期 0.20%、Sponsor 有结论 7.91%、工作方式 43.65%、经验 52.78%、公司简介正文约 35%）。
  本轮**不重做**这项抽样，只在有新证据时修正或补充「按来源拆分」的维度。
- `docs/job-deadline-coverage-2026-12-07.md` —— 截止日期为什么只有 0.20%。
- `docs/job-company-field-connector-runbook.md`、`docs/job-company-onboarding-runbook.md` ——
  字段分层（解析层 / 标准化层 / 同步层 / 展示层）、证据要求、只补缺失回填、生命周期保护。
- `docs/job-acquisition-progress.md` —— 执行账本（调度 / 容量 / 已修问题），前 120 行足够了解现状。
- `src/lib/job-connectors/` 与对应 `scripts/test-job-connectors.ts`、`scripts/test-*.ts` —— 本站
  已覆盖的解析行为；新增发现前先确认它不是已被测试固定的预期行为。

## 4. 硬约束

1. **只读**：不改源码，不改数据库（禁止 INSERT/UPDATE/DELETE/DDL，禁止跑 backfill / sync /
   maintenance / close-* 脚本），不改岗位上下架状态，不重启服务。
2. **线上抽样要有节制**：每个 vendor ≤ 3 个 board，每次请求间隔 ≥ 1 s，单 vendor 总量 ≤ 30 个岗位；
   UA 用 `Liorvix collector audit`。遇到 403/429 立刻停止该 vendor 并如实记录，不要绕过。
3. **区分「代码读出来的」和「线上验证过的」**：每条结论必须标明证据类型（code / live payload /
   fixture / DB row / 文档）。没有证据的推测写进「假设待验证」。
4. **不得猜测字段值**：尤其截止日期、薪资、经验要求、Sponsor。审计只判断「源里有没有、采集器提没提」。
5. **不改用生产库写入**；若确需读生产库，只能 SELECT，且先确认连接目标（`.env.production.local` →
   `weqvdtdjdzmqflhwobec.supabase.co`，本地 `.env.local` → 127.0.0.1），报告里写明连的是哪一个。
6. 不引用模型记忆中的 ATS 文档当事实；需要时用真实响应验证。

## 5. 分项报告模板（统一）

```markdown
# <组>：<范围> 审计（2026-12-14）
## 0. 结论摘要（3–5 条，每条带量化影响与证据类型）
## 1. 采集器清单与入口
| vendor | 类/文件:行 | 入口/接口 | 翻页是否取全 | 详情是否抓 | 备注 |
## 2. 字段覆盖矩阵
| vendor | title | location | workplace | employment_type | experience | salary | deadline | posted_at | JD 全文 |
| 源里有? | 采集器提取? | 备注/证据 |
## 3. 缺陷清单（按严重度）
| ID | 严重度 | 位置 file:line | 现象 | 证据 | 修复方向 | 预估收益 |
## 4. 准确度问题（值错了，不只是缺）
## 5. 已查无问题（避免重复审计）
## 6. 局限与未验证
```

严重度口径：P0 = 会把错误值展示给用户或丢在招岗位；P1 = 有明确、低成本的覆盖率/准确度提升；
P2 = 结构性但收益有限或成本高。
