# Jobright 数据管线拆解：岗位 / 签证 / 公司信息到底从哪来

> 调研对象：<https://jobright.ai/jobs/info/6ada6b9803d2da7528914e13>（Junior Software Engineer - Rokt Residency @ Rokt）
> 调研时间：2026-12-07　样本：1 个详情页 + 7 个抽样岗位 + 首页 / about / h1b-jobs / 列表页
> 第二轮（§5.5）：证书透明度日志 93 个子域、OAuth/MCP 元数据、公开网关端点、211 个内部 API 路径
> 性质：**调研记录，不是排期计划**。由此衍生的任务若要做，先在 `docs/MASTER-PLAN.md` §4 登记归属工作流。

---

## 0. 结论先行

Jobright 的数据不是"神秘渠道"，而是四段公开/半公开供给 + 两条加工链 + **一张公司主数据表**：

| 层 | 内容 | 真实来源（有实证） |
|---|---|---|
| 岗位 | 8,000,000+（首页自述），40 万+/天新增 | ① 公司官网 / ATS 直爬　② LinkedIn　③ JobTarget 岗位分发网络　④ 雇主 B2B 直投 |
| 签证 | H1B Sponsored / H1B Sponsor Likely / No H1B 三态 | **美国劳工部 LCA 公开数据**（页面原文 "Data Powered by US Department of Labor"）+ JD 文本解析 |
| 公司 | 融资 / 估值 / 投资方 / 高管 / 规模 / 评分 / 新闻 | **Crunchbase**（页面原文 "Company data provided by crunchbase"）+ LinkedIn + Glassdoor + 新闻站 |
| 人脉 | Referral 用的公司内员工 | LinkedIn（含 `/in/` 个人主页链接） |

**为什么"这么全"**：不是因为有一个超级数据源，而是因为 ①多源冗余覆盖广度，②把每条岗位**对齐到一个公司实体**（companyId ↔ LinkedIn ID ↔ Crunchbase ↔ Glassdoor ↔ DOL 雇主名），③用 LLM 把非结构化 JD 拆成技能/职级/薪资/签证信号，④有时间戳和状态治理保证时效，⑤SEO 程序化页面 + 300 万 C 端用户把流量变成供给。**难的是工程和实体对齐，不是秘密渠道。**

---

## 1. 取证方法与证据链

没有做任何绕过：全部来自该站对未登录访客正常返回的 HTML / JS / 文案。

| 手段 | 拿到什么 |
|---|---|
| 抓详情页 HTML | `__NEXT_DATA__`（Next.js SSR 数据，12.6 KB）、JSON-LD `JobPosting` |
| 抓 `_next/static/chunks/*.js`（36 个） | 字段名、枚举、按钮逻辑、支付/申请流程、第三方 SDK |
| 抓首页 / about / h1b-jobs / SEO 列表页 | 自述规模、赞助判定规则原文、数据署名 |
| 抓 `robots.txt` / `sitemap.xml` | 目录策略（`/jobs/*` 放开给搜索引擎，**封 GPTBot、ClaudeBot**） |
| 抽样 7 个岗位页解析 `__NEXT_DATA__` | `source` 字段取值、公司富化字段的有无、异常样本 |

技术栈旁证：Next.js pages router + SSR（`__N_SSP`）、antd、axios、Sentry、Vercel 环境变量、静态资源走 `static.jobright.ai`。
岗位 ID `6ada6b9803d2da7528914e13` 是 24 位十六进制，**结构完全等于 MongoDB ObjectId**（前 4 字节是秒级时间戳），解码后与入库时间吻合：

| 岗位 ID | 解码时间（+08） | 页面上 publishTime |
|---|---|---|
| `6a5208f3…` | 2026-07-11 17:12 | 2026-10-28（老记录被复用/重新发布） |
| `6a8e9fac…` | 2026-08-26 16:11 | 2026-12-04 |
| `6b15a48b…` | 2026-12-07 02:08 | 「1 day ago」 |

> 推论：岗位主存是文档库（MongoDB 或兼容实现），ID 时间有序 → 天然适合做增量水位线和去重主键。

---

## 2. 岗位数据：四条供给线

### 2.1 公司官网 / ATS 直爬（主干）

证据（详情页 `__NEXT_DATA__` → `dataSource.jobResult`）：

```jsonc
"source": 111,
"isCompanySiteLink": true,        // 标记这条岗位来自公司官网
"jobtargetEasyapply": false,      // 不是 JobTarget 来的
"jobtargetJobId": "",
"applicantsCount": 173,
"publishTime": "2026-12-05 10:05:07",
"repost": false,
"hiddenJob": false,
"isDeleted": false
```

前端 bundle 里还存在 `jobResult.applyLink` 与 `jobResult.originalUrl`（SSR 时不下发，登录/点击时才给），说明**每条岗位都保留了原始投递地址**，只是不白送给未登录访客。

7 个抽样岗位里 `isCompanySiteLink` 全为 `true`，`source` 取值为 `111 / 113 / 140 / 520 / 560 / 850`。这些值跨度到 850+，**更像"来源目录 ID"（每个 ATS / 招聘站点一个编号）而不是 0–9 的小枚举**；同样的 ID 会复用（Notion 和 Realm Alliance 都是 `113`）。这一点是推断，客户端代码里没有映射表。

### 2.2 LinkedIn

证据：

- 唯一的 `source: 1` 样本（Rokt）同时是唯一 `isCompanySiteLink: false` 的样本 → **`source=1` 高度指向 LinkedIn**（n=1，标为线索而非结论）。
- 公司对象里有 `linkedinCompanyId`（Rokt `1977526`、Notion `30898036`）、`isForceJobLinkedinVerify: true`。
- 公司 logo 全部是 `media.licdn.com` 的 CDN 地址。
- Referral 区块标题直接写 "Get Referral Via linkedIn"，`socialConnections` 里是 5 个真实员工，带 `linkedin.com/in/…` 链接和职位。

### 2.3 JobTarget（岗位分发网络的 B2B 供给）

字段：`jobtargetEasyapply`、`jobtargetJobId`、`jobtargetQuestionnaire`；bundle 里有 `JobTargetEasyApplyDrawer / JobTargetQuestions` 组件和 `tnt_apply_form_data` 本地缓存。
含义：来自 JobTarget 网络的岗位**可以在站内直接填表申请**（不用跳走），问卷题也一起带过来。这是一条付费/合作型供给线。

### 2.4 雇主 B2B 直投

bundle 里存在 `business.jobright.ai`（雇主端）、`isDirectApplyJob`、`isTnt`、`tob_tnt_direct_apply_click` 埋点。说明一部分岗位是雇主自己在 Jobright 侧投放的直投岗 —— 这类岗位的"新鲜度"和"独家"是爬虫拿不到的。

### 2.5 去重与生命周期治理

| 字段 | 作用 |
|---|---|
| `jobHashedId` | 哈希去重主键（标题+公司+地点归一后取哈希） |
| `repost` | 同一条 JD 被重新发布（重复投递识别） |
| `isDeleted` / `hiddenJob` | 下架/隐藏，但页面仍可访问（SEO 长尾） |
| `validThrough` | JSON-LD 里的过期时间（Rokt：发布 2026-12-05 → 过期 2027-01-05，约 31 天） |
| `isForceJobLinkedinVerify` | 强制回 LinkedIn 复核是否还在招 |

这解释了"为什么看起来什么岗位都能搜到"：**下架不等于删除**，只是 `isDeleted=true` + 前端提示，URL 继续吃搜索流量。

---

## 3. 签证支持：唯一真正"有含金量"的那块

### 3.1 三态标签的实际口径（他们自己写死的定义）

H1B 列表页原文：

> **H1B Sponsored**：This job explicitly states that H1B sponsorship is supported.
> **H1B Sponsor Likely**：While this job description doesn't mention H1B sponsorship, the company has a history of sponsoring similar roles in the past three years.

再加一类反向标签（抽样里出现在国防承包商身上）：
`No H1B` / `U.S. Citizen Only` / `Security Clearance Required`。

### 3.2 数据源：美国劳工部 LCA 公开数据

详情页 H1B 区块原文：

> Rokt has a track record of offering H1B sponsorships. **Please note that this does not guarantee sponsorship for this specific role.** Below presents additional info for your reference. **(Data Powered by US Department of Labor)**

对应字段（`companyResult`）：

```jsonc
"h1bAnnualJobCount": [ {"count":45,"year":"2026"}, {"count":24,"year":"2025"},
                       {"count":20,"year":"2024"}, {"count":12,"year":"2023"},
                       {"count":12,"year":"2022"}, {"count":10,"year":"2021"},
                       {"count":1,"year":"2020"} ],
"h1bTitleDistribution": [ {"count":71,"title":"Engineering and Development"},
                          {"count":16,"title":"Sales"}, ... ]
```

这就是 **DOL OFLC 的 LCA 季度披露数据**（Labor Condition Application Disclosure Data，按财年/季度发布 Excel/CSV）：
字段含雇主名、SOC 代码、SOC 名称、职位、工作地点、工资、认证状态、决定日期、签证类别（H-1B / H-1B1 / E-3）。

他们做的事等价于：
1. 下载全部季度 LCA 文件（FY2020–FY2026）；
2. 按雇主聚合 → 年度计数（`h1bAnnualJobCount`）；
3. 按 SOC 映射到自建岗位大类（`h1bTitleDistribution`，如 "Engineering and Development"）；
4. 公司级"是否赞助过" → 落到岗位级 `isH1bSponsor` + "H1B Sponsor Likely" 标签。

补充源（可用于交叉验证）：USCIS **H-1B Employer Data Hub**（FY2009–FY2026 Q4，按财年/雇主/城市/州/NAICS 聚合，按雇主税号后四位标识）—— 已确认该页仍在线。

### 3.3 为什么这套做法"看起来很全"

- LCA 是**申请**数据，覆盖面远大于实际获批，所以几乎每家中大型公司都能被标成 "Likely"，用户观感就是"全"。
- 联邦承包商体系（Clarity / Leidos / Probity / Tiber）会被 JD 里的 clearance + citizen 要求反向打成 `No H1B`，形成"该有的有、不该有的也没有"的错觉。
- 公司级历史 + 岗位级 JD 文本双通道，覆盖了"JD 没写"这个最大空洞。

### 3.4 它的真实短板（取证中直接抓到）

| 现象 | 证据 | 结论 |
|---|---|---|
| 大厂历史为空 | Leidos（`companyId 8238391`）`h1bAnnualJobCount` 为**空**，可 Leidos 是全美最大 H-1B 雇主之一 | DOL 雇主名 → 公司实体的**归一化失败**（"Leidos, Inc." / 子公司 / 地址差异） |
| 标签不自洽 | Brim Financial `isH1bSponsor: true`，但 `recommendationTags` 是空、历史也是空 | 判定与展示两条链路没对齐 |
| 计数不可当岗位数看 | 同一岗位的 applicant 数是分桶（列表页显示 "Less than 25 applicants"） | 前端展示做过降精度处理 |

**这就是最有价值的结论：这条数据链的门槛不在"有没有数据源"，而在"公司实体归一化 + 置信度"。**

---

## 4. 公司信息：三家外部数据商 + 一层 LLM

详情页原文直接署名：**"Company data provided by crunchbase"**。字段与来源一一对得上：

| 字段 | 来源 |
|---|---|
| `fundraisingTotalFunding`（$822M）、`fundraisingCurrentStage`（Late Stage）、`fundraisingKeyInvestors`、`fundraisingLatestRounds[]`（轮次/日期/金额/投后估值/领投） | **Crunchbase** |
| `companyCrunchbaseURL`、高管头像 `images.crunchbase.com/...` | **Crunchbase** |
| `companyLinkedinURL`、`linkedinCompanyId`、`companySize`（501-1000 employees）、logo（`media.licdn.com`） | **LinkedIn** |
| `grating`：`{rating:3.5, count:241, url: glassdoor.com/Overview/Working-at-Rokt-EI_IE848993…}` | **Glassdoor** |
| `pressReferences[]`：Built In、PR Newswire、Retail Insight Network + 日期 | 新闻/RSS 抓取 |
| `gptShortDescription`、`companyGptCategories`、`companyRecommendationTags`（"Unicorn with $4.5B valuation"） | **自家 LLM 生成的摘要/分类/标签** |
| `companyCategories`（原生分类串）| Crunchbase 行业分类 |

所以公司侧不是自建库，而是**买/接 3 家数据商的字段，再用 LLM 压成一句话简介和标签**。`Unicorn ($4.5B val.)`、`Raised $158M`、`Early Stage` 这类展示徽章全部由融资字段推导。

---

## 5. 为什么"这么全"——机制拆解

1. **广度：多源叠加**。ATS 直爬（可无限扩 board）+ LinkedIn（覆盖自建站没有的中小公司）+ JobTarget（分发网络）+ 雇主直投（独家）。单源都不可能到 800 万。
2. **深度：一条"公司主数据"把四个域缝起来**。岗位、融资、DOL 历史、Referral 人脉全部挂在同一个 `companyId` 上。`companyId`（7 位数字）与 `linkedinCompanyId` 并存，说明他们做了实体对齐表。
3. **结构化：LLM 把 JD 拆成可筛选字段**。`jobNlpTitle`、`jobSeniority`（New Grad）、`jdCoreSkills[]`（含 `score:3`、`type:hard_skill`）、`qualifications.mustHave/preferredHave`、`detailQualifications.{yoe,education,hardSkill,softSkill}`、`minSalary/maxSalary`、`workModel`（Onsite/Hybrid/Remote）、`isWorkAuthRequired`、`isCitizenOnly`、`isClearanceRequired`。**没有这层，800 万岗位就只是 800 万段文本，做不了筛选和匹配。**
4. **时效：状态机而非 CRUD**。`publishTime / validThrough / repost / isDeleted / hiddenJob / isForceJobLinkedinVerify`，加上岗位 ID 时间有序，天然支持"今日新增 40 万"这种口径。
5. **分发：SEO 程序化页面**（`/jobs/{slug}-jobs-in-united-states` 这类，单页 751 KB）+ `robots.txt` 对普通搜索全开、对 GPTBot/ClaudeBot 关 `/jobs/` —— 既吃 Google 流量，又不给 AI 白嫖。
6. **闭环：C 端 300 万用户反哺供给**。用户点击/投递/反馈形成匹配分（`recommendationScores`、`skillMatchingScores`），招聘方看到流量愿意直投，供给进一步变全。

---

## 5.5 工程侧：他们到底怎么做到的（第二轮取证）

第二轮不看页面文案，看**证书透明度日志 + 子域指纹 + 公开网关端点 + 前端 API 命名空间**。这一层能说明"800 万岗位"是怎么被工程化出来的。

### 5.5.1 93 个子域 = 一张架构图（来自 crt.sh，公开信息）

他们自己也不否认，在官方博客里直接写了：

> **Massive Job Inventory**：Over 8 million live job postings currently and ~400,000 fresh listings added every day, **aggregated from LinkedIn, Indeed, company career pages, and more**.
> （`/blog/is-jobright-legit/`，2025-06-18）

证书日志里的 93 个域名把它拆成了可执行的服务矩阵（以下均为**域名推断**，非官方声明）：

| 层 | 域名 | 说明 |
|---|---|---|
| 网关 | `api.jobright.ai`（200，Next.js）、`swan-api.jobright.ai`（404）、`status.jobright.ai`（返回 `no Route matched with those values`） | 最后那句是 **Kong 网关**的签名式报错；`/swan/*` 走网关转发到后端 |
| 采集 | `proxy`、`flaresolverr`、`ghost-job-server`、`job-info-service`、`form-parser`、`lang-detect` | `flaresolverr` 是**绕过 Cloudflare 挑战**的开源代理服务；`ghost-job` = 幽灵岗位识别；`form-parser`/`lang-detect` = 表单与语言解析 |
| 检索/召回 | `retrieval-server`、`milvus-attu-prod`、`embedding-proxy`、`emb-server`、`skill-embedding-server`、`title-embedding-server(-v3)`、`title-only-taxonomy-server`、`education-match-server`、`rec-model-server`、`company-search`、`location-search` | **Milvus 向量库 + 多套专用 embedding 服务 + 推荐模型服务**；`djl-*` 前缀指向 Java（DJL）实现 |
| 排序 | `qwen-rerank`、`qwen-rerank-v2`、`qwen-rerank-lora`、`qwen-rerank-push`、`cpp-api` | 自托管 **Qwen 重排模型**（含 LoRA 版本），另有 C++ 排序服务 |
| LLM | `qwen-chat`、`qwen-chat-prod-9b`、`orion-agent`、`ai-coach`、`ai-interview`、`retell-custom-llm` | 9B 级 Qwen **自托管**推理 + Orion Agent + Retell 语音面试 |
| 业务 API | `swan-api`、`swan-task`（异步任务）、`dove-api`、`gull-api`、`owl-api`、`falcon-api`、`ups-api`、`hawk`、`atlantis` | 代号式业务服务，`swan-task` 说明 LLM 长任务是**队列 + 轮询**（前端确实在轮询 `/diagnose/status`） |
| 商业/内部 | `business`、`metabase`（BI）、`intern-list`（姊妹站）、`t`/`visit`（追踪）、`codex-slack`/`github-agent-reviewer`（内部 AI 研发工具） | 内部也用 AI 做 code review |

外部可达性实测：`api` 返回 200，`swan-api` 404，`ghost-job-server` 503，其余内部服务**连接超时**（只在内网/VPC 里监听）。**域名本身就是证据，能不能连上不影响结论。**

### 5.5.2 他们把自己的 API 做成了 OAuth 2.0 + MCP 服务

`/.well-known/oauth-authorization-server` 是公开返回的：

```json
{
  "issuer": "https://jobright.ai",
  "authorization_endpoint": "https://jobright.ai/oauth/authorize",
  "token_endpoint": "https://jobright.ai/swan/oauth/token",
  "registration_endpoint": "https://jobright.ai/swan/oauth/register",
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_methods_supported": ["none"],
  "code_challenge_methods_supported": ["S256"],
  "scopes_supported": ["profile:read","profile:write","jobs:read","jobs:write",
                       "resume:read","resume:write","applications:write"]
}
```

配套 `/.well-known/jwks.json` 的 `kid` 是 **`mcp-ec-2026-12`**（ES256 / P-256），子域里有 **`mcp.jobright.ai`**。

翻译：**他们把岗位库做成了一个 MCP Server**，支持动态客户端注册（DCR）+ PKCE 公共客户端，让 ChatGPT / Claude / Cursor 这类 agent 直接 `jobs:read`。这是 2026 年新增的**分发渠道**——数据不再只卖给人，也卖给 agent。

> 安全提示（只是观察，未做利用）：`token_endpoint_auth_methods_supported: none` + 开放注册端点是标准 MCP 做法，但意味着**任意第三方都能注册客户端并拉起授权页**。要不要收紧是他们的选择，不是漏洞。

### 5.5.3 前端 API 命名空间暴露的 9 条产品线

从 36 个 JS chunk 里抠出 211 个内部路径，全部挂在 `/swan/` 下。挑关键的：

| 路径 | 说明 |
|---|---|
| `/swan/recommend/{search,visitor-search,visitor-list/jobs,similar/jobs,count-filter-jobs}` | 登录态 / 游客态**两套检索管线** |
| `/swan/filter/suggestion/{titles-v3,companies,skills,industries-v2,cities}` | 自动补全**不是前缀匹配**，背后就是 5.5.1 里那批 embedding 服务 |
| `/swan/import/job`、`/swan/import/job-by-url`、`/swan/import/job-by-url/status` | **用户贴一个 URL，他们当场解析入库**——长尾站点不用预先爬全 |
| `/swan/easyapply/submit`、`/swan/greenhouse/submit`、`/swan/greenhouse/runtime-config`、`/swan/job/direct-apply-v2` | 按 ATS **一家一个适配器**（Greenhouse 先做），这是"一键投递"的真相 |
| `/swan/resume-tailor/*`（27 个）、`/swan/resume-rewriter/diagnose/*`（10 个） | 简历改写是**异步任务 + 轮询 + diff + 重新生成** |
| `/swan/email/linkedin-to-email`、`/external-linkedin-to-email`、`/swan/referral/host`、`/swan/profile/refresh-linkedin` | Referral 要的不是"人名列表"，是**把人变成可触达的邮箱** |
| `/swan/payment/*`（15 个，含 winback / thanksgiving 促销） | 变现实验密度极高 |
| `/swan/share/job/link`、`/batch` | 分享即 SEO |

### 5.5.4 存储与实体：MongoDB 实锤，公司表是 2023-05-27 一次性灌进去的

列表页 SSR 的 `companyResult` 里直接有字段：

```jsonc
"companyId": "7450722",
"mongoId": "6471401abeedf3f09ce6957a",   // ← 字段名就叫 mongoId
```

把 20 家公司的 `mongoId` 解时间戳，得到一条非常干净的结论：

| 时间 | 公司数 |
|---|---|
| **2023-05-27** | 12 家（Rokt / BAE / Visa / Leidos / Notion / Viasat / Tiber / Visionist / WonderBotz / CSC / Vetegrity …） |
| 2023-06-02 | 2 家（Clarity / Probity） |
| 2024-05-13 / 06-12 / 09-11 | 各 1–2 家 |
| 2026-01-17 | 1 家（SkillBench） |

**同一天、同一秒级簇** = 一次批量导入（vendor dump 或大批量公司页抓取）。之后才是增量补录。

而且每家公司身上挂着**三套键**：`mongoId`（自家）、`companyId`（7–10 位数字，来源未证实）、`linkedinCompanyId`（LinkedIn）。

注意 `companyId` 不是 LinkedIn ID：BAE 是 `43061` 而 LinkedIn 是 `1882`，Visa 是 `640099` 而 LinkedIn 是 `2190`。**他们自己维护了一张公司主表，并把外部 ID 全部挂上去**——这正是"公司信息为什么能拼起来"的物理载体。

### 5.5.5 签证字段的原始枚举

列表接口（未登录可见）里，每个岗位带一个 `h1BStatus`，20 条抽样**全部是 `"Past Sponsorship"`**：

```jsonc
{"jobId":"6ada6b98…","h1BStatus":"Past Sponsorship","applyLink":"…?utm_source=1014"}
```

也就是说 UI 上的 "H1B Sponsor Likely" = `Past Sponsorship` 的人话翻译，而 JD 里明说的那种（`isH1bSponsor` + 明示文案）是另一条链路。**两套字段、两个来源，UI 合并成一个标签**——和我们 `job-card-v2` 的 `explicit / likely` 是同一个设计。

顺带拿到两个真实规模：该岗位搜索 `totalJobs=363`；H1B 过滤下 "Software Engineer" `total=2297`。

### 5.5.6 排序里有"付费加权"

列表项带 `jobNotes`：

```jsonc
"jobNotes": {"boostedFactor": 6.9375, "rankScore": 6.9375}
```

Rokt 那条 `boostedFactor=6.94`，其余全部在 `0.80–1.0` 区间。**雇主可以在 B 端买曝光**，这解释了 `business.jobright.ai` 的商业模式，也解释了为什么头部岗位总在前面。

### 5.5.7 SEO 面有多大

| 资产 | 数量 |
|---|---|
| taxonomy 程序化页（`/jobs/{slug}`，如 `/jobs/backend-engineer`） | **4,548** |
| 城市维度（`/swan/filter/open/cities` 公开返回，无需登录） | **19,206 个 "City, ST"，覆盖 52 个州/属地** |
| Next.js 路由 | **124**（含 20+ 个免费工具页、`/compare/[slug]`、`/minisites-jobs/[...slug]`） |
| 首页自述 | 8,000,000+ 岗位 / 400,000+ 日增 / 3,000,000 用户 |

那个 cities 接口的返回体也暴露了他们的 API 信封：`{"success":true,"errorCode":10000,"errorMsg":null,"result":[…]}`——全站统一。

---

## 6. 对 Liorvix 的对照与落地

### 6.1 现状（本仓库，据 `docs/job-acquisition-progress.md` 与代码）

- 已有：`jobs_v3` 55.3 万行 / active 43.2 万；上游 ATS 3,050 board / 25.8 万 OPEN；`sponsorship` 字段 + `field_evidence` 证据链。
- 已有同款三态模型：`src/lib/job-card-v2.ts` 里 `explicit / likely / 未注明`，且带 `company_sponsorship_history?: { similarRolesLastThreeYears }`。
- **缺的正是数据**：全仓库只有 `preview` 页面写死 `similarRolesLastThreeYears: 3`，没有任何真实历史表，也没有 DOL/USCIS 接入。

也就是说：**UI 契约已经和 Jobright 对齐了，缺的是第 3.2 节那一段管道。**

`docs/MASTER-PLAN.md` §4.3 对标矩阵里，这一行正是「赞助双态（明示 / 历史）✅ vs 🔴，目标 01-11」，对应 W1c 的 DoD「赞助双态有真实 `likely` 样本」。**第 3.2 节就是这条 DoD 的数据来源答案。**

### 6.2 建议的三步（按投入产出排）

**P0 · 接 DOL LCA，把 `company_sponsorship_history` 变成真表**

- 源：DOL OFLC 季度披露文件（FY2022 Q1–FY2026 Q4 起步，按需回溯到 FY2020）；USCIS H-1B Employer Data Hub 做交叉校验。两者都是美国政府公有数据，无授权风险。
- 表（建议放上游或 Supabase，二选一，别两处都写）：

```sql
create table company_sponsorship_history (
  company_key        text primary key,   -- 归一化后的公司键（与 jobs_v3.company 对齐）
  display_name       text not null,
  fiscal_year        int  not null,
  lca_total          int,                -- LCA 提交数
  lca_certified      int,                -- 认证通过数
  soc_top            jsonb,              -- [{soc, soc_title, count}]
  worksite_states    text[],
  source             text,               -- 'dol_lca' | 'uscis_hub'
  match_confidence   numeric,            -- 见下
  updated_at         timestamptz default now()
);
```

- 归一化（这是成败点，参照 Leidos 踩坑）：去法律后缀（Inc./LLC/Corp./Ltd.）→ 别名/DBA 表 → 用「州 + 城市 + SOC 分布」做二级校验 → 输出 `match_confidence`。**低于阈值宁可不标"likely"，也不要标错**（本项目 `job-card-v2` 对 "未注明" 已有正确兜底）。
- 展示口径照抄 Jobright 的话术边界：公司层面历史 + 明确写「不保证该岗位赞助」+ 标注数据年份区间。

**P1 · JD 层三态标签补齐证据**

- `explicit`：JD 明说 "we sponsor / visa support / H-1B transfer"。
- `no`：出现 citizen only / clearance / "no sponsorship now or in the future"（注意排除 "we do offer sponsorship" 这种反例）。
- 每条都写进 `field_evidence`，前端可点开看原文句子 —— 这是 Jobright 没做、我们可以做的差异化。

**P2 · 公司富化（备查，当前不排期）**

- 先对齐计划：§4.3 已把「公司页 / 融资 / 新闻」标为 **冻结、不做**。以下仅作渠道备查，不进入排期。
- Crunchbase 的 ToS 明确禁止抓取，是**授权/付费**项；LinkedIn 登录态数据抓取在美国判例上仍有争议（公开页面的判例趋势相对宽松，但合同违约风险始终存在）。
- 免费可用的替代：公司官网 About/Careers、SEC EDGAR（美股公司 10-K/DEF 14A）、Wikidata/OpenCorporates（实体与别名）、公司新闻 RSS。融资轮次可以用公开新闻 + 官网替代 Crunchbase 的付费字段，覆盖率会低一截，但零授权风险。
- Referral 人脉：**走用户授权导入**（用户自己上传 LinkedIn 连接、或 OAuth），不要做"公司员工列表"的批量抓取。

### 6.3 合规红线（明确写死）

| 动作 | 结论 |
|---|---|
| 抓 DOL / USCIS 数据 | ✅ 公有领域，可商用 |
| 抓公司官网/ATS 招聘页 | ⚠️ 看各站 ToS 与 robots；本项目已有合规流程，沿用 |
| 抓 Crunchbase | ❌ ToS 禁止；要就用 API |
| 抓 LinkedIn 公开页 | ⚠️ 高风险（ToS 违约 + 判例不确定），不做批量 |
| 抄它的 "H1B Sponsor Likely" 话术 | ✅ 可以，但必须带"不保证该岗位"免责 + 数据年份 |

---

## 7. 检查点

- 抽查 3 条结论可复现：`__NEXT_DATA__` 里的 `h1AnnualJobCount`、页面 HTML 里的 "Data Powered by US Department of Labor"、详情页底部 "Company data provided by crunchbase"。
- 第二轮取证全部可复现：
  - `https://crt.sh/?q=%25.jobright.ai&output=json` → 93 个子域（公开 CT 日志）
  - `https://jobright.ai/.well-known/oauth-authorization-server` 与 `/.well-known/jwks.json` → MCP OAuth 元数据、`kid=mcp-ec-2026-12`
  - `https://api.jobright.ai/swan/filter/open/cities` → 19,206 条城市（无需登录）
  - `https://jobright.ai/blog/is-jobright-legit/` → 官方自述 "aggregated from LinkedIn, Indeed, company career pages, and more"
- 子域清单里的服务**没有做任何利用性访问**：只对根路径发过 HEAD/GET，内部服务全部超时（内网）。
- DOL 官方页从我这条出口访问返回 **403（Akamai 拦截）**，不代表页面不存在；USCIS H-1B Employer Data Hub 已验证 200 且数据覆盖 FY2009–FY2026 Q4。
- LCA 披露文件的具体下载地址在各财年页面上按季度挂出，接管道时以官网当期链接为准，不要硬编码。

## 8. 回滚

本次只产出本文档与 `tmp/` 下的抓取副本（`tmp/*.ps1`、`tmp/js/`、`tmp/*.html`、`tmp/*.json`），未改动任何源码/配置/数据库。回滚 = 删除 `tmp/` 与本文档。

---

当前:jobright.ai 数据管线 / 第一轮拆四源与签证链，第二轮拆到工程层（93 子域 / Milvus+自托管 Qwen / MCP-OAuth / MongoDB 公司主表 / 4,548 SEO 页），产出 `docs/research/jobright-data-pipeline-2026-12.md` / 下一步：把「DOL LCA → company_sponsorship_history」挂到 MASTER-PLAN §4 W1c（赞助双态真实 likely 样本，目标 01-11），先做实体归一化 + 置信度，再建表回填
