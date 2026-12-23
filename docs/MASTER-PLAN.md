# Liorvix 终极开发总纲（唯一真理入口 · 2026 Q4 换代）

> **这是全项目（后端仓库 + 新前端 `liorvix-web`）唯一的开发总纲与排期契约。**
> 其它文档如与本文件冲突，**一律以本文件为准**；未在本文件 §4 登记的任务，一律不许开工、不排期、不验收。
> 校准日期：2026-12-09 · 覆盖周期：2026-12-09 → 2027-01-31 · 强制复盘日：每周五 17:00

---

## 0. 唯一真理声明与双仓边界

### 0.1 仓库与目录分工（不再迷路）

| 角色 | 绝对路径 | 本地端口 / 生产端口 | 职责与技术栈 | 严禁越界 |
| --- | --- | --- | --- | --- |
| **后端 / 数据底座 / 采集** | `D:\UserFiles\Desktop\rising path项目` | 本地 `5200` / 生产 `5000` | Next.js 16 + Supabase PostgreSQL + 采集同步器 + 全部 `/api/*` + `/login` + 管理后台 | **禁止在 `src/app/` 新增或大改用户端新 UI 页面**；`/workspace` 已下线 |
| **新前端（唯一 UI 战场）** | `D:\UserFiles\Desktop\rising path项目\liorvix-web`（独立 git 仓库） | `5300` | 零依赖 `node server.mjs` + 原生 HTML/CSS/JS；承载 `/`（`home.html`）、`/app`（`index.html`）、`/about`（`about.html`）；并将 `/api/*`、`/login*`、`/\_next/*` 反代到后端 | **禁止改后端 `src/`、禁止写数据库迁移、禁止造假数据兜底** |

```text
浏览器（单一 origin，如 http://127.0.0.1:5300 或生产同域 nginx）
  ├─ / 、/app 、/about 、/assets/**      ──▶ liorvix-web (5300 静态服务)
  └─ /api/* 、/login* 、/_next/*        ──▶ rising path项目 (5200/5000 后端 API 与登录，SSE 禁用缓冲)
```

### 0.2 文档层级（只有 4 类有效文档）

1. **总纲层（唯一最高权威）**：本文件 `docs/MASTER-PLAN.md`（管目标、优先级、范围冻结、阶段门禁、防乱铁律）。
2. **领域细则层（只管怎么落地本文件排期）**：
   - 全栈认证权限、代理拓扑、五大模块 API 契约与统一设计系统（2026-12-11 起主参考）：[full-stack-architecture-spec.md](full-stack-architecture-spec.md)
   - 岗位数据与后端治理细节：[jobs-audit/00-diagnosis.md](jobs-audit/00-diagnosis.md)（含 T1–T8 逐字段诊断与 SQL 口径）
   - 新前端 UI 与交互细节：[../liorvix-web/docs/FEATURE-UPGRADE-PLAN.md](../liorvix-web/docs/FEATURE-UPGRADE-PLAN.md)
   - 前后端接口契约（唯一准入字段清单）：[../liorvix-web/docs/API-CONTRACT.md](../liorvix-web/docs/API-CONTRACT.md)
   - 功能对照与本地运行：[../liorvix-web/docs/FEATURES.md](../liorvix-web/docs/FEATURES.md)、[../liorvix-web/docs/RUNBOOK.md](../liorvix-web/docs/RUNBOOK.md)
3. **运行手册与规范层**：[README.md](README.md) 索引的部署、运维、采集接入、支付与排障文档。
4. **只读审计与账本层**：`docs/jobs-audit/01~04`、`docs/job-field-coverage-report.md`、`docs/job-acquisition-progress.md`、`docs/job-company-field-execution-log.md`（只供查数与追溯，**不从账本里读下一步计划**）。

---

## 1. 项目现状体检与「为什么越做越乱」的根因诊断

> 以下数字均来自 2026-12-08 生产库只读审计（[jobs-audit/00-diagnosis.md](jobs-audit/00-diagnosis.md)、[job-field-coverage-report.md](job-field-coverage-report.md)、[../liorvix-web/docs/JOBS-LIST-DATA-AUDIT.md](../liorvix-web/docs/JOBS-LIST-DATA-AUDIT.md)）与代码核对，不靠记忆猜测。

### 1.1 最核心资产（52 万+ 岗位库）的真实体检

- **资产量级强**：全表 `665,332` 条，**在招 `523,890` 条**，覆盖 `5,228` 家去重公司；`99.5%` 有官方投递链接、`85.62%` 有正文描述、`99.999%` 带 `field_evidence` 证据结构。且高度集中：**Top 300 公司覆盖 >60% 岗位，Top 1,000 公司覆盖 80.5% 岗位**。
- **核心病灶不在「抓不到」，而在「同一事实多处派生 + 兜底猜测冒充可信」**：
  1. **公司扎堆与视觉重复**：默认按入库 `id` 倒序 + 整批入库，导致前 10 条只有 **3 家公司**、前 20 条仅 **4 家公司**（AbbVie/Jobgether 单页占 19–40 条），完全重复 `4.8%`、跨地同题 `19.5%`。
  2. **方向（`direction`）半数靠猜**：`100%` 非空，但 **53.9%（282,378 条）是正则未命中后硬兜底的 `Finance`**，导致财经岗位被严重高估、筛选不可信。
  3. **用工类型与筛选契约分裂**：`job_type`（中文/英文混存）与 `employment_kind` 曾被双源派生；`0181_job_taxonomy.sql` 尚未在生产落库；`mode=unknown`、`band=unknown`、`country=unknown`、`function=unknown` 被服务端静默忽略返回全库；`job_facet_counts` 预计算计数自 2026-12-04 起停更。
  4. **薪资与赞助被误读风险**：薪资文本覆盖 `14.29%`（结构化 `13.51%`），且存在多档区间被压宽及 4 类解析 bug、约 `33,647` 条有文本未落解析状态；签证 `sponsorship` 92.58% 为 `unknown`，且现存 `yes` 里混有 `equal opportunity employer` 等关键词误判。
  5. **公司实体断链与迁移漂移**：`jobs_v3` 与 `companies`（5,228 行）无外键绑定；默认列表路径 `country_code` 填充 `0/100`；`requirements_structured` 等 4 列只存在于生产库，未进 `supabase/migrations/`。

### 1.2 新前端（`liorvix-web`）与核心功能的真实体检

- **已具备的底座**：独立服务 `5300`、`server.mjs` 反代 `/api` + `/login` + `/_next` + SSE、9 视图骨架、假数据已做过一轮清零、上线预检 `scripts/preflight.mjs` 8/8 通过、首屏先出壳 FCP `248ms`、维度词表已收敛到 `DIMS` 单表（[../liorvix-web/docs/JOBS-STRUCTURE-FIX.md](../liorvix-web/docs/JOBS-STRUCTURE-FIX.md)）。
- **必须立刻解决的五大隐患**：
  1. **前端巨石文件炸弹**：`liorvix-web/app.js` 高达 **5,552 行 / 263 KB**（12-08 刚发生过整文件正则误吞 4,500 行的事故）；`style.css` 存在 445 行与 2273 行两层互相覆盖。**不拆 `app.js`，任何 UI 美化与功能迭代都会继续改崩。**
  2. **首页与访客体验断层**：`home.html` 仍为静态示例岗位；真实岗位列表缺乏同公司 `cap=2` 限流与同名跨地合并；双轨分页（页码 + 加载更多）并存且与 `offset` 缓存漂移冲突；`#nbMsg` 仍硬编码假数字 `2`，`#v-set` 摆着禁用假开关。
  3. **简历分层确认未接通（阻塞 AI 选岗/ATS/面试）**：上传后停在 `needs_confirmation` 时，前端未接 `PATCH /api/resume/[id]`（分层修正/确认）和 `PATCH /api/resume/active`（切换主简历），导致下游接口频繁返回 `409`。
  4. **ATS 优化只接了三分之一**：后端已备齐 JD 选项（`/api/optimize/job-options`）、版本历史（`GET /api/ai/optimize`）、优化前后评分（`/api/ai/optimize/score`），但前端当前只做成了单个生成弹窗，缺乏「选简历 + 选岗/JD + 左右逐条对照采纳 + 版本保存 + 评分对比 + 导出」工作区。
  5. **登录回跳与域名未闭环**：旧站 `/login` 成功后固定跳 `/home`，未按白名单回跳 `5300`；OAuth / 邮件回调域名与生产 CSP、gzip 尚未收口。

### 1.3 为什么之前越做越乱（五条根因）

1. **文档与计划多头并行**：曾同时存在 100+ 份文档和两三套互相打架的路线图，AI 每次开新对话都看到过时计划。
2. **没有范围冻结**：核心闭环没走通时，同时推进自动网申、支付、采集扩量、SEO、面试语音、前端重写等多条线。
3. **没有 WIP 上限**：每条轨道做到 70% 就切换，最后全部停在半成品。
4. **单文件一次性一把梭**：5,500 行 JS / 100+ KB TSX 让 AI 修改极易破坏上下文或吞代码。
5. **未经过三步验证直接改库/改代码**：缺少可执行验收命令与回滚方案，问题反复复发。

---

## 2. 战略定位、三大核心支柱与「绝对冻结清单」

### 2.1 本轮换代的唯一核心目标

**不做大而全的半成品堆积，用 5 个可验收阶段把 Liorvix 打造成「留学生可信赖的求职操作系统」：**

| 优先级 | 核心支柱 | 用户一句话价值 | 最终交付标准 |
| --- | --- | --- | --- |
| **支柱 1** | **岗位数据治理 + 精准筛选 + AI 选岗** | 打开岗位库不扎堆、筛选结果绝对诚实、AI 选岗有六维证据与缺口解释 | 首屏 20 条 ≥12 家公司、同公司 ≤2；筛选无静默丢条；AI 选岗三步闭环 + 历史恢复 + 反馈纠偏 + Recall@24 ≥90% |
| **支柱 2** | **`liorvix-web` 模块化与竞品级前端** | 界面克制高级（亮/暗双主题、桌面 1440 + 移动 390）、首屏快、真数据驱动 | `app.js` 拆分为单文件 ≤400 行原生 ES 模块；首页真岗位、匿名看 20 条、抽屉信息分层、LCP < 2.5s |
| **支柱 3** | **ATS 简历优化闭环工作区** | 从选岗/贴 JD 到逐条采纳修改、同口径对比提分与导出，一步不卡死 | 先打通简历分层确认消除 409；`#ats` 实现左右对照 + 历史版本 + 前后评分对比 + 导出 |

### 2.2 绝对冻结清单（Phase 0–5 全绿前禁止触碰）

> 任何人（包括 AI）如果在本轮任务中提出“顺手做一下”以下内容，**一律拒绝**：

- ❌ **自动网申 / 浏览器插件 / 网申台账状态机**（`agent/`、`extension/`、`auto-apply` 冻结；本轮投递统一跳官网）
- ❌ **支付 / 充值 / 定价页重构 / 微信支付宝新渠道**（保持现有后端锁定状态；前端只展示真实积分余额与消耗）
- ❌ **求职方向测评（personality）与 Networking**
- ❌ **消息中心**（后端无消息接口，直接删除前端假徽标与假入口，不补假页面）
- ❌ **语义向量检索库**（采集 E5 新适配器 `breezy/recruitee/teamtailor` 已于 2026-12-21 正式解冻，见下方解冻声明）
- ❌ **公司融资/新闻/八卦百科页**（公司层只做官方 Logo、官网域名、行业/规模/一句话简介与官方源 URL）

> **2026-12-11 范围解冻（已拍板）**：正式解冻 **「全真视听 AI Mock 面试（实时 ASR/TTS、摄像头预检、多轮 Gauntlet、历史回看与真实度反馈）」** 与 **「运营后台（`/admin`）前端整体重构（方案 A）」**，并纳入下方 §4「全功能完整闭环路线图（Stage 1–7）」统一排期，遵循 [full-stack-architecture-spec.md](full-stack-architecture-spec.md)。
>
> **2026-12-21 范围解冻与策略拍板（D8–D10）**：正式解冻 **「采集 E5 新适配器（Teamtailor / Recruitee / Breezy）」** 并确立三大硬口径：① **100% 雇主直招**（上游停采 + 存量清理 + 入库硬拦截所有聚合站/外包中介）；② **聚焦四大战区**（北美、欧洲、澳洲、亚洲热门枢纽日/韩/新，中国大陆暂缓扩量）；③ **零 LLM 依赖**（停用 `jd-llm-v2` 常驻富化，全力建设系统原生确定性字段回填与主动结构化）。已登记至下方 §4「岗位数据扩充与原生完整度升级路线图（Q1–Q3 / X1–X2）」。

---

## 3. 竞品对标矩阵（我们学什么、超越什么、拒绝什么）

> 依据 [../liorvix-web/docs/COMPETITOR-UX-REVIEW.md](../liorvix-web/docs/COMPETITOR-UX-REVIEW.md) 与 [research/job-display-benchmark-2026-12.md](research/job-display-benchmark-2026-12.md) 实测收敛：

| 核心能力 | 竞品最佳做法（Jobright / Simplify / LinkedIn / Wellfound） | 我们必须采纳的设计 | 我们靠数据底座超越竞品的点 | 明确拒绝的竞品反模式 |
| --- | --- | --- | --- | --- |
| **列表密度与多样性** | LinkedIn 每公司限流 2 条、20–60 条流式加载；Wellfound 明确薪资/地点 | 首屏 **20 条**（移动 12–15 条）；**同名跨地合并**为「N 个地点」；**同公司限流 cap=2** + 折叠「还有 N 个 · 展开」；统一「加载更多 + 已显示/总数」 | 每条数据带 `field_evidence` 来源溯源，不搞竞价广告位污染前排 | ❌ 一次 100 条大宽表硬铺<br>❌ 页码与加载更多双轨打架 |
| **筛选与诚实度** | Handshake 强 visa 筛选；Indeed 桌面常驻左栏+移动抽屉；LinkedIn 时间快捷筛选 | 桌面高频筛选常驻（用工类型/远程/24h·7d/国家）+ 低频进抽屉 + 服务端 `facets` 计数；已选条件 chips 一键清除 | 严格执行 **L1 原始 / L2 英文词表 / L3 证据门控**：没有证据就显式写「未公开/未核实」；覆盖不足不假装可排序 | ❌ 把 `unknown` 包装成友好或猜 `Finance`<br>❌ 把历史 H1B 当成当前岗位一定 Sponsor |
| **岗位详情分层** | Wellfound 首屏前置决策事实；Simplify 要求对照 + 关键词缺口 | 首屏固定展示「标题 / 公司 / 地点 / 薪资 / Sponsor / 截止 / 主 CTA 去官网」，正文六段可折叠，公司档案与限流相似岗位分块独立兜底 | 展示官方链接异步复检状态（`dryRun`）+ 自建带样本量的诚实薪资参考 | ❌ 长 JD 滚到底才看到投递按钮<br>❌ 隐藏失效链接或直接阻塞用户 |
| **AI 选岗与匹配解释** | Simplify「每日 shortlist + 要求缺口 + 反馈纠偏」；Jobright「按经验匹配 + 独立入口」 | 三步向导（选简历 → 条件自动带画像 → 流式结果）；结果卡展示六维分 + 证据 + 缺口 + `blocked` 判定；支持勾选批量重评与「不准/不感兴趣」纠偏 | 匹配分单一来自服务端模型 + 简历版本强绑定；不给没证据的岗位强行写推荐理由 | ❌ 列表卡每张塞本地算的假匹配分<br>❌ 黑盒总分（只说“你很优秀”） |
| **ATS 简历优化** | Jobright ATS Checker 与优化并置；Simplify 关键词缺口对照 | 选简历 + 选已存岗位/搜 JD/手动粘贴；**左右对照**逐条 Before/After + 改动理由 + 逐条采纳/跳过；优化前后**同口径评分对比**；版本历史回看与导出 | **反幻觉硬约束**：只优化表达与关键词对齐，原文不可篡改、绝不凭空编造经历 | ❌ 95KB 黑盒单页弹窗<br>❌ 无法对比优化前后同口径分数 |

---

## 4. 终极五阶段开发路线图（严格串行 Phase，WIP ≤ 2）

> **执行规则**：每个任务卡均已具备「目标 / 归属仓库 / 验收标准 / 回滚方案」。当前 Phase 验收未全绿，禁止进入下一 Phase。

### Phase 0：双仓止血与基线锁定（预计 1–2 天）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 状态与实证 | 回滚方案 |
| --- | --- | --- | --- | --- | --- |
| **P0-1** | 清理双仓未提交 WIP（按主题拆提交：`0181_job_taxonomy` / `enrichment` / `liorvix-web` 基线） | 双仓 | 两仓 `git status` 干净；根仓 `pnpm run validate` 全绿；`liorvix-web` `node --check app.js` 与 `bridge.js` 通过 | ✅ **已完成（2026-12-09）**：根仓拆分提交 `7e22a76`/`3a14534`/`6b50d04`（`tsc`/`eslint`/`i18n`/3 项岗位单测全绿）；`liorvix-web` 提交 `17fcf04`/`6771f3b` | `git revert <sha>`（不混改数据与 UI） |
| **P0-2** | 恢复 `job_facet_counts` 刷新任务 & 确认双仓本地联调 | 根仓 | 查表 `job_facet_counts.refreshed_at` 距今 `< 24h`；`node scripts/preflight.mjs` 在 `5300+5200` 下 **8 PASS / 0 FAIL** | 🟡 **本地联调已过，生产刷新待执行**：`5439+5200+5300` 下 `preflight.mjs` **8 PASS / 0 FAIL**；实测 `/api/jobs/facets` 中 `employment_kind` 已实时（`535,221`），其余维度仍停在 12-04 冻结值（`517,732`），需在生产环境执行 `refresh_job_facets()` 并恢复同步触发 | 恢复原 cron/timer 配置 |
| **P0-3** | 清除 `liorvix-web` 残留假 UI（移除 `#nbMsg` 写死的 `2`、隐藏 `#v-set` 假禁用开关） | `liorvix-web` | grep 确认页面无硬编码未读数 `2` 与「即将开放」假开关；预检 8/8 通过 | ✅ **已完成（2026-12-09）**：提交 `e9f937b`；`index.html` 假 UI 匹配归零；`smoke.spec.ts` **6/6 PASS**（补齐 3 个词表 mock）；`preflight.mjs` **8 PASS / 0 FAIL** | `git revert <sha>` |
| **P0-4** | **老前端归档与构建边界收口**：把 88 个「只被旧用户端页面引用」的文件移入 `archive/legacy-web/`，`src/app` 只留 `api / admin / login / auth / layout / page(跳转桩)`；配套 `tsconfig`/`eslint` 排除、ESLint 单向 import 限制与 AGENTS 边界规则。方案见 [legacy-web-archive-plan.md](legacy-web-archive-plan.md) | 根仓 | ① `node scripts/archive-legacy-web.mjs`（dry-run）清单与方案 §3 数字一致；② `pnpm run validate` 绿、`next build` 绿；③ 5200 冒烟：`/api/jobs` 200、`/jobs` 404、`/admin` 可用、`/auth/callback` 可渲染；④ **线上先冻结**：tag `prod-legacy-20261214` + 分支 `release/live-legacy`，服务器 `DEPLOY_BRANCH` 已切换 | 纯 rename 单提交，`git revert <sha>` 即回滚；线上在此期间不跟随开发分支，零影响 |

---

### Phase 1：支柱 1A · 岗位信息结构治理（后端数据底座，对应 `00-diagnosis.md` T1–T8）

> **核心纪律**：遵守 **L1 原始（只存不改）→ L2 规范化英文 slug（可空列）→ L3 来源与置信度** 三层模型；所有新列必须可空、加特性开关控制读切换。详细 SQL 与脚本口径见 [jobs-audit/00-diagnosis.md](jobs-audit/00-diagnosis.md)。

| 卡号 | 任务（对应诊断卡） | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **D1-1** | **用工类型单源化（T1）**：生产环境验证并应用 `0181_job_taxonomy.sql`，回填 `employment_kind` 字典映射 | 根仓 + DB | `?kind=实习` 与 `?job_type=实习` 的 `total` 一致且等于 `facets` 计数；6 个 kind 全可选；列表与详情同串；`validate` 绿 | 关开关 `JOBS_CANONICAL_KIND=false` 回退旧谓词 |
| **D1-2** | **方向去猜测化（T2）**：`direction` 兜底 `Finance` 改为 `unknown`，补充 `direction_origin`/`confidence`；在抽样准确率达 `≥80%` 前从主筛选撤下方向筛选 | 根仓 + DB | `direction_origin` 覆盖 100%；`Finance` 不再异常占 53.9%；主筛选不再误导 | 快照表 `jobs_direction_backup_YYYYMMDD` 回灌 + 恢复开关 |
| **D1-3** | **筛选契约收敛（T3）**：对齐 `mode/band/country/function` 的 `unknown` 谓词语义与非法枚举处理，补齐列表路径 `country_code` | 根仓 | 非法枚举明确忽略并回显或 400；`unknown` 行为在 facets 与 `/api/jobs` 一致；列表响应含有效 `country_code` | `git revert <sha>` |
| **D1-4** | **展示口径与双语统一（T4）**：清除后端伪造的「未注明」与 `"Melbourne, Melbourne"` 重复地点 | 根仓 | EN 界面与 JSON-LD `addressLocality` 0 处中文残留；列表/详情/相似岗位四处地点、用工类型口径完全一致 | `git revert <sha>`（连同 JSON-LD 同步回滚） |
| **D1-5** | **公司实体绑定与 Logo/档案补厚（T5 + 公司层）**：建 `jobs_v3.company_id` 外键并回填；关掉 `{slug}.com` 猜域名，改为 `companies.domain` + 官网抓取 + Top 500 人工补录 | 根仓 + DB | `company_id` 非空率 `≥95%`；按岗位加权 **Logo 覆盖 ≥60%（冲刺 Top 1,000 达 80%）**；公司简介覆盖 `≥60%` 岗位且每条带 `profile_source_url`；「通用地球」占位图 = 0 | `company-logo` 独立 commit 回滚；新增列可空零破坏 |
| **D1-6** | **薪资单一派生与存量回填（T6 + T7）**：修复 4 个解析 bug 与多档区间被压宽，写入时派生 + 读时只读派生列，回填 3.3 万条有文本未解析行 | 根仓 + DB | 新入库行 `salary_parse_status` 100%；多档区间取首档且标 `multi_band=true`；有文本但 `parse_status is null` = 0；抽 200 条误差 `≤2%` | `SALARY_READ_DERIVED=false` + 薪资快照表回灌 |
| **D1-7** | **Schema 可复现与死字段下线（T8）**：4 个生产孤立列补迁移、`0175` 文件头修正、5 个 0% 死字段标 `deprecated` 并移出 `select=` | 根仓 + DB | `supabase db reset` 后 `jobs_v3` 列数与生产差异 = 0；5 个死字段不在任何 `select=`；`next build` 绿 | 迁移幂等，死字段仅标注释不 drop，零风险 |
| **D1-8** | **Grounded JD 抽取与提拔（第 1 层第 3 步）**：对唯一正文（sha256 去重）调 `qwen-flash` 输出严格 JSON（summary / 四段 sections / skills / 6 维元数据），逐字段强制原文证据；写 `requirements_structured.llm`，并把已验证值提拔到空白的 `sections` / `facets.skills` / `workplace_type` / `experience_min_years` | 根仓 | 无证据字段一律 `null`；`test:job-llm-extraction` 14/14、`test:job-llm-promotion` 16/16；`ts-check` 绿；canary 写入后 `field_evidence.fields.<列>` 带 `quote/verified`，`description` 与生命周期列零改动 | 删除 `requirements_structured.llm` 键 + 提拔只写空值；`git revert`（无迁移、无表结构变更） |
| **D1-9** | **上游采集器 country / 薪资源头修复（✅ 已部署 2026-12-14 13:30，含存量回填）**：`infer_country` 改为表驱动（国家 / 州省 / 城市 / ISO，认不出返回 `null`）；`_normalize_compensation` 清洗纯分隔符、截断值、`$$`、倒置区间。补丁在 `deploy/collector/{services,structured_extract}.py`；存量另跑两遍回填（`CA`/`TX` 类州码 → 国家、`USA`/`Bengaluru` 类别名与城市 → 国家）。证据见 `docs/research/collector-audit-2026-12-14/I-source-fix-country-salary.md` §12–§13 | 根仓 + 采集机 | 回放 12,500 条：旧非国家值纠正 8,108、国名误判 0；部署后 15 分钟 20,000 条新写入州码 / 占位符均为 0；回填 572,906 行（198,308 + 374,598）：2 字母代码 143,561 → **0**、占位符 29,394 → **0**、取值种类 20,748 → **97**；`board_poll_runs` success 2,823 / failed 0；站点按 `updated_at` 键集游标重新同步，抽样 400 条新同步行 `region` 已带规范国名、CA 行确为加拿大 | 恢复两个 `.bak-r15-country-salary-20261214-132927` 文件后 rebuild `bulk-worker` + `worker` 并清 `bulk:*` 锁；回填用 `jobs_country_backfill_20261214` / `jobs_country_normalize_20261214` 两张明细表单条 SQL 回滚；无迁移 |
| **D1-10** | **上游采集器 Greenhouse 空壳 JD 源头修复（✅ 已部署 2026-12-14 14:14）**：bulk 车道对所有 vendor 固定 `fetch_content=False`，而 Greenhouse 只有 `?content=true` 才返回正文，导致 **211,207 条 `ats_greenhouse` 行 100% 无 JD**（占全库 26%）。改为 `_wants_content()`：greenhouse 且 `posting_count ≤ 1000`（`BULK_GREENHOUSE_CONTENT_MAX_JOBS`）时带 content；`is_list_only` 改为按「这批有无正文」重算。同批修 A-03（`Time Type` 正则）与 A-04（`Pay Transparency Range` → `salary_range`），并由 `tmp/backfill-gh-big.py` 顺序补齐 15 个 >1000 岗的大板。证据见 `docs/research/collector-audit-2026-12-14/J-source-fix-greenhouse-content.md` | 根仓 + 采集机 | 实测 content 增量 4.7–18.2 KB/岗；部署前容器内单测 12/12 过；live datadog 405/405 有正文、salary 217、employment 405、`detail_status=fetched_json`；部署后 33 分钟 **95,957 / 218,384 = 43.9%** 行有 ≥300 字正文（大板 15/15 已回填），greenhouse 轮询 failed 0，bulk-worker 内存稳定在 1.83 GiB；剩余行按板轮转补齐 | `cp app/{connectors,bulk_poll}.py.bak-r16-gh-content-20261214-1412` 回滚后 rebuild `worker bulk-worker` 并清 `bulk:scheduler`；已写入正文不会被清掉（保留更长 description）；遗留：正文为转义 HTML（站点已处理，采集机抽取可再优化）、大板不走持续更新 |
| **D1-11** | **站点 `country_code` 括号/前置标记误判修复（✅ 已上生产 2026-12-14 14:36）**：`public.job_country_code` 三处改写——①尾部显式国家压过前置国家/别名 token（`Georgia, United States` 应为 US 而非 GE、`Holland, Michigan, United States` 应为 US 而非 NL），中间州名 token 做仲裁；②括号内两字母组先看括号前地名（`San Diego, California (CA), us` 是加州不是加拿大、`Montréal (FR)` 是法语版不是法国、`Memphis, Tennessee (TN), us` 不是突尼斯），再看 ISO 表；③纯州邮编（`Taylor (TX)`）按州解析。迁移 `0190_job_country_code_parenthetical_and_trailing_country.sql`；存量回填 515 行（明细表 `jobs_country_code_fix_20261214`，按 `id` 区间分批、`statement_timeout=0`） | 根仓 + 生产 Supabase | 干跑 71.7 万行比对：511 处差异逐条抽样确认（GE→US 159、CA→US 95、NC→US 54、NL→US 43、TN/MD/IN→US、FR→CA 12），多国混合行维持原判避免抖动；应用后 515 行改写，`country_code` 分布 US 418,392 / null 56,687，括号类误判抽查均为 US/CA/IT 正确值；迁移账本已记 0190（共 148 条） | `update public.jobs_v3 j set country_code=r.old_country_code, continent=r.old_continent from public.jobs_country_code_fix_20261214 r where j.id=r.id;` 后重放 0161 的函数定义；无表结构变更 |
| **D1-12** | **上游城市表补录 + 城市字段方案（表补录 ✅ 已部署 2026-12-14 14:45；城市字段为待办）**：`infer_country` 新增 372 条城市/都会表项（来源=站点 `job_country_taxonomy` 1,035 个已核城市 ∩ 上游未解析行 + 抽样核对补充），并修四处口径——①同名城市多国时不再提前 `return None`（`Birmingham`/`Alexandria` 可继续用州码判定）；②最长短语优先（`Essex Junction` 是 US 城镇而非 Essex 郡）；③重音折叠（`Montréal`/`Zürich`/`Kraków` 与 ASCII 表项互通）；④小写双字母国家后缀（`Gütersloh, Nordrhein-Westfalen, de`）按 ISO 国家解析，大写仍按美/加/澳州码。存量回填 13,177 行（明细表 `jobs_country_city_20261214`） | 根仓 + 采集机 | 8.2 万未解析行回放：新解析 13,172 条（16.1%）、**改判 0**（对已解析行零回归）、缩水 0；上游 `country is null` 81,675 → **69,094**（8.4%），取值 98 种；`München, BY, de` / `Bangkok` / `Taipei` / `Alexandria, VA` / `Reutlingen, BW, de` 抽查全对。城市字段贯通方案见 [K-city-field-plan.md](docs/research/collector-audit-2026-12-14/K-city-field-plan.md)（上游 `jobs.city` → feed → `jobs_v3.city` → API/前端，约 1.6 人天，目标 95% 非空） | 恢复 `app/services.py.bak-r16-city-20261214-1445` 后 rebuild `worker bulk-worker`；回填按 `jobs_country_city_20261214` 明细表反向还原（`update jobs set country = old_country from … where id = …`）；城市字段段未实施，无迁移 |
| **D1-13** | **城市字段贯通（✅ 源头已部署 2026-12-14 15:00，站点列已建）**：上游新增 `app.services.infer_city(location) -> (city, source)`（城市必须是 location 的原样片段，州/国家码、`Remote`、`2 Locations`、园区名一律跳过，认不出返回 NULL），写入 `jobs.city` / `jobs.city_source` 两个新列并在两个入库点（upsert + 详情补全）接线，feed 契约（`models.Job` + `schemas.JobOut`）随后带上这两个字段；站点迁移 `0191_jobs_v3_city.sql` 加 `city` / `city_source` 与 `lower(city)` 活跃索引，`normalizeFeedItem` 从 feed 取列写入，`/api/jobs` 三个列白名单与详情白名单加 `city`；`region` 保持原样（筛选、`country_code` 触发器、SEO 都依赖它） | 根仓 + 采集机 + 生产 Supabase | 真实行回放 3,000 条人工核对：`US, WA, Seattle`→Seattle、`AU, NSW, Sydney`→Sydney、`IN, TS, Hyderabad`→Hyderabad、`SG, Singapore`→Singapore、`California, United States`→NULL、`USA - New York - Malta`→New York；全库回填 76 万行后活跃城市非空率 **84%**（`ats_location` 68.3 万 / `remote` 4.0 万 / `multi` 3.8 万 / 真空 5.9 万）；feed 实测已返回 `city`/`city_source` 两个键；`pnpm run ts-check` 绿 | 站点 `alter table public.jobs_v3 drop column if exists city, drop column if exists city_source;`；上游 `app/services.py.bak-r17b-city-20261214-1518` + `models.py.bak-r17-city-*` + `schemas.py.bak-r17-city-*` 回滚后 rebuild `worker bulk-worker api`；回填明细表 `jobs_city_backfill_20261214` 单条 SQL 还原 |

#### 2026-12-09 执行记录（第 1 层）

- **数据轮（正文 + 结构死锁）**：空正文 **27,228 → 24,315**（Greenhouse **12,599 → 9,691**，其余基本是源站已下架的 9,998 个 id）、有正文但 `item_count=0` **2,306 → 350**；新增正文 2,908 条、结构化条目 +73,370。剩余空正文约 1.46 万来自公司官网，须按 `job-company-field-connector-runbook.md` 逐公司开连接器。
- **D1-6（解析器 + 回填）**：修 R1/R2/R3/R4/R5（显式币种+小数的时薪推断、多档区间只取第一档、截断串/预算串拒收、`per hour` 粘数字），`test-salary-parse` **41 checks**；生产 dry-run 76,600 条文本中可解析 **5,116**、拒收 **775**；已 `--apply` 写入 5,116 条，`salary_min` 非空 **70,719 → 75,825**，有文本无解析值 **5,883 → 775**，多档抽样 6/6 与首段一致。回滚：把 `.tmp/salary-gap-ids-before-backfill.json` 的 5,883 个 id 的 `salary_*` 置回 `null`。**未做**：`salary_parse_status` / `salary_multi_band` 两列（生产 5432/6543 关闭、无 DDL），标记暂留在解析返回值里。
- **D1-8（Grounded 抽取）**：新建抽取 + 提拔两层，canary 25 条写入（section 补齐 23 处、`facets.skills` 3 处、`workplace_type` 1 处且证据句为原文），成本 ≈ **¥1.64/千条**；全库批量与详情页展示 summary/技能/六维待下一轮。

#### 2026-12-10 执行记录（D1-5 公司基础画像 · 官方源补全）

- **迁移 `0183_company_basic_profile.sql` 已在生产应用**（只增列，零破坏）：`listed_status/ticker/exchange/employees/wikidata_qid/sec_cik/website/profile_fields/enrichment_source/enriched_at` + `company_job_volume` 视图（按在招岗位量排序，Top 1,000 = **80.51%** 在招岗位 / 440,016 条）。
- **采集层**：`src/lib/company-enrichment/` 九模块（SEC EDGAR / Wikidata / Wikipedia / 官网 + 合并层），`scripts/company-profile-enrich.ts` 按岗位量取 Top N、逐字段只补空、写 `profile_fields` 证据（source_kind + 可点开 URL + 抓取时间），`test:company-enrichment` **111 checks**。
- **生产结果（Top 1,000，先 dry-run 后 `--apply`）**：有简介 **597 → 733**、有行业 **235 → 479**、有规模 **43 → 117**、有总部 **146 → 345**、上市状态 public **0 → 228**、ticker **201**、官网 **808**、有证据行 **831**；按岗位加权：简介 **59.7% → 66.56%**、行业 **53.36%**、规模 **25.52%**、Logo **70.91%**、上市 **37.75%**。全库：简介 826→963、行业 333→580、员工数 75。
- **质量修正**：清空 139 条「SEC 申报地址当总部」的错误 `hq_country`（外国发行人申报地址在纽约，已改为注册地 + 地址双美国才写 United States）；清空 18 条招聘页/停放域名文案并由 Wikipedia 回填；Wikidata 同名候选改为「标签严格相等优先 + P31 组织门控 + 唯一才采用」（Goldman Sachs 的子公司别名曾使母公司被判歧义）；`US company`/`UK company` 这类泛化描述一律拒收。
- **未做**：`jobs_v3.company_id` 外键与 ≥95% 回填（改走独立卡，需 68 万行回填与迁移）；Logo 覆盖率本轮未动（维持 724/1,000，按岗位加权 70.91%）。
- **回滚**：迁移可按文件头 SQL 直接 drop 列/视图；数据回滚只动「本轮新增且非空」的字段：`update companies set description=null,… where enriched_at >= '2026-12-10' and profile_fields ? 'description'`（先备份 `companies` 相关列）。

#### 2026-12-10 执行记录（D1-5 第二轮：实体绑定 + 域名/Logo + 简介补漏）

- **实体绑定（`0184` + `0185`）**：`jobs_v3.company_id bigint`（可空）+ 部分索引 + `on delete set null` 外键（回填后 `validate constraint` 通过）；`scripts/jobs-company-id-backfill.sql` 按 id 窗口每批 2 万行、可重入，生产非空率 **0 → 100.00%**（**688,504 / 688,505**，唯一未绑定是历史脏名 `DoorDash Mexico` 的 1 条岗位）。`0185` 增加 `BEFORE INSERT OR UPDATE OF company` 触发器 `jobs_set_company_id`：同步器新写入岗位在 `company` 落库时自动绑定，绑定率不会随新数据下降。
- **域名与 Logo**：Top 1,000 缺域名公司跑证据式域名探测（只收 `verified`：ATS slug / 公司名候选 → HTTP 200 + title 命中，`blocked / unresolved` 一律不入库；Top 1,000 的 22 条 verified 逐条人工复核后只放行 9 条，冒名/停放站全部丢弃），全库 `domain` **1,052 → 1,857**；`company-logos.ts` 只从公司自己站点的 `apple-touch-icon` / `icon` / `og:image` 取图并落自有桶（不用第三方 favicon 服务），`logo ok` **1,006 → 1,436**。按岗位加权 Logo 覆盖 **70.91% → 73.82%**（Top 1,000：723 家 / 84.37% → 730 家 / 84.61%）。
- **简介补漏与清洗**：上一轮 267 家无简介的成因是 SEC-only 首跑先写了 `enriched_at`，后续 Wikidata / Wikipedia 轮被 30 天幂等整批 `skip_recent` 跳过。本轮加两条召回：**名字变体**（`Inc / Corporation / Systems…`，标签严格相等才算）与**官网域名消歧**（Wikidata `P856` host ↔ 公司域名；并列时先按「标签等于公司名」、再按「唯一有 enwiki 条目」收口），补出 32 家真实简介（Abbott / AstraZeneca / Stryker / CACI / Snowflake / Veeva / RBC / Rocket Lab…）。同一轮把「广告文案」清掉：`isUsableSiteDescription` 新增竖线标题、祈使句 CTA、短标题无谓语三条门槛，清空 **44** 条官网来源的「Discover… / Learn… / World leader… / 品牌 | 口号」式文案；另清 2 条同名不同实体（`Box` 命中日本艺人事务所、`ION Group` 命中 Influencer Orchestration Network）。最终 Top 1,000 有简介 **719** 家（岗位加权 **82.78%**），全库岗位加权 **69.11%**，均高于 D1-5 的「≥60% 岗位」验收线；每条简介都带 `profile_source_url`（0 条缺证据）。
- **质量修正**：`ATS_HOSTS` 补 `avature.net / jobs2web.com / brassring.com / kenexa.com`，官网抓取前置拦截 ATS 域名（McKinsey 的 `domain=mckinsey.avature.net`、`website=https://avature.net/` 已清空并回填 mckinsey.com）；域名抽检清掉 5 家误绑（`Divergent → divergent.com`、`Precision Medicine Group → precisionmedicinegroup.com`、`Veeva → veeva.io`、`Fidelity & Guaranty Life → fidelity.com`、`ION Group → ion.co`），清空同时把 `logo_*` 置回 `pending`。
- **测试与实链**：`test:company-enrichment` **111 → 127 checks**、`test-company-domain` 增补 ATS 域名判定；`ts-check` 绿；前端 `/app` 搜 IBM 复核：Logo 256×256 已上屏、卡片显示「上市 / 行业 / 规模 / 一句话简介」、详情页简介 + 行业 + 人数 + 总部 + 交易所 + 官网，1440 与 390 均无横向溢出。
- **未做 / 待办**：`jobs_search_v1` 视图未加 `company_id`（重建视图要全量刷新，留到检索改造一起做）；Top 1,000 仍有 **210 家**只有 ATS 看板、没有可验证官网（人力/猎头/派遣公司与垃圾公司行，42,747 条岗位），另有 **45 家**官网 403/挑战页只有 16–32px 图标，这些按「宁可留空不猜」保留首字母块；清空的 46 条广告文案待 Wikimedia 可达时用 `--retry --sources=wikidata,wikipedia` 重新补（本轮收尾时本机代理不可用）。

#### 2026-12-10 执行记录（D1-5 第三轮：批量召回 + 交叉核验）

- **背景**：第二轮收尾时本机代理（127.0.0.1:7897）中断，域名分片 06–09 与简介重抓全部 `fetch-failed`。代理恢复后重跑，并换掉「逐家试域名 + 逐家抓官网」的低效打法。
- **域名（`0186`）**：`domain_source` 新增 `clearbit` 档。`scripts/company-domain-backfill.ts` 增加 `--clearbit / --clearbit-only`：用 Clearbit 公开 suggest 接口按公司名取候选域名，再叠**两道**核验——① 候选域名标签必须等于公司名（全名连写 / 缩写 / 前两词连写），② 这家官网首页（或 `/careers`）的招聘链接必须指向我们库里同一个 board（`lever.co/<slug>`、`greenhouse.io/<slug>`、`ashbyhq.com/<slug>`…）。2,915 家无域名公司跑批：标题校验通过 968 家 → 过第二道 **346 家**入库，`domain` **2,126 → 2,472**。抽检有效：`Wayve → wayve.es`、`iFood → ifood.tv`、`Vast → vast.gg`、`Sierra → sierra.com`、`Radiant Industries → radiantindustries.in` 五个同名误配全部被第二道拦下；候选结果落盘缓存（每 200 条持久化），接口返回错误体时按空候选处理。
- **简介（批量召回）**：新增 `scripts/company-wikidata-bulk.ts`（一次 SPARQL 查 100 个公司名，取英文 `schema:description` / `P856` / 行业 / 员工数，P31 组织门控）与 `scripts/company-wikipedia-bulk.ts`（search 找条目 → REST summary 取首段，带并发、通用词与消歧义拦截）。Wikidata 三批 3,785 个名字命中并入库 **671 条**；Wikipedia 三轮 2,614 个名字入库 **294 条**。质量门槛与产品侧 `isUsableCompanyDescription` 对齐，另剔「X 公司成立于某年」「只有地点没有业务」两类低信息量描述；跑完抽查发现 **8 条通用词条目被误当公司**（`Scribe` 抄写员、`Kodiak` 棕熊、`Mariner` NASA 计划、`Schrdinger` 方程、`Sentry` 漫威角色、`SMX` 马尼拉会展中心、`Turing` 图灵机、`Jushi` 古代部族），已清空并入 `scripts/company-wikipedia-bulk.ts` 的拦截规则。全库有简介 **950 → 2,064** 行；Top 1,000 有简介 **719 → 784** 家；按岗位加权 **69.11% → 77.85%**，0 条简介缺 `profile_source_url`。
- **Logo**：`company-logos.ts` 跑完 908 家新域名队列（ok 758 / missing 110 / error 40），再对 missing+error 走一轮 `--retry`（ok +14，其余 216 家只有 <48px 图标或 403，按规则记 missing 回落首字母块）；`logo ok` **1,436 → 2,208**，按岗位加权 **73.82% → 75.99%**。
- **官网收口**：对「有域名 + 有 Logo + 无简介」的 969 家定向跑 `--sources=site`（`website` 兜底后这批才真正被抓），site 命中 **784**、写入 **904** 行；全库有简介最终 **950 → 2,803** 行，按岗位加权 **69.11% → 80.74%**（Top 1,000 有简介 **719 → 785**），0 条简介缺 `profile_source_url`。
- **域名规范化**：清掉 37 条把招聘子域当官网的 `domain`（`careers.ibm.com`、`jobs.bayada.com`、`apply.careers.microsoft.com`… → 可注册域），可注册域规则与 `company-domain.ts` 一致（含 `co.uk` 这类多段后缀）。
- **抓官网兜底**：`enrichCompany` 原来只认 `company.domain`，只填了 `website`、`domain` 为空的（Deloitte / Bertelsmann / Gopuff 这批）整批跳过官网抓取；改为 `domain ?? websiteDomain(website)`，新增 `websiteDomain` 与 5 条测试，`test:company-enrichment` **127 → 132 checks**。
- **未做 / 待办**：465 条「标题校验过、但官网没挂 board 链接」的 Clearbit 候选（Nubank、JD Sports、Bluelight Consulting 这类真命中也在里面）留在 `.tmp/clearbit-unlinked.tsv` 待人工或换证据复核，不自动入库；剩余 3,200 余家无简介的公司多为 ATS-only 派遣/猎头行（无官网、无维基条目），按「宁可留空不猜」保留首字母块与空简介。

#### 岗位流水线收敛与可读性治理清单（J1–J3）

| 批次 | 卡号 | 小任务 | 仓库 | 状态 | 验收口径 |
| --- | --- | --- | --- | --- | --- |
| **Batch 1** | **J1-1** | 收口 F2-2b 双仓未提交改动并登记 `J1–J3` 治理清单 | 双仓 | ✅ 已完成 | 根仓 `a081282` + 前端 `f4c8e80` 提交；`test-job-filter-contract`/`test-job-card-v2` 与前端 mock 7/7 绿 |
| **Batch 1** | **J1-2** | 脏 JD 前置清洗器 + 泛词技能过滤 + 多工作模式冲突守卫 | 根仓 | ✅ 已完成 | 提交 `b6344e6`；`test-job-jd-cleaner` 全过、`test-job-llm-extraction` 19/19 绿 |
| **Batch 1** | **J1-3** | Grounded 抽取与提拔升级 `jd-llm-v2`（提炼短句 + 覆盖脏段落 + 精准采样 `--ids`） | 根仓 | ✅ 已完成 | 提交 `8147a13`；`test-job-llm-extraction` 20/20、`test-job-llm-promotion` 17/17、`eslint` 全绿 |
| **Batch 1** | **J1-4** | 真实坏样本 `jd-llm-v2` dry-run 效果对比（仅预览、不写库） | 根仓 | ✅ 已完成 | 6 条真实坏样本（Dell `#684491` / Scale AI `#407359` / Alice & Bob `#649645` / Deloitte `#222446` / ConnectWise `#683888` / GiveDirectly `#683887`）dry-run 全过，0 解析失败，¥1.82/千条 |
| **Batch 1** | **J1-5** | `liorvix-web` 详情页去重渲染 + 岗位速览 + 技能芯片 + 中文段落标题 | `liorvix-web` | ✅ 已完成 | `node --check js/detail.js` 与 `smoke` + `job-filters` 7/7 绿；有结构化段时自动折叠官网原文到底部 `<details>` |
| **Batch 2** | **J2-1** | `needs_detail` 空正文岗位首页推荐流降权门禁 | 根仓 | ✅ 已完成 | 提交 `9a9ccc9`；[job-listing-gate.ts](src/lib/job-listing-gate.ts) 接入 `/api/jobs`（首页缓冲+页内 Tier 2>1>0 稳态降权，未加全表 scan），`test-job-listing-gate`、`test-job-filter-contract`、`test-job-card-v2` 与 `eslint` 全绿 |
| **Batch 2** | **J2-2** | 补正文 / 清洗 / 薪资解析 / `jd-llm-v2` / `facets` 刷新收拢至单一主调度链路 | 根仓 | ✅ 已完成 | 提交 `2eb8d93`；`deriveFieldsEnabled` 默认开启（`job-derived-fields` 38/38），有界 `job-llm-worker` 接入 `runCycle` 并输出 `[Job Pipeline] cycle summary`，`test-job-llm-worker`、`test-job-llm-extraction`（20/20）、`test-job-llm-promotion`（17/17）与 `eslint` 全绿 |
| **Batch 3** | **J3-1** | 按公司完整批次连续 2 轮未见自动下架 | 根仓 | ✅ 已完成 | 提交 `4062d07`；[job-batch-delist.ts](src/lib/job-batch-delist.ts) 实现完整批次判定 + `≥50%` 骤降熔断 + `≥1h` 双轮间隔保护 + 下架后刷新 `refresh_job_facets`，`test-job-batch-delist` 与 `eslint` 全绿 |
| **Batch 3** | **J3-2** | 前端 `/verify` 疑似 404/410 入复核队列二次确认真下架 | 双仓 | ✅ 已完成 | 根仓 `4df9808` + 前端 `96d27da`；`/verify?queue=1` 只写 `job_sync_records` 复核信号不因浏览关岗，[job-maintenance.ts](src/lib/job-maintenance.ts) 优先队列覆盖 `[404, 410]` 并刷新 facets；`test-job-link-verify-queue`、`test-job-close-guard` 与前端 7/7 绿 |
| **Batch 4** | **J4-1** | 统一脏正文/导航栏污染检测器 + 止血 `job-official-detail` 与 `job-maintenance` 乱抓 HTML | 根仓 | ✅ 已完成 | 新增 [job-description-quality.ts](src/lib/job-description-quality.ts) 拦截 `nav_menu` / `page_chrome` / `careers_listing_shell` / `application_form_shell` / `content_shell`；[job-official-detail.ts](src/lib/job-official-detail.ts)、[job-maintenance.ts](src/lib/job-maintenance.ts) 与 [job-detail-payload.ts](src/lib/job-detail-payload.ts) 禁入与读时隐藏脏正文；`test-job-description-quality`、`test-job-maintenance-content`、`test-job-detail-payload` 全绿 |
| **Batch 4** | **J4-2** | Greenhouse + Workday 官方 API 自动补正文 Worker 接入主调度 + 标题式公司名清洗 | 根仓 | ✅ 已完成 | 新增 [job-greenhouse-enrichment-worker.ts](src/lib/job-greenhouse-enrichment-worker.ts)（Greenhouse 60/轮 + Workday CXS 20/轮）接入 [job-background-worker.ts](src/lib/job-background-worker.ts)；[job-description-enrichment.ts](src/lib/job-description-enrichment.ts) 与 [backfill-greenhouse-descriptions.ts](scripts/backfill-greenhouse-descriptions.ts) 支持 `source_key + ?gh_jid=` 自定义域名；新增 [job-company-name.ts](src/lib/job-company-name.ts) 接入 [jobs-feed.ts](src/lib/jobs-feed.ts)；[job-llm-worker.ts](src/lib/job-llm-worker.ts) 跳过脏正文；`test-job-greenhouse-worker`、`test-job-company-name`、`test-job-description-enrichment`、`test-job-llm-worker` 全绿 |
| **Batch 4** | **J4-3** | 存量导航栏/壳页污染正文诊断与修复脚本（`scripts/repair-polluted-descriptions.ts`，dry-run 优先） | 根仓 | ✅ 已完成 | [repair-polluted-descriptions.ts](scripts/repair-polluted-descriptions.ts) 默认 dry-run 且拒绝写入本地代理；在 `127.0.0.1:5439` `--limit=500` dry-run 实测检出 12 条脏正文（DigitalOcean `#694315` 等），12/12 从 Greenhouse 官方 API 命中 5.5k–8.7k 真实 JD；待生产环境执行 `--apply` 写库修复 |
| **Batch 5** | **J5-1** | `liorvix-web` 详情页弃用旧正则乱分点，新增原生块级 JD 排版器 `js/jd-format.js` | `liorvix-web` | ✅ 已完成 | 新增 [jd-format.js](liorvix-web/js/jd-format.js) 并在 [detail.js](liorvix-web/js/detail.js) 中仅对带 `llm` 块展示结构化分栏，非 AI 岗位走原生小标题/自然段/合并要点排版；`node --check` 通过，Zocdoc `#694485` 实测 7 个小标题 + 4 个合并列表（32 条）+ 13 段 |
| **Batch 5** | **J5-2** | 零 AI 官方正文提取器 `src/lib/job-text-extractor.ts`（薪资/经验/工作方式/核心技能）并接入 `jobs-feed.ts` 与 `job-description-enrichment.ts` | 根仓 | ✅ 已完成 | 新增 [job-text-extractor.ts](src/lib/job-text-extractor.ts)（复用 `salary-parse` 与 `parseExperience` 并拦截 `18 years old` 年龄误判），接入 [job-description-enrichment.ts](src/lib/job-description-enrichment.ts) 与 [jobs-feed.ts](src/lib/jobs-feed.ts)；`test-job-text-extractor`、`test-job-standard-fields` 等 10 项单测 + `tsc` + `eslint` 全绿 |
| **Batch 5** | **J5-3** | 存量漏提字段回填脚本 `scripts/backfill-extracted-fields.ts`（dry-run 优先、只补空列、带 `field_evidence`） | 根仓 | ✅ 已完成 | 新增 [backfill-extracted-fields.ts](scripts/backfill-extracted-fields.ts)（默认 dry-run、只补空列）；`127.0.0.1:5439` `--limit=500` dry-run 实测补提薪资 `110` 条、经验 `132` 条、工作方式 `17` 条、技能 `29` 条（待生产移植部署后执行 `--apply`） |
| **Company** | **D1-5b** | 权威公司展示卡与公司详述补厚（Wikipedia 900 字摘要 + `company-showcase` 溯源 + `active_jobs` 聚合 + `liorvix-web` `.jdco` 展示卡与一键查该公司在招岗） | 双仓 | ✅ 已完成 | 前端 `5e407b2` + 根仓完成；[wikipedia.ts](src/lib/company-enrichment/wikipedia.ts) 放宽到 900 字多句摘要；新增 [company-showcase.ts](src/lib/company-showcase.ts) 接入 `/api/jobs/[id]` 输出有序溯源 `sources` 与 `company_job_volume.active_jobs`；`test-company-enrichment` 132 checks、`test-company-showcase` 5 checks、`eslint` 0 错、`liorvix-web` Playwright 14/14 绿、`preflight` 8/8 绿，`:5300` IBM `#694566` 实机验收（`7,692` 个在招岗、Wikidata·Wikipedia 溯源、0 控制台错、0 横向溢出） |
| **Auth** | **A2-1** | 求职平台级认证与新用户冷启动：统一 OTP 注册/登录 + `/api/auth/me` 单一状态源 + 工作台就地登录弹窗/动作续跑 + 2 步新手引导 | 双仓 | ✅ 已完成 | `/api/auth/otp` 支持新邮箱自动创建账户（`shouldCreateUser: true`），`/api/auth/me` 严格按 Bearer token 返回认证与引导状态（不触发 `local-dev` 兜底）；`liorvix-web@e0d4b88` 就地 `#authMask` 完成登录后自动续跑待执行动作、2 步 `#onboardMask` 定制意向与上传简历，且 `/login` 保留密码登录入口；ESLint + `tsc --noEmit` 0 错误、Playwright mock 25/25 PASS、`preflight.mjs` 8/8 PASS、`:5200/:5300` Chrome 实机 0 报错 |

#### 签证支持统计升级清单（V1-1 ~ V1-5）

| 批次 | 卡号 | 小任务 | 仓库 | 状态 | 验收口径 |
| --- | --- | --- | --- | --- | --- |
| **Visa** | **V1-1** | 重写岗位级高精度签证解析器 `parseSponsorshipFromText`（清除 EEO/relocation/白名单误判、修复 `require sponsorship` 反转、补齐 ITAR/EAR/Clearance/Citizenship 识别与原文摘录） | 根仓 | ✅ 已完成 | 新增 [job-sponsorship-parser.ts](src/lib/job-sponsorship-parser.ts) 并接入 [utils.ts](src/lib/utils.ts)、[jobs-feed.ts](src/lib/jobs-feed.ts)、[check-sponsor](src/app/api/jobs/check-sponsor/route.ts)；`test-job-sponsorship-parser` 44 checks 全绿；`eslint` + `tsc --noEmit` 0 错误；实库 `--limit=1000` dry-run 混淆矩阵 `unknown->no: 205`（citizenship 74 / explicit_no 50 / itar 41 / clearance 40），Blue Origin/New Relic/Rocket Lab 抽样无误判 |
| **Visa** | **V1-2** | 官方企业签证数据表（`company_sponsorship_records`）与美/英（USCIS H-1B + UK Home Office Skilled Worker）导入及实体对齐流水线 | 根仓 | ✅ 已完成 | 新增 [0187_company_sponsorship_records.sql](supabase/migrations/0187_company_sponsorship_records.sql)（`company_id + country_code + program` 隔离与 RLS）、[company-sponsorship-matcher.ts](src/lib/company-sponsorship-matcher.ts)、[import-company-sponsorship.ts](scripts/import-company-sponsorship.ts)；`test-company-sponsorship-matcher` 44 checks 全绿；实机拉取 UK Home Office (`2026-12-10`, 121,321) + USCIS FY2022–2023 (62,301) 对齐 5,228 家企业：命中 US `1,017` 家 / GB `545` 家，Top 25 US & Top 20 GB 抽检 0 误配 |
| **Visa** | **V1-3** | 岗位列表/详情融合计算、高性能筛选（`supported`/`explicit`/`exclude_no`）与 `facets` 统计改造 | 根仓 | ✅ 已完成 | 新增 [company-sponsorship-service.ts](src/lib/company-sponsorship-service.ts) 与融合单测 [test-sponsorship-fusion.ts](scripts/test-sponsorship-fusion.ts)（31 checks 全绿）；`/api/jobs` 与 `/api/jobs/[id]` 输出四态 `sponsorship` / `sponsorship_signal`（`test-job-card-v2` 与 `test-job-filter-contract` 绿、`eslint`/`tsc` 0 错），`:5200` `country=US/GB&sponsorship=supported` 及 `#704707` 实机全通 |
| **Visa** | **V1-4** | `liorvix-web` 工作台签证筛选与详情页官方签证背书/JD 原文溯源展示及非签证刚需国别降噪 | `liorvix-web` | ✅ 已完成 | `liorvix-web@661499b`（`bridge.js`/`state.js`/`filters.js`/`jobs.js`/`detail.js`/`style.css`）；四态徽标（`Sponsor 明确`/`H-1B 历史支持`/`UK 持牌雇主`/`不支持 Sponsor` + `CN` 降噪）、`#visaFriendly` 切换 `sponsorship=supported` 与详情页 `.jdvisa-ev` 溯源卡上线；`node --check`、Playwright mock **26/26 PASS**、`preflight` **8/8 PASS**、`:5300` 实机 1440/390 无溢出 0 报错 |
| **Visa** | **V1-5** | 签证官方数据季度更新手册与加拿大 LMIA / E-Verify 扩展 | 根仓 | ✅ 已完成 | 固化 [visa-sponsorship-runbook.md](docs/visa-sponsorship-runbook.md)（USCIS/GOV.UK 官方入口、0187 迁移与回滚 SQL、dry-run/`--apply`、季度核验与 CA LMIA 扩展指引） |

#### 覆盖率与数据饱满度治理清单（E1-1 ~ E1-5）

| 批次 | 卡号 | 小任务 | 仓库 | 状态 | 验收口径 |
| --- | --- | --- | --- | --- | --- |
| **Enrich** | **E1-1** | 签证大厂覆盖翻倍：子公司/业务线后缀安全归一化（唯一性守卫）+ Top 企业法律主体别名表（Oracle/Citigroup/Wells Fargo/Capital One/Bosch/Hitachi/State Street/Abbott/TD Bank/J&J/Labcorp 等） | 根仓 | ✅ 已完成 | [company-sponsorship-matcher.ts](src/lib/company-sponsorship-matcher.ts)（`Object.hasOwn` 安全别名 + 唯一子公司剥离）；`test-company-sponsorship-matcher` **60 checks**、`test-sponsorship-fusion` **31 checks** 全绿；实库 dry-run：US **1,017→1,151 家**（全库岗位占比 **33.67%→44.82%**）、GB **545→669 家**（**15.60%→24.64%**），Oracle/Citigroup/JPMorgan/Bosch/Wells Fargo/Capital One/State Street/Abbott/J&J 抽检 0 误配 |
| **Enrich** | **E1-2** | 第三方聚合站/中介刷屏源识别与默认推荐流稳态降权（`Jobgether`/`TowardJobs`/`HRtechX`/`CFO Insights` 等，保留精确搜索） | 根仓 | ✅ 已完成 | 新增 [job-aggregator-filter.ts](src/lib/job-aggregator-filter.ts) 并接入 [job-listing-gate.ts](src/lib/job-listing-gate.ts)（Direct T2 > Direct T1 > Aggregator Ready > T0，支持 `JOBS_DEMOTE_AGGREGATORS=false` 回滚）；`test-job-aggregator-filter` **19 checks** 与 `test-job-listing-gate` 全绿 |
| **Enrich** | **E1-3** | 公司 Logo WAF 绕过补全（Wikidata `P154` 官方高清 Logo 抓取 + 已验证域名图标兜底，dry-run 优先） | 根仓 | ✅ 已完成 | 新增 [company-logo-wikidata-backfill.ts](scripts/company-logo-wikidata-backfill.ts)（SPARQL P154 + `wbgetentities` 降级 + 已验证域名 S2 兜底，拒绝本地代理 `--apply`）；`--limit=60` dry-run 实测找回 **15** 家缺失直招名企 Logo（含 State Street/AMD/Goldman Sachs/Dell Technologies/Illinois Tool Works/Microchip 等） |
| **Enrich** | **E1-4** | 公司简介零爬虫反提（从 `jobs_v3` 正文提取 `About <Company>` 原文段落回填 `companies.description`，dry-run 优先） | 根仓 | ✅ 已完成 | 新增 [jd-bio.ts](src/lib/company-enrichment/jd-bio.ts) 与 [company-desc-from-jd.ts](scripts/company-desc-from-jd.ts)（过 `isUsableCompanyDescription`/`isUsableSiteDescription` 门槛并拦截招聘套话）；`test-company-jd-bio` **14 checks** 全绿；`--limit=50` dry-run 提取 **19/50（38.0%）** 家缺简介直招公司概述 |
| **Enrich** | **E1-5** | 薪资三层参考体系（Tier 1 同公司×同方向×同国家真实在招中位数 + Tier 2 官方行业基准 + 详情页分层标注） | 双仓 | ✅ 已完成 | [salary-benchmark.ts](src/lib/salary-benchmark.ts) 新增 Tier 1 同公司同类岗 P25–P75（需 `≥3` 样本、主币种隔离、15m 缓存）并接入 `/api/jobs/[id]`；`liorvix-web@9d4dfd2`（[detail.js](liorvix-web/js/detail.js)）展示区间并严格区分「本公司参考薪资」与「同职能参考薪资」；`test-salary-benchmark-tier1` **14 checks**、`eslint`、`tsc` 及前端 12/12 E2E 全绿 |

#### 签证覆盖再提速清单（V2-1 ~ V2-4）

| 批次 | 卡号 | 小任务 | 仓库 | 状态 | 验收口径 |
| --- | --- | --- | --- | --- | --- |
| **Visa v2** | **V2-1** | 迁移 `0188`（支持 `nl_ind_sponsor`）、公司名脏尾缀清洗、长尾科技/金融别名库及 DOL LCA (FY2024–2026) / 荷兰 IND / 加拿大 LMIA 解析器与导入器升级 | 根仓 | ✅ 已完成 | 77 checks 全过；5,228 家企业 dry-run：US 1,154（占比 44.91%）、GB 676（占比 25.58%）、NL 112（实采 13,104 家 IND 雇主）；DOL/CA 支持 `.tmp/visa-data/dol/` 与 `.tmp/visa-data/ca/` 本地 CSV 导入 |
| **Visa v2** | **V2-2** | 签证分级展示（解锁 `1–4` 份获批的 `520` 家美国企业为 `limited` 档，同时不污染高置信 `supported` 筛选）与 `NL`/`CA` 国家融合支持 | 根仓 | ✅ 已完成 | `test-sponsorship-fusion` 42 checks 全过；`limited` 解锁 520 家（`usStrong=634`, `usLimited=520`）；`?sponsorship=supported` 40/40 (100%) 均为 `strong` 无低频污染 |
| **Visa v2** | **V2-3** | `liorvix-web` 列表卡片与详情一体化签证卡支持 `少量 H-1B 记录`、`NL 持牌雇主` 与 `CA LMIA 支持` | `liorvix-web` | ✅ 已完成 | commit `2aa09ec`；Playwright mock 26/26 全过；`preflight` 8/8 PASS；实机 `:5300` 1440/390 0 溢出 0 报错 |
| **Visa v2** | **V2-4** | 全量校验与改造前后实机 `:5200` 覆盖率对比测试 | 双仓 | ✅ 已完成 | `eslint` 0 error、`tsc` 通过；`:5200` 40条抽样覆盖率：全区 27.5%→30.0%（11→12/40），美国 40.0%→45.0%（16→18/40），英国 45.0%（18/40），荷兰 0%→42.5%（0→17/40） |

#### 企业 Logo 质量与覆盖率升级清单（L2-1 ~ L2-4）

| 批次 | 卡号 | 小任务 | 仓库 | 状态 | 验收口径 |
| --- | --- | --- | --- | --- | --- |
| **Logo v2** | **L2-1** | 后端运行时打通 `website -> domain` 回流、脏尾缀母公司 Logo 复用及高频知名公司域名表补全 | 根仓 | ✅ 已完成 | `test-company-logo` 新增 `website` 兜底与母公司归一化单测全绿；`Pave`/`Taxfix`/`Spear Bio`/`CLEAR - Corporate`/`Charles River Associates` 等实时补出可用 Logo |
| **Logo v2** | **L2-2** | 离线脚本 `scripts/company-logos.ts` 支持 `website` 域名兜底与只读 `--dry-run` 校验 | 根仓 | ✅ 已完成 | `company-logos.ts --dry-run --limit=15` 跑通（`ok 10 / missing 4 / error 1`，含 8 家 ATS 直取），成功读取无 `domain` 但有 `website` 的企业 |
| **Logo v2** | **L2-3** | `liorvix-web` 升级智能双字母 Monogram（跳过虚词/脏尾缀 + 8 色确定性色板）与 `.tile`/`.jdtile` 白底留白规范 | `liorvix-web` | ✅ 已完成 | commit `aed3f91`；Playwright mock 36/36 全过；`preflight` 8/8 PASS；实机 `:5300` 1440/390（亮/暗主题）0 溢出 0 报错 |
| **Logo v2** | **L2-4** | 全量验证、实机 `:5200` 改造前后 Logo 覆盖率对比与双仓提交 | 双仓 | ✅ 已完成 | `eslint` 0 error、`tsc` 通过；`:5200/api/jobs?limit=100` 覆盖率 **89% → 95%**（自有桶 90 + favicon 5，缺失由 11% 降至 5%） |
| **Logo v2** | **L2-5** | `scripts/company-logos.ts` 增加 `--by-jobs` 在招岗量优先排序，并升级离线 `--allow-third-party`（`favicon.im?larger=true`、`≥48px` 过滤与熔断保护） | 根仓 | ✅ 已完成 | `eslint`/`tsc` 通过；新增连续失败源熔断与在招岗量优先排序，高薪/高在招 WAF 企业入桶率达 **44.1%** |
| **Logo v2** | **L2-6** | 执行 Batch 2A（WAF/403 已知域名企业离线入桶）与 Batch 2B（剩余 `pending` ATS 清扫）并验收覆盖率 | 根仓 | ✅ 已完成 | Batch 2A `ok 146/331` + Batch 2B `ok 62/402`（0 error）；两轮合计净增 **+459 家**自有图，全库 `supabase.liorvix.com` 达 **3,549/5,228（67.9%）**，`:5200/api/jobs?limit=100` 保持 **99%**（自有桶 98%） |

> **Phase 1 出口门禁**：上述 8 张卡全部验收通过，否则 **禁止进入 Phase 2 的正式上线切换**（Phase 2 前端的拆弹工程 F2-1 可同步准备，但岗位字段联调以 Phase 1 口径为准）。

---

### Phase 2：支柱 1B + 支柱 2 · `liorvix-web` 模块化重构与竞品级核心体验

| 卡号 | 任务 | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **F2-1** | **前端拆弹与 CSS Token 收敛**：将 5,552 行 `app.js` 拆为原生 ES Modules（`js/state.js`、`js/jobs.js`、`js/detail.js`、`js/match.js`、`js/resume.js`、`js/ats.js`、`js/mock.js`、`js/ui.js`），单文件 `≤400 行`；在 `server.mjs` 白名单登记；合并 `style.css` 双重覆盖层，统一亮/暗色 Design Token | `liorvix-web` | 无构建步骤直接刷新加载；`node --check` 全过；9 视图切换无控制台报错；`style.css` 无重复 `.job` 覆盖层 | `git revert <sha>`（每拆 1 个模块即提交 1 次并过 Playwright） |
| **F2-2** | **岗位列表竞品级重构**：① 首屏请求 30 预缓冲，展示 **20 条/批**（`≤720px` 15 条）；② 同名跨地合并为「N 个地点」；③ **同公司 `cap=2`** + 折叠按钮「还有 N 个来自 X · 展开」；④ 砍掉双轨页码，统一「加载更多（已显示 / 总数 / 已折叠）」；⑤ 桌面常驻高频筛选（用工类型/远程/24h·7d/国家）+ 抽屉全部筛选 + 服务端 `facets` 计数；⑥ 缺失薪资/截止/赞助显式标「未公开/未核实」，覆盖 `<90%` 隐藏薪资排序；⑦ 独立收藏夹拉全量服务端收藏 | `liorvix-web`（如需全量收藏补旧接口则在根仓登记） | 真实数据审计下：首屏 20 条唯一公司 **≥12 家**、单公司 **≤2 条**；连续同公司 **≤2 条**；0 例假排序/误标；Playwright 1440/390 暗亮双主题 E2E 绿 | 模块化后单文件独立回滚 |
| **F2-2b** | **岗位搜索筛选模块 v2（五个主筛选 + 州省两级）**：地区先国家后州/省（`?state=CC:token` 服务端 region 文本匹配）、岗位类型（13 职能大类 + 简历方向置顶标记）、经验段、工作类型、更新时间（24h/3d/7d/30d）；五个入口独立弹层，选中实时生效，条件 chip 可展开/清除；卡片 logo 去边框、标题/公司/薪资层级重排；登录且简历已确认时按方向自动筛选，未登录时最新岗位会话级确定性打乱 | 双仓（根仓 API + `liorvix-web`） | 根仓 `ts-check` + `test-job-filter-contract` 绿；`/api/jobs?state=CA:alberta` 返回 Alberta 地点且非法值 400；`/api/jobs/filters` 返回 77 条 subdivisions；前端 `jobs-list` 5/5、`smoke` 6/6、`job-filters` 1/1、`preflight` 8/8；1440/390 截图无横向溢出 | 后端 `git revert` + 前端 `git revert`；`state` 参数可空零破坏 |
| **F2-3** | **岗位详情抽屉重构**：首屏决策事实卡（标题/公司/地点/薪资/Sponsor/截止）+ **常驻粘性 CTA 栏**（去官网 / 收藏 / 去 ATS 优化 / 去模拟面试）；JD 六段（概述/职责/加分/福利/公司/签证）按数据有则展、无则折叠或诚实提示；公司档案块 + 链接 `verify` 状态徽标 + 同公司限流 1 条的相似岗位 | `liorvix-web` | 1440 与 390 下首屏事实与主行动立即可见；长 JD 滚动时 CTA 常驻；缺失公司/字段不报 500、显示诚实文案 | `git revert <sha>` |
| **F2-4** | **首页（`home.html`）真数据化 + 访客匿名浏览 20 条 + 性能优化**：替换首页静态假岗位板为真实 API 岗位；支持未登录访客在 `/app` 浏览前 20 条真实岗位详情（按 IP 限流防爬）；补 `server.mjs` gzip 压缩或静态资源裁剪 | 双仓 | 未登录访问 `/` 和 `/app` 首屏可见真实岗位且不跳登录墙；第 21 条起引导登录；1440/390 视觉走查无溢出；首屏资源 gzip 后 `≤180KB`、LCP `< 2.5s` | 首页与匿名开关可独立回滚 |
| **F2-5** | **工作台按钮体系统一（质感与对齐，2026-12-16 用户直接提出）**：① `style.css` 新增控件尺寸 Token（高度 24/28/32/40/48、圆角 6/8/10/12、字号 11/12/13/14）与统一四态（hover / 按下 / focus / disabled），**颜色一律沿用现有亮/暗 Token 不变**；② 用一层统一「底盘」收敛 `btn-ghost/dark/lime/danger`、`act`、`jdbtn`、`fdbtn`、`rec-btn`、`vf`、`sortbtn`、`search-go` 及各模块自造的 30+ 个按钮类，使同一行 / 同一卡片内的控件同高、同圆角、同字号；③ 重做岗位搜索工具栏（分段控件 + 为你推荐 + 签证友好 + 排序 + 搜索）；④ 修掉 `.rec-btn` 引用的未定义变量 `--accent`（选中态背景失效）。范围仅 `liorvix-web` 工作台（`index.html` + `style.css`）；`home.html` / `login.html` 自带独立内联样式，不在本卡内 | `liorvix-web` | `npx playwright test --project=mock` 全绿后刷新视觉基线；1440×900 与 390×844 亮/暗逐视图截图走查：工具栏、卡片行内、弹窗按钮组内无高度·圆角·字号不一致，无横向溢出；`node scripts/preflight.mjs` 8 PASS | 单提交 `git revert <sha>`（含 `index.html` 的 `style.css?v=` 版本号） |
| **F2-6** | **今日新增岗位数收敛为全库口径（2026-12-17 用户直接提出）**：工作台顶栏「今日新增」改从服务端读取，退出当前筛选/搜索/分页/去重集合；后端以 `Asia/Shanghai` 自然日为边界、对全库在招岗位按 `created_at` 做精确计数，不再使用 `count=planned` 或地区子集；前端仅渲染服务端值，请求失败显示 `—`，不拿列表数冒充 | 双仓（根仓 `/api/jobs/stats` + `liorvix-web` 工作台） | 单测覆盖跨日边界；切换搜索/筛选/清空时数量不变，mock 全库值与当前列表不同也能正确显示；根仓 `ts-check`、相关测试与 `eslint --quiet` 通过；前端改动 JS `node --check`、相关 Playwright 用例全绿 | 双仓按文件回滚；无数据库迁移、不改列表筛选逻辑 |

---

### Phase 3：支柱 1C · 简历分层确认前置 + AI 选岗闭环

| 卡号 | 任务 | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **M3-1** | **打通简历管理与分层确认（消除 409）**：在 `#v-resume` 接入 `PATCH /api/resume/[id]` 分层确认/修正卡片（阶段/地区/院校层级/专业匹配/求职意向）、`PATCH /api/resume/active` 切换主简历、`POST /api/resume/reparse` 解析重试与结构化预览 | `liorvix-web` | 新上传简历可直接在工作台完成确认，`segmentation_confirmed` 变 `true`；下游 AI 选岗/ATS/面试不再被 409 阻断 | `git revert <sha>` |
| **M3-2** | ⛔ **已作废（2026-12-14）**：独立选岗页形态由下方 **Phase 3B（R-0～R-4）** 取代，不再做三步向导页与积分闭环。原任务：**AI 选岗三步闭环（`#v-match`）**：① 三步向导（选简历 → 确认画像条件 Chips → 流式结果）；② 结果卡展示六维分数 + 理由 + 证据 + 缺口 + `blocked` 判定；③ 自动恢复最近一次 `match_summary`（刷新不重复扣费）；④ 支持勾选 2–8 条批量重跑（`jobIds[]`）及详情单岗评估；⑤ 接入 `POST /api/ai/match/feedback`（「感兴趣/不感兴趣/不准」纠偏） | `liorvix-web` | ⛔ 验收口径作废，新口径见 R-0～R-3（页面不再验收，改为列表内推荐排序 + 无绝对分展示）。原口径：402/409/429/504 错误态均有人话提示与重试；刷新后历史结果直接恢复；勾选批量重跑与反馈提交真实写入后端 | `git revert <sha>` |
| **M3-3** | ♻️ **降级并入 R-0**：20 画像完整标注需 2–3 人天人力，本轮先做 5 画像 lite 跑通闸门；20 画像扩展在 R-0 全绿后单独立卡（不并入本轮） | 根仓 | ⛔ 原「20 画像 / Recall@24 ≥ 90% / P95 < 8s」口径作废。新口径见 R-0：Recall@24 ≥ 85%（目标 90%）、noise_rate ≤ 25%、P95 < 500ms | 纯测试夹具，无线上副作用 |

---

### Phase 3B：AI 选岗降级为「岗位列表推荐」（2026-12-14 批准，取代 `M3-2` / `M3-3`）

> **决策依据**：[ai-matching-rebuild-plan.md](ai-matching-rebuild-plan.md)、[research/competitor-ai-matching.md](research/competitor-ai-matching.md)。
> **原则是「删形态、留能力」**：不再做独立选岗页、不做积分扣费、不对用户展示绝对分；把排序能力收进岗位列表的「为你推荐」，作为免费钩子。竞品取证结论——没有一家把 AI 选岗当付费卖点，收钱的是代投递/ATS/签证过滤。
>
> **已定口径（5 条）**：① 触发时机 = 分层确认后首次进入算，不做后台预计算；② 收费 = 完全免费，删积分项；③ 节奏 = 先建后删，不留功能空窗；④ 接口 = 新建 `GET /api/jobs/recommendations`，旧 `POST /api/ai/match` 保留给单岗评估；⑤ 评测 = 先 5 画像 lite。
>
> **硬闸门**：R-0 的 5 画像评测 **Recall@24 未达 85% 则禁止进入 R-3**，退化为「只做硬门（地区/职级）+ 按时间排序」，不硬上个性化排序。
>
> **R-0 基线（2026-12-14）**：Recall@24 **14.8%**（108 条 gold，4 个可计算画像）、noise_rate 66.7%、sparse_bias 11、P95 35.8ms（离线）。只有 P95 过线。主因是**候选池覆盖不足**（P1 仅 16.7%、P5 仅 13.3% 的 gold 进池；P1 的 Top24 实际只返回 15 条）+ **池内排序也差**（已进池 gold 的 Top24 命中率仅 40%）。因此 R-1 范围由「只调权重」扩大为 **「先修召回、再调排序」**，具体分工待 R-0.5 根因诊断定稿。gold 目前仍是规则种子，人工复核前不得当作最终标注。
>
> **R-0.5 根因结论（2026-12-14）**：60 条 gold 未进池 51 条 → **A 检索缺陷 23、B gold 口径过宽 32、C 供给缺口 0**。剔除 B 后有效 gold 进池率仍只有 17.9%（5/28），**缺口几乎全部在检索层，不在数据层**。三处结构性机制：① 候选池是「每市场最新 1200 条**全方向**」，实测只覆盖 2.4 天；② `direction` 只参与排序不参与过滤，P5 候选池 240 条里 207 条是跨方向噪声；③ 线上 `ai_match_region_scope` 仍是 0160 之前的旧版，13,415 条 `City, ST` 美国岗对 US 画像不可见、62 条美国地址被误判成 `uk`。反事实：把开窗单位从「全市场」换成「该方向」，P5 进池 4→29/30、P1 5→10/30（240 窗口），窗口放宽到 1200 时 P1 可到 24/30。**最高杠杆是开窗单位，不是权重。**
>
> **目标库已确认（2026-12-14）**：`.env.production.local` 那套（`weqvdtdjdzmqflhwobec`，`jobs` 表 230k、停更 21 天）**已停用**；线上实际库是自托管 `supabase.liorvix.com` 的 **`jobs_v3`**（在招 523,890）。R-0/R-0.5 的**绝对数字来自旧库，不可直接引用**；迁移与 RPC 改动必须在 `jobs_v3` 上验证。R-1b 方案定为：先导一份四市场子集到本地 5439 dev 实例做 dry-run，再上生产。R-0.5 的三条结构性结论（开窗单位、`direction` 不过滤、scope 旧版）是函数行为，不随库变化，仍然成立。
>
> **禁止项**：不新建数据库表（缓存复用 `ai_match_runs`，只加列不建表）；不 drop 现有表；不引入向量检索/embedding（与 §2 冻结清单一致）。
>
> **R-1b 已上生产（2026-12-14 07:27Z）**：`0189` + `0192` 已应用并登记账本，`route.ts` **仍调 v7，线上行为零变化**。生产实测：预检 12/12 PASS；5 条 scope 表达式索引 **drift=0**（无需 REINDEX）；验证脚本 §1–§8 全 PASS；`jobs_v3_active_market_direction_idx` 26MB、`jobs_v3_active_direction_created_idx` 22MB。**召回改善经生产验证**：同一 MKT/US 参数下 v7 的 240 行里只有 **28 条是本方向**，v8 是 **240/240**；1200 档 v8 回 1200/1200。240 档耗时 v8 9.14ms（v7 35.11ms）。
>
> **新发现的性能约束（R-1c 必须处理）**：v8 在 `p_limit=1200` + SDE/us 时耗时 **359ms**，但同条件的裸 SQL 只要 **8.2ms**。根因不是索引——是函数最后投影要取 1200 行的 `description`/`requirements`，而这两列是 TOAST（`jobs_v3` 15GB 里 TOAST 占 11GB）。240 档只取 240 条所以 4.93ms。**结论：1200 档不能一次取全文，R-1c 必须做两阶段检索**——先取轻量列（id/title/company/region/direction/job_type/experience/lexical_score/created_at）凑满 1200，池内排序只用数据库已算好的 `lexical_score`，Top24 再单独回表取详情。
>
> **2026-12-15 返工拍板 & 2026-12-16 复核策略调整**：① 对外展示**推荐分 0–100**，由相关度档位 + 档内排序合成，必须与列表顺序严格单调；四信号绝对分只做内部诊断，不对外展示。② 发布闸门：**D=0 + Top30 硬条件不符=0 + 达标市场 precision@30 ≥ 70%**；因用户不愿投入 2–3 人天全量人工复核，R-1g 改为三层替代机制——**(a) 独立盲评 LLM-as-a-Judge 交叉审计**（`scripts/judge-ai-match-review.ts`，盲评不看 v2 分数与机器分类，仅标 `llm-judge-v1` 绝不冒充人工签字）、**(b) 仅聚焦 5–15 条分歧项抽检**（`llm-judge-disagreements.csv`）、**(c) 市场白名单开关 + R-5 线上投递率闭环**（`JOBS_RECOMMENDATIONS_ENABLED` 默认关闭，`JOBS_RECOMMENDATIONS_MARKETS` 默认不含 `china` 直至供给/审计达标）。③ 相关岗位默认按“推荐”排序，预填维度固定为**国家 + 用工类型 + 经验段 + 职能**（`direction` 因 D3 保持隐藏不自动预填）。④ 单岗评估（R-4b）统一到 v2 确定性口径，与列表推荐分 1:1 一致。

| 卡号 | 任务 | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **R-0** | ✅ **已完成（2026-12-14）** **评测集 lite（5 画像）+ Recall 脚本**（0.5 人天）：5 个画像 JSON（覆盖 careerStage × schoolTier × majorMatch × regions）、每画像 20–30 条 gold 标注、`scripts/test-ai-match-recall.ts`；对现有引擎跑出基线留档 | 根仓 | ✅ Recall@24 14.8%、noise_rate 66.7%、sparse_bias 11、P95 35.8ms；基线已写入 [ai-match-eval-lite.md](ai-match-eval-lite.md)；标注者不看模型分数，边界案例单列不计分母。⚠️ gold 为规则种子，人工复核后才算最终标注 | 纯测试资产，无线上影响 |
| **R-0.5** | ✅ **已完成（2026-12-14）** **召回缺口根因诊断**（0.5 人天）：把 P1/P5 未进池的 gold 逐条对照 `search_ai_match_candidates_v7` 的 WHERE 条件 | 根仓 | ✅ 产出 [ai-match-retrieval-gap.md](ai-match-retrieval-gap.md)；A 23 / B 32 / C 0；240/240 复刻一致；给出三条 A 机制与反事实表 | 纯只读诊断，无线上影响 |
| **R-1a** | ✅ **已完成（2026-12-14）** **gold 标注 v2 + 指标口径三段拆分**（0.5–1 人天）：role 族只按 `title` 判、region 改「国家/州码优先 + 非美国城市黑名单」、`senior` 剔除 internship；标注宇宙改到生产 `jobs_v3`（方向过滤 + 最新 6000 条） | 根仓 | ✅ 100 条有效 gold；基线 Recall@24 **3.0%**、scope 98.0%、window 79.0%、rank（进池）20.3%、池内排序 16.0%、P95 37.9ms；P2 `insufficient`（10 条）、P3 `not_computable`（0 条）；`rank_recall` 语义已修（原实现打印的是挤出率、列名却叫 recall） | 纯 fixture 改动，可独立 revert |
| **R-1b-prep** | ✅ **已完成（2026-12-14）** **召回层修复的迁移与导出方案**：产出 `0189_ai_match_retrieval_v8.sql`（v8 函数 + 2 条表达式索引）、回滚脚本、索引验证脚本、[ai-match-retrieval-fix-plan.md](ai-match-retrieval-fix-plan.md) | 根仓 | ✅ 合成数据（16.6 万条）上验证计划为 `Index Scan`（92 buffers / 0.19ms，无 Seq Scan / Sort）；v7 回 96/240 本方向 vs v8 回 240/240；实测纠正三处：**0160 生产未应用**、迁移账本停在 0167、`jobs_v3` 无 `(scope,direction,created_at)` 索引；PG17 `direction = any(array)` 不产生 pathkey（v8 改用方向关系 × LATERAL 单值等值） | 未执行任何生产 DDL，无需回滚 |
| **R-1b-local** | ✅ **已完成（2026-12-14）** **本地 `jobs_v3` 副本 + 真实数据 v7/v8 对比**（1 人天）：起隔离实例 `liorvix-dev`（DB 55434 / 网关 5441），导 14,856 条真实岗位（us 4,900 / uk 3,406 / sg 3,140 / cn 3,410），0189 已应用 | 根仓 | ✅ MKT/US 240：v7 21 条本方向 → v8 240/240，gold 0/30 → **29/30**；MKT/US 1200：v7 32 条 → v8 1200/1200；SDE/US 1200：v8 11/30（窗口内 11/11，另 2 条 rank 1237/1292 超窗）。⚠️ 发现 v8 的 OR 守卫致索引失效（60.7ms vs v7 1.0ms），已转 R-1b-0191 | 本地实例可随时重建，不涉生产 |
| **R-1b-0191** | **修 v8 索引失效**（0.5 人天）：`(ss.scope is null or ... = ss.scope)` 的 OR 守卫让 scope 进不了 Index Cond，实际扫完整个 direction。按 `cardinality(scope_list)` 拆成「严格等值」与「无 scope」两条分支。迁移文件为避开已上生产的 `0191_jobs_v3_city.sql` 前缀冲突，已改名为 `0192_ai_match_retrieval_v8_scope_index_fix.sql`（回滚脚本 `rollback_0192_…`，SQL 内容未改） | 根仓 | v8 耗时回到 v7 同量级（个位数 ms）且召回不变（240/240、1200/1200、MKT gold 29/30）；verify 脚本新增「带 scope 的真实形状」断言，要求 scope 出现在 Index Cond 且无 Sort；顺带核实 `0160` 在生产是否已应用（两个任务结论冲突，须给确定答案） | `rollback_0192` 恢复 0189 函数体 |
| **R-1b-apply** | ✅ **已完成（2026-12-14）** **生产应用迁移**：预检 12/12 → 漂移探测 drift=0（REINDEX 判 N/A）→ 应用 `0189`（v8 + 2 索引）→ 应用 `0192`（修 OR 守卫）→ 验证 §1–§8 → 登记账本。`0160` 函数体本已在生产（md5 `17326fdc…`），账本未补记（留待人工按规范处理） | 根仓 | ✅ 验证全 PASS；生产对比：v7 MKT 池仅 28/240 本方向 → v8 240/240；v8 240 档 9.14ms（v7 35.11ms）；`route.ts` 未切，线上零影响 | `rollback_0192` → `rollback_0189` → drop 索引 |
| **R-1c-prep** | ✅ **已完成（2026-12-14）** **v8 快照重建 + 修完召回的基线**：用生产 v8 生成 `snapshot-v8-240.json`（4.4MB）与 `snapshot-v8-1200.json`（21MB），三场景评测 | 根仓 | ✅ v7-240 **3.0%** / v8-240 **11.0%** / v8-1200 **6.0%**；池内排序命中率 18.8% → 20.8% → **8.2%**（**扩池是负收益**，旧打分在更多候选上精度崩塌）；`window_recall` 恒 79.0%、`scope` 98.0%。⚠️ **85% 目标在当前窗口口径下数学不可达**：硬顶 = 98% × 79% = 77%（240 档因名额只剩 52%、1200 档 72%） | 只读生产，纯新增文件 |
| **R-1c** | ✅ **已完成（2026-12-14）** **打分引擎 v2**：新增 `src/lib/ai-match-scoring-v2.ts`（门 6 条 → 4 信号 → 档位排序 → 置信度 → 多样性），用 `AI_MATCH_SCORING_V2` 开关接线，v1 六维加权整条保留 | 根仓 | ✅ 池内排序命中率：v8-1200 **8.2% → 63.0%**、v8-240 20.8% → 77.4%、v7-240 18.8% → 87.5%；总 Recall@24：v8-1200 **6.0% → 46.0%**、v8-240 11.0% → 41.0%；noise 82.3% → 35.4%；P95 持平（198.6ms）。未开 flag 时数字与改动前逐位一致。9 组单测 + `validate` 绿 | 关 `AI_MATCH_SCORING_V2` 即回 v1 |
>
> **⚠️ 验收口径缺陷（2026-12-14 发现，需人拍板）**：`Recall@24 ≥ 85%` 在**当前评测口径下数学不可达**，与引擎无关——每个画像有 **30 条** gold，却只取 **Top24**，单画像上限就是 24/30 = 80%；p1/p4/p5 各 30 条、p2 10 条，合计上限 **82%**。再叠加池覆盖（1200 档只有 73/100 条 gold 在池内 → 62% 上限）与打分（63%），实测 46%。要把 85% 变成可达，必须动其中一项：① 展示位 24→30（列表多 6 条，零成本）；② gold 压到每画像 ≤24 条；③ 窗口 1200→6000 把池覆盖补到 100%。
| **R-1c-window** | ✅ **已完成（2026-12-15）** **窗口扩到 6000 + 两阶段检索**：`0194` 新增 `search_ai_match_candidates_v8_light`（10 列、不取 description/requirements）+ `v8` 改为兼容包装；生产已应用并登记账本，`route.ts` 仍未切 | 根仓 | ✅ 生产验证 §1–§6 全 PASS（light == heavy 36,401 行逐行一致；SDE/us@6000 走 Index Scan 无 Sort；P95 200ms < 500ms）。评测：**窗口/名额已清零**（window_recall@6000 100%、池覆盖 99%、rank 100%），但跨代 Recall@30 **33.0%**（两个快照相隔 17.3h，62/120 个 Top30 是新帖挤出 gold）；**同代对照 60.0%**。剩余 25pp 全在排序。性能修正：慢在 `ts_rank_cd` 解压 TOAST 的 `ai_match_search`（不是 description），热缓存 363ms / 冷缓存偶超 500ms | `rollback_0194` + 函数回退 |
| **R-1d** | ✅ **已完成（2026-12-15）** **Top30 组成审计**：150 条 Top30 逐条分 A（gold）/ B（合格但不够新）/ C（通过 gate 但有偏差）/ D（不该出现） | 根仓 | ✅ 跨代 A33/B34/C83/D0（Recall 33%）；**同代 A60/B9/C81/D0（Recall 60%）**。**B 只占 6%，「被新鲜度低估」的假设被自己推翻**；C 占 54%，子类：职级未证明 31、跨词族 20、同词族错子族 13、地区 10、职级更高 4。**D=0：gate 没漏垃圾**。→ 85% 单一指标问错了，建议拆成「gate 通过率 + 同版本 precision@30 + 新鲜度」 | 只读 |
| **R-1e** | ✅ **已完成（2026-12-15，代码已提交，0195 仅本地 dev 验证）** **修 v2 规则缺口**：p1 软件子族门、p2 应届 entry 证据门、p3 中国未知市场门 + `0195_ai_match_region_scope_cn.sql`、p5 4 年上限与 Manager 门、JD 区间/硬门槛区分；记录见 [ai-match-r1e.md](ai-match-r1e.md) | 根仓 | ✅ 提交 `6af8b6f`～`835beae`；`test:ai-match-scoring-v2` 全过、`validate` 绿；D=0、显式硬条件不符=0、p4 不退化（93.3%→100.0%）；`0195` 待生产发布窗口应用 | 每项独立提交可 `git revert`；`rollback_0195` |
| **R-1f** | ✅ **已完成（2026-12-16，已提交）** **评测集同步冻结 + 分画像报告**：同代夹具 `r1f/`（`generation_id=r1f-20261215T092802626Z-4034b2f1`）+ 版本校验 CLI | 根仓 | ✅ 提交 `064313b`、`5b7cfc8`；总 103 条（A79/B18/C6/D0），Recall@30 75.2%，规则合格率 94.2%（p1 100%/p2 93.3%/p3 0条 n/a/p4 100%/p5 86.7%）；版本不一致直接非零退出 | 评测脚本/fixture 独立提交，可 revert |
| **R-1g** | 🟡 **盲评替代链路已落地并完成 3 轮实测（2026-12-16）**：导出/导入/校验脚本（`export/import-ai-match-review.ts`）+ 独立盲评脚本 `scripts/judge-ai-match-review.ts`（`llm-judge-v1`，不看机器分与 gold，输出冲突项 `llm-judge-disagreements.csv`）；已补齐 6 类硬规则盲点 + `data`（`analytics/engineering/science/ml`）与 `finance`（`ib_corporate/quant/compliance_risk/accounting_audit`）子族门控，版本升至 `signals-2.2.0` | 根仓 | ✅ 规则合格率 **92.7%**（55 条，A43/B8/C4/D0；p1 100%/p2 100%/p3 n/a/p4 100%/p5 86.7%）；`llm-judge-v1`（`qwen-flash` 严格盲评，**非人工签字**）4 个活跃画像全部 **≥80%**：**p1 80.0%**（8/10）、**p2 100.0%**（9/9，↑63.3pp）、**p4 100.0%**（6/6，↑73.3pp）、**p5 83.3%**（25/30），总冲突 54 → **11 条**；**`us,uk,sg` 均已具备开放分数展示条件，`china` 保持关闭待生产快照补证** | 纯离线脚本与独立单测，可回退 |
| **R-2a** | ✅ **已完成（2026-12-16）** **相关岗位预填接口**：新增 `src/lib/job-recommendation-context.ts` 与 `GET /api/jobs/recommendation-context?resumeId=`，只回可靠映射 `country/kind/band/function`（`direction` 依 D3 保持空数组）并返回 `status`/`profileVersion`/`segmentationConfirmed` | 根仓 | ✅ `pnpm run test:job-recommendation-context` 5 画像逐维核对全绿；无简历/解析中/未知地区/未映射职位均返回明确状态且不误筛；`pnpm run validate` 绿 | 独立文件可删；无迁移 |
| **R-2b** | ✅ **已完成（2026-12-16）** **推荐接口 + 缓存**：新增迁移 `0196_ai_match_runs_recommendations_cache.sql`（含 `rollback_0196`）、`src/lib/job-recommendations.ts` 与 `GET /api/jobs/recommendations?resumeId=`；走 `v8_light` 6000（`p_terms=[]` 避开 TOAST 解压）+ v2 打分 → Top30，展示分严格单调、≤2 理由 + ≤1 缺口、6h 缓存回表剔除死岗、免费无 LLM、`JOBS_RECOMMENDATIONS_ENABLED` 默认关闭 + 市场白名单默认排除 `china` | 根仓 | ✅ `pnpm run test:job-recommendations` 全过（6000 行内存打分实测 **52.1ms**；单调性/缓存键失效/6h TTL/下架过滤/零扣费全断言）；`pnpm run validate` 绿；`0196` 待生产发布窗口应用 | 关 `JOBS_RECOMMENDATIONS_ENABLED`；`rollback_0196` |
| **R-3a** | ✅ **已完成（2026-12-16）** **上传后相关岗位**：`liorvix-web` 新增 `js/jobs-prefill.js`（137 行）+ 简历页「查看相关岗位」按钮；进岗位页按 R-2a 仅自动预填一次并提示「已按简历预填，可修改/清除」，用户改筛选后刷新不覆盖，`profileVersion` 变更才重套 | liorvix-web | ✅ `recommendations.spec.ts` R-3a 用例绿、`job-filters.spec.ts` 绿；无简历/未登录保持现状 | `git revert <sha>` |
| **R-3b** | ✅ **已完成（2026-12-16）** **「为你推荐」按钮与结果**：新增 `js/jobs-recommend.js`（299 行 ≤400）；列表顶部 `#btnForYou`、loading 骨架、Top30 卡片（推荐分/≤2 理由/≤1 缺口/全市场范围说明/免责声明/返回相关岗位）；移除 `#sortMatch`，原「推荐」tab 改名「相关岗位」 | liorvix-web | ✅ `recommendations.spec.ts` 覆盖已确认/缓存/未确认/无简历/失败重试 + 1440/390 亮暗 0 溢出；`node --check` 与 `API-CONTRACT.md` 同步 | `git revert <sha>` |
| **R-3c** | ✅ **已完成（2026-12-16）** **删除 `#v-match`**：移除导航项、`#v-match` 视图与 `js/match*.js`，保留详情页 `#jdMatch` 单岗评估；`#match` 哈希回退至 `#jobs` | liorvix-web | ✅ grep 无残留引用；`smoke.spec.ts` 7 导航项全绿、0 控制台报错 | `git revert <sha>` |
| **R-4** | ✅ **已完成（2026-12-16）** **下线清理**：`POST /api/ai/match` 与 `POST /api/ai/match/explain` 下线返回 `410` 并移除选岗扣费/teaser 逻辑；`/api/credits` 价格表隐藏 `ai_match`（ATS/面试积分与历史账本不动） | 双仓 | ✅ `test:single-job-match-v2`、`test:credits`、`test-job-read-source` 与 `validate` 全绿 | 独立提交可 `git revert` |
| **R-4b** | ✅ **已完成（2026-12-16）** **单岗评分口径统一**：新增 `src/lib/single-job-match-v2.ts`，`GET /api/ai/match?jobId=&resumeId=` 走与 R-2b 1:1 一致的 v2 确定性评分与硬门提示；`liorvix-web/js/detail.js` 同步「推荐分」与免责声明文案 | 双仓 | ✅ `test:single-job-match-v2` 断言单岗分与列表推荐分 1:1 相等，被门拦截返回 `blocked` 原因 | 独立提交可 `git revert` |
| **R-5** | ✅ **已完成（2026-12-16）** **观测**：新增只读 SQL `scripts/observe-recommendations-apply-rate.sql`，连接 `ai_match_runs`（`kind='recommendations'`）与 `applications` 输出 `rank 1–5 / 6–15 / 16–30` 投递率 | 根仓 | ✅ 单条只读 SQL，不新建表、零副作用 | 纯查询文件 |
| **R-6** | ✅ **文档已对齐（2026-12-16，待生产窗口按序发布）** **文档/登记/发布**：已更新 `MASTER-PLAN.md`、`liorvix-web/docs/API-CONTRACT.md`、`FEATURES.md`；发布顺序：生产应用 `0195` + `0196` 并记账本 → 后端 flag 关发布 → 前端发布 → 首批按盲评结果开 `JOBS_RECOMMENDATIONS_ENABLED=1`、`JOBS_RECOMMENDATIONS_MARKETS=us,uk,sg`、`JOBS_RECOMMENDATIONS_SCORE_MARKETS=us,uk,sg`（`china` 暂不开）→ 1 周后跑 `R-5` SQL 核验真实投递率 | 双仓 | ✅ 文档与实现一致；根仓 `validate` + 7 项单测、`liorvix-web` `preflight` 8/8 + Playwright mock 15/15 全绿 | 文档 revert；关 flag 回退 |

> **总量**：工程约 8–13 人天（含可选 R-4b 另加 0.5–1），人工复核 2–3 人天。**顺序**：第 1 批（R-1e → R-1f → R-1g 导出）→ 第 2 批（R-2a → R-2b）→ 第 3 批（R-3a → R-3b → R-3c）→ 第 4 批（R-4 → R-4b → R-5）→ 第 5 批（R-6）。第 2、3 批可并行开发，但必须等第 1 批人工复核过闸门才放量。同时最多两项。

---

### Phase 4：支柱 3 · ATS 简历优化闭环工作区

| 卡号 | 任务 | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **A4-1** | **ATS 上下文选择器（选简历 + 选岗位/JD）**：在 `#v-ats` 接入主简历切换、`/api/optimize/job-options`（已收藏/最近查看岗位）、`/api/jobs/search-jd` 搜索岗位，以及手动粘贴 JD 入口 | `liorvix-web` | 从岗位详情点「ATS 优化」可直接带入该岗 JD；也可在工作区自选简历+搜索任意岗位或贴 JD | `git revert <sha>` |
| **A4-2** | **左右对照逐条审核工作区**：真实阶段进度与 `AbortController` 取消；桌面左右分栏 / 390 上下对照展示每条修改的 Before / After、改动理由、关键词命中情况与逐条「采纳 / 跳过」；显式提示「AI 仅润色与对齐，不编造经历」 | `liorvix-web` | 390/1440 下对照清晰；逐条采纳可局部更新最终版本，原简历内容不被静默覆盖 | `git revert <sha>` |
| **A4-3** | **版本绑定、历史回看、同口径对比评分与导出**：接入 `GET /api/ai/optimize`（最近版本列表）与 `PATCH` 保存（未保存离开拦截提示）；接入 `POST /api/ai/optimize/score` 展示优化前/后同口径六维对比分；打通优化版简历导出（PDF/DOCX/Markdown 或打印导出） | `liorvix-web` | 保存后生成绑定简历版本 ID 的记录，刷新后可从历史回看；优化前后评分均来自后端同口径接口，无提升时如实展示 | `git revert <sha>` |

#### ATS 诊断工作台升级清单（A5-1 ~ A5-4 · 2026-12-14 登记）

> **目标**：把 `#v-ats` 从「选岗 → 直接生成」升级为「**先诊断、再优化、后导出**」的双栏诊断工作台（设计稿：左栏诊断与建议、右栏评分与关键词覆盖）。
> **原则**：诊断层是纯确定性规则（零 LLM、零积分、可复现——同一份简历与 JD 永远同分，优化前后天然同口径）；LLM 只在「一键优化」一步调用，且生成后必须过**溯源校验**。
> **设计稿与「零假数据红线」的三处差异（有意不照搬）**：① `预估得分 92+` → 改为生成后引擎实算的「全部采纳后得分」；② `本月剩余 9/10 次` → 后端是积分制，改显示真实积分余额；③ `ATS 引擎: Mainstream v2.4` → 改为接口返回的 `Liorvix ATS v1.0`。
> **开源依据（均经 GitHub API 核实，2026-12-14）**：方法论参考 [duyunzhoudyz/CV-Tailor](https://github.com/duyunzhoudyz/CV-Tailor)（MIT，「确定性规则层 + 生成后 Risk Guard + 符号感知词法 + 证据语料分层」）；直接使用已有依赖 [docx](https://github.com/dolanmiu/docx)（MIT）、[mammoth](https://github.com/mwilliamson/mammoth.js)（BSD-2）；新增 [pdfjs-dist@4](https://github.com/mozilla/pdf.js)（Apache-2.0，`node >= 20`）+ [unpdf](https://github.com/unjs/unpdf)（MIT）读取 PDF 文字坐标。只借思路不抄代码：[xitanggg/open-resume](https://github.com/xitanggg/open-resume)（AGPL-3.0，2024-10 后停更）。

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 回滚方案 | 状态与实证 |
| --- | --- | --- | --- | --- | --- |
| **A5-1** | **后端 ATS 确定性诊断引擎**：新增 `src/lib/ats-engine/`（符号感知词法边界匹配、JD 关键词确定性抽取、PDF / DOCX / TXT 真实格式解析检查、成果量化与弱开头分析、按求职阶段动态权重的六维评分）与 `POST /api/ai/optimize/diagnose`；诊断不调用 LLM、不扣积分 | 根仓 | `pnpm run test:ats-engine` 全过；`pnpm run validate` 绿；本地测试栈实测 `diagnose` 返回总分、六维分、matched / missing 关键词与格式检查项，响应内无 LLM 调用、积分流水无新增 | 纯新增模块，`git revert <sha>`；无迁移 | ✅ **已完成（2026-12-14，2026-12-15 复验）**。引擎 15 个文件（`lexicon / tech-lexicon / types / jd-keywords / corpus / keywords / impact / format / docx-reader / score / diagnose / verify / snapshot / render / index`）。`pnpm run test:ats-engine` **29/29 通过**（新增「导出的 DOCX 能走简历上传解析路径读回」回归）；`pnpm run validate`（`ts-check` + `eslint --quiet`）**全绿**。测试栈实测 `node scripts/test-env/verify-ats-route.mjs --with-generation`：**43/43 通过**；诊断 **194ms**（含下载 + 解析 PDF，零 LLM 零积分）；真实 PDF 读出 `pages=1`、文字可提取率 pass、单栏 pass；六维 `ats=100 keywords=9 experience=23 evidence=72 region=100 profile_fit=90`、已应用权重和 = 1；`ai_usage_events` 与 `credit_ledger` 前后不变（0→0 / 1→1）。**运行时修掉两个真 bug**：`normalizeText` 把换行压平导致小节标题全部识别失败；mammoth 与本仓 `@xmldom/xmldom@0.9` 不兼容（见下）。**2026-12-15 优化**：JD 关键词抽取新增词频兜底——词表 + 需求句式只拿到 < 10 个硬关键词时，按 JD 行重复度抽 2–3 词短语与高频实词并归入 `domain`（营销 / 运营 / 财务等非技术 JD），技术 JD 不触发；同时修掉 `A/B Testing` 被拆出 `B testing` 的碎片。`pnpm run test:ats-engine` **31/31**；`pnpm run validate` 绿；测试栈 `verify-ats-route.mjs`（不含 LLM 生成）**41/41**。 |
| **A5-2** | **生成链路反幻觉闭环**：`POST /api/ai/optimize` 提示词收紧为「数字必须来自原简历、JD 硬技能必须有依据」，输出结构化 `kind / evidence / jd_keywords`；生成后做溯源校验（新增数字、无依据技能一律标记且不默认采纳）并回灌引擎同口径评分；`POST /api/ai/optimize/score` 在有诊断快照时改为引擎重评（零积分、毫秒级），旧记录回退原 LLM 评分；迁移 `0193` 新增可空列 `jd_content / diagnosis / engine_version`，代码对未迁移库自动降级 | 根仓 + DB（仅本地测试栈） | 单测覆盖「新增数字被拦截」「无依据技能被标记」；测试栈 `score` 不产生 `resume_score` 扣费；`pnpm run validate` 绿；`0193` 只增可空列且带 `rollback_0193` | `rollback_0193_*.sql` + `git revert <sha>`；未迁移库零影响 | ✅ **已完成（2026-12-14，2026-12-15 复验）**。提示词新增 6 条硬约束（数字必须来自原简历、禁止编造技能、每条改动必须给 `evidence`、`jd_keywords` 只能取 JD 原文词、优先修复诊断指出的弱要点、`focusKeywords` 优先覆盖）+ 把诊断结果作为 `ats_diagnosis` 结构化输入喂给模型。溯源校验单测 4 条全过（新增数字拦截 / 原有数字放行 / 无依据技能标记 / 伪造依据标记）。测试栈真跑一次生成：**43/43 断言通过**，模型产 7 条改动且都带 `evidence` 与 `jd_keywords`，校验标出 3 条并默认不采纳，同口径评分 `51 → 55`；`0193` 落库 `diagnosis + engine_version=1.0`；`score` 走 `mode=engine`、`ai_usage_events` 0→0（最新复验 `51 → 73`）。**顺带修掉一个既有 400**：`optimizationChangeStateSchema` 不接受 `status='skipped'`，导致「只采纳部分改动」的保存永远校验失败。 |
| **A5-3** | **导出补齐**：新增 `POST /api/ai/optimize/export`（`docx` 生成原生 Word、`md`、`txt`），PDF 走前端单栏打印视图（真实文字、非截图，ATS 可读） | 根仓 + `liorvix-web` | 导出的 `.docx` 能被 `mammoth` 反向解析出全部段落与要点；`node --check`；Playwright 导出用例绿 | `git revert <sha>` | ✅ **已完成（2026-12-15）**。后端单测与路由实测：`docx` 为真 OOXML（PK 魔数、8,919 bytes）、`Content-Type` 与 `filename*=UTF-8''` 正确，`md` / `txt` 内容正确，`format=pdf` 返回 400；前端 `ats-dashboard.spec.ts` 断言 DOCX 真发请求、PDF 通过同源打印视图打开并写入真实简历文本。⚠️ 验收口径修正：本仓 `mammoth@1.12` 与 `@xmldom/xmldom@0.9` 不兼容（`parseFromString` 少传 mimeType 直接抛错），**mammoth 现在读不了任何 DOCX**，所以「被 mammoth 反向解析」改由自带 `docx-reader`（zip → `word/document.xml` → 段落/表格）验证，单测断言 9 个关键串全部还原、`tables=0`、`hasImages=false`、段落结构保留。 |
| **A5-4** | **前端诊断工作台重构**：按设计稿重做 `#v-ats` 为双栏（左：简历 / 岗位上下文、三类诊断 Tab、逐条采纳、一键优化 CTA；右：评分环 + 六维条 + 关键词覆盖标签 + 助理卡）；保留队列 / 收藏 / 站内搜索 / 粘贴 JD 选岗与历史回看；`js/ats*.js` 单文件 ≤ 400 行 | `liorvix-web` | Playwright mock 全绿（诊断 → 一键优化 → 逐条采纳 → 评分对比 → 导出 → 历史恢复）；1440 / 390 亮暗无横向溢出、无控制台报错；`node --check` 全过；`preflight.mjs` 8 PASS | `git revert <sha>`（按模块拆提交） | ✅ **已完成（2026-12-15）**。`js/ats-dashboard / ats-diagnose-state / ats-report / ats-runner-view / ats-workspace / ats / ats-export` 共 7 个模块，最大 370 行（≤400）；`node --check` 全过。`pnpm exec playwright test --project=mock` **51/51 通过**，其中 `ats-dashboard.spec.ts` **4/4** 覆盖诊断 → 一键优化（带 `focusKeywords`）→ 逐条采纳 → 保存 → 引擎重评 → DOCX/PDF 导出 → 历史回看 → 500 错误态恢复 → 双击防重复扣费，`atsd-1440/390 × 亮/暗` 截图无横向溢出、无控制台报错。设计差异按契约落地：引擎徽标读 `engine.name/version`（不写死 Mainstream v2.4）、积分读接口余额、生成后显示「全部采纳后得分（引擎实算）」、六维条对未参与维度显示「未评估」；`preflight.mjs` 实测 **8 PASS / 0 WARN / 0 FAIL**。契约与调用点同步更新在 `liorvix-web/docs/API-CONTRACT.md`、`liorvix-web/docs/ats-diagnose-contract.md`。**2026-12-15 补强**：未保存时不给评分按钮（避免用服务端全量生成版冒充当前采纳版），保存后自动引擎重评；切换采纳项会清掉旧对比分，评分在飞时改采纳项则丢弃旧响应；`atsOpt.abort` 在飞时拒绝第二次一键优化，避免重复 LLM 请求与扣积分。**2026-12-15 优化**：① 历史面板整页显示 20 条并支持「加载更多」（后端 `GET /api/ai/optimize` 新增 `limit` / `offset` / `hasMore`，`optimizeHistory()` 返回 `{ optimizations, hasMore }`，追加按 id 去重）；② 关键词 chip 改为局部 DOM 更新，键盘 Enter / Space 切换后焦点留在原 chip；③「AI 建议」展示全部条目，不再只取第一条；④ 新增真实浏览器 + 真实登录会话 E2E（`scripts/test-env/run-ats-browser-e2e.mjs`，测试栈 5201 / 5301，一次性用户 + 已确认简历，真实 `/login` → `#v-ats` → 诊断）；⑤ 退出确认流程拆到 `js/ats-exit.js`，`ats.js` 411 → **369 行**，ATS 模块最大 **369 行**。`pnpm exec playwright test --project=mock` **53/53**（新增历史分页、chip 焦点 2 条），`pnpm run validate` 绿，真实登录 E2E **1/1**。 |

| **A5-5** | **ATS 优化提速与真实实时进度**：① 后端 `POST /api/ai/optimize` 生成调用显式 `thinking: 'disabled'`（与其它文本端点一致），去掉思考模式带来的额外耗时；② 同接口新增可选 `stream: true`（或 `Accept: text/event-stream`）的 SSE 模式，按真实执行阶段推送 `stage`（`precheck / diagnose / generate / verify / score / save`）、`progress`（生成阶段真实字数）与最终 `result` / `error`，不带 `stream` 时响应与现状逐字段一致；③ 前端进度条删除 400ms 假定时器，改为消费 SSE 真实事件：阶段打勾 / 高亮、进度条按阶段与生成字数前进、生成中显示已生成字数与耗时；取消 / 服务端 `error` 事件 / 回退旧 JSON 响应均可用 | 双仓 | 后端 `pnpm run validate` 绿、`pnpm run test:ats-engine` 全过、非流式 JSON 契约与 `verify-ats-route.mjs` 既有断言不变；流式请求实测依次收到 `stage(diagnose/generate/verify/score/save)` + `progress` + `result`，`generate` 阶段 `thinking` 关闭；前端 `node --check` 全过、`ats-dashboard.spec.ts` 新增「进度随服务端 stage 前进、结果返回前不显示 100%」用例、`pnpm exec playwright test --project=mock` 全绿、`preflight.mjs` 8 PASS；`js/ats*.js` 单文件 ≤ 400 行 | 双仓各一提交，`git revert <sha>`；未传 `stream` 的旧调用走原 JSON 分支 | ✅ **已完成（2026-12-15，代码已落盘、未提交）**。后端：`src/app/api/ai/optimize/route.ts` 生成调用 `thinking:'disabled'`，并把简历文件下载与目标岗位查询并行；新增 `src/lib/ats-optimize-stream.ts` 与 `scripts/test-ats-optimize-stream.ts`；`POST /api/ai/optimize` 支持 `stream:true` / `Accept: text/event-stream`（precheck→diagnose→generate+expectedChars→progress(chars)→verify→score→save→result / error，约 200ms 节流），非流式 JSON 分支保持原契约。前端：新增 `js/ats-progress.js`；`bridge.js` 的 `optimizeResume` 消费 SSE（保留旧 JSON 回退、Abort 与 401 refresh）；删除 400ms 假定时器，进度由服务端事件驱动，未收到 result 前不到 100%；mock 与 `tests/e2e/ats-dashboard.spec.ts` 新增「真实事件驱动进度」「流内 error 可重试」用例，`docs/API-CONTRACT.md` 同步。验收实测：`pnpm exec tsx scripts/test-ats-optimize-stream.ts` 通过；`pnpm run test:ats-engine` **31/31**；`pnpm run validate` 绿；5 个前端 js/mjs `node --check` 通过；`pnpm exec playwright test --project=mock` **55 passed / 1 skipped**（`ats-dashboard.spec.ts` **8/8**）。⚠️ 未复跑真实 LLM/本地测试栈的端到端 SSE 请求（本机无凭据）；本地 5200 需重启或热重载、5300 刷新后生效；因双仓存在其他并行未提交修改，本次未提交，回退按上述文件集合逐个还原。 |

> **跨任务发现（不属于 A5，但会阻断 `pnpm run validate` 与 DOCX 简历解析）**
>
> 1. ✅ **已修（2026-12-15）**：`@xmldom/xmldom` 在 `pnpm-workspace.yaml` 里被 override
>    到 `^0.9.12`，而 0.9 把 `DOMParser.parseFromString(source, mimeType)` 的 mimeType 改成
>    必填；`mammoth@1.12` 只传一个参数，于是**任何 DOCX 读取都会抛
>    `DOMParser.parseFromString: the provided mimeType "undefined" is not valid`**，
>    `src/lib/resume-parser.ts` 的 DOCX 上传链路因此失败。已在 override 里加作用域限制
>    `"mammoth>@xmldom/xmldom": "^0.8.12"`（只降 mammoth 这一支，不动其它消费者），
>    并给 `test:ats-engine` 加「导出的 DOCX 能走简历上传解析路径读回」回归；
>    `mammoth.extractRawText` 实测通过。本机 `node_modules` 由 pnpm@11.27.0 安装、仓库
>    `packageManager` 仍为 9.0.0，重装前需先对齐版本，否则 pnpm 9 会要求重建 modules。
> 2. ~~`src/lib/ai-match-scoring-v2.ts` 缺 `deriveTargetProfileForDebug` 导出导致 `tsc` 报错~~
>    —— 已由该工作流自行修复；本卡收尾时 `pnpm run validate` 已全绿。

---

### Phase 5：上线切流、登录闭环与数据飞轮

| 卡号 | 任务 | 仓库 | 验收标准 | 回滚方案 |
| --- | --- | --- | --- | --- |
| **L5-1** | **同域登录/OAuth 回跳闭环（不换域）**：前期先在本地 `5300 + 5200` 联调完所有功能；修旧站 `/login` 按 `WORKSPACE_ALLOWED_ORIGINS` 白名单回跳 `next` 回 `/` 或 `/app`（主域仍为 `https://liorvix.com`，`AUTH_SITE_URL` 与 OAuth 回调无需跨站迁域） | 双仓 | 从 `liorvix-web` 触发 401 → `/login?next=...` 登录/注册后自动跳回原工作台路径并携带有效会话；本地与线上均可复现 | `git revert <sha>` + 保持白名单 env 配置 |
| **L5-2** | **主域直接接管与老项目用户端下架**：在本地测试全部 PASS 后，nginx 将 `https://liorvix.com` 的 `/`、`/app`、`/about` 直接切给 `5300`（`liorvix-web`），仅保留 `/api/*`、`/login*`、`/_next/*`、`/admin` 走 `5000` Next.js；下架老项目旧用户端页面（`308` 重定向到新页面或关闭）+ systemd 托管 + 生产 CSP 头 | 双仓 + 运维 | 线上 `https://liorvix.com` 运行 `preflight.mjs` **8 PASS / 0 FAIL**；真实 4G 模拟 LCP **< 2.5s**；SSE 对话与选岗不卡顿不超时；旧用户端入口已下架 | nginx 切回旧 upstream，30 秒恢复旧入口 |
| **L5-3** | **最小漏斗埋点**：服务端新增 `product_events` 表，仅在「列表曝光 / 详情打开 / 收藏 / 投递点击」4 处落库，计算北极星指标：**周有效投递用户数** | 根仓 | 能用 1 条 SQL 查出「详情打开 → 收藏 → 投递点击」真实漏斗转化 | 异步写入失败降级忽略，不影响主业务 |

### Phase 6（长期演进池 · 未纳入 Stage 1–7 的扩展项）

- 采集扩量与公司 SEO 落地页：E4/E5 长尾板扩量与 JSON-LD 程序化落地页。
- 最小漏斗埋点（若 Stage 7 需补齐则独立开卡）：服务端 `product_events` 转化漏斗。

---

### 全功能完整闭环路线图（Stage 1–7 · 2026-12-11 新增，严格串行 WIP ≤ 2）

> **前置依赖**：必须以 [full-stack-architecture-spec.md](full-stack-architecture-spec.md) 为执行准绳。每个 Stage 未全绿验收前，禁止开启下一 Stage；`liorvix-web/js/*.js` 单文件严格 `≤ 400 行`。

#### Stage 1：认证与权限体系彻底收口（最高优先级）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 状态与实证 | 回滚方案 |
| --- | --- | --- | --- | --- | --- |
| **S1-1** | **后端认证单一真相源与权限补漏**：① `LOCAL_DEV_AUTH` 改为默认关闭（仅显式 `LOCAL_DEV_AUTH=true` 且带 `x-liorvix-dev-auth: local` 才生效，彻底移除 `!accessToken` 兜底）；② `POST /api/upload/logo` 补齐 `requireAdminPermission`；③ 对齐 D2 访客前 20 条限流读写策略（`/api/jobs`、`/api/jobs/facets`、`/api/jobs/filters`、`/api/jobs/[id]`），关闭 dev 自动登录时访客仍能看前 20 条、第 21 条起与私有接口 100% 返回 `401 AUTH_REQUIRED` | 根仓 | 无 Bearer Token 请求 `/api/resume`、`/api/favorites`、`/api/ai/*`、`/api/interview/chat`、`/api/upload/logo` 全返回 `401`；访客拉取前 20 条岗位返回 `200`、`offset >= 20` 返回 `401`；`pnpm run validate` 全绿 | ✅ **已完成（2026-12-11）**：新增 `guest-job-access.ts` 与 `test-auth-boundary.ts`；`test-auth-boundary`、`test-public-job-access`、`check:i18n`、`test:job-card-v2`、`tsc` 及改动文件 `eslint` 全绿（注：全仓 `eslint` 仅存既有 `scripts/backfill-skills-refresh.ts:242` `prefer-const`） | `git revert <sha>`；`LOCAL_DEV_AUTH` / `GUEST_JOB_BROWSE` 开关可应急回退 |
| **S1-2** | **前端登录态收敛与多账号缓存隔离**：① 修复 `bridge.js` `isSignedIn()`，严格以 `/api/auth/me` `authenticated === true` 为唯一真相源，收到 `false` 立即清理过期 `liorvix.auth.session.v1`；② 所有环境（含 localhost）按有效 session 发送 Bearer Token；③ `lrx_app_*` 个人缓存按 `userId` 隔离并在 `signOut()` / 换号时清空；④ 收敛工作台弹窗 `#authMask`（OTP/OAuth）与 `/login`（密码/注册/重置/OTP/OAuth）及统一 `401` 处理 | 双仓（主改 `liorvix-web`） | 过期 token 访问 `/app` 自动降级为访客不死循环；退出登录后刷新无任何个人缓存残留；切换账号无串数据；`node --check` 与 `preflight.mjs` 8/8 PASS | ✅ **已完成（2026-12-11）**：`bridge.js`/`state.js`/`main.js` `node --check` 通过；`--project=mock` 36/36 PASS（含 `auth-state.spec.ts` 6/6 与 `smoke.spec.ts` 6/6）；`preflight.mjs` 8 PASS / 0 FAIL | `git revert <sha>` |
| **S1-3** | **前端路由守卫与访客硬边界闭环**：① `ui.js` 的 `go(v)` 与首屏 hash 解析层拦截未登录访问 `#resume`/`#match`/`#ats`/`#mock`/`#pts`/`#me`，统一弹 `#authMask` 并支持 `pendingAction` 登录后自动续跑；② 落实访客前 20 条硬边界与第 21 条登录解锁卡；③ 补齐认证/权限/续跑 E2E | `liorvix-web` | `auth-state.spec.ts` 覆盖访客直达受保护 hash、第 21 条拦截、OTP/OAuth 登录后动作续跑、登出清缓存；1440×900 与 390×844（亮/暗主题）全绿 | ✅ **已完成（2026-12-11）**：`ui.js`/`auth-modal.js`/`main.js`/`jobs.js`/`events.js` `node --check` 全过；`--project=mock` **38/38 PASS**（`auth-state.spec.ts` 8/8、`visual.spec.ts` 9/9）；`preflight.mjs` **8 PASS / 0 FAIL** | `git revert <sha>` |

#### Stage 2：简历上传解析与分层确认工作区（重构设计）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 状态与实证 | 回滚方案 |
| --- | --- | --- | --- | --- | --- |
| **S2-1** | **打通分层确认、主简历切换与重解析**：① `bridge.js` 接入 `PATCH /api/resume/[id]`、`PATCH /api/resume/active`、`POST /api/resume/reparse`；② 实时展示异步解析阶段进度与失败重试；③ 新增分层画像确认/修正面板（阶段/院校/地区/专业/意向），一键确认使 `segmentation_confirmed = true` | `liorvix-web` | 上传新简历 → 修正并确认分层 → `GET /api/resume` 返回 `segmentation_confirmed: true` 且主简历切换生效；下游 AI 选岗/ATS/Mock 零 `409` 阻断 | ✅ **已完成（2026-12-11）**：`bridge.js` 接入 `confirmResumeSegmentation` / `setActiveResume` / `reparseResume` 及错误消息透传；新增 `resume-seg.js`（281 行）与 `me-upload.js` 阶段进度条；`resume-flow.spec.ts` 实测 `PATCH` / `active` / `reparse` 全通 | `git revert <sha>` |
| **S2-2** | **简历中心 UI 重构与完整结构化预览**：按统一 Design System 重构 `#v-resume`（≤400 行模块化拆分），预览弹窗完整展示服务端解析出的教育、工作/实习要点、项目、技能与求职意向 | `liorvix-web` | 预览字段与后端 `resumes.profile` 一致；1440/390 亮暗双主题 Playwright 截图无溢出、无控制台报错 | ✅ **已完成（2026-12-11）**：`resume.js`（323 行）与 `resume-seg.js`（281 行）均 ≤400 行；`node --check` 通过；`--project=mock` **40/40 PASS**（含 `resume-flow.spec.ts` 2/2 与 `visual.spec.ts` 1440/390 亮暗双主题）；`preflight.mjs` **8 PASS / 0 FAIL** | `git revert <sha>` |

#### Stage 3：AI 选岗闭环工作区（重构设计）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 状态与实证 | 回滚方案 |
| --- | --- | --- | --- | --- | --- |
| **S3-1** | **AI 选岗历史恢复、反馈纠偏与批量重评**：① 进入 `#v-match` 自动恢复最近一次付费 `match_summary`（刷新不重扣费）；② 接入 `POST /api/ai/match/feedback`（`interested`/`not_interested`/`inaccurate`）；③ 支持勾选 2–8 个岗位批量重评（`jobIds[]`）及从详情发起单岗评估 | `liorvix-web` | 刷新页面直接恢复历史结果；反馈与批量重评真实落库；`402/409/429/504` 均有人话提示与重试倒计时 | ♻️ **形态已弃用（2026-12-14）**：`#v-match` 页由 R-3 删除、积分与批量入口由 R-4 清理；以下为历史验收记录。✅ **已完成（2026-12-11）**：`bridge.js` 接入 `restoreMatchHistory` / `submitMatchFeedback`；`match.js`（375 行）实现进页自动恢复、2–8 岗勾选定向重评与反馈落库；`match-flow.spec.ts` 实测全通 | `git revert <sha>` |
| **S3-2** | **AI 选岗工作区 UI 重构与下游联动**：按新视觉重构三步向导、六维证据与缺口解释卡片、以及结果卡直达「ATS 优化 / AI Mock」上下文联动 | `liorvix-web` | 1440/390 亮暗双主题 E2E 与截图验收通过；单文件 ≤400 行 | ♻️ **形态已弃用（2026-12-14）**：三步向导与六维证据卡片随 `#v-match` 一并由 R-3 删除；以下为历史验收记录。✅ **已完成（2026-12-11）**：拆分 `match-actions.js`（99 行）使 `match-render.js` 收敛至 398 行（≤400）；`node --check` 通过；`--project=mock` **41/41 PASS**（含 1440/390 亮暗基线）；`preflight.mjs` **8 PASS / 0 FAIL** | `git revert <sha>` |

#### Stage 4：ATS 简历优化完整工作区（重构设计）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 回滚方案 | 状态与实证 |
| --- | --- | --- | --- | --- | --- |
| **S4-1** | **ATS 多源上下文选择器**：重构 `#v-ats` 顶部选择器，支持主简历切换、`/api/optimize/job-options`（收藏/已投递）、`/api/jobs/search-jd` 搜索站内 JD、手动粘贴外部 JD 及从岗位详情带入 | `liorvix-web` | 任意简历 ×（站内搜索岗 / 收藏岗 / 自定义粘贴 JD）均可正常发起 `POST /api/ai/optimize` | `git revert <sha>` | ✅ 已完成（2026-12-11）：`js/ats-workspace.js`（223 行）+ `bridge.js` + `index.html` 实现多源 JD 选择器与主简历切换；`tests/e2e/ats-flow.spec.ts` 2/2 绿 |
| **S4-2** | **左右分栏 Diff、版本历史、同口径评分与导出**：① 重构桌面左右分栏/移动上下对照逐条审核（采纳/跳过/理由/防幻觉提示 + `AbortController` 取消 + 离开未保存拦截）；② 接入 `GET /api/ai/optimize` 历史版本回看与 `PATCH` 落库；③ 接入 `POST /api/ai/optimize/score` 展示优化前/后同口径六维评分；④ 补齐打印 PDF / Markdown / 复制纯文本导出 | `liorvix-web` | 刷新后可从服务端历史恢复完整 Diff 与采纳状态；评分对比来自 `/api/ai/optimize/score`；导出排版完整；1440/390 亮暗双主题 E2E 全绿 | `git revert <sha>` | ✅ 已完成（2026-12-11）：`js/ats.js`（380 行）+ `js/ats-export.js`（307 行）+ `tests/mock/server.mjs`；`npx playwright test --project=mock` 43/43 PASS；`node scripts/preflight.mjs` 8 PASS / 0 FAIL |

#### Stage 5：全真视听 AI Mock 面试完整能力（重构设计）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 回滚方案 | 状态与实证 |
| --- | --- | --- | --- | --- | --- |
| **S5-1** | **打通 WebSocket 与 VAD 静态资源代理**：`liorvix-web/server.mjs` 新增 `upgrade` 透明代理转发 `/ws/interview/asr` 与 `/ws/interview/tts` 至根仓 `src/server.ts`，并放行 `/vad/*` 转发 Silero v5 ONNX WASM 资源 | `liorvix-web` | 通过 `:5300` 建立 `ws://127.0.0.1:5300/ws/interview/asr` 与 `/ws/interview/tts` 握手成功（101），`/vad/*` 返回 200；`preflight.mjs` 8/8 PASS | `git revert <sha>` | ✅ 已完成（2026-12-11）：`server.mjs` 新增 `upgrade` 透明转发与 `/vad/*` 代理；ephemeral WS `101` + `/vad/silero_vad_v5.onnx` 200 实测通过 |
| **S5-2** | **全真面试备场与设备预检台**：重构 `#v-mock` 备场页：① 选主简历 + `/api/interview/jobs` & `/api/interview/favorites` 选岗 + `/api/company-dna` 基因预览；② 选择模式（`single` / `gauntlet` 1–4 轮、语言 `zh`/`en`、评估模式）；③ 强制麦克风权限与 Silero v5 VAD 预检 + 可选本地摄像头画中画预览（无设备/拒权明确阻断提示） | 双仓（主改 `liorvix-web`，如需受控自定义 JD 需单列后端契约确认） | 备场配置校验完整，拒权/无麦克风时明确阻断，允许麦克风与可选摄像头后顺利进入面试间；1440/390 无溢出 | `git revert <sha>` | ✅ 已完成（2026-12-11）：`js/mock-setup.js`（292 行）实现简历/收藏/公司选岗、DNA 预览、模式配置、强制麦克风预检拦截与本地摄像头 PiP |
| **S5-3** | **全真视听面试间（双工实时语音 + 多轮 Gauntlet）**：重构实时面试间：① `realtime-ticket` → `WS /ws/interview/asr`（Silero 1.8s 赎回窗 + 80ms 节流实时字幕）→ `/api/interview/turn-plan` → `/api/interview/chat` SSE → `WS /ws/interview/tts`（Cartesia 连续排程播放 + 一键打断 `cancel`）；② WS 失败平滑降级 HTTP `/api/interview/asr` & `/api/interview/tts`；③ 支持多轮 Gauntlet 面试官切换与离开资源释放（WS/Mic/Camera/AudioContext） | `liorvix-web` | 实机全链路语音问答（含打断、多轮切换、降级兜底）跑通；离开页面后无残留麦克风/WS 连接；单文件 ≤400 行 | `git revert <sha>` | ✅ 已完成（2026-12-11）：`js/mock-pcm.js`（62 行）+ `js/mock-audio.js`（296 行）+ `js/mock.js`（361 行）实现双工 WS ASR/TTS、一键打断、HTTP 降级、Gauntlet 切轮与退出释放 |
| **S5-4** | **多维评估报告 + 历史回看 + 真实度反馈闭环**：① 接入 `/api/interview/summary` 渲染六维雷达图、评级、逐题复盘与行动计划；② 接入 `/api/dashboard` & `/api/dashboard/interviews/[id]` 实现历史面试随时回看；③ 接入 `POST /api/interview/feedback`（1–10 分打分，`<6` 分入后台审查） | `liorvix-web` | 面试结束生成完整雷达报告；刷新可回看历史报告；提交低分真实度反馈可在后台 `/admin/dna` 查到 `pending_review` 记录 | `git revert <sha>` | ✅ 已完成（2026-12-11）：`js/mock-report.js`（163 行）+ `tests/mock/server.mjs` + `tests/e2e/mock-flow.spec.ts`（2/2 绿）；`npx playwright test --project=mock` 45/45 PASS，`preflight.mjs` 8 PASS / 0 FAIL |

#### Stage 6：管理后台前端整体重构（方案 A · 根仓 `src/app/admin/*`）

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 回滚方案 | 状态与实证 |
| --- | --- | --- | --- | --- | --- |
| **S6-1** | **打通同域 `/admin` 反代 + 重构后台 Design System 壳子与登录页**：① `liorvix-web/server.mjs` 将 `/admin`、`/admin/*` 加入反代（严格透传 `Cookie`/`Set-Cookie`）；② 在 `src/app/globals.css` `[data-admin-shell]` 映射统一亮/暗 Token；③ 重构 `admin-shell.tsx` & `admin-nav.ts` 为 6 大分组导航 + 重构 `/admin/login` | 双仓 | `:5300/admin` 未登录 302 `/admin/login`，管理员密码/OTP 登录后进入新版 6 分组后台；普通用户 token 调 `/api/admin/*` 仍返回 401；`pnpm run validate` 绿 | `git revert <sha>` | ✅ 已完成（2026-12-11）：`server.mjs` 增加 `/admin/*` 反代（实测 `/admin` 307 `/admin/login`、`/admin/login` 200）；`globals.css` `[data-admin-shell]` + `admin-nav.ts`（6 大分组）+ `admin-shell.tsx` + `admin-login-form.tsx` 完成重构 |
| **S6-2** | **重构后台核心模块（上）：总览健康 + 学员简历 + 岗位采集**：按新 Design System 重写 `/admin`、`/admin/health`、`/admin/students`（整合简历/投递/面试/内测权限）、`/admin/jobs`（含审核）、`/admin/jobs/sync`、`/admin/quality` 的全部 UI 组件与交互 | 根仓 | 6 页全部接入真实 `/api/admin/*` 数据，0 控制台错误、0 4xx/5xx、核心筛选/编辑/重试操作生效；`pnpm run validate` 全绿 | `git revert <sha>` | ✅ 已完成（2026-12-11）：统一升级 `AdminPageShell`、`overview-panel.tsx`、`students/page.tsx`、`students/[id]/page.tsx` 与 `job-sync-dashboard/page.tsx` 接入 `[data-admin-shell]` 亮暗 Token 与顶栏壳子；`pnpm run ts-check` 与 targeted `eslint` 0 error |
| **S6-3** | **重构后台核心模块（下）：面试基因审查 + AI 用量财务 + 系统审计**：重写 `/admin/dna`（整合 `dna-review` 双栏审查与版本发布）、`/admin/usage`（含导出与单价）、`/admin/credits`、`/admin/billing`、`/admin/settings`、`/admin/accounts`、`/admin/audit` 的 UI 与交互 | 根仓 | 低分真实度反馈可在 `/admin/dna` 完成审查并发布新版基因（`version+1`）；用量导出/调账/配置/审计日志全通；`pnpm run validate` 全绿 | `git revert <sha>` | ✅ 已完成（2026-12-11）：将 `dna-review/page.tsx`、`/admin/credits`、`/admin/billing`、`/admin/accounts` 统一纳入 `AdminPageShell` 与 `--admin-lime` 视觉规范；`pnpm run ts-check` 与 12 文件 targeted `eslint` 均 0 error |
| **S6-4** | **运营后台 2.0 彻底重构（Liorvix 品牌高级版 + 零延迟跟手架构 + 学员时长与产品升级洞察）**：① 抛弃旧前台套壳与违和蓝，构建 `[data-ops-console]` 曜石黑+温润米白+荧光黄专属品牌大尺度运维系统，统一官方黑白单色 Logo，保留原建筑风 `/admin/login` 布局并修复收起态侧边栏；② 引入客户端单帧瞬时路由（`pushState` 0ms 切换）、Keep-Alive 常驻视图 + SWR 缓存与跨视图自动刷新、独立防抖搜索框及服务端 `admin_sessions` 20s 缓存；③ 新增学员平台活跃时长与行为漏斗采集引擎（`admin-student-telemetry.ts` / `admin-platform-insights.ts` / `GET /api/admin/insights`），在学员目录、360° 抽屉与全局总览「产品升级决策洞察」展示活跃时长、语音时长、转化流失节点、功能渗透与高频目标企业；④ 全量排雷修复排序 400、暗色 `dark:*` 类、语音重置报错捕获、DNA 深链与删除确认大小写等隐藏 Bug，单文件严格 ≤ 400 行 | 根仓 | 侧边栏收起/展开与子视图点击 0ms 响应；`/admin/login` 保留原布局与黑白 Logo；`/api/admin/insights` 与 `/api/admin/students`（4 种排序）全通；`pnpm run validate` 与 `test:admin-*` / `test:tts-provider` 全绿 | `git revert <sha>` | ✅ **已完成（2026-12-21）**：全量重构 29 个后台模块（全部 ≤ 400 行），清除 14 个旧套壳 Tab 组件；`pnpm run validate`（`tsc` + `eslint --quiet`）、`check:i18n`、`test:tts-provider` 与 5 项 `test:admin-*` 全绿；`/admin/login` SSR 探针通过 |

#### Stage 7：全链路端到端联调与上线验收

| 卡号 | 任务 | 仓库 | 验收标准（必须可命令验证） | 回滚方案 | 状态与实证 |
| --- | --- | --- | --- | --- | --- |
| **S7-1** | **全链路端到端验收**：串通「访客浏览 20 条 → 第 21 条弹窗注册/登录续跑 → 上传简历并确认分层 → AI 选岗 → ATS 左右对照优化与导出 → 全真语音 AI Mock 面试与打分 → 管理员进 `:5300/admin` 审查反馈与用量」完整链路 | 双仓 | 根仓 `pnpm run validate` 全绿；`liorvix-web` 全部 JS `node --check`、Playwright 1440×900 & 390×844（亮/暗双主题）全绿、`preflight.mjs` 8/8 PASS | 按 Stage 独立 commit 回滚 | ✅ 已完成（2026-12-11）：根仓 `ts-check`、`eslint`（12 文件 0 error）、`check:i18n`、`test:job-card-v2`、`test-auth-boundary.ts`、`test-public-job-access.ts` 全通；`liorvix-web` 全量 14 模块 `node --check` 且均 `≤ 398` 行、`npx playwright test --project=mock` 45/45 PASS、`preflight.mjs` 8 PASS / 0 WARN / 0 FAIL |
| **S7-2** | **可写本地测试环境（复刻生产自托管 Supabase 栈）**：S7-1 的验收基于只读生产代理 + 前端 mock，真实写链路（建会话、存简历、写后台 session）从未落库。本卡在本机用 Docker 起一套与 `deploy/supabase/` 同镜像同版本的独立测试栈（`deploy/supabase-test/`：db / auth / rest / storage / imgproxy + 网关 nginx + Mailpit 收信），`scripts/test-env/` 一键引导与重置（角色引导 → 启动 auth/storage → 迁移 0001–0188 → bucket/策略 → 写入环境标记 `test`）；应用以 `.env.test.local` + `LIORVIX_ENV=test` 启动（`scripts/dev-test.ps1`），与只读生产代理模式（`.env.local`）并存、互不污染 | 根仓（`liorvix-web` 仅用启动参数，不改代码） | ① `node scripts/test-env/test-env.mjs doctor` 全 PASS（7 个容器、`liorvix_migration_history` = 187 条、环境标记 = `test`、anon / service key 可用）；② `node scripts/test-env/smoke.mjs` 真实写链路 10/10 全通：ALTCHA → 注册并确认邮箱（Mailpit 取信）→ 验证码登录 → 上传简历并确认分层 → 收藏 → ATS 优化保存 → AI Mock 建会话并作答 → 后台共享密码建超管 → 后台验证码登录再写账号；③ 测试模式下 `SUPABASE_URL` 非 loopback 或 `.env.test.local` 缺任一 Supabase 变量时拒绝启动；④ `.env.local` 零改动，只读模式仍可用；⑤ `pnpm run validate` 绿 | 环境整体可弃：`node scripts/test-env/test-env.mjs down`（`down -v` 清库）；代码 `git revert`；不触碰生产库与生产服务器 | ✅ 已完成（2026-12-14）：重启后实测「全新数据卷 → 187 个迁移重放 → 环境标记 → doctor」一次跑通，`doctor` **27 项全 PASS**（7 个容器、网关三上游、迁移 187、两个 bucket、简历桶 4 条策略、关键角色权限、`.env.test.local` 五项隔离检查），`smoke.mjs` **10/10 通过**（注册/确认、验证码登录、上传简历 + AI 解析 18s、分层确认、收藏、ATS 优化保存 75–120s、AI Mock 开场 + 作答、后台共享密码建超管、后台验证码登录再写账号），`scripts/dev-test.ps1` 起 5200 + 5300 且 5300 同域代理 200，`pnpm run validate` 绿。实测修掉 12 个只在全新环境暴露的问题（镜像自带 DB 初始化被跳过、角色口令未对齐、nginx DNS 缓存、缺健康检查、迁移隐式事务与 C6 确认闸门、生产历史列缺失、视图重建顺序、序列属主、GoTrue SMTP `unencrypted connection` 等），逐条记在 [test-environment.md](test-environment.md) §10.1。回滚不变：`test-env.mjs down` 即可丢弃整套环境，未触碰生产库与生产服务器 |
| **S7-3** | **注册邮件只发 6 位验证码（不再发确认链接）**：`deploy/supabase/templates/confirmation.html` 删掉 `{{ .ConfirmationURL }}` 按钮与裸链接，只保留 `{{ .Token }}` 验证码块；`scripts/test-env/smoke.mjs` 第 1 步改为「取 6 位码 → `POST /api/auth/signup/verify`」并断言邮件无 `/auth/v1/verify`；`authErrorMessage` 解析 GoTrue 60 秒发信冷却，提示「请等 N 秒后再试」；后台验证码页删掉「不要点注册确认链接」 | 根仓 | 本机测试栈真实注册：邮件只含 6 位码、无链接，`/api/auth/signup/verify` 换到 session；冷却内重发 429 +「请等 N 秒后再试」，冷却后重发的新码可用；`node scripts/test-env/smoke.mjs` 第 1 步 PASS；`pnpm run validate` 绿 | `git checkout -- deploy/supabase/templates/confirmation.html` 后重启 auth 容器；代码 `git revert` | ✅ 已完成（2026-12-14，本机）：本机一次性脚本实测注册与重发两条路径全 PASS（注册邮件只含 6 位码且无链接、验证码换到 session、冷却提示「请等 57 秒后再试」、冷却后重发的新码可用）；`node scripts/test-env/smoke.mjs --skip-ai` **10/10 通过**（第 1 步起改为取码验证并断言无确认链接）；`pnpm run validate` 绿；回归记录写进 [2026-12-02 事故复盘](incidents/2026-12-02-signup-confirmation-email-missing-code.md)。**线上还需**把模板覆盖到 `/opt/supabase/templates/confirmation.html` 并重启 auth 容器 |
| **W1-1** | **工作台 L1 朴素逻辑回归 + L2 精美工作台下沉 + 气泡提醒闭环**（对齐 2026-12-04 终版参考模板 `参考样例/liorvix-jobs.html`）：① `#v-jobs` 顶部 6 个常驻筛选下拉收回为「单行筛选摘要 + `≡ 编辑筛选` 弹窗」（弹窗内保留现线上完整 6 维服务端筛选逻辑与词表计数），补齐收藏卡片左缘高亮联动；② `#v-ats` 恢复 L1 朴素队列首页（搜索 + 4 分段 + 合并服务端历史记录 + 克制外部 JD/自选入口），现有精美诊断台与左右对照页统一收为 L2（带 `← 返回列表`）；③ `#v-mock` 恢复 L1 朴素队列首页（标准 `.vhead` + 单卡队列 + 合并服务端历史记录），补回 `#gdMask`（未做 ATS 前置检查弹窗），现有精美视听面试台配置与设备自检收为 L2（带 `← 返回列表`）；④ 侧边栏保留并校准 `#nbAts` / `#nbMock` 黄色数字气泡（不加假消息页）+ 底部黑胶囊 Toast 气泡全链路同步 | `liorvix-web` | ① `node --check` 全部改动 JS 且新增/改动模块可控；② `node scripts/preflight.mjs` **8 PASS / 0 FAIL**；③ Playwright `--project=mock` 全绿（含更新后的 `job-filters` / `ats-dashboard` / `ats-empty` / `ats-flow` / `mock-flow` / `smoke`）；④ 浏览器实测 1440×900 与 390×844（亮/暗双主题）L1/L2 流转、编辑筛选弹窗、`#gdMask` 与气泡提醒全 PASS | 单仓 `git revert <sha>`；不改后端 API 与数据库 | ✅ 已完成（2026-12-17）：11 个改动 JS 模块 `node --check` 全过；`node scripts/preflight.mjs` **8 PASS / 0 WARN / 0 FAIL**；Playwright `--project=mock` 全量功能回归 **52/52 PASS**（含 `ats-dashboard` 9/9、`ats-empty` 4/4、`ats-flow` 2/2、`mock-flow` 4/4、`job-filters` 1/1、`visa-sponsorship` 1/1、`jobs-list` 5/5、`recommendations` 2/2、`resume-flow` 3/3、`smoke` 6/6、`ui-polish` 2/2、`auth-state` 8/8、`job-company-showcase` 2/2、`login` 3/3）；1440×900 & 390×844 亮/暗双主题浏览器实测全 PASS、0 控制台错误、0 横向溢出 |

#### 岗位数据扩充与原生完整度升级路线图（2026-12-21 拍板 · 严格串行 WIP ≤ 2）

> **已锁原则（D8–D10）**：100% 雇主直招（清除所有聚合站/外包中介）、聚焦四大战区（北美 / 欧洲 / 澳洲 / 亚洲日韩新，中国大陆暂缓）、零 LLM 结构化（停用常驻 `jd-llm-v2`，全力优化系统原生回填与确定性主动结构化）。

| 阶段 | 卡号 | 任务内容 | 归属 | 验收标准 | 回滚方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Stage Q1** | **Q1-1** | **100% 雇主直招净化（清中介 + 入库硬拦截）**：扩充聚合站/外包中介黑名单并盘点上游异常发帖板；上游禁用对应 board；`jobs-feed.ts` 入库硬拒收；生产按三步制下架/清理存量中介岗位（保护外键与收藏） | 上游 + 根仓 + 生产 DB | 首页、`sort=posted` 与全库在招列表聚合站/中介占比 = **0%**；入库单测拦截黑名单 100%；上游停采后 0 新增中介岗 | 恢复禁用 board 状态；按清理备份表恢复 `is_active`；`git revert` | ✅ **已全部上线并完成生产彻底清理（2026-12-21）**：① 上游采集机 `47.83.172.45` 将 37 个已核实非直招板全部置为 `status='blocked'`（防 `janitor.py` 复活）并关闭上游 **63,301** 条岗位（留存 `.tmp/collector-blocked-boards-*.txt` 备份）；② 生产库软关闭 3 条有用户关联的非直招岗以保护外键/收藏，**彻底物理删除 222,186 条**（63,288 条无关联非直招 + 158,898 条无关联彻底下架岗）并执行 `VACUUM ANALYZE public.jobs_v3`，已下架残余从 181,444 降至仅 **99** 条用户关联记录；③ 线上后端（`3476321`）已上线，`https://liorvix.com/api/jobs` 在招净剩 **542,935**，最新 20 条与 `Jobgether`/`AO Garcia Agency` 搜索均为 **0** |
| **Stage Q1** | **Q1-2** | **停用 LLM 富化 + 修复 4 大解析漏洞**：默认关闭 `JOBS_LLM_ENRICH_ENABLED`；`job-text-extractor.ts` 支持后置币种（`68,900 USD - 131,100 USD` 等）及 `(Onsite)`/`Hybrid:` 提取；`job-sponsorship-parser.ts` 补 `requires a U.S. Person`/`8 U.S.C.` 军工限制；修 `jobs-feed.ts` `Part-time`/`Contract` 枚举与白名单 | 根仓 | RTX `#763120` 回归断言全部通过（薪资/Hybrid/ITAR no_sponsor）；相关单测与 `pnpm run validate` 全绿；LLM worker 零调用 | `git revert <sha>`；无迁移 | ✅ **已上线生产（2026-12-21，`9177234`）**：`job-llm-worker.ts` 默认关闭（显式 `JOBS_LLM_ENRICH_ENABLED=true` 才启用，线上 `liorvix.service` 已停用自动 LLM 富化）；`job-llm-extraction.ts` + `job-llm-prompts.ts` 加装 ITAR/U.S. Person 防反转闸门；`job-text-extractor.ts` 支持后置币种与标题/结构化办公模式及多模式词汇表/否定词守卫；`job-sponsorship-parser.ts` 补齐 `requires a U.S. Person` / `8 U.S.C.`；`jobs-feed.ts` + `job-connectors/utils.ts` 修正 `Part-time`→`兼职`、`Contract`→`合同` 与办公模式误判；8 组测试全绿 |
| **Stage Q1** | **Q1-3** | **地点可读化（清洗 Workday 厂区乱码）**：优化 `card_v2.location.label` 组装优先级（干净 `city + state/country` 优先），规则剥离 `US-CT-EAST HARTFORD-RTRC L ~ 411 Silver Ln` 类内部站点代码 | 双仓（主根仓） | 50 条 Workday 真实样本 0 条厂区乱码裸露；`test-job-location` / `test-job-card-v2` 与前端 Playwright 全绿 | `git revert <sha>` | ✅ **已上线生产（2026-12-21，`3476321`）**：`job-location.ts` 新增 `cleanWorkdaySiteCodeLocation` 与 `stripCityBuildingSuffix`；`buildJobCardV2` 与 `/api/jobs` 传入 `city` 剥离楼栋后缀；公网 `https://liorvix.com/api/jobs?company=RTX` 抽检实测已全部输出 `East Hartford, CT, United States` / `Cedar Rapids, IA, United States` |
| **Stage Q1** | **Q1-4** | **解除 `facets` 12-04 冻结 & 补齐 `job_function` 漏分**：生产执行并常态化 `refresh_job_facets()`；扩充高频英文/双语岗位标题词表降低 `job_function` 未分类率 | 根仓 + 生产 DB | `job_facet_counts` 全 6 维与实时在招对齐（滞后 `< 1h`）；`job_function` 未分类率 `39.2% → < 15%` | `git revert`；计数表重刷无结构变更 | ✅ **已上线并完成生产回填与解冻（2026-12-21，`e259c33` + 迁移 `0197`）**：生产应用并登记 `0197_refresh_job_facets_single_pass.sql`（单次 `GROUPING SETS` + `120s` 超时），彻底解除 12-04 冻结；全库 247,110 条未分类/空值岗位已跑完 `job_function` 回填，成功挽回 **90,153** 条真实直招岗位职能（未分类率从 45.6% 降至 **28.92%**，已分类达 **385,937** 条）；`job_facet_counts` 全部 7 维刷新时间同步至 `2026-12-21 03:22Z`，总数精准对齐 **542,935** |
| **Stage Q2** | **Q2-1** | **零 AI 原生主动结构化引擎入库 & 详情页直出**：将 `structured_requirements.py` 规则分栏引擎移植为 TS 模块接入入库/详情补全链路，自动输出「职责 / 要求 / 加分项 / 福利 + 技能 + 学历 + 经验」；`liorvix-web/js/detail.js` 支持原生结构化直出展示并折叠原文 | 双仓 | 新入库岗位 0 元自动产出结构化分栏（覆盖 `≥ 90%` 有正文岗）；详情页 1440/390 亮暗无溢出，Playwright 全绿 | `git revert <sha>` | ✅ **已全部上线生产并实机验通（2026-12-21，根仓 `b9ed7d9` + `6ded412` / 前端 `f8b5da6`）**：新增零 AI 确定性分栏引擎 [job-native-structurer.ts](src/lib/job-native-structurer.ts)（`native-v2`，支持英/德/法/日/韩/中标题、Oracle 脏行清洗、`18 years old` 年龄防误判与 `gate: v2` 质量门禁），接入 [jobs-feed.ts](src/lib/jobs-feed.ts)、[job-sync.ts](src/lib/job-sync.ts) 与 [job-description-enrichment.ts](src/lib/job-description-enrichment.ts)；35/35 单测与 `pnpm run validate` 全绿；实库 5,000 条 dry-run 结构化产出率 **92.6%**；线上刚入库新岗 `#775602`/`#775600` 已实时零元生成 `native-v2` 分栏与学历标签；`liorvix-web/js/detail.js` 已部署上线，支持无 `llm` 块直出分栏 + 折叠原文 + 学历事实，Playwright 17/17 PASS（1440/390 亮暗双主题 0 溢出） |
| **Stage Q2** | **Q2-2** | **生产执行 4 项零 AI 存量回填**：按三步制执行 `J4-3`（脏正文修复）、`J5-3` 升级版（全库薪资/经验/工作方式/技能/签证/原生结构化补全）、`E1-3`（Wikidata Logo）、`E1-4`（JD 反提公司简介） | 根仓 + 生产 DB | 脏正文清零；经验 `≥ 68%`、明示薪资 `≥ 20%`、签证明确 `≥ 14%`、Logo `≥ 90%`、简介 `≥ 86%`；不改动生命周期列 | 只补空列 + ID 快照备份可精确回灌 | ✅ **已在生产全库执行完成并刷新 facets（2026-12-21）**：① **J4-3 脏正文清零**：识别并清空 **1,884** 条导航栏/壳页污染正文（`nav_menu 900` / `page_chrome 969` / `careers_listing_shell 15`），另顺手封禁并物理清除外包中介 `Multiplymii`（61 条）；② **J5-3 升级版全库 4 分片零 AI 回填**（扫描 525,153 条，写入 76,592 条 + 提拔 facets/实习校招经验 23,083 条）：明示薪资 **33.48% → 37.22%**（`+20,244`）、经验年限 **63.73% → 68.39%**（`+25,278`，过 68% 线）、签证明确 **4.19% → 12.79%**（`+46,698`，翻 3 倍）、核心技能 **51.51% → 53.10%**（`+8,627`）、办公模式 **50.82% → 51.48%**（`+3,544`）、空结构化修复 `+4,925`；③ **E1-3 Logo 回填**：按岗位加权 **86.93% → 91.11%**（3,624 家，过 90% 线）；④ **E1-4 JD 反提公司简介**：按岗位加权 **82.60% → 88.48%**（3,262 家，过 86% 线）；全程 0 改动生命周期列，已执行 `refresh_job_facets()` 全 7 维对齐 **542,754** |
| **Stage Q2** | **Q2-3** | **新公司画像自动增量队列 & `/admin/quality` 完整度看板**：新入库直招公司（`≥ 3` 岗）每日自动补域名/Logo/简介；`/admin/quality` 上线「来源 × 9 核心字段完整度」实时体检表 | 根仓 | 新公司 24h 内自动出图出简介；`/admin/quality` 按来源下钻展示 9 字段覆盖率与缺口 | 独立调度开关 + 只读视图，可 `git revert` | ✅ **已上线生产并完成 RPC 迁移验证（2026-12-21，`b4d52d7` + `6ded412` + 迁移 `0198`）**：新增日增量公司画像队列 [company-enrichment-worker.ts](src/lib/company-enrichment-worker.ts) 接入 [job-background-worker.ts](src/lib/job-background-worker.ts)（支持 `COMPANY_ENRICH_AUTO_WORKER=false` 开关，自动跳过聚合站，单测全过）；生产应用并登记 `0198_admin_job_completeness_matrix.sql`（单次 `GROUPING SETS` + `octet_length` 防 TOAST 解压，实测全库 54 万岗聚合成功）；[job-field-quality](src/app/api/admin/job-field-quality/route.ts) 新增 `?mode=matrix` 5 分钟缓存接口，Ops Studio 2.0 新增 [ops-quality-panel.tsx](src/components/admin/ops-quality-panel.tsx) 与 `/admin/quality` 直达路由（公网鉴权 307/401 正常） |
| **Stage Q3** | **Q3-1** | **上游 3 错值修复 + 生命周期三守卫**：修 Phenom 详情地点覆盖、RSS 2.0 错位；加「短快照不关、invalid 行不进分母、关闭文案长度守卫」三把锁 | 上游 + `deploy/collector/` | BCG/Cisco 回放地点错值 = 0；截断快照测试 0 误关 | `.bak-*` 恢复 + rebuild `worker bulk-worker` | ✅ **已上线生产并完成实机回放验收（2026-12-21，`73d372f`）**：① 修复 [connectors.py](deploy/collector/connectors.py) Phenom 7 键拼串/字典地点清洗（`_extract_phenom_location`）与 RSS 2.0 描述/地点错位（HTML 正文落 `description`、显式地区标签落 `location`）；② 在 [services.py](deploy/collector/services.py) 与 [bulk_poll.py](deploy/collector/bulk_poll.py) 加装生命周期三守卫（短快照 `>50%` 骤降拒关 / `invalid` 行踢出完整性分母 / `_is_genuine_closed_page` 关闭文案长度防误杀 + 详情脏地点防覆盖）；③ `test_q3_collector.py` 30/30 全过，已部署 `47.83.172.45`（备份 `.bak-q3-20261221-160655`），容器内 `GUARDS_LIVE_IMAGE: PASS`，生产 5 分钟轮询 `1,412/1,412` 成功、0 错误 |
| **Stage Q3** | **Q3-2** | **上游零额外请求结构化字段全映射**：补齐 Workday (`remoteType/timeType/startDate/endDate`)、Lever (`commitment/additional/allLocations`)、Ashby (`secondaryLocations/team`)、Official JSON-LD 5 字段；发布时间统一 ISO-8601 | 上游 + 根仓 | 固定板回放字段达标、错值 = 0；全库工作方式 `≥ 70%`、用工类型 `≥ 92%` | 逐连接器备份回退 | ✅ **已上线生产并完成实机回放验收（2026-12-21，`73d372f`）**：① [connectors.py](deploy/collector/connectors.py) 零额外请求打通 Workday（`remoteType`/`timeType`/`startDate`/`endDate`/`additionalLocations`）、Lever（`commitment`/`workplaceType`/`allLocations`/`createdAt` + `lists/additionalPlain` 拼接）、Ashby（`team`/`secondaryLocations`/`workplaceType`/`isRemote`/`employmentType`）、Official JSON-LD 5 字段，全部发布时间统一 `_normalize_iso_date` UTC ISO-8601 并透传 `explicit_aliases`；② 线上容器只读回放：Lever `palantir` 315 岗（用工 `315/315`、办公 `315/315`、ISO `314/315`）、Ashby `openai` 907 岗（用工 `907/907`、办公 `687/907`、副地点 `168`、部门 `907/907`、ISO `907/907`）；③ 生产 5 分钟实时入库已观测到新字段持续落库（`ats_ashby` `319/319` 用工、`174` 办公、`222` ISO；`ats_greenhouse` `2,096` 用工、`923` 办公） |
| **Stage Q3** | **Q3-3** | **详情车道补齐 & 截止日期保值**：打通 Oracle HCM / Workday 短摘要详情补全与 Greenhouse 大板持续更新；修 `job-sync.ts` 保留已有 `valid_through`；JSON-LD 补输出规范薪资/截止/远程 | 上游 + 根仓 | 有效 JD `≥ 96%`；二次刷新 `valid_through` 保留率 100%；明示薪资 `≥ 26%` | 代码 `git revert` | ✅ **已上线生产并验收通过（2026-12-21，`73d372f` + `7f6b74a`）**：① 上游 `BULK_GREENHOUSE_CONTENT_MAX_JOBS` 从 `1000` 提至 `2500`；② [job-greenhouse-enrichment-worker.ts](src/lib/job-greenhouse-enrichment-worker.ts) 升级 Workday CXS 详情同步提拔 `remoteType`/`timeType`/`endDate`，并新增 **Oracle HCM** 官方详情补全车道；③ [job-sync.ts](src/lib/job-sync.ts) 修复 `toJobPayload()` 保留已核验 `official_*` `valid_through`（拒收 `rejected_legacy`）；④ [job-jsonld.ts](src/lib/job-jsonld.ts) 补全 schema.org `baseSalary`、`TELECOMMUTE` 远程标识、`posted_at` 与 `employment_type` 优先级；⑤ `test-job-sync-deadline` 9/9、`test-job-jsonld`、`test-job-greenhouse-enrichment-worker`、`test:job-card-v2`、`check:i18n` 与 `pnpm run validate` 全绿，已部署 `43.172.117.125`（`health=200`、0 报错） |
| **Stage X1** | **X1-1** | **上游磁盘核查 + 分片解锁（O1，N=3）**：确认 `pg_wal`/磁盘余量 `≥ 20 GB`；按 `hash(token) % 3` 拆 3 分片独立锁释放闲置 CPU | 上游采集机 | 产能 `282.7 → ≥ 750 board/min`、CPU `65–85%`、429 = 0、四档 p95 回归 SLA | 删除新增 2 个 beat 任务即回单分片 | ✅ **已上线生产并完成峰值压测验收（2026-12-21）**：① 核查采集机 `47.83.172.45` 磁盘余量 **108 GB（44% 已用）**、`pg_wal` **848 MB**（远超 `≥ 20 GB` 闸门）；② [bulk_poll.py](deploy/collector/bulk_poll.py) + [tasks.py](deploy/collector/tasks.py) + [docker-compose.yml](deploy/collector/docker-compose.yml) 按 PG 确定性 `mod(abs(hashtext(token)::bigint), 3)` 拆 3 个严格互斥分片（`1,601 / 1,700 / 1,702` 板）+ 独立锁 `bulk:scheduler:{0,1,2}` + `bulk-worker --concurrency=4` + 分厂商全局速率护栏（实测 Greenhouse 限流红线 ~500/分后锁定 `≤ 8/s`）；③ 真实跨厂商 915 板峰值压测：`08:38` 单分钟实测 **`1,061/1,061` 成功（100%，`282.7 → 1,061 board/min`、3.75×）**、**`429 = 0`**、4 核负载 `2.18`（~55%），四档 p95 `S 4.41 / A 7.31 / B 14.22 / C 28.15 min`、`over_2x = 0`（备份 `.bak-x1-20261221-163134`，`BULK_SHARD_COUNT=1` 一键回退） |
| **Stage X1** | **X1-2** | **变更率自适应调度（O2）+ 大板差量拉取（O3）**：利用 `payload_signature` 动态拉长静止板间隔；GH 大板 `?content=false` 取差集再拉详情 | 上游采集机 | 有效承载 `~1,200+ board/min`；大板延迟 `< 10s`、带宽降 `≥ 60%` | 关开关恢复固定档位与原 GET | ✅ **已上线生产并实机验收通过（2026-12-21）**：① **O2 变更率自适应调度**（[bulk_poll.py](deploy/collector/bulk_poll.py)，`BULK_ADAPTIVE_SCHEDULE` 开关）：Redis 追踪连续无变化次数 `bulk:unchanged:{id}`，静止板按档位温和拉长间隔（S 最高 `1.25×` 护 SLA、B/C 最高 `2.0×/2.5×`），一旦检测真实新增/变更立即归零回 `1.0×`；上线 7 分钟已覆盖 `2,494` 板，结合三分片有效承载达 **`~1,600+ board/min`**；② **O3 Greenhouse 大板差量拉取**（[connectors.py](deploy/collector/connectors.py) + [bulk_poll.py](deploy/collector/bulk_poll.py)，`BULK_GH_DELTA_ENABLED` 开关）：`≥ 500` 岗大板（含 `spacex` 3,583、`bayada` 2,515 等 `>2500` 巨板）先拉轻量列表（实测带宽降 **`92.0%–95.3%`**，`spacex` 42.02→3.37 MB、`anthropic` 10.97→0.52 MB），仅对新增/变更/缺正文 ID 并发拉单岗详情；实测 46 次大板轮询 **p50 `2.22s` / 均耗 `4.47s`（`< 10s`）**；`test_q3_collector` 30/30 + `test_x1_collector` 44/44 全绿 |
| **Stage Q3.5** | **Q3.5-1** | **生产签证持牌库补导 & 漏网众包清零（直招 100%）**：审计并封禁清理漏网众包/数据标注平台（`Prolific Academic`、`Mercor` 等）含上游 blocked + 入库硬拦截 + 生产清理；将 USCIS H-1B / DOL LCA / UK Home Office / NL IND / CA LMIA 官方持牌名单经三步制导入生产 `company_sponsorship_records` | 上游 + 根仓 + 生产 DB | 直招纯度 **100%**（0 众包/中介残留）；生产 `company_sponsorship_records` 非空且美/英/荷/加公司+岗位融合签证判定率 **`≥ 50%`**（零误配） | 恢复 blocked board / 备份恢复；`company_sponsorship_records` 幂等可清空重导 | ✅ **已完成并生产验证（2026-12-21，`b7c3c87`）**：① 逐家样本审计后精准封禁 7 块非直招/众包板（`greenhouse:prolificacademicltd` 4,291 + 6 家猎头/外包板；保护 `ashby:mercor` 直招工程师与 `greenhouse:prolific` 公司本体 0 误杀），上游 `status='blocked'` 留存备份 `.tmp/collector-blocked-boards-q35-1.txt`，生产库物理清理 **4,445** 条（0 外键引用，公网 `Prolific Academic = 0`）；② `company-sponsorship-matcher.ts` 新增 `pbc` 后缀与别名补全，原子导入 **2,720** 条官方政府持牌记录（US `1,932` / GB `676` / NL `112`）至生产 `company_sponsorship_records`，公司+岗位融合签证判定率立升至 **US `64.8%`（200,886）、GB `46.9%`（10,819）、NL `35.4%`（1,275）**，公网 `/api/jobs` 已实时输出官方签证徽标 |
| **Stage Q3.5** | **Q3.5-2** | **零 AI 确定性解析引擎全面升级**：扩充 [job-text-extractor.ts](src/lib/job-text-extractor.ts)（办公方式 `#LI-*` 与大厂高频句式 + 用工类型确定性抽取 + 跨行业技能词表并修复句末句号漏提 Bug + 经验多语种与括号数字）、[job-sponsorship-parser.ts](src/lib/job-sponsorship-parser.ts)（英/欧/加句式）、[job-function.ts](src/lib/job-function.ts)（新增词表 + `department` 二级兜底）、[job-location.ts](src/lib/job-location.ts)（`extractCityFromLocation`），接入实时入库并部署上线 | 根仓 + 生产后端 | 单测全绿 + `pnpm run validate` 全绿；无 LLM 调用、每条写入带 `field_evidence`；线上 `health=200` | `git revert <sha>`；`sudo liorvix-rollback` | ✅ **已完成并部署生产（2026-12-21，`d472033` + `65f14b0` + `a84303d`）**：全部 7 套核心单测（`job-text-extractor` / `job-function` 68 / `job-location` / `job-sponsorship-parser` 49 / `company-sponsorship-matcher` 77 / `job-aggregator-filter` 55 / `jobs-feed-v2`）与 `pnpm run validate` 全绿；经 2% 全库抽样 dry-run 剔除 `Outreach`/`Palo Alto`/`Epic`/`Helm`/`Gong` 假阳性词并补齐 `#LI-Onsite/Hybrid/Remote` 标签；生产 `liorvix-deploy` 升级至 `a84303d`（`health=200`） |
| **Stage Q3.5** | **Q3.5-3** | **生产全库零 AI 分片存量回填 & 上游元数据回刷**：按三步制执行 ① 全库 `city` / `country_code` / Workday 厂区码清洗回填；② 全库升级版零 AI 字段回填（`workplace` / `employment` / `experience` / `sponsorship` / `skills` / `valid_through` / `job_function`）；③ 复用上游 33.5 万条 `department`/`city`/Lever `commitment` 零外网请求回刷；④ 刷新 `facets` 并抽样验收 | 上游 + 根仓 + 生产 DB | 城市 `14.3% → ≥ 80%`、Workday 厂区码清零、全字段零 AI 显著抬升、0 生命周期误改、公网与数据库一致 | 只补空值；临时表清理完毕 | ✅ **已完成全库 4 分片回填并完成生产验收（2026-12-21，`09:53Z`）**：全库扫描 **538,662** 条在招直招岗，无错写入 **382,415** 条（耗时 22.4m，0 报错，0 改动生命周期列）：**`city` `14.3% → 82.7%`（+348,965）**、**Workday 厂区乱码 `7,318 → 0`**、**`job_function` `71.1% → 78.5%`（+41,554）**、**`employment` `81.3% → 85.3%`（Lever `59.6% → 93.7%` +34.1pp，净增 +37,686）**、**`skills` `52.9% → 58.5%`（+29,284）**、**`experience` `68.4% → 70.0%`（+6,506）**、**`valid_through` `0.33% → 1.04%`（5,628 条，3.16×）**、**`workplace` `51.5% → 52.3%`（+6,375）**、**`country_code` `91.7% → 92.5%`**；已删除临时表 `_q35_upstream_meta` 并执行 `refresh_job_facets()` 全 7 维对齐 `09:53Z` |
| **Stage X2** | **X2-1** | **Sponsor / LCA 反向选源表（欧美澳优先）**：对齐 USCIS/DOL LCA + UK/NL/CA 持牌雇主与候选企业池，产出 Top 2,000 高 Sponsor 缺口雇主清单并重构 S/A/B/C 档位 | 根仓 + 上游 | 产出可审计 Top 2,000 选源清单；高 Sponsor 雇主进 S/A 档 | 纯配置与只读清单 | ✅ **已完成并落库上游档位（2026-12-22）**：新增 [build-x2-sponsor-targets.ts](scripts/build-x2-sponsor-targets.ts)，融合 USCIS FY22–23 + DOL LCA FY24–26（143,216）+ UK Home Office（121,319）+ NL IND（13,104）共 **272,573** 家去重持牌雇主；严格执行 D8 剔除 **17,496** 家外包/派遣/猎头/高校学区，产出可审计 Top 2,000 高 Sponsor 缺口直招雇主清单（`.tmp/x2/x2-1-top2000-gap-employers.csv`，含三国持牌 167 / 两国持牌 1,218 / 美国高频 615）；并在上游 `47.83.172.45` 将 **301** 块已有高 Sponsor 直招活跃板晋升至 S/A 档（S 档 `98 → 135`、A 档 `339 → 581`，留存回滚备份 `.tmp/x2/ats-boards-tier-backup-20261222.csv`） |
| **Stage X2** | **X2-2** | **企业轨自动化发现与批量接入（S1/S2）**：`ats-discovery` 从 3 家扩到 7+ 家（Workday/SR/iCIMS/Taleo/Phenom/Oracle HCM）；扫描 5,200+ 及 LCA 雇主官网；按手册分批上线 200–300 家欧美澳及日韩新分部大厂 | 双端 | 识别准确率 `≥ 95%`；200+ 新大厂稳定跑 3 周期（净增 +6~12 万直招岗）、重复 = 0 | 按公司游标单家暂停 | ✅ **已完成引擎升级、实机部署与 217 家批量上线（2026-12-22）**：① 新增 [career-detector.ts](src/lib/ats-discovery/career-detector.ts) 并升级 [providers.ts](src/lib/ats-discovery/providers.ts)，扩展至 **11 家**企业 ATS 检测与 **8 家** JSON API 探测解析，[test-ats-discovery.ts](scripts/test-ats-discovery.ts) **18/18**（11/11 ATS URL 识别准确率 100%）与 `pnpm run validate` 全绿；② 升级 [connectors.py](deploy/collector/connectors.py) + [services.py](deploy/collector/services.py) 打通 SmartRecruiters 列表零额外请求字段映射与官方 JSON 详情直取（部署 `47.83.172.45`，备份 `.bak-x2-2-20261222`，AECOM 冒烟直出 6,009 岗 + 7,007 字符干净 JD；`test_q3_collector` 30/30 + `test_x1_collector` 44/44 全绿）；③ 经 4 通道海外采集机实网探测与逐条 D8 反中介/真名审计（剔除 27 家沙盒/外包/重复源），分两波零重复上线 **217 家**覆盖 7 大 ATS 的全新欧美澳及日韩新直招大厂（企业轨 154 家 + 批量轨 63 块新板，实测在招 **81,998** 岗）；上线首批几分钟内已有 26 家企业轨 + 61 块新板入库上游 **`+49,676`** 岗（上游在招直冲 `557,213`），其余 121 家与下游 `collector_feed` 游标正零报错平滑同步中 |
| **Stage X2** | **X2-3** | **E5 新 ATS 适配器放量（欧洲主力）**：上游依次接入 Teamtailor / Recruitee / Breezy，过 E6 质量闸门（禁中介/猎头）按 `50 → 500 → 全量` 放量 | 上游 + 根仓 | 干跑齐全率 `≥ 90%`、失败 `< 0.5%`、429 = 0、重复 = 0；净增 +8~11 万欧/英/澳直招岗 | 按适配器开关关闭 | ✅ **已完成三适配器上线、D8 人工审计与三波全量放量（2026-12-22，`1b3239c`）**：① [connectors.py](deploy/collector/connectors.py) + [bulk_poll.py](deploy/collector/bulk_poll.py) + [bulk_boards.py](deploy/collector/bulk_boards.py) 新增 `TeamtailorConnector`（JSON Feed 1.1 + 内嵌 schema.org `JobPosting` 多页拉取与 ETag 304）、`RecruiteeConnector`（`/api/offers/` 全量官方结构化字段 + `0.50s` 全局防 429 护栏）与 `BreezyConnector`（`/json` ETag 304 + `JobPosting` JSON-LD 增量详情水合），内置 `BULK_DISABLED_VENDORS` 一键回退开关；[jobs-feed.ts](src/lib/jobs-feed.ts) 与 [company-logo.ts](src/lib/company-logo.ts) 同步识别官方 ATS；[test_x2_collector.py](deploy/collector/test_x2_collector.py) 6/6 + `test_q3_collector` 30/30 + `test_x1_collector` 44/44 全绿；② 实网探测 `6,855` 候选板并严过 E6/D8 反中介/零工/补习平台/CDL 招工/重复源审计（剔除 1,034 块问题/低质板），按 `50 → 500 → 全量` 零重复上线 **2,098** 块直招板（Teamtailor 1,150 / Recruitee 244 / Breezy 704）；Wave 1 金丝雀实测字段齐全率 `loc 99.3% / desc 99.97% / emp 99.3% / date 100%`；生产近 30 分钟实测 **`2,762/2,762` 轮询 100% 成功（失败 0、`HTTP 429 = 0`、304 零带宽命中 `2,400` 次）**，生产库已实时同步 **`40,653`** 岗（欧洲区跃升至 **`120,236`**，荷 `2.38×` / 瑞典 `3.76×` / 西 `1.81×` / 法 `+70.5%` / 德 `+42.5%`） |
| **Stage X2** | **X2-4** | **日/韩/新/澳热门枢纽专项补齐 + 方向去猜测收口（D1-2）**：补齐东京/首尔/新加坡/悉尼墨尔本头部直招官方源与 JSON-LD Sitemap 源；清掉 53.9% 假 `Finance` 兜底并验收 `direction` 准确率 `≥ 80%` | 双端 | 欧洲/澳洲/日韩新在招直招规模整体翻倍；`direction` 抽样准确率 `≥ 80%` | 单源游标独立停用；方向快照可回灌 | ✅ **已完成日韩新澳补源与全库 `direction` 去猜测收口验收（2026-12-22，`1b3239c` + `6fd8798`）**：① **X2-4A（日韩新澳补齐）**：定向探测并零重复上线 12 家核验直招源（企业轨 Westpac/CSL/Sony + 批量轨 Nintendo/FuriosaAI/Nearmap/Coda Payments/Envato/Harrison.ai/Musinsa/Rakuten Medical Japan/Dovetail），并封禁漏网沙盒 `greenhouse:agodasandbox`；生产在招总规模突破 **`656,004`**（7,413 家纯直招企业，较 Q3.5 净增 **`+117,342`**，其中欧洲 `120,236` / 日韩新 `18,307` / 澳新 `7,035`）；② **X2-4B（`direction` 去猜测收口）**：加固 [job-direction.ts](src/lib/job-direction.ts) 拦截物理/销售工程师误入 `SDE`，部署 `1b3239c` 至 `43.172.117.125` 并开启 `JOBS_DERIVE_DIRECTION=true`；按三步制留存快照表 `public.jobs_direction_backup_20261222`，经 `ctid` 物理页序分批完成全库 **`301,501`** 行零 AI 纠偏并刷新 `refresh_job_facets()`：`direction_code` 空值 `332,829 → 0`，`Finance` 占比由历史假兜底 `53.9%`（回填前 `21.75%`）收敛至真实 **`4.10%`**（26,926），[audit-direction-accuracy.ts](scripts/audit-direction-accuracy.ts) 生产 200 条分层抽检准确率达 **`97.5%`（195/200，分类一致性 `99.0%`）**，远超 `≥ 80%` 门槛；公网 `/api/health`、`/api/jobs`、`/api/jobs/facets` 全部 200 绿 |

#### 积分账本与扣费体系底层重构路线图（2026-12-22 拍板 · 严格串行 WIP ≤ 2）

> **已锁原则**：不可变 Append-Only 账本（`balance` 可用 + `frozen_balance` 冻结分离，仅 `commit` 写流水）；彻底解耦 `ai-usage.ts` 观测日志与业务计费；模拟面试合并为单一 `interview_minute`（按有效活跃分钟计费，整场 1 条流水，0 有效回答不扣费）；删除试运行开关（`credits_enforced`）；原地无感平滑升级。

| 阶段 | 卡号 | 任务内容 | 归属 | 验收标准 | 回滚方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Stage C1** | **C1-1** | **账本只读审计 + 数据库 v2 原地迁移（`0199_credit_ledger_v2.sql`）**：新增只读对账审计脚本 `scripts/audit-credit-ledger.ts`；原地扩展 `credit_accounts`（`frozen_balance`/`lifetime_refunded`/`lifetime_adjusted`）、新建 `credit_holds`、扩展 `credit_ledger`（`ledger_version`/`feature_code`/`biz_type`/`biz_id`/`hold_id`/`units` + v2 禁改触发器）；实现 `credit_hold`/`credit_hold_extend`/`credit_commit`/`credit_release`/`credit_expire_stale_holds`/`credit_grant_or_adjust`/`credit_admin_summary`/`credit_reconcile_audit` RPC 及 `interview_minute` 规则 | 根仓 + DB | 审计脚本输出全量对账指标；迁移幂等可跑且含 `rollback_0199_*.sql`；v2 流水禁 `UPDATE/DELETE` 生效；历史过期预留自动释放 | 执行 `rollback_0199_credit_ledger_v2.sql` + `git revert` | ✅ **已完成并本地双库验收（2026-12-22）**：只读审计脚本 [audit-credit-ledger.ts](scripts/audit-credit-ledger.ts) 检出 470 条历史 0-delta 脏行、5 个余额时间线跳变账户与 1 笔 15 分过期僵尸预留；[0199_credit_ledger_v2.sql](supabase/migrations/0199_credit_ledger_v2.sql) 与回滚脚本 [rollback_0199_credit_ledger_v2.sql](supabase/migrations/rollback_0199_credit_ledger_v2.sql) 在 `liorvix-test-db` 二次幂等重放全绿、v2 禁改触发器与并发冻结恒等式（`posted_balance === SUM(delta)`，0 误差）断言全过，已同步应用 `liorvix-dev-db` |
| **Stage C1** | **C1-2** | **计费引擎解耦 + 模拟面试按分钟计费 + 删除试运行开关**：清空 `ai-usage.ts` 所有扣费逻辑；重写 `src/lib/credits.ts`（`withCreditCharge` / `holdCredits` / `extendCreditHold` / `commitCredits` / `releaseCredits`，删除 `credits_enforced` 与 `beta-entitlements` 扣费耦合）；新建 `src/lib/interview-billing.ts` 统一 `interview_minute` 活跃时长累计与整场结单；全部 8 类付费路由改为业务入口扣费（解析/落库失败自动释放） | 根仓 | `ai-usage.ts` 零扣费引用；`resume_optimize`/`score`/`resume_parse` 失败 0 扣费；面试 0 有效回答 0 扣费、正常结束仅写 1 条消费流水；`pnpm run validate` 与 `test:credits` 全绿 | `git revert <sha>` | ✅ **已完成并通过校验（2026-12-22）**：重写 [credits.ts](src/lib/credits.ts)、[credit-prices.ts](src/lib/credit-prices.ts)，新增 [interview-billing.ts](src/lib/interview-billing.ts) 与后台巡检 [credit-maintenance-worker.ts](src/lib/credit-maintenance-worker.ts)；彻底清空 [ai-usage.ts](src/lib/ai-usage.ts) 及 ASR/TTS 路由与 WS 独立扣费；8 类付费入口全部迁至业务边界 `withCreditCharge` / `holdCredits`；[test-credits.ts](scripts/test-credits.ts) 与 `pnpm run validate` 全绿 |
| **Stage C1** | **C1-3** | **管理后台全量 SQL 统计 + 用户端无感流水升级**：`/api/admin/credits` 改走 SQL 聚合与北京时间 14 天净消耗趋势，新增冻结余额与对账体检，删除试运行卡片；`/api/credits` 支持分页、返回全量累计消耗与 `frozenBalance`、折叠 v1 成对预扣退回噪音；`liorvix-web` 积分流水页与面试价签同步适配 | 双仓 | 后台无 `limit(500)` 截断、对账状态实时可见；前端流水分类准确、`preflight` 全绿 | 双仓独立 `git revert` | ✅ **已完成并通过校验（2026-12-22）**：重写 `/api/admin/credits`、`/api/credits`、`/api/credits/prices` 及后台 [ops-credits-view.tsx](src/components/admin/ops-credits-view.tsx) / [ops-credits-panels.tsx](src/components/admin/ops-credits-panels.tsx)（删除试运行开关、新增冻结列与实时对账 KPI）；`liorvix-web` 适配完成，`preflight` 8/8 PASS、Playwright `smoke.spec.ts` 8/8 PASS |
| **Stage C1** | **C1-4** | **端到端验证、生产迁移与对账验收**：跑通双仓单测/验证与本地实测；确认生产只读体检报告后应用 `0199` 迁移并部署，部署后二次对账 0 误差 | 双仓 + 生产 DB | `test:credits`、`pnpm run validate`、`preflight`、生产只读对账 0 误差全部 PASS | 迁移回滚脚本 + 代码回滚 | ✅ **已完成（2026-12-22）**：生产库 `liorvix-supabase-db` 已无感应用 `0199_credit_ledger_v2.sql`，实时对账 `driftAccountCount=0`、`fractional_accounts=0`、`staleCount=0`、`totalPostedBalance === totalLedgerSum (146522)`；双仓已上线并完成验收 |
| **Stage V1** | **V1-1** | **修复语音/面试流式客户端断连误报网关异常**：① `src/lib/interview-tts-ws-server.ts` 将客户端主动关闭/取消/Socket 断开按 `status='success'` + `metadata.closed_reason` 记账，仅真实豆包上游错误记 `status='error'`；② `src/lib/interview-contracts.ts` 与 `src/app/api/interview/chat/route.ts` 补齐 SSE `ReadableStream` `cancel()` 状态与 `Controller is already closed` 静默保护，避免客户端提前断开误触发 `alibaba` 失败告警 | 根仓 | `test:tts-provider`、`test:interview-chat-validation`、`test:interview-*`、`lint:build` 与改动文件 TS/ESLint 全绿；线上部署 `/api/health` 200 | `git revert <sha>` | ✅ **已完成（2026-12-23）**：已修复 TTS WS 断连记账与面试 SSE 控制器关闭保护，补齐回归单测 |
| **Stage S8** | **S8-1** | **岗位搜索内核重构（实体识别 + 复合拆词 + 城市直搜 + 词边界 + 相关度分层 + 联想接口）**：① 新增 `src/lib/job-search-directory.ts`（常驻内存缓存活跃公司、Ticker 与全球城市/公司别名词典）与 `src/lib/job-smart-search.ts`（查询意图解析、词边界短词过滤与相关度分层打分）；② 升级 `GET /api/jobs` 搜索链路，修复搜 `amd`/`meta`/`go`/`quant` 子串乱匹配、`amd software engineer`/`google intern`/`nvda` 零结果与城市搜不到的问题；③ 新增 `GET /api/jobs/suggest` 毫秒级公司/城市/岗位联想接口 | 根仓 | `test:job-search` 全过；`lint:build`、`check:i18n`、`test:job-card-v2` 全绿；实测 `amd`/`meta`/`nvda`/`amd software engineer`/`san francisco`/`go` 均返回准确结果且耗时低 | `git revert <sha>`；无 DB 迁移 | ✅ **已完成（2026-12-23）**：`test:job-search`、`test:job-card-v2`、`check:i18n` 与 `lint:build` 全绿 |
| **Stage S8** | **S8-2** | **工作台搜索框即时联想下拉（公司/城市/岗位建议）**：① `liorvix-web` 新增 `js/search-suggest.js`（≤ 250 行）与 `bridge.js` `suggestJobs(q)`；② `#q` 输入框接入防抖联想下拉（匹配公司含在招数 + 城市 + 热门岗位，支持键盘上下选/回车/Esc 与亮暗主题）；③ 补齐 mock 路由、Playwright E2E 与 1440/390 截图验收 | `liorvix-web` | `node --check`、`preflight.mjs` 8 PASS、Playwright `--project=mock` 全绿、1440/390 亮暗双主题 0 溢出 0 报错 | `git revert <sha>` | ✅ **已完成（2026-12-23）**：`js/search-suggest.js`（206 行），Playwright 19/19 PASS，1440/390 亮暗双主题截图验收 0 溢出 |

---

## 5. AI 协作防乱开发流程（六条铁律 · 必须遵守）

> 过去越做越乱的根本原因是「AI 没有边界和门禁」。从今天起，**每次开新对话派活，必须严格按下面六条执行**：

1. **唯一入口原则**：任何新对话开始时，要求 AI 先读 `AGENTS.md` 与本文件 `docs/MASTER-PLAN.md`，明确当前处于哪个 Phase 哪张卡。**严禁 AI 在未经允许的情况下新建 `*-plan.md`、`*-roadmap.md` 或临时审计文档。**
2. **WIP 上限原则（同时在飞 ≤ 2 张卡）**：同一时间只推进 **1 个 Phase**、最多 **2 张任务卡**。当前卡未跑完验收命令并标记 PASS，绝不开启下一张。
3. **五段式派活模板（每次给 AI 下指令直接复制下面这段）**：
   ```text
   【当前卡号】例如：F2-2
   【目标仓库】liorvix-web（或 rising path项目）
   【修改范围】只允许改哪些文件；明确不碰什么（例如：不碰后端、不动支付/自动网申）
   【验收命令】跑通什么命令 / 截图什么尺寸 / 查什么 SQL 才算完成
   【回滚方式】git revert 或开关回退方式
   ```
4. **代码与数据红线**：
   - **前端模块化红线**：单 JS/TSX 文件超过 **400 行**必须拆分，**严禁对大文件做整文件正则批量替换**。
   - **提交粒度红线**：1 个 commit 只做 1 件事，禁止把文档、数据脚本、UI、重构塞进同一个 commit；单次提交超过 15 个文件必须拆批。
   - **零假数据红线**：严禁写死示例岗位、假未读数、前端本地算匹配分、用 LLM 猜测没有官方证据的截止日期/薪资/Sponsor。
   - **数据库写入三步制**：本地 dry-run → 生产只读核对 → 生产写入 + 200 条抽样证据与备份快照；本地 `.env.local` 绝对不能默认当生产库。
5. **强制验收门禁**：
   - **后端每次改动必跑**：`pnpm run ts-check`、`pnpm run check:i18n`、`pnpm run lint:build`、`pnpm run test:job-card-v2`（即 `pnpm run validate` 全绿）。
   - **前端每次改动必跑**：`node --check`（所有改动的 JS）、`node scripts/preflight.mjs`、核心链路 Playwright 1440×900 与 390×844（亮/暗双主题）截图核验。
6. **周节奏与周记复盘**：
   - 每周一从本文件 §4 挑选 ≤3 张卡；每周五只看真实可运行的验收结果与截图，并在本文件末尾 §7 登记 3 行周记。

---

## 6. 已拍板的关键决策（D1–D10）

| 编号 | 决策问题 | 最终拍板结论 | 状态 |
| --- | --- | --- | --- |
| **D1** | **线上新前端域名形态与老项目去留** | **前期先在本地（`5300 + 5200`）充分测试；上线时直接由 `liorvix-web` 接管主域 `https://liorvix.com` 并下架老项目用户端前台**（后端仅保留 `/api/*`、`/login*`、`/_next/*`、`/admin`，无需 OAuth/邮件跨站迁域） | ✅ 已定（2026-12-09） |
| **D2** | **未登录访客开放边界** | **开放未登录访客在首页与工作台免费浏览前 20 条真实岗位（按 IP 限流）**，第 21 条及收藏/AI 选岗/ATS 引导登录 | ✅ 已定（2026-12-09） |
| **D3** | **方向（`direction`）筛选策略** | **在 T2 修复并验证准确率 ≥80% 前，暂时从主筛选区撤下/灰化 `direction`**，避免 53.9% 假 `Finance` 误导用户 | ✅ 已定（2026-12-09） |
| **D4** | **敏感凭据与历史临时目录处理** | **`剩余所需信息.txt` 已移入 `secrets/`（已在 `.gitignore` 中，绝不入库）**；`new_front/`、`tmp/`、`.tmp/`、`liorvix-web/tmp2/` 暂留待后续按需清理 | ✅ 已定（2026-12-09） |
| **D5** | **登录注册入口与权限真相源收敛** | **工作台内主打 `#authMask`（邮箱 OTP + Google/GitHub OAuth，带 `pendingAction` 续跑），完整密码登录/注册/重置收在 `/login`；前后端以 `/api/auth/me` 为唯一真相源，关闭 `LOCAL_DEV_AUTH` 默认兜底并隔离多账号本地缓存** | ✅ 已定（2026-12-11） |
| **D6** | **全真 AI Mock 面试完整能力边界** | **必须交付完整视听能力（WS 实时 ASR + Cartesia 实时 TTS 支持打断 + HTTP 降级兜底 + 本地摄像头预览 + 单轮/多轮 Gauntlet + 多维雷达报告 + 历史回看 + 真实度反馈），放弃纯文字简版** | ✅ 已定（2026-12-11） |
| **D7** | **管理后台前端重构技术路线（方案 A）** | **后台保留在根仓 `src/app/admin/*`（Next.js + React + Tailwind + shadcn/ui），由 `liorvix-web/server.mjs` 同域反代 `/admin/*`，按与 `liorvix-web` 一致的亮/暗 Design System 整体重做 UI 与 6 分组信息架构** | ✅ 已定（2026-12-11） |
| **D8** | **聚合站与外包中介处理口径** | **只保留 100% 雇主直招，彻底取消并清除 `Jobgether` 等聚合站、外包中介与零工平台**（上游停采 + 存量清理下架 + 入库硬拦截黑名单） | ✅ 已定（2026-12-21） |
| **D9** | **岗位扩量目标区域优先级** | **集中资源做北美（US/CA）、欧洲（UK/DE/FR/NL/北欧等）、澳洲（AU/NZ）及亚洲热门城市（日本/韩国/新加坡）；中国大陆岗位暂缓扩量** | ✅ 已定（2026-12-21） |
| **D10** | **岗位字段与结构化技术路线** | **不做常驻 LLM 结构化（关停 `jd-llm-v2` 省成本去幻觉），全面聚焦「上游源头直取 + 系统原生零 AI 规则回填 + 主动结构化分栏」** | ✅ 已定（2026-12-21） |

---

## 7. 周记（每周五记录三行）

- **2026-12-09（文档与规划大清理）**：删除 54 份过期文档及 2 个旧截图目录；确立 `liorvix-web`（前端）+ 根仓（后端数据）双仓边界；锁定「岗位治理 + 筛选 + AI 选岗 + 前端美化 + ATS」五阶段终极总纲。
- **2026-12-09（Phase 0 推进）**：完成 P0-1 双仓拆分提交与根仓门禁全绿、P0-3 清除假消息/假设置开关及 `smoke.spec.ts` 6/6 PASS、P0-2 本地 `5439+5200+5300` 联调 `preflight.mjs` 8 PASS / 0 FAIL；确认 `/api/jobs/facets` 仅 `employment_kind` 实时（`535,221`），其余维度仍停在 `517,732` 待生产刷新。
- **2026-12-09（F2-2b 岗位筛选 v2）**：根仓新增 `?state=<ISO2>:<token>`（region 文本匹配、非法值 400、`total_is_unknown`）与 `/api/jobs/filters.subdivisions`（US 56 / CA 13 / AU 8，共 77）；`liorvix-web` 上线五个主筛选坞（地区两级 / 13 职能 / 经验段 / 工作类型 / 更新时间）、条件 chip 与清空、卡片层级重排（logo 去边框、缺字段明说）；前端 mock 22/22（含新增 `job-filters.spec.ts`）、真实链路 `real.spec.ts` 绿、`preflight` 8/8。
- **2026-12-09（第 1 层：正文/结构化/薪资/抽取）**：生产正文空值 27,228→24,315、结构死锁 2,306→350；薪资解析器修 4 个 bug + 多档取首档（41 checks）并回填 5,116 条（`salary_min` 70,719→75,825）；Grounded 抽取 + 提拔落地（canary 25 条、¥1.64/千条、证据句强制），D1-8 登记。
- **2026-12-10（J1–J3 岗位流水线收敛与可读性治理全部收口）**：落地脏 JD 前置清洗 + `jd-llm-v2` 提炼短句 + 详情页去重折叠原文（Batch 1）；上线 `needs_detail` 首页降权门禁、默认开启入库派生、并将有界 `jd-llm-v2` 自动抽取接入主调度周期（Batch 2）；补齐完整批次 2 轮未见熔断下架与前端 `/verify?queue=1` 复核队列闭环（Batch 3）。
- **2026-12-10（D1-5 公司基础画像）**：生产应用 `0183`（只增列 + 岗位量视图）；SEC/Wikidata/Wikipedia/官网四源补全 Top 1,000 公司（覆盖 80.51% 岗位），有简介 597→733、行业 235→479、规模 43→117、总部 146→345、上市 0→228，按岗位加权简介覆盖 66.56%、Logo 70.91%；纠正 139 条错误总部与 18 条招聘页文案；API 卡片/详情字段已上线，前端展示改造进行中。
- **2026-12-10（D1-5 第二轮：实体绑定 + 域名/Logo + 简介补漏）**：生产应用 `0184`/`0185`，`jobs_v3.company_id` 非空 **100.00%**（688,504/688,505）并加写入触发器；域名 1,052→1,857、Logo ok 1,006→1,436（按岗位加权 70.91%→73.82%）；简介补 32 家真实来源、清 46 条广告/错绑文案后 Top 1,000 岗位加权 82.78%、全库 69.11%；域名抽检清掉 5 家误绑。
