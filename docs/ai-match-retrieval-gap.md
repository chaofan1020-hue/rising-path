# AI 选岗召回缺口根因诊断（R-0.5）

> 任务：R-0 的收尾诊断。**只读调查**，未改任何代码、迁移、fixture 或数据库。
> 范围：P1（美国应届 SDE）与 P5（美国市场营销 1–3 年）的 gold 为什么只有 13–17% 进入 240 条候选池。
> 结论一句话：**主因是检索机制（A 类），不是供给（C 类）；P1 同时存在严重的 gold 口径问题（B 类），但把 B 全部剔除后，有效 gold 仍只有 ~17% 进池，缺口的 83% 依然在检索层。**

## 0. 结论先行

| 问题 | 证据 | 判断 |
| --- | --- | --- |
| gold 为什么没进池 | 两个画像合计 60 条 gold，未进池 51 条：A 23、B 28（另有 4 条 B 反而进了池）、C 0 | A 是机械主因，B 是 P1 的标注主因 |
| 剔除 B 后还剩多少缺口 | P1 有效 gold 6 条，进池 1 条；P5 有效 gold 22 条，进池 4 条 | 有效 gold 进池率 17.9%（5/28），几乎全部由 A 解释 |
| 该先修哪一层 | 修 A 后：P5 可召回 29/30、P1 可召回 10/30（240 窗）或 24/30（1200 窗）；修 B 只是把分母改对 | **先修召回（R-1）**；标注 v2 必须同步做，但不是前置依赖 |
| A 到底卡在哪 | 三处，全部在 RPC/函数层：①每市场「最新 1200 条、不分方向」的时间窗；② scope 函数是 0160 之前的旧版；③ 240 名额由 recency + 关键词分决定 | 见 §4、§5 |
| C 有多少 | 0 条。库里 US SDE 26,870 条、US MKT 1,273 条，缺口不是「没有岗位」 | 真正稀缺的是「窗口内的岗位」（SDE 68 条 / MKT 8 条），那是 A 造成的 |

## 1. 方法与证据来源

- 连接：`.env.production.local` → `https://weqvdtdjdzmqflhwobec.supabase.co` 的 Postgres（只 `select` / `pg_get_functiondef` / 调只读 RPC），没有执行任何写操作、DDL 或事务提交。
- **现役函数就是 `supabase/migrations/0139_ai_match_retrieval_bounded.sql` 的原文**（逐字比对一致），查 `public.jobs`；本库没有 `jobs_v3`，`0160` / `0167` 之后的空间迁移未应用。
- 用同一条 SQL 复刻了 RPC 的「1200 条窗口 + 240 条排序」，返回 ID 与线上 RPC **240/240 完全一致**，与 `snapshot.json` 也 **240/240 完全一致** ⇒ 本诊断与 R-0 基线用的是同一份候选池，不是另一套口径。
- 库现状（2026-12-14 采样）：

| 指标 | 数值 |
| --- | --- |
| `jobs` 总行数 | 230,550 |
| `is_active = true` | **114,086** |
| US scope 活跃 | 73,824 |
| scope 为 NULL 的活跃岗 | 26,209 |
| 全库最新 `created_at` | **2026-11-23T07:19:17Z** |

> ⚠️ 两处与 R-0 文档不一致，本文以实测为准：①R-0 写的「约 230,163 条活跃岗位」实际是**总行数**，活跃只有 114,086；②本库最新岗位停在 11-23，而今天是 12-14，即**这份目录已 21 天没有新岗入库**。若这是生产库，属于独立的数据运维问题（§9）。

## 2. 归因汇总表

**判定口径**（三类互斥，先判 B 再判 A，因为「标注就不该存在」的 gold 不该算检索的错）：

- **A 检索缺陷**：gold 语义成立（地区属于目标市场、职能属于目标方向），但因 RPC 的硬条件/结构漏掉。
- **B gold 口径过宽**：gold 本身不满足画像条件。分两档：
  - **B（确定）**：地区不是目标市场，或职能完全不在目标方向（采购、现场服务、技术支持、行政、医疗联络、销售赋能……）。
  - **B（边界）**：是工程岗但不是**软件**工程岗（电气 / RF / FPGA / 硅物理设计 / 系统工程师）。若评测口径认为「engineering 即可」，这一档可不算 B。
- **C 供给缺口**：库里没有这类岗位。

| 画像 | gold | 进池 | **A** | **B（确定）** | **B（边界）** | **C** | 有效 gold（A+已进池） | 有效 gold 进池率 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 美国应届 SDE | 30 | 5（16.7%） | **5** | **14** | **10** | **0** | 6 | **1/6 = 16.7%** |
| P5 美国市场 1–3 年 | 30 | 4（13.3%） | **18** | **8** | 0 | **0** | 22 | **4/22 = 18.2%** |
| 合计 | 60 | 9 | **23** | **22** | **10** | **0** | 28 | **5/28 = 17.9%** |

占比：P1 的 A 5/30（16.7%）、B 24/30（80.0%）、有效 gold 进池 1/6（230368 是 P1 唯一「有效且进池」的 gold，另外 4 条进池 gold 都属 B）；P5 的 A 18/30（60.0%）、B 8/30（26.7%）、进池 4/30（13.3%）。

> 口径澄清：A/B 两列是对该画像**全部 30 条** gold 的分类（含已在池内的）；「进池」列与 A/B 列有 4 条重叠（P1 的 230727 / 230514 / 230473 / 230419 属 B 却已进池，见 §3.3）。所以合计行的算术是 9 + 23 + 32 − 4 = 60。这 4 条不拉低 `retrieval_recall`，却污染 `Recall@24`。

**A 类按机制拆分**（这就是 R-1 要修的三处）：

| 机制 | P1 | P5 | 说明 |
| --- | --- | --- | --- |
| 时间窗（早于「该市场最新 1200 条」） | 3 | 17 | 窗口只覆盖 **2.4 天**（2026-11-20T22:23Z → 11-23T06:59Z） |
| scope 函数漏判/错判 | 1 | 1 | 229483（Menlo Park, CA → NULL）、224980（Cambridge, MA → `uk`） |
| 窗口内但被 240 名额挤出 | 1 | 0 | 230037（SDE 排序第 274，关键词分 0） |
| 合计 | **5** | **18** | |

**P1 与 P5 的缺口性质不同，这点决定 R-1 的顺序：**

- P5 的 gold 基本是干净的（8 条 B），18 条有效 gold 未进池全部是 A ⇒ **只要修召回，P5 立刻从 13.3% 涨到 ~97%**。
- P1 的 gold 有 80% 不成立（24 条 B），所以 R-0 的 16.7% 看着像「检索失败」，其实分母里八成是硬件/现场/支持岗。但**把 B 全剔掉后，剩下的 6 条有效 gold 只有 1 条进池**，缺口依然在检索层 ⇒ 「先修召回」这个结论不依赖标注口径怎么裁决。

## 3. 逐条明细表

> 「是否进池」= 是否出现在 R-0 的 240 条 `snapshot.json` 候选池里（与线上 RPC 一致）。
> 「卡在哪一关」= 最关键的那一道；recency #N 表示按 `created_at` 全市场倒序的名次。
> 60 条全部列出；C 类为 0，没有 C 清单。

### 3.1 P1 · 美国应届 SDE（30 条）

| # | job_id | 标题 | 公司 | region | 创建日 | 是否进池 | 卡在哪一关 | 归因 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 224046 | Systems / Software Engineer I Graduate | Hewlett Packard Enterprise | Sunnyvale, California, United States o | 2026-11-19 | — | recency #3679 > 1200 | A |
| 2 | 224259 | Software Development Quality Engineer I | Abbott | United States - California - Sylmar | 2026-11-19 | — | recency #3512 > 1200 | A |
| 3 | 225006 | DSP Applications Software Engineer | Qualcomm | Austin, Texas, United States of Americ | 2026-11-20 | — | recency #3053 > 1200 | A |
| 4 | 229483 | Software Engineer, Product | Meta | Menlo Park, CA | 2026-11-20 | — | scope=null（应 us） | A |
| 5 | 230037 | Security Operations Engineer II, Detection and Response | Microsoft | United States, Multiple Locations, Mul | 2026-11-21 | — | window rank 274 > 240 | A |
| 6 | 224848 | Software Engingeering Support Analyst II | Hewlett Packard Enterprise | Quincy, Washington, United States of A | 2026-11-20 | — | role family=engineering | B（确定） |
| 7 | 225608 | RF Operation Analyst / Test Engineer | Northrop Grumman | United States-Virginia-Stafford | 2026-11-20 | — | role family=engineering | B（确定） |
| 8 | 225883 | Praktikum in der Entwicklung einer KI-basierten Wettbewerbsdat | Bosch | Ulm, BW, de | 2026-11-20 | — | region → scope=null | B（确定） |
| 9 | 226016 | 2027 Applied Research Associate - Summer Associate | JPMorgan Chase | New York, NY, United States | 2026-11-20 | — | role family=engineering | B（确定） |
| 10 | 229411 | Field Service Engineer I | Hitachi | Mount Pleasant, Pennsylvania, United S | 2026-11-20 | — | role family=engineering | B（确定） |
| 11 | 229694 | Future Opportunities \| Medical Science Liaison \| Join Our Ta | AbbVie | Québec City, QC, ca | 2026-11-20 | — | role family=engineering | B（确定） |
| 12 | 229711 | Future Opportunities \| Medical Science Liaison \| Join Our Ta | AbbVie | Montreal, QC, ca | 2026-11-20 | — | region → scope=canada | B（确定） |
| 13 | 229702 | Futures Opportunités \| Conseiller en liaison médico-scientifi | AbbVie | Montreal, QC, ca | 2026-11-20 | — | region → scope=canada | B（确定） |
| 14 | 229753 | Field Service Engineer I- Iowa City, IA | Abbott | United States - Iowa - Iowa City | 2026-11-20 | — | role family=engineering | B（确定） |
| 15 | 229925 | Engineering Operations Analyst | Qualcomm | San Diego, California, United States o | 2026-11-20 | — | role family=engineering | B（确定） |
| 16 | 230419 | WED - 2027 New Grad Field Engineer I (For Current & Recent HNT | HNTB | Los Angeles, CA (Figueroa Street) | 2026-11-21 | ✓ | role family=engineering | B（确定） |
| 17 | 230514 | Purchasing Operations Analyst, Infrastructure Services | Apple | Austin, United States of America | 2026-11-21 | ✓ | role family=engineering | B（确定） |
| 18 | 230608 | Critical Lift & Transport Engineer (Starship) | SpaceX | Starbase, TX | 2026-11-21 | — | role family=engineering | B（确定） |
| 19 | 230727 | Technical Support Engineer | Microsoft | United States, Texas, Las Colinas | 2026-11-22 | ✓ | role family=engineering | B（确定） |
| 20 | 224016 | RF Engineer - Entry Level | Motorola Solutions | Chicago, IL, More... | 2026-11-19 | — | role family=engineering | B（边界） |
| 21 | 224014 | RF Engineer - Entry Level | Motorola Solutions | Chicago, IL, More... | 2026-11-19 | — | role family=engineering | B（边界） |
| 22 | 225952 | RF Integration Systems Engineer, Early Career | Anduril Industries | Costa Mesa, California, United States | 2026-11-20 | — | role family=engineering | B（边界） |
| 23 | 225953 | Radar Systems Engineer, Early Career | Anduril Industries | Costa Mesa, California, United States | 2026-11-20 | — | role family=engineering | B（边界） |
| 24 | 225955 | Mission Systems Engineer, Early Career | Anduril Industries | Costa Mesa, California, United States | 2026-11-20 | — | role family=engineering | B（边界） |
| 25 | 226271 | FPGA/ Digital Design Engineer I - Onsite | RTX (Raytheon) | US-MA-MARLBOROUGH-MA1 ~ 1001 Boston Po | 2026-11-20 | — | role family=engineering | B（边界） |
| 26 | 229401 | Silicon Physical Design Engineer II | Microsoft | United States, California, Mountain Vi | 2026-11-20 | — | role family=engineering | B（边界） |
| 27 | 230473 | CPU Physical Design Engineer | Qualcomm | Austin, Texas, United States of Americ | 2026-11-21 | ✓ | role family=engineering | B（边界） |
| 28 | 230609 | Electrical Design Engineer (Starfall Avionics) | SpaceX | Hawthorne, CA | 2026-11-21 | — | role family=engineering | B（边界） |
| 29 | 230613 | New Graduate Engineer, Electrical (Starfall) | SpaceX | Hawthorne, CA | 2026-11-21 | — | role family=engineering | B（边界） |
| 30 | 230368 | Software Engineer I - CRM | Medtronic | Minneapolis, Minnesota, United States  | 2026-11-21 | ✓ | pool rank 64 | OK |

### 3.2 P5 · 美国市场营销 1–3 年（30 条）

| # | job_id | 标题 | 公司 | region | 创建日 | 是否进池 | 卡在哪一关 | 归因 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 210022 | Associate Marketing Manager, Bantam Books, Mystery/Thriller/Fi | Bertelsmann | New York, New York (NY), us | 2026-11-13 | — | recency #11805 > 1200 | A |
| 2 | 211587 | Content Producer, Social | True Anomaly | Denver, CO | 2026-11-14 | — | recency #10829 > 1200 | A |
| 3 | 212004 | Marketing Coordinator, Brand Partnerships | Harvey | New York | 2026-11-14 | — | recency #10646 > 1200 | A |
| 4 | 212334 | Revenue Marketing Manager | MongoDB | San Francisco | 2026-11-16 | — | recency #10521 > 1200 | A |
| 5 | 212982 | Global Commercial Marketing Manager, Demand Gen & ABM | Qualcomm | San Diego, California, United States o | 2026-11-16 | — | recency #10213 > 1200 | A |
| 6 | 213532 | Event Communications Producer | Apple | Cupertino, United States of America | 2026-11-16 | — | recency #9841 > 1200 | A |
| 7 | 215156 | Email Marketing Specialist, Woot! | Amazon | US, WA, Seattle | 2026-11-17 | — | recency #8928 > 1200 | A |
| 8 | 215256 | Specialist, Marketing Strategy | NBCUniversal | New York, NEW YORK, us | 2026-11-17 | — | recency #8891 > 1200 | A |
| 9 | 217989 | Global Associate Marketing Manager, Downstream – Complex Spine | Johnson & Johnson | Raynham, Massachusetts, United States  | 2026-11-19 | — | recency #6998 > 1200 | A |
| 10 | 217991 | Global Associate Marketing Manager, Downstream Spine – Biomate | Johnson & Johnson | Raynham, Massachusetts, United States  | 2026-11-19 | — | recency #6998 > 1200 | A |
| 11 | 219499 | Employee Communications Representative - Level 2 | Northrop Grumman | United States-Virginia-McLean | 2026-11-19 | — | recency #5905 > 1200 | A |
| 12 | 219640 | Marketing Specialist | Brunswick | New York Mills, MN | 2026-11-19 | — | recency #5799 > 1200 | A |
| 13 | 220472 | Client Marketing Manager | Visa | US - Atlanta, GA | 2026-11-19 | — | recency #5569 > 1200 | A |
| 14 | 220511 | Growth Marketing Manager | Visa | US - San Francisco, CA | 2026-11-19 | — | recency #5569 > 1200 | A |
| 15 | 221599 | Marketing Supervision Manager II | RBC | Minneapolis, Minnesota, United States  | 2026-11-19 | — | recency #5038 > 1200 | A |
| 16 | 224329 | Associate Brand Media Manager | JPMorgan Chase | New York, NY, United States | 2026-11-19 | — | recency #3455 > 1200 | A |
| 17 | 224572 | Lifecycle Marketing Specialist | Plaid | San Francisco HQ | 2026-11-20 | — | recency #3343 > 1200 | A |
| 18 | 224980 | US Marketing Specialist, Respiratory | Sanofi | Cambridge, MA | 2026-11-20 | — | scope=uk（应 us） | A |
| 19 | 212527 | Executive Assistant, Marketing | GitLab | Remote, Canada; Remote, United States | 2026-11-16 | — | role family=marketing | B（确定） |
| 20 | 213580 | Sales Engagement & Change Communications Analyst | Cisco | Atlanta, Georgia, United States of Ame | 2026-11-16 | — | role family=marketing | B（确定） |
| 21 | 220714 | Launch Communications IT Support Analyst II | Blue Origin | Greater Seattle Area | 2026-11-19 | — | role family=marketing | B（确定） |
| 22 | 223729 | Executive Assistant I, AWS Sales, Marketing, and Global Servic | Amazon | US, VA, Arlington | 2026-11-19 | — | role family=marketing | B（确定） |
| 23 | 226143 | Field Service Technician - Communications - South Miami, FL | Stryker | Miami, Florida | 2026-11-20 | — | role family=marketing | B（确定） |
| 24 | 226142 | Associate Field Service Technician - Communications - Miami, F | Stryker | Miami, Florida | 2026-11-20 | — | role family=marketing | B（确定） |
| 25 | 226140 | Associate Field Service Technician - Communications - Orlando, | Stryker | Orlando, Florida | 2026-11-20 | — | role family=marketing | B（确定） |
| 26 | 226973 | Brand Technical Specialist | IBM | Markham, CA | 2026-11-20 | — | region → scope=null | B（确定） |
| 27 | 229738 | Client Marketing Manager , Super Regional | Visa | US - Atlanta, GA | 2026-11-20 | ✓ | pool rank 7 | OK |
| 28 | 229762 | Workforce Development & Communications Coordinator | Abbott | United States > Austin : 8701 Bee Cave | 2026-11-20 | ✓ | pool rank 26 | OK |
| 29 | 229898 | Communications Associate | JPMorgan Chase | NY, United States; Washington, DC, Uni | 2026-11-20 | ✓ | pool rank 25 | OK |
| 30 | 230375 | Social Media Community Manager | NBCUniversal | Miami, Florida, us | 2026-11-21 | ✓ | pool rank 18 | OK |

### 3.3 B 类的 4 条「已进池」说明

230727（Technical Support Engineer）、230514（Purchasing Operations Analyst）、230473（CPU Physical Design Engineer）、230419（New Grad Field Engineer，土木方向）这 4 条**进了池**，所以不拉低 `retrieval_recall`；但它们把 `Recall@24` 的分子做成了「命中错误目标」，是 P1 的 Recall 数字不可信的另一半原因。

## 4. 现役 RPC 的硬条件清单（逐条）

函数 `public.search_ai_match_candidates_v7(p_terms, p_directions, p_region_scopes, p_limit)`，`STABLE SECURITY DEFINER`，线上定义 = `0139_ai_match_retrieval_bounded.sql`。API 侧调用在 `src/app/api/ai/match/route.ts:717`：

```ts
const { data, error } = await client.rpc('search_ai_match_candidates_v7', {
  p_terms: retrievalTerms,                 // buildMatchRetrievalTerms(...)，取 8 个
  p_directions: directions,                // 画像 execution.directions
  p_region_scopes: regionScopes,           // configuredRegionScopeKeys(regions)
  p_limit: MATCH_RETRIEVAL_LIMIT,          // 240
});
```

| # | 条件 | 写法 / 位置 | 性质 |
| --- | --- | --- | --- |
| 1 | 只取活跃岗 | `where jobs.is_active = true` | **硬过滤** |
| 2 | 地区 | `public.ai_match_region_scope(jobs.region::text) = sc.scope`，scope 由 `unnest(p_region_scopes)` 展开 | **硬过滤**；scope 只可能是 `us / canada / uk / australia / hong_kong / singapore`，**没有国内 scope**（P3 因此 `not_computable`） |
| 3 | 时间窗 | 每个 scope 一个 `LATERAL`：`order by created_at desc limit per_scope_limit`，`per_scope_limit = max(240, 1200/cardinality(scopes))` | **硬过滤（真正的召回瓶颈）**：单 scope 时 = 1200 条，多 scope 时按比例摊薄 |
| 4 | direction | **只做排序**：`case when direction = any(p_directions) then 0 else 1 end as direction_rank`，再 `order by direction_rank, score desc, created_at desc` | **不是 WHERE**（0139 明确把硬 direction 过滤去掉了，理由见该迁移第 16–18 行） |
| 5 | 关键词 | `p_terms` 只进 `ts_rank_cd(ai_match_search, websearch_to_tsquery(...))` 作为 `score` | **不是 WHERE**；只影响排序 |
| 6 | 池大小 | `pool_limit = max(240*5, 1200) = 1200`；`chosen` `limit 240` | 硬上限：240 |
| 7 | 职级 / 经验 / 校招 / 赞助 / direction / display_status / is_closed | **RPC 里一条都没有** | 这些全部在池之后由 `selectMatchCandidates` 处理（这就是 R-0 说「240 条里只有 15 条通过职级/经验硬条件」的那一层） |

**三条关键量化事实**（本库实测）：

1. **1200 条时间窗只有 2.4 天**：2026-11-20T22:23:26Z → 2026-11-23T06:59:25Z。
2. **窗口的方向构成失衡**：Finance 449、SDE 415、Data 85、PM 67、ML/AI 60、Consulting 44、**MKT 33**、Risk 29、Quant 9、Legal 6、IBD/S&T 3。
3. **240 条最终池的方向构成**：
   - P1：SDE 240 / 240（窗口里 SDE 有 415 条，够填满），其中 **125 条关键词分 = 0**，最小值 = 0，第 241 名的分也是 0 ⇒ 池的边界其实是「recency 在 0 分组里的截断」，不是关键词质量门槛。
   - P5：**MKT 33 + SDE 78 + Finance 57 + Data 27 + ML/AI 18 + PM 12 + Risk 7 + Consulting 3 + Quant 3 + IBD 2 = 240**，即 **86% 的候选池与画像职能无关**；226/240 关键词分 = 0。这是 P5 `noise_rate` 70.8% 的直接来源。

## 5. 三条 A 机制的证据与反事实

### 5.1 时间窗：主因，且「标注宇宙 > 召回宇宙」

- 候选池 = 每市场最新 1200 条**全方向**活跃岗。本库 US 有 73,824 条活跃岗，1200 条只占 1.6%。
- gold 的标注宇宙（`build-ai-match-eval-fixtures.ts` 的「方向增广样本」）= `direction in (SDE/MKT)` 按 `created_at` 倒序分页，P1 4×1000、P5 4×1000（实际只有 1,836 条 MKT），再按地区筛。P1 的样本跨 11-19 → 11-23，P5 跨 11-13 → 11-21；而 RPC 只回 11-20T22:23 之后。
- 这就是简报里问的第 4 点：**增广样本的「标注宇宙」本身就超出了 RPC 的召回范围**。它不是 bug 而是两个不同的取数逻辑：评测按 direction 分页拉取，RPC 按全方向 recency 开窗。结果是 gold 的可用率被时间窗直接决定。
- 反事实（把窗口换成「该方向最新 N 条」，其余不变）：

| 窗口 | P1 gold 进池 | P5 gold 进池 |
| --- | --- | --- |
| 现状：全方向最新 1200 → 240 | **5 / 30** | **4 / 30** |
| 全方向最新 240（纯 recency） | 6 / 30 | 0 / 30 |
| 全方向最新 1200 | 17 / 30 | 4 / 30 |
| **方向过滤后最新 240** | **10 / 30** | **29 / 30** |
| **方向过滤后最新 1200** | **24 / 30** | **30 / 30** |
| 方向过滤后最新 6000 | 30 / 30 | 30 / 30 |
| 方向过滤 + 1200 窗 + 关键词选 240 | 5 / 30 | 11 / 30 |

→ 只把「开窗的单位」从全市场换成「该方向」，P5 从 4 条到 29 条，P1 从 5 条到 10 条（240 窗）/ 24 条（1200 窗）。**这是单点改动里收益最大的一处。**

### 5.2 direction 只排序不过滤：P5 池子 86% 是噪声

- P5 的 `p_directions = ['MKT']`，但函数只在排序里给它 `direction_rank = 0`。窗口里只有 33 条 MKT，33 < 240，于是剩下 207 个名额被 SDE/Finance/Data 等方向按 recency 填满。
- 对 P5 来说，这 207 条**根本不可能与画像相关**，却占了候选池 86%，并且会进入 `scoreMatchFeatures` 与 Top24 竞争 ⇒ `noise_rate = 70.8%`。
- P5 的 33 条 MKT 全部进了池（33 < 240），所以 P5 的 gold 落选与「排序」无关，**只与「开窗」和「scope」有关**——这与明细表完全吻合（P5 的 A 类 17 条全是 recency、1 条是 scope）。

### 5.3 scope 函数是 0160 之前的旧版：13,415 条美国岗对 US 画像不可见

线上 `ai_match_region_scope` 的函数体 = `0160_job_region_scope_state_codes.sql` 回滚注释里的那份旧定义（只认国家名 + 固定城市白名单，没有州码、没有 `City, ST`）。

| 现象 | 实测 |
| --- | --- |
| 活跃岗里 `ai_match_region_scope` 为 NULL | 26,209 |
| 其中形如 `City, ST`（美国州码）的 | **13,415**（SDE 4,946、MKT 143） |
| 典型被漏掉的美国城市 | Hawthorne, CA 772 条、Bastrop, TX 531、Starbase, TX 473、Santa Clara,CA 456、Huntsville, AL 444、Space Coast, FL 441、Redmond, WA 412 |
| 被错判成 `uk` 的美国地址 | **62 条**（Cambridge, MA 42、Aberdeen, MD 4、Newcastle, WA 2、Southampton, NY 2、READING, PA 1） |

- gold 里的两个实例正好各占一类：229483 `Menlo Park, CA` → scope NULL；224980 `Cambridge, MA` → scope `uk`（被 UK 词表里的 `cambridge` 命中，早于任何美国判断）。
- 仓库里 `0160` 已经写好（州码、重音折叠、噪声容忍、非目标国家优先），**线上没应用**。这在 R-1 里是一条现成的迁移，而不是新开发。

## 6. gold 口径问题（B 类）的具体机制

1. **地区规则把国家码当美国州码**：`build-ai-match-eval-fixtures.ts` 的 `regionMatches` 用 `/,\s*(...|ca|de|...)\s*$/i` 认美国州；于是 `Montreal, QC, ca` / `Québec City, QC, ca`（加拿大）按末尾 `ca`=California 通过，`Ulm, BW, de`（德国）按 `de`=Delaware 通过，`Markham, CA`（加拿大安大略）同样通过。→ P1 4 条、P5 1 条。
2. **role family 由 `title + direction` 反推，direction 直接贡献命中**：`goldRoleFamily` 的 engineering 正则里有 `\bsde\b`，而每条 gold 的 `direction` 都是 `SDE`，所以只要标题没先命中 product/finance/data，**任何 SDE 标签岗位都自动算 engineering**。于是采购分析师、医疗科学联络、起重机运输、现场服务、技术支持全部成了「软件工程 gold」。
3. **职级规则放行实习**：P1 是 `careerStage=senior`（2026 毕业、按校招全职处理），但 226016 `2027 Applied Research Associate - Summer Associate`（`job_type=实习`）仍被判为 gold——因为 senior 分支只排除 `track=experienced`，不排除 internship。
4. **职级依赖脏字段**：P5 的 229738 / 220472 / 220511（Visa）JD 正文写 "5 or more years"，`experience_min_years` 却是 2，规则照字段判 1–3 年。这类条目表面合规，实际需要人工看 JD。
5. **边界 10 条**：SpaceX/Qualcomm/Anduril/RTX/Motorola 的电气、RF、FPGA、硅物理设计、雷达/任务系统工程师。它们确实是 engineering，但不是软件工程；是否算 B 取决于评测想测「工程岗」还是「软件岗」。

## 7. C 类（供给缺口）为什么是 0

| 画像 | 目录内供给 | 窗口内供给 |
| --- | --- | --- |
| P1 US SDE | 26,870（其中 entry-like 4,028，粗筛口径：`job_type=校招` 或标题含 new grad/graduate/entry/junior/Engineer I 或 `experience_min_years ≤ 1`） | **68** |
| P5 US MKT | 1,273（其中 `experience_min_years` 0.5–3 年 176） | **8**（窗口内 MKT 共 35） |

- 结论：**不是没有岗位，是岗位没落在 2.4 天的时间窗里**。所以 60 条 gold 里 C = 0。
- 真正属于 C 的现状只有 P3（国内产品：现役 RPC 没有国内 scope，gold=0、`not_computable`），本文按任务范围不计入。
- 但要注意一个「池内供给」的独立问题：R-0 记录 P1 的 240 条候选里只有 15 条通过职级/经验硬条件。那是 A 的连带结果（窗口里 SDE 只 415 条、entry-level 更少），不是库存缺失。

## 8. 结论与 R-1 建议

**R-1 先修召回。** 理由：A 在两种画像里都是有效 gold 的主要漏因（P1 5/6、P5 18/22），而且是三处可量化、可回滚的结构性改动；B 只影响 P1 的分母，修 B 不会让任何一条 gold 变得可召回。B 必须同步做（否则闸门仍不可信），但它不构成「先修标注再修召回」的顺序依赖。

按收益排序：

**P0 · 召回（都是后端/迁移改动，不需要改打分）**

1. **把开窗单位从「全市场」改成「该方向」**（最高杠杆）：`LATERAL` 里加 `and jobs.direction = any(direction_list)`，或恢复 0112/0113 的 direction 硬过滤。0139 之所以去掉它，是因为窄方向要扫 34k 行才凑够 LIMIT；正确解法是补一条 `(ai_match_region_scope(region), direction, created_at desc) where is_active` 的索引，让每个方向分支仍然 index-ordered，而不是把过滤删掉。
   预期：P5 进池 4→29/30、P1 5→10/30（240 窗）；窗口放宽到 1200 时 P1 5→24/30。
2. **应用 `0160` 并回填 region scope，同时修歧义城市**：13,415 条 `City, ST` 美国岗恢复可见（其中 4,946 SDE），62 条 `uk` 误判纠正。注意**必须和 1 一起上**：US 库存变大后，全方向 1200 窗覆盖的时间会更短（约 2.1 天），单独放宽 scope 反而降低覆盖。
3. **关键词分不再决定「是否进池」**：P1 池内 125/240 分=0，池边界实际上是 0 分组里的 recency 截断，等于用关键词覆盖率筛池。应改成「先 direction（可再加 job_type/职级）开窗 → 取池 → score 只做池内排序」。

**P1 · 标注（与上面并行，0.5–1 天）**

4. gold v2：role 只看 **title**（或把 direction 降为弱信号）；region 改「国家/州码优先 + 非美国城市黑名单（Markham/Montreal/Quebec/Ulm…）」，或 0160 上线后直接用 `region_market`；senior 画像剔除 internship。按本诊断，P1 的 30 条里只有 6 条成立，需要补采或标 `insufficient`；P5 剩 22 条。
5. 指标口径：`retrieval_recall` 拆成 scope / window / rank 三段输出，Recall@24 只在有效 gold 上计算——否则 P1 的「16.7%」无法区分是检索失败还是尺子坏了。

**放宽后的噪声影响**

- P5：direction 预过滤直接消掉 207/240 条跨方向岗位，`noise_rate` 预期显著下降；这是净改善，没有副作用。
- P1：池本来就是 240 条 SDE，只加 direction 不改池规模；**但如果把窗口放宽到 1200 却不加语义过滤，池里会出现更多硬件/现场岗（SDE 是脏标签）**，噪声会换一种形式出现。所以 P1 的池过滤应该同时用 title 词表或职级字段，而不只是 direction。
- scope 放宽：US 可见库存 +18%，若不配合开窗改造，会让「最新 1200 条」的时间跨度进一步缩短，覆盖恶化。

## 9. 不确定处（不猜）

1. **这份库已停更 21 天**（最新岗位 11-23，今天 12-14）。如果生产 feed 正常、只是这套部署停更，则窗口的实际时间跨度由入库速率决定，绝对条数会变；但「全方向 1200 条上限 + direction 不过滤 + scope 旧版」这三条结构性结论不随数据变化，本文的 A/B/C 归因框架可直接复用。若供数恢复，建议重跑 §5 的反事实表。
2. **R-0 提到 523,890 条 / 5,228 家来自另一套部署**。本诊断只覆盖 `.env.production.local` 这套（无 `jobs_v3`、无 0160 之后的空间迁移）。如果 R-1 的目标库是另一套，本文的**绝对条数**需要重跑；函数行为要先确认那套库部署的是 0139 还是 0167（0167 会多 `is_closed` / `display_status` 两个条件，并改查 `jobs_v3`）。
3. **B（边界）10 条是判断项，不是规则项**。若团队口径是「engineering 词族即算」，P1 的 B 降为 14、A 仍为 5，结论不变（A 仍是有效 gold 的主因）。
4. **地区/职能的判定是我在分析脚本里实现的关键词表**（临时脚本，未入库、未改 fixture）。边界样例我逐条核过标题与 region，但没有逐条读 60 条 JD 全文；P5 的 `experience_min_years` 与 JD 正文不一致（Visa 3 条）说明字段本身不可全信，人工复核仍必要。
5. **没有跑带 auth 的 RPC**：我用 SQL 直连同一个函数（`SECURITY DEFINER`），未验证 RLS/权限层与 PostgREST 的序列化差异；但复刻结果与线上 RPC 返回的 240 个 ID 完全一致，聚合口径无差异。
6. **未评估路由层 `selectMatchCandidates` 硬条件**（职级/经验/job_type/赞助）对 P1「Top24 只有 15 条」的贡献；那是 R-1 打分/过滤阶段的问题，本文只回答「为什么进不了池」。

## 10. 复现（只读）

核心 SQL（与原函数逐字一致的窗口/排序）：

```sql
-- 1) 1200 条时间窗（单 scope 情形），再按 direction_rank + score + recency 取 240
with pool as materialized (
  select j.id, j.ai_match_search, j.direction, j.created_at
  from public.jobs j
  where j.is_active = true
    and public.ai_match_region_scope(j.region::text) = 'us'
  order by j.created_at desc
  limit 1200
), scored as (
  select p.id, p.created_at, p.direction,
         case when p.direction = any(array['SDE']) then 0 else 1 end as direction_rank,
         ts_rank_cd(p.ai_match_search,
                    websearch_to_tsquery('simple', '"software engineer" OR "new grad"'))::real as score
  from pool p
)
select id, direction_rank, score, created_at
from scored
order by direction_rank, score desc, created_at desc
limit 240;

-- 2) 线上函数定义（确认部署版本）
select pg_get_functiondef('public.search_ai_match_candidates_v7'::regproc);

-- 3) scope 现状（旧版：无州码，13,415 条 City, ST 为 NULL）
select count(*) from public.jobs
where is_active and public.ai_match_region_scope(region::text) is null
  and region ~* ',\s*(al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|dc)\s*$';
```

对照 R-0 基线：`pnpm tsx scripts/test-ai-match-recall.ts --offline`（本诊断未改 fixture，基线数字仍是 P1 5/30、P5 4/30）。
