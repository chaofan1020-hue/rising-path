# 截止日期覆盖率（JOB-04）：0.20% 的成因、修复与天花板

> 最后更新：2026-12-07 · 生产库实测 · 代码：`src/lib/job-deadline.ts`、`src/lib/job-maintenance.ts`、`src/lib/job-sync.ts`

## 1. 现状（生产库 513,641 条在招）

| 口径 | 数量 | 占比 |
| --- | --- | --- |
| `valid_through` 非空 | 1,045 | 0.20% |
| 其中 `deadline_source` 可信（官网/官方 ATS） | 1,045 | 0.20% |
| `field_evidence.fields.deadline.status = verified` | 8,908 | 1.73% |
| 其中**有证据但没有值** | 7,861 | 1.53% |
| 待复核（`pending_recheck`） | 504,638 | 98.2% |

目标 3%（≈15,400 条）当前差 14,350 条。

## 2. 根因 1：feed 同步把官网验证过的值清空（已修）

`toJobPayload()` 有一条历史规则：*"feed 没给截止日期就是「未验证」，任何旧日期都不能跨同步保留"*（防的是早期把发布时间误当截止日期的 01.10.13 事故）。但官网复核（`job-maintenance.ts`）写入的 `official_link_description` 日期并不是 feed 数据，feed 根本看不见它。

结果是：官网复核写入 `valid_through` + `deadline_source`，并把 evidence 标成 `verified`；下一轮 feed 同步把两列写成 `null`，而 evidence 合并逻辑又刻意保留 `verified`（"上游遗漏不构成纠正"）。于是留下 7,861 条自相矛盾的行：**证据说已验证，值却不存在**。

修复（`src/lib/job-sync.ts`，测试 `scripts/test-job-sync-deadline.ts`）：

- feed 没有日期时，**只有**既有 `deadline_source` 属于 `official_description / official_link_description / official_payload / official_link_structured_field` 且合并后 evidence 仍是 `verified`，才保留原值；
- 其他情况（来源为空、`rejected_legacy`、feed 自己给的日期）仍按原规则处理，误把发布时间当截止日期的旧事故不会复现；
- 4 条断言锁住四条路径：保留 / 不保留未验证 / feed 新值优先 / 证据在但列为空不得复活。

**已丢的 7,861 条无法从 evidence 反推**（evidence 里只有 URL 和时间，没有日期值），只能重新抓官网页面恢复。

## 3. 根因 2：官网页面本身多数不写截止日期

用 `scripts/drain-job-link-checks.ts`（正是线上维护流程，不改规则）跑了 500 个页面的实测：

```
checked=500 healthy=293 notfound=170 closed=89 inconclusive=37 deadlines=1
```

即 **0.2% 的页面能抽出截止日期**，与当前覆盖率同量级。按这个产出率，靠全量链接复核凑到 3% 需要复核约 750 万页，不可行。

结论：3% 不能靠"多跑复核"，只能靠**结构化字段**——即已经登记的公司连接器（Workday `endDate`、Oracle HCM、Phenom、Greenhouse/Lever/Ashby 官方 payload 等）里带截止日期的岗位。当前 17 家已批准官网公司合计在招 38,687 条，其中 Amazon 20,791 条；连接器写入还受 `JOBS_CONNECTOR_WRITE_ENABLED` 开关控制。

## 4. 下一步（按性价比排序）

1. **恢复 7,861 条**：对这批发 `evidence_url` 做一次定向重抓（约 7.9k 页，20 并发 ≈ 15 分钟），能捞回多少算多少；同时观察修复后新写入的值是否跨 feed 周期存活（见第 5 节）。
2. **连接器结构化截止日期**：先在最可能带 `endDate` 的连接器（Workday/Oracle HCM）上抽样 200 条，实测字段存在率；存在率 >5% 再扩大到 38,687 条池子。
3. **前台展示仍按 `isDisplayableJobDeadline` 门控**，未验证的一律不展示，验收时抽 20 条必须能指到原文句子。

## 5. 验收记录（本轮）

- 单元测试：`scripts/test-job-sync-deadline.ts`（7 项）通过；`tsc -p tsconfig.json` + `eslint . --quiet` 绿。
- 发版：`92f76be → 9bf8a37`，smoke `health=200 login_form=1 admin=307 analytics_unauth=401`。
- 生产核验：`/opt/liorvix/src/lib/job-sync.ts` 含新守卫；`/`、`/jobs/1291` 均 200。
- 值存活核验：待下一轮 feed 同步（10 分钟）后复查 04:04 写入的 548406 是否仍在（结果记在本轮报告）。
