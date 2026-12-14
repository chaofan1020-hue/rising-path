# Liorvix 文档中心（唯一索引）

> **开始任何开发前，请先读 [MASTER-PLAN.md](MASTER-PLAN.md)。**
> 2026-12-09 已清理全部过时路线图、重复调研与旧版前端审计，现存文档严格分为以下 4 层。

---

## 第一层：总纲与双仓入口

| 文档 | 作用 |
| --- | --- |
| [MASTER-PLAN.md](MASTER-PLAN.md) | **唯一开发总纲**（双仓边界、现状诊断、竞品对标、Phase 0–5 路线图、AI 防乱六条铁律） |
| [../AGENTS.md](../AGENTS.md) | 后端仓库（`rising path项目`）AI 与开发规范 |
| [../liorvix-web/AGENTS.md](../liorvix-web/AGENTS.md) | 新前端独立仓库（`liorvix-web`）开发硬规则 |
| [../liorvix-web/README.md](../liorvix-web/README.md) | `liorvix-web` 站点说明、本地启动与 preflight 预检 |

---

## 第二层：岗位数据资产诊断与治理规范

| 文档 | 用途 |
| --- | --- |
| [jobs-audit/00-diagnosis.md](jobs-audit/00-diagnosis.md) | **岗位信息总纲**：6 条数据根因、L1/L2/L3 模型与 T1–T8 任务卡详情 |
| [jobs-audit/01-inventory.md](jobs-audit/01-inventory.md) | 岗位库 76 列数据结构与采集管道全量盘点（只读审计） |
| [jobs-audit/02-frontend-filtering.md](jobs-audit/02-frontend-filtering.md) | 筛选链路、展示口径与 Logo 故障审计 |
| [jobs-audit/03-visa.md](jobs-audit/03-visa.md) | 签证赞助（Sponsor）数据现状与 DOL LCA 落地边界 |
| [jobs-audit/04-salary.md](jobs-audit/04-salary.md) | 薪资解析现状、结构化模型与外部基准边界 |
| [job-field-coverage-report.md](job-field-coverage-report.md) | 2026-12-08 岗位事实字段覆盖率只读抽样报告 |
| [job-jd-enrichment-and-restructuring.md](job-jd-enrichment-and-restructuring.md) | 岗位正文补全与结构化修复诊断及脚本手册 |
| [job-requirements-structuring.md](job-requirements-structuring.md) | 岗位要求结构化解析器与落地契约 |
| [job-deadline-coverage-2026-12-07.md](job-deadline-coverage-2026-12-07.md) | 截止日期覆盖率成因分析与官方明细回填口径 |
| [company-logo-manual-list.md](company-logo-manual-list.md) | Top 200 公司 Logo 人工补录清单 |

---

## 第三层：竞品对标与新前端规范（`liorvix-web`）

| 文档 | 用途 |
| --- | --- |
| [../liorvix-web/docs/FEATURE-UPGRADE-PLAN.md](../liorvix-web/docs/FEATURE-UPGRADE-PLAN.md) | 新前端逐功能优化细则（岗位页 / AI 选岗 / 简历 + ATS / 面试；排期以总纲为准） |
| [../liorvix-web/docs/COMPETITOR-UX-REVIEW.md](../liorvix-web/docs/COMPETITOR-UX-REVIEW.md) | 竞品岗位页与 AI 功能 UX 调研（LinkedIn / Simplify / Jobright / Handshake / Wellfound） |
| [../liorvix-web/docs/API-CONTRACT.md](../liorvix-web/docs/API-CONTRACT.md) | 前后端接口契约（method / 参数 / 响应 / 错误码） |
| [../liorvix-web/docs/FEATURES.md](../liorvix-web/docs/FEATURES.md) | 旧站页面 → 新前端视图与接线状态对照表 |
| [../liorvix-web/docs/JOBS-LIST-DATA-AUDIT.md](../liorvix-web/docs/JOBS-LIST-DATA-AUDIT.md) | 新前端列表接口真实数据审计（公司扎堆 / 重复率 / 覆盖率） |
| [../liorvix-web/docs/JOBS-STRUCTURE-FIX.md](../liorvix-web/docs/JOBS-STRUCTURE-FIX.md) | 前端维度 `DIMS` 服务端单一来源整治记录 |
| [../liorvix-web/docs/RUNBOOK.md](../liorvix-web/docs/RUNBOOK.md) | `liorvix-web` 本地联调（5300/5200）、预检与提接口需求手册 |
| [research/job-display-benchmark-2026-12.md](research/job-display-benchmark-2026-12.md) | 竞品详情页信息展示与缺失字段处理法对标 |
| [research/jobright-data-pipeline-2026-12.md](research/jobright-data-pipeline-2026-12.md) | Jobright 数据管线与字段来源拆解 |
| [research/jobright-deep-dive-vol2-2026-12.md](research/jobright-deep-dive-vol2-2026-12.md) | Jobright 产品商业模式与反面教材分析 |
| [research/job-acquisition-optimization-2026-12.md](research/job-acquisition-optimization-2026-12.md) | 岗位采集现状诊断、产能与源头评估 |

---

## 第四层：生产运维、采集接入手册、支付与审计日志

### 部署、本地开发与运维监控
- [deployment.md](deployment.md) — 后端主站一键部署与自动回滚手册
- [workspace-app-deploy.md](workspace-app-deploy.md) — 新前端同域反代（nginx / systemd / 登录与 SSE）部署方案
- [local-dev.md](local-dev.md) — 本地开发环境配置与只读数据库代理说明
- [test-environment.md](test-environment.md) — 可写本地测试环境：Docker 复刻生产 Supabase 栈，全真模拟注册 / 简历 / AI / 后台写操作
- [monitoring-and-drills.md](monitoring-and-drills.md) — 生产监控、告警与备份恢复演练
- [server-storage-capacity-plan.md](server-storage-capacity-plan.md) — 生产服务器磁盘与存储容量规划
- [admin-console-performance.md](admin-console-performance.md) — 运营后台性能排查记录
- [ops/job-derived-columns-runbook.md](ops/job-derived-columns-runbook.md) — 派生列生产执行手册
- [ops/job-filter-0173-runbook.md](ops/job-filter-0173-runbook.md) — `0173` 词表层生产执行手册
- [ops/job-taxonomy-0181-and-facets-runbook.md](ops/job-taxonomy-0181-and-facets-runbook.md) — D1-1（`0181` 落库）与 P0-2（`refresh_job_facets()` 恢复）生产执行清单

### 公司岗位接入、采集同步与架构专题
- [job-company-onboarding-runbook.md](job-company-onboarding-runbook.md) — 新增公司岗位接入运行手册（**必读红线**）
- [job-company-field-connector-runbook.md](job-company-field-connector-runbook.md) — 公司岗位字段接入与修复运行手册（**必读红线**）
- [job-sync-operations.md](job-sync-operations.md) — 岗位同步运行说明
- [job-freshness-and-link-reliability-solution.md](job-freshness-and-link-reliability-solution.md) — 岗位新鲜度与失效链接治理方案
- [job-acquisition-dual-node-structured-plan.md](job-acquisition-dual-node-structured-plan.md) — 双节点对等采集方案
- [job-acquisition-write-switch-design.md](job-acquisition-write-switch-design.md) — `jobs_v3` 写切换设计稿
- [ai-provider-architecture.md](ai-provider-architecture.md) — 服务端 AI 模型供应商架构
- [interview-question-strategy-development.md](interview-question-strategy-development.md) — 模拟面试出题策略
- [interview-realtime-architecture.md](interview-realtime-architecture.md) — 实时模拟面试语音架构
- [3d-lanyard-troubleshooting.md](3d-lanyard-troubleshooting.md) — 登录页 3D 工牌动效排障手册

### 支付与备案（本季度冻结，仅供运维查验）
- [icp-filing-and-payment.md](icp-filing-and-payment.md) · [alipay-liorvix-setup.md](alipay-liorvix-setup.md) · [wechat-alipay-integration-flow.md](wechat-alipay-integration-flow.md) · [wechat-alipay-step2-merchant-credentials.md](wechat-alipay-step2-merchant-credentials.md)
- [payment-foundation.md](payment-foundation.md) · [payment-production-checklist.md](payment-production-checklist.md) · [payment-settlement-troubleshooting.md](payment-settlement-troubleshooting.md) · [payment-site-rollout.md](payment-site-rollout.md)

### 事故复盘、基线与只追加账本（只读，不作计划用）
- 事故复盘：[2026-11-23 用户误删与恢复](incidents/2026-11-23-user-account-deleted-and-restored.md) · [2026-12-02 注册确认邮件缺少验证码](incidents/2026-12-02-signup-confirmation-email-missing-code.md)
- 基线备份：[baseline/](baseline/)（生产配置快照与邮件模板原文）
- 只追加账本：[job-acquisition-progress.md](job-acquisition-progress.md) · [job-company-field-execution-log.md](job-company-field-execution-log.md)

---

## 文档维护三条铁律

1. **禁止新建无归属计划**：任何新计划必须先在 [MASTER-PLAN.md](MASTER-PLAN.md) §4 登记任务卡，禁止随手新建 `*-plan.md`。
2. **一件事一份文件**：业务与排期只写总纲，UI 细节只写 `liorvix-web/docs/FEATURE-UPGRADE-PLAN.md`，字段技术细节只写 `jobs-audit/00-diagnosis.md`。
3. **结论必须带证据**：所有现状数字、bug 定性与验收结果必须标注文件行号、SQL 或实测命令。
