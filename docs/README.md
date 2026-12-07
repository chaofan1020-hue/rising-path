# 文档入口

**先读 [MASTER-PLAN.md](MASTER-PLAN.md)，它是唯一的总纲。**
其余文档只有三种用途：按手册操作、看一次性的实测报告、查只追加的日志。

## 按用途找

| 你想干什么 | 看哪份 |
| --- | --- |
| 知道这个季度做什么、做到哪了 | [MASTER-PLAN.md](MASTER-PLAN.md) |
| 现在具体能开工哪一条 | [BACKLOG.md](BACKLOG.md) |
| **怎么做、怎么验、坏了怎么退** | [EXECUTION-PLAN.md](EXECUTION-PLAN.md) |
| 新前端移植（new_front → 独立站 `workspace-app/`） | [new-frontend-port-plan.md](new-frontend-port-plan.md) |
| **新前端现在能干什么、还差什么** | [workspace-app-status.md](workspace-app-status.md)（能力矩阵 · 验证命令 · 上线前 P0/P1 清单） |
| 把独立站部署上线 / 回滚 | [workspace-app-deploy.md](workspace-app-deploy.md) |
| 新增公司岗位源 | [job-company-onboarding-runbook.md](job-company-onboarding-runbook.md) |
| 修复岗位字段 | [job-company-field-connector-runbook.md](job-company-field-connector-runbook.md) |
| 部署/回滚 | [deployment.md](deployment.md) |
| 本地开发 | [local-dev.md](local-dev.md) |
| 生产运维与演练 | [ops/](ops/)、[monitoring-and-drills.md](monitoring-and-drills.md) |
| 查岗位库采集历史 | [job-acquisition-progress.md](job-acquisition-progress.md)（日志，不是计划） |

## 三条规则

1. **新计划先在 MASTER-PLAN §4 加一行**，没有归属工作流的计划不许建文档。
2. 每份文档开头写三行：`类型（总纲/手册/报告/日志）/ 上级文档 / 失效日期`。
3. 报告类 90 天后移到 `docs/archive/`，并在 MASTER-PLAN §11 记一行。

`plans.md` 已降级为指针，不再承载计划内容。
