# 岗位详情与 AI 选岗：现状调研 + 新前端方案

> **类型**：B 手册（可照着执行）
> **上级文档**：[MASTER-PLAN.md](MASTER-PLAN.md) §4.1 **W3 前端入口**（W3a 前端移植）+ **W4 AI 选岗**；构建方式沿用 [new-frontend-port-plan.md](new-frontend-port-plan.md)（HTML 原地接线，不重写 React）
> **失效日期**：2027-01-31
> **日期**：2026-12-07 · **状态**：调研完成，待拍板（§5）
> **范围**：只读调研 + 方案；本文不改任何代码。实测均在本机 `http://127.0.0.1:5200`（只发 GET，未调任何写接口）。

**一句话结论**：AI 选岗的服务端能力已经相当完整（确定性评分 + 模型只写解释 + 缓存/恢复/流式/积分），缺的是**批量入口和前端**；岗位详情缺的是**只读、可缓存的独立接口和前端壳**，旧详情页把「链接健康检查」写进了 GET 里，并且没有相似岗位（只有同公司岗位）。新前端（`workspace-app/`）目前**两者都没有**：没有详情入口、没有选岗视图，卡片上的「匹配度」是客户端编的分数（`app.js:553`），必须换掉。

> 治理说明：本文归属 MASTER-PLAN 已有的 **W3** 与 **W4**，不新增工作流，因此未改动 MASTER-PLAN §4；按任务边界，本次只产出本文一个文件。

---

## 0. 读之前必须知道的三个前提

1. **目录已迁移**：调研期间 `public/workspace/*` 被并发任务迁到 **`workspace-app/`**（`git status` 显示 15 条 rename，`public/workspace/` 已不存在）。本文所有新前端行号以 `workspace-app/` 为准；`app.js` 字节数一致（230,756），`bridge.js` 因新增 `config()/apiUrl()/loginUrl()` 从 826 行涨到 853 行，行号已重新核对。
2. **它正在独立成站**：`workspace-app/config.js`（未跟踪）注入 `window.WORKSPACE_CONFIG = { apiBase, loginBase }`，`index.html` 已改成绝对路径（`/style.css`、`/assets/...`），`bridge.js:16-37` 按 `apiBase` 拼接口、按 `loginBase` 跳登录。**所以详情/选岗不能依赖 Next 的 SSR 与 `/jobs/[id]` 路由**，要么同源反代 `/api/*`（默认配置就是这么设计的），要么另立 SEO 任务。
3. **实测快照**：`/workspace/` 现在 404（迁移中），所以本次全部结论基于**源码 + Next 接口实测**，没有基于新前端页面截图。

---

## 1. 现状结论

### 1.1 岗位详情

| 能力 | 旧站实现（带证据） | 质量评价 | 可复用 API / 组件 |
| --- | --- | --- | --- |
| 详情路由 | `src/app/jobs/[id]/page.tsx:19` 用 `cache()` 去重，`loadJobDetailSeed` 服务端直出首屏；`:38-70` 生成 metadata；`:75` 输出 JobPosting JSON-LD | 🟡 SSR 做得好（带结构化数据），但**只服务于 Next 站**，独立站拿不到 | `loadJobDetailSeed`（`src/lib/job-detail-seed.ts:108`）——可做成独立 `GET /api/jobs/[id]/seed` |
| 详情数据接口 | `GET /api/jobs/[id]`（`src/app/api/jobs/[id]/route.ts:101`） | 🔴 **三个硬伤**：① `select('*')`（:122）返回 **81 个字段 / 20,231 B**，其中 `ai_match_search` 检索串就占 **6,949 B**（1/3）；② GET 里有**写库副作用**（:180-237 更新 jobs/job_sync_records，甚至把岗位 `is_active=false` 并返回 410）；③ 无 `Cache-Control`（实测响应头为空） | 字段门禁逻辑（:259-278）、`salary_benchmark`（:272-278）必须保留；接口本身建议**改造**而非重写 |
| 列表取单条 | `/api/jobs` **不支持按 id 取单条**；只有 `[id]` 路由。`SUMMARY_COLUMNS`（`src/app/api/jobs/route.ts:37`）与 `DETAIL_COLUMNS`（:38）是两套显式列 | 🟢 分列设计正确，列表不该带 JD | `DETAIL_COLUMNS` 直接拿去做详情接口的白名单 |
| 详情字段 | 实测 `GET /api/jobs/660914` → 81 字段：`description`(4,846 字)、`requirements`、`requirements_structured`、`salary_range`(空)、`valid_through`(null)、`sponsorship`、`field_evidence`、`company_profile`、`salary_benchmark`、`linkCheck` | 🟡 字段齐全但**缺字段率极高**：`/api/jobs/facets` 显示 `has_salary=false` 444,417 条 vs `true` 73,315 条（≈86% 无薪资）；样例岗位 `salary_range=""`、`valid_through=null` | `field_quality`/`field_evidence` 徽标口径（`src/lib/job-field-provenance.ts`）|
| 详情页操作区 | 收藏 `job-detail-view.tsx:439-456`；投递 `:356-405`（`POST /api/applications`）；`AutoApplyAssistant`（:995）；ATS 优化入口**只在评分卡片里出现**（:887 `/optimize?...`） | 🟡 收藏/投递可用；**没有 AI Mock 入口**；错误提示用 `alert()`（:372/:403/:406/:454） | `/api/favorites`、`/api/applications`、`/api/jobs/[id]/open`（302 跳官网 + 链接健康保护，`src/app/api/jobs/[id]/open/route.ts:102`） |
| 详情页 AI 评分 | `GET /api/ai/match?jobId=&resumeId=`（`job-detail-view.tsx:326`）→ 单岗匹配分 | 🟢 复用选岗同一套评分，口径一致 | `GET /api/ai/match`（`src/app/api/ai/match/route.ts` GET 分支，:543 返回 `match:null` 或 `matches`） |
| 相似岗位 | **不是相似，是「同公司其它岗位」**：`job-detail-seed.ts:54-84`（同 company、`is_active`、排除自身、LIMIT 4）；客户端还会再打一次 `GET /api/jobs?company=...&limit=5`（`job-detail-view.tsx:270`） | 🔴 用户预期「更多类似岗位」时体验断裂；同公司岗位常常只有 1 条 | 无现成 API，**必须新做**（§2.5） |
| 截止日期 | `isDisplayableJobDeadline` 门禁（`src/lib/job-deadline.ts`）+ `getJobDeadlineRemaining`；仅剩 ≤7 天时红色高亮（`job-detail-view.tsx` 状态栏） | 🟢 逻辑正确且谨慎（无证据就置 null） | 直接复用 `src/lib/job-deadline.ts`，前端照抄门槛 |
| 加载 / 错误 / 空态 | 整页 `loading`（`job-detail-view.tsx:460-466`）→ 全屏 spinner；错误整页替换为图标 + 文案 + 返回按钮（:468-477），**无骨架、无重试按钮** | 🔴 详情实测 1.07–4.08s（见 §1.4），白屏 + 转圈不可接受 | 无，需新做三态 |
| 移动端 | 桌面两栏（正文 + rail），`lg:` 以下单栏 | 🟡 不破版但没有移动端专属操作条（投递/收藏在 rail 里） | 样式可参考新前端 `.dlg`/`.mask` 全屏抽屉 |

### 1.2 AI 选岗

| 能力 | 旧站实现（带证据） | 质量评价 | 可复用 API / 组件 |
| --- | --- | --- | --- |
| 输入 | `POST /api/ai/match`：`resumeId / regions / directions / jobTypes / sponsorship / locale / refresh / stream / jobId / preview`（`route.ts:564-574`） | 🟢 契约清楚；🔴 **`requestedJobIds` 硬编码为空数组**（`route.ts:573`），下游 shortlist 分支（:713-733）是死代码 → **批量匹配没有入口** | 请求体契约 + `parseJobIdList`（`src/lib/ai-match-filters.ts:84`，已写好但只用于读旧报告） |
| 简历门槛 | `requireConfirmedResume`：非本人 404、未解析/未确认画像 409「请先完成简历解析并确认求职画像」（`src/lib/resume-access.ts`） | 🟢 空简历行为明确，不幻觉 | 错误码 + `ResumeAvailabilityHint`（旧站组件）文案 |
| 检索 | 240 条候选 → 24 条入选 → 最多 8 条解释（`route.ts:88-95`）；默认检索范围＝目标市场（`job-region-scope`），已排除关闭/过期岗位（`isMatchJobOpen`，:157） | 🟡 8 条上限对「选岗」偏少，但符合当初减负目标 | 检索/排序全部在服务端，前端不用管 |
| 提示词 / 模型 | 两段式：先规则排序（样例行 "Do not score the jobs; the server already scored them"，`route.ts:362`），再 **分批生成解释**：4 条/批、并发 2（:92-93），schema 校验（`src/lib/ai-match-contract.ts:106`） | 🟢 **分数不经过模型**，模型只写理由 → 天然抗「分数幻觉」 | `AI_MATCH_EXPLANATION_SCHEMA` 直接复用 |
| 输出 schema | `Match = { job_id, match_score, score_breakdown{ats,keywords,experience,evidence,region,profile_fit}, match_reason, evidence[], key_gaps[], suggestions, recommendation_type, confidence, eligibility{status,reasons}, field_quality{location,salary,experience,sponsorship,deadline} }`（`ai-match-contract.ts:29-43`） | 🟢 结构完整、可解释 | 整套类型定义可移植到新前端（纯 JSON，无 Next 依赖） |
| 评分 | 服务端确定性加权：`ats .10 + keywords .20 + experience .20 + evidence .10 + region .15 + profile_fit .25`（`src/lib/ai-match-scoring.ts:220-227`）；`blocked` 封顶 39、`uncertain` 封顶 79（:231-235）；分档 75/55（:236-242） | 🟢 可比较（见 §3.3）；🟡 六维基线偏高（ats 基线 70、experience 64、region 52，`ai-match-features.ts:218-248`），分数集中在 55–80 | `scoreMatchFeatures` + `finalizeMatch` 是唯一评分源，**新前端必须调用它，不得本地算** |
| 落库 / 缓存 | 报告落 `ai_match_runs`（`job_ids`+`quality`+`filters`），单条解释 upsert `ai_matches`（按 `user_id+resume_id+job_id+resume_profile_version`）；24h 内同筛选可恢复（`MATCH_RESTORE_WINDOW_MS = 24h`，`src/lib/ai-match-teaser.ts:8`） | 🟢 缓存键含画像版本，画像一改就失效，不会拿旧分骗人；🟡 恢复时只复核在招/赞助，不重算分 | `loadRecentPaidRuns` / `sameMatchRunFilters` 的语义（新前端只要发同样 filters 就会命中） |
| 计费 | `consumeTrackedTextBatch` → `reserveCredits`/`settleCredits`（`src/lib/ai-usage.ts:116-210`），metric `ai_match`（`src/lib/credits.ts:88`） | 🟢 预扣+结算，失败释放 | 错误映射 `creditResponse`（402） |
| 失败 / 限流 | 预览 20 次/60 分钟（`route.ts:576`）；504 超时（:1214）；`partial` / `retrieval_degraded` / `persistence_warning` 三态（`src/app/ai-match/page.tsx:846-867`）；流中断 `AbortController`（:873-876） | 🟢 失败态区分得很细 | `page.tsx:846-867` 的 notice 组装逻辑可照搬 |
| 分层结合 | `defaultMatchFilters` 用 `segmentation.regions` / `careerStage` 推默认地区与岗位类型（`src/lib/ai-match-filters.ts:66-82`）；`careerStage`→岗位类型映射 `STAGE_JOB_TYPES`（:27-32）；评分用 `profile_fit`（目标公司/专业匹配/人格方向）加权 25% | 🟢 分层真正进了默认值和评分，不只是文案 | `defaultMatchFilters` + `labelsForRegionKeys` 可直接复用 |
| 批量 | **没有**：一次请求最多 8 条解释、无 jobIds 入参、无「按筛选批量给 50 个」能力 | 🔴 用户说的「批量匹配」现在只能靠反复点 | 需扩展（§3.2） |
| 解释性 | 卡片给：决策标签（可投/先提升/低优先）、一句理由、最多 3 条 evidence、3 条 key_gaps、建议，以及 meta（地区/方向/赞助/截止）（`page.tsx:568-576`） | 🟢 已经是行业水准；🟡 分数与六维拆解**没有在 UI 上展开**（用户看不到为什么 73 分） | `MatchReportCard` 的信息层级可直接抄 |

### 1.3 新前端现状（`workspace-app/`）

| 能力 | 现状（带证据） | 复用 or 新做 |
| --- | --- | --- |
| 岗位卡 | `jobHTML`（`app.js:580`）渲染 tile/title/公司/元信息/技能/匹配环/三个按钮（`data-save`/`data-ats`/`data-mock`，:652-654） | 复用 |
| 岗位 key | `key(j) = j.c + "\|" + j.title`（`app.js:223`）；ATS/Mock 队列按 key 存 localStorage | 复用，但**详情要用 id** → 用 `LXR.idByKey`（`bridge.js:275-281`）做映射 |
| 点击详情 | **不存在**。卡片没有 `data-open`，事件委托只有 `data-more/data-save/data-ats/data-mock`（`app.js:4121/4136/4177/4186`）；`bridge.js:262` 虽然算了 `url`（`card.detailHref`，缺省回落 `/jobs/{id}`），**没有任何一行代码用到它** | **必须新做** |
| 弹窗/抽屉壳 | 有 `.mask` + `.dlg`（每周确认框，`index.html:706`）、右侧面板 `.rpanel`（面试用，`index.html:742`）、筛选抽屉 `#fdrawer`（`app.js:528-541`，含 `aria-modal`/`role=dialog`/Escape/body 锁滚动） | **可复用 fdrawer 的开关与无障碍逻辑**，内容重写 |
| 匹配度 | `matchOf`（`app.js:553-578`）本地公式 `48 + 技能命中×8 + …`，封在 42–98，**与 `/api/ai/match` 无关** | 🔴 必须删除/替换（§3.3） |
| 岗位数据 | `bridge.mapJob`（`bridge.js:222-263`）只映射卡片字段：**没有 description/requirements/valid_through/salary_range/截止** | 详情必须单独请求 `/api/jobs/{id}` |
| SSE | `readSse`（`bridge.js:444`）+ `ssePost`（:497）已是通用流式封装，已在真实面试里跑通 | **直接复用**，AI 选岗流式零成本 |
| 分页/筛选 | `LXR.filterJobs = queryJobs`（`bridge.js:701-734`，导出 :813）；`mapJob`/`searchJobs`/`loadMore` 齐全 | 复用 |
| 路由 | `go(v)`（`app.js:3152`）+ hash 路由（:4659-4701），`#jobs/#ats/#mock/#pts/#me/#resume/#msg/#set` | 新增视图要同时改 HTML section、导航、`go()`、hash 恢复 |

### 1.4 接口实测（2026-12-07，本机 :5200，只读）

| 调用 | 结果 | 耗时 | 字节 |
| --- | --- | --- | --- |
| `GET /api/jobs?limit=1&summary=1` | 200，`total=513,759` | 4,656ms（冷）/2,753ms | 5,513 |
| `GET /api/jobs?limit=100&summary=1`（新前端首屏） | 200，`returned=100` | 4,682ms / 5,740ms | **494,703**（≈4,947 B/条，其中 `description` 481 字/条） |
| `GET /api/jobs/660914` | 200，81 字段；`salary_range=""`、`valid_through=null`、`company_profile.profile_status=ok`、`salary_benchmark={sampleSize:4812,p50:136800}` | **4,081ms**（触发外网链接检查）→ 之后 2,498 / 2,236 / 1,069 / 1,277 / 3,120ms | 20,231 |
| `GET /api/jobs/999999999` | 404 `{"error":"岗位不存在"}` | 212ms | 27 |
| `GET /api/jobs/abc` | 400 `{"error":"岗位 ID 无效"}` | 6ms | 28 |
| `GET /api/jobs/filters` | **500** `{"error":"读取地区筛选项失败"}`（RPC `job_country_filter_counts` 报错，非「函数不存在」分支，`src/app/api/jobs/filters/route.ts:83-98`） | 175ms | 39 |
| `GET /api/jobs/facets` | 200，7 个维度：`country`(166)/`employment_kind`(6)/`experience_band`(6)/`has_salary`(2)/`job_function`(13)/`sponsorship`(3)/`workplace_mode`(4) | 1,040ms | 5,497 |
| `GET /api/jobs/stats` | 200，`total=336,806`（只算目标地区，所以和 513,759 不同） | 1,977ms | 121 |
| `GET /api/jobs/companies?limit=3` | 200，返回 **197,752 B**——该路由根本没有 `limit` 参数（`src/app/api/jobs/companies/route.ts` 只取 RPC/回退 10,000 条后全量返回） | 2,155ms | 197,752 |
| `GET /api/jobs?q=engineer` | 200，`total=513,760` ← **`q` 被静默忽略** | — | — |
| `GET /api/jobs?search=engineer` | 200，`total=91,872` ← 只有 `search` 生效 | — | — |
| `GET /api/jobs?sponsor=yes` | 200，`total=513,760` ← **`sponsor` 被忽略**（facets 里 yes 只有 4,870） | — | — |
| `GET /api/jobs?kind=实习` / `function=engineering` / `country=US` | 13,410 / 118,443 / 282,430 ← 这几个生效 | — | — |
| `GET /jobs/660914`（旧详情页） | 200，53,568 B，含 `application/ld+json`，`Cache-Control: must-revalidate, no-cache` | 2,425ms | 53,568 |
| `GET /workspace/` | **404**（迁移中） | — | 15,800 |

> **注**：`total` 在 513,7xx 附近有 ±1 波动（两次采样不同），不是统计口径变化。

> **由此得到三条硬结论**：
> ① 列表接口对新前端过重（每次滚动/筛选 0.5 MB、5 秒），`summary=1` 仍带 480 字 JD；
> ② `/api/jobs` 的 canonical 查询参数只实现了一半（`q`/`sponsor`/`sort`/`page` 被丢弃，`parseJobFilters` 解析了但 `route.ts:373-379` 只用了 function/kind/mode/band/salary/posted），前端必须继续用旧参数 `search`/`sponsorship`/`offset`；
> ③ `/api/jobs/filters` 现在是坏的，能用的 facet 源是 `/api/jobs/facets`。

---

## 2. 岗位详情方案

### 2.1 形态与信息层级

**形态**：**列表内右侧抽屉（≥1024px）/ 全屏 sheet（<1024px）**，不上独立路由页。
理由：新前端是单页 hash 路由 + 全局 `JOBS` 数组，抽屉能保住筛选状态与滚动位置；旧站「列表选中 → 右栏详情 → 再点进详情页」跳两次，用户回来的位置会丢。列表项仍保留「官网投递」直出。

信息层级（从上到下，前 3 屏内必须出现投递按钮）：

| 层 | 内容 | 数据源 | 缺字段处理 |
| --- | --- | --- | --- |
| 1 头部 | logo、岗位名、公司（可点公司 → 同公司岗位）、地区、级别、工作方式 | `bridge.mapJob` + 详情 `company_profile` | 没 logo 用首字母 tile（已有 `j.i`） |
| 2 关键事实条 | 薪资（本岗/参考区间）、经验、截止日期、赞助、发布时长 | `salary_range`、`valid_through`、`sponsorship`、`posted_at`；参考区间用 `salary_benchmark` | **不猜**：无薪资显示「未公开 + 同职能参考 $110K–170K（4,812 份）」；无截止显示「未标注截止」；赞助用三态（明示/历史线索/未知），不写成「支持」 |
| 3 操作区 | 收藏、投递（`/api/jobs/{id}/open` 或站内网申）、ATS 优化、AI Mock、AI 匹配分 | 见 §2.3 | 未登录时置灰并提示登录（接口 401） |
| 4 JD | 概述 / 职责 / 要求（`requirements_structured` 分段）/ 加分项 | `description`、`requirements`、`requirements_structured` | 正文为空显示「官网未提供正文，点官网查看」+ 官网按钮 |
| 5 公司块 | 一句话简介、行业、规模、总部、同公司其他在招 | `company_profile`、`relatedJobs` | `profile_status=missing` 时整块隐藏 |
| 6 相似岗位 | 同方向/同地区/同级别 3–6 条 | **新接口**（§2.5） | 不足 3 条时只显示同公司，或整块隐藏 |

**字段来源红线**：所有业务字段只从详情接口取，不从 `JOBS` 卡片推断；`valid_through`/`salary_range` 必须过 `isVerifiedField` 门禁（服务端已做，前端不要再「补全」）。

### 2.2 相似岗位：必须新做

现状只有同公司（`job-detail-seed.ts:54`）。建议：

```
GET /api/jobs/{id}/similar?limit=6
→ { jobId, reasons: { type: 'same_direction' | 'same_country' | 'same_company' | 'same_level' }[], jobs: CardV2[] }
```

检索口径（按顺序取，去重，排除自身与已关闭）：
1. 同 `job_function` + 同 `country_code` + 同 `employment_kind`，按 `posted_at` 倒序；
2. 不足则放宽到同 `job_function` + 同 `continent`；
3. 再不足则同公司其它岗位（现有逻辑）。
每条返回 `reasons`，前端把理由显示成小标签（「同方向」「同地区」），避免「推荐了但不知道为什么」。

性能：单条 SQL（`limit 6`）+ `card_v2` 组装，禁止再查 `description`；复用 `buildJobCardV2`（`src/lib/job-card-v2.ts:589` 的 `detailHref`）。

### 2.3 操作区

| 操作 | 调用 | 说明 |
| --- | --- | --- |
| 收藏 | `POST/DELETE /api/favorites`（body `{ job_id }`） | 新前端已有 `LXR.savedKeys`/`favoriteIds`（`bridge.js:266-281`），**用 id 同步，不要另建一套** |
| 投递 | `GET /api/jobs/{id}/open`（新窗口，302）或站内 `POST /api/applications` | 前者会做链接健康校验（已确认下架返回 410，`open/route.ts:96`），**优先用它**；站内网申只在有扩展时提供 |
| ATS 优化 | 跳 `#ats` + 该岗入队 | 新前端 ATS 需要 `resumeId/jobId/targetCompany/targetPosition/targetRegion`（`app.js:1665-1670`），详情页正好都有；**注意现在传的 `targetRegion` 是 `regionCode()` 出的 2 位码**（`bridge.js:174-181`），只有 `us`/`uk`/`ca` 这类与 `RegionKey` 同名的值能解析（`src/lib/region-dna.ts` 的 `resolveRegionKey`），`gb`/`in` 等会落空 → 详情页改传接口返回的原始 `region` 字符串 |
| AI Mock | 跳 `#mock` + 入队 | `openRunner` 依赖 `findJob(key)`（`app.js:2030`），深链进入时 JOBS 里可能没有这条 → 入队前先 `LXR.ensureJob(id)`（新增）把详情卡插回 JOBS |
| AI 匹配分 | `GET /api/ai/match?jobId=&resumeId=` | 与选岗同一口径；无简历/未确认画像时显示「上传简历后给出匹配度」+ 跳简历页，**不要显示本地公式分** |

### 2.4 截止日期与投递状态

- 截止：`getJobDeadlineRemaining` → `>7 天` 只显示日期；`≤7 天` 红色 + 「剩 N 天」；过期/无证据不显示（服务端已置 null，`[id]/route.ts:266-267`）。
- 投递状态：`GET /api/applications` 一次拉全量（`job-detail-view.tsx:347`），在详情里找 `job_id`。**这条路由没有分页参数**，量大后是 O(n) 负载 —— P1 再加 `?jobId=` 过滤。
- 收藏状态：同样来自全量 `/api/favorites`；新前端已有集合，直接读内存。

### 2.5 接口：复用 / 改造 / 新增

| 动作 | 接口 | 具体改动 | 为什么 |
| --- | --- | --- | --- |
| **改造** | `GET /api/jobs/{id}` | ① `select('*')` → 显式白名单（去掉 `ai_match_search`、`requirements_structured` 原文以外的重型列），目标 <8 KB；② **GET 不再写库**：把 `[id]/route.ts:137-238` 的链接检查搬到 `POST /api/jobs/{id}/verify`（或加 `?verify=1` 显式开关），GET 只读 `job_sync_records` 的既有结论；③ 加 `Cache-Control: private, max-age=60, stale-while-revalidate=300`；④ `refreshLogoCache()`（`[id]/route.ts:242-244`）从请求路径移除，改为后台定时/按公司单查；⑤ `salary_benchmark` 仅在 `?with=benchmark` 时查 | 实测 1.07–4.08s / 20 KB，且 GET 会改状态；独立站首屏不能等这个 |
| **新增** | `GET /api/jobs/{id}/similar` | 见 §2.2 | 现在没有 |
| **新增** | `GET /api/jobs/{id}/status` | 一次返回 `{ favorite, applied, closed }`（合并三次全量拉取） | 详情页现在要打 3 个接口拿状态 |
| **复用** | `loadJobDetailSeed` 里的**字段门禁 + logo + 公司档案**（`src/lib/job-detail-seed.ts:134-152`） | 抽成 `buildJobDetailPayload(jobRow)`，供 `/api/jobs/{id}` 与新前端共用 | 避免两套门禁打架（该文件 :11-13 的注释已经在警告这件事） |
| **修复** | `GET /api/jobs/filters` | 或新前端直接换 `GET /api/jobs/facets`（现在可用） | 现在 500 |
| **修复** | `GET /api/jobs` | 让 `parseJobFilters` 的 `q`/`sponsor`/`sort`/`page` 真正生效（`route.ts:373-379`） | 现在静默忽略，文档契约与实现不一致 |
| **修复** | `GET /api/jobs/companies` | 增加 `limit`/`search` 参数（现在无参可用，3 条也返回 197 KB 全量） | 公司选择器/公司页会炸 |

### 2.6 空态 / 错误态 / 骨架

| 态 | 表现 | 验收 |
| --- | --- | --- |
| 骨架 | 头部 3 行灰块 + 事实条 4 个胶囊 + 正文 6 行，**不整页转圈** | 首帧 100ms 内出现；详情 800ms 内出骨架 |
| 错误 | 抽屉内错误块：「岗位暂时打不开」+ 重试 + 去官网；不关闭抽屉、不清空列表 | 断网/500/410 三种都有对应文案（410 单独说「已下架」，不提供投递） |
| 空态 | JD 为空：正文位换成「官网未提供正文」+ 官网按钮；相似岗位为空：整块隐藏 | 不留空白块 |
| 关闭 | Escape / 点遮罩 / 返回按钮都能关；关闭后焦点回原卡片 | 键盘可完成全流程 |

### 2.7 移动端

- <1024px 用**全屏 sheet**：顶部固定 header（logo/职位/关闭）+ 底部固定操作条（收藏 / 投递 / 更多）。
- 正文单列、字号 ≥14px、JD 段落 `line-height:1.7`；技能标签横向滚动不换行。
- 抽屉内容区独立滚动，body 锁滚（复用 `app.js:528-541` 的 `document.body.style.overflow`）。
- 目标：360 / 390 / 430 宽无横向溢出，操作按钮不遮挡 JD 最后一行。

---

## 3. AI 选岗方案

### 3.1 产品流程（新前端 `#match` 视图）

```
① 选简历（默认取 active resume；未确认画像 → 明确提示去确认）
   ↓
② 筛选条件（地区 / 方向 / 岗位类型 / 赞助），默认值从画像推（复用 defaultMatchFilters）
   ↓
③ 点「开始匹配」→ **批量匹配**（服务端一次给一批候选：默认 8 条分数+解释，P1 支持勾选岗位走 shortlist 最多 24 条）
   → SSE 三段进度（检索 → 排序 → 逐条解释）+ 首批结果早出
   ↓
④ 结果卡：分数 + 决策标签 + 一句理由 + 证据/缺口 + 截止/赞助 + 六维拆解（可折叠）
   ↓
⑤ 单卡操作：收藏 / 加入 ATS 队列 / 看详情（打开详情抽屉）/ 反馈（感兴趣·不感兴趣·不准确）
```

关键差异（相对旧站）：
1. 旧站结果卡只有分数和理由，**拆解不可见**；新站默认折叠「为什么是 73 分」，展开给六维条 + 字段可信度徽标。
2. 结果卡直接嵌详情抽屉（同一份 UI），点岗位名不再跳页面。
3. 反馈（`interested/not_interested/inaccurate`）在旧站已有接口（`/api/ai/match/feedback`，`page.tsx:1220`），新站接上后能进 `ai_match_feedback` 影响下次排序（`applyMatchFeedbackPreferences`，`route.ts:31`）。

### 3.2 需要的 API 改造

| 改动 | 内容 | 现状证据 |
| --- | --- | --- |
| **批量入参** | `POST /api/ai/match` 接受 `jobIds: number[]`（≤24），透传给 `requestedJobIds`；shortlist 时跳过全库检索，直接按 id 取 + 评分 + 解释 | `route.ts:573` 写死 `[]`；下游 :713-733 已实现 |
| **报告条数** | `reportLimit?: number`（默认 8，上限 24），让「批量」真的能出 24 条；解释仍只对前 N 条做（或按需懒生成） | `MATCH_EXPLAIN_LIMIT = MATCH_REPORT_LIMIT = 8`（:89 / `ai-match-teaser.ts:6`） |
| **筛选键** | 请求里带上 `filtersKey`（`regions / directions / jobTypes / sponsorship` 的稳定串），落库到 run row，恢复时直接命中，不再靠 `sameMatchRunFilters` 逐字段比 | `ai-match-session.ts` 已有 `filters` JSON，但没有单一 key |
| **解释懒加载** | 新接口 `POST /api/ai/match/explain`（`jobIds`），结果卡先出分数、理由点开再请求 | 现在必须等 8 条解释全回（2 批 × 4 条）才算完成 |
| **历史报告** | `GET /api/ai/match?resumeId=&history=1` 返回最近 N 次 run 摘要（时间/筛选/命中数） | 现在只能「同筛选 24h 内自动恢复」，用户看不到历史 |
| **输出 schema** | 每条结果补 `score_version`（权重/基线版本）与 `explain_status: 'ready' \| 'pending' \| 'failed'`；`score_breakdown` 之外再加 `breakdown_labels`（六维中文名），前端不再自己维护文案 | `ai-match-contract.ts:29-43` 现在没有版本号与解释状态，卡片只能靠 `match_reason` 是否为空猜 |
| **字段白名单** | 结果里的 job 元数据沿用 `JOB_MATCH_METADATA_FIELDS`（`route.ts:154`），不要顺手加 `description` | 现在已经在控制，别被新前端带坏 |

**不要做的事**：不要新写评分算法、不要在前端加权重滑块、不要让模型输出分数（`route.ts:362` 的约束必须保留）。

### 3.3 评分口径建议（可解释、可比较）

**唯一分数源**：`/api/ai/match` 的 `match_score`（`finalizeMatch`）。新前端**删除** `matchOf`（`app.js:553-578`），列表卡片要显示匹配度就调用同一接口（可批量、可缓存）。

规则：

1. **可比范围**：同一 `resume_id + resume_profile_version + filters` 内的岗位可以横向比较；换简历/改画像必须重算（缓存键已含版本，`route.ts:642`）。UI 上画像是「李同学 v3」这种版本号，别让用户以为分数是永久的。
2. **打分顺序**：硬资格先判（`eligibility`：地点/经验/赞助/截止），不合格直接 `blocked` 且封顶 39，不做「高分但不可投」。
3. **六维权重固定**（ats .10 / keywords .20 / experience .20 / evidence .10 / region .15 / profile_fit .25），UI 只展示不提供调节；如未来要调权重，必须升 `score_version` 并全量重算。
4. **缺字段不惩罚总分，但必须标记**：`field_quality`（verified/derived/pending_recheck/missing）已有的五维直接显示徽标；缺薪资/缺截止只在解释里说明，不能因为「没写薪资」就判低分（现在的基线没有这么做，保持）。
5. **分档文案与分数一致**：≥75 且 eligible → 「现在就能投」；55–74 → 「先补一项再投」；<55 或 blocked → 「暂不建议投」；`recommendation_type` 已由服务端算（`ai-match-scoring.ts:236-242`），前端不要自己再判一遍。
6. **解释与分数解耦**：理由由模型写、分数由服务端算；模型输出经 `parseMatchExplanations` 校验，`job_id` 不在批次内的直接丢弃（`ai-match-contract.ts:130-160`）。
7. **可信度可见**：`confidence`（20–100，按字段验证数算，`ai-match-scoring.ts:230`）用「高/中/低」三档展示，低可信时在卡片上明说「岗位字段不全，建议核对官网」。

### 3.4 失败与限流

| 场景 | 服务端行为 | 新前端要做的 |
| --- | --- | --- |
| 未登录 | 401 `AUTH_REQUIRED` | `ssePost` 已处理（`bridge.js:509-512`）→ 跳 `/login?next=` |
| 无简历/画像未确认 | 404 / 409 | 前置拦截：选简历下拉为空时直接展示「先上传并确认画像」，不要点了才报错 |
| 积分不足 | 402（`creditResponse`） | 显示余额 + 「去充值」，不要 toast 一闪 |
| 预览过频 | 429 + `Retry-After`（20 次/60 分钟） | 按 `Retry-After` 禁用按钮并倒计时 |
| 超时 | 504（`maxDuration=120`） | 保留已到的 partial 结果，提供「重试」；不自动重试 |
| 部分批次失败 | `partial: true` + `failed_batch_count` | 卡片显示「N 条未生成解释，可重试解释」，不要整页报错 |
| 检索降级 | `retrieval_degraded` | 顶部黄条「候选范围缩小」，避免用户以为没岗位 |
| 用户取消 | — | `AbortController` 中断并保留已出结果（旧站 `page.tsx:974-982` 就是这么做的） |

限流补充建议：主匹配目前只有积分扣费，没有频控；加 `consumeAuthRateLimit('ai-match:'+user, 10, 60, 60)`，并按「同用户+同简历版本+同筛选」做 60s 幂等（roadmap 第二阶段也提了）。

---

## 4. 分阶段任务

> 每个任务卡都必须能独立回滚。**P0 只依赖现有接口**（除了一处字段白名单可延后），P1 才动后端。

### P0 最小可用（建议 12-08 ~ 12-14，3–5 天）

| 任务 | 文件级改动点 | 验收 | 回滚 |
| --- | --- | --- | --- |
| **DET-01 详情抽屉壳** | `workspace-app/index.html`（新增 `<div class="mask" id="jobMask">` + `<article class="dlg jobdlg" id="jobDlg">`，照 `#delMask` 的结构）；`workspace-app/app.js`（新增 `openJob(id)`/`closeJob()`，复用 `#fdrawer` 的 `aria-modal`/Escape/锁滚动）；`workspace-app/style.css`（`.jobdlg` 宽 720px、移动端全屏） | 点卡片任意非按钮区域打开抽屉；Escape/遮罩关闭；360/390/1440 无横向溢出；键盘 Tab 可达关闭按钮 | 删三处新增块 + `git revert` 单提交 |
| **DET-02 卡片可点 + id 映射** | `app.js:638` 的 `<div class="job">` 加 `data-open="<id>"`（`bridge.js:262` 已有 `j.url`，优先从 `LXR.idByKey` 取 id）；`:4121` 附近事件委托加 `var open = e.target.closest('[data-open]')` | 点击卡片标题/空白打开详情；点收藏/ATS/Mock 不误触；55 万条里随便抽 10 条都能打开（id 非空） | 去掉 `data-open` 与分支 |
| **DET-03 详情数据与渲染** | `workspace-app/bridge.js` 新增 `jobDetail(id)`（`api('/api/jobs/'+id)`，复用 `mapJob` 的卡片字段 + 补 `description/requirements/valid_through/salary_range/sponsorship/company_profile`）；`app.js` 渲染六层信息（§2.1） | 标题/公司/地点/薪资/截止/JD 与接口一致；缺字段显示「未公开/未标注」而不是空白或 0；无 `salary_range` 时显示 `salary_benchmark` 并注明「参考区间」 | 删除 `jobDetail` 与渲染函数 |
| **DET-04 三态** | `app.js`：骨架 `jobSkeleton()`、错误块 + 重试、空态 | 断网时抽屉内出错误块且可重试；首帧 800ms 内出骨架；410 显示「已下架」且隐藏投递 | 回退渲染分支 |
| **DET-05 操作区** | `app.js`：收藏（复用 `isSaved`/`applyFav`）、投递（`window.open('/api/jobs/'+id+'/open')`）、ATS/Mock（跳 `#ats`/`#mock` + `addQueue`）、「匹配度」（`GET /api/ai/match?jobId=&resumeId=`） | 收藏后列表爱心同步；ATS/Mock 入队后徽标 +1；无简历时匹配位显示引导而不是分数 | 分别回退四个 handler |
| **MATCH-01 选岗视图骨架** | `index.html`（`<a class="nv" data-go="match">` + `<section class="view" id="v-match">`）；`app.js:3152` `go()` 加 `if(v==='match') renderMatch()`；`:4659` hash 恢复天然支持 | 导航出现「AI 选岗」，`#match` 可直达；切视图不报错 | 删导航项与 section |
| **MATCH-02 匹配跑通** | `bridge.js` 新增 `matchJobs(payload, onEvent, opts)` = `ssePost('/api/ai/match', payload, onEvent)`（`ssePost` 已在 :497）；`app.js` `startMatch()` 组装 `{resumeId, regions, directions, jobTypes, sponsorship, locale, stream:true}` | 有已确认简历的用户能拿到卡；进度分三段；中途取消不残留 loading | 删 `startMatch` 调用 |
| **MATCH-03 结果卡** | `app.js` `matchCardHTML(r)`：分数/决策标签/理由/证据≤3/缺口≤3/地区·赞助·截止/折叠六维 | 卡内字段与接口一致；`recommendation_type` 三档文案正确；`blocked` 不显示成「可投」 | 回退渲染函数 |
| **MATCH-04 分数统一** | `app.js` 删除 `matchOf`（:553-578）与卡片环（:623-636）；同步处理 5 个调用点：排序加权 `:344-345`、卡片 `:591`、空画像回退 `:835`、默认排序 `:3946` / `:4643`（改成 `new`，等 P1 批量接口回来再恢复 `match` 排序） | 列表不再出现本地公式分；`匹配度优先` 在无批量分数时自动切 `最新发布` 并在菜单里置灰（不静默失效） | `git revert`（单独提交） |

**P0 完成定义**：新前端能从列表打开任意岗位详情、能跑一次真实的 AI 选岗并收藏岗位；页面里**没有任何本地编造的分数**。

### P1 质量优化（建议 12-15 ~ 12-28）

| 任务 | 文件级改动点 | 验收 | 回滚 |
| --- | --- | --- | --- |
| **API-01 详情接口瘦身** | `src/app/api/jobs/[id]/route.ts:122` 换显式列（复用 `DETAIL_COLUMNS`，`src/app/api/jobs/route.ts:38`）；`select` 去掉 `ai_match_search`；响应加 `Cache-Control: private, max-age=60` | 同一条详情响应 <8 KB；P50 从 1.1–3.1s 降到 <600ms（本机口径） | 还原 select 与响应头 |
| **API-02 GET 去写副作用** | `[id]/route.ts:137-238` 抽到 `POST /api/jobs/[id]/verify`；GET 只读 `job_sync_records` | GET 不再产生 `UPDATE`（用 Supabase 日志或 `updated_at` 核对）；下架判定仍能在 verify/详情入口触发 | 保留旧分支的开关环境变量 |
| **API-03 相似岗位** | 新增 `src/app/api/jobs/[id]/similar/route.ts`（复用 `buildJobCardV2`） | 6 条内必有结果；`reasons` 正确；不返回已关闭岗位 | 删除文件 |
| **API-04 状态合并** | 新增 `GET /api/jobs/[id]/status`（favorite/applied/closed 一次返回） | 详情页网络请求从 4 个降到 2 个（详情 + 状态） | 删除文件 |
| **API-05 canonical 参数** | `src/app/api/jobs/route.ts:373-379` 让 `q`/`sponsor`/`sort`/`page` 生效，或明确废弃并在文档里改口 | `?q=engineer` 与 `?search=engineer` 同结果；`?sponsor=yes` 返回 ≈4,870 | 还原查询条件 |
| **MATCH-05 批量** | `route.ts:573` 改 `parseJobIdList(body?.jobIds, 24)`；`app.js` 加「勾选多个岗位 → 一起匹配」 | 传 10 个 jobId 返回 10 条且含不可投原因；不传时行为不变 | 还原 `requestedJobIds` |
| **MATCH-06 懒解释** | 新增 `POST /api/ai/match/explain`；`app.js` 卡片先渲染分数、理由异步补 | 首批 8 条分数 <3s 出；解释逐条到达 | 删除接口与调用 |
| **MATCH-07 反馈闭环** | `bridge.js` `matchFeedback`（`POST /api/ai/match/feedback`）；`app.js` 三按钮 | 反馈后本次刷新排序变化与 `feedback_excluded_count` 一致 | 隐藏按钮 |
| **DET-06 截止/信誉徽标** | `app.js` 详情：≤7 天红色倒计时；`field_quality` 徽标（verified/derived/missing） | 过期岗位不显示倒计时；missing 字段不显示成 verified | 回退渲染 |
| **DET-07 移动端 sheet** | `style.css` + `app.js` 断点切换 | 360/390/430 全屏、底部操作条不遮正文 | 回退断点样式 |

### P2 体验（建议 01-05 ~ 01-18，不与 W1b 冲突）

| 任务 | 改动点 | 验收 |
| --- | --- | --- |
| **UX-01 详情预取** | 卡片 hover/focus 300ms 后预取详情（`bridge.js` 加 30s LRU） | 有预取时打开 <150ms |
| **UX-02 历史报告** | `GET /api/ai/match?history=1` + `#match` 侧栏列表 | 能看到最近 5 次 run，点开一键恢复 |
| **UX-03 分享/SEO** | 独立站决定：要么详情加 `?job=` 深链 + OG 元信息（服务端渲染小页），要么把 SEO 留在 Next 站 | 深链可分享且打开同一岗位 |
| **PERF-01 列表瘦身** | `/api/jobs` 在 `summary=1` 时去掉 `description`（或截到 120 字） | 100 条首屏从 494 KB 降到 <200 KB，首屏 <2s |
| **UX-04 空态与引导** | 无简历/无画像/无匹配结果三种引导页 | 每种都有明确下一步按钮 |

---

## 5. 风险与需要拍板的点

1. **独立站的详情要不要 SEO？** 现在 JSON-LD 只在 Next 的 `/jobs/[id]`（`src/app/jobs/[id]/page.tsx:75`）。独立站若只做抽屉，等于放弃详情页的 SEO 收录。→ 需要拍板：**(A) 接受（推荐，先保体验）** / (B) 独立站加一个服务端渲染的 `/job/{slug}` 最小页。
2. **`/api/jobs` 是否对匿名开放？** 现在生产未登录 401（`src/lib/job-access.ts`），而 W3 DoD 要求「未登录可看 20 条」（`docs/MASTER-PLAN.md:192`）。详情抽屉的「未登录」体验取决于这个决定。→ 需要拍板：匿名 20 条 + 详情只读，还是维持登录墙。
3. **GET 写库的改造窗口**：`GET /api/jobs/[id]` 会在请求里更新岗位状态甚至下架（:228-237）。这是**正确性 vs 性能**的取舍，改动会触碰链接健康逻辑（`job-link-health`）。→ 需要拍板：是否允许 P1 拆成 `POST /verify`（推荐），还是先只加缓存不拆。
4. **AI 选岗的「批量」上限**：现在报告 8 条、候选 24 条（`route.ts:88-95`）。用户要的「批量」如果是「一次筛完给我 50 个」，等于改报告上限 + 解释策略（成本线性上升：每 4 条一次模型调用）。→ 需要拍板：**24 条分数 + 仅前 8 条解释（推荐）**，还是 50 条全解释（成本约 13 次模型调用/次）。
5. **评分是否允许用户看见权重**：六维权重写死在 `ai-match-scoring.ts:220-227`。展示拆解会让用户质疑「为什么 ATS 只有 70」，但不展示又显得像黑箱。→ 需要拍板：**展示拆解 + 「计算口径」说明页（推荐）**，或只给总分与理由。

---

## 附：本次调研覆盖的模块与未覆盖项

**已覆盖（读过源码）**：`src/app/jobs/page.tsx`、`src/app/jobs/[id]/{page,job-detail-view}.tsx`、`src/app/api/jobs/{route,[id]/route,[id]/open/route,filters/route,stats/route,facets/route}.ts`、`src/lib/{job-detail-seed,job-card-v2,job-filter-params,job-access,region-dna,resume-access}.ts`、`src/app/ai-match/page.tsx`、`src/app/api/ai/match/route.ts`、`src/lib/{ai-match-scoring,ai-match-features,ai-match-contract,ai-match-filters,ai-match-teaser,ai-usage,credits}.ts`、`workspace-app/{app.js,bridge.js,index.html,config.js}`、`docs/MASTER-PLAN.md`、`docs/new-frontend-port-plan.md`、`docs/{ai-match-scale-roadmap,jobs-roadmap}-2026-11-30.md`。

**未覆盖（明确不做）**：`/api/ai/match` 的写路径没有实跑（需要登录 + 已确认简历，且是计费写操作）；生产环境的 P95 未测（只测了本机 dev）；`AutoApplyAssistant` 的浏览器扩展链路未展开；`workspace-app` 页面未做视觉走查（迁移中 `/workspace/` 404）。
