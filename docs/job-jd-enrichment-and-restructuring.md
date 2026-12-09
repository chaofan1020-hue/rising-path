# 岗位正文补全与结构化修复（2026-12-08）

> **类型**：报告 + 手册（实测诊断 + 两个脚本的运行手册）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md)（岗位采集工作流）、[job-requirements-structuring.md](job-requirements-structuring.md)
> **失效日期**：2027-03-31（正文覆盖率稳定后归档到 `docs/archive/`）
>
> 关联：[job-field-coverage-report.md](job-field-coverage-report.md)（字段覆盖率抽样）。
> 本文的每个数字都来自 2026-12-08 对生产库的只读读数或已完成的 canary 写回。

---

## 0. 一句话

用户看到的「岗位信息量不够 / 结构化做不出来」不是展示层问题，而是两个数据问题叠加：

1. **采集只存了列表行，没取正文**：在招 52.4 万里有 **75,375 条没有正文**，其中 **60,902 条（81%）是 Greenhouse 岗位**，而官方 API 100% 有正文。
2. **解析只做一次，正文晚到就不再重切**：行插入时先按空正文解析、写入 `item_count: 0`；正文十分钟后才到，而 cron 只选「结构为 NULL」的行，`item_count: 0` 的行永远不再被选中。实测 **3,321 条**卡死在这个状态，首页 20 条抽样里 17 条就是它。

修法：`backfill-greenhouse-descriptions`（补正文，并把结构置空以重新进入解析队列）+ `repair_structured_remote`（直接补结构，处理 `item_count: 0` 这类 cron 不会再看的历史行）。两者都只补缺失、可 dry-run、可重入、不碰上下架。

---

## 1. 实测基线（生产库只读，2026-12-08 15:40–16:10 +08）

读数路径：本机 `127.0.0.1:5439` 只读代理 → `https://supabase.liorvix.com`（生产库），只读 PostgREST，无写入。

| # | 指标 | 数值 | 口径 |
|---|---|---|---|
| 1 | 在招岗位 | **524,158** | `is_active = true AND is_closed = false` |
| 2 | 无正文 | **75,375（14.4%）** | `description` 为 null 或空串（同口径两次读数差 13 条，属正常写入漂移） |
| 3 | 无正文中 Greenhouse | **60,902（81%）** | `job_url LIKE '%greenhouse.io%'` |
| 4 | 无正文中 Workday | 276 | `job_url LIKE '%myworkdayjobs%'` |
| 5 | 结构化有内容 | **445,473（85.0%）** | `requirements_structured->>'item_count' <> '0'` |
| 6 | 结构化空 | **78,681（15.0%）** | `item_count = 0` |
| 7 | 其中「无正文」贡献 | 75,359 | 第 2 行基本重合 |
| 8 | 其中「有正文但没结构化」 | **3,321** | 这才是解析缺陷 |
| 9 | 从未解析（结构为 NULL） | 4 | 正常增量窗口 |

### 1.1 用户为什么「就是觉得信息量不够」

岗位列表按入库时间倒序，首页就是最新一批。对首页 20 条逐条读详情：

| 现象 | 实测 |
|---|---|
| 结构化为空（`item_count = 0`） | **17 / 20** |
| 有正文、重跑解析器能出条目 | **18 / 19**（唯一例外是 Coupang 一条正文本身为空） |
| 典型修复后条目数 | State Street 30 条（16 要求 + 14 加分项）、Sanofi 61 条（21+25+15）、Qualcomm 30 条 |

也就是说：**它们不是没有正文，是正文来了之后没人重新解析**。

### 1.2 根因证据（可复算）

| 证据 | 是什么 |
|---|---|
| `requirements_structured_at` 比 `updated_at` 早 **582–918 秒** | 20/20 抽样一致：先结构化、后更新正文 |
| 20 条同一微秒时间戳 `08:40:02.766688+00` | 同一次 cron 批量 UPDATE，不是逐条实时解析 |
| cron 每 10 分钟一次（`xx:x0:02`），一轮内按 1,000 条一批连续写 | 与「新增行数」吻合；实测 09:20 / 09:30 两轮各处理约 2,600 行 |
| 首页 20 条里 17 条结构为空 | 「空正文先解析、`item_count: 0` 之后不再入选」的直接后果 |
| 把 16,465 条新正文的结构置空后，cron 在 40 分钟内重建了其中 **15,456 条** | 证明 cron 确实只认 NULL，置空即回队列；洞在「解析过一次就留下 `item_count: 0`」 |

**结论**：`docs/job-requirements-structuring.md` §3b 的「100% 覆盖」在 12-01 那天成立，之后新入库的行因为「列表先行 + 只用一次解析」持续掉队，现在真实覆盖是 **85.0%**（修完为 88.8%，见 §3）。

---

## 2. 修法

### 2.1 补正文：`scripts/backfill-greenhouse-descriptions.ts`

官方源：`https://boards-api.greenhouse.io/v1/boards/{token}/jobs/{jobId}` → `content`
（这是雇主自己 ATS 的公开接口，不是聚合站，也不是模型生成）。

| 项 | 做法 |
|---|---|
| 目标行 | `is_active=true AND is_closed=false AND description 为空 AND job_url LIKE '%greenhouse.io%'` |
| 写入 | 只写 `description` + `field_evidence.fields.description`（`verified / official_payload`） |
| 失效 | 同时把 `requirements_structured*` 置空，表示「待解析」 |
| 不写 | `is_active` / `is_closed` / `display_status` / `last_seen_at` 一概不动 |
| 质量门 | 正文 ≥200 字符、不是 JSON 证据壳、`?` 占比 ≤25%、截断到 50,000 字符（与 feed 同一上限） |
| 安全 | 默认 dry-run；`--apply` 才写；指向 loopback 时拒绝写入；可重入（补过的行自动脱离选择集） |

```bash
# 预览 20 条
npx tsx scripts/backfill-greenhouse-descriptions.ts --limit=20
# canary 写入
SUPABASE_URL=https://supabase.liorvix.com npx tsx scripts/backfill-greenhouse-descriptions.ts --limit=20 --apply
# 批量（最新优先，用户先看到）
SUPABASE_URL=https://supabase.liorvix.com npx tsx scripts/backfill-greenhouse-descriptions.ts --apply --limit=20000 --concurrency=8
```

### 2.2 补结构化：`scripts/jobs/repair_structured_remote.py`

**为什么不直接用现成的 cron**：它只选「结构为 NULL」的行。`item_count: 0` 的行（正文到得太晚的那批）不在它的选择集里，永远不会被重切——本轮 3,321 条就是它。置空可以治，但要先写正文再等它跑；而这个脚本直接读正文、重解析、写回，**一次跑完、可指定 id、可限速**，也不需要 SSH 到宿主机。

| 项 | 做法 |
|---|---|
| 选择 | `is_active && !is_closed && (结构为 NULL 或 item_count = 0) AND 有正文`，默认**最新优先** |
| 写入 | 只写 `requirements_structured` / `_at` / `_parser_version` |
| 不降级 | 新解析条目数 < 旧值就跳过；解析出 0 条也跳过（空正文岗位不该被写成空结构） |
| 并发保护 | PATCH 带 `结构为 NULL 或 等于读到的 item_count` 守卫，避免覆盖并发重解析 |
| 安全 | 默认 dry-run；`--apply` 才写；loopback 拒绝写入；keyset 分页可中断续跑 |

```bash
# 预览
python3 scripts/jobs/repair_structured_remote.py --limit=50 --order newest
# canary / 指定 id
SUPABASE_URL=https://supabase.liorvix.com python3 scripts/jobs/repair_structured_remote.py --ids 671733,671734 --apply
# 批量
SUPABASE_URL=https://supabase.liorvix.com python3 scripts/jobs/repair_structured_remote.py --apply --limit=20000 --workers=6
```

### 2.3 防复发（运维项，尚未执行）

两个洞需要两条定时任务关上：

- **新入库的 Greenhouse 列表行持续产生空正文** → 需要持续补正文；
- **正文晚到的行会留下 `item_count: 0`，现成 cron 不会重选** → 需要持续扫一遍「有正文但结构为空」。

```cron
# 1) 持续补正文（新入库的 Greenhouse 列表行），每 20 分钟最多 400 条
*/20 * * * * cd /opt/liorvix && flock -n /tmp/jd-enrich.lock nice -n 19 \
  npx tsx scripts/backfill-greenhouse-descriptions.ts --apply --limit 400 --concurrency 4 \
  >> /tmp/jd-enrich.log 2>&1

# 2) 持续补结构化（有正文但结构为空/为 0 的行），每 30 分钟最多 2,000 条；
#    脚本自带「正文非空」过滤，空正文行不会占用配额
*/30 * * * * cd /opt/liorvix && flock -n /tmp/struct-repair.lock nice -n 19 \
  python3 scripts/jobs/repair_structured_remote.py --apply --limit 2000 --workers 4 \
  >> /tmp/struct-repair.log 2>&1
```

两条都是「只补缺失、不降级、可重入」，跑空时秒级退出。有了它们，`docs/job-requirements-structuring.md` §3b 的「100% 覆盖」才重新成立。**本轮没有执行**：当前机器到生产服务器的 22 端口被拒（connection closed），无法改 crontab，见 §6。

---

## 3. 已完成的验证（canary，2026-12-08 16:20–16:40 +08）

| 步骤 | 结果 |
|---|---|
| 单测 `pnpm run test:job-description-enrichment` | 通过（URL 三种形态、双重转义 HTML、证据合并、生命周期列不被写） |
| 描述 dry-run（20 条） | 20/20 取到正文，106,222 字符，0 失败 |
| 描述 canary 写回（15 条） | 15/15 写入，88k 字符；2 条在同批对照里是源站 404 |
| 结构化 canary（4 条） | 写入 157 条条目 |
| 公网接口复核 `/api/jobs/{id}` | 671733 Couchbase `desc=7334 / items=38（req 20 / resp 8 / preferred 1 / benefits 9）`；671734 Everpure `52`；671739 Anthropic `23`；671742 Motive `44` |
| 证据落库 | `field_evidence.fields.description = {status: verified, source: official_payload}` |
| 并发压测（40 条） | 38 写 / 2 条源站 404，约 4–6 条/秒 |

写入前 40 条抽样中出现的 2 条 404 说明部分岗位在官网已下线：这类行**保持空正文**，不猜、不编。

### 3.1 批量执行结果（2026-12-08 17:00–22:50）

| 批次 | 扫描 | 写入 | 其他 |
|---|---|---|---|
| 描述批 1（最新 20,000 条） | 20,000 | **16,465** | 源站 404 3,506（17.5%）、不可用 28、写失败 1；正文 **87.5 MB** |
| 描述批 2（再往前 20,000 条） | 20,000 | **13,227** | 源站 404 6,717（33.6%）、不可用 56；正文 **78.8 MB** |
| 描述批 3（再往前 20,000 条） | 20,000 | **10,701** | 源站 404 9,235（46.2%）、不可用 63；正文 **62.8 MB** |
| 描述批 4（收尾，跳过已确认死岗位） | 18,968 | **8,928** | 跳过已知死岗位 9,214、新 404 759、不可用 67；正文 **37.9 MB** |
| 结构批 1（8,000 行） | 8,000 | **2,969** | 条目 +122,320；冲突 0 |
| 结构批 2（2,097 行） | 2,097 | **1,755** | 条目 +67,407 |
| 结构批 3（2,235 行） | 2,235 | **1,888** | 条目 +67,627 |
| 结构批 4（2,331 行） | 2,331 | **1,979** | 条目 +77,774；冲突 7 |
| 结构批 5（910 行） | 910 | **508** | 条目 +16,014；冲突 57（cron 已抢先重解析，守卫跳过） |
| **合计** | **78,968 条空正文 + 15,573 行解析** | **49,321 条正文 / 9,099 条结构** | 新增正文 **267 MB**、条目 **+351,142** |

跑完后的生产口径（只读复测，2026-12-08 22:50 +08）：

| 指标 | 修前 | 修后 |
|---|---|---|
| 在招岗位 | 524,158 | 526,626 |
| 空正文 | 75,375（14.4%） | **24,571（4.7%）** |
| 结构化有内容 | 445,473（85.0%） | **501,713（95.28%）** |
| 官方补回的正文 | 0 | **49,312**（同一时刻 **全部有结构化**） |
| 有正文但 `item_count: 0` | 3,321 | **344**（解析器确实切不出条目的短正文/招募套话，不是流程缺陷） |
| Greenhouse 空正文 | 60,902 | **10,089**（其中 9,998 已确认源站下架） |

补正文的 7.9 万条里，源站 404 共 **16,717 条次、去重后 9,998 个岗位**（`tmp/greenhouse-404-ids.txt`）。

### 3.2 空正文的旧岗位里混着大量死岗位

四批累计：源站 404 共 16,717 条次、**去重后 9,998 个岗位**。**死岗位集中在特定的 id 段**（成片出现），不是一个固定比例：第二批跑到 3,400 条时 404 占比 95.4%，整批跑完是 33.6%；第三批 46.2%；第四批（跳过已知死岗位后）只剩 759 条新 404。抽查 4 条确认不是脚本问题：

| 岗位 | 官方 API | 官方页面 | 判断 |
|---|---|---|---|
| 657720 BYD North America | 404 | HTTP 200（前端空壳） | 岗位已下架 |
| 657689 Metropolis | 404 | HTTP 200 | 同上 |
| 657195 MinIO | 404 | HTTP 200 | 同上 |
| 657068 SMA America | 404 | HTTP 200 | 同上 |

含义：

- 这 9,998 个岗位在源站已不存在，但库里仍是「在招」。这是生命周期/链接健康的缺口，不是正文缺口。
- 它们的 id 在 `tmp/greenhouse-404-ids.txt`，可直接作为关闭流程的输入（本轮按规矩**没有改任何上下架状态**）。
- 补正文脚本现在会跳过这份名单（不发请求），避免每轮重复打已确认的死岗位。

### 3.3 增量仍在漏：新入库的 Greenhouse 岗位照样空正文

2026-12-08 22:50 取最新入库 200 条做分布：

| 来源 | 条数 | 空正文 |
|---|---|---|
| job-boards.greenhouse.io | 52 | **42** |
| boards.greenhouse.io | 4 | 4 |
| job-boards.eu.greenhouse.io | 7 | 0 |
| jobs.lever.co | 52 | 0 |
| jobs.ashbyhq.com | 17 | 0 |
| wf.wd1.myworkdayjobs.com | 16 | 0 |
| yourfuture.urpt.com | 9 | 9 |
| mongodb.com | 7 | 7 |
| **合计** | 200 | **72（36%）** |

结论：Lever / Ashby / Workday 的正文是完整的，**Greenhouse 的列表行在入库时仍然不带正文**（63 条里 46 条空），另有少量公司官网（urpt、mongodb）同样只有标题。也就是说，本轮补的是历史欠账；不挂 §2.3 的 cron，空正文会以每天数千条的速度重新长回来。

---

## 4. 批量执行顺序

1. **描述批**（可分批、最新优先）：
   `backfill-greenhouse-descriptions.ts --apply --limit=20000`
2. **结构批**（紧跟描述批，数量对齐已写条数）：
   `repair_structured_remote.py --apply --limit=<同数量> --order newest`
3. 重复 1–2 直到剩余 greenhouse 空正文为 0（可先用 dry-run 的 `--limit` 看剩余量）。
4. 挂 §2.3 的 cron，关掉新增行的同款洞。

两批都是**只补缺失**，所以顺序错了也不会覆盖已有数据；但先描述后结构可以让页面在结构批之前就有真正文可读。

---

## 5. 验收与回滚

### 5.1 验收（三者都要看）

```bash
# 1) 生产库：有正文 / 有结构的占比
#    期望：description 空 → 7% 以下（本轮实测 6.4%）；有正文但 item_count=0 → 400 条以内（实测 348）
# 2) 公网 API：抽 20 条最新岗位，requirements_structured.sections 至少 1 个非空
curl -s "https://<站点>/api/jobs/<id>" | jq '.job.requirements_structured.section_count'
# 3) 页面：列表首屏点开 5 条，应看到「岗位职责 / 任职要求 / 加分项」分区块，而不是整段文本
```

### 5.2 回滚

| 想撤什么 | 怎么做 |
|---|---|
| 撤正文 | `update jobs_v3 set description = null where field_evidence->'fields'->'description'->>'source' = 'official_payload' and updated_at > '<批量开始时间>'`（**先 dry-run 计数**） |
| 撤结构 | 同上条件把 `requirements_structured` 等三列置空，页面自动回退到正文段落渲染 |
| 撤脚本 | 删除 `scripts/backfill-greenhouse-descriptions.ts`、`scripts/jobs/repair_structured_remote.py` 与 package.json 三条命令即可，无迁移、无表结构变更 |

---

## 6. 未解决 / 下一轮

1. **剩余空正文**：修后 24,571 条（4.7%）。其中 Greenhouse 10,089（9,998 已确认源站下架，只有约 91 条待试）、Workday 305、其余约 1.42 万是 Northrop Grumman / Wells Fargo / Coupang / urpt / mongodb.com 等自身官网来源。非 Greenhouse 部分需要按 `docs/job-company-field-connector-runbook.md` 逐公司开连接器，不能用一个通用脚本硬抓。
2. **「太短」不是主因，只有「空」是**。同一时段按 ATS 抽样 400 条，非空正文的长度分布：Lever 中位 ≈1,000 字符（600–1500 占 93%）、Ashby 99% ≥1,500、Workday 93% ≥1,500。所以不需要为这三家再做正文补全。
3. **增量仍在漏**（见 §3.3）：新入库的 Greenhouse 列表行仍然不带正文（最新 200 条里 46/63 条 Greenhouse 为空）。这是上游采集的行为，不在本仓库修复范围内；本地能做的只有 §2.3 的定时补全。
3. **约 9,998 个岗位在源站已下线却仍标在招**（四批累计 16,717 条次 404）。这属于链接健康 / 生命周期问题，不在本轮范围；id 名单已产出，建议单独排期接现有关闭规则。
4. **上游 collect 侧为什么只存列表行**没有查：采集服务在 `47.83.172.45`，本轮从本机连不上（22 端口直接关闭）。根因修在上游才能真正止血，本站脚本只是补历史欠账。
5. **生产 SSH 不可用**：`43.172.117.125:22` 与 `47.83.172.45:22` 均返回 `Connection closed`（疑似安全组/IP 白名单），所以 §2.3 的 crontab 与宿主机侧 operation 未执行。数据面走 HTTPS（`supabase.liorvix.com`）不受影响。
6. **`docs/job-requirements-structuring.md` §3b 的「100%」已过期**：修前真实覆盖是 85.0%，本轮修到 **95.28%**；那份文档 §6「已知限制」第 6 条（18% `is_list_only` 无正文）应读作「修前 14.4% 无正文，其中 81% 可从 Greenhouse 官方补回，修后降到 4.7%」。
7. **cron 的盲点已在根上定位**：它只认「结构为 NULL」，所以「解析过一次、留下 `item_count: 0`」的行永远不重选。彻底修法是让解析触发条件跟着正文变化走（`updated_at` / 内容哈希），而不是只认 NULL；在改上游/宿主脚本之前，§2.3 的两条 cron 是等价替代。

---

## 3.5 Grounded 抽取（第 1 层第 3 步）

> 2026-12-09 追加。第 1 层的前两步是「补正文」（§2.1）和「段落解析」（§2.2），解决的是「有没有正文、能不能切条」；这一步解决「散文切不准、没有摘要、六维元数据缺失」。三层共用同一条纪律：只补缺失、可 dry-run、可重入、不碰生命周期。

### 3.5.1 目标

对每条**唯一正文**只调用一次便宜模型（默认 `qwen-flash`），产出严格 JSON：一句摘要、职责/要求/加分/体能四段、技能列表、6 维元数据；每个非 null 值都必须附一段 JD 原文作为证据。证据定位失败的值一律丢弃为 `null` 并计入 `rejected_no_evidence`，**不写进数据库**。

产出只写 `jobs_v3.requirements_structured.llm` 这一个键（JSONB 内新增键，无 DDL），既有 `sections` / `facets` / `item_count` / `section_count` 原样保留。回滚只需删掉这个键，页面自动回退到段落解析或正文渲染。

### 3.5.2 字段表与证据规则

| 字段 | 类型 | 证据判定 | 说明 |
|---|---|---|---|
| `summary` | `string \| null` | evidence 必须命中正文 | 一句概括，不做事实扩写 |
| `sections.responsibilities` | `string[]` | 逐条 evidence 命中 | 职责 |
| `sections.requirements` | `string[]` | 逐条 evidence 命中 | 硬性要求 |
| `sections.preferred` | `string[]` | 逐条 evidence 命中 | 加分项 |
| `sections.physical` | `string[]` | 逐条 evidence 命中 | 体能/现场条件 |
| `skills` | `string[]` | 逐条 evidence 命中 | 技术栈/工具，≤30 个 |
| `meta.workplace_mode` | `onsite \| hybrid \| remote \| null` | 枚举合法且 evidence 命中 | 不按岗位标题推断 |
| `meta.experience_band` | `new_grad \| intern \| mid \| senior \| null` | 枚举合法且 evidence 命中 | 不把 "senior" 换算成年限 |
| `meta.min_years_exp` | `number \| null` | evidence 命中，且数字本身出现在证据句里 | 0–50；模型不能拿真证据配假数字 |
| `meta.salary_quote` | `string \| null` | evidence 命中，值本身在正文出现，且含数字 | "competitive salary" 一类无金额表述 → null |
| `meta.start_term` | `string \| null` | evidence 命中 | 只抄原文（如 "Summer 2026"） |
| `meta.visa_statement` | `sponsor \| no_sponsorship \| clearance \| unknown \| null` | 枚举合法且 evidence 命中 | JD 没明确表态 → null，不推断 |

校验实现（`src/lib/job-llm-extraction.ts`）：

- `normalizeJdText` 去标签、解实体、折叠空白；证据比对在规范化文本上做，因此「证据只差空白或 HTML 标签」仍通过，但**换词、翻译、拼接**一定失败。
- `parseExtractionPayload` 容忍 ```` ```json ```` 围栏和前后废话，非 JSON / 非抽取对象返回 `null`。
- `verifyEvidence` 逐字段独立校验：不匹配只把该字段置 `null` 并记录路径（如 `meta.salary_quote`、`sections.preferred[2]`），其他字段不受影响。
- 长度与条数上限（摘要 600 字符、条目 400 字符、每段 25 条、技能 30 个）在本地再裁一遍，避免模型超量输出撑大 JSONB。

### 3.5.3 幂等、去重与成本

- `input_hash = sha256(normalizeJdText(description))`，超过 `--max-input-chars`（默认 12,000）时对截断后的正文取哈希。
- 写入形状：

```json
{
  "requirements_structured": {
    "…既有 sections / facets / item_count / section_count 原样保留…": "…",
    "llm": {
      "version": "jd-llm-v1",
      "mode": "full",
      "at": "2026-12-09T00:00:00.000Z",
      "input_hash": "…",
      "summary": "…",
      "sections": { "responsibilities": ["…"], "requirements": ["…"], "preferred": [], "physical": [] },
      "skills": ["…"],
      "meta": { "workplace_mode": "hybrid", "experience_band": "senior", "min_years_exp": 5,
                "salary_quote": "…", "start_term": "…", "visa_statement": "sponsor" },
      "evidence": { "summary": "…", "sections.responsibilities[0]": "…", "meta.salary_quote": "…" }
    }
  }
}
```

- `buildStructuredPatch` 在 `llm.version` 与 `input_hash` 都相同时返回 `null`，CLI 计为 `skipped_current`；提示词版本升级（改 `LLM_EXTRACTION_VERSION` / `LLM_META_VERSION`）会重跑同样正文。
- 同一轮内按 `input_hash` 去重：相同正文只调用一次模型，后续命中 `cache_hits`（并发中的同 hash 由 in-flight promise 合并，不会重复计费）。
- 成本常量：输入 **¥0.15 / 百万 token**，输出 **¥1.5 / 百万 token**。

```text
cost      = prompt_tokens / 1e6 × 0.15 + completion_tokens / 1e6 × 1.5   （元）
per 1k JD = cost / calls × 1000
```

### 3.5.4 两种模式：`full` 与 `meta`

同一条证据闸门，两套提示词、两个版本串（文案在 `src/lib/job-llm-prompts.ts`，由 `job-llm-extraction.ts` re-export）：

| 模式 | 提示词 | 输出上限 | 版本串 | 产出 |
|---|---|---|---|---|
| `full`（默认） | `EXTRACTION_PROMPT` | 4,000 | `jd-llm-v1` | summary + 四段 sections + skills + 6 维 meta |
| `meta` | `META_EXTRACTION_PROMPT` | 600（截断时自动翻倍重试） | `jd-meta-v1` | summary + skills + 6 维 meta，明确禁止输出 sections |

为什么需要轻量模式：

- 长 JD 的 full 调用单条 60–180 秒；旧默认 `--timeout=60000` 会把请求 abort 再重试，实测掉到 3 分钟/行，6 并发几分钟又会被 DashScope 429 节流。
- 最新 2 万 id 窗口里 `facets.skills` 为空 6,433 行、`workplace_type` 为空 11,729 行；四段 sections 大多已被段落解析器覆盖（提拔时大量 `existing_items`）。真正缺的是 6 维元数据 + skills，meta 模式只买这部分，输出预算从 4,000 降到 600。
- 写入仍然只落 `requirements_structured.llm`，`--promote` 走同一条提拔层，可写列不变（`workplace_type` / `experience_min_years`）。

行为差异：

- `(version, input_hash)` 幂等键按模式分开：full 跑过的行在 meta 下会重抽一次（反之亦然）；同一模式下同 hash 仍是 `skipped_current`。
- meta 不输出 sections，`buildStructuredPatch` 因此**合并**旧 `llm.sections`；新行完全不写 `sections` 键，既有 sections 不会被吞掉。
- 429：响应带 `Retry-After` 就按其秒数等待（上限 60s），否则退回指数退避；重试计入 `retries`。
- `finish_reason=length` 视为截断：同一次调用把 `max_tokens` 翻倍重试（600→1,200→2,400，上限 4,000），计入 `truncated` / `retries`。600 对「一岗多城、技能清单很长」的 JD 不够；不重试会整条解析失败。
- 写入前会重读该行并合并并发写入的 `sections` / `field_evidence`（`mergeConcurrentSections` / `mergeConcurrentEvidence`），避免两轮抽取重叠时用旧快照清掉对方刚填的段落。
- 统计块新增 `mode`、`rows_per_minute`（付费抽取条数 / 抽取阶段耗时）、`cost_per_1k`。

meta 模式生产实测（2026-12-09 16:33–16:39 +08，最新 300 条，6 并发，`--promote --apply`，日志 `.tmp/extraction-batch/meta-apply-300.log`）：

| 项 | 数值 |
|---|---|
| 扫描 / 选中 / 写入 | 400 行 / 300 条 / **229 条** |
| 模型调用 / 缓存命中 / 解析失败 / HTTP 错误 / 截断重试 | 295 / 5 / 67 / 0 / 0 |
| 提拔 | 55 行 55 个字段：`facets.skills` 54、`experience_min_years` 1、sections 0、`workplace_type` 0 |
| tokens | 325,933（输入）+ 136,932（输出）= 462,865 |
| 成本 | **¥0.2543**，按本轮 **¥0.86 / 千条** |
| 吞吐 | **46.2 行/分**（229 条 / 297.3 秒抽取阶段） |
| 证据拒绝（逐字段丢弃） | 513 条：skills 65、summary 33、workplace_mode 67、experience_band 32、min_years_exp 78、salary_quote 76、start_term 82、visa_statement 80 |
| 未写入的 71 条 | 67 条是 600 token 截断导致的解析失败（保住了原有 full 载荷，本轮重试后见下）；其余为同正文去重 |

截断重试复跑（2026-12-09 16:46–16:52，`--limit=80 --mode=meta --promote --apply --concurrency=6`，日志 `.tmp/extraction-batch/meta-recovery-80.log`）：

| 项 | 数值 |
|---|---|
| 选中 / 写入 / 解析失败 | 80 / **80** / **0** |
| 截断重试 / 429 重试 / HTTP 错误 | 57 / 0 / 0 |
| 提拔 | 10 行 11 个字段：`facets.skills` 9、`workplace_type` 1、`experience_min_years` 1 |
| tokens | 117,068 + 54,773 = 171,841 |
| 成本 | **¥0.0997**，按本轮 **¥1.33 / 千条**（截断行多付一次翻倍调用） |
| 吞吐 | 17.4 行/分（80 条 / 275.6 秒） |

复跑 80 条选中全部写入、0 解析失败；复跑后最新 300 行窗口里已没有 `jd-llm-v1` 残留（`full` 0 行），首轮 67 条截断失败均已恢复。截断行占比高时吞吐会从 46 行/分降到 17 行/分、单条成本从 ¥0.86 升到 ¥1.33/千条，这是「不丢整条」的代价，仍远低于 full 模式。

写后回库核验（最新 300 行窗口，`requirements_structured.llm.mode='meta'` 284 行、`full` 0 行、窗口内 16 行是跑批期间新入库未抽取）：抽 5 行确认 `mode='meta'`、`version='jd-meta-v1'`、`input_hash` 64 位，且 top-level `sections` 与跑前快照一致（0 行被清空）。首轮跑批与另一条 full 跑批重叠时曾有 3 行 top-level `sections` 被旧快照覆盖；写入前合并补丁上线后用 full 模式复跑该 3 行，`sections.responsibilities` / `preferred` 已恢复，末态丢失行数为 0。

### 3.5.5 命令

```bash
# 生产只读预演（默认 dry-run，读 UPSTREAM_SUPABASE_URL，不写库）
.\node_modules\.bin\tsx.cmd scripts/jd-grounded-extraction.ts --limit=15 --order=newest

# 预览 200 条，2 并发；输出含统计、每字段证据命中、前 5 条完整 llm JSON、30 条摘要表
.\node_modules\.bin\tsx.cmd scripts/jd-grounded-extraction.ts --limit=200 --concurrency=2 --order=newest

# 预演通过后写入（只写 requirements_structured.llm）
.\node_modules\.bin\tsx.cmd scripts/jd-grounded-extraction.ts --limit=200 --apply --order=newest

# 单公司 / 从旧到新
.\node_modules\.bin\tsx.cmd scripts/jd-grounded-extraction.ts --limit=50 --company="Anthropic" --order=oldest

# 轻量元数据模式：只抽 summary + skills + 6 维 meta，不抽 sections（详见 §3.5.4）
.\node_modules\.bin\tsx.cmd scripts/jd-grounded-extraction.ts --limit=300 --mode=meta --promote --apply --concurrency=6 --timeout=180000 --order=newest
```

| 参数 | 默认 | 作用 |
|---|---|---|
| `--limit` | `25` | 本轮最多抽取多少条 |
| `--apply` | 关闭 | 不传即 dry-run；写入只带 `requirements_structured` 一个键（加 `--promote` 时另有可提拔列） |
| `--mode` | `full` | `full` / `meta`，见 §3.5.4 |
| `--concurrency` | `2` | 并发请求数（1–8） |
| `--timeout` | `180000` | 单请求超时（毫秒）；旧默认 60s 会把长 JD 的 full 调用 abort 再重试 |
| `--retries` | `2` | 429/5xx/网络错误后的重试次数 |
| `--model` | `qwen-flash` | 兼容模式模型名 |
| `--company` | 空 | 按公司精确过滤 |
| `--order` | `newest` | `newest` / `oldest`，keyset 分页 |
| `--max-input-chars` | `12000` | 正文截断上限（也是哈希口径） |
| `--batch` | `200` | 每页扫描行数（`--batch=300`） |
| `--scan-max` | `5000` | 扫描上限，避免全表空转 |
| `--target` | `UPSTREAM_SUPABASE_URL` | 显式覆盖目标库；loopback 拒绝 `--apply` |

脚本严禁写 `description` / `is_active` / `is_closed` / `display_status` / `last_seen_at`；更新语句只包含 `{ requirements_structured: patch }`。

### 3.5.6 验收与回滚

验收（2026-12-09）：

```bash
pnpm run test:job-llm-extraction   # 19 PASS / 0 FAIL（不联网；含 4 条 meta 模式断言）
pnpm run test:job-llm-promotion    # 16 PASS / 0 FAIL（不联网）
pnpm run ts-check                  # 0 error
eslint src/lib/job-llm-extraction.ts scripts/jd-grounded-extraction.ts scripts/test-job-llm-extraction.ts
# 生产只读核对（跑前/跑后各一次，期望均为 0）：
#   GET {UPSTREAM_SUPABASE_URL}/rest/v1/jobs_v3?select=id&limit=1
#       &requirements_structured->llm=not.is.null
#   headers: Prefer: count=exact, Range: 0-0
# 全表 count 会触发生产 statement_timeout，实际按最新 10 万 id 窗口计数（本轮 0 / 0）。
```

2026-12-09 15:13–15:19 生产只读预演（最新 15 条，`qwen-flash`，2 并发，日志 `.tmp/jd-extraction-dryrun.log`）：

| 项 | 数值 |
|---|---|
| 扫描 / 选中 / 抽取成功 | 200 行 / 15 条 / **15 条** |
| 模型调用 / 缓存命中 / 解析失败 / HTTP 错误 | 15 / 0 / 0 / 0 |
| tokens（输入 + 输出） | 16,447 + 14,732 = 31,179 |
| 成本 | **¥0.0246**，按本轮外推 **≈ ¥1.64 / 千条** |
| 证据拒绝（逐字段丢弃） | 22 条：summary 1、requirements 1、preferred 7、skills 7、experience_band 5、start_term 1 |
| `requirements_structured->llm` 键数（跑前 / 跑后） | **0 / 0** |

成本外推的波动来自正文长度与字段数量，不是单价；批量前建议先用 200 条预演读数，而不是直接按 15 条线性外推。

回滚：

```sql
-- 只删新增键，不动段落解析结果；先 dry-run 计数
update jobs_v3
set requirements_structured = requirements_structured - 'llm'
where requirements_structured ? 'llm';
```

或删除两个脚本 + `package.json` 两条命令（`test:job-llm-extraction`、`backfill:jd-extraction`），无迁移、无表结构变更。

