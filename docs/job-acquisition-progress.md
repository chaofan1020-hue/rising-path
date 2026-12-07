# 岗位采集规模化 · 执行账本

> 这是 AI 唯一允许改状态的地方。`tasks.yaml` 只读；本文件每完成一个任务必须更新。
> 最后更新：2026-12-01（**P0.7 内容签名跳过已上线**：安静 board 单板成本 70-120 s → **0.04-0.7 s**；PG 参数修复让 8 worker 从 50.7 升到 **104.1 board/min**；`ats_boards` 新增 `payload_signature` / `payload_signature_at`两列；11-30 上游磁盘清理 115 G→54 G；P0/D1–D6、C1–C5 完成；**C6+C7 已提前执行完毕：`public.jobs` 已归档并 drop，库从 16 G 降到 8.4 G，磁盘 88%→75%（12 G 空闲）**；L1 验收通过、E2 已落地（上游 3,050 board / 258,653 ATS OPEN）；11-28 磁盘写满事故已恢复并加了容器日志兜底；下一步是等一轮采集周期后验收跳过率）
> 11,309 board → 18,164 board 的扩量路线见 E1–E6；v3 重建计划：`docs/job-acquisition-v3-rebuild-plan.md`

## 状态规则

- `pending`：未开始
- `in_progress`：正在做（同一时间只允许 1 个）
- `done`：验收命令全部通过 + 已提交 + 已记录 commit
- `blocked`：同一验收失败 2 次，必须写原始报错与已尝试方案
- `skipped`：仅人类可标，需写原因

更新格式：`| 任务 | 状态 | commit | 完成时间 | 验收摘要 |`，并按时间倒序追加“日志”。

## 环境

| 项 | 值 |
|---|---|
| 美国站生产 commit | `313d988`（link-close 上游确认门禁；2026-11-25 14:43 +08 部署）；仓库最新 `313d988` |
| 上游 api | `global-jobs-api-1` 支持 `scope=ats` + `external_job_id`/`source_url` 精确查询 |
| 美国站生产目录 | `/opt/liorvix`（git repo；systemd `liorvix.service` 跑 `node dist/server.js`） |
| 美国站服务重启点 | 2026-11-24 19:41:12 +08；部署前 release `924ae747a3cc8d819bf6a812ebea5a6ee277e09e` |
| 上游 commit | 无 git；版本证据 = 文件哈希 + 镜像 `global-jobs-api:latest` ID `fc66e4c34...`（pre-u07 `342cc0aa7c26`） |
| 上游目录 | `/opt/global-jobs` |
| 上游镜像 tag（回滚点） | API 当前 `1c7d1c82348a`；旧 API 镜像 `fc66e4c34ed2`（仍存在，可 tag 回 `global-jobs-api:latest`）；pre-u07 `342cc0aa7c26` |
| 上游迁移机制 | Alembic（`alembic.ini` + `migrations/versions`，当前 head `0018_feed_v2.py`） |
| 上游关键文件哈希 | connectors `856561c3…`、tasks `06e27ebd…`、models `e0a9b947…`、services `48eab560…` |
| 上游代码备份 | `/opt/global-jobs/ops-backups/u07-20261124T104555Z/`（含 sha256）；scope=ats 备份 `/opt/global-jobs/ops-backups/v3-scope-ats-20261125T044029Z/main.py` |
| 上游 DB 备份 | `/opt/global-jobs/ops-backups/b01-db-20261124T082748Z.dump`（1.5G，sha256 `165a0b5c…`；DB 7.3G） |
| 美国站最新迁移 | `0141_job_feed_v2_columns.sql`（含 `jobs_listing` 重建、display 索引） |
| 基线文件 | `tmp/baseline-20261124.json` |
| Supabase 备份时间点 | `/opt/liorvix-backups/liorvix-20261124-032117.dump`（444MB；DB 容器 2026-11-23 03:15 UTC 起） |
| Feed worker 实际配置 | `JOBS_AUTO_WORKER=true`、`JOBS_SYNC_INTERVAL_MINUTES=5`；**systemd jobs timers 全部 disabled**，不要按 timer 文档推断 |
| 当前生产事实 | **2026-11-30 10:57**：`JOBS_READ_SOURCE=v3` / `JOBS_WRITE_SOURCE=v3`（C7 后默认值也是 `v3`，两个 flag 已可删）；**`public.jobs` 已不存在**，`jobs_v3` 单表 **553,585 行 / active 432,563 / closed 121,022**，12 个外键全部指向 `jobs_v3`，0 orphan；feed lag 2 min、0 consecutive failures；上游 3,050 board / 258,653 ATS OPEN / 167,120 legacy OPEN；**库 8.4 G、磁盘 75%（12 G 空闲）**；C5 观察期至 12-04（此时已只观察 v3 单表写入） |

## 执行约定（B03）

- 分支：`feat/bulk-<task-id>`；一个任务一个 commit，消息 `feat(jobs): <task-id> <摘要>`。
- 计划文档本身：`docs(jobs): ...`，不计入任务；不把 `tmp/`、`secrets/`、`.env*` 提交。
- **工作区已有他人改动，不得纳入本计划提交**：`src/app/api/admin/ai-usage/route.ts`、`src/app/api/admin/students/route.ts`、`src/app/login/page.tsx`、`src/components/RegistrationSuccess.tsx`；每次提交只 `git add` 任务文件。
- 回滚点：美国站 `dist.bak-20261124-101147` + `systemctl restart liorvix`；上游镜像 `342cc0aa7c26` + 代码/DB 备份（见上）。
- 迁移约定：上游 Alembic `upgrade head/downgrade -1`；美国站 SQL 迁移必须可 down，先在 staging/影子库跑。
- Gate 前禁止写生产；所有写操作先 `--dry-run`。

## 开关（默认全关）

| 端 | 变量 | 默认 | 作用 |
|---|---|---|---|
| 上游 | `BULK_BOARDS_ENABLED` | `false` | 批量 board 调度总开关 |
| 上游 | `BULK_BOARD_WRITE` | `false` | 是否写岗位；false 只记录 run |
| 上游 | `BULK_MAX_ACTIVE_BOARDS` | 未实现 | 当前只用 500 board；观察期不再导入，靠流程约束而非代码上限 |
| 美国站 | `JOBS_FEED_V2_ENABLED` | `true`（代码缺省；生产未显式关闭） | v2 字段/行为 |
| 美国站 | `JOB_TTL_ENABLED` | `false` | stale 计算 |

## Gate 状态

| Gate | 状态 | 开启时间 | 依据 |
|---|---|---|---|
| G1（500 board 生产） | passed | 2026-11-24 20:10 | V01 50 board 44,234；V02 500 board 89,144+；board P95 16min、成功率 100%；当时记录 0 误关，11-25 发现跨 lane 关闭漏洞并修复（见 v3 Phase 0 日志） |
| G2（1,500 + Feed v2） | closed | — | V02 48h 观察中；未到 1,500 |
| G3（3,000 + 适配器） | closed | — | V03 |
| G4（6,000） | closed | — | V04 |

## 任务状态

> 账本里有两套编号，是路线更换留下的：**P0 / D1–D6 / C1–C7 是当前路线**（v3 双表 + 地区全量），
> **B / D01–D07 / U / S / V 是 11-24 ~ 11-26 的 board 扩容路线**，已停用、只保留作历史。
> 旧路线没跑的 U08–U16 / S06–S10 / V03–V05 / O01–O03 / D08 不再追踪（原因见下表末行）。

### 当前路线（v3，2026-11-26 起）

| ID | 状态 | 时间 | 证据 / 验收 |
|---|---|---|---|
| P0 | ✅ | 11-26 | 磁盘清洁：备份轮转 + 临时库清理，保留最新 + 上一份 + v3 切库前 dump；备份保留期后改为 3 天 |
| D1 | ✅ | 11-26 | 缺口量化：非目标地区约 76k；上游 OPEN 390,507 |
| D2 | ✅ | 11-26 | 写入侧区域门禁去掉，ATS 车道不再按地区丢弃 |
| D3 | ✅ | 11-26 | 全量回补，active 260,314 → 319k+ |
| D4 | ✅ | 11-26 ~ 11-27 | `0161` 国家/大洲列 + 回填（原始覆盖 94.46%，可归属 96.75%）；`0162` facet RPC；`/api/jobs` 国家/大洲筛选；前端大洲 chips + 国家多选。**11-27 收尾**：列表总数从规划器估算改精确（`4cbbd99`，原来少报 19%，268,813 → 330,511） |
| D5 | ✅ | 11-27 | 默认展示全部地区（`region_scope` 默认 `all`），`region_scope=target` 保留为可选 |
| D6 | ✅ 提前收口 | 11-27 10:08 | 实跑 17 h：看门狗每轮 rc=0、六项漂移全 0、feed lag 0.8–1.5 min、`/api/health` 与 `/jobs` 200、无 5xx |
| C1 | ✅ | 11-27 | 写切换设计稿 `docs/job-acquisition-write-switch-design.md` |
| C2 | ✅ | 11-27 | `0163` 上生产：id 共用 `jobs_id_seq`、v3 派生触发器、3 个业务触发器迁 v3、正/反向影子（带回环守卫）、回填 99,369 关闭行、scope 对账 `+333 −22 ~137`；归档读切 v3（`f8e4a25`） |
| C3 | ✅ | 11-27 | 14 个文件 24 处写语句改走 `jobWriteTable()`，读写开关分离，生产行为不变（`ded06ab`） |
| C4 | ✅ | 11-27 12:00 | 反向探针（写 v3 → jobs 同 id/flag/scope，回滚零残留）+ 23 轮对账零漂移，提前收口 |
| C5 | ✅ 观察中 | 11-27 12:01 | `JOBS_WRITE_SOURCE=v3`；切后 2 分钟 82 笔真实写入全部正确镜像；删除路径事务内验过；7 天观察至 **12-04** |
| C6 | ✅ | 11-30 10:37–10:41 | 提前 4 天执行（磁盘写满事故的直接整改）。**先**取 `jobs-public-pre-c6-20261130.dump`（929 MB，`pg_restore -l` 69 项，含 `TABLE public jobs` + 序列）→ `0164`（停双写、12 个外键改指 `jobs_v3`、`jobs_id_seq` 归属迁 `jobs_v3.id`、`jobs_listing` 视图删除、表移入 `archive.jobs_20261127`）→ 复查通过 → 取 `jobs-archive-20261127.dump`（929 MB，61 项）→ `0165`（drop 归档表 + `jobs_v3_c2_undo`，`archive` 架构随之清空）。**结果：库 16 G → 8.4 G，`jobs_v3` 7.9 G 单独承载 553,585 行；磁盘 88% → 75%（12 G 空闲）** |
| C7 | ✅ | 11-30 10:34 | 与 C6 配套的代码切换（`0861f40`，已部署）：两个开关默认值改 `v3`（`JOBS_*_SOURCE=jobs` 保留为归档窗口内的回滚值）；`jobDeleteTables()` 不再拼 `jobs`；`src/` 里 13 个文件最后 23 处硬编码 `.from('jobs')` 全部改走开关（读→`jobReadTable`，生命周期 worker→`jobWriteTable`）；49 个运维/回填脚本 81 处改指 `jobs_v3`；契约测试新增「src 内不得再出现 `public.jobs`」并改写默认值断言；`/api/health` 探活改到 `jobs_v3` |
| L1 | ✅ | 11-30 09:40 | legacy 车道 11-24 起停摆、缺 70,848 条在招的问题**已闭环**：`4ed82e7` 放行无 `source_key` 的行、`f9c8be1` 让 legacy 行 `source_tier` 回落 `B`，11-27 16:27–19:16 全量回补 801 页。验收（11-30 09:40）：我方 legacy active **173,561** ≥ 上游 legacy OPEN **167,120**，缺口 0（多出的 6,441 是等上游确认关闭的行，符合关闭门禁） |
| E1 | ✅ | 11-27 | 扩量路线重新纳入账本（原先被误标「作废」）：现状 **3,007 board / 221,962 帖**，占三适配器宇宙 11,309 board / 331,575 帖的 **27% board、67% 帖数** |
| E2 | ✅ | 11-28 01:05 | **T1 补录 47 个 ≥200 帖的 board**（`tmp/boards/t1-import.csv`，27,830 帖；剔除 `examplecorpsandbox`）。验收（11-30 09:40）：上游 `ats_boards` **3,050 active / 258,653 ATS OPEN**（gh 1,853 / ashby 722 / lever 475，0 failing，0 never-polled）；我方同名 board 已落地：SpaceX 2,890 / Anduril 2,599 / Stripe 911 / Databricks 890 / OpenAI 877 / Cloudflare 533 / MongoDB 497 / Datadog 390 / Snowflake 380 / Okta 360 / Brex 266 / GitLab 243 |
| E3 | ✅ | 11-30 16:05 | **T2 + T3 全部上线：active board 3,050 → 5,084（+2,034），公司 3,199 → 5,233，上游 ATS 在招 424,758 → 455,169（+30,411）**。我方 `jobs_v3` 553,747 → 584,467，active 432,601 → 463,393，目标地区可见 273,847 → 280,286，feed lag 0–3 分钟、失败 0、磁盘 74%。T2 剔除 27 个「上游官方连接器已覆盖」的公司避免双爬。顺带修掉上游两个轮询器 bug（30 分钟孤儿锁、tier 优先级饿死 C 档），产能天花板定位到单核 GIL，见 11-30 15:45 日志 |
| E4 | ⏳ | 12 月中 | **T4 长尾** 5,937 board / +24,029 帖 → **11,309 board**，三适配器（GH/Ashby/Lever）天花板上限 |
| E5 | ⏳ 待决策 | 12 月中 ~ 2027-01 | **新适配器**：breezy 2,077 / recruitee 2,444 / teamtailor 2,334 = **6,855 board**（帖数未探明）；上游 `bulk_boards` 不支持，需要上游实现 + 合规复核 → 总数上限 **18,164 board** |
| E6 | ⏳ 持续 | — | 质量闸门：staffing agency / 低相关 board 评分排除；`source_key` 唯一索引已就位（`0166`）；每批验收 = 成功率≥98%、重复 key=0、feed lag<15 min、磁盘余量≥4 G |

### 旧编号（board 扩容路线，2026-11-24 ~ 11-26，已停用）

| ID | 状态 | commit | 完成时间 | 验收摘要 |
|---|---|---|---|---|
| B01 | done | 6d9ef85 | 2026-11-24 16:31 | 两端版本、迁移机制、代码/DB 备份已记录；DB dump 1.5G |
| B02 | done | 6d9ef85 | 2026-11-24 16:31 | 基线：US 114,142 active；上游 180,034 OPEN；重复 14；Feed lag 3m16s |
| B03 | done | 6d9ef85 | 2026-11-24 16:31 | 开关/分支/回滚/账本约定已写入本节 |
| D01 | done | 611512d | 2026-11-24 16:35 | all 18,164；engineering 500；sha256 已记 |
| D02 | done | 611512d | 2026-11-24 16:38 | 1,500 候选（GH 931/Ashby 296/Lever 273）；331 engineering 优先；上游交集 0 |
| D03 | done | a8991f1 | 2026-11-24 16:47 | robots/三家解析/限速/断点；单测 10 项；Stripe/OpenAI/Palantir 均 active |
| D04 | done | 3dcb4fe | 2026-11-24 17:06 | 1,000 探测：902 active/70 隔离/28 404；错误率 2.8% |
| D05 | done | 165719c | 2026-11-24 17:34 | 902：842 名称（93.3%）/290 域名（32.1%）；60 token 兜底；无证据不猜 domain |
| D06 | done | 165719c | 2026-11-24 17:37 | 冻结 500（GH 400/Lever 100）；S98/A270/B132；50 抽 0 名称错/0 域名错 |
| U01 | done | no-git/upstream | 2026-11-24 17:00 | shadow up/down/up 通过；3 新列+2 表；生产代码已换，迁移未执行 |
| U02 | done | 7fa41d8 | 2026-11-24 17:44 | staging 500 dry-run；apply 50：boards 50/bulk 公司 50/active 169 不变；重复 0 新增 |
| U03 | done | 95b5628 | 2026-11-24 17:50 | Stripe 771；首跑 new 771，二次 new/changed 0；坏 token jobs 不变；source_key 771/closed 0 |
| U04 | done | beeedec | 2026-11-24 18:29 | 50 board / 540s / 0 failed；jobs 45,005；closed 0；tier 排序和锁释放 bug 已修 |
| U05 | done | beeedec | 2026-11-24 18:32 | 同日心跳不增；昨日 last_seen 更新、updated_at 保留；missing_streak=1、仍 OPEN |
| U06 | done | f964cfc | 2026-11-24 18:40 | Feed v2 20 条 canary；source_key 过滤；v1 回退；迁移 0018 |
| U07 | done | 7440d6b | 2026-11-24 19:00 | 生产 50 board / 50 runs / 0 bulk jobs；health 50；0018 |
| S01 | done | c3784e1 | 2026-11-24 19:16 | US 0140 上线；active 114,380 不变、closed 119,444 不变；last_seen 全部回填；enriched 113,642 |
| S02 | done | c5b979b | 2026-11-24 19:41 | US feed v2 客户端 + 0141；27,697 条真实 v2；20 抽样 8 字段 0 空；tsc/单测通过 |
| S03 | done | c5b979b | 2026-11-24 19:41 | TTL worker + 单测：S/A 24h、B/C 7d、manual_hold/valid_through 豁免；display-only |
| S04 | done | c5b979b | 2026-11-24 19:41 | `/api/jobs` 默认 `display_status in (listed,enriched)`；closed/all 保留；jobs_listing 重建 |
| S05 | done | c5b979b | 2026-11-24 20:06 | 只读审计：`ats:*` 0、跨来源重复 0；53 组通用 URL 14,597 额外行，不按 URL 去重 |
| V01 | done | c5b979b | 2026-11-24 19:50 | 50 board 44,234 岗位；US 27,697 v2；20/20 官方 URL；0 误关；G1 |
| V02 | done（并入 v3 路线） | 313d988 | 2026-11-26 | 500 board、上游 `scope=ats` 127,900（8 合法 CLOSED）；US feed 因 legacy null source_tier 卡死已由 f163324/3767e0f 修复并追平；11-25 发现跨 lane 关闭漏洞，eb5cac9 已按 `source_key` 限定 close；1,942 条 legacy 关闭审计中 73 条上游仍 OPEN 已恢复；09f40ed 已切 `scope=ats`；8e86313 steady/catch-up + `caught_up_at`；c135ab2 建 `jobs_v3` 回填 199k；c77d27d 落 `upstream_watermark_at`；0149 statement 级影子触发器；0150 park 3,020 条无效 legacy DLQ；0151 v3 列表视图；53127a5 5 分钟对账/告警 watchdog；4007f7e 详情/open 影子读 + 0152 外键；313d988 链接关闭需上游确认 + 上游精确查询 + 0153 恢复 25 条误关；48h 观察至 2026-11-26 11:50 UTC |
| D07 | done | a1cd627 | 2026-11-24 21:06 | 探测 1,440：active 1,245、隔离 153（10.6%）；总 active 2,147；重冻结 1,000（GH630/Ashby252/Lever118），token fallback 0 |
| U08–U16 / S06–S10 / V03–V05 / O01–O03 / D08 | ↪ 并入 E 线 | — | — | **原先误标「作废」，已更正**：这批编号的本质是「board 从 500 → 3,000 → 6,000 → 8,000」，这是长期主线，不会因为 v3 重写而消失。数量目标与验收已重写进当前路线的 **E1–E6**（见上表），旧编号不再单独追踪 |

## 关键指标快照

| 日期 | active board | 活跃岗位 | 新增 P95 | 成功率 | 误关率 | 重复率 | stale 比例 | 单岗成本 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 基线（B02） | 0（bulk） | 114,142 | — | — | — | 0.012% | — | — |
| G1（V01） | 50 | 44,234 | — | 100% | 0 | 0% | — | — |
| G2（V02） | 500 | 89,144 | — | 100%（528/528） | 0 | 0% | — | — |
| 11-26 切读 v3 | 2,007（上游） | 258,739 | — | — | 0 | 0（`bad_ats_key=0`） | — | — |
| 11-27 切写 v3 | 2,007 | **330,508** | — | — | 0 | 0 | — | — |
| 11-27 扩量基线（E1） | **3,007**（上游实测，0 failing） | 330,700（ATS 219,626 + legacy 111,074） | — | 100% | 0 | 0 | — | — |
| 目标 E2 | 3,055 | ~358,750 | — | 待测 | 待测 | 待测 | — | — |
| **11-30 事故恢复后** | **3,050（上游 active）** | **432,502**（ATS 258,941 + legacy 173,561） | — | — | 0 | 0 | — | — |
| **11-30 C6/C7 之后** | **3,050（上游 active）** | **432,563**（`jobs_v3` 单表，553,585 行含 121,022 关闭） | — | — | 0 | 0 | **8.4 G（原 16 G）** | **12 G（原 6.1 G）** |
| 目标 E4 | 11,309（三适配器天花板） | ~437,000 | — | 待测 | 待测 | 待测 | — | — |
| 目标 E5 | 18,164（全宇宙） | 待探明 | — | 待测 | 待测 | 待测 | — | — |

## 风险与偏差（不阻塞，但必须带着走）

| 项 | 证据 | 影响 | 应对 |
|---|---|---|---|
| 上游无 git 仓 | `git rev-parse` = not a repository | 无法用 commit 回滚 | 用文件哈希 + 镜像 ID + `ops-backups`；每次改前再备份 |
| 上游 `crawl_all` 6h + 大量 Workday 官方同步连续失败（48-60 次） | `job_sync_state` / `crawl_runs` | Workday 字段证据不可靠，不能当 P0 主源 | P0 主源只算 GH/Ashby/Lever；Workday 不纳入 500 |
| US 与上游 open 岗位差 65,892 | US 114,142 vs 上游 180,034 | 差的是非目标地区/未同步，不是丢数据 | 不做全量对账；按 target region 抽样 |
| **磁盘 50 G 结构性不足（11-30 事故根因）** | 11-28 03:34 `ENOSPC` → PG PANIC 循环 → 写入停摆 2.5 天 | 双写影子让库涨到 16 G，每晚备份 3.3 G，余量只够 1 晚 | **已根治（11-30）**：C6 提前执行，库 16 G→8.4 G、dump 3.3 G→2.3 G、磁盘 72%/14 G 空闲；docker 正式轮转 `max-size=100m max-file=3`（5 个容器已重建验证）；journald 封顶 500 M；`/etc/cron.d/liorvix-docker-log-guard` 作兜底 |
| systemd jobs timers 全 disabled | `systemctl list-unit-files` | 文档若按 timer 推断会误判新鲜度 | 以 `JOBS_SYNC_INTERVAL_MINUTES=5` 的进程内 worker 为准 |
| 工作区有他人未提交改动 | 4 个 src 文件 | 误提交会混入无关变更 | 只 add 任务文件；提交前逐项核对 |

## 阻塞项

| 任务 | 首次失败 | 原始报错 | 已尝试 | 解除条件 | 状态 |
|---|---|---|---|---|---|
| — | — | — | — | — | — |

## 日志（倒序）

### 2026-12-02 10:20 · 覆盖核查收尾：被反爬拦的只有 2 家；空板误判 + Shopify 解析器已修

起因是核"每家采集器里的公司是不是都能采到、有没有被人机验证挡住"。结论分三层。

**一、主通道干净**：5,080 块 GH/Lever/Ashby 板，7 天失败记录里 401/403/429/captcha 出现次数
= **0**。失败构成只有 ReadTimeout（37 MB 的 spacex、54 MB 的 jobgether 这类超大板）、厂商
502、公司撤板的 404，以及 09:50 那轮改判的 abandoned。

**二、真被墙的只有 2 家（实测，不是猜）**：`citadel.com/careers`、`bain.com/careers` 返回
403 且响应体带 `cf_chl_opt` / `Just a moment` / `Enable JavaScript`——Cloudflare 的 JS 挑战。
在采集机上装 `curl_cffi`（impersonate=chrome / chrome124 / safari 三种指纹）与 `cloudscraper`
逐一实测，**仍然全部 403**：TLS/JA3 伪装只解决"握手像不像浏览器"，解决不了"证明你会跑 JS"。
同批实测 `careers.statestreet.com` 普通 urllib 就返回 200，captcha 只是它表单里的控件，
不是墙——State Street 之前那 12 次失败属于抖动，不是被拦。GitHub 上仍可用的是真浏览器方案：
FlareSolverr（16.4k，Docker + HTTP 接口）、Camoufox（14.1k，反检测 Firefox）、patchright（1.6k）。
Bain 有自己的专用连接器，本来就没走这条路；真正缺口的只有 Citadel（92 个岗位，11-13 后没再更新）。

**三、覆盖账**：5,233 家公司里只有 **10 家**没有任何可用来源——8 块板 404（公司自己撤了板，
janitor 已正确禁用）+ 2 块空板。覆盖率约 **99.8 %**。

**改动**

- `connectors.py` · GreenhouseConnector：`raw_count == 0 and invalid == 0`（厂商明确回了空列表）
  时返回 `[]` 而不是抛 `ValueError`。`bulk_poll` 本来就把空结果写成 `success / 204`，
  真正拦住的只是这个异常。解析失败（payload 非空却解出 0 条）仍然抛错，安全规则不变。
- `janitor.py`：复活遍历从 `status='disabled'` 扩到 `('disabled','paused')`。disabled 是 404
  退役的，仍需 ≥1 岗位才复活；paused 只要探活返回 200 就复活——它此前是**只进不出**的状态，
  r11 之前唯一入口就是空板，等于永久丢失。
- `connectors.py` · ShopifyCareersConnector（这条与反爬无关，是解析器腐烂）：列表页从
  `/careers.data` 搬到了 `/careers/jobs.data`（旧地址现在只返回营销页），岗位卡片字段改名
  `locationName`→`location`、`departmentName`→`discipline`，且 `href` 是相对路径。改了三处：
  列表 URL 指向新路由；`_listing_postings` 把新卡片归一化回旧键（`isListed` 视为 true）；
  `_canonical_url` 接受 `href` 并补成绝对 URL。详情页 `.data` 未变，抓取路径不动。

**验收**

| 项 | 结果 |
|---|---|
| Shopify `crawl_one_company` | `discovered=113 created=28 updated=85 expected=113`，0 失败 |
| Shopify 岗位 | 219 行 / 113 open，`last_seen` 全部刷新到 02:11 |
| `remotecom` + `internshiplist2000` | 复活后轮询 `success / 204 / 0`，`consecutive_failures=0` |
| 30 分钟窗口 | **8,427 成功 / 0 失败 / 0 次空板报错**（2 次 204 落在新路径上） |
| 板子普查 | 5,080 active / 8 disabled / **0 paused** |

**顺带发现的两个洞**

- `worker` 与 `bulk-worker` 两个镜像里的 `connectors.py` 哈希原本**不一致**（`3ea804a0…` vs
  `29156aad…`），说明两者是不同时间构建的。这次一起重建，现三处（宿主 + 两容器）= `b218245d…`。
- `crawl-citadel-sitemap` 每 5 分钟调度一次，但实现只是 `_queue_named_companies({"Citadel"})`，
  即把 Citadel 交给普通爬虫——所以它每 5 分钟产一次 403 失败，Citadel 7 天 1,773 次失败正是它。
  函数名说的"绕开受保护 HTML 用 sitemap"并没有实现。待办：要么真按 sitemap 抓，要么先把频率降下来。

### 2026-12-03 12:55 · 计划文档整理：37 份收敛为 15 份 + 1 份总表，删掉 22 份

- 新增 `docs/plans.md` 作为唯一入口：现行 6 份（逐条列未完项）、待排期 5 份、参考 4 份、归档说明 22 条。
- 删除 22 份：v2/v3 及 v3 切换手册、v3-rebuild、next-phase/next-actions、11-24 旧总计划、scaleup（从未执行）、optimize-jd（自述 P0+P1+P2 已完成）、supabase 自建迁移两份、workday-429、upstream-collector-steady、job-sync 三份、north-america、development-roadmap、phase-2/3/4、interview-turn-latency。
- 22 份全部是 git 跟踪文件，可用 `git show <commit>:docs/<file>` 取回，删除不产生不可逆损失。
- 已知遗留：v3-rebuild 的 R20 压力测试（1,500 board 模拟）始终未做，已记入 plans.md 归档说明。
- 同时修掉 5 处指向已删文档的死链（本账本、monitoring-and-drills、job-company-field-execution-log、server-storage-capacity-plan）。
### 2026-12-02 15:40 · 卡片界面落地：主从详情布局拆掉，改成响应式卡片网格

按"卡片是唯一载体、详情跳官网"的方向改了三处，改动前先确认了现有页面结构：

- 移动端是单列卡片流（还带 2 行正文摘要和「查看详情」按钮）
- 桌面端是**主从布局**：左 400px 列表 + 右侧**站内详情面板** —— 这个面板本身就违背新方向，整块拆掉

**改了什么**

1. `src/lib/job-card.ts`：卡片数据契约（纯函数），API 侧调用，浏览器只收到算好的卡片
   （`requirements_structured` 原始大 JSONB 在响应里剥掉，只留 3 个技能词）。
2. `src/components/job-card.tsx`：卡片组件。标题/公司·城市 + 徽章行（sponsorship 三态常显、
   经验、雇佣类型、时效）+ 至多 3 个技能词 + 页脚（薪资 / 「去官网」外链）。
   收藏与加入网申收成右上角图标，站内详情入口删除。
3. `src/app/jobs/page.tsx`：两套布局合并成一套 `grid sm:grid-cols-2 xl:grid-cols-3`。
4. `src/app/api/jobs/route.ts`：列清单补 `apply_url/source_url/first_seen_at/created_at/requirements_structured`，
   响应里新增 `card`。

**界面验证抓到的三个真 bug**（都是渲染真实数据才暴露的）

- **技能缩写被大写规则毁掉**：`AWS→Aws`、`SQL→Sql`、`SAP→Sap`。改成缩写白名单，"go" 这类
  短语言名只首字母大写（`GO` 是错的）。
- **技能原键是下划线**：卡片上出现 `machine_learning`。改为把 `_`/`-` 还原成空格再规范化，
  现在显示 `Machine Learning`。
- **时效字段全空**：`posted_at` 与 `first_seen_at` 都为空时卡片不显示时间。补 `created_at` 兜底，
  实测 12 条里从 8 条有值升到 32/40。

**测试环境**：本地 dev server（3010）+ 只读 Supabase 代理（5439）。
因为 `/jobs` 走 AuthGuard 而只读代理无法登录，另加了一个**免登录预览路由** `/preview/cards`，
用真实生产数据渲染同一套卡片组件，分"字段较全"和"最新采集"两组，方便看出两种真实形态。
该路由仅供查看，不进提交。

**看数据时要注意**：最新采集的岗位卡片是稀疏的（列表按 `created_at` 倒序，最新的往往是
listing-only 无正文岗位）。实测 24 张预览卡里 22 张显示"Sponsor 未注明"——这与
sponsorship 92% 不写、S/A 档 40% 无正文的结论完全一致，不是渲染 bug。

### 2026-12-02 15:10 · 方向变更：卡片是唯一载体，站内不再展示详情

你明确了展示形态，这改变了投入结构，先记结论再记过程：

- **站内详情页从"要打磨的展示面"变成"不该存在的展示面"**：卡片只放求职者一眼要看的几条，
  其余点「去官网」直达企业原始岗位页。所以之前为详情页做的结构化展示投入到此为止，
  `requirements_structured` 的价值从"拿来展示"改成"喂卡片字段"。
- 卡片字段经你拍板：岗位名 / 公司 / 城市 / 去官网外链 + **sponsorship（三态，含未注明）**
  + 经验年限 + 雇佣类型 + 发布时效 + 技能关键词 + 薪资区间。

**sponsorship 是最大的坑，必须先说清楚**

生产库 61.9 万条里，`sponsorship` 原值是 unknown **98.6%**（yes 仅 2,793、no 5,784）。
站点里的 `detectSponsorship`（src/lib/utils.ts）是死代码（无调用点），且规则会误判：
`'equal opportunity employer'`、`'employment authorization'` 判 yes——前者几乎印在每份美国 JD 上，
照着跑会把大多数美国岗位标成"提供 sponsor"。所以没有复用它，按"单一事实源"重写：

- 新规则 `scripts/jobs/sponsorship_rules.py`：句子级切分 + **每个模式自带否定范围**，
  不用裸关键词。"Candidates must be authorized to work without sponsorship" 判 no，
  "Visa sponsorship is available" 判 yes。
- 加**通用否定守卫**：正向匹配前 70 字符内出现否定词则降级。这条是实测逼出来的——
  第一版把 "this role is not eligible for employer sponsored immigration support" 判成了 yes。
- 加**"relocation assistance 不是 sponsor"** 与 **"sponsored by senior leaders"（企业赞助义）** 两条排除。
  3 万条实测中 relocation 曾占 yes 桶的约 2/3，误判率极高。
- 三态落库：`sponsorship` 列 + `field_evidence.fields.sponsorship`（沿用既有证据 schema：
  source/status/verified_at/evidence_url/evidence_kind，另外补 evidence_text/patterns/conflict）。
  明确写明的记 verified，推断的记 pending_recheck，冲突的留 unknown。
- **绝不覆盖已有非 unknown 值**：官方来源的值不能被文本启发式盖掉，冲突只统计不改写。

**3 万条真实岗位的实测分布**

| 状态 | 占比 |
|---|---|
| no（明确不 sponsor） | 3.45 % |
| yes（明确或强推断） | 0.69 % |
| **未注明** | **95.9 %** |

结论必须直白：**大多数岗位根本不写 sponsor 与否**，卡片的常态就该是"未注明"，
不能为了填满而猜。夹具测试 24 条全过（含 above 三条生产回归），冲突 0。

**卡片数据层已落地并有测试**

`src/lib/job-card.ts`：纯函数，无浏览器依赖，`buildJobCardModel(job)` 输出卡片契约。
57 项运行时检查全过（`ALL PASSED`），覆盖实测脏值：

- `employment_type` 97.9 % 可用简单规则归一（全职/兼职/合同/实习），但混着
  `"Remote Work Available: No"`、`"Job Descr"` 这类 UI 标签垃圾，已按长度/冒号过滤。
  `FULL_TIME` 带下划线的变体也覆盖（第一版漏了，测试抓到）。
- **`salary_range` 混着时薪与年薪**：`$22.00 - $27.50` 与 `USD $119,800 - $234,700 per year`
  同字段共存。不区分会把时薪渲染成天价年薪，已按显式单位 + 数值量级双重判定，
  并统一带单位输出（`$120k–235k/年`、`$22–27.5/时`）。
- 时效优先 `posted_at`（官方，90.7 % 覆盖），缺失退回 `first_seen_at`。
- 缺字段一律返回 null，**卡片宁可少一枚徽章，也不猜一枚错的**。

### 2026-12-02 14:20 · 结构化回填：把"结构为空"从 14.9% 压到 2.3%，并改成持续运行

按你最早的第二诉求（结构化要清楚）去核对生产库，先纠正了我自己两个错误假设：
结构不是 `responsibilities/requirements/skills` 平铺，而是
`{sections:{responsibilities,requirements,preferred,physical,benefits}, facets, item_count, section_count}`；
`jobs_v3.id` 是 **integer** 不是 uuid（我第一版暂存表写成 uuid，会静默写不进去）。

**量出来的两个问题**

1. 覆盖率 100% 是假象：**91,968 行（14.9%）结构完全为空**。其中 **85,278 行（92.7 %）
   是因为源数据本身没有 description**——那是 listing-only 岗位，空是正确行为。
   真正该修的是"有正文却解析为空"的 **6,983 行**。
2. 空结构在**最重要的档位最严重**：S 档 46.1%、A 档 41.2%、B 档 4.8%、C 档 11.8%。
   原因是 S/A 的大板走列表模式，大量岗位从来没抓过正文。

顺带把"信息杂"量化了（抽样 4 万条，全表 1,430 万条扫描会超时）：
投递说明混进要求 **1.07%**、福利/文化混进要求 **1.72%**、同一岗位内重复 **0**。
比我最初看到的那个极端样本好得多——那个样本是长尾个案，不是系统性问题。

**做的事**

- 用站点仓库里的确定性解析器 `scripts/jobs/structured_requirements.py`（纯 Python、
  无网络、无模型）回填，走 `COPY ... FROM STDIN (format csv)` → 暂存表 → UPDATE，
  完全避开 SQL 字面量转义；回填前把受影响的 6,983 行整行备份到
  `jobs_v3_req_backup_20261202`（可整表回滚）。
- 两轮共写入 **5,483 行**，结构化非空 **527,021 → 532,504**。
- 解析器对这类正文的回收率约 **75%**（400 行样本里 301 行能解析出条目）。

**为什么改成定时任务**：第一轮跑完候选池不是变小而是从 6,983 涨到 7,079——因为采集
在持续把新正文同步进来，而**结构生成没有跟着自动跑**。这是流水线缺口，不是一次性历史债。
已装 cron（每 15 分钟、单次上限 1,200 行）持续消化：
`*/15 * * * * cd /opt/liorvix/scripts/jobs && python3 backfill_structured.py --batch 400 --max 1200`

**结果**

| 档位 | 回填前 | 回填后 |
|---|---|---|
| S | 53.9 % | **55.7 %** |
| A | 58.8 % | **59.9 %** |
| B | 96.0 % | 96.0 % |
| C | 88.7 % | **88.7 %** |
| 有正文却解析为空 | 6,983 | **约 3,500 且由 cron 持续消化** |

**S/A 剩下的 40% 是抓取问题、不是解析问题**：S 档 40,019 / A 档 24,339 个岗位
连 description 都没有。要让 S/A 的结构化覆盖上去，得在采集侧给这些 listing-only
岗位补抓正文——这是下一件事，比继续调解析器有价值得多。

### 2026-12-02 11:35 · 档位定稿：四档全部提速，需求只涨 2.8%

修掉 5 分钟锁停摆后重测"间隔收紧"。这次数据干净，结论和上次被污染的那次相反。

**两次对比**

| 方案 | 需求 | 吞吐 | S | A | B | C | 判定 |
|---|---|---|---|---|---|---|---|
| 全档 ×0.90 | 328.4 | 274.7 | 4.45 | 5.90 | 13.67 | **29.55** | C 变差，回滚 |
| 只 S/A 提速 | 303.7 | 291.9 | **4.38** | **6.39** | **13.00** | **23.40** | 四档全好 |
| 基线 | 295.5 | 317.7 | 4.78 | 7.55 | 13.79 | 28.69 | — |

全档收紧时 tick 耗时 p90 47 秒、max 52.2 秒，正顶着 52 秒预算——容量到底了，
但把增量摊给长尾（B+C 占需求 68 %）是分配错误。改为只给 S/A 提速后，
**四档 p95 全部变好**（S −8 %、A −15 %、B −6 %、C −18 %），需求只从 295.5
涨到 303.7（+2.8 %），15 分钟 0 失败 / 0 废置 / 0 限流，`over5 = 0`。

**定稿**：S 243 s / A 378 s / B 840 s / C 1,740 s。不再往上加——真实天花板是
一拍的 `limit=400`，继续推只会把 tick 推过预算，换来"丢拍"而不是"更快"。

**顺手堵掉一个静默倒退的坑**：`app/bulk_boards.py` 的 `TIER_INTERVAL` 原本是
600/900/1800/3600 秒，它不只给新板子用，**重新导入板单时会把已有板子的间隔一起
覆盖回旧值**——也就是某天重跑一次导入，5,080 块板会整体慢 2.5–3.7 倍且无任何报错。
已改成 243/378/840/1740 并在镜像内验证，以后调档位要两边一起改（已写进 README）。

### 2026-12-02 10:45 · 一拍锁 TTL 5 分钟 → 90 秒；间隔收紧试验回滚

**事故**：容器在 10:09:24 和 10:14:49 各被重建一次（重建本身是 5 秒级事件），
但每拍用的 `bulk:scheduler` 锁 TTL 是 **5 分钟**。被杀的那一拍不会释放锁，
于是后续 5 分钟每一拍都返回 `already_running`，整队完全停摆。两次事件合计
造成约 10 分钟空转，留下 1,574 块板逾期、C 档 p95 从 28 分钟涨到 48 分钟、
96 块板超过自身间隔 2 倍。**5 秒的事件 → 5 分钟的伤害，放大 60 倍。**

修复：锁 TTL 改成 `max(60, TICK_BUDGET_SECONDS + 38)`（默认 90 秒），
最坏情况从丢 5 拍压到丢 1 拍。上线即借容器重建验证：重建后 `already_running = 0`。

**追查过程值得记**：一开始怀疑有看门狗周期性拉起容器，查了 cron、systemd timer、
1Panel 计划任务、挂 docker socket 的容器都没有；改用 `docker events` 静默观察 10 分钟，
**零重建事件**，才确定没有周期性重建源，时间点与我自己的 compose 调用重合。
先量"是否还在发生"，再追"是谁"——否则会在错误方向查很久。

**同期的间隔收紧试验（+10% 需求）已回滚**：实测 249 板/分、C 档 p95 48 分钟、
96 块板超 2 倍间隔。**但这次测量是无效的**——5 分钟锁停摆吃掉 20 分钟窗口的 25%，
328 × 0.75 ≈ 246，正好等于实测 249。所以"容量不够"不成立；只是修好锁之后
也没有必要再收紧（见下）。

**稳态实测（修复后）**

| 指标 | 数值 |
|---|---|
| 吞吐 | **322 板/分**（需求 295） |
| 304 占比 | **98.8 %** |
| 8 分钟内失败 / 废置 / 限流 | **0 / 0 / 0** |
| 新鲜度 p95 | S **4.31** / A **5.29** / B **14.34** / C **21.21**（目标 5/7.5/15/30） |
| `over5` / 超 2 倍间隔 / 失败≥2 的板 | 0 / 0 / 0 |
| `spacex` / `andurilindustries` | 4 分钟前 / 3 分钟前，失败 0 |

当前真实天花板是一拍的 `limit=400`，需求 295 只在它下面，再收紧 10 % 不值得。

### 2026-12-02 09:50 · 指标可信化：真实失败率 0.03%，先前被"被杀轮询"虚高十倍

上一轮修掉长尾后，剩下的问题是**指标本身不可信**：worker 回收进程时被杀的轮询
一律写成 `status='failed'`，和厂商真故障混在一起。实测差异是十到二十倍。

**改动**

- `janitor.py`：僵死 `running` 行改判为 **`abandoned`**（新终态），错误文案改成
  `abandoned: worker recycled mid-poll`，不再计入失败
- 一次性归正历史数据：`status='failed' and error like 'janitor:%' or 'aborted:%'`
  → `status='abandoned'`，共 **2,153 行**
- 核对无其它消费方：`board_poll_runs.status` 只有 `app/models.py` 定义与 janitor 读写，
  站点侧不读这张表

**效果（6 小时窗口）**

| 小时 | 轮询 | abandoned | 真实失败 |
|---|---|---|---|
| 21:00 | 3,647 | 0.90 % | 0.055 % |
| 22:00 | 14,982 | 0.65 % | 0.040 % |
| 23:00 | 16,689 | 0.46 % | 0.024 % |
| 00:00 | 16,797 | 0.25 % | 0.054 % |
| 01:00 | 12,936 | **0.14 %** | 0.039 % |

**真实失败率 = 0.024 % – 0.055 %**（此前显示 0.5 % – 1.1 %）。真实失败构成：
ReadTimeout 34、Bad Gateway 6、404 2、500 1、以及我做并发探针造成的 IntegrityError 1。
ReadTimeout 集中在 `andurilindustries`(11) / `spacex`(6) / `bayada`(3) 这三块本身很慢的板，
120 秒也偶尔不够，但它们能在两次超时之间成功，新鲜度没被拖垮。

**其它健康信号**：超过自身轮询间隔 2 倍仍未更新的板 = **0 块**；`consecutive_failures >= 2`
的板 = 0 块（不会有板被动暂停）；吞吐回到 287 板/分钟；`over5 = 1`。

### 2026-12-02 09:45 · 重板长尾修复：最差新鲜度 618 分钟 → 8 分钟

一夜运行后核对，发现两件事：好消息是 304 占比升到 90.3 %、四档 p95 全达标；
坏消息是 `greenhouse/spacex` 已经 **619 分钟没更新**，且每夜约 2,000 条轮询（1 %）
被废弃。

**查实是两个独立缺陷叠加**

1. 超时太紧：`get_json()` 用交互式的 30 s，而 `spacex` 的列表接口 3.07 MB 要
   **28.4 秒**（108 KB/s，这块板就是慢）。卡在边缘的结果是每次都超时，
   进"超时 → 退避 → 再超时"死循环，永远更新不了。
2. tick 杀长尾：worker 是 `--max-tasks-per-child=1`，一拍 45 s 预算结束就回收进程，
   还在跑的轮询全被杀，行留在 `running`。被杀的正是最慢那批板
   （spacex 131、anduril 93、databricks 42、jobgether 37、cloudflare 22…）。

**改动**：`get_json()` 超时改为可从条件状态读取（默认仍 30 s，站点侧不受影响）；
`bulk_poll.py` 新增 `BULK_HTTP_TIMEOUT=120` 写进轮询状态；`docker-compose.yml`
**只把 bulk worker** 的 `--max-tasks-per-child` 改成 8（通用 worker 保持 1）。

**效果**

| 指标 | 修前 | 修后 |
|---|---|---|
| `spacex` | 0 成功 / 140 失败，停滞 619 分钟 | 3,265 岗 / 86.4 s / 失败 0 |
| `andurilindustries` | 112 失败，停滞 368 分钟 | 2,623 岗 / 54.6 s / 失败 0 |
| 全库最差新鲜度 | 618 分钟 | **8 分钟** |
| 被杀的废弃轮询 | 0.46 % | 0.16 % 且继续降 |
| 304 占比 | 90.3 % | **98.5 %** |
| 积压 | — | `over5 = 0`，一拍 277 全成功 0 失败 |

**一个值得记的误判**：我最初用 `docker compose run` 直接调 `poll_ats_board()` 验证
spacex，得到 `uq_company_external_job` 唯一键冲突，一度以为是数据 bug。实际是那条
路径**不拿 per-board Redis 锁**，和舰队的同板轮询并发写。事后核对：payload 内
3,265 个 id 无重复，库里那些行正是 29 秒前舰队轮询写进去的。教训有两条——
单板验证要走 `_poll_locked`（或先把 `next_poll_at` 推远）；`docker compose run`
要加 `-T`，否则 TTY 会让输出抓不到（这个坑犯了两次）。

### 2026-12-01 17:45 · 0.2 条件请求上线：304 占 75.7%，拉取带宽降约四分之三

计划里收益最大的一项落地了。关键点是**连接器的 fetch 体一行没动**：在 `get_json`
层加条件请求，用 ContextVar 传 per-thread 状态（连接器是模块级单例、被 12 个线程共享，
放实例属性会串行串板）。

**做法**

- `connectors.py`：新增 `NotModified` 异常 + `_CONDITIONAL` ContextVar +
  `set/reset_conditional_get`；`get_json` 在有状态时带 `If-None-Match`，收到 304 抛
  `NotModified`，收到 200 记录新 etag
- `bulk_poll.py`：只有 `ETAG_VENDORS = {greenhouse, lever, ashby}` 才开启；etag 存
  Redis `bulk:etag:{board_id}:{mode}`（TTL 7 天，不改表）；抓到 `NotModified` 时
  `raw_jobs=[]` + `skip_upsert=True`
- 304 分支只做三件事：刷新 `last_ok_at` / `next_poll_at`（带抖动）/ 保留
  `posting_count`，**不动**岗位行（与原有签名跳过路径语义一致）
- 保险丝：`ETAG_FORCE_FULL_EVERY=20`，每 20 次轮询忽略缓存走一次完整 GET。厂商要是
  哪天给了错的 etag，最多静默几小时，而不是永久不更新

**实测（上线 50 分钟后）**

| 指标 | 值 |
|---|---|
| 304 命中率（20 分钟窗口） | **75.7 %**（验收线 >70 %） |
| 200 完整拉取 | 23.7 % |
| etag 覆盖 | **5,081 / 5,081** 块活跃板 |
| 304 平均耗时 | 603 ms；200 平均 845 ms |
| 吞吐 | 275.9 board/min，`429 = 0`，失败 1/3,870 |
| 20 分钟内真有变更并写入的板 | 43 块（23 新增 / 13 变更岗位） |
| p95 新鲜度 | S 4.6 / A 7.4 / B 13.7 / C 28.4（全部达标） |

按此前量出的 ~8.6 GB/小时基线估算，带宽降到约 **2.1 GB/小时（≈50 GB/天）**，
即约 **-75 %**。样本里那几块 34–54 MB 的巨板（jobgether / spacex / tsmg）只要内容
不变，现在就只花一次 304。

**冷启动副作用（已解释清楚，不是缺陷）**：上线瞬间 5,081 块板都没有 etag，第一轮
全部走完整 GET，等于几分钟内把 ~2.6 GB 全量拉一遍，网络被打满 → 28 个大板轮询
超过 30 秒被杀，留下 28 条 `running` 僵死行。全部集中在 08:45–08:55 那 10 分钟，
人工清理后：当前在跑的轮询最新 7 秒、最长 34 秒、`>60s = 0`，不再复现。
以后再改这类"全量首拉"的逻辑，要预判这一次突发。

---

### 2026-12-01 17:15 · 结构化 UI 发布生产（Phase 2 ⑥ 完成）

**执行**：`deploy/release-structured-ui.py --go`，备份 `/var/backups/liorvix-ui-20261201-171447`，
上传 4 个文件 → `pnpm build`（next + tsup，tsup 99 ms）→ 重启 → 3 秒恢复健康。
`dist/server.js` 465,506 B @17:15:35。

**验收时发现原来的验收方式是错的**，值得记下来：

- `/jobs/<id>` 是**纯客户端渲染**（`useParams()` + `apiFetch('/api/jobs/<id>')`），
  服务端 HTML 只有 `Liorvix` 外壳。我一开始对所有 id `curl | grep`，6 个不同 id
  都返回**完全相同**的 12,336 字节、且查不到任何区段标记——差点误判成发布失败
- 正确验收要走三层：① 生产库确有数据；② 数据链路把列带到前端；③ 组件用**真实
  payload** 渲染出内容

**三层验收结果**

1. 数据：`jobs_v3` 607,012 行中 606,998 已结构化（余 14 个待增量 cron）
2. 链路：`/api/jobs/[id]` 用 `select('*')`，`sanitizeJobContent` 只重写
   `description/overview/responsibilities/requirements/nice_to_have` 五个字段，
   `requirements_structured` 原样透传；页面第 841 行
   `<JobRequirementsStructured structured={job.requirements_structured} />`
3. 渲染：把生产库 job 613194 的真实 JSON 拉下来，本地用
   `scripts/render-structured-check.tsx` SSR 渲染，得到
   `Experience 6+ yrs / Education Bachelor's · Finance, Business, or a related discipline /
   Skills excel · scala / Requirements 14 items`（14 条要求逐条展开）
4. 产物：`jobDetail.structuredNote` 出现在 `.next/static` 的两个 chunk 中，服务健康

同时修正了发布脚本的第 6 步验收（原来那条 curl+grep 是无效检查），并记录
"客户端渲染页面不能用 SSR HTML 做验收"。

### 2026-12-01 16:50 · 量出真正的长尾成本：拉取带宽约 200 GB/天，ETag 可降一个数量级

本来只是为 0.2（条件请求）做可行性检查，结果量出了比"写入慢"大得多的成本。

**单板拉取实测（2026-12-01 16:45）**

| 板 | 响应体 | 岗位数 | 每岗位 | 耗时 |
|---|---|---|---|---|
| `lever/jobgether` | **54.3 MB** | 3,922 | 13.9 KB | 5.9 s |
| `greenhouse/spacex` | 37.0 MB | 3,219 | 11.5 KB | 2.5 s |
| `lever/tsmg` | 34.9 MB | 4,502 | 7.7 KB | 4.9 s |
| `ashby/openai` | 14.4 MB | 1,500 | 9.6 KB | 1.1 s |
| `greenhouse/airbnb` | 2.7 MB | 1,200 | 2.3 KB | 0.4 s |

**推算**：全库 28.7 万岗位、按约 9 KB/岗位 → 一轮全扫 ≈ **2.6 GB**；实测 282 板/分钟 ÷ 5,081 板 ≈ 3.3 轮/小时 → **≈ 8.6 GB/小时、约 200 GB/天（≈ 6 TB/月）**。

**这解释了之前的困惑**：`lever/jobgether` 那次 63.7 秒的"长尾"，主要不是数据库，是 **54 MB 下载 + 解析**。0.4 把写入压到 2.2 ms/岗位之后，带宽就是下一个（也是更大的）瓶颈。

**ETag 实测可用**：

- `greenhouse/airbnb` 回放 `If-None-Match` → **304，0 字节**
- `ashby/openai` 回放 → **304，0 字节**
- `lever` 第一次测用了已下线的 token（`jobmgmt`）返回 404，需要用活板重测，否则可能误判为"不支持"

**结论**：0.2 从"边际收益下降"改判为**下一优先级**。方案不需要改表——etag 存 Redis（丢掉只意味着多一次全量 GET），304 时直接跳过签名计算与写入，只更新 `last_ok_at` / `next_poll_at`。预期：带宽降约 95%（只有真变化的板传 body），大板耗时归零，并可在此基础上继续缩间隔。

### 2026-12-01 16:35 · 0.6 上线：死板巡检自动化 + 遥测保留期（0.5 结论是假问题）

**0.5「修 Lever ?mode=json 404」：假问题，不需要改连接器。** 逐板实测了所有可疑板：

| 板 | 实测 | 结论 |
|---|---|---|
| `greenhouse/C/route06` | 404 | 真死板（公司在 Greenhouse 下线了） |
| `lever/A/globalelitecareers` | 404 | 真死板（已下线） |
| `greenhouse/S/xai` | 404 | 真死板（已下线） |
| `greenhouse/C/internshiplist2000` | **200 + `{"jobs":[],"meta":{"total":0}}`** | **不是死板**，公司暂时没岗位 |
| `greenhouse/B/remotecom` | 200 + 空 | 不是死板 |
| `lever/{daniels-sharpsmart,deputy,shieldai}` | **200 + `[]`** | 不是死板 |

所以连接器 URL 没问题，之前的 404 全是"公司下线"。**如果按原计划去"修 URL"，会把正常空板也误伤。**

**0.6 上线 `janitor.py`**（宿主机脚本，`*/30` 定时，`flock` 防重入，`nice -n 19`），每轮做四件事：

1. 修复僵死的 `running` 行
2. `consecutive_failures >= 2` 的板做**实时 HTTP 探测**，当场 404/410 才下线（不凭历史错误字符串）
3. 所有 `disabled` 板重新探测，200 且有岗位就**自动复活**（下线因此是安全的、可逆的）
4. 遥测保留期：`board_poll_runs` 14 天、`crawl_runs` 30 天，5,000 行一批删

**首次运行**：`greenhouse/C/route06` 下线（active 5,082 → 5,081）；`crawl_runs` 85,525 → 35,050 行；修复 16 行僵死记录。
**定时验证**：08:30:01 UTC（16:30 本地）准点触发，日志 `/var/log/jobs-janitor.log`。

**顺带查清了一个隐藏副作用**：`--max-tasks-per-child=1` 让 Celery 在每个 tick 结束后立刻回收 child，会把仍在跑的长尾线程一起杀掉，留下 `running` 僵死行。实测 2 小时约 21 条 / 约 34,000 次轮询 = **0.06%**。
结论是**不改 worker 参数**：为了等长尾把 tick 撑住，正是 tick 预算要消灭的问题；靠巡检修行足够。如果这个比例以后变大，再考虑 `--max-tasks-per-child=24`（给长尾 20 分钟收尾余量）。

**上游存储现状**（顺手量了，不是问题但要知道）：`jobs` 719,343 行占 **10 GB**（单行 14 KB，`raw_payload` + 描述文本），`job_lifecycle_events` 1.1 M 行 277 MB，`board_poll_runs` 542 K 行 124 MB。宿主磁盘 197 G / 已用 29%，**没有磁盘压力**。

### 2026-12-01 16:05 · 0.4 写入路径优化：单板全量写 31.1 s → 11.1 s

**背景**：四档 SLA 达标后，唯一还超过 60 秒节拍的就是"大板全量刷新"。先做 profiling 再动手，避免瞎猜。

**profiling 发现（5,058 岗位的 `greenhouse/svetness`，强制签名过期触发全量写）**

- 第一次测出来这块板只要 **0.52 秒**——因为内容签名没变，整批写入被跳过（0.7 的跳过逻辑在生效）。所以 89.7 秒那种长板只在"内容真变了"或"12 小时信任窗口到期"时才出现，是低频但真实的长尾。
- 强制签名过期后再测：**31.11 秒 / 5,058 岗位 = 6.2 ms/岗位**。吃到的时间分布：
  - `upsert_job` 里 **10,116 次 `session.scalar`（= 2 次查询/岗位）占 18.6 s，60 %**
  - 惰性加载 N+1（`_load_for_path` / `_load_via_parent`）9.4 s
  - 真正的 psycopg 等待只有 4.4 s
  - `_merge_structured_fields` / `extract_structured_fields` 5.3 s（纯 CPU，1 ms/岗位）

**改动**（两处，均带安全回落）

1. `bulk_poll.py` 新增 `ExistingJobIndex`：一个板只查一次 `select Job where source_key = vendor:token`，建 `url_hash` 与 `(company_id, external_job_id)` 两个字典。
2. `services.upsert_job` 新增可选参数 `known`：先查索引，**未命中仍然执行原来的两条查询**——保证"已存在于其他 source_key 下的岗位"照样被找到，绝不产生重复。

**实测**

| | 改前 | 改后 |
|---|---|---|
| 单板全量写（5,058 岗位） | 31.11 s / 6.2 ms per job | **11.06 s / 2.2 ms per job** |
| 线上最大轮询耗时 | 89.7 s | **31.1 s** |
| 线上 >60 s 轮询（10 分钟窗口） | 9 次/小时量级 | **0** |
| avg / p95 轮询耗时 | — / 1,809 ms | 634 ms / 1,630 ms |

**正确性验证**（必须做，写路径不能只看快）

- 结果一致：`seen 5058 / new 0 / changed 0 / missing 0`，与改前完全相同
- **无重复**：该板岗位数改前后都是 5,058；全库 `(company_id, external_job_id)` 重复组 = **0**
- **新建路径仍通**：部署后 10 分钟内 `jobs_new = 48`、`jobs_changed = 2`，说明索引未命中的回落逻辑正常
- 线上：吞吐 282.7 board/min、429 = 0、failed 1/2,832（0.04 %）

**剩余热点**：`_merge_structured_fields` 现在占 11 s 里的 5 s（45 %），是纯 CPU 的结构化字段提取。要再快可以按内容哈希缓存提取结果，但收益已从"长尾"降为"平均耗时"，优先级低于把结构化 UI 发布出去。

**留档**：`deploy/collector/` 同步更新；服务器备份 `services.py.bak-r8-index-20261201-155532`、`bulk_poll.py.bak-r8-index-20261201-155532`。

### 2026-12-01 15:46 · 采集调度三修：四档 p95 首次全部进入 SLA

**结果**：四档 p95 新鲜度第一次全部达标——**S 4.3 / A 7.2 / B 14.1 / C 28.2 分钟**（目标 5 / 7.5 / 15 / 30）。吞吐 **277.0 board/min**（需求 295.9），`429 = 0`、`5xx = 0`、HTTP 200 = 99.7%，队列 `due_now 130 / over5 0 / over15 0`。

**起点实测（14:41，本轮开始前）**：S p95 5.7 / A 7.8 / B 14.7 / C 28.7，吞吐 258.9，队列 `due_now 158 / over5 5 / over15 5`。CPU 8%、内存充足、锁泄漏 0——不是算力问题。

**修的三件事（每一项都有实测证据）**

1. **tick 不再等长尾**。`greenhouse/spacex` 单板轮询 **89.7 秒**（3,219 个岗位），超过 60 秒节拍；一小时 9 次超 60 秒。超时的那一拍结束时下一拍已到，拿到全局锁返回 `already_running`，整拍作废（约 15% 节拍）。改为到 45 秒预算就返回、长尾在自己线程里跑完，per-board 锁保证下一拍跳过而不是重复轮询。实测改后 10 分钟内 `already_running` 归零。
2. **打断同步节拍惊群**。每个板 `next_poll_at = now + 固定间隔`，同一拍被轮询的板下一拍又同时到期。实测 C 档每分钟到期峰值 **322**，平均只有 **97**——单拍吃不下，落下的整档延迟。改为间隔加 ±8% 抖动，并对存量做一次性摊平。实测每分钟到期曲线从 95/279/322/295 变成 205–334 的平稳序列，积压 435→130。
3. **间隔必须小于 SLA**。S 档间隔 300 秒 = 5 分钟，而 p95 至少 ≈ 间隔，所以"p95 ≤ 5 分钟"在数学上不可能。按 `间隔 ≈ 目标 / 1.08` 下调：S 300→270、A 450→420、B 900→840、C 1800→1740，需求 278.7→295.9 板/分钟。吞吐从 267.6 升到 277.0，429 仍为 0。

**同时做的数据质量清理**：4 个确认 404 的死板置为 `disabled`（`lever/globalelitecareers`、`greenhouse/herewithgmbh`、`ashby/cygnify`、`greenhouse/xai`）。S 档最差新鲜度随即从 335 分钟降到 5.2 分钟——这也解释了历史指标里"最差 214 分钟"的来源。

**过程中踩到的坑**

- 改完第一次量到 C 档 p95 43.5（比改前更差），一度以为回退。原因是**摊平的瞬态**：C 档间隔 29 分钟，被重排到区间后段的板在跑满一个周期前，`last_ok_at` 仍是旧值。等满一个完整周期后 C 回落到 28.2。**教训：改调度后必须等最长的那个间隔跑满一轮再判定。**
- 上游代码烘在镜像里，改完必须重建+重启并**清 `bulk:scheduler` 和 `bulk:board:*` 残留锁**，否则每一拍都 `already_running`。

**留档**：上游参考副本与回滚步骤写入 `deploy/collector/README.md`；服务器上备份为 `bulk_poll.py.bak-r6-tickbudget-20261201-144524`、`bulk_poll.py.bak-r7-jitter-20261201-150838`；配套 SQL 也在该文档中。

**下一步**：0.4 批量写（把 `spacex` 这类长板从 89.7 秒压到几秒），它是继续缩间隔的前置条件；之后才是发布结构化 UI。

### 2026-12-01 14:40 · Phase 2 全量落地：60 万岗位结构化 100% 覆盖 + 详情页展示层完成

**结果**
- 结构化覆盖率：`requirements_structured` 全量 **100.0%**（606,582 / 606,630，余下 48 条为刚插入的新岗，等下一轮 cron）；可浏览岗位 485,408 全部覆盖。
- 质量（可浏览岗位）：≥3 条 81.5%（其余 18% 是 `is_list_only` 无正文岗位）、有 requirements 396,482、responsibilities 259,716、preferred 147,640、benefits 156,163、skills facet 298,751、平均 32.5 条。
- 对照上线前 400 条抽样：requirements 78.2% 一条都切不出、responsibilities 0% 被拆条 → 现在 0 标题残留、条目 >300 字符仅 1.7%。

**本轮修掉的 3 个真缺陷**
1. 上游把项目符号 `•` 转码成 `?`：影响 4,766 条要求 + 33,640 条描述。条目全粘成一行且整段被丢弃。修法：空格包围的 `?` 归一化为 `-`；并让**条目来源**参与残句判断——显式符号切出的条目不再按"小写开头"丢弃。
2. 源站正文已损坏的多语言岗位切出满屏 `??????`：新增 `_is_garbage()`（`?` 占比 >25% 或纯标点即不可用），存空、前端回退原文。
3. 回填在 348,000 行处整批退出：**不是崩溃、不是 OOM，是与站点 feed 同步的行锁死锁**（`deadlock detected`，40P01）。驱动加死锁/序列化失败退避重试 6 次，批次 2,000→500 缩短锁窗口，续跑 136,046 行完成。

**新增运维面**
- `crontab`（ubuntu）每 10 分钟增量结构化新岗位：`flock -n` 防重入、`nice -n 19` 不抢资源、日志 `/tmp/struct-p2/cron.log`。新岗入库到结构化 ≤10 分钟。
- 手工全量重跑命令：`flock -n /tmp/struct-p2/run.lock nice -n 19 python3 /tmp/struct-p2/backfill_local.py --where "..."`（`--where` 已是完整条件，不再与"待处理为空"AND）。

**展示层（第 4 步代码完成，待发布）**
- 新增 `src/lib/job-requirements-structure.ts`、`src/components/job-requirements-structured.tsx`；详情页按 `hasStructuredSections` 切换，旧渲染路径完整保留作回退。
- 详情接口零改动（`.select('*')` 自动带出新列）；列表接口显式列名单故意不含该列。
- 三语种新增 9 个 key；`ts-check` 通过、`check:i18n` 三语种齐全。
- 新增 `pnpm run test:requirements-structure`：用 25 条生产真实 payload 断言区块顺序/无空区块/无标题残留/条目计数不超存储值，含 null、空对象、类型错误、旧格式边界。

**未做/待办**
- 展示层尚未发布到生产（该机另一个工作流在用站点，需要重建并重启 `liorvix`，本轮不动）。
- `docs/job-requirements-structuring.md` 已按实测数据更新（新增 3b 实测节、展示层节、状态列）。

### 2026-12-01 13:05 · Phase 2 起步：岗位要求解析器原型（400 条真实样本验收通过）

采集侧已达标（各档 p95 新鲜度 S 5.9 / A 9.8 / B 19.9 / C 36.7 分钟、`over5min = 0`、8 worker 只用 32.8%），按计划转入用户点名的第二件事：**岗位要求结构化**。

**先把"又杂又乱"量化清楚**（生产库随机抽 400 条活跃岗位）：

| 问题 | 实测 |
|---|---|
| `requirements` 不是条目化文本 | **78.2% 零项目符号**、21.5% 仅 1 条、0.2% 有 3 条以上 |
| 原始换行在入库时被压平 | 条目拼成 `" - 条目1 - 条目2 …"` 一条长串，最长"单条"超 4,000 字符 |
| 章节标题混进正文 | `Desirable / nice to have`、`WHAT WE CAN OFFER YOU`、`Physical Requirements` 粘在条目头尾 |
| `responsibilities` | 抽样中 **0%** 条目化 |
| 已有结构化字段覆盖 | salary 18.8% / experience 69.0% / employment_type 45.8% / workplace_type 51.2% / nice_to_have 6.8% |

关键判断：`description` 里**章节标题是完整保留的**（responsibilities 41、qualifications 33、preferred qualifications 25、about the role 22…）。原料够，缺的是解析——所以这件事不需要改采集器，也不受"两台机器怎么分"影响。

**产出**：`scripts/jobs/structured_requirements.py`（纯规则、无 LLM、无网络、确定性）+ 自测 `scripts/jobs/test_structured_requirements.py`，设计文档 `docs/job-requirements-structuring.md`。

**验收结果（400 条真实样本）**

| 指标 | 结果 |
|---|---|
| 切出 ≥3 条要求 | **100%** |
| 切出 ≥6 条要求 | **96.8%** |
| 完全无条目 | **0%** |
| 识别 requirements / responsibilities / preferred 章节 | 99.8% / 51.2% / 34.8% |
| ≥2 个章节（可多区块展示） | 73.8% |
| 平均要求条数 / 职责条数 | 13.1 / 6.0 |
| 技能 / 年限 / 学历字段覆盖 | 73.8% / ~49% / ~40% |
| 解析速度 | **2.78 ms/岗位** → 全量 606,233 行约 **28 分钟** |

**验收中真实踩到并修掉的 6 个缺陷**（都已进自测）：

1. 标题残留：`...meet deadlines Desirable / nice to have` 把标题留在条目尾部
2. 散文误判标题：`in line with manufacturer requirements` 被当章节头截断
3. ALL-CAPS 标题未识别：`WHAT WE CAN OFFER YOU` 变成一条"要求"
4. 长句粘连：`10+ years product management ... 10+ years of experience ...` 两条合并
5. 跨来源重复：同一条目在 `requirements` 字段和 `description` 里各出现一次
6. 归属被抢：上游 `requirements` 字段实际包含整篇描述，去重时把所有 responsibilities/preferred 条目都抢走了 → 改为**按证据强度择优**（显式标题 > 字段名 > 无标注描述）

另外自测还抓到一个真实误杀：`5+ years of Python` 只有 19 字符，被最短长度 20 的阈值丢掉，连带技能字段一起丢。

**输出契约**（前端与写库共用）：`sections`（responsibilities/requirements/preferred/physical/benefits 五个字符串数组）+ `facets`（年限区间、学历层次+专业、技能、证书、工作许可、语言、体力要求）。

**存储选型**：`jobs_v3` 加三列 `requirements_structured jsonb` / `requirements_structured_at timestamptz` / `requirements_parser_version text`，不建子表——展示永远是"一个岗位的全部区块"，60 万行表加子表只会让详情页变一对多 join 扇出；将来要按技能筛选，直接给 `(facets->'skills')` 建 GIN 索引即可。

**下一步**：加列 → 小批回填 2,000 条（S 档优先）验收 → 全量回填（幂等、可中断）→ 详情页改成区块卡片 + facet chips。

**安全边界**：只读已有文本、只写新列、不改原文、不动上下架状态、不碰采集链路，随时可整体置空重跑。

### 2026-12-01 12:45 · 容量四连修：锁泄漏 + tick 上限 + 厂商间隔 + 缩短周期，各档 p95 新鲜度降 3–5 倍

用户要的是"更新快、更新及时"。上一轮已经把"无变更也全量重算"修掉（0.7 内容签名跳过），本轮继续压容量，过程中挖到一个**真正的大 bug**。

**① Redis 锁泄漏（最大发现，直接浪费约一半节拍槽位）**

现象：每 tick 的返回字典里 `skipped` 高达 19–146（limit 200），而 Redis 里堆着 **1,788 个 `bulk:board:*` 锁**、同时在跑的轮询只有 1 个。TTL 在 0–900 s 均匀分布——说明**每个被调度的 board 都漏了一把锁，一直挂到 15 分钟 TTL 过期**。

根因：`redis.lock(...)` 默认 `thread_local=True`，锁 token 存在线程本地。代码在**调度主线程** `acquire`，却在 `ThreadPoolExecutor` 的**工作线程**里 `release` → `LockNotOwnedError` → 被 `except Exception: pass` 吞掉 → 锁永不释放。

修法：`redis.lock(..., timeout=5*60, thread_local=False)`，顺带把 TTL 从 15 分钟收紧到 5 分钟。
效果：`skipped` **19–146 → 0**，锁数量 1,788 → **4–6**。

> 这个 bug 之前被误判成"厂商响应慢"和"并发上不去"，实际是每 tick 有 10–70% 的槽位被自己的残留锁吃掉了。

**② 每 tick 上限 200 → 400**

`due` 每 tick 都恰好卡在 200，而需求是 232/min。由于 beat 每 60 s 一次，吞吐硬上限 = `limit × 每分钟 tick 数` = **200/min**，无论单板多快都追不上 232。改 `tasks.py` 的 `poll_ats_boards(limit=200)` 为 400。之后 `due`/`scheduled` 稳定在 400/400。

**③ VENDOR_SPACING 减半（greenhouse 0.2→0.1、ashby 0.5→0.25、lever 1.0→0.5）**

调度器是"串行提交 + 按厂商起始间隔 sleep"，所以 tick 时长 ≥ 最慢厂商的最后一个槽位。limit=400 时 lever 的偏移就要 **~71 s**，直接把 tick 拖过 60 s，浪费约 44 % 的节拍。

减半依据（都是实测，不是估）：持续 240 board/min 时 HTTP 200 占 **99.8 %**、各窗口 **429 = 0**，实际速率约为 spacing 允许值的 20–30 %。减半后节拍浪费从 11/25 降到 **4/20**。

**④ 轮询周期两档下调（纯 SQL，无需重建）**

| 档位 | 原间隔 | 现间隔 | 需求贡献 |
|---|---|---|---|
| S | 600 s | **300 s** | 21.2/min |
| A | 900 s | **450 s** | 46.0/min |
| B | 1800 s | **900 s** | 114.3/min |
| C | 3600 s | **1800 s** | 97.2/min |

合计需求 **139.4 → 278.8 board/min**。中间先试过 ×0.6（232.3/min）确认可控后再到 ×0.5。

**最终实测（2026-12-01 04:42 UTC，稳定运行）**

| 指标 | 2026-11-30 基线 | 现在 |
|---|---|---|
| 各档 p95 新鲜度 | S 37 / A 43 / B 58 / C 最大 5,896 分钟 | **S 5.9 / A 9.8 / B 19.9 / C 36.7 分钟** |
| 各档 avg 新鲜度 | S 16.9 / A 32.6 / B 32.9 / C 44.4 | **S 5.8 / A 5.2 / B 9.5 / C 16.8** |
| 队列 `over5min` / `over15min` | 1,036 / — | **0 / 0** |
| 吞吐 | 69.1 board/min | **250.1 board/min** |
| 8 worker 利用率 | — | 32.8 %（仍有 3 倍余量） |
| 429 / 5xx | — | **0** |
| HTTP 200 占比 | — | 99.86 % |

端到端：本站 `jobs_v3` 的 feed lag **0.2 分钟**（12 秒），上游写入后几乎立刻可见。

**遗留**

- 1 个 greenhouse S board 持续 404（`consecutive_failures=3`），拉高了 S 档 max（12,896 s）。这类死 board 应在连续失败 5 次后自动 pause——现有代码有该逻辑，等它自己触发；后续可加"死 board 巡检"。
- 每次重启 bulk-worker，上一个进程可能留下 `bulk:scheduler` 全局锁（5 分钟 TTL），期间每个 beat 都返回 `already_running`、完全停止采集。**重启后必须执行** `redis-cli del bulk:scheduler`。本轮因为没做这一步白等了 5 分钟（重启后 03:34–03:37 全空转）。

**回滚点**（详见 `tmp/r5-interval-rollback.txt`）

- `bulk_poll.py` 各阶段 md5：`19d975f5` → `2362d14f`（签名跳过）→ `35cf931d`（锁修复）→ `fe865a02`（spacing 减半，当前）
- 备份：`bulk_poll.py.bak-r5-sig` / `.bak-r5-lock` / `.bak-r5-spacing`、`tasks.py.bak-r5-limit`
- 镜像：`global-jobs-bulk-worker:pre-20261130-p01`
- 周期回滚 SQL 在 `tmp/r5-interval-rollback.txt`（含回到原基线与回到 ×0.6 两套）

### 2026-12-01 10:05 · P0.7 上线：内容签名跳过，安静 board 的单板成本 70-120 s -> 0.04-0.7 s

用户的最新要求是"更新快、更新及时"。在动手做双节点分片之前，先把单机真实成本拆开量了一遍，结论推翻了初版判断。

**因果链实测（每一环都有数据，不是推断）**

1. **不是网络。** 用真实 connector 只抓不写：greenhouse 5,058 岗 / 28.19 MB 只要 **1.32 s**，lever 3,161 岗 **5.19 s**。而同一批 board 的记录总耗时是 greenhouse|S|1000+ **70,667 ms**、lever|A|1000+ **118,688 ms**。HTTP 只占约 **2%**。
2. **不是数据库慢。** `pg_stat_activity` 里 17 个会话在 `ClientRead`（库在等客户端）。真正的瓶颈是**每个岗位每轮都被重写一遍**：90 秒内 92 次轮询只看到 14,568 个岗位、new=1/changed=1，却产生 `tup_updated` 17,029 + `tup_inserted` 20,397 + `tup_deleted` 19,276。代码在 `last_snapshot_id`/`source_tier`/`is_list_only` 上无条件赋值，必然触发 UPDATE；虽然它把 `updated_at`/`last_seen_at` 还原了，但行重写照旧。
3. **是重复计算。** 单岗位 CPU 微基准（lever 4,502 岗 / 4,909,347 字符）：`_merge_structured_fields` **3.6 ms/岗**、`resolve_department` **6.7 ms/岗**、`_official_description` 1.0 ms/岗；外加每岗 3 次 SELECT（调用方 1 次 + `upsert_job` 内 2 次），每次还触发 SQLAlchemy autoflush。
4. **大头在少数板。** 60 分钟窗口里 105 次轮询 >20 s（占 2.6%），却吃掉 **34.2%** 的全部 board-秒；最慢单板 173,024 ms。按岗位数：1000+ 档 30 次平均 **83,821 ms**，500-999 档 39,587 ms。

**改法**：整板快照算一次 sha1，与上次相同就整段 per-job 管线不跑。

- 新增两列 `ats_boards.payload_signature text` / `payload_signature_at timestamptz`（裸 SQL 读写，不动 `services.py`/`models.py`）。
- 签名覆盖 `(external_job_id, title, url, location, department, description, payload)`，**排序后**加解析器版本前缀 `v1` 再 sha1 —— 厂商返回顺序变化不会误判；payload 也入签名，因为结构化字段是从 payload 抽的。
- 命中条件：签名相同 **且** 上次签名 < 12 h（兜底强制刷新，保证 `last_seen_at` 新鲜度和 payload-only 变更）。
- 跳过时只更新 `last_ok_at` / `consecutive_failures=0` / `last_error=None` / `posting_count` / `next_poll_at`，不碰任何 jobs 行。
- 开关 `BULK_SKIP_UNCHANGED`（默认 true）；签名读、写各自 try/except，失败只降级为"照常全量"，不会让轮询失败。

**上线前安全性验证（全过才部署）**：同板连续两次抓取签名 **8/8 一致**（含 5,058 岗大板）；顺序反转 8/8 不变；改一个 title 8/8 检出；payload 连续 3 次抓取 **0 处差异**（不会毒化签名）；签名开销常态 **1-7 ms**。直接调用部署后的 `poll_ats_board`：`skipped=True`，实测 **39 / 197 / 202 / 223 / 698 ms**。

**顺带修掉的两个更大问题（都在本轮之前/之中完成）**

- **PG 参数造成并发悬崖**：`shared_buffers` 原为 **128 MB**，对 9,810 MB 的 `jobs` 表（约 7 GB TOAST + 9 个索引）。调到 `shared_buffers=3GB` / `effective_cache_size=8GB` / `random_page_cost=1.1` / `effective_io_concurrency=200` 后，`BULK_POLL_WORKERS=8` 从 **50.7 board/min 升到 104.1**（p50 805 ms）。定档 8 个 worker。
- **空转吃掉四成节拍**：beat 每 60 s，但 tick 中位数 **77.8 s**（8/10 次超 60 s），全局锁拿不到就 `already_running`。45 分钟 14 次 already_running vs 10 次 ok（13 小时口径 24 vs 15），即 **42-62% 节拍被浪费**。这是下面要接着解的。
- **一条被作废的旧结论**：早期"12 workers 反而慢 3.4 倍"是**被污染的数据** —— 当时 Redis 里压着 906-979 个我自己重建容器留下的 `bulk:board:*` 孤儿锁（15 分钟 TTL），200 个 due 里 100 个被误判"已被别人做"。该结论作废。

**部署与回滚**：先 `ALTER TABLE` 加列（对旧代码无害）-> 换 `/opt/global-jobs/app/bulk_poll.py`（md5 `2362d14f...`，旧版备份 `bulk_poll.py.bak-r5-sig` 即 `19d975f5...`）-> `docker compose build bulk-worker && up -d --no-deps`。重建后清了 1,218 个孤儿锁、把 8 条残留 `running` 行改 `failed`。镜像回滚 tag：`global-jobs-bulk-worker:pre-20261130-p01`。

**部署后即时状态**（2026-12-01 02:01 UTC，容器 24 分钟）：签名覆盖 1,594/5,083 板（还在补齐第一轮）；产能 78.9 board/min、平均 4,420 ms；`due_now 1,601 / over10min 1,001`。跳过的规模化收益要等每个 board 跑到**第二轮**才会显现（S=10min/A=15min/B=30min/C=60min），已在后台排了一轮完整周期的测量。

**下一步**：等一轮周期后测跳过率与 p95；若跳过率符合预期（>70%），单机产能足以覆盖全部 5,084 board，Phase 1 的双节点就从"救命"降级为"冗余 + 加速"，可以按用户"避免木桶效应"的诉求重新做分片账。

### 2026-11-30 16:05 · E3 收口：T3 全量 1,837 board 上线，上游在招 +30,411

用户拍板「继续放完」。batch 2、3、4 逐个 dry-run（各 612/612/1 全新公司 + 全新 board，0 重名）后 apply，全部成功。

**上游总计（E3 全程：T2 + T3）**

| 指标 | E3 前 | E3 后 | 变化 |
|---|---|---|---|
| active board | 3,050 | **5,084** | +2,034 |
| 公司 | 3,199 | **5,233** | +2,034 |
| ATS OPEN 在招 | 424,758 | **455,169** | **+30,411** |
| jobs 总量 | 669,208 | 697,199 | +27,991 |

vendor 分布：greenhouse 2,784 / ashby 1,399 / lever 901；tier：S 106 / A 345 / B 1,715 / C 2,918。失败 board 1 个（E3 前既有），10 分钟失败率 0。

**我方（`jobs_v3`）**

| 指标 | E3 前 | 现在 | 变化 |
|---|---|---|---|
| 总行数 | 553,747 | **584,467** | +30,720 |
| active | 432,601 | **463,393** | +30,792 |
| 目标地区可见 | 273,847 | **280,286** | +6,439 |

健康闸门全过：feed 落后上游水位 **0–3 分钟**（停线 15 分钟）、feed 失败 0、磁盘 74 %（13 G 空闲）、`/api/health` 与 `/jobs` 均 200。write 批次里的 `invalid_sync_record: 1` 是逐行回落路径正常兜住（499/500 upsert 成功 + 1 行 fallback），非故障。

值得记的一点：目标地区可见只涨 6,439，而 active 涨 30,792——长尾里大量是巴西（Agibank Vagas）、德国（IONOS DE / Avi Medical）、新西兰（Foodstuffs / KPMG NZ）这类非目标地区公司。它们照常入库、照常参与筛选，只是不进 AI 选岗池（这是既定决策④），符合预期。

### 2026-11-30 15:45 · 上游轮询器：修掉两个真 bug，产能天花板定位到单核

T3 前先提产能（用户批准）。原计划的两个「一行改动」里，`max_workers` 5→12 **实测反而更差**，回滚；但顺带查出两个真 bug，都已修复并从上游镜像重建。

**bug 1：全局锁在重启时变孤儿，最长 30 分钟零轮询。** `bulk:scheduler` 是 `timeout=30*60` 的 Redis 锁，容器在 tick 进行中被重建时锁没有 owner 释放，之后每一 tick 都返回 `already_running`。今天复现两次（14:36、14:58 重建后 `new_polled` 卡在 11 不动）。改为 `timeout=5*60`：正常 tick 只要 100–210s，单板锁已经负责互斥，收短只有好处。

**bug 2：tier 优先级让 C 档永远排不上队，等于没刷新。** 调度是 `order_by(tier 优先级, next_poll_at) limit 200`，S+A+B 每 tick 就吃掉 200 个名额，C 档（1,127 个 board / 约 2,000 帖）**自导入以来从未轮询**。修复前实测：

| tier | board | p50 未刷新时长 | p95 |
|---|---|---|---|
| S | 106 | 12 min | 17 min |
| A | 345 | 4 min | 18 min |
| B | 1,644 | 33 min | 85 min |
| C | 1,127 | **385 min** | **5,823 min（约 4 天）** |

改成单纯 `order_by(next_poll_at)`——tier 仍然决定「多久到期」，但过载时四档一起变慢，而不是低档饿死。修复后（含 T3 batch1，3,859 board）：

| tier | board | p50 | p90 |
|---|---|---|---|
| S | 106 | 35 min | 40 min |
| A | 345 | 27 min | 39 min |
| B | 1,644 | 32 min | 74 min |
| C | 1,152 | **17 min** | 21 min |

C 档从「4 天没动」变成 17 分钟，代价是 S/A 从 12/4 分钟退到 35/27 分钟——这是过载下的公平分配，之前是靠饿死 C 换来的。

**产能天花板（结论）**：不是 ATS 限流，也不是磁盘，是**单核 + GIL**。证据：`max_workers` 5→12 后单板延迟 5s→35s、吞吐反而掉到 34/min，日志里 0 条 429，容器 CPU 108%（4 核机器 load 0.9–1.4 不满）。轮询任务被全局锁限定同一时刻只有一个 celery 进程在跑，Python 线程对 JSON 解析这种 CPU 活没有并行度。真实可用的下一步是把 board 空间分片（`shard/shard`）注册成 N 个 beat 任务、各持独立锁，让 N 个进程吃 N 个核；这是上游代码的结构性改动，未擅自做。

**当前供需**：3,859 board 按 tier 间隔需要 ~128 board/min，实测 **64/min**，全档统一慢约 2 倍。上游文件无版本控制，改动以 `/opt/global-jobs/app/bulk_poll.py.bak-20261130-1445`（原始）等三份 bak 留档。

### 2026-11-30 15:20 · E3 后半段：T3 batch 1（612 个 board）上线

### 2026-11-30 16:02 · 看门狗静默失败 5 小时（C6 遗留），已重写并修好告警

**发现经过**：清理上游磁盘后例行复查，看门狗 `rc=1`，报 `relation "public.jobs" does not exist`。

- **C6/C7 在 10:41 drop 了 `public.jobs`，但 `scripts/jobs-v3-reconcile.sh` 仍然在查它**：10:43 起每 5 分钟失败一次，到 15:44 累计 **61 次**
- **更严重的是它一次告警都没发**：脚本 `set -eu`，SQL 报错直接退出，根本走不到 `ALERT` 分支。也就是说 10:43–15:44 这段时间，v3 完整性、feed 延迟、关闭证据**全部无监控**
- 已重写：把跨表 diff 换成单表不变量（`lane` 与 `source_key` 一致、`(source_key, external_job_id)` 不重复、ATS 行必须有自然键、活跃行必须可渲染、关闭必须有 `closure_evidence`），并新增 `stale_7d` 只报告不告警
- **新增查询失败自身告警**：SQL 出错现在会发 `db_query_failed` + 错误摘要，不会再静默
- 新脚本已在生产 `/opt/liorvix/scripts/jobs-v3-reconcile.sh` 生效（旧版备份 `.pre-v3-single-table.bak`），systemd 手动触发 `Result=success ExecMainStatus=0`

**顺带查清一个会刷屏的假告警**：`row_failures=1` 从 3 天前就反复出现，来源是上游一条 Ashby 岗位（`jobs.ashbyhq.com/constructor/da6ca457-…`）payload 是无效 JSON，每轮都被拒绝、每轮计 1 次。该岗位**不在我方库中**，不影响展示。阈值已改为「超过 10 条才告警」（可用 `JOBS_FEED_ALERT_MAX_ROW_FAILURES` 覆盖），并同时输出 `run_received` 作为分母。

- 首次运行结果：`active=463,403 v3_total=584,479 ats=289,630 legacy=173,773 bad_lane=0 dup_keys=0 bad_ats_key=0 bad_required=0 closed=121,076 missing_evidence=0 stale_7d=1,906 feed_age=1.5min read_index_gaps=0`，rc=0
- 提交 `08c9ec6`。**注意**：这只修了脚本，生产机的 git 分支是 `codex/ui-overlay-from-ui-change`（含 `f8e4a25`），且当前有另一个工作进程在推进 T3，所以只安装了脚本文件，**没有重启 liorvix 服务**
### 2026-11-30 15:45 · 上游采集站磁盘清理：115 G → 54 G（回收 61 G）

**起因**：上游宿主 197 G 盘用到 115 G（61 %），先做取证再动手。取证结论：岗位数据本身只占 9.85 G，**61 G 是 Docker 垃圾**（441 个镜像里 422 个是 `<none>` 悬空镜像 43.75 G + build cache 19.39 G），另有 journald 无上限 3.9 G、11-24 的两份 1.5 G dump、以及与本项目无关的 Ollama 模型 14 G。

**根因**：上游没有任何清理机制——`crontab -l` 只有 acme.sh 续证书，`systemctl list-timers` 里没有任何 prune 或备份轮转；而每次改上游代码都 `docker build` 一次（现场实测一小时 build 4 次），7 周累积 422 个悬空镜像，build cache 的 `LAST USED` 显示 4 个月前。

**执行（只动垃圾，未碰任何在用镜像/容器/数据卷）**：

| 步骤 | 命令 | 结果 |
|---|---|---|
| 1 悬空镜像 | `docker image prune -f` | 441 → **20** 个镜像，43.75 G → 10.87 G |
| 2 构建缓存 | `docker builder prune -af` | 19.39 G → **0** |
| 3 journald | `SystemMaxUse=500M` + 重启 + vacuum | 3.9 G → **520 M**（配置备份 `journald.conf.pre-cap.bak`） |
| 4 旧 dump | 删 `u07-.../db-pre-u07.dump` | 释放 1.5 G；保留 `b01-db-20261124T082748Z.dump`（sha256 `165a0b5c…`，与账本记录一致） |

- **结果：`/dev/nvme0n1p3` 115 G → 54 G，可用 75 G → 135 G，占用 61 % → 29 %**
- 复查：10 个容器全部 Up；`board_poll_runs` 近 3 分钟 184 次（采集未中断）；上游 API `health=200`；回滚镜像 `global-jobs-api:pre-u07`、`global-jobs-recovery-backup:*` 全部保留
- 剩余可回收：镜像仍标 4.09 G reclaimable（旧 tag 的 hfs-crm 镜像 + pre-u07/recovery-backup 回滚点，**故意保留**）；Ollama 模型 14 G 与 `jobs_u02_staging` 613 MB 未动，待确认归属
- **仍缺预防机制**：上游还没有定时 prune。建议加 systemd timer 每周 `docker image prune -f --filter until=72h` + `builder prune -f --filter until=72h`，否则 7 周后会回到同样状态
### 2026-11-30 15:20 · E3 后半段：T3 batch 1（612 个 board）上线

T3 冻结 1,837 board / 25,704 帖（probe 2,056 → active 1,877 → freeze 剔重 40 → 1,837；tier B 71 / C 1,766；robots 全部 allow），按 612/批拆成 4 份。

- batch 1 已导入：**612 board**（greenhouse 286 / ashby 206 / lever 120，15,087 帖）；dry-run 为 612 `new_company` + 612 `board_new`、0 重名
- 上游：`ats_boards` 3,247 → **3,859 active**（+612），`companies` 3,396 → **4,008**
- 我方：`jobs_v3` total 556,484 → **569,384**（+12,900），active 435,428 → **448,313**，目录可见 273,847 → **276,598**；feed lag 3 min，失败 0，磁盘 73%（13 G 空闲），`/api/health` 与 `/jobs` 均 200
- batch 2–4（1,225 board / 10,617 帖）**暂缓**，等产能问题定案

### 2026-11-30 14:20 · E3 前半段：T2 197 家新公司上线，并测出上游真正的瓶颈

**做了什么**：T2 候选 261 → probe 重跑（224 active / 26 not_found / 10 empty）→ freeze → dry-run → 上游 `bulk_boards --apply`。

- 上线 **197 board**：ashby 73 / greenhouse 85 / lever 39；tier A 11 / B 161 / C 25；原始帖 **14,935**；冻结 CSV sha256 `9d5dbe64…36edd2`
- 上游结果：`ats_boards` 3,054 → **3,251**（active 3,050 → **3,247**；gh 1,938 / ashby 795 / lever 514）；`companies` 3,199 → **3,396**（**+197，全部新公司，0 重名、0 重复 board**）
- 我方结果（2 小时内）：`jobs_v3` total 553,747 → **556,484**，active 432,601 → **435,428**；新增 2,806 行中 100% 有 `job_url`、100% 有 `region`、94% 有 `country_code`、27% 属目标地区。已落地公司数与 probe 预测逐一对上：Allara 446 / Mistral 269 / Rubrik 238 / Pennylane 206 / Iceye 194 / Enpal 189 / Harmattan AI 188 / Talkiatry 182 / Helsing 176 / Lumilens 161 / Legion Health 157
- 首轮轮询 11 个 board 全部 success、**0 failed**，`jobs_new == jobs_seen`（是新增岗位，不是重复写）

**发现 1（省掉一次错导入）**：`freeze-ats-boards.cjs` 默认按公司名归一化去重，会把 27 个候选整块剔掉。逐个核对后确认这些不是缺口，而是**上游早已用官方连接器覆盖的公司**——Coinbase 257 / Airbnb 199 / Ramp 183 / Notion 173 / Pinterest 164 / Robinhood 162 / Reddit 149 / Plaid 144 / Lyft 143 / Figma 140 / Asana 107 / Instacart 97 / Perplexity 150 / Cerebras 134 / Twilio 114 / Saronic 312 / True Anomaly 215 / Vanta 61 / WHOOP 107 / Cursor 87 / Handshake 69 / Duolingo 54 / Box 127 等，公司行都已存在且有在招岗位。归一化会剥掉 `co/limited/ltd` 后缀，所以 `Zip Co Limited` 会被当成 `zip`。**这批不导入是对的**：`bulk_boards` 匹配到已有公司时会再加一条 board（同公司第二条爬取路径），`upsert_job` 虽然先按 `url_hash` 查重、不会产生重复岗位，但会用 list-only 内容二次刷新、可能覆盖官方连接器已补的详情。另 `ashby:lovable` 已是上游活跃 board，重复导入被拦。

**发现 2（比 T3 更要紧）**：上游板轮询器**产能不足**，这是扩量的真瓶颈，不是磁盘。

- 需求侧：3,247 个 active board 按 tier 间隔（S 600s / A 900s / B 1800s / C 3600s）理论需要 **108 board/min**
- 供给侧：beat 每分钟一 tick、`poll_due_boards(limit=200, max_workers=5)`，实测 **40–57 board/min**（近 90 分钟 9 个 10 分钟窗口：336 / 434 / 400 / 398 / 569 / 374 / 490 / 390 / 289）
- 后果：`due_now` 2,274 → 2,423（40 分钟 +149），197 个新 board 排在积压队尾，40 分钟只轮到 11 个；tier 设计的真实刷新周期约被拉长 **2.4 倍**
- 结构原因：调度循环里对每个 board `sleep(VENDOR_SPACING)`（gh 0.2s / ashby 0.5s / lever 1.0s），排 200 个就先花掉约 60s；再加 5 worker、平均 5s/板（P-max 100–170s），单 tick 要 2–3 分钟
- **对 T3 的含义**：T3 是 2,056 board / 34,655 帖，按 tier C 再添 **+34 board/min** 需求（+32%）。产能问题解决前导入 T3，只会把积压推更高、把已有 3,247 个 board 的刷新拖得更慢，而我们站上的 feed lag 正是这条链路的下游

**下一步（需点头，动的是上游共享生产）**：T3 之前先提产能，① `max_workers` 5 → 10（纯网络等待，ATS 公开接口能承受，最直接）；② 每 tick 上限 200 → 400，并把 `VENDOR_SPACING` 的 lever 1.0s 收紧到 0.3s。改完观察 30 分钟（`due_now` 是否回落、失败率是否仍为 0），再按 700 一档分三批放 T3。

### 2026-11-30 13:01 · AI 选岗恢复正常检索

- 生产核验确认 `search_ai_match_candidates_v7` 仍查询已退役的 `public.jobs`。`0167_ai_match_jobs_v3.sql` 在生产回滚事务中用认证角色验证后应用，迁移已登记。函数使用 `jobs_v3` 的地区索引与有上限的候选池，并排除已关闭及目录不可见岗位。
- 生产应用版本 `fa29faf`。公网认证请求验证美国、英国＋新加坡各取回 240 条，RPC 单次实测 37ms 和 45ms，两组预览各筛出 8 条。GET 与 POST 的历史报告恢复均剔除了已下架样本，单岗分析也排除了该样本。合成账号和简历已清理。
- 用独立实例模拟 RPC 故障，验证按市场返回临时预览、响应标记降级，正式报告无新增。最终发布后的生产日志抽样为 3 次正常检索、0 次错误或降级。并发性能与模型解释耗时待测。
- 「只看支持签证」按现有 `sponsorship=yes` 标记筛选。用实际岗位验证保留正样本、剔除其他标记。美国预览样本有 5 条通过签证筛选，其他匹配条件进一步筛选后推荐数为 0。生产快照在招且目录可见的 1,832 条 `sponsorship=yes` 记录中，岗位级已核验字段证据为 0。

### 2026-11-30 12:40 · 用户拍板的两项整改：docker 正式日志轮转 + Citadel 任务退役

**① docker 日志轮转（重启 docker + 重建 5 个容器，约 40 秒不可用）**

之前只有每小时截断的 cron 兜底，这次做正式的。`log-opts` 只对新创建的容器生效，而且运行中的容器改不了，所以必须重建整套 supabase 栈——db 数据在命名卷 `liorvix-supabase-db-data` 上，重建不动数据。

- `/etc/docker/daemon.json`：`json-file` + `max-size=100m` + `max-file=3`（单容器封顶 ~300 MB）
- `systemctl restart docker` → 5 个容器自愈（`unless-stopped`）→ `docker compose -f /opt/supabase/docker-compose.yml up -d --force-recreate`
- 验证：5 个容器 `LogConfig.Config` 全部为 `{"max-file":"3","max-size":"100m"}`；`jobs_v3` 行数重建前后都是 553,747（数据完好）；REST `/jobs_v3` 200、`/api/health` 200、`/jobs` 200、公网 `liorvix.com` 200、`supabase.liorvix.com` 200；feed 恢复写入（12:38 之后连续多页 upsert，`failed: 0`）
- 顺带：`/var/lib/docker/containers` 从 306 M 降到 43 M；`/etc/cron.d/liorvix-docker-log-guard` 保留作文本外的兜底（手写 `docker run` 的容器不受 daemon 配置约束），注释已更新
- 另加 `/etc/systemd/journald.conf.d/99-liorvix-cap.conf`：`SystemMaxUse=500M`（原来无上限，飞了 578 M）

重建窗口里有 14 条 `502 Bad Gateway`（nginx 在容器起复期间打的），窗口结束后 lifecycle maintenance、ResumeWorker 都恢复正常，无需处理。

**② Citadel 每日任务退役（选方案 ②）**

审计确认：Windows 计划任务本身早已不存在，只剩桌面一个指向已删除 `更新Citadel岗位正文.cmd` 的悬空快捷方式（已删）。这个脚本的危害在于它读 `.env.production.local` → 旧云库 `weqvdtdjdzmqflhwobec.supabase.co`（11-23 迁自建库后就退役了），所以每次跑都是往死库写；今天 09:11 的 `exit=1` 就是读不到 `jobs_v3`。

处理：`scripts/citadel-daily-detail-sync.ps1` 加退役闸门（默认打印「已退役」并 `exit 0`，只有显式 `-CITADEL_DAILY_REENABLE=true` 才跑，且注释写明重新启用前必须先把 env 指向自建库）；`scripts/install-citadel-daily-task.ps1` 同样加了 fail-closed 前置，防止有人再注册回来。Citadel 正文现在由生产侧 `official-details-worker` 负责。

### 2026-11-30 10:57 · C6 + C7 执行完毕（磁盘事故的根治）

按你的「可以提前，开始推进吧」，C6/C7 从 12-04 提前到今天上午执行。全程约 25 分钟，步骤与验证如下。

**顺序**（先把代码切好再动数据，避免 C6 之后任何一次没带 flag 的启动就全线 404）：

1. **C7 代码**（`0861f40`，10:34 部署，smoke：health 200 / login_form 1 / admin 307 / analytics_unauth 401）：
   两个开关默认 `v3`；`jobDeleteTables()` 去掉 `jobs`；`src/` 最后 13 个文件 23 处硬编码 `.from('jobs')` 改走开关；49 个脚本 81 处改指 `jobs_v3`；契约测试加「src 内不得出现 public.jobs」。
2. **pre-C6 dump**（10:37）：`jobs-public-pre-c6-20261130.dump` 929 MB，69 个 TOC 项，含 `TABLE public jobs` + `SEQUENCE public jobs_id_seq`。
3. **`0164`**（10:40）：停双写 → 12 个外键改指 `jobs_v3`（NOT VALID + VALIDATE）→ `jobs_id_seq` 归属迁 `jobs_v3.id` → 删 `jobs_listing` 视图 → 表移入 `archive.jobs_20261127`。复查：`public.jobs` = 空、`archive.jobs_20261127` = 553,571 行、影子触发器 0、FK→v3 12 个、序列归属 v3、`jobs_listing` 0。
4. **archive dump**（10:41）：`jobs-archive-20261127.dump` 929 MB，61 项，含 `TABLE archive jobs_20261127`。
5. **`0165`**（10:42）：drop 归档表 + `jobs_v3_c2_undo` → `archive` 架构为空被移除。
6. **验证**：库 **16 G → 8.4 G**；磁盘 **88% → 71%**（随后新备份落盘后稳定在 75% / 12 G 空闲）；`jobs_v3` 7,948 MB；`public.jobs` / `archive` / `c2_undo` 全部 gone；12 个 FK 指向 v3、`favorites` 孤儿 0；REST `/jobs_v3` 200、`/jobs` 404（符合预期）；insert/update/delete 事务内探针全通；feed 10:40、10:55 两次增量成功、lag 2 min、0 失败。
7. **收尾**：全量备份 `liorvix-20261130-104406.dump`（**2.3 G**，原 3.3 G）345 s 完成、TOC 1,321；`0164`/`0165` 写进 `liorvix_migration_history` 防迁移器重跑；监控脚本第 4 段查询从 `public.jobs` 改 `jobs_v3` 并已推到 `/opt/liorvix`。

**监控现在是全绿**（10:53 实跑）：`[1]` 容器/端口/磁盘/数据库/备份新鲜度全部正常、`[2]` 公网 200/200、`[3]` 同步 3 分钟前还在跑、`[4]` 岗位数据 1 分钟前更新、`[5]` 0 条 5xx、`[6]` TLS 47/83 天、`[7]` 恢复演练 6 天前、`[8]` 外部拨测 3 分钟前、**`[9]` OK：0 项失败，0 项提醒**。

#### 收尾：drop 之后暴露的三类残留（11:00–11:45，全部已修）

`public.jobs` 一消失，凡是「按表名硬编码」的地方立刻现形。三处都修完并已部署：

1. **PostgREST 内嵌查询**（`e8ce96e`）：`job_sync_records`、`favorites`、`applications`、`resume_optimizations` 里写的是 `jobs!inner(...)` / `jobs (...)`。内嵌是按**目标表名**解析的，表没了就整条查询报 `PGRST200 Could not find a relationship between 'X' and 'jobs'`。后果不是 404 而是**静默失效**——`lifecycle maintenance` 每 5 分钟跑一次、失败一次，日志里只留一行。改成 `jobs:jobs_v3!inner(...)`（保留 `jobs` 响应键，调用方不用改）：7 个文件 8 处 + 2 处空格写法（`9f89d20`）。修复后 11:20、11:27 两轮 lifecycle 正常完成。
2. **契约测试补洞**（同两个 commit）：`scripts/test-job-read-source.ts` 增加「src 里不得出现未加别名的 `jobs(` 内嵌」，按行剥注释后扫描——这类错误 `tsc` 查不出来，只能靠扫源码兜住。
3. **生产 env 收口**：`JOBS_READ_SOURCE=v3` / `JOBS_WRITE_SOURCE=v3` 两行已从 `/opt/liorvix/.env.local` 删除（备份 `.env.local.bak-c6-20261130`），11:42 重启验证：进程环境里已无这两个键，`/api/health` 与 `/jobs` 均 200——说明代码默认值确实生效，不再依赖配置。

**顺手修的一个坑**：`scripts/citadel-daily-detail-sync.ps1` 只把「ok exit=1」写进日志，子进程 stdout/stderr 全丢，而且会在检查退出码**之前**写「今天已跑」的戳——一次失败就被当成成功、当天不再重试。已改为 `Tee-Object` 落日志 + 成功后才写戳。

**⚠️ 顺带发现（需要你决策）**：这个 Citadel 每日任务的 `ENV_FILE` 指向 `.env.production.local`，而它连的是**旧的云 Supabase**（`weqvdtdjdzmqflhwobec.supabase.co`），不是 11-23 迁过去的自建库。也就是说 11-23 之后这个任务一直在往已退役的库里写，对生产没有任何作用；今天 09:11 那次 `exit=1` 就是它读不到 `jobs_v3`（云库只有 `jobs`）。两条路：① 把 ENV_FILE 改成指向 `https://supabase.liorvix.com` 的自建库（等于让这台 Windows 每天直写生产）；② 直接停掉——生产侧已经有 `official-details-worker` 的 Citadel 官方同步在跑。我倾向 ②，等你定。

**另外补的保险**：`/etc/cron.d/liorvix-docker-log-guard`，每小时截断 >300 M 的 `*-json.log`。`/etc/docker/daemon.json` 仍然是空的，要做正式的 `log-opts max-size` 需要重启 docker（约 1–2 分钟全站不可写），等你点头。

**回滚路径**（保留期内有效）：`jobs-v3-pre-20261125-040722.dump`（切 v3 前）、`jobs-public-pre-c6-20261130.dump`（C6 前）、`jobs-archive-20261127.dump`（与上一份同内容，0165 要求保留 30 天）、`liorvix-20261130-104406.dump`（C6 后全量）。`0164` 文件头写了完整回滚 SQL；`JOBS_READ_SOURCE=jobs` 在归档表还在时仍是有效开关（现在已 drop，只能靠 dump 恢复）。

### 2026-11-30 09:50 · 生产事故：磁盘写满 → Postgres 崩溃循环 → 写入停摆 2.5 天（已恢复）

**用户侧现象**：周末两天无人值守，`/api/health` 503、监控每 3 分钟报 `[FAIL] 磁盘使用 91%（阈值 85%）` + `备份已累计 53 小时（阈值 36h）`，邮件多次送达 `support@liorvix.com`。站点 `/`、`/jobs`、`/login` 仍是 200（SSR 读到的旧数据），但登录/注册/写操作全部失败。

**时间线（+08）**：
- 11-28 03:26 每日备份启动，生成 3.29 G dump（DB 已从 13 G 长到 16 G，前一份只有 1.9 G）
- **11-28 03:34:31 磁盘 100% 写满**（`/dev/vda2` 0 byte avail）：nginx 立刻报 `write() ... failed (28: No space left on device)`；Postgres `PANIC: could not write to file "pg_logical/replorigin_checkpoint.tmp": No space left on device` → checkpointer abort → `all server processes terminated; reinitializing` → 恢复中再次写满 → 再 PANIC，如此循环 2.5 天
- 崩溃循环把 `liorvix-supabase-db` 的 docker stdout 日志写到 **6.3 G**（`/var/lib/docker/containers/a8cdc5…-json.log`），把仅剩的空间又吃掉，形成正反馈
- 期间 11-29、11-30 两次备份均失败（DB 不可用），所以磁盘上没有 11-29/11-30 的 dump
- feed 游标冻结在 **11-27 19:32 UTC**（最后一条成功增量）；PostgREST 全程 `PGRST002 schema cache`

**恢复（11-30 09:20–09:50，全部已验证）**：
1. 清空间：truncate 6.3 G 容器日志、`journalctl --vacuum-size=200M`（-636 M）、`/var/log/apport.log`、删 11-26 过期 dump（按 3 天保留期）→ 0 → 5.7 G
2. PG 自动完成崩溃恢复：`pg_isready` accepting、`/api/health` 200、5 个 supabase 容器全部 `healthy`
3. 再清 1.8 G 构建垃圾（8 个 `.next.bak-*`、`.next/dev` turbopack 缓存、一个旧 release）→ **6.1 G / 88%**
4. `NOTIFY pgrst, 'reload schema'` 后 REST 恢复；feed 在 09:35:31 自动重跑，10 页追平，`last_success_at` 刷新到 11-30 09:42
5. 一致性核对：`jobs` = `jobs_v3` = 553,521 行，id orphan 0、active drift 0、`resumes` 卡 `uploaded` 0、AI 池非目标地区 0
6. 上游临时把 685 个 never-polled board 提到 tier S 的补丁已还原（`update … from _promote_backup` + 删表），tier 回到 S 106 / A 334 / B 1,483 / C 1,127，0 never-polled

**根因**：不是代码回归，是**磁盘容量结构性不足 + 没有容器日志轮转**。50 G 要同时装 16 G 数据库（`jobs` 8.2 G + `jobs_v3` 7.9 G，双写影子）、3.3 G/天备份、4.5 G 镜像、4 G 应用构建。`/etc/docker/daemon.json` 不存在，`json-file` 无上限。

**待办（未做，需你点头）**：
- **C6 提前**：`0164`+`0165` 一次性回收 `jobs` 8.2 G（dump 也会从 3.3 G 降到约 2 G），磁盘立刻回到 ~65%；原计划 12-04
- **docker 日志轮转**：两种做法——① 写 `/etc/docker/daemon.json` 加 `log-opts max-size=100m,max-file=3`（需重启 docker，约 1–2 分钟全站不可写）；② 加 root cron 每小时 truncate >300 M 的 `*-json.log`（零停机，但属补丁）
- 备份保留期 3 天已按决定执行；若要再省空间可降到 2 天（立刻省 1.9 G，但只剩单份备份）

### 2026-11-30 09:45 · 本地 Citadel 每日详情同步连续失败 → 已修（`cb51509`）

`output/citadel-daily-sync.log` 每次只有 `start` + `ok exit=1`（5 秒），因为 `corepack pnpm` 的 stdout 没进日志。前台复跑抓到真实报错：`Error: 官方 sitemap HTTP 404`——Citadel 把 sitemap 从 `/career-sitemap.xml` 挪到了 `/sitemap/career.xml`，且 Cloudflare 对 Node/Python 的裸 fetch 一律 403 + 挑战页（只有真实 Chrome 会话能过）。

修法：把 sitemap 读取改走脚本本来就有的持久化 Chrome context（`document.documentElement.outerHTML` 里取 `<loc>`），并把 sitemap 不可用降级为告警而不是中断。实跑 `--write --limit=1`：`sitemap_urls: 67`、抓到一个真实正文、导入器正常判定地点。下一步建议把 `corepack pnpm ... > log 2>&1` 也重定向进日志，别再丢掉报错。

### 2026-11-27 17:10 · E1：扩量路线回填账本（原「作废」是错的）

**为什么改**：v3 重写时把 U08–U16 / S06–S10 / V03–V05 / O01–O03 / D08 一次性标成「作废」，理由是「扩量目标已由 D3/D5 达成」。这个判断错了两处：① 达成的是**岗位数**（靠全量回补 + 取消地区门禁），不是**公司数**；② 3,000 board 只是中途里程碑，长期要走到 18,164。已在账本恢复成 E1–E6。

**实测基线（不是估计）**：
- 上游 `ats_boards`：**3,007 board，全部 active、全部有帖、0 failing**，合计 **221,962 帖**（gh 1,828 / ashby 713 / lever 466；S 106 / A 329 / B 1,445 / C 1,127）。
- 候选宇宙 `tmp/boards/all.csv`（open-ats-feed 公开枚举）：**18,164 board**，其中三适配器（GH/Ashby/Lever）**11,309**、breezy/recruitee/teamtailor **6,855**（上游 `bulk_boards` 不支持）。
- **未导入 8,302 board / 109,613 帖**。按帖数分档：T1 ≥200 帖 **48 board / 28,050 帖**、T2 50–199 帖 **261 / 22,879**、T3 10–49 帖 **2,056 / 34,655**、T4 1–9 帖 **5,937 / 24,029**。

**关键发现（比数字更要紧）**：缺口的主体不是长尾，是**旗舰公司根本没接**。T1 那 48 个里是 SpaceX 2,272、Anduril 2,202、Databricks 859、OpenAI 766、Stripe 592、Datadog 442、MongoDB 400、Snowflake 378、Cloudflare 322、Elastic 359、Okta 332、Brex 284、Roku 248、Point72 238、Jane Street 234、GitLab 231、Coupang 452、SumUp 411、SHEIN 类零售 275 … 我们库里只有 `greenhouse:spacexglobal`（97 帖，Starlink 另一块）和 `ashby:openai-deployment-company`（36 帖）两个**同名的旁支 board**。抽查 `greenhouse:stripe` / `ashby:openai` / `greenhouse:spacex` 在上游 `ats_boards` 里都不存在 → 确认从未导入，不是被过滤。早期探针 CSV 的筛法是「样本里必须出现目标地区」，旗舰 board 量大、样本混，容易在这一步被整块漏掉。

**成本**：28 KB/行（两表合计，含索引与膨胀）× 28,050 帖 ≈ **0.8 G**；T2+T3 ≈ 1.6 G；T4 ≈ 0.7 G。所以扩量的磁盘成本远小于直觉，瓶颈不是磁盘粒度而是**上游导入动作**（`python -m app.bulk_boards import --csv … --apply`，需要你点头）。

**执行顺序（已写进 E 线）**：E2 T1 48 board（现在就能做，不必等 C6）→ E3 T2+T3（C6 释放 5.5 G 后）→ E4 T4 长尾 → E5 新适配器 6,855 board（12 月中评估）→ E6 质量闸门贯穿。

### 2026-11-27 16:27 · L1：legacy 车道停摆（缺 70,848 条在招），修复后开始回补

**症状**：`lane='legacy'` 的 111,066 条 active 岗位 `last_seen_at` 全部停在 `2026-11-24 11:12:23Z`（同一秒），近 1 h / 24 h 的刷新行数都是 **0**。按上游 `/dashboard/company-directory` 逐家比对：169 家里 **168 家我们少于上游**，合计缺口 **70,848 条**（Amazon −4,373 / Hitachi −3,190 / Bosch −3,110 / State Street −2,265 / Citigroup −2,219 / Capital One −1,745 / NVIDIA −1,700 …），只有 Bridgewater 多 1 条。所以差的是**根本没拉进来**，不是数据过期。

**根因**（两层，都要改）：
1. feed 的 `scope` 默认 `'ats'`（`jobs-feed.ts` 读 `JOBS_FEED_SCOPE`），legacy 车道在 `scope=all` 里；
2. 即使切到 `all`，`normalizeFeedItem()` / `normalizeSkipReason()` 里 `JOBS_FEED_V2_CLIENT_ENABLED && !source_key → null / 'not_ats_source'` 仍会把整页跳过。实测一页：`received=500 / skipped=500 / skipped_by_reason={"not_ats_source":500} / upserted=0`。

**改动**（`4ed82e7` + `f9c8be1`，均已部署生产）：
- 新增 `legacyFeedEnabled()`：`JOBS_FEED_ALLOW_LEGACY=true` 时才放行无 `source_key` 的行；默认仍是 ATS-only，生产行为不变。
- `source_tier` 兜底：两张表的 `source_tier` 都是 `NOT NULL DEFAULT 'B'`，legacy 行上游不带 tier，显式传 `null` 会 100% 写失败（实测 639 条 `null value in column "source_tier" ... violates not-null constraint`）→ legacy 行回落 `'B'`。
- `scripts/test-jobs-feed-v2.ts` 加三项断言：默认拒绝 / 放行后 `source_key=null` / `source_tier='B'`。

**执行**：`.env.local` 加 `JOBS_FEED_SCOPE=all`、`JOBS_FEED_ALLOW_LEGACY=true`、`JOBS_ALLOW_FULL_RECONCILE=true`（备份 `.env.local.pre-legacy-lane.20261127-073707.bak`）；16:27 起以 `--mode=reconcile --max-pages=1000` 后台全量回补，`include_closed=false`（只拉在招，按你的选择）。实测 13.9 s/页、约 36 行/秒，801 页 ≈ 3 小时；磁盘 8.8 G 空闲，WAL 2.1 G（`max_wal_size=2GB`）封顶不增长。

**安全性**：`finalize_job_feed_reconcile_batch`（`0060`）只写 `missing_from_feed_at`，返回值里 `closed` 恒为 0，不会批量关岗。回补期间自动增量的 5 分钟周期会被 reconcile 租约挡回（租约争用直接抛错，不落失败行），ATS 新鲜度由 reconcile 自身维持。

### 2026-11-27 12:01 · C4 收口 + C5 切写完成（`JOBS_WRITE_SOURCE=v3`）

- **C4**：`liorvix-jobs-v3-reconcile.log` 02:04Z 起 **23 轮全 0 漂移**（`missing/extra/bad_ats_key/field_mismatches/missing_evidence/read_index_gaps`），feed 延迟 0.1–3.9 min，`consecutive_failures=0`；实跑 1 h 45 min，经用户同意提前收口。
- **C5 切换**：写入 `JOBS_WRITE_SOURCE=v3`，备份 `.env.local.pre-write-v3.20261127-120101.bak`，重启后 `health=200`、`/jobs` 200、未登录 API 仍 401（预期）。切换脚本先复核漂移再写 flag，非零即拒绝。
- **切后 2 分钟真实流量验证**：82 笔写入（81 upsert + 1 关闭），关闭行 1/1 带 `closure_evidence`；反向影子 **82/82** 镜像到 `jobs`，`updated_at`/`is_active`/`display_status`/`matches_target_region` 全一致；v3 有 jobs 无 0 行；整体 id 漂移 0/0；`job_ai_match_scopes` 361,484 行漂移 0；lane ats 219,272 / legacy 232,996；feed 延迟 39 s、近 15 min 失败 0。
- **回滚是一步**：删掉 `JOBS_WRITE_SOURCE` 那行并重启；0163 的反向影子一直开着，`jobs` 始终最新，不需要回迁数据。
- **删除路径**：事务内按路由顺序 `jobs_v3` → `jobs` 删探针行，`job_ai_match_scopes` / `job_sync_records` 随 `jobs` 级联清空（1/1/1/1 → 0/0/0/0），回滚后零残留；只删 v3 会留下 jobs 行、作用域行和同步记录。
- 观察期（7 天）每天看三件事：对账日志六项漂移全 0、`job_sync_failures` 15 min 窗口为 0 且 feed 延迟 < 15 min、关闭写入的 `closure_evidence` 不为空。
### 2026-11-27 · 列表总数改精确计数（`4cbbd99`）+ C5 前置写平价（`0166`）

- **D4 收尾**：逐国对账 158 个国家 0 处不符，但发现列表页总数与 facets 差 19 %（默认列表估算 268,813 vs 实际 330,449）。根因是 0134 时代留下的 `count: 'planned'`：当时靠几十条 `region ILIKE` 会扫全表超时；0161/0163 之后 `jobs_v3_active_display_idx` 让精确计数只要 15.8 ms（无筛选）/149 ms（US）/162 ms（status=all）。
- 改为「谓词都能走索引时 `exact`，文本/ILIKE 或 region ILIKE 回退时保留 `planned`」，契约测试改钉分流规则。部署 `4cbbd99` 后实测：默认 **330,473**（=facets，0.13 s）、US **225,001**（=facets，0.22 s）、`status=all` 452,249（0.30 s）、`search` 仍估算（0.09 s）、`region=北美` 226,202（0.67 s）。
- 顺带确认 `unplaced` 在 UI 里是非交互的提示行（虚线边框、不可点），未定位岗位通过默认列表仍可访问，不是死链。
- **C5 前置**：逐列比对 `jobs` / `jobs_v3` —— 共有列的可空性/默认值差异 0 处；v3 独有的 5 列除 `closure_evidence`（NOT NULL DEFAULT '{}'）外均可空；v3 无生成列；v3 的 2 条 CHECK 比 jobs 更严且已全量满足。
- 发现唯一索引不对称：`jobs` 有 `(source_system, company, external_job_id) WHERE 三者非空`，`jobs_v3` 只有 `(source_key, external_job_id) WHERE lane='ats' AND is_active`。`job-sync.ts` 的插入是普通 `.insert()`，去重靠 JS 预比对，数据库唯一索引是并发兜底 —— 切写后会丢这一层。
- 新增并执行 `0166_jobs_v3_write_parity.sql`：给 `jobs_v3` 建同名同列的 `jobs_v3_source_company_external_uidx`（建前查重，有重复就 raise）。执行后 30 min `job_sync_failures`=0，最新同步 lag 1.9 min，无批次损失。
### 2026-11-27 · C6 准备完成（`0164` / `0165`，均未执行）

- 依赖清点（生产实测）：**12 个外键**指向 `jobs(id)`（8 个 CASCADE + 4 个 SET NULL），指向 `jobs_v3` 的 0 个；视图 `jobs_listing`(→jobs) / `jobs_listing_v3`(→v3)；影子函数 8 个；触发器 6+7；**`jobs_id_seq` 是 `OWNED BY jobs.id`**（不先改归属，移表会把序列带走、直接打掉 v3）；PostgREST `PGRST_DB_SCHEMAS=public`，所以移出 public 即从 API 面消失。
- `supabase/migrations/0164_jobs_archive.sql`：drop `jobs_listing` → 停双向影子（触发器 + 函数）→ 12 个外键 `drop` + `add ... not valid` + `validate`（保持各自删除行为）→ 序列归属改 `jobs_v3.id` → `create schema archive` → 移入并改名 `jobs_20261127`。带 `liorvix.c6_confirm='yes'` 守卫 + 「两表行集必须一致」前置检查。
- `supabase/migrations/0165_jobs_archive_drop.sql`：**dump 校验后才允许**，真正回收 5.5 G（`0164` 只是搬表，不释放磁盘）。护栏 `liorvix.c6_drop_confirm='yes'` + 「表内必须仍有 ~452k 行」。
- **生产事务内 dry-run（rollback 结尾）**：`preconditions ok: 452,221 rows on both tables`；12 个外键全部改指 `jobs_v3`（cascade / set null 保持）；`jobs_id_seq ownership moved to jobs_v3.id`；`public.jobs moved to archive.jobs_20261127`；`ROLLBACK`。跑前跑后逐项一致（`fks_on_jobs=12 fks_on_v3=0 triggers 6/7 shadow_functions=8 jobs_in_public=1 archive_table=0 jobs_listing_view=1`，序列归属仍 `public.jobs`），零残留。
- 记下 C6 之后必须紧跟的 **C7 代码改动**：`jobReadTable()` / `jobWriteTable()` 默认值仍指向 `jobs`，而 C6 之后 `public.jobs` 已不存在 —— 必须在同一部署里把默认值改成 `v3` 或直接删掉开关，否则一次没带 flag 的启动就会全线 404。
### 2026-11-27 · D6 提前收口 + C3 落地并部署（`ded06ab`）

- **D6**：实跑约 17 h（11-26 17:09 起）。看门狗每次 rc=0（`missing/extra/field_mismatches/missing_evidence/read_index_gaps` 全 0），feed lag 0.8–1.5 min，连续失败 0，`/api/health`、`/jobs` 均 200，无 5xx 抬升，磁盘未继续下滑 → 经用户确认不再等满 24 h。
- **C3**：新增 `src/lib/job-write-source.ts`（`jobWriteTable()` / `jobWriteIsV3()` / `jobDeleteTables()`，默认 `jobs`），把 14 个文件里的 **24 处写语句**（insert/update/upsert/delete）改为走写开关；**只改写、不改读**，生产行为不变。
- 两处硬删除（`DELETE /api/jobs/[id]`、批量删除）改为遍历 `jobDeleteTables()`：前向影子会把 `jobs` 的删除同步进 v3，反向影子故意不镜像 DELETE，只删 v3 会留下 jobs 残行并让对账报 `missing`。
- 顺手修 C2 遗留：`scripts/test-job-read-source.ts` 中原「归档必须读 `public.jobs`」的三条断言在 0163 回填后已不成立，改为断言归档跟随读开关、open/close 路由钉在写开关。
- 新增 `scripts/test-job-write-source.ts`（开关默认/回滚、14 文件写点覆盖、删除路径、写模块不得引用读开关、开关必须懒读环境变量）。两个契约测试全绿；`tsc` 仅剩既有的 `.next/dev/types/app/probe-plain` 报错；岗位相关 15 个用例 13 绿，2 红在 HEAD `7d9b89c` 上同样红（与本改动无关）。
- 部署 `ded06ab`：`f8e4a25 → ded06ab`，smoke `health=200 login_form=1 admin=307 analytics_unauth=401`。部署后 `/api/health`、`/jobs` 200，看门狗 rc=0。
- **C4 反向探针**（事务内写 v3 再回滚，生产零残留）：v3 插入 → `public.jobs` 同 id 行出现，`lane=ats`、`country_code=US`、`continent=north_america`、`matches_target_region` 两侧一致、`job_ai_match_scopes` 自动生成 1 行；`rollback` 后两表该 key 均 0 行。
- 现网（10:19 +08）：`jobs` = `jobs_v3` = **452,218**，active 330,448，关闭 121,770，ATS 219,222 / legacy 232,996；`JOBS_READ_SOURCE=v3`、`JOBS_FEED_REGION_FILTER=all`、`JOBS_WRITE_SOURCE` 未设；磁盘剩 9.6 G（80 %）。
### 2026-11-27 · C2 完成：`0163` 上生产 + 归档读切 v3（`0e6c6ed` / `f8e4a25`）

- 迁移 `0163_jobs_v3_write_ready.sql` 已执行到生产。临时库 dry-run 37 条断言全绿后才动生产；回填前建 `public.jobs_v3_c2_undo`（99,369 个 id，开 RLS）作为撤销集。
- 实际耗时：DDL 亚秒级；回填 99,369 行 **165 s**；AI scope 对账 70 s（`+333 −22 ~137`）；`analyze` 26 s。
- **踩到的坑**：生产 `statement_timeout=1min`，第一次执行时 DDL 段已提交、回填段被取消并整体回滚（数据无损）。迁移文件已内置 `set statement_timeout = 0`，并把第 1 段改写成对「已迁移库」幂等（`jobs_v3_id_seq` 不存在时不再报错）。
- dry-run 才暴露的另外三个问题：① `jobs.ai_match_search` 是 `GENERATED ALWAYS` 列，正/反向影子列清单都必须排除，v3 侧改用 `jobs_v3_sync_search` 触发器算同一表达式；② 反向影子 VALUES 侧曾写成 56 列 57 值（每行只 WARN 静默跳过）；③ 回填前必须先归一化 `lane`。
- 执行后一致性：`jobs` = `jobs_v3` = **452,193**；两侧关闭行 **121,766**，关闭行 100 % 带 `closure_evidence`；`lane_null=0` / `target_flag_drift=0` / `scope_presence_drift=0` / `scope_value_drift=0` / `search_drift=0`；看门狗 `missing=0 extra=0 field_mismatches=0 missing_evidence=0 read_index_gaps=0`、rc=0。
- 代码 `f8e4a25` 已部署：`/api/jobs` 的 `status=closed|all` 不再绕过 `JOBS_READ_SOURCE` 直读 `public.jobs`，同时去掉了 country/continent 筛选的 `!archiveQuery` 限制（这两列只在 v3 上）。部署 smoke：`health=200 login_form=1 admin=307 analytics_unauth=401`。
- 部署后按真实会话验收：`status=closed` 99,201 / `status=all` 452,376 / `closed+country=US` 69,418 / `all+continent=europe` 46,942 / `/api/jobs/filters` 158 国、unplaced 18,190、total 330,430，全部 200；验收用例已删除（auth 里 `@liorvix-test.invalid` 残留 0）。
- 顺带处理磁盘：每日 DB 备份在 7 天保留期内累积（11/25 423 M、11/26 1.2 G、11/27 1.8 G），按每天约 1.9 G 推算 12 月 1–2 日会跌破 4 GB 停线。按决策把 `liorvix-db-backup.service` 的 `RETENTION_DAYS` 从 7 改为 **3**（已 `daemon-reload`，旧单元备份为 `.pre-retention3.bak`），稳态约 3 份 ≈ 6 G。
- 当前磁盘：剩 9.5 G（80 %）。C3 之前不再有大批量写入，D6 观察继续。
### 2026-11-26 · D3 完成：全量 reconcile 走完（425 页 / 212,139 行），feed 已恢复

- 前置：`JOBS_FEED_REGION_FILTER=all` 写入 `/opt/liorvix/.env.local`（备份 `.env.local.pre-region-all`），清空 `reconcile_*` 状态后 16:09:55 重启，16:12:57 起 detached 全量 reconcile（`/tmp/d3-reconcile.out`）。
- 结果：**16:12:57 → 17:09:12（56 分钟）**，`status=success`，**425 页 / received 212,139 / upserted 212,138**，`has_more=false`、`stop_reason` 空、`current_stage=finished`，`row_failures=1`、`fatal_failures=0`。
- **重要修正**：计划里按「上游 OPEN 390,507 ÷ 500 = 780 页」预估，实际 bulk feed 只吐出 **212,139 行**就跑完了（390,507 是全库口径，含大量 legacy 车道）。也就是说 ATS 车道这次是**真的全量**了：v3 `lane='ats'` 212,142 ≥ 上游 ATS 208,391。
- 覆盖变化：`active` **261,260 → 323,387（+62,127，+23.8%）**，与计划预估 +23% 一致；`jobs_v3` 总量 345,775（ats 212,142 / legacy 133,633；legacy 上游 181,549，剩余是各公司连接器尚未覆盖的部分）。
- 影子一致性（`scripts/jobs-v3-reconcile.sh`，只读）：`missing=0 extra=0 bad_ats_key=0 field_mismatches=0 inactive_shadow=22,388 missing_evidence=0 read_index_gaps=0` → **全 0，rc=0**。
- feed 恢复：reconcile 期间 incremental 停摆约 1 小时（**计划里已列为批准例外**），结束后 17:11（7 页 / 3,138 行）、17:14 两轮正常，`feed_age=2.5 min`、`consecutive_failures=0`、`row_failures=0`。watchdog 定时器在窗口内按设计 exit 1（`feed_stale_*`）并把 unit 标成 failed，17:17 起自行恢复 success —— 不是坏件，无需处理。
- 磁盘：15 G 可用（清洁前 5.9 G）；D3 新增行 + D4 两列与回填共约 1 G。距离 4 G 停止线有充足余量。

### 2026-11-26 · D4-b + D5 完成并上线（国家/大洲筛选 + 默认全量展示）

- 迁移 `supabase/migrations/0162_jobs_country_filter_counts.sql` 已应用生产：RPC `job_country_filter_counts()` / `job_unplaced_count()`。PostgREST 不支持 GROUP BY，所以用两个小聚合函数；**口径与列表查询严格一致**（`is_active and display_status in ('listed','enriched')`），否则 facet 数量会和结果数漂移。
- `/api/jobs`：
  - **默认 `region_scope` 从 `target` 改成 `all`**（D5）；`region_scope=target` 保留为显式可选。
  - 新增 `country=US,CA`（可重复、可逗号分隔）、`continent=europe`（可重复）；两者同时传是**取交集**（前端保证不会同时传）。
  - 新列只在 `jobs_v3`：归档路径（`status=closed|all` 读 `public.jobs`）自动跳过；读切换关闭/迁移未就绪时通过 `countryIndex` 标志 + `42703/PGRST204` 识别**单独降级**，不会 500。
- 新增 `/api/jobs/filters`：158 个国家/地区 facet（`continent` / `country_code` / `country_name` / `jobs`）+ 6 大洲汇总 + `unplaced`，进程内 10 min 缓存；国家名在接口层做 Title Case（taxonomy 里存的是小写 token）。
- 前端：`src/components/job-geo-filter.tsx`（新，188 行）+ `/jobs` 筛选抽屉「地区」区改造：
  - 大洲 chips（全部 + 6 大洲，带岗位数）→ 可搜索、按大洲分组、可滚动的国家多选（带岗位数）→ 「未归属地区 N」灰条提示。
  - facets 接口失败或返回 `unavailable` 时**自动退回**旧的 7 个固定目标地区 chips，页面其他部分不受影响。
  - 大洲与国家两级互斥（选大洲清空国家、反之亦然），后端 AND 语义下不会出现「欧洲 + 美国 = 空」。
  - 挂载时只拉一次 facets；选中项进 `activeFilterCount` / 汇总标签 / 重置 / 页码归零逻辑。
- 部署：commit `ee5e0ef`，17:13:53 smoke `health=200 login_form=1 admin=307 analytics_unauth=401`；`/jobs` 页面 200、服务 active。
- 端到端验证（临时账号走本地 GoTrue 取 token，验完即删；不触碰真实用户）：
  - `/api/jobs/filters` 200 → 大洲 `north_america 232,340 / europe 37,255 / asia 25,541 / oceania 5,893 / south_america 3,735 / africa 719`；国家 `US 220,638 / GB 17,246 / IN 11,119 / CA 9,934 / AU 5,684`；`unplaced 17,904`、`total 323,387`。
  - 默认 `/api/jobs` 首屏已返回**新加坡、澳洲远程、英国 Selfridges** 等非目标地区岗位 → 全量展示生效。
  - `country=US` → 全部美国地区；`continent=europe` → 西班牙 / Europe-Remote；`country=IN` → Bengaluru / Pune / Hyderabad。抽样 100% 命中。
  - 未登录访问 `/api/jobs/filters` → 401 `AUTH_REQUIRED`（与列表接口同一道登录门槛）。
- 已知/未做：`region_scope=target` 目前没有前端入口（AI 选岗仍用目标市场口径，按决策 4 保持不变）；facet 数量是**全局**数量，不随其他筛选条件联动（避免额外一次聚合查询，可后续按需加）。

### 2026-11-26 · D4-a 完成：国家级维度 `0161_job_country_taxonomy`（迁移已上生产）

- 新增迁移 `supabase/migrations/0161_job_country_taxonomy.sql`（约 110 KB，含种子）：
  - `public.job_country_taxonomy`（1,610 行）：`country` / `country_iso` / `alias` / `city` / `state` 五类 token → `country_code` + `continent`。用 `kind` 区分真实冲突：`georgia` 既是美国州又是国家、`in` 既是 Indiana 又是 India 的 ISO-2。迁移内先 `delete` 再全量灌种子，保证重复执行不会留下过期 token。
  - `public.job_location_normalize(text)`：小写 + 去重音 + **去点号**（`st. louis`→`st louis`、`u.s.a.`→`usa`）+ 折叠空白。
  - `public.job_country_code(text)`：分层解析器。`region` 的实际形态远超“城市+国家”：Workday 式 `US-CT-EAST HARTFORD…`/`CA-QC-LONGUEUIL…`/`IN-KA-BENGALURU…`、`Remote - Canada`、`Greater Seattle Area`、`USA.VA.Reston`、街道地址+邮编、`Singapore  Singapore`，所以顺序是：带前导国家标记 → 括号 ISO-2 → 去噪切段（州前缀 `ut:`、邮编、`(Headquarters)`、`office/hq/area/metro/state` 后缀剥两遍、`greater/all of/hybrid/remote/home based` 前缀、空格分隔符切分）→ 末段国家（**若该 token 同时是州名则跳过**，`London, United Kingdom` 不能变成 London, Ontario）→ 城市右→左 → 州/邮编（末段或末词，如 `Baldwin NY`；两字母 `in/ca/de/il` 由城市一致性裁决：`Bangalore, IN`=印度、`Irvine, CA`=美国）→ 词级国家/双词地名/双词城市（`Mississauga Ontario Canada`、`Kowloon  Hong Kong`、`San Francisco or Palo Alto`）→ 段级兜底 → 显式 `us/uk/uae` 标记。
  - `public.job_region_continent(text)`：只判大洲的兜底（`North America`、`Asia Pacific`、`Middle East`）；EMEA/APAC/LATAM/Americas 这类跨洲分组**故意返回 NULL**，不猜。
  - **列只加在 `public.jobs_v3`**，没加 `public.jobs`：0149 影子触发器是**按位**`insert into jobs_v3 select n.*, lane, closure_evidence`，给 `jobs` 加列会让 v3 尾部三列整体错位、静默打断全部影子写（处理器只 warn）。新列追加在 `canonical_job_id` 之后，由 BEFORE 触发器填。`jobs` 侧留到 C2 与“显式列影子”一起改。
  - `jobs_sync_country_code`（BEFORE INSERT OR UPDATE OF region，仅 v3）+ 两个 `is_active` 部分索引 `(country_code, created_at desc, id desc)` / `(continent, …)`；`jobs_listing_v3` 重建（`select v.*` 在视图创建时已冻结，且新列落在 `region_market` 前面，`CREATE OR REPLACE VIEW` 不能换序，故 drop+create；已确认无依赖对象）。
- 验证方式：`tmp/dryrun-0161.py` 在**生产库里的临时库** 建同构 `jobs`/`jobs_v3` 后整篇执行迁移，再用 118 条断言跑解析器 —— **118/118 通过**，临时库自动删除。断言覆盖真实生产 top-unresolved 字符串（`New York City`、`Greater Seattle Area`、`SG - Singapore`、`Mississauga Ontario Canada`、`Remote - Canada`、`CA-QC-LONGUEUIL…`、`USA.VA.Reston`、`Baldwin NY`、`Columbia, MO (Headquarters)`、`Soho Beach House Miami, 4385 Collins Ave, Miami Beach, FL 33140` 等）。
- 生产应用（4 次迭代，全部幂等重跑）：`docker exec -i … psql -f -`，每次 rc=0；最终 `job_country_code` 在**活跃且 region 非空**的 306,553 行上解析出 290,481（**94.7%**），其中 `unresolved_no_country_expected` 6,800（`Remote`/`Worldwide`/`Home based - EMEA`/`Location TBD` 等**本就该 NULL**）、`unresolved_genuine_miss` 9,603。最大单条残差是 `Prolific Expert Network, Remote`（4,039 行，公司名+Remote，本就无国家）。
- 待办（D4-b）：`scripts/jobs-country-backfill.sql` + `.sh` 已写好但**尚未跑**——等 D3 全量 reconcile 结束再跑（reconcile 的影子写已自动为新写入行填 `country_code`，回填只需处理迁移前的存量）；随后才是 API `country=`/`continent=`、`/api/jobs/filters` 与前端大洲多选。

### 2026-11-26 · P0 磁盘清洁执行成功（主站）

- 清理前 `/dev/vda2 50G 41G used 6.2G free 87%` → **清理后 `50G 32G used 16G free 67%`**（+9.8 G）。执行脚本 `tmp/p0-execute.py`，全程 RC=0，日志 `tmp/p0-execute.log.txt`。
- P0-A：`journalctl --vacuum-size=300M` 释放 **2.6 G**（现 296 M）；nginx 轮转日志全部 gzip，`/var/log` → **492 M**；`/var/log/btmp` + `btmp.1` 截断为 0。
- P0-B：`/opt/liorvix-backups` **5.7 G → 2.2 G**。按“只留最新 + 上一份 + pre-v3 切换 dump”删 10 个（sha256 记在日志里）。保留三份：
  - `liorvix-20261126-032401.dump` 1.2 G sha256 `db569967df6500a6426bb7ebea27795b185667e12cae725fff5d70fdad246276`，`pg_restore --list` 1379 项
  - `liorvix-20261125-032535.dump` 423 M sha256 `959b7cd2833ca025ab0e63c17a2c3584f434173e3588059e2206d2c4dcd69708`，1305 项
  - `jobs-v3-pre-20261125-040722.dump` 449 M sha256 `6320a3e9f2cea0c9acb754cdd8a7538c70565e35a376c4ed2d0124269edba2df`，1637 项
  - 举证方式：`sudo -n cat <dump> | sudo -n docker exec -i ... pg_restore --list`（直接重定向会因 0600 权限拿到 0 条目）
- P0-C：`/opt` 四个陈旧目录（1.4 G+1.3 G+1.4 G+2.0 G）与 4 个 tarball（284 M/41 M/40 M/20 M）已删。
- P0-D：`docker image prune -f` → 0 B（无 dangling image，符合预期）。
- 收尾核验：`systemctl is-active liorvix` = active；`/`、`/jobs`、`/ai-match` 全 200；5 个 supabase 容器 running。

### 2026-11-26 · D2 完成：`JOBS_FEED_REGION_FILTER` 开关（`e906971`，已部署生产）

- `src/lib/job-region-scope.ts` 新增 `RegionFilterMode = 'target'|'all'|'count'` 与 `regionFilterMode()` / `regionFilterDisabled()`；**默认 `target` 保持历史行为**，配置写错不会静默改变入库集合。
- `src/lib/jobs-feed.ts`：`buildJobRecord` 与 `normalizeSkipReason` 两处地区拦截都改为 `if (!regionFilterDisabled() && !isTargetRegion(...))`；新增 `regionFilteredCountryKey()` 与 `recordRegionFilteredCountry()`，仅 `count` 模式把被丢弃记录按国家/城市分桶（每页日志只打 top 25，直方图最多 400 键，超出归 `(other)`）。
- `src/lib/job-feed-orchestrator.ts`：跨页聚合 `region_filtered_by_country`、回传 `region_filter_mode`，日志行做 top-25 截断。
- 新增 `scripts/test-job-feed-region-filter.ts`（模式解析/默认回退/两处拦截在位/分桶键/编排器聚合），`npx tsx` → **region filter contract ok**；`npx tsc --noEmit` 仅剩 `.next/dev/types/app/probe-plain` 历史产物错误。
- 部署：`sudo /usr/local/bin/liorvix-deploy e906971`，smoke `health=200 login_form=1 admin=307 analytics_unauth=401`，16:09:55 重启后 `journalctl` 已出现 `"region_filter_mode":"target"→"all"`。

### 2026-11-26 · D1 完成：`count` 模式实测被地区过滤掉的量级

- 以 `JOBS_FEED_REGION_FILTER=count` 跑 **40 页 reconcile**（每页 500）：**received 40,000 / upserted 26,118 / outside_target_region 13,882 = 34.7%**。
- 被丢弃的 top 国家/城市：india 1,102、brazil 382、germany 344、spain 341、paris 332、france 298、**california 259**、switzerland 244、**virginia 237**、netherlands 230、ireland 227、**georgia 217**、remote 191、malaysia 183、**louisiana 168**、philippines 163、**oklahoma 141**、**maryland 138**、tokyo 137、italy 135。
- **关键发现（计划外，影响 D3/D4）**：被过滤集合里约 1/4 是美国岗位——feed 的 `country` 字段常直接写州全名（california/virginia/georgia/louisiana/oklahoma/maryland/arizona/new jersey/utah/texas…）或 `remote`/`various locations`，而 JS 侧 `TARGET_PATTERNS` 只认州缩写与少数城市，于是这些美国岗位被误判为非目标地区。`all` 模式会连带把这些美国岗位收回来，收益大于原计划的“补齐 ATS gap ≈ 59,340”。
- 另记一处已知偏差：JS 侧仍把裸 `IN` 当 Indiana（`Bangalore, IN` 会被误留），SQL 侧 `0160` 已用 `([^a-z]|$)` + 城市段守卫修掉；本项不在 D2 范围，`count` 直方图即为后续 D4 的输入。

### 2026-11-26 · D3 启动：`all` 模式全量 reconcile（进行中）

- `.env.local` 备份 `/opt/liorvix/.env.local.pre-region-all`，追加 `JOBS_FEED_REGION_FILTER=all`，16:09:55 重启；运行中进程日志确认 `"region_filter_mode":"all"`、`skipped_by_reason` 为空。
- 清空 `job_sync_state.reconcile_*`（`collector_feed`）后，以 `JOBS_ALLOW_FULL_RECONCILE=true` 起 detached 全量 reconcile（`/tmp/d3-reconcile.out`）。
- 启动基线：`jobs` total 383,184 / active 261,260 / ats_active 149,997 / legacy_active 111,263 / active_target 244,458；磁盘 16 G free。
- 运行期间增量 worker 会因共享租约失败若干次（预期，reconcile 自己持续在推进 upstream watermark）；跑完后需核验 active/ats_active 增量、`matches_target_region` 分布与磁盘。

### 2026-11-26 · P1 扩量：1,500 → 3,007 board（open-ats-feed 长尾探测 + 三批导入）

**新增工具（此前仓库里缺失）**
- `scripts/probe-ats-boards.cjs`：候选 CSV → 官方 ATS JSON 接口探测（GH/Ashby/Lever）→ robots 证据 → 最多 50 条地点抽样 → JSONL 证据 + summary + quarantine + active CSV。支持 `--fixture` 离线夹具、`--resume` 断点续跑、`--limit`、`--concurrency`。
- `scripts/test-probe-ats-boards.cjs`：22 项契约（去重、active/empty/not_found/blocked/error 六态、robots allow/disallow/401-fallback、sha256 证据、冻结写盘）。`node scripts/test-probe-ats-boards.cjs` → **probe contract ok**。
- `scripts/freeze-ats-boards.cjs`：探测 JSONL → 冻结 CSV（列与 `data/p1-boards.csv` 同构）+ sha256 冻结报告；自动补公司名（GH `api_name` / board 页 `page_title` / token 兜底）、与上游 `ats_boards`+`companies` 去重、按 vendor 能力自动生成 board/api URL。

**候选池**：`tmp/boards/candidates-p1-remaining4.csv` 162 个未用（去掉已上线 1,500）＋ `tmp/boards/all.csv` 长尾筛出 GH/Ashby/Lever **9,809 个**（另外 6,855 个 breezy/recruitee/teamtailor 上游 `bulk_boards` 不支持，直接排除）。

**探测结果**：batch1 162 → 147 active / 10 empty / 4 not_found / 1 error；长尾 9,809 → **8,713 active**（88.8%）/ 649 empty / 433 not_found / 14 error。可冻结（target_ratio≥0.5 且 postings≥3、去掉已登记）= **5,983**，预估目标地区岗位 **90,491**。总耗时约 20 分钟（concurrency 8–10）。

**冻结**：取前 1,507 个，`data/p2-boards.csv`（sha256 `62ec3d861d2c67b72c20635ce5be2c0cdd68d9a7443a497a7d429f29e284031c`，518,041 B）：
- vendor GH 798 / Ashby 461 / Lever 248；tier S 8 / A 38 / B 409 / C 1,052
- 公司名来源 `api_name` 798 / `page_title` 361 / `token` 348；**robots 100% allow**
- 0 重复 `(vendor,token)`、0 重复公司名、0 缺名；`posting_count` 合计 66,015、`target_count` 合计 38,088
- 抓出并修掉的 bug：`titleFromHtml` 最初会产出 `Careers at KKR` / `Kaseya Careers` / `Internal Job Board` / `LP Careers Page` 这类名字；加了 `cleanCompanyName()` 统一清洗（去前缀/后缀/纯通用词）后剩 4 个短名（`1x`/`Ro`/`H1`/`LP`，都是真实公司名）

**导入（踩坑记录）**：`docker exec ... python -m app.bulk_boards --csv /tmp/x.csv` 读的是**容器内** `/tmp`，SFTP 传到宿主 `/tmp` 会 `FileNotFoundError`。必须 `docker cp /tmp/x.csv global-jobs-bulk-worker-1:/tmp/x.csv` 再校验容器内 sha256（本次 P1 之所以没踩到，是当时走了别的落地方式）。

三批导入，每批先 dry-run：
- batch1 500（GH 272 / Lever 93 / Ashby 135）→ dry-run `new_company=500 board_new=500` → apply → active **1,500 → 2,000**
- batch2 500（GH 274 / Ashby 149 / Lever 77）→ active **2,000 → 2,500**
- batch3 507（GH 252 / Ashby 177 / Lever 78）→ active **2,500 → 3,007**

**验收（每批后实测）**：`ats_boards` 3,007 全 active，`consecutive_failures>0` = **0**；近 30 分钟 `board_poll_runs` 1,531+329+237 次 success、**0 failed**；美国站 active **222,473 → 258,739（+36,266，+16.3%）**、默认目录可见 **242,086**；feed lag 峰值 8.6min、回落到 **4.5min**；reconcile `missing/extra/field_mismatches/missing_evidence/read_index_gaps` 全 0；`/ /jobs /ai-match` 全 200；30 分钟仅 1 条 error（`Server Reference ID did not match` —— 与岗位链路无关的 Next.js RSC 请求）；磁盘剩 **5.8 GB**（`jobs` 5,498 MB / `jobs_v3` 3,501 MB）。

**已知观察点（不阻塞，但要盯）**：
1. **feed lag 从 2.8min 抬到 7–8min**：board 数翻倍后上游首轮全量同步页数变多（`incremental` 单页 500 行 / `write_duration_ms` 4.2–4.5s / 10 个 write batch），仍在 15min 停止线内。若持续 >10min，考虑把 `JOBS_SYNC_INTERVAL_MINUTES` 从 5 调小或增大单页行数。
2. **磁盘 5.8 GB**：`jobs_v3` 从 3,344 → 3,501 MB（仍在长），`jobs` 稳定在 5,500 MB。做方案 B 前需要先 `vacuum full` 或归档关闭行（见 `docs/job-acquisition-write-switch-design.md` §6）。
3. **方案 B 两个硬阻塞已定位**：`jobs_v3` 上**没有任何业务触发器**（`matches_target_region` / `job_ai_match_scopes` / `company_config_id` 都不会自动维护，直写会让新岗位 flag 为 NULL → 目录里看不见），且 `jobs_v3_id_seq` 的 `last_value=325,404` 落后于 `max(id)=382,313`（直写会撞主键）。详见设计文档 §3.1/§3.2。

**回滚**：`update ats_boards set status='paused' where token in (...)` 或按 `created_at` 批次回退；岗位由上游 close 流程自然收缩。

### 2026-11-26 · P0 地区识别修复：默认目录可见 60% → 92.7%（+72,931 条）

**问题量化（修复前实测）**：active 222,432 条中，默认目录（`matches_target_region=true`）只有 **133,399（60%）**；`region_market` 为 NULL 的 **70,894（31.9%）**。其中 41,441 条是标准美国地址——ATS 返回 `Bastrop, TX` / `Phoenix, AZ` / `Boise, ID - Main Site` 这类格式，而库里的两个函数都不认美国州代码。

**根因**：两个 SQL 函数各写一套关键词表且互相漂移——
- `public.job_region_matches_target(region)`（BEFORE 触发器算 `matches_target_region`）：只有 88 个国家/城市关键词，**没有任何州代码**；`%USA%` 也匹配不到 `City, US`。
- `public.ai_match_region_scope(value)`（`jobs_listing_v3.region_market` + `job_ai_match_scopes`）：有 `(^|[^a-z])us([^a-z]|$)` 但没有州代码、没有重音折叠。

**修复**（迁移 `supabase/migrations/0160_job_region_scope_state_codes.sql`）：
1. `ai_match_region_scope` 重写为 7 段判定：① 国家前缀排除（`France > Rungis : Miami Building` 不是美国岗）→ ② 非 ISO 国家码的美国州/属地码（AK/CT/DC/FL/HI/IA/KS/KY/ME/MI/MN/NC/ND/NH/NJ/NM/NV/NY/OH/OK/OR/RI/TX/UT/VT/WA/WI/WV/WY/PR/GU/VI/AS/MP）→ ③ 显式 US/North America/ANZ → ④ 原城市白名单 → ⑤ 歧义州码（AL/AZ/AR/CA/CO/DE/GA/ID/IL/LA/MA/MD/MO/MT/NE/PA/SC/SD/TN/VA）：要求 `[^,]{3,}, ST` 的城市段 + 排除印度/欧洲/以色列/亚洲/加拿大城市词 + 排除 `City, XX, 国家码` 三段式（`Nieuwegein, UT, nl`）；另有 `translate()` 重音折叠（`Montréal, Qc`）。印度 `, IN` 保守不判美国（避免 Bangalore/Pune 混入）。
2. `job_region_matches_target` = 原 88 关键词 **OR** `ai_match_region_scope(region) is not null` → **单调扩张，任何原本可见的行不会变不可见**。

**干跑**：4 轮只读事务（`begin; create function tmp_*; ... rollback`）。第 1 轮发现 PostgreSQL ARE 里 `\b` 是退格不是词边界（导致州码规则全不命中）；改用 `([^a-z]|$)`。第 2 轮暴露误判（`Nieuwegein, UT, nl` → 加拿大、`Wiesbaden, HE, de` → 美国、`LUCKNOW, IN` → 美国）；第 3 轮收缩为「非 ISO 州码」得 +43,974；第 4 轮加入歧义码守卫后得到 **+72,896**，随机 50 条抽样全部为美国地址（`Hawthorne, CA`、`Starbase, TX`、`Boise, ID - ID1`…）、foreign 探测 1,186 条逐条检查均为多地区 US 岗（`Canada; United States`、`Vancouver, WA`）。

**回填**：`scripts/jobs-region-backfill.sql`（`set region = region` 借 BEFORE 触发器重算 flag，AFTER 触发器同步 `job_ai_match_scopes`，shadow 触发器同步 `jobs_v3`），20 批 × 5,000，实测每批 ~5s，共更新 **90,368 行**（含 inactive 历史行），`remaining_mismatches=0`。

**结果**：`catalog_total=222,432` → `catalog_visible=206,330`（**92.7%，原 60%**）；`catalog_us=179,948`；lane 覆盖率 ATS 96.6%、legacy 88.9%；`job_ai_match_scopes` 313,519 行（us 270,543 / uk 18,544 / canada 10,938 / singapore 7,566 / australia 3,887 / hong_kong 2,041）；`v3 vs jobs flag parity = 0`；reconcile `missing/extra/field_mismatches/missing_evidence/read_index_gaps` 全 0；四个页面 200；全表 `count(*)` 从 3.7s 降到 **35ms**（走 `jobs_v3` partial index，函数改动没有拖慢读）。

**回滚**：迁移文件底部保留两个旧函数定义原文；恢复后重跑同一个回填脚本即可把 flag 收缩回原状（脚本双向幂等）。仍未覆盖（有意）：印度岗位 4,000+（非目标地区，正确保持隐藏）、`Indianapolis, IN` 178 条（`IN` 同时是 Indiana/India，保守不动）、`CA-QC-…` 130 条。

### 2026-11-26 · 🔴 生产切读已执行（方案 A）+ P1 1,000 board 全部导入

用户明确要求“不用等到那个时候，现在就开始”，因此两个闸门都提前执行。

**任务②（v3 切读）— 已切，运行正常**

- 切前 precheck：6 项 PASS（`reconcile_invariants all_zero`、`feed_age 1.62min`、`active_rows_match live 200,637=200,637`、`read_index_gaps=0`、`column_audit 全 56 列一致`、`dlq_pending=0`），唯一 FAIL 是 `evidence_24h WAITING`（当时干净 19.3h/24h）——按用户授权提前执行。
- 执行：备份 `/opt/liorvix/.env.local.pre-v3-cutover` → 追加 `JOBS_READ_SOURCE=v3` → `systemctl restart liorvix` → `active`。
- **进程级证据**：`/proc/<MainPID>/environ` 含 `JOBS_READ_SOURCE=v3`（`NODE_ENV=production`、`JOBS_AUTO_WORKER=true` 不变）。
- **读路径证据**：12 次 `/api/interview/jobs` 后 `jobs_v3.idx_scan` 367,626→367,629、`seq_scan` 5051→5052；`jobs.seq_scan` 不动 → 读确实走 v3。
- **数据等价证据（exact 计数）**：`jobs_listing` vs `jobs_listing_v3` 同为 **200,637**；加 `matches_target_region=eq.true` 同为 **117,442**。注意 `count=planned` 估算旧表给 97,253、v3 给 200,870——旧表统计信息已经严重失真，切读后统计卡片反而更准。
- 切后冒烟：`/` 200、鉴权路由 401、`/api/interview/jobs` 200、`/api/health` 200；20 分钟 0 error；对账仍 `missing/extra/field_mismatches/missing_evidence/read_index_gaps` 全 0，feed age 3.7min。
- 回滚：`sed -i '/^JOBS_READ_SOURCE=/d'` + restart，10 分钟内。

**任务①（P1 扩量）— 1,000 个 board 全部进生产（两批）**

- 用户直接授权“现在先导入 500，然后再第二批”，跳过等 48h。执行前 G2 实测（38.5h 处）：成功率 **99.944%**（62,643 run / 35 failed）、board P95 **25.6min**、误关（修正口径）**0**、重复 **0**、active board 500、OPEN 312,506。
- `data/p1-boards.csv` 上传上游 `/tmp`，sha256 校验 `a9b982a5…6ffe` 一致（1,000 行 + 表头）。
- 第一批 500（全是 greenhouse）：`bulk_boards --csv /tmp/p1-boards.csv --apply --limit 500` → active **500 → 1,000**；25 分钟内 GH 1,198 次轮询 / **0 失败**、900 个 board 全部拿到 `last_ok_at`、P95 17.5min。
- **踩坑：`--limit` 是「取 CSV 前 N 行」，不是「新建 N 个」**。第二批若重跑同一个 CSV，会再读前 500 行、全部命中已有 board → 新建 0 个（实测 active 仍 1,000）。改成导 501–1000 行切片（`tmp/p1-boards-b2.csv`，252 ashby + 130 greenhouse + 118 lever）后成功：active **1,000 → 1,500**（GH 1,030 / Ashby 252 / Lever 218）。
- **Ashby 首次进生产**：导入后 8 分钟内 252 个 ashby board 有 237 个已 `last_ok_at`、0 failing、238 次轮询 / 0 失败、avg 2.22s；`last_error` 全空 → vendor 适配正常（live `connectors.py` 有 `AshbyConnector`，`bulk_poll.py` 走 `{"board_name": token}`，`VENDOR_SPACING` ashby 0.5s）。
- 三 vendor 导入后 8 分钟：527 次轮询（ashby 238 / GH 173 / Lever 116）、**0 失败**。
- **效果**：美国站 active 岗位 **200,637 → 215,916（+15,279，+7.6%）**，用时约 1 小时（新 board 首轮全量同步）。

### 2026-11-26 · 切读前发现“关闭档案”缺口并加守卫

- `jobs_v3` 只有 **203** 条 inactive 行，`public.jobs` 有 **122,112** 条历史关闭记录——v3 回填只覆盖 active 岗位。详情接口本来 `.eq('is_active', true)`，行为不变；但 `/api/jobs?status=closed|all` 切到 v3 会瞬间返回空档案。
- 已加守卫（`59d28a5`）：`status=closed|all` 固定读 `public.jobs`，并在 `scripts/test-job-read-source.ts` 里锁住这条分支，防止以后有人把档案也切到影子表。回填 12.2 万行（约 +1.5 GB）是另一条可选路线，不阻塞方案 A。
- 顺手确认：全站没有任何前端/接口用 `status=closed|all` 查目录，关闭岗位的详情页今天就已经 404，所以切读对用户可见行为无影响。

### 2026-11-26 · 两个任务合并检查（37.6h / 18.5h）

- 任务②（v3）：active **200,674**（16 小时净增 1,370），`missing/extra/field_mismatches/missing_evidence/read_index_gaps` 全 0，feed age 3.6min，DLQ 0；24h 证据 **clean 18.5h/24h**、218 条样本、`max_feed_age 7.88min`、无 ALERT、无 coverage gap；到点 **11-26 15:11 +08**。生产 `59d28a5`（回滚 `c8650c7`）。`jobs` 5.3 GB / `jobs_v3` 2.5 GB / 库 8.1 GB / 磁盘剩 9.0 GB。
- 生产 16h 内 9 条 error 全是 `Server Reference ID did not match`（页面 server-action 校验），与岗位链路无关。
- 任务①（上游）：G2 观察 **37.6/48h**，成功率 **99.935%**（61,303 run / 35 failed）、board P95 **23.0 min**（已从 30.1 回落）、500 board / 125,197 岗位、24h 新增 6,132 岗位、vendor 失败 greenhouse 0 / lever 0.15%。
- **G2 “误关”口径再修**：窗口内共 6,667 条 CLOSED，其中 6,654 条是旧连接器车道（`source_key` 为空）历史式关闭、`missing_streak` 恒 0——按新口径会得出“6,654 条误关”的假警报。正确口径是「窗口内 + ATS 车道 + `missing_streak < 12`」：实测 **0**（ATS 车道窗口内关闭 13 条，全部 `missing_streak ≥ 12`，有连续缺席证据）。

### 2026-11-25 · G2 现状实测 + 误关口径修正

- G2 观察已跑 21.4/48h：**成功率 99.914%**（34,695 run / 30 failed）、board P95 `last_ok_at` **30.1 min**、重复 0、US active 199,304（`source_key` 覆盖 500）、feed lag 1 min、vendor 失败率 lever 0.64% / greenhouse 0.013%——除 P95 卡在阈值边缘外全部达标。
- **发现 G2 原查询会误判**：`count(status='CLOSED' and source_key is not null)=8` 原口径直接算“误关”，但查证这 8 条全是 `greenhouse:doordashusa`，`missing_streak` 52–67（相当于连续 14 小时全量 200 快照里都不存在），`closed_at` 11-24 16:48Z/23:10Z——是**正常下架**。已把 G2 口径改成 `closed_without_evidence = count(missing_streak < 12)`，并写明原因，避免明天判 G2 时因为正常下架被误判为不通过。
- P95 30.1 min 的结构性原因：132 个 board 配置 `poll_interval_seconds=1800`，P95 必然贴着 30 min。要么放宽阈值到 35 min，要么把 Tier C 的 1800s 降到 1200s（后者增加 request 量，G2 前不动）。

### 2026-11-25 · 读路径覆盖补齐（切读前必须）

- 审计发现切读会“只切一半”：只有列表/详情/stats/open 四个入口用了 `jobReadTable()`，收藏、投递记录、dashboard、AI 匹配、AI 优化、面试、JD 检索等 20 处仍硬编码 `jobs`。已全部改成开关（列表页 `jobListingReadTable`，其余 `jobReadTable`），`c8650c7` 部署，冒烟 `health=200 / 鉴权路由 401 / /api/interview/jobs 200 / search-jd 405(POST-only)`、无 error 日志、feed 两轮 success、对账仍全 0。
- 边界写进 [scripts/test-job-read-source.ts](scripts/test-job-read-source.ts)：受控读文件必须含 `jobReadTable()`；写路径/生命周期 worker/admin 运维文件**不许**出现它（防止 `JOBS_READ_SOURCE=v3` 把 upsert 或关岗写进影子表）；open 路由必须“读走开关、关岗写仍进 `jobs`”；开关必须按调用读 env，不能模块加载时缓存。
- `jobs/[id]`、`jobs/batch`、`generate-*`、`fetch-descriptions`、`check-sponsor`、`sync-techmap`、`admin/job-rotation`、`admin/job-field-quality`、`health` 保持旧表——它们要么写、要么是运维/admin 视角，切读不该影响它们。
- 过程中两次踩 CRLF：`write_text`/`edit` 会把整文件行尾从 CRLF 改成 LF，diff 直接变成全文件重写。最终用字节级 patch（检测原文件 `\r\n` 后写入对应行尾）才得到每文件 3–5 行的干净 diff；`tsc --noEmit` 通过。

### 2026-11-25 · 24h 证据脚本加夹具测试

- 24h 证据是切读的停止线，但 `jobs-v3-evidence.sh` 本身没被测过：判错就是“脏数据也 PASS”或“永远 WAITING”。新增 [scripts/test-jobs-v3-evidence.sh](scripts/test-jobs-v3-evidence.sh)，在 Linux 上合成 7 组日志夹具，**7/7 通过**：
  1. 25h 全干净 → `verdict=PASS` exit 0；
  2. 只有 12h → `WAITING clean_streak_shorter_than_window` exit 1；
  3. 中间一条 `field_mismatches=3` → `samples_breaking_streak=1`，连续段从该点重启；
  4. 一条 `feed_age_minutes=42` → 同样断streak，并报出 `max_feed_age_minutes=42.00`；
  5. 只有 `ALERT` 行、指标全干净 → `FAIL alert_without_metric_break`（不会误判成 WAITING）；
  6. 空日志 → `NOT_READY no_samples_in_window` exit 2；
  7. 钉住基线时，**基线之前的坏样本必须被忽略**（26h 前的 drift 行不进窗口，`samples_breaking_streak=0`、`verdict=PASS`）——这正是我们 07:11:43Z 之前误报样本的处理方式。
- 测试需要 `sh`/`awk`/GNU date，Windows 开发机跑不了，标注为在生产机执行。

### 2026-11-25 · 证据日志保留方式核实

- 担心“24h 证据会不会被日志轮转清零”，核实结果：`liorvix-jobs-v3-reconcile.service` 是 `append:` 追加写，`/etc/logrotate.conf`、`/etc/logrotate.d/*`、`tmpfiles.d` 都没有匹配该文件的规则 → **只增不减**（约 7 KB/天，32 行 ≈ 2.3h 历史）。24h/48h 窗口能自然累积；但手工清空/改名会让证据从零重算，这一点已写进手册。
- 顺带明确时间线：24h 证据到 **11-26 15:11 +08**，R26 的 48h 观察随之到 **11-27 15:11 +08**；P1 1,500 board 最早只能排在 11-27 之后，且仍需你确认。

### 2026-11-25 · 一键切换前置门禁（precheck）

- 新增 [scripts/jobs-v3-cutover-precheck.sh](scripts/jobs-v3-cutover-precheck.sh)：一条只读命令跑完 T-1 全部检查（对账不变量全 0、feed 新鲜度 <15min、`source_active == jobs_v3` active、`read_index_gaps=0`、56 列全量一致、DLQ pending=0、24h 证据 `verdict=PASS`），输出 `VERDICT READY_TO_CUT_OVER` 或 `NOT_READY failures=N`。
- 线上实测：6 项 PASS、1 项 `FAIL evidence_24h verdict=WAITING reason=clean_streak_shorter_than_window` → `NOT_READY failures=1`，正是“其余都就绪、只等 24h 证据”的预期状态。
- 两处小坑已修并写进测试：`jobs-v3-evidence.sh` 部署后没有 +x（要用 `-f` + `sh` 调）；`docker exec` 缺 `-i` 会让 psql 空跑并假成功。
- 手册第 1 节改成“先跑这一条”，手工命令保留在下面备查。

### 2026-11-25 · 全列审计与投影级等价

- Watchdog 每 tick 只比 8 列（title/company/region/display_status/source_key/job_url/apply_url/is_active），掉别的列不会报警。新增 [scripts/jobs-v3-column-audit.sh](scripts/jobs-v3-column-audit.sh)：按 `information_schema` 枚举 `jobs` 与 `jobs_v3` 的**全部 56 个共享列**，逐列 `is distinct from` 比对 active 行，实测 `total_mismatches=0`，非零则 `raise exception` 并 exit 1；已随 `f4df19a` 部署到 `/opt/liorvix/scripts/`，线上跑通 exit 0。
- 脚本第一版有个假 OK：`docker exec` 少了 `-i`，psql 收不到 stdin、零输出还 exit 0，打出“全部一致”。已修，并把这条写进测试（`docker exec -i` 必须在、无 `-i` 形式不许回来）。
- 幂等负向验证：临时表复制 500 行、改 1 行 title/posted_at，`is distinct from` 计数分别命中 1，证明比对逻辑真的能抓差异。
- 投影级等价：用 `/api/jobs` 的真实 `DETAIL_COLUMNS`/`SUMMARY_COLUMNS` 加默认筛选请求两个视图，**40 行、312,433 / 238,735 字节逐字节相同**，id 顺序也一致。
- `/api/jobs/stats` 走的是表级 `count=planned`：`matches_target_region` 真实值 116,317，`jobs` 估算 123,791（+6.4%）、`jobs_v3` 估算 118,239（+1.7%）；切读后统计卡片的“总量”会小幅变小但更准。
- 部署 `f4df19a` 时踩到第二个洞：上次 dev 模式预演把 `/opt/liorvix/next-env.d.ts` 改成了 `.next/dev/types/routes.d.ts`，导致 deploy 报“工作区有未提交改动”。`git checkout -- next-env.d.ts` 后重新部署成功（冒烟 health=200 login_form=1 admin=307 analytics_unauth=401，回滚点 `19ec486`）。手册 §2.5 已补这条。

### 2026-11-25 · 切换预演与两个“第二实例”陷阱

- 用 `PORT=5011 JOBS_READ_SOURCE=v3 node dist/server.js` 起第二实例做预演，发现两个坑并写进手册：
  1) 没带 `NODE_ENV=production` → 以 dev 模式启动，`/api/*` 行为与线上不一致（实测 `/api/jobs` 返回 200，而线上同请求 401），预演结果不可作数；
  2) 没带 `JOBS_AUTO_WORKER=false`/`JOBS_SYNC_DISABLED=true` → 第二实例会起第二个 feed worker，日志里可见它独立跑完一轮 `upserted: 4`，与线上 worker 抢同一批游标。
- 已杀掉预演进程（pid 933377），`5011` 端口释放；事后对账 `missing=0 extra=0 field_mismatches=0`、feed 正常，未发现数据影响。
- 结论：方案 A 的技术前置已齐（读路径代码 + 0157 索引 + 视图等价 + 计数器验证法），剩的就是 24h 证据到点。

### 2026-11-25 · v3 读路径索引补齐（切换前置条件）

- 发现切换读之前没人量过的东西：**`jobs` 有 39 个读路径索引，`jobs_v3` 只有 7 个**。实测 `region_market=us` 精确计数：`jobs_listing` ~75ms、`jobs_listing_v3` **~930ms（12 倍）**。如果现在切读，默认列表和每次筛选都会变慢，还可能触发 statement timeout。
- 迁移 `0157_jobs_v3_read_indexes.sql` 补齐 15 个表达式/部分索引（region_market、region_group、created/updated 排序、target-region、job_type、sponsorship、title/company trgm 等）。因为影子触发器在 feed 事务里写 `jobs_v3`，用 `concurrently` 建（24.8s，未阻塞写入）。
- 补齐后同一查询 **56–110ms**；`direction=SDE`、`display_status in (...)`、`title ilike` 等计划型查询 2ms 级，与旧表持平。`jobs_v3` 索引 7→43，表 2,165→2,347 MB，磁盘余 11 GB。
- 建索引期间与之后 3 个 5 分钟对账点保持 `missing=0 extra=0 field_mismatches=0 missing_evidence=0`，feed 连续 success，`write_duration_ms` 187–217。
- 顺带确认：`count=planned` 的“总数”在带筛选时会塌到 ~1000（真实 111,202），是视图函数表达式没有统计所致，**两张表表现一致**，不是 v3 回归；路由已对短页回填精确值并标 `total_is_estimate`。

### 2026-11-25 · 监控误报修正与 official_details 游标钉死

- **watchdog 误报**：`jobs-v3-reconcile.sh` 的 `row_failures` 取“任意来源最新 run”，而 official_details 每家公司稳定带 1 条失败，于是 06:30 / 07:05 UTC 两次 `ALERT latest_run_row_failures_1` 与 ATS feed 无关。改为只读 `source_system='collector_feed'` 的 run（`42b7200`），并新增 `scripts/test-jobs-v3-watchdog.ts` 防回归。
- **24h 证据基线重置为 `2026-11-25T07:11:43Z`**（修正后的第一个干净样本），完成时间 `2026-11-26T07:11:43Z`；`scripts/jobs-v3-evidence.sh` 支持 `[log] [hours] [since]`，输出 `clean_since` / `clean_hours` / `verdict`，避免把“短窗口”误判成 PASS。前 2 个告警样本按缺陷处理，不纳入证据窗口。
- **official_details 127 家公司原地打转**：每轮 `candidate_jobs≈100 / skipped≈99 / failed=1`，失败原因是官方页返回 HTTP 429。旧代码 `failed>0` 时“保留游标”，于是每轮重读同一批 100 条，永远到不了后面的岗位。`fca4cfa` 改为保留退避但把游标推进到本批最后处理的 job id。
- 验证（deploy 后 `07:26:44` 批次）：Microchip `state_cursor=193702`、CIBC `197972`、Motorola `195202`，均等于 `cursor_after`，不再停在 `cursor_before`。
- 切换手册已落到 `job-acquisition-v3-cutover-runbook.md`（已归档）：明确“只切读（现成）”与“读写都切（尚无写开关）”的差别，避免把只切读说成写入量已下降。
- 新增不变量复核：`v3_active_only=0`、`dup_ats_keys=0`、`ats_missing_key=0`、legacy 行 `source_key` 全空、关闭行 `closure_evidence` 全覆盖。

### 2026-11-25 · DLQ 清零与重试链路修复

- 上游补齐 `external_job_id`/`source_url` 精确查询后，重试 worker 第一次真正拿到目标行：原先全部报“未返回完全匹配的岗位”，现在分成两类——ATS 行可正常标准化并 resolve（14 条已恢复），legacy 行报“当前仍无法标准化”。
- lane 拆分结果：pending 452 条中 **ATS 0 / legacy 392 / unmatched 6**，全部无法进入 ATS lane（R04 冻结 + 无本地目标）。`0154` 先 park 58 条已暴露的，`0155` 结清余下 392 条；**`job_sync_failures` pending = 0**，dead 3,768（保留 payload/error 审计），resolved 14。
- 重试批大小提到 `JOBS_SYNC_FAILURE_BATCH_SIZE=100`，避免 20 条/5 分钟排长队。
- 关闭门禁抽成可测函数 `allowsLinkClose(shouldClose, verdict)`（`src/lib/job-link-health.ts`），新增 `scripts/test-job-close-guard.ts` 覆盖 open/unknown/absent 三种裁定与 404 二次确认；生产 `82e3947` 已部署（回滚点 `313d988`）。
- 5 分钟对账快照：`source_active=199193 v3_total=199232 ats=87270 legacy=111962 missing=0 extra=0 field_mismatches=0 inactive_shadow=39 missing_evidence=0 feed_age=0.8min row_failures=0`。

### 2026-11-25 · 链接误关根因与上游精确查询

- 逐条审计 00:00 UTC 以来仍关闭的 1,914 条 legacy 行（company + external_job_id 对齐上游库）：1,889 条上游确为 CLOSED，**25 条上游仍 OPEN**，属误关。
- 误关来自 link-health：LinkedIn/Deloitte 404、BCG/Bosch 410 被当作下架证据，与上游 OPEN 冲突。`313d988` 增加“关闭前必须上游确认”门禁：上游 OPEN → 不关；上游无法核验 → 不关；只有上游不再列出才允许关。
- 发现 `fetchJobForSyncRetry` 依赖的 `external_job_id`/`source_url` 过滤上游并不支持，导致 DLQ 重试始终“未返回完全匹配岗位”。上游 `/opt/global-jobs/app/main.py` 增加这两个参数并重建 api（备份 `ops-backups/v3-feed-lookup-20261125T064143Z`）；实测 `external_job_id=4478338664` 精确返回 LinkedIn 行、status=open；`scope=ats` 默认 feed 仍 200、`has_more=true`、`source_key` 全非空。
- 迁移 `0153_restore_upstream_open_legacy.sql` 恢复这 25 条；恢复后 active **199,192**、legacy 111,962、v3 mismatch 0 / gap 0 / 关闭 evidence 全覆盖；feed `195358` 仍 success。
- 当前生产 commit `313d988`（回滚点 `4007f7e`）。

### 2026-11-25 · Phase 2 watermark 与 v3 statement 触发器

- 迁移 `0147_job_sync_state_upstream_watermark.sql`：`job_sync_state.upstream_watermark_at` 已应用；客户端按每页 `generated_at` 取最大值；`c77d27d` 部署后 `195269/195279` success，watermark 与 `caught_up_at` 同步前进。
- DLQ 复核：`job_sync_failures` 已有 attempts/next_retry_at/status、1m→5m→30m→2h 退避、5 次转 `dead`；worker 每轮 claim 20。
- 迁移 `0151_jobs_listing_v3_view.sql`：新增 `jobs_listing_v3` 视图；`/api/jobs` 列表与 `/api/jobs/stats` 支持 `JOBS_READ_SOURCE=v3`，默认仍读旧表；anon 视图 active 计数与源库一致。
- `scripts/jobs-v3-reconcile.sh` + `ops/systemd/liorvix-jobs-v3-reconcile.{service,timer}`：生产已安装 5 分钟只读对账/新鲜度 watchdog；首次 run `2026-11-25 06:07:28 UTC` 输出 missing=0/extra=0/field_mismatches=0/missing_evidence=0/feed_age≈0.3min；异常 exit 1，配置 `JOBS_ALERT_WEBHOOK_URL` 时额外 POST JSON。
- 迁移 `0152_jobs_v3_company_fk.sql`：给 `jobs_v3` 补 `company_config_id` 外键（与 `jobs` 同名语义、`on delete set null`，NOT VALID 后立即 validate）；PostgREST 嵌套 `company_info:company_config(...)` 在 `jobs_v3` 上实测 200。`4007f7e` 把影子读扩展到 `/api/jobs/[id]` 详情与 `/api/jobs/[id]/open`，写路径仍只走 `jobs`。
- 迁移 `0150_jobs_dlq_park_invalid_legacy.sql`：把 3,020 条永久无效的 legacy `source_tier` 行标为 `dead`（payload/error 保留）；DLQ pending 从 3,472 降到 **452**，`dead=3,318`、`resolved=12`，不阻塞 feed。
- 迁移 `0149_jobs_v3_statement_triggers.sql`：把逐行影子触发器改为 insert/update/delete 三条 statement 级 transition-table 触发器；insert/update/delete 事务内 CRUD 验证通过。
- 微基准（事务内 rollback，不动生产数据）：1,500 行更新，关闭影子 2.5s，statement 影子 5.9s；逐行触发器同条件 11.9s。影子额外成本从约 9.4s 降到约 3.4s。
- 注意：这是 1,500 行写入基准，不是 1,500 board 真实压测；真实扩量仍需用户确认和上游 board 扩容。

### 2026-11-25 · v3 Phase 3 回填与 Phase 4 影子写入

- 迁移 `0143_jobs_v3_schema.sql` 建 `jobs_v3`：独立序列/PK、`lane`、`closure_evidence`、`canonical_job_id`、ATS 唯一索引、active 读索引、RLS。
- 迁移 `0144_jobs_v3_backfill.sql` 回填 active：**199,185 行**（ATS 87,244 / legacy 111,941）；全字段与源库比对 **0 mismatch**，核心字段空值 0；v3 总大小 **2.1 GB**，剩余磁盘 **11 GB**。首次执行被 1 分钟 `statement_timeout` 取消，设 `statement_timeout=0` 后重跑成功，未留下半成品。
- R15 决策：53 组 canonical URL 是通用申请入口，不是重复岗位，**不做物理合并**；ATS 身份唯一索引冲突 0。
- 迁移 `0145_jobs_v3_shadow_write.sql`：`jobs` 触发器把后续变更镜像到 v3，异常只 warning、不阻断源写入；回填后一次性对齐 380 行，当前 mismatch=0。
- 迁移 `0146_jobs_v3_closure_evidence.sql`：关闭时写 `closure_evidence`（feed / link_check / manual_or_legacy + 时间 + HTTP 状态）；当前 v3 的 4 条关闭行证据齐全；事务内模拟 404 关闭已验证，回滚后无残留。
- 读取开关：`jobReadTable()` + `/api/jobs/stats` 支持 `JOBS_READ_SOURCE=v3`；默认 `jobs`，其它读 API 未切。`c135ab2` 已部署，smoke 通过。
- R19 当前快照：active gap 0、字段 mismatch 0、region/tier/is_closed mismatch 0、关闭证据 4/4；24h 持续对账未做。
- 未完成：1,500 board 压测、完整读路径切换与回滚演练、v3 48h 观察。

### 2026-11-25 · v3 Phase 2 steady/catch-up 与追平状态

- 迁移 `0142_job_feed_catchup_state.sql`：`job_sync_state` 增加 `last_page_at`、`caught_up_at`；已在生产应用，`caught_up_at` 从旧 `last_incremental_success_at` 回填。
- `8e86313`：cursor 为空走 **steady**（最多 2 页），cursor 非空走 **catch-up**（30 页 / 4 分钟）；每页写 `last_page_at`，`has_more=false` 才写 `caught_up_at` + `last_incremental_success_at`。
- `/api/jobs/sync-feed` 新鲜度优先读 `caught_up_at`；`last_page_at` 作为 catch-up 心跳。部署后 `195225` success、0 row failure，`last_page_at=caught_up_at=05:00:25 UTC`。
- 未完成：独立 upstream watermark 未持久化；DLQ 仍只沿用 `job_sync_failures`，未做自动退避/最大重试列。

### 2026-11-25 · v3 Phase 1 ATS scope 与关闭权威

- 上游 `app/main.py` 增加 `scope=ats`（只保留 `source_key is not null`），默认 `scope=all` 不变；备份 `ops-backups/v3-scope-ats-20261125T044029Z/main.py`，`py_compile` 通过，API 镜像 `1c7d1c82348a` 重建并重启。
- 实测上游 539,649 行 / 411,749 legacy → `scope=ats` **127,900** 行，8 个合法 CLOSED 仍在；接口返回 `contract_version=jobs.v2`，首条 ATS close 带 `source_key=greenhouse:doordashusa`。
- 美国站 `09f40ed` 默认请求 `scope=ats`，`JOBS_FEED_SCOPE=all` 为回滚开关；部署后 `195203` run success、0 row failures。
- 关闭权威：`eb5cac9` 后 ATS close 只能命中同 `source_key` 行；legacy close 被跳过。R07 核心完成。

### 2026-11-25 · v3 Phase 0 备份、基线与关闭权威修复

- 生产备份：`/opt/liorvix-backups/jobs-v3-pre-20261125-040722.dump`，449 MB，`pg_restore -l` 1,637 项，sha256 `6320a3e9…ba2df`；基线 `tmp/v3-baseline.json`（04:08 UTC）。
- Feed 12h 卡死已由 `f163324`（跳过 null `source_key`）+ `3767e0f`（normalize 前早退）修复；04:21 后连续 success、0 row failures。
- **新发现跨 lane 关闭漏洞**：ATS close event 只按 `(company, external_id/url)` 匹配，会把同公司同 ID 的 legacy 行一起关闭。04:10–04:15 的 40 条 legacy 关闭中，60/62 上游也已 CLOSED，2 条上游仍 OPEN 已恢复。
- 修复 `eb5cac9`：close 事件必须带 `source_key`，并按 `source_key` 过滤目标行；无 `source_key` 的 legacy close 直接跳过。部署后新 feed run `closed=0`，legacy 不再被 ATS close 跨 lane 关闭。
- 全量审计 2026-11-25 00:00 以来 1,942 条 legacy 关闭：73 条上游仍 OPEN 已恢复；其余上游 CLOSED，属于合法关闭或待链路复核。04:26/04:27 两条 HTTP 404 关闭保留，属于官方链接权威关闭，不恢复。
- 新增 `/api/jobs/sync-feed` 的 `lag_minutes`、`heartbeat_age_minutes`、`stale`、`catching_up`；`healthy` 不再仅凭“worker 最近动过”为真（`4d3a592`）。
- R03 外部告警仍待接；R04 已完成 legacy feed 写入/关闭冻结（ATS feed 仍正常 success）。下一步进入 Phase 1 上游 `scope=ats`。

### 2026-11-24 · D07 P1 扩量探测与冻结

- 候选 1,500（排除 P0 500、D02 1,500、active 902）；实际探测 1,440（60 个 Lever 未探）：active 1,245、隔离 153、错误 42。
- 累计 active 902+1,245=**2,147**；隔离率 10.6%，低于 20%；active 率 86.5%。
- 50-2,000 优先池已被 D02 吃掉，P1 只剩长尾；招标仍以官方 API 200 + 目标地区样本 + robots allow 为准。
- 冻结 `data/p1-boards.csv` 1,000 个：GH 630 / Ashby 252 / Lever 118；A21/B904/C75；sha256 `A9B982A5...4FFE`。
- 1,000 个全部 `name_source=page_title`（token fallback 0）；215 个有公司域名，785 个无，标 `confidence=low`，不阻断抓取、阻断官网展示。
- 生产导入仍等 G2；本轮不新增 upstream board。

### 2026-11-24 · S05 旧来源重复审计

- US active 189,146；`source_system='collector_feed'` 186,467；`source_system like 'ats:%'` **0**。
- 跨来源重复 0；`(company,title,region)` 重复组 8,766 / 25,035 行，多为同标题多 req，不能自动判重。
- canonical URL 重复 53 组 / 14,650 行；样例 Carvana `careers/apply` 1,563 行、IBM `jobdetail` 811 行，是通用申请入口，不是重复岗位。
- 决策：不排除 `ats:*`、不启用 `dedupe_group_id`、不按 URL 去重；报告 `docs/job-acquisition-s05-duplicate-audit.md`。

### 2026-11-24 · V01/V02 500 board 放量

- V01：`BULK_BOARD_WRITE=true`，50 board 首轮 44,234 岗位；`source_key` OPEN 44,234 / CLOSED 0；150 runs 全成功。
- 美国站部署 `c5b979b`（S02-S04），真实 feed 抽样 20 条 v2 字段 0 空；示例 Accenture Federal Services 官方 GH URL。
- 第一次 US 增量同步仍是旧进程，写入的 ATS 岗位 `source_key` 为空；回退 `job_sync_state.cursor` 到 11:30 UTC，停服务后手动回填 27,697 条，服务恢复。
- V02：500 board 导入（450 新增 board、449 新 `Bulk ATS` 公司；active 公司 169 不变）；528 runs / 0 失败；`source_key` 89,144（373/500 有岗位）；重复 0；误关 0。
- 48h 观察从 2026-11-24 11:50 UTC 开始；观察期内不继续放量、不启用 `JOB_TTL_ENABLED`。
- 报告：`docs/job-acquisition-v01-v02-report.md`；G1 开、G2 仍关。

### 2026-11-24 · S01 US 0140

- 首次 dry-run 在 `UPDATE` 114,380 行时触发 DB `statement_timeout`；事务回滚，列未落库。迁移 SQL 顶部加 `set statement_timeout = 0;` 后重跑。
- 生产 jobs 备份：`/opt/liorvix-backups/jobs-pre-0140-20261124T...dump`。
- 结果：active 114,380 不变，closed 119,444 不变；7 列 + 3 索引；last_seen 回填 114,380；enriched 113,642、listed 738。
- 未改 `is_active/is_closed`；down 可在事务内 `drop column` 回滚。

### 2026-11-24 · U07 生产部署

- 旧镜像 `342cc0aa7c26` 打 `pre-u07` tag；备份 `ops-backups/u07-20261124T104555Z/`（代码 + 1.5G DB dump）。
- 坑：`docker compose build api worker beat` 不重建 `migrate`，旧 migrate 0016 造成 0017 半应用（表在、jobs 列缺、version 未动）。清空空表后补建 migrate 镜像再迁移，最终 `0018_feed_v2`。
- 生产 50 board 导入：50 家公司新建（`Bulk ATS`，inactive），active 公司仍 169；board 50 active。
- 坑：默认 Celery 队列有 38 个 crawl 任务，poll 任务排不上。新增 `bulk` 队列和 `bulk-worker`（concurrency 2），beat `poll-ats-boards` 路由到 `bulk`。
- 50 board dry-run：50 runs / 50 success / 44,230 jobs seen / `jobs_new=0` / `jobs_changed=0` / 带 `source_key` 岗位 0；`/dashboard/board-health?limit=60` 返回 50 行。
- 总 jobs 408,439→408,517（+78 来自 `crawl_all`，非 bulk）；生产开关 `BULK_BOARDS_ENABLED=true`、`BULK_BOARD_WRITE=false`、`FEED_V2_ENABLED=true`。

### 2026-11-24 · U06 完成

- 迁移 `0018_feed_v2`：`jobs.source_tier char(1)`、`jobs.is_list_only bool default false`；staging 已 ALTER 并按 `source_key` 回填 `source_tier`。
- `serialize_job` v2：`contract_version=jobs.v2`；`external_job_id` 只在输出加 `source_key:` 前缀；`apply_url/source_updated_at/snapshot_id/source_tier/is_list_only` 输出；`last_seen_at` 老数据也发送。
- `integration_jobs` 新增可重复 `source_key` 查询参数；`since` 文档明确为 `feed_updated_at > since`。
- 20 条 Stripe canary 通过；`source_key` 过滤 20 条、不存在的 board 返回空；`FEED_V2_ENABLED=false` 回退 jobs.v1 且新字段置空。

### 2026-11-24 · U04/U05 完成

- U04 调度器：`poll_ats_boards` beat 每分钟；全局锁 + 每 board Redis 锁 + GH/Ashby/Lever 起步间隔（0.2/0.5/1.0s）；ThreadPool 5；失败退避、5 次 paused。
- 首轮 50 board 540s、0 failed、45,005 jobs、closed 0。大 board list-only 后明显加速；Stripe 用 content 验证详情路径，批量用 list-only。
- 修两个 bug：`order_by(tier)` 字典序把 C 排 S 前 → CASE S/A/B/C；Redis 锁释放异常覆盖已成功结果 → 释放异常吞掉，不覆盖结果。
- staging 容器 sleep 2400 到期导致 3 个 running 假死；恢复脚本标记 failed、清 `bulk:*` 锁、重建 7200s 容器，重跑成功。
- U05 心跳：`upsert_job` 会把 `last_seen_at/updated_at` 每次写成 now；在 bulk_poll 里同日恢复 `last_seen_at`，内容未变恢复 `updated_at`；昨日心跳才更新。缺失 job 只 `missing_streak+=1`，不 close。
- 实测：同日 771 条心跳不增；aged 1 条 `last_seen_at` 更新、`updated_at` 保留；fake missing `missing_streak=1`、`OPEN`；全库 `closed=0`。

### 2026-11-24 · U03 完成

- `app/bulk_poll.py` 单 board 抓取：复用 `get_connector`，`upsert_job`，只 upsert/reopen，不关闭。
- Stripe staging：771 岗位，10s；二次轮询 `jobs_new=0`、`jobs_changed=0`（加了前后字段对比，避免把每条 existing 都算 changed）。
- 坏 token `stripe-missing-fixture` 404：`jobs` 仍 771，`board_poll_runs` 记 failed/404，board 退避并累计 failure。
- `source_key=greenhouse:stripe` 771、`status=OPEN` 771、`CLOSED=0`；`first_seen_at`/`last_snapshot_id` 全有值。
- 注意：`JobStatus` 在 PostgreSQL 枚举是 `OPEN/CLOSED`，不是模型里的 `open/closed` 字面量，查询要 `status::text`。

### 2026-11-24 · U02 完成

- staging `jobs_u02_staging` 迁移到 `0017_ats_boards`，保留 169 家现有公司。
- `app/bulk_boards.py` 导入 500：首次 dry-run 全部新建；apply 50 后 boards 50、companies 219（+50 `Bulk ATS`），active 仍 169（`crawl_all` 不变），`jobs` 0。
- 幂等重复 apply：0 新增；42 按名、8 按 domain 命中。Airbnb/Asana 合成 board 验证 domain 匹配后已删除。
- domain 解析修正：CSV 裸域名（`airbnb.com`）需补 scheme 再取 hostname；修前所有 domain 被当空。
- robots 非 allow 一律 `quarantined`；P0 500 全 allow，故 50 条均 active。
- 生产库未写入、未重启；U02 仅 staging。

### 2026-11-24 · D05/D06 完成

- D05：902 个 active board 抓取；842 个公司名来自页面/覆盖（93.3%），60 个 token 兜底并标 low；290 个有 domain 证据（32.1%），612 个留空。
- 关键偏差：GH board 页 5 并发无限速会连续 403（第一轮 711/902 被拦）；改为 host 串行起步间隔 GH 900ms/Lever 500ms 后恢复，最终 902 全部 robots allow。
- 域名不猜：只收 sample 岗位 URL、og:url、JSON-LD、明确 Website 外链、人工覆盖；ATS 页面不暴露官网的留空。实测 95% domain 不可达，D05 验收已修正。
- D06：冻结 500（Greenhouse 400 + Lever 100）；tier S98/A270/B132；有 domain 169。50 条分层抽样：pass 16、blocked_by_site 2、no_domain 32、weak/fail 0。
- 产出 `data/p0-boards.csv`（sha256 `A33ACDAC...24D9D`）与 `docs/job-acquisition-d06-review.md`。
- 下一步：U02 在 staging 导入 500 dry-run、apply 50。

### 2026-11-24 · D04 完成

- 1,000 个 GH+Lever 探测：902 active（90.2%），70 隔离（16 空 board、54 样本内无目标地区），28 error（全部 404）；错误率 2.8%。
- 输出 `active.csv`（902 行）、`quarantine.csv`、`probe-errors.csv`；断点续跑测试：已成功的 3 个 smoke board 重跑时 `skippedResume=3`，没有重复请求。
- 偏差：D04 原计划混合三家；Ashby 296 个单请求 13s+ 且部分超大，先跑 GH+Lever 覆盖 1,000，Ashby 作为 D05 后的补跑，不阻塞 500。
- 下一步：D05 解析公司名/域名；先测 ATS 页面标题与官方外链覆盖率，不伪造 domain。

### 2026-11-24 · U01 完成

- 新增 `AtsBoard`（`ats_boards`，唯一 `(vendor,token)`，due/tier 索引）与 `BoardPollRun`（`board_poll_runs`，board_id 级联）。
- `jobs` 实测已有 `first_seen_at`/`last_seen_at`，只加 `source_key`、`last_snapshot_id`、`missing_streak`；索引 3 个。计划里“5 列”已修正为“3 列”。
- 影子库 `jobs_migration_test`（schema-only 复制 + 手工钉 `alembic_version=0016`）：`upgrade head` → `0017_ats_boards`；`downgrade 0016` 后新列/新表计数为 0；再 `upgrade head` 成功；`jobs` 0 行（未动数据）。
- `alembic check` 只报告历史遗留 drift（旧表 nullable/索引），没有本次 3 列/2 表的差异。
- 代码已上传 `/opt/global-jobs`（备份 `ops-backups/u01-20261124T090002Z/`）；运行中容器仍用旧镜像，**生产迁移未执行**，等 U02/V01 前再跑。
- 下一步：U02 导入器依赖 D06 冻结名单；先等 D04/D05/D06。

### 2026-11-24 · D03 完成，D04 启动

- 新增 `robots.ts`（RFC 9309 最长匹配、`*`/`$`、Crawl-delay、401/403 三态）、`providers.ts`（GH/Ashby/Lever 字段映射 + 目标地区计数）、`probe.ts`（每 vendor 限速、并发 8、3 次退避、JSONL 断点）、`test-ats-discovery.ts`（10 项）。
- 实测：GH Stripe 771 岗/483 目标地区；Ashby OpenAI 863/748；Lever Palantir 25 下限样本全目标地区。`tsc --noEmit` 通过。
- 关键偏差：Ashby API host robots 是 401，不是 200；按“公开文档 API”例外放行并在结果里写明 `public_api_documented_robots_unavailable`，G1 复核。Lever 大 board 全量会超时，探测固定 `limit=25` 并标 lower bound。
- D04 已后台启动：GH+Lever 1,204 行中取 1,000，输出 `tmp/boards/probe-results-gh-lever.jsonl`。Ashby 296 个因单请求 13s+，留到 GH/Lever 之后单独跑。
- 并行推进 U01（上游 `ats_boards` 模型与迁移）；D04 不依赖 U01，两者不写同一端。

### 2026-11-24 · D01-D02 完成

- D01：下载 `all.csv`（18,164 行，sha256 `abd8c46f…`）、`engineering.csv`（500 行，`e3cf372e…`）、`data-quality.csv`（500 行，`8e073185…`）、`board-roles.csv`（500 行，`3638a303…`）。这些是 2026-09-03 快照，只当候选，不当当前岗位数。
- D02：上游实际有 55 个活跃 GH/Ashby/Lever token（GH 35 / Ashby 18 / Lever 2），不是 169 个公司各自一个；已全部排除。工程质量文件里 137 个 board 的 engineering=0，不能全算“工程优先”；改为只给 `engineering>0` 的 331 个 priority=1，其余按岗位数补足。
- 结果：1,500 行、0 重复、0 上游交集、0 缺 URL；GH 931 / Ashby 296 / Lever 273；岗位数 1-4,981。
- 计划修正：D02 验收从“500 engineering 全在”改为“331 个 engineering 优先全在”，因为 9 个被质量隔离、26 个已在上游、137 个本身无工程岗。
- 下一步：D03 探测工具（robots + 三家 JSON + 限速/断点），这是 P0 关键路径。

### 2026-11-24 · B01-B03 完成

- B01：美国站 `03d8eebe`（与本地一致），systemd `liorvix.service`，`/opt/liorvix` 为 git 仓；上游无 git，记录文件哈希 + 镜像 `342cc0aa7c26`；上游 Alembic head `0016`；已备份 connectors/tasks/models 与 1.5G DB dump。
- B02：US 233,525 行（active 114,142 / closed 119,383），唯一来源 `collector_feed`，`ats:*` active 0，重复 URL 14；Feed 最近成功 08:21:54 UTC（lag 3m16s），24h 新增 2,975 / 关闭 3,416。上游 169 公司、407,909 行（OPEN 180,034 / CLOSED 227,875），最近成功 crawl 08:17 UTC，6h 节奏。
- B03：确认 `JOBS_AUTO_WORKER=true`、`JOBS_SYNC_INTERVAL_MINUTES=5`；jobs timers 全 disabled；回滚点与“不提交他人改动”规则写入本节。
- 结论：当前端到端瓶颈确实是上游 6h 轮换；US 侧 Feed 延迟健康（分钟级）。P0 只需把上游 board 调度 + Feed v2 做出来，不需要重做 US Feed。
- 下一步：D01 下载 open-ats-feed 语料，D02 生成候选池。

### 2026-11-24 · 初始化

- 生成执行计划、任务图、本账本。
- 未执行任何生产操作；所有开关默认关闭。
- 下一步：B01（读取两端 commit、备份、确认迁移机制）。
