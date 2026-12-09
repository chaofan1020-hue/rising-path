# 02 · 岗位筛选链路与前端展示审计（含公司 logo 不显示）

- 审计日期：2026-12-08
- 仓库：Liorvix（Next.js 16 / React 19 / Tailwind 4 / shadcn / Supabase）
- 性质：**只读审计**。本文不含任何代码改动；修复清单只是执行建议。
- 证据口径：
  - `文件:行号` = 当前工作区代码；
  - 「DB 快照」= 2026-12-08 13:48–13:52 (Asia/Shanghai) 通过 `.env.local` 里的**本地只读代理** `127.0.0.1:5439` → 生产 Supabase 读取的计数（`.env.local` 注释：「数据源：生产 Supabase（weqvdtdjdzmqflhwobec），经由本地只读代理访问」）。只用 GET，无写操作；
  - 标「不确定」的结论表示本机沙箱**出网 TLS 被拦**（所有 https 探测返回 `SSL connection could not be established`，仅 DNS 可解析），无法验证外部可达性。

---

## 0. 结论摘要

**筛选**：`/jobs` 暴露了 16 个筛选维度。按语义与生效情况判定：

| 判定 | 数量 | 维度 |
|---|---|---|
| 有效 | 6 | 关键词、签证担保、大洲、国家、职能（入口仅桌面）、分页 |
| 部分有效 | 1 | 公司 |
| 语义不一致 | 3 | 岗位类型、固定市场（地区）、方向 |
| 完全无效 | 6 | 受众、工作模式、经验带、含薪资、发布时间、排序 |

**其中 6 个"完全无效"里，有 5 个是"后端实现了、前端没有入口且分享链接会被静默删除"**；受众维度则是数据本身是恒等式（DB 快照：52 万余条在招岗位的 `audience` 全部是「留学生」）。另有 1 个 P0 级交互 bug：已有页码 N>0 时切换「职能」，页码不回到第 0 页，会带着 `offset=N*30` 请求，新职能在该页通常为空，而且没有"没有更多"的解释（`src/app/jobs/page.tsx:1106-1126`）。

**前端展示**：列表卡（`card_v2`）与详情页对同一批字段用了**两套不同的派生逻辑**：详情页把 `job.audience` 当作 `employment_category` 传入卡片模型（`src/app/jobs/[id]/job-detail-view.tsx:493-494`），把 `job.job_type` 当作 `employment_type`；列表卡则用 API 返回的真实 `employment_type` / `employment_category`（`src/app/api/jobs/route.ts:905-907`）。同一岗位在两处会得到不同的"用工类型"标签。此外列表卡会把后端伪造的字符串 `'未注明'` 当作地点渲染（`route.ts:940` → `src/lib/job-card-v2.ts:577` → `src/components/job-card-v2.tsx:72-76`），英文界面下直接出现中文。

**Logo**：根因不是 `next/image` 白名单、不是 CSP、不是 CORS、也不是尺寸。根因是**一级 logo 来源对大多数公司根本不是真 logo**：数据库里只有 1,006 / 5,228 家公司有 `logo_status='ok'` 的 logo，`company_logos` 只有 42 行；其余全部走"公司名 → 猜域名 → `https://favicon.im/<domain>`"（`src/lib/company-logo.ts:123-156, 168-185`）。猜出来的域名大量不存在，而二级回退 `https://www.google.com/s2/favicons?domain=...` 对不存在的域名通常返回 **HTTP 200 的通用地球图标**而不是 404，于是 `EmployerMark` 的 `onError` 永远不触发（`src/components/employer-mark.tsx:107-126`），卡片停在「模糊的灰色地球」而不是退化成字母块——用户看到的正是「logo 显示不出来」。

---

## 1. 审计范围

| 层 | 文件 |
|---|---|
| 列表页 | `src/app/jobs/page.tsx`（1755 行） |
| 详情页 | `src/app/jobs/[id]/page.tsx`、`src/app/jobs/[id]/job-detail-view.tsx`（1063 行）、`src/components/job-detail/job-detail-ui.tsx` |
| 列表 API | `src/app/api/jobs/route.ts`（1116 行）、`filters/route.ts`、`facets/route.ts`、`companies/route.ts`、`[id]/route.ts`、`[id]/similar/route.ts` |
| 卡片 / logo | `src/components/job-card-v2.tsx`、`src/components/job-card.tsx`、`src/components/employer-mark.tsx`、`src/components/company-logo.tsx`、`src/components/jobs-v2/jobs-browse.tsx`、`src/components/job-geo-filter.tsx` |
| 适配函数 | `src/lib/job-card.ts`、`job-card-v2.ts`、`job-filter-params.ts`、`job-filter-url.ts`、`job-display.ts`、`company-logo.ts`、`company-logo-source.ts`、`job-detail-payload.ts`、`job-detail-seed.ts`、`job-region-scope.ts`、`job-read-source.ts` |
| 配置 | `next.config.ts`（全文 82 行） |
| 配置接口 | `src/app/api/configs/route.ts` |

---

## 2. 筛选链路

### 2.1 筛选项、取值来源、请求参数

| # | 维度（UI 文案） | 控件位置 | 选项来源 | 前端参数 | 后端谓词 |
|---|---|---|---|---|---|
| 1 | 关键词（「搜索岗位名称或公司...」） | 顶部输入框 `page.tsx:1526-1531` | 自由文本，300ms 防抖 `page.tsx:1015-1018` | `search`（legacy 名）`page.tsx:1071` | `title ILIKE` OR `company ILIKE` `route.ts:578-581` |
| 2 | 岗位类型 | `FilterSelect` `page.tsx:1533-1547`；抽屉 `RadioOptions` `page.tsx:1614-1616` | **硬编码 3 值** 实习/校招/社招 `page.tsx:201-205` | `job_type` `page.tsx:1069` | `job_type = ?` **且** `employment_kind IN (?)` `route.ts:558` + `459-467, 566` |
| 3 | 签证担保 | `FilterSelect` `page.tsx:1549-1563`；抽屉 `page.tsx:1617-1619` | **硬编码 3 值** yes/no/unknown `page.tsx:207-211` | `sponsorship` `page.tsx:1070` | `sponsorship = ?` `route.ts:559` |
| 4 | 地区（固定 7 市场） | 左侧 rail `page.tsx:1402-1409`；geo 接口失败时抽屉回退 `page.tsx:1594-1597` | `/api/configs` 的 `region` + 硬编码 `mainRegions` `page.tsx:189-199, 1158-1189`；DB `job_configs` **0 行**，因此实际恒为 `configs/route.ts:20-28` 的兜底常量 | `region`（可多值）`page.tsx:1054-1057` | `region_market/region_group = ?`（索引路径）`route.ts:583-600` + `job-region-scope.ts:137-162`；或一组 `region ILIKE` |
| 5 | 大洲 | 抽屉 `JobGeoFilter` `page.tsx:1586-1593` | `/api/jobs/filters`（RPC `job_country_filter_counts` / `job_facet_counts` 兜底） | `continent` `page.tsx:1057-1059` | `continent IN (?)` `route.ts:610-613` |
| 6 | 国家 | 同上 | 同上（ISO-3166 alpha-2 + 显示名） | `country` `page.tsx:1059-1061` | `country_code IN (?)` `route.ts:610-613` |
| 7 | 方向 | 抽屉 `CheckboxOptions` `page.tsx:1599-1601` | `/api/configs` 的 `direction`；DB `job_configs` 为空 → 恒为硬编码 11 值 `configs/route.ts:30-42`（与 DB `direction` 取值一致，见 §2.4） | `direction`（可多值）`page.tsx:1063-1065` | `direction IN (expandMappedValues(...))` `route.ts:615` |
| 8 | 受众 | **无控件**（`jobs.audience` 文案存在但无调用：`src/lib/language-context.tsx:302`） | — | **从不发送** | 后端支持 `audience = ?` `route.ts:557`，但无人调用 |
| 9 | 公司 | 抽屉 `BrandOptions` `page.tsx:1602-1613` | `/api/jobs/companies` → RPC `list_active_company_options`（`supabase/migrations/0169_jobs_v3_remaining_readers.sql:47-69`） | `company_exact`（可多值）`page.tsx:1066-1068` | `company IN (?)` `route.ts:575` |
| 10 | 职能 | 左侧 rail（仅 `lg` 可见）`page.tsx:1396-1401` | 常量 `FUNCTION_VALUES` 13 值 `job-filter-params.ts:30-44` + 计数来自 `/api/jobs/facets` | `function` `page.tsx:1062` | `job_function IN (?)` `route.ts:565`（强制走 `jobs_search_v1`） |
| 11 | 工作模式 remote/hybrid/onsite | **无控件** | `MODE_VALUES` `job-filter-params.ts:19` | 从不发送 | `workplace_mode IN (?)` `route.ts:567` |
| 12 | 经验带 0-1/2/3-4/5-7/8+ | **无控件** | `BAND_VALUES` `job-filter-params.ts:20` | 从不发送 | `experience_band IN (?)` `route.ts:568` |
| 13 | 含薪资 | **无控件** | `job-filter-params.ts:152` | 从不发送 | `has_salary = true` `route.ts:569` |
| 14 | 发布时间 24h/7d/30d | **无控件** | `POSTED_VALUES` `job-filter-params.ts:22` | 从不发送 | `posted_at >= ?` `route.ts:570-573` |
| 15 | 排序 relevance/posted/salary | **无控件** | `SORT_VALUES` `job-filter-params.ts:23` | 从不发送；且页面**强制** `diverse=1` `page.tsx:1072` | `diverse` 优先于 `sort` `route.ts:523-543` |
| 16 | 分页 | 底部按钮 `page.tsx:541-595` | `pageSize=30` `page.tsx:839` | `limit` + `offset` `page.tsx:1073-1074` | `range(offset, offset+limit)` `route.ts:617-618` |

> 说明：`jobTypeOptions`、`sponsorshipOptions`、`mainRegions` 都是页面里的常量（`page.tsx:189-211`），只有 `direction` 真正来自 `/api/configs`——而 `/api/configs` 的 `job_configs` 表当前 **0 行**（DB 快照），所以它返回的也是代码兜底常量。**结论：所有筛选项的取值都是硬编码枚举，没有一项来自 DB distinct。**

### 2.2 请求怎么传

- 全部走 query string，每个筛选变化 → 一次 `GET /api/jobs?<params>`，`cache: 'no-store'`（`page.tsx:1048-1104`），服务端过滤。
- `region` / `continent` / `country` 三者**前端互斥**：只发送其中一个（`page.tsx:1054-1061`）。这个互斥**只在客户端实现**；后端对 `country` 与 `continent` 是 AND（`route.ts:610-613`），因此外部调用方同时传两者会得到空交集（`job-geo-filter.tsx:42-44` 的注释也承认这一点）。
- 地址栏同步：`browseStateToFilters` → `buildBrowseUrl` → `history.replaceState`（`page.tsx:905-918`，`job-filter-url.ts:85-128`）。
- **URL 契约与页面能力不一致**：`job-filter-params.ts:10-13` 声明了 `mode`/`band`/`salary`/`posted`/`sort`，`MANAGED_PARAMS` 也把它们列为"自己管理"（`job-filter-url.ts:24-39`），但 `BrowseState` 不包含这些字段（`job-filter-url.ts:41-49`）。`buildBrowseSearch` 会先删除所有 `MANAGED_PARAMS` 再按状态回写（`job-filter-url.ts:103-108`）→ **带 `?mode=remote` 或 `?posted=7d` 的分享链接在页面加载后会被静默删掉，筛选完全丢失。**
- 另一个契约错位：前端 `page` 是 **0 基**（`job-filter-params.ts:155` 下限 0；`page.tsx:890` 直接 `setPage(seeded.page)`），后端 `page` 是 **1 基**（`route.ts:425-436`，`page=1` 才是第一页）。页面自身用 `offset` 规避了这一点，但任何按契约直接调 `/api/jobs?page=2` 的调用方会拿到与 UI 不同的页。

### 2.3 后端到底怎么过滤

- 服务端 Supabase 查询，不是内存 filter（唯一例外见下）。读表由 `job-read-source.ts:11-19` 决定：默认 `jobs_v3`，列表视图 `jobs_listing_v3`；一旦请求带 canonical 谓词（职能/类型/模式/经验带/薪资/发布）或 `sort=salary`，改读 `jobs_search_v1`（`route.ts:513-518`）。
- 已确认 `public.jobs`、`jobs_listing` 在生产**已不存在**（REST 返回 404，DB 快照）；默认值 `v3` 正确。若有人把 `JOBS_READ_SOURCE` 设成 `jobs`，整条列表会 500——这是纯运维风险，不是当前故障。
- 内存过滤只有一处：岗位类型为「实习/校招」时，`route.ts:471-472, 736-744` 会多取 3 倍行数，再用 `isEntryLevelJobCompatible`（`route.ts:296-318`）在 Node 里按经验数字 + 标题正则二次过滤。这会让 `total`、`has_more`、分页与筛选项计数全部失真。

### 2.4 逐项判定与证据

| # | 维度 | 判定 | 证据 |
|---|---|---|---|
| 1 | 关键词 | **有效（窄）** | 只搜 `title`/`company`（`route.ts:578-581`），不搜 JD 正文；转义函数只处理 `\ ( ) , % _`（`route.ts:154-161`），PostgREST 的 `ilike` 未带 `ESCAPE`，`%`/`_` 仍是通配符 → 搜「50%」会退化成通配。 |
| 2 | 岗位类型 | **语义不一致 + 部分失效** | 同一次请求里 `job_type = '实习'`（原始列，`route.ts:558`）**与** `employment_kind IN ('实习')`（派生列，`route.ts:459-467, 566`）同时 AND。DB 快照：`job_type='实习'` = **13,520**，`employment_kind='实习'` = **13,673**，两者同时满足 = **13,520** → 双重谓词丢掉 153 条（1.1%）。更严重的是 `entryLevelFilter` 的 JS 二次过滤（`route.ts:296-318, 736-744`）会把标题含 Senior/Manager 的实习行直接剔除，且 `total` 变成 planner 估算（`route.ts:488, 752, 956-962`）。UI 也只给 3 个值，`KIND_VALUES` 里的「兼职 / 合同」无入口，而 DB 里 `job_type='兼职'/'合同'` 均为 **0 行**（快照）→ 若通过 URL 传 `kind=兼职`，`job_type='兼职'` 先命中 0 行，结果必空。 |
| 3 | 签证担保 | **有效（计数不联动）** | `eq('sponsorship', ?)`（`route.ts:559`）。选项旁的数字来自 `job_facet_counts` 全库聚合（`page.tsx:1553-1555`，`facets/route.ts:80-110`），不随其他筛选变化。 |
| 4 | 地区（固定市场） | **语义不一致（双入口 + 幽灵选中）** | rail 选地区会写 `selectedRegions` 并清空大洲/国家（`page.tsx:1477-1488`）；但抽屉里的「地区」区在 `geoFacets` 存在时**只渲染** `JobGeoFilter`（`page.tsx:1586-1593`），固定地区 chips 不再出现。用户在 rail 选了「美国」，打开抽屉看到的是「全部」+ 空国家列表，而 `activeFilterCount` 仍然 +1（`page.tsx:1020-1026`）→ 「界面显示全部、实际带着 region=」。另外 rail 的 `activeKey` 是**跨组共用的一个字符串**（`page.tsx:1475`），同时选中职能与地区时只有一组高亮。 |
| 5 | 大洲 | **有效** | `continent IN (...)`（`route.ts:610-613`），DB 有 `continent` 值（`jobs_v3` 由 0161 触发器维护）。 |
| 6 | 国家 | **有效（展示不一致）** | `country_code IN (...)`（`route.ts:610-613`）。DB 快照：US 285,735 / unknown 50,662 / IN 28,795 / GB 24,278。但卡片显示的是 DB 原值 `US`/`Canada`（`job-card-v2.ts:563,577`），筛选器显示 `United States`（`filters/route.ts:55-65`）。 |
| 7 | 方向 | **语义不一致（误导）** | 筛选本身能命中（`route.ts:615`；DB 的 `direction` 取值与兜底常量完全一致：SDE 118,281、ML/AI 25,591、Data 27,527、PM 21,906、Finance **282,379（54%）**……）。但 `docs/job-filter-logic.md:64,75,105,216` 已明确记录 `direction` 是兜底桶、并写死决策「**不在 direction 修好前暴露方向作为主筛选**——它现在是垃圾桶，暴露即误导」。当前 UI 恰恰把它放在抽屉的第一梯队（`page.tsx:1599-1601`）。 |
| 8 | 受众 | **完全无效** | DB：`audience` 在 523,893 条在招岗位里**全部是「留学生」**（另：`jobs-feed.ts:701` 硬编码 `audience: '留学生'`）。筛选等于恒等式；且 UI 根本没有控件（`jobs.audience` 文案存在但无引用）。`AGENTS.md` 把「按地区、方向、受众筛选」列为核心功能，这一维实际缺失。 |
| 9 | 公司 | **部分有效** | 谓词正确（`route.ts:575`），但清单来自 RPC `list_active_company_options`：①只覆盖 `matches_target_region` 的公司（`0169:65`），而列表默认 `region_scope=all`（`route.ts:403-406`）→ 筛选器里找不到大量实际存在的公司；②RPC 无 `LIMIT`，实测**恰好返回 1,000 行**（`job_count` 合计 256,363，远小于在招 523,890）→ 高度怀疑被 PostgREST `db-max-rows` 截断（**不确定**，服务端配置未核）。 |
| 10 | 职能 | **有效（入口受限 + 计数不联动）** | `job_function IN (?)`（`route.ts:565`）；DB 覆盖 498,991 有值 / 24,902 为空（合计 523,893，含少量同步漂移）。但 rail 只在 `lg` 以上显示（`page.tsx:1510`），移动端没有职能入口；计数同样是全库值（`page.tsx:1382-1394`）。 |
| 11 | 工作模式 | **完全无效** | 后端已实现（`route.ts:567`，`job-filter-params.ts:147`），前端无控件；即使手写 `?mode=remote` 也会被 `buildBrowseSearch` 删除（`job-filter-url.ts:103-108`）。 |
| 12 | 经验带 | **完全无效** | 同上（`route.ts:568`）。 |
| 13 | 含薪资 | **完全无效** | 同上（`route.ts:569`；`has_salary` 只在 `jobs_search_v1` 上，`0173:86`）。 |
| 14 | 发布时间 | **完全无效** | 同上（`route.ts:570-573`）。 |
| 15 | 排序 | **完全无效** | 后端支持 `relevance/new/latest/posted/salary`（`route.ts:176-177, 438-448`），但页面永远追加 `diverse=1`（`page.tsx:1072`），而 `diverse` 分支优先于 `sort`（`route.ts:523-543`）→ 无论传什么都按 `updated_at` 排。 |
| 16 | 分页 | **有效（总数可能失真）** | `limit`/`offset` 正常（`route.ts:617-618`）；但 `total_is_estimate` 在带类型/地区文本扫描/实习校招时为 true（`route.ts:486-488, 956-962`），UI 只在 estimate 时加「约」前缀（`page.tsx:566-568`）。 |

**"只在客户端生效"的两处**（严格说不是过滤，但影响结果感知）：

1. `diversifyJobs` 在客户端按公司名哈希重排每一页（`page.tsx:223-259, 1350`）——服务端的 `diverse` 排序被客户端再打散一次；分页边界仍是服务端算的，`updated_at` 变动时同一岗位会跨页重复/漏出。
2. 地区/大洲/国家的互斥清理（`page.tsx:991-1013`）只在客户端。

### 2.5 交互层已确认的 bug

| ID | 现象 | 证据 | 严重度 |
|---|---|---|---|
| F-BUG-1 | 在第 N（N>0）页切换「职能」，页码不重置 → 请求 `offset=N*30` 的旧页，新职能在该页通常为空，且没有"没有更多"的解释 | `activeFilterKey` 不含 `selectedFunction`（`page.tsx:1106-1115`），重置逻辑只在该 key 变化时触发（`page.tsx:1117-1126`） | P0 |
| F-BUG-2 | 浏览器后退/前进丢失多个筛选：`popstate` 只恢复 `q`/`kind`/`sponsor`/`country`/`continent`/`page`，不恢复 `functions`、`directions`、`regions`、`companies`（`page.tsx:920-929`），随后 URL 写回又把这些键删掉 | 同上 + `job-filter-url.ts:103-108` | P1 |
| F-BUG-3 | 两套"已选条件"同时渲染：`activeFilterSummaries`（页内徽章，`page.tsx:1035-1046, 1635-1643`）与 `ActiveFilterChips`（`page.tsx:1420-1460, 1648-1657`）内容重复、格式不同（一个用原始值 `join(', ')`，一个用 `localizeJobEnum`） | 同上 | P1 |
| F-BUG-4 | 抽屉里的「重置」只清草稿（`page.tsx:1622`），不触发请求；必须再点「应用」才生效，而旁边的「清除全部」是即时生效（`page.tsx:1630`）→ 同一抽屉内两种提交语义 | `page.tsx:966-988, 1621-1626` | P1 |
| F-BUG-5 | 切换筛选时若正在显示错误态，`fetchJobs` 先清空列表（`page.tsx:1095-1099`），用户会看到"筛选后突然 0 条"，而不是错误 | 同上 | P2 |

---

## 3. 前端展示

### 3.1 列表卡（`JobCardV2`）展示的字段

服务端在 `/api/jobs` 里算好 `card_v2`（`route.ts:900-930`），页面优先用它，缺失时客户端 `buildJobCardV2(job)` 兜底（`page.tsx:1716`）。

| 字段 | 来源 | 渲染位置 |
|---|---|---|
| 公司名 | `job.company`（`job-card-v2.ts:512`） | `job-card-v2.tsx:110` |
| 发布时间（相对） | `posted_at ?? first_seen_at ?? created_at`（`job-card-v2.ts:585`）→ `formatRelativeTime` | `job-card-v2.tsx:68,111-116` |
| 签证担保 | `readSponsorshipV2`（`job-card-v2.ts:408-424`） | `job-card-v2.tsx:117-125` |
| 标题 | `job.title`（空 → 「未命名岗位」`job-card-v2.ts:574`） | `job-card-v2.tsx:128-135` |
| 地点 | `readLocations(region)[0]` + `extra`（`job-card-v2.ts:563,577-581`） | `job-card-v2.tsx:72-76,138` |
| 工作模式 / 级别 / 用工类型 | `readWorkModel` / `readSeniority` / `normaliseEmploymentType`（`job-card-v2.ts:567-568,580,582`） | `job-card-v2.tsx:70-71,139-141` |
| 公司一句话 | `one_liner ?? short_desc`（`job-card-v2.ts:513`） | `job-card-v2.tsx:144-148` |
| 薪资 | `parseSalaryRange(salary_range)`（`job-card-v2.ts:210-213`） | `job-card-v2.tsx:150-152,168-176` |
| 标签（行业/规模/融资，缺则退技能） | `job-card-v2.tsx:80-86` | `job-card-v2.tsx:154-165` |
| logo | `company_meta.logo_url` / `logo_fallback_url` | `job-card-v2.tsx:100-106` |

不展示：`direction`、`audience`、`job_type`（原始值）、`region`（原值）、`experience_*`（只有离散 level）、`valid_through`、`is_active`（仅靠 `opacity-55` 变淡，无文字，`job-card-v2.tsx:96`）。

### 3.2 详情页展示的字段

| 区块 | 字段 | 证据 |
|---|---|---|
| Header | 标题、公司、logo、发布（相对/绝对）、`sponsorship`、new/hot 徽章 | `job-detail-view.tsx:606-628` |
| Header facts（两列） | `salaryLabel, locationLabel, workModelLabel, levelLabel, employmentLabel` | `job-detail-view.tsx:551-552` |
| 正文 | overview（curated 或 JD 首段引用）、教育/专业（at a glance）、经验要求、技能、结构化分段 / 扁平分段、完整描述 | `job-detail-view.tsx:643-746` |
| AI 匹配 | 分数、维度、证据、差距、建议 | `job-detail-view.tsx:775-896` |
| 相关岗位 | 标题 + 地区（不展示薪资） | `job-detail-view.tsx:905-907` |
| 右栏 | 自动网申、收藏、薪资 benchmark（仅当自身无薪资）、截止日、公司面板（logo/一句话/总部/行业/规模/官网/在招数）、担保面板 | `job-detail-view.tsx:934-1035` |

不展示：`direction`、`audience`、`job_type`、`region`（原值，仅经 `cardV2.location.label` 间接出现）、`field_evidence`/`field_quality`（已返回但未渲染，`job-detail-payload.ts:120-129, 182`）。

### 3.3 同名字段在不同来源下的格式差异

| 字段 | 列表卡 / 列表 API | 详情页 | 其它入口 | 差异 |
|---|---|---|---|---|
| 用工类型 | `normaliseEmploymentType(employment_type) ?? (... employment_category)`，输入是 DB 的 `employment_type` / `employment_category`（`route.ts:905-907`；`job-card-v2.ts:567-568`） | `employment_type: job.job_type`、`employment_category: job.audience`（`job-detail-view.tsx:493-494`） | — | **同岗位两处可能显示不同标签**：详情把 `job_type`（实习/校招/社招/未知/FULL_TIME）与 `audience`（恒为「留学生」）塞进"用工类型"派生器。 |
| 地点 | `region` 原值，`readLocations` 只按分号或竖线切分 + 去重（`job-card-v2.ts:535-560`）；不去除 `"Melbourne, Melbourne"` 这类重复片段 | 同 `cardV2.location.label`（`job-detail-view.tsx:507-512`）；相关岗位直接用 `region` 原值（`job-detail-view.tsx:906`） | 清洗函数 `formatLocationDisplay`（`job-display.ts:3-16`，会去重复片段）只经 `getRegionDisplayText`（`page.tsx:214-218`）被调用：一处是**已死**的 `JobBadges`（`page.tsx:460`，只被同样无渲染点的 `JobDetailPanel` 引用），另一处是 `CheckboxOptions`（`page.tsx:314`）——而它同时被用在**方向**选项上，等于对 `SDE`/`ML/AI` 也做逗号拆分。`card_v2` 路径完全不经过它 | 列表卡会显示 `"Melbourne, Melbourne"`；`"US"`/`"Canada"` 这类原始代码直接上屏。 |
| 薪资 | `formatSalaryView` 输出 `$120K–150K/yr`（`job-card-v2.ts:234-247`），`null` → 「Salary not listed」（`job-card-v2.tsx:151,175`） | 同一 `formatSalaryView`；无值时退到同公司 benchmark（`job-detail-view.tsx:506, 980-984`） | v1 卡 `formatSalary` 输出 `$120k–150k/年`，**硬编码中文单位**（`job-card.ts:188-203`） | 同一岗位三套金额格式；英文界面下 v1 卡仍出中文。 |
| 经验 | 只给离散 `level`（intern/entry/mid/senior/lead，`job-card-v2.ts:187-206`） | 另出「经验要求」段落，优先原文（`job-detail-view.tsx:166-169, 666-672`） | 已死 `formatExperienceLabel` 输出「3–5 年」（`page.tsx:102-115`） | 列表不显示年限，详情显示原文；同一信息两种表达。 |
| 时间 | 相对时间（`job-card-v2.ts:255-279`） | 相对时间 + 绝对日期 + 岗龄天数（`job-detail-view.tsx:478-484, 912-921`） | 已死 `formatPostedDate` 输出 `2026/12/05`（`page.tsx:84-89`） | 可接受，但同一页面上下两处（header 与页脚）用不同格式。 |
| 公司一句话 | 卡片 `line-clamp-1`，模型层截断 160 字（`job-card-v2.ts:519`；`job-card-v2.tsx:144-148`） | 公司面板不截断（`job-detail-ui.tsx:414`） | — | 截断阈值只在卡片层生效。 |
| 行业 | 最多 3 个（`job-card-v2.ts:489`），取前 2 个做 chip（`job-card-v2.tsx:81`） | 最多 4 个（`job-detail-view.tsx:522-525`） | — | 同一字段两个上限。 |

### 3.4 缺失值的降级策略

| 字段 | 缺失时 | 证据 |
|---|---|---|
| `region`（未通过 `location_source` 校验） | 后端**写入字符串 `'未注明'`**（不是 null），列表卡把它当作地点渲染 | `route.ts:940` → `job-card-v2.ts:577` → `job-card-v2.tsx:72-76` |
| `title` | 列表卡「未命名岗位」；详情 header 原样渲染（可能为空行） | `job-card-v2.ts:574`；`job-detail-view.tsx:606-607` |
| `company` | 「未知公司」（模型层）/ 卡片 monogram 显示 `?` | `job-card-v2.ts:516`；`employer-mark.tsx:37` |
| `salary_range` | 显式占位文案「Salary not listed / 薪资未注明」→ **不是空着**，但英文/中文由 i18n 决定 | `job-card-v2.tsx:151,175`；`job-card-v2.ts:210-247` |
| `location` | 整行隐藏（不是占位） | `job-card-v2.tsx:138` |
| `workModel` / `level` / `employment` | 各自整段隐藏 | `job-card-v2.tsx:139-141` |
| `oneLiner` / `chips` | 整行隐藏 | `job-card-v2.tsx:144,154` |
| `sponsorship` | 「unknown」徽章仍渲染（三个状态都渲染） | `job-card-v2.tsx:117-125` |
| `logo` | 三级回退：primary → fallback → 字母块 | `employer-mark.tsx:79-94` |
| `experience_text` | 详情「经验要求」段整段不渲染 | `job-detail-view.tsx:666-672` |
| v1 卡 `location`（`null`） | 隐藏；`experience` 无值 → 不出 chip | `job-card.tsx:147-152` |

没有发现 `undefined` 直接上屏的路径（所有格式化器都返回 `null` 并按 `null` 分支处理，`job-card-v2.ts` 文件头注释 11-16 行也明确了这个约定）。**但这套约定在"后端伪造 `'未注明'`"处被打破了**：`'未注明'` 是非空字符串，会一路通过 `readLocations` / `location.label` / 渲染判断。

### 3.5 「不统一」的具体表现（清单）

| ID | 表现 | 证据 |
|---|---|---|
| N1 | 列表卡把 `'未注明'`/`'US'`/`'Canada'` 当地点上屏；筛选器/国家 facet 用 `United States` | `route.ts:940`；`job-card-v2.ts:577`；`job-card-v2.tsx:72-76` |
| N2 | 详情页用工类型的输入与列表不同（见 §3.3） | `job-detail-view.tsx:493-494` vs `route.ts:905-907` |
| N3 | 同一页面两套"已选筛选"徽章，格式不同 | `page.tsx:1035-1046, 1420-1460, 1635-1657` |
| N4 | 地区有两个互斥入口（rail 固定市场 / 抽屉大洲国家），互相看不见对方的选择 | `page.tsx:1402-1409, 1477-1488, 1586-1593` |
| N5 | 双语泄漏：`JobGeoFilter` 的「全部 / 搜索国家或地区 / 没有匹配… / 未归属地区」硬编码中文 | `job-geo-filter.tsx:119,144,150,182` |
| N6 | 双语泄漏：rail 的地区项直接用中文 `config_value`，不经 `localizeJobEnum` | `page.tsx:1407`（对比 `page.tsx:1538` 的岗位类型做了本地化） |
| N7 | 双语泄漏：v1 卡 `formatExperience` 输出「应届可投 / 3–5 年」，`formatRelativeAge` 输出中文 | `job-card.ts:91-103, 208-223` |
| N8 | 方向/受众在列表与详情**完全不展示**，只存在于从未渲染的子树里 | `page.tsx:452-508`（`JobBadges` 仅被 `JobDetailPanel` 引用，`page.tsx:770`；而 `JobDetailPanel`/`JobListRow` 都没有渲染点；实际渲染路径是 `JobCardListV2`，`page.tsx:1712-1726`） |
| N9 | 在招/下架状态：新卡片只靠透明度，无文字徽章（旧 `JobBadges` 有「在招/已下架」） | `job-card-v2.tsx:96` vs `page.tsx:497-505` |
| N10 | 4 套 logo 实现并存：`employer-mark.tsx`（卡片/详情）、`components/company-logo.tsx`（AI 选岗/上传弹窗）、`page.tsx:147-186` 局部 `CompanyLogo`（品牌筛选）、`job-card.tsx:51-73` 内联（preview，**无 onError**） | 见 §4.1 |
| N11 | 品牌筛选的 logo 覆盖率与卡片不同源（只读 `company_logos` + 空表 `company_config`，不用 `companies.logo_url`） | `companies/route.ts:72-89, 124-137` vs `company-logo-source.ts:21-29` |
| N12 | 计数与结果不联动：筛选项旁的数是全库聚合，结果数是本次查询 | `facets/route.ts:110`；`page.tsx:1539,1553-1555`；`jobs-browse.tsx:215-217` |

---

## 4. Logo 不显示：精确根因

### 4.1 当前代码里 logo 的全部取值路径

| # | 入口 | 解析函数 | 一级来源 | 二级来源 | 渲染组件 |
|---|---|---|---|---|---|
| A | `/jobs` 列表卡 | `api/jobs/route.ts:894-898` → `resolveDisplayLogoUrls(company, job_url, localLogosCache[company])` | `company_logos` + `companies(logo_status='ok')`（`route.ts:756-762`，`company-logo-source.ts:21-29`）；无则 `favicon.im` | `google.com/s2/favicons` | `JobCardV2` → `EmployerMark`（`job-card-v2.tsx:100-106`） |
| B | `/jobs/[id]` 首屏（SSR） | `job-detail-seed.ts:126,134-137` | `company_config.logo_url`（join，`job-detail-payload.ts:61-62`）→ 否则 `company_logos.logo_url` → 否则 `companies.logo_url`（要求 `logo_status='ok'`，`job-detail-seed.ts:101-102`） | `favicon.im` 再 `google` | `JobDetailHeader` / `CompanyPanel` → `EmployerMark`（`job-detail-ui.tsx:122,397`） |
| C | `/jobs/[id]` 客户端刷新 | `api/jobs/[id]/route.ts:174-192` | 同上（`getStoredCompanyLogo` 先 `company_logos` 再 `companies`，`[id]/route.ts:30-67`） | 同上 | 同上（`job-detail-view.tsx:609-610,1015-1016`） |
| D | `/jobs` 品牌筛选 | `api/jobs/companies/route.ts:124-137` | **只** `company_logos` + `company_config`（`companies/route.ts:72-89`）；RPC 已经返回的 `logo_url` 被丢弃 | `favicon.im` → `google` | 页面局部 `CompanyLogo`（`page.tsx:147-186, 430-435`） |
| E | `/ai-match` | 客户端 `resolveDisplayLogoUrls(company)`（`ai-match/page.tsx:488`） | **无 storedLogo、无 job_url** → 必然走推断域名 | `google` | `components/company-logo.tsx` |
| F | `/ai-match` 结果卡 | `ai-match/page.tsx:566` | `resolveDisplayLogoUrls(result.company, result.job_url)`（无 storedLogo） | `google` | 同上 |
| G | `/api/jobs/[id]/similar` | `[id]/similar/route.ts:108-111` | `companies.logo_url`（`logo_status='ok'`）→ `storedLogo` | favicon → google | 详情页相关岗位列表（当前只渲染标题/地区，`job-detail-view.tsx:905-907`——logo 被算了但没渲染） |
| H | `/preview/cards`（非线上导航） | `job-card.tsx:51-57` | `logoUrl \|\| fallbackUrl` | **无** | 原生 `<img>`，**没有 `onError`** → 404 会显示浏览器破图 |

解析函数本体（所有入口共用）在 `src/lib/company-logo.ts`：

```text
getCompanyDomain(company, jobUrl)             123-135   ← 域名来源
  ├─ COMPANY_DOMAINS 硬编码 76 家             1-78      ← 命中率极低
  ├─ domainFromJobUrl(jobUrl)                 107-121   ← 排除 16 个 ATS 域（80-84）
  └─ slugifyCompanyName(company) + '.com'     88-96,133-134  ← 绝大多数公司走这里
resolveDisplayLogoUrls(company, jobUrl, stored) 168-185
  ├─ stored 且非单色 → logo_url = stored
  │                    logo_fallback_url = favicon.im                    176-181
  └─ 否则            → logo_url = favicon.im，fallback = google s2      182-185
getCompanyFaviconUrl   → https://favicon.im/<domain>?larger=true        144-149
getCompanyBackupFaviconUrl → https://www.google.com/s2/favicons?...     151-156
isMonochromeLogoUrl    → 识别 iconify/jsdelivr/imported-svg             158-163
```

### 4.2 每条的失败方式

| # | 失败方式 | 证据 | 用户看到 |
|---|---|---|---|
| A | ①无 stored logo（绝大多数公司）→ `favicon.im/<猜的域名>`；②域名不存在 → favicon.im 404；③onError → google s2；④google 对不存在域名返回 200 的**通用地球**，onError 不触发 | `company-logo.ts:133-134,144-156,182-185`；`employer-mark.tsx:107-126` | 一个模糊的灰色地球，或（两级都 404 时）深色字母块 |
| B | `company_config` 表 **0 行**（DB 快照）→ 该分支恒为 null；退到 `company_logos`（42 行）/`companies`（1,006 家 ok） | `job-detail-payload.ts:61-62`；DB 快照 | 大公司有真 logo，其余同上 |
| C | 与 B **同一优先级**（都先 `company_info.logo_url`，再 `company_logos`，再 `companies(logo_status='ok')`），未发现 SSR/CSR 换图。唯一差异：`company_logos` 用 `.single()`，若同一公司有多行会抛错并被 `catch` 吞掉 → 静默退到 `companies` | `[id]/route.ts:30-67` vs `job-detail-seed.ts:90-104` | 与 B 相同 |
| D | 完全不用 `companies.logo_url`，也不看 RPC 返回的 `logo_url`；覆盖率只剩 42 家 | `companies/route.ts:72-89,124-137`；RPC 签名含 `logo_url`：`0169:48` | 同一个公司在列表卡有 logo、在品牌筛选里是字母块 |
| E | 没有 storedLogo / job_url，**必然**使用「公司名 slug + `.com`」；中文名 slug 后为空 → 直接返回 `null` → 永不显示 logo | `company-logo.ts:88-96,133-135`；`ai-match/page.tsx:488` | AI 选岗页大面积字母块或通用地球 |
| F | 有 job_url，但 job_url 若指向 16 个 ATS 域之一会被剔除 → 仍走 slug | `company-logo.ts:80-84,107-111` | 同上 |
| G | 逻辑正确，但结果未渲染 | `[id]/similar/route.ts:139-140`；`job-detail-view.tsx:905-907` | 无感知（浪费一次查询） |
| H | 无 `onError`、无 fallback 状态机，主图 404 即破图 | `job-card.tsx:51-66` | 破图图标（仅 preview 页） |

### 4.3 根因分层

**P0 · 一级来源不是真 logo。** 数据侧覆盖率极低，代码侧把"猜出来的域名 favicon"当成一级图：

- `companies` 共 **5,228** 行，`logo_status='ok'` 且 `logo_url` 非空 **1,006** 行（19.2%）；`company_logos` **42** 行（DB 快照）。
- 其余公司全部走 `slugifyCompanyName + '.com'` → `favicon.im`（`company-logo.ts:133-134,144-149`）。
- 推断域名的输入经常不是雇主域名：抽样 8 条最新岗位的 `job_url` 全部指向 `https://jobs.lever.co/<company>/...`（DB 快照），而 ATS 域被显式排除（`company-logo.ts:80-84,110-111`）→ 只剩公司名 slug 可猜。公司名带括号/中文/`&` 时 slug 更会失真（`company-logo.ts:88-96`；`job-card-v2.ts:130-139` 是另一套 slug 实现，两者不一致）。
- 二级 `google s2` 对不存在域名返回通用图标而不是 404，导致前端无法感知失败（**行为未在本机验证，见 §4.5**；但代码里除了 `onError` 没有任何质量判定，`employer-mark.tsx:115-120` 是唯一失败信号）。

**P0/P1 · 已落库 logo 的托管域是自建 Supabase Storage。** 样本 URL 全部形如
`https://supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/<name>.png`（DB 快照）。该 host 与站点主域不同（`UPSTREAM_SUPABASE_URL=supabase.liorvix.com`），若它对终端用户不可达/被墙/证书异常，则 1,006 家有 logo 的公司也会一级失败→第三方 favicon→同样失败→字母块。**本机沙箱无法验证可达性（TLS 全被拦），标「不确定」。** 这条与 P0 叠加时，"几乎全部公司都没有 logo"是可解释的。

**P1 · 四个入口四套来源与优先级**（表 §4.1），同一公司在不同页面表现不同。

**P1 · 回退链最后一跳是字母块，但用户看到的多是"地球"。** `EmployerMark` 的三级回退本身是对的（`employer-mark.tsx:79-94,115-120`），缺的是"把通用占位图判定为失败"。

**P2 · 尺寸/清晰度。** `object-contain` + `p-1.5` 把 16/32px favicon 放大到 48px（`employer-mark.tsx:121-126`，`SIZE_CLASS` 21-25），DB 里确有 `.ico` 样本（`airbnb-203.ico`、`spacex-31.ico`）→ 模糊，但不是"不显示"。

### 4.4 被排除的可能（附证据）

| 假设 | 结论 | 证据 |
|---|---|---|
| `next/image` 白名单没配（`remotePatterns`/`domains`） | **不是本问题原因** | `next.config.ts` **整份文件 82 行没有任何 `images` 配置**，所以任何 `next/image` 远程图都会报错；但所有岗位 logo 都用原生 `<img>`（`employer-mark.tsx:106-107` 带 `@next/next/no-img-element` 豁免；`company-logo.tsx:54`；`job-card.tsx:59-66`）。全仓唯一 `next/image` 用法在 `src/components/ui/hero-section-2.tsx:4,83`（tailark.com），与岗位无关 |
| 用了 `<img>` 但被 CSP 挡 | **不是** | `next.config.ts:49` 明确写「CSP 暂不加」；`headers()` 只设 `X-Content-Type-Options`/`X-Frame-Options`/`Referrer-Policy`/`Permissions-Policy`/`COOP`（`next.config.ts:50-61`），无 `Content-Security-Policy` |
| CORS | **不是** | `<img>` 不做 CORS 校验；组件未设 `crossOrigin`，且 `referrerPolicy="no-referrer"`（`employer-mark.tsx:112`）反而避免了防盗链 referer 判定 |
| 字段为空 | **不是主因** | logo 是派生的，只要 `company` 非空且 slug 非空就一定有 URL（`company-logo.ts:123-135`）。字段为空的场景只在 `company` 为空时；`resolveDisplayLogoUrls` 在 company 为空时仍会构造 favicon URL（`company-logo.ts:144-156`），只有 slug 为空才返回 `null`（`company-logo.ts:133-134`） |
| fallback 逻辑缺失 | **不缺失（卡片/详情）** | `employer-mark.tsx:79-94,115-120` 三级回退 + 全局失败集合（`employer-mark.tsx:33`，仅内存）；`page.tsx:147-186` 也有；**唯一缺失在 `job-card.tsx:51-66`（preview 用）** |
| 尺寸/样式 | **次要** | §4.3 P2 |

### 4.5 不确定项（不编造）

1. **`supabase.liorvix.com` 的可达性**：无法验证。DNS 解析到 `43.172.117.125`，但本机所有 https 请求（含 google.com / favicon.im / iconify）都返回 `SSL connection could not be established`，属沙箱出网限制，不能据此推断用户侧。
2. **google s2 对不存在域名返回 200 通用图标**：属公开已知行为，但本机不可复现，标「不确定」。无论其行为如何，代码层面的缺口是确定的：除 `onError` 外没有任何质量判定（`employer-mark.tsx:115-120`）。
3. **RPC `list_active_company_options` 是否被 PostgREST 截断在 1,000 行**：RPC 定义无 `LIMIT`（`0169:47-69`），实测恰好 1,000 行 → 高度怀疑 `db-max-rows` 配置，未在服务端确认。
4. **用户实际看到"地球 vs 字母块"的比例**：未做浏览器抽样。仓库里已有截图先例 `docs/audit-jobs-2026-11-26/*.png`，建议按同样方式补一次 20 条样本。

---

## 5. 修复方案（只列清单，未实施）

优先级口径：**P0 = 正在误导用户/数据明显错误**；P1 = 影响可用性或一致性；P2 = 体验/卫生。

### 5.1 筛选

| ID | 改什么（文件） | 改法要点 | 影响范围 | 优先级 |
|---|---|---|---|---|
| F-1 | `src/app/api/jobs/route.ts:558`、`459-467`、`566` | 走 canonical 路径时**不再**同时 `eq('job_type')`；`job_type` 只作为没有 `employment_kind` 时的旧路径回退（或加 `if (!useCanonical)`）。验收：`?kind=实习` 的结果数 = `employment_kind='实习'` 的 13,673（DB 快照），且与 `/api/jobs/facets` 的 `employment_kind` 计数一致 | 所有带岗位类型的请求；`entryLevelFilter` 分支 | **P0** |
| F-2 | `src/app/jobs/page.tsx:1069`（`job_type` → `kind`）、`201-205`（补「兼职/合同」，取 `KIND_VALUES`）、`src/components/jobs-v2/jobs-browse.tsx` 选项 | UI 改用契约参数 `kind`；岗位类型选项从 `KIND_VALUES`（`job-filter-params.ts:18`）单一来源生成，不再在页面里另抄一份。`job_type` 保留一个发布周期 | 列表请求参数、URL、分享链接 | **P0** |
| F-3 | `src/app/jobs/page.tsx:1599-1601`（方向区块）、`docs/job-filter-logic.md:216` | 按既有决策**先撤掉"方向"作为主筛选**（或加「方向分类尚在校准」提示 + 灰化），等 `direction` 重分类回填完成（`docs/job-filter-logic.md:208` 的 P3）再开放。验收：Finance 占比从 54% 回落到合理区间后再上架 | 抽屉筛选面板、用户可见语义 | **P0** |
| F-4 | `src/app/jobs/page.tsx:1402-1409, 1477-1488, 1586-1593, 1204-1207` | 地区只能有一个状态源：①rail 的固定市场组在 `geoFacets` 就绪后隐藏或改成"大洲/国家"两级；②或把 rail 选择同步进 `draftContinents/draftCountries`。验收：rail 选「美国」后打开抽屉，抽屉里能看到该选择并可清除 | 地区筛选、chips、计数 | **P0** |
| F-5 | `src/app/jobs/page.tsx:1106-1126` | 把 `selectedFunction` 加入 `activeFilterKey`（或直接在 `handleRailSelect` 里 `setPage(0)`）。验收：第 3 页切换职能 → 请求 `offset=0` | 列表翻页、职能筛选 | **P0** |
| F-6 | `src/lib/job-filter-url.ts:24-96` | 二选一：①补齐 `modes/bands/posted/salary/sort` 到 `BrowseState` 与 `browseStateToFilters`（推荐，契约已存在）；②把它们从 `MANAGED_PARAMS` 移除并在模块注释里写明"页面尚未支持，保留原参数"。验收：`/jobs?mode=remote&posted=7d` 刷新后参数仍在（①）或不被打断（②） | URL 契约、所有外部深链 | **P0** |
| F-7 | `src/lib/job-filter-params.ts:155`、`job-filter-url.ts:77` vs `src/app/api/jobs/route.ts:425-436` | 统一 `page` 语义（建议全链路 1 基，或页面层改名为 `p`）。验收：文档契约 / API / 页面三处对同一 URL 给出同一页 | URL 契约、外部调用方 | **P1** |
| F-8 | `src/app/jobs/page.tsx:1539,1553-1555,1382-1394`、`src/components/jobs-v2/jobs-browse.tsx:215-217` | 计数要么标注「全库」、要么在筛选变化后重新拉取（代价见 `docs/job-filter-logic.md:105`）。验收：选中「实习」后旁标数字与结果数一致，或明确显示"全库 13,673" | 筛选面板、结果数 | **P1** |
| F-9 | `src/app/jobs/page.tsx:920-929` | `popstate` 补齐 `functions` / `directions` / `regions` / `companies`，与 `readBrowseState` 的字段保持同集 | 浏览器前进/后退 | **P1** |
| F-10 | `src/app/api/jobs/companies/route.ts:27-70`、`supabase/migrations/0169_...sql:47-69` | 公司清单改用 DB distinct + 分页（或给 RPC 加 `limit/offset` 参数并显式分页），并去掉"只 target region"的限定（与 `region_scope=all` 一致）。验收：清单行数 = `select count(distinct company) from jobs_v3 where is_active` | 品牌筛选 | **P1** |
| F-11 | `src/app/api/jobs/route.ts:471-472, 736-744, 296-318` | 用 `experience_band`/`employment_kind` 的 canonical 谓词替代 Node 内的 `isEntryLevelJobCompatible` 文本启发；至少把 `total`/`has_more` 改成"过滤后精确计数"或明确标记为估算 | 实习/校招筛选、分页 | **P1** |
| F-12 | `src/app/api/jobs/route.ts:523-527`、`src/app/jobs/page.tsx:1072, 223-259` | 分页改为 keyset（`posted_at desc, id desc`）或对 `diverse` 固定快照排序；客户端 `diversifyJobs` 要么去掉，要么在"每页内"也保持稳定 id 序。验收：连续翻 3 页无重复/漏出 | 列表排序、翻页 | **P1** |
| F-13 | 数据侧（非本仓代码）：`audience` 维度 | 「受众」要么删除相关文案与后端参数（`page.tsx:41` 的 interface 字段、`route.ts:557`），要么重新定义为真实可分的维度（签证需求/学历层级），并回填。**不要**在恒为「留学生」的列上放筛选器 | 产品语义 | **P1** |
| F-14 | `src/app/jobs/page.tsx:541-595` | 分页条加总页数/跳页；`total_is_estimate` 时明确文案 | 列表底部 | **P2** |
| F-15 | `src/app/jobs/page.tsx:452-508, 672-829` | 删除从未渲染的 `JobBadges` / `JobListRow` / `JobDetailPanel` / `JobListMeta` / 局部 `CompanyLogo`（仅 `BrandOptions` 还在用，可换成 `EmployerMark`） | 包体、可读性 | **P2** |
| F-16 | `src/app/jobs/page.tsx:1621-1626` | 抽屉的「重置」与「清除全部」语义统一（要么都即时、要么都草稿） | 筛选交互 | **P2** |

### 5.2 展示统一

| ID | 改什么（文件） | 改法要点 | 影响范围 | 优先级 |
|---|---|---|---|---|
| D-1 | `src/app/api/jobs/route.ts:940` + `src/lib/job-card-v2.ts:563,577` + `src/components/job-card-v2.tsx:72-76`；连带 `src/lib/job-detail-payload.ts:161-163`、`src/lib/job-jsonld.ts:84,111-117` | 后端不要写 `'未注明'` 字符串：`region` 回 `null`，另给 `region_verified:false`；`card_v2.location.label` 为 `null`，UI 渲染本地化「未提供」。**详情链路已把同一个字符串带进 JSON-LD**：`buildJobDetailPayload` 把未验证地区替换成 `'未注明'`（`job-detail-payload.ts:161-163`）→ 页面取 `field('region')`（`job-detail-page` `page.tsx:28`）→ `addressLocality` 直接是「未注明」（`job-jsonld.ts:111-117`），无正文时还会拼进 description（`job-jsonld.ts:84`）。验收：英文界面下卡片不再出现中文；`/jobs/[id]` 的 JSON-LD 不出现「未注明」 | 列表卡、详情、SEO/JSON-LD | **P0** |
| D-2 | `src/app/jobs/[id]/job-detail-view.tsx:493-494` | 改为 `employment_type: job.employment_type, employment_category: job.employment_category`（详情 payload 已返回两列，`job-detail-payload.ts:24-25`）。验收：同一岗位在列表/详情得到相同 `employment` 标签 | 详情 header、担保/级别派生 | **P0** |
| D-3 | 新增 `src/lib/job-location.ts`（或扩 `job-display.ts`）；`job-card-v2.ts:563,577`、`job-detail-view.tsx:507-512,906`、`page.tsx:214-218` | 统一地点解析：优先 `country_code/continent` 映射表（中/英），`region` 原值兜底，统一走 `formatLocationDisplay`（去重复片段、去首尾空白），`'US'`→「美国/United States」。验收：卡片、详情、相关岗位、筛选器四处对同一地区显示一致 | 所有岗位展示 | **P0** |
| D-4 | `src/components/job-geo-filter.tsx:119,144,150,182`、`src/app/jobs/page.tsx:1407` | 硬编码中文改为 `useLanguage()` 文案；地区 rail 用 `localizeJobEnum`。验收：切到 EN 无中文残留 | 筛选器、rail | **P1** |
| D-5 | `src/app/jobs/page.tsx:1035-1046, 1420-1460, 1635-1657` | 只保留一套「已选筛选」渲染（建议 `ActiveFilterChips`），摘要徽章改用同一 label 生成函数 | 列表页顶部 | **P1** |
| D-6 | `src/app/jobs/page.tsx:452-508`（删）或新卡片字段 | 决定 direction/audience 是否展示：若要展示，进 `card_v2` 模型并在卡片/详情统一渲染；若不展示，删除死代码与 `jobs.audience` 文案 | 卡片模型契约 | **P1** |
| D-7 | `job-card-v2.tsx:96` | 下架/停招状态加文字徽章（复用 `t('jobs.inactive')`），不要只靠 `opacity-55`（对比度不足） | 卡片可访问性 | **P1** |
| D-8 | `src/lib/job-card.ts:91-103, 188-223`、`src/components/job-card.tsx:24-35,109-112` | v1 卡的中文硬编码（经验/时间/薪资单位/用工标签）改为 locale 参数或直接删除 v1 卡（仅 `preview/*` 使用：`src/app/preview/cards/page.tsx:11`、`preview-job-card.tsx:9`） | preview 页 | **P2** |
| D-9 | `src/lib/job-card-v2.ts:489`、`job-detail-view.tsx:522-525`、`job-card-v2.tsx:144-148` | 行业上限、one-liner 截断统一为常量（建议 3 / 160 / line-clamp-2） | 卡片与详情公司块 | **P2** |
| D-10 | `src/app/jobs/[id]/job-detail-view.tsx:487-504`（新增） | 详情页改为直接消费服务端 `card_v2`（`/api/jobs/[id]` 目前**不返回** `card_v2`，需补），消除"详情自己再算一遍"的漂移源 | 详情 | **P2** |

### 5.3 Logo

| ID | 改什么（文件） | 改法要点 | 影响范围 | 优先级 |
|---|---|---|---|---|
| L-1 | `src/lib/company-logo.ts:168-185` | **停止把推断域名 favicon 当一级图**。`resolveDisplayLogoUrls` 在无 stored logo 时返回 `logo_url: null`（或仅当域名来自 `companies.domain` / 硬编码映射 / 非 ATS 的 job_url 时才给），把 `favicon.im` 降到 fallback 第二位。验收：无可靠域名的公司直接显示字母块，不再出现通用地球 | 所有岗位 logo | **P0** |
| L-2 | `src/lib/company-logo.ts:123-135` + `src/app/api/jobs/route.ts:756-762` | 用 `companies.domain`（DB 有该列）替代「公司名 slug + `.com`」；`getCompanyDomain` 的第三档推断默认关闭，作为显式 opt-in。验收：抽 100 家无 logo 公司，推断域名命中率≥80% 才开启 | logo 覆盖率 | **P0** |
| L-3 | `src/lib/company-logo.ts:158-163` + `EmployerMark` | 加"占位图判定"：`naturalWidth <= 32`（favicon 通用图通常 16px）或白名单 CDN 视为低质 → 退字母块。`employer-mark.tsx:107-120` 加 `onLoad` 尺寸检查（已有 `onLoad`，`employer-mark.tsx:114`） | 卡片/详情 | **P0** |
| L-4 | 新建图片代理（现有 `src/app/api/company-logo/route.ts:1-17` 只返回 URL JSON，不代理字节，也不是同源图片） | 把 logo 走**同源代理**：服务端抓取 → 校验 content-type/尺寸 → 落对象存储 → 返回同源 URL（`/api/company-logo/<company>.png`）。浏览器端不再依赖第三方/CDN 可达性，同时解决 §4.3 的"自建 Storage 域是否可达"问题 | logo 稳定性、缓存、防盗链 | **P1** |
| L-5 | `src/app/api/jobs/companies/route.ts:124-137` | 品牌筛选改用与列表同一套来源（`company-logo-source.ts:21-29` 或 RPC 已返回的 `logo_url`），删掉本地重复的 `fetchLogoUrls` | 品牌筛选 | **P1** |
| L-6 | `src/app/jobs/page.tsx:147-186`、`src/components/company-logo.tsx`、`src/components/job-card.tsx:51-73` | 统一到一个组件（`employer-mark.tsx`）与一个 resolver；删除页面局部实现与无 `onError` 的内联实现。验收：全仓 logo 渲染点 = 1 | 4 个入口 | **P1** |
| L-7 | `src/app/ai-match/page.tsx:488` | 客户端不再自行 `resolveDisplayLogoUrls`：改为列表/详情接口返回的 `logo_url/logo_fallback_url`（AI 匹配结果里补两字段），或至少把 `job_url` 传进去 | AI 选岗页 | **P1** |
| L-8 | `src/components/employer-mark.tsx:33,116` | 失败集合只存在内存（刷新即重置，每个页面重复试错）→ 持久化到 `sessionStorage`/服务端健康表；配合 L-4 的代理缓存 | 首屏请求数 | **P2** |
| L-9 | 数据侧回填 | 用 `docs/job-company-field-connector-runbook.md` / `docs/job-company-onboarding-runbook.md` 的流程，把有官网域名的公司批量补 `companies.logo_url` + `logo_status`（当前 1,006/5,228）。**必须**按 runbook 做 dry-run + 生产字段证据 + 公网抽样，禁止模型猜 logo | 数据 | **P1** |
| L-10 | `next.config.ts` | 若将来改用 `next/image` 承载 logo：补 `images.remotePatterns`（`supabase.liorvix.com`、同源代理域）。当前无 `images` 配置，注意这是**前置条件**而不是本次故障原因 | 未来改造 | **P2** |
| L-11 | 样本采集 | 用 `docs/audit-jobs-2026-11-26/` 的截图方法，抓 20 条卡片 + 详情，人工分类「真 logo / 通用地球 / 字母块 / 破图」，作为修复前后对比基线 | 验收 | **P1** |

---

## 6. 附录

### 6.1 DB 快照（2026-12-08 13:48–13:52，生产只读）

| 项 | 值 |
|---|---|
| `jobs_v3` 在招 | 523,890 |
| `jobs_search_v1`（listed/enriched） | 523,890 |
| `public.jobs` / `jobs_listing` | **404（已删除）**，默认读源必须是 `v3`（`job-read-source.ts:11-19`） |
| `job_type` 分布 | 社招 323,577 · 未知 140,525 · 实习 13,520 · 校招 11,930 · FULL_TIME 1,527 · 兼职 0 · 合同 0 |
| `employment_kind='实习'` | 13,673 |
| `job_type='实习'` AND `employment_kind='实习'` | 13,520（双重谓词丢 153 条） |
| `direction` 分布 | Finance 282,379（54%）· SDE 118,281 · Data 27,527 · ML/AI 25,591 · PM 21,906 · Consulting 15,727 · MKT 11,735 · Risk 10,680 · Legal 4,992 · Quant 3,331 · IBD/S&T 1,744 |
| `audience` | 「留学生」= 523,893（≈ 全部） |
| `job_function` 覆盖 | 非空 498,991 · 空 24,902 |
| `country_code` 前五 | US 285,735 · unknown 50,662 · IN 28,795 · GB 24,278 · CA 15,645 |
| `salary_range` 非空 | 74,855（14.3%） |
| `companies` | 5,228 行；`logo_status='ok'` 1,006 行 |
| `company_logos` | **42 行** |
| `company_config` | **0 行** |
| `job_configs` | **0 行**（所以 `/api/configs` 恒返回代码兜底常量） |
| RPC `list_active_company_options()` | 返回 **1,000 行**，`job_count` 合计 256,363（RPC 定义无 LIMIT，疑被 `db-max-rows` 截断——不确定） |
| `companies.logo_url` 样本 | `https://supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/airbnb-203.ico` 等（自建 Storage 域） |

采集方式：`.env.local` → `SUPABASE_URL=http://127.0.0.1:5439`（本地只读代理）→ `GET /rest/v1/<table>?select=...&limit=1` + `Prefer: count=exact`，读 `Content-Range`。探测脚本为一次性只读脚本，未入库；复现只需按上述 GET 形式重跑（生产数据持续同步，重跑数值会有小幅漂移）。

### 6.2 已读文件（审计已覆盖）

`src/app/jobs/page.tsx`、`src/app/jobs/[id]/page.tsx`、`src/app/jobs/[id]/job-detail-view.tsx`、`src/components/job-detail/job-detail-ui.tsx`、`src/components/job-card-v2.tsx`、`src/components/job-card.tsx`、`src/components/employer-mark.tsx`、`src/components/company-logo.tsx`、`src/components/jobs-v2/jobs-browse.tsx`、`src/components/job-geo-filter.tsx`、`src/hooks/use-job-facets.ts`、`src/app/api/jobs/route.ts`、`src/app/api/jobs/filters/route.ts`、`src/app/api/jobs/facets/route.ts`、`src/app/api/jobs/companies/route.ts`、`src/app/api/jobs/[id]/route.ts`、`src/app/api/configs/route.ts`、`src/lib/{job-card,job-card-v2,job-filter-params,job-filter-url,job-display,company-logo,company-logo-source,job-detail-payload,job-detail-seed,job-region-scope,job-read-source}.ts`、`next.config.ts`、`supabase/migrations/{0126,0151,0161,0169,0173,0174,0176}.sql`、`docs/job-filter-logic.md`（关键行）。

### 6.3 与现有文档的关系

- **本文不重复** `docs/job-filter-logic.md` 的数据侧结论（`direction` 兜底桶、`job_type` 拼法、`audience` 恒等），只补充"这些问题在**前端/API 代码**里的落点与后果"，并给 DB 最新快照。
- 依赖的既有决策：`docs/job-filter-logic.md:208`（P3 修 direction）、`:216`（direction 修好前不作为主筛选）、`:197`（保留旧参数一个发布周期）。
- Logo 的数据侧流程以 `docs/job-company-field-connector-runbook.md`、`docs/job-company-onboarding-runbook.md` 为准（生产回填必须 dry-run + 字段证据 + 公网抽样）。

### 6.4 建议的验收动作（修复后）

1. `GET /api/jobs?kind=实习&limit=1` 的 `pagination.total` 与 `/api/jobs/facets` 的 `employment_kind='实习'` 计数一致。
2. `/jobs?mode=remote&posted=7d&kind=实习` 刷新后三项仍在地址栏且请求里可见。
3. 第 3 页切职能 → 网络面板出现 `offset=0`。
4. 英文界面遍历 `/jobs`、`/jobs/[id]`、筛选抽屉：无中文残留（含 `未注明`、`全部`、地区 rail）。
5. 抽 20 条岗位：列表、详情、品牌筛选三处的 logo 结果一致；「通用地球」出现率为 0。
6. `next build` + `pnpm run validate` 绿（按 `AGENTS.md` 要求）。
