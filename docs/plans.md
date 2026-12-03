# 计划总表

> 最后整理：2026-12-03。此前 `docs/` 里有 37 份计划文档，其中 22 份已执行完或已被取代，已删除（全部可从 git 历史取回）。
> 本文件是唯一入口：**要了解某个方向做到哪了，只看这里 + `job-acquisition-progress.md`。**

## 一、现行计划（有明确的未完项）

| 优先级 | 计划 | 未完项 | 下一步 |
|---|---|---|---|
| P0 | [服务器存储容量](server-storage-capacity-plan.md) | 全部（0 项已做）。生产盘 **85%（剩 7.2 G）**，门槛是余量 ≥4 G | 先只读盘占用，再清日志/备份 |
| P0 | [岗位库路线图](jobs-roadmap-2026-11-30.md) | Phase 1 的 ②legacy 时效看板 ③真实搜索基线（需登录会话）④T2 准备与磁盘预算；Phase 3 的 E4/E5 | 12-04 观察点前补 ②③ |
| P1 | [双节点采集 + 结构化](job-acquisition-dual-node-structured-plan.md) | 0.1 自适应轮询（只做了缩间隔）、0.3 gzip（实测仍未落地） | gzip 一天可完成 |
| P1 | [AI 选岗扩容](ai-match-scale-roadmap-2026-11-30.md) | Phase 1 的 2–4 项、Phase 2 全部、Phase 3 语义检索、80–120 画像评测集 | 主召回已修（v7 函数已走 jobs_v3） |
| P2 | [全公司字段完善](all-company-job-field-completion-plan.md) | 阻塞 3 家：UBS / McKinsey / Citadel（官方源受限） | 按来源族逐批，不做全站回填 |
| P3 | [后台管理 P1](admin-backoffice-development-plan.md) | 企业 DNA 反馈审查台 | 等产品排期 |

## 二、待排期（未开工，保留意图记录）

| 计划 | 内容 |
|---|---|
| [ATS 简历优化重设计](ats-resume-optimization-redesign-plan.md) | 只完成设计，代码未动 |
| [自动网申 next-gen](auto-apply-next-gen-plan.md) | P1：shadow DOM / iframe / CDP 上传 |
| [自动网申优化](auto-apply-optimization-plan-2026-11.md) | P1：CDP 上传 + 多步自动翻页 |
| [自动网申交付](auto-apply-delivery-plan.md) | 提交回执与失败恢复 |
| [内部 beta 发布](internal-beta-release-plan.md) | 发布门槛清单 |

## 三、参考文档（不是计划，别删）

| 文档 | 用途 |
|---|---|
| [公司上线手册](job-company-onboarding-runbook.md) | 新增公司岗位源必读 |
| [字段接入手册](job-company-field-connector-runbook.md) | 字段修复必读（AGENTS.md 强制） |
| [新鲜度与链接治理方案](job-freshness-and-link-reliability-solution.md) | 时效/死链口径 |
| [检索体验评审](jobs-search-design-review-2026-11-26.md) | 搜索前端与列表信息的设计依据 |

## 四、已删除的 22 份（归档说明）

| 文档 | 为什么删 | 结论去哪查 |
|---|---|---|
| job-acquisition-plan-v2 / v3 | v3 切换已执行完（C1–C7 全绿），被取代 | 账本 C1–C7 行 |
| job-acquisition-v3-rebuild-plan | R01/R02/R04/R06 完成；**R20 压力测试始终未做**（1,500 board 模拟），已被实际产能数据取代 | 账本 11-26~11-30 |
| job-acquisition-v3-cutover-runbook | 切换已完成，操作记录在账本 | 账本 C6/C7 |
| job-acquisition-next-phase-execution-plan / next-actions-plan | 前置已达成，事项已并入 E 线 | 账本 E1–E3 |
| job-acquisition-execution-plan（11-24） | 旧总计划，被 v3 与双节点计划取代 | 账本 |
| job-acquisition-scaleup-project-plan | 「待评审」从未执行，规模化内容已被双节点计划吸收 | 双节点计划 |
| optimize-jd-redesign-plan | 文档自述 P0+P1+P2 全部完成 | 代码即结论 |
| supabase-selfhost-migration-plan / migration-runbook | 自建 Supabase 已上线运行 2 天+ | 生产环境本身 |
| workday-429-front-door-solution | 已落地（54 家 Workday 官方源） | 字段完善计划 |
| upstream-collector-steady-plan / job-sync-master-roadmap / job-sync-discovery-resolution / job-sync-fast-track-completion | 09–10 月的采集稳态方案，被 E 线与双节点计划取代 | 账本 E 线 |
| north-america-tech-company-capture-plan | 已被"三适配器宇宙 11,309 board"口径取代 | 账本 E1 |
| development-roadmap | 09-15 旧总路线 | 本文件 |
| phase-2-resume-profile / phase-3-job-matching / phase-4-resume-optimization | 已实施 | 代码 |
| interview-turn-latency-plan | 已实现（流式面试在跑） | 代码 |

> 恢复任一文件：`git show <commit>:docs/<文件名> > docs/<文件名>`，删除前的提交见本文件所在提交的父提交。
