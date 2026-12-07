# Jobright 深挖 Vol.2：产品、商业、增长与「反面教材」

> 第一份（`jobright-data-pipeline-2026-12.md`）拆的是**数据从哪来**；这一份拆**它靠什么赚钱、靠什么涨、哪些地方不该学**。
> 取证时间：2026-12-07。样本：job 详情页完整字段字典（54 + 27 字段）、`/employers/pricing`、`/legal/privacy`、`/job-autofill`、竞品 sitemap、响应头。
> 性质：调研记录，不是排期计划。

---

## 0. 一句话

**它已经不是"求职者用的招聘网站"了。** 2026 年的它把 C 端当获客池（300 万用户），真正收钱的是 B 端「AI Recruiter」——**$499/recruiter/月，按岗位计**。岗位库不是产品，是喂给两边模型的燃料。

---

## 1. 商业模型：从"帮人找工作"到"卖 AI 猎头"

`/employers/pricing` 原文：

> **A recruiter for every role. At a fraction of the cost.**
> 一个 recruiter = 一个在招岗位：$499 / recruiter / month，单岗单 recruiter，招满就换下一个岗位。
> 交付："First 10 matches in 24 hours, then 10–20 a week."
> 流程：① 在 **3M 自家用户 + 200M profiles beyond** 里找人 → ② **验证真实性**（身份 / 工作经历 / 简历准确性）→ ③ **以 Jobright 品牌代发 outreach** → ④ 用每一次 accept/reject/hire 学你公司的招聘偏好。

四个可学习点：

1. **按"岗位"计价，不按席位**。$499/月/岗，招满即释放——比传统猎头（首年薪资 20–25%）便宜两个数量级，比 ATS 订阅更贴近"结果"。
2. **他们敢替客户发 outreach**，用的是自己品牌。这要求候选人体验足够干净，否则品牌会被反噬。
3. **"200M profiles beyond"** 说明他们除了自家 300 万用户，还接了外部候选人数据（未披露供应商）。这一层我们短期不要碰——数据授权链条太长。
4. **每个 accept/reject 都是训练信号**。这是一个把 C 端行为直接转成 B 端模型资产的结构，不是"顺手做的埋点"。

C 端这边：`/swan/credit/balance-v2`、`/swan/payment/price-v2` —— 价格由服务端下发（前端没有硬编码金额），说明定价是**可远程调参的实验变量**，不是文案。

---

## 2. 产品矩阵：9 条线，全部有 API 证据

| 线 | 关键路径 | 判断 |
|---|---|---|
| 岗位发现 | `/swan/recommend/*`、`/jobs/explore`、`/top-jobs` | 双管线（登录 / 游客） |
| 匹配打分 | `recommendationScores`、`skillMatchingScores`、`industryMatchingScores` | 分数是**服务端算好下发**的，前端只展示 |
| 简历改写 | `/swan/resume-tailor/*`（27 条） | 见 §3.2，最值得学 |
| 简历诊断 | `/swan/resume-rewriter/diagnose/*`（10 条） | 异步 + 轮询 + 分段问题单 |
| 自动填表 | `/swan/autofill/*`、`/swan/easyapply/submit`、`/swan/greenhouse/submit` | 按 ATS 一家一个适配器 |
| 求职追踪 | `/tools/job-tracker`、`/swan/job/applied/*` | 从"投递"升级成"CRM" |
| 面试/教练 | `ai-coach`、`ai-interview`、`retell-custom-llm`、`/voice-chat` | 语音面试（Retell 托管） |
| Referral | `/swan/referral/host`、`/swan/email/linkedin-to-email` | 要的不是人名，是**能发出去的邮箱** |
| 招聘端 | `business.jobright.ai`、`/fake-candidate-detection` | 卖 AI 猎头 + 候选人反诈 |

自述成绩（`/job-autofill`）：**"10 million Applications Autofilled"**、5 hrs/week saved、10x faster。

---

## 3. 这轮才挖到的两个关键机制

### 3.1 Gmail 验证码集成——"一键投递"能不能真跑通的分水岭

Privacy §17 原文：

> If you choose to connect your Gmail account, Jobright accesses your inbox **solely to locate verification-code emails sent by employers' applicant tracking systems (for example, Greenhouse)** and to extract the one-time code needed to complete a job application you initiated. We do not read, store, or analyze any other email content… OAuth tokens are stored encrypted and are deleted when you disconnect.

**为什么这招狠**：大多数 ATS 投递流程在中途会往邮箱发一个 6 位验证码。自动填表填到最后一页就卡在这里——机器人过不去。他们的解法不是识别验证码，而是**读自己用户的邮箱**，且范围写死"仅 ATS 验证码邮件"。

这是"自动化投递"真正落地的**最后一公里**，也是所有同类产品（Simplify / LazyApply / LoopCV）都要解决的一题。

**合规边界（必须照抄的部分）**：
- 只读匹配到的验证码邮件，其余不读不存；
- OAuth token 加密存储，断开即删并 revoke；
- 明示遵守 Google API Services User Data Policy 的 Limited Use；
- 用户显式 opt-in，不是默认开启。

### 3.2 简历改写 = diff + 分段重生成 + 预期分数

`/swan/resume-tailor/*` 的调用顺序暴露了它的设计：

```
prep → keywords-classification → expect-score → overview
     → diff / new-diff → save-section（逐段保存）
     → regenerations/（单段重生成）
     → reviews/（审核态）
```

对比一下：**大多数产品是"整体重写一遍"**，用户拿到一份陌生简历，不敢用。
他们的做法是：先算**预期匹配分**，再给**逐段 diff**，用户只接受想接受的那几段，单段不满意就 `regenerations/` 重跑那一段。

我们的 `/optimize` 现在是整篇产出。**改成 diff + 分段接受 + 单段重跑，是体验上性价比最高的一次升级**，而且不需要换模型。

---

## 4. 完整字段地图（设计参照）

详情页 SSR 下发的字段：**job 54 个、company 27 个**。值得抄的分类方式：

```
jobResult(54):
  标识      jobId, jobHashedId, source, repost, isDeleted, hiddenJob, isToB
  标题/层级 jobTitle, jobNlpTitle, jobSeniority, firstTaxonomy, jobTaxonomyV3
  地点/模式 jobLocation(s), countryCode, lat, lng, isRemote, workModel
  薪资      minSalary, maxSalary, salaryDesc
  时间      publishTime, publishTimeDesc, internHireDate
  结构      jobSummary, jdResponsibilitySummary, coreResponsibilities[],
            qualifications{mustHave,preferredHave},
            detailQualifications{mustHave,preferredHave},
            jdCoreSkills[{skill,score,type}], skillSummaries[], educationSummaries[],
            benefitsSummaries[], whyJoinUs
  资格信号  isH1bSponsor, isWorkAuthRequired, isCitizenOnly, isClearanceRequired,
            minYearsOfExperience, employmentType
  投递      isCompanySiteLink, jobtargetEasyapply, jobtargetJobId, jobtargetQuestionnaire,
            jobRecruiter, jobRecruiterProfileUrl
  打分      recommendationScores[], skillMatchingScores, industryMatchingScores,
            recommendationTags[], jobTags[], applicantsCount
  人脉      socialConnections[]

companyResult(27):
  标识      companyId, linkedinCompanyId, companyName
  画像      companySize, companyFoundYear, companyLocation, companyURL,
            companyTwitterURL, companyLinkedinURL, companyCrunchbaseURL,
            companyCategories, companyDesc, gptShortDescription, companyGptCategories,
            companyRecommendationTags
  融资      fundraisingCurrentStage, fundraisingTotalFunding,
            fundraisingKeyInvestors, fundraisingLatestRounds[], leadership[]
  评价      grating{rating,count,url}
  赞助      h1bAnnualJobCount[], h1bTitleDistribution[]
  来源标记  isTnt, isAgency, isForceJobLinkedinVerify
```

三个设计上的讲究：

1. **`jobNlpTitle` 与 `jobTitle` 分开存**——原始标题保留给用户看，NLP 归一化标题给检索用。我们如果只存一个，检索和展示必然打架。
2. **`firstTaxonomy` + `jobTaxonomyV3` 并存**——分类体系在演进（v3），但老字段不删，做平滑迁移。
3. **`socialConnections` 挂在 job 上而不是 company 上**——因为人脉是"为了这个岗位"推荐的，不是"这家公司所有人"。

---

## 5. 增长工程：一套组合拳

| 资产 | 数量 | 作用 |
|---|---|---|
| taxonomy 程序化页 `/jobs/{slug}` | **4,548** | 吃"xxx jobs"长尾 |
| 城市维度（公开 API） | **19,206** | 组合出 city × role |
| 竞品对比页 `/compare/{slug}` | **11** | 抢"[竞品] alternative"搜索 |
| 博客 | 16 篇（多篇是数据报告） | 品牌 + 外链 |
| 免费工具 `/tools/*` | 20+ 个 | 纯获客漏斗 |
| 姊妹站 `intern-list.com` | — | 实习垂类分流 |
| `/minisites-jobs/[...slug]` | — | 白标岗位页（合作方） |

竞品名单（`sitemap-comparison.xml`）：**AIApply、Careerflow、Huntr、JobCopilot、Jobscan、LazyApply、LoopCV、Scale Jobs、Simplify、Sonara、Teal**。

**这 11 个页面几乎是零成本的 SEO 资产**：一页 2000 字对比表 + 截图，长期吃 "jobscan alternative" 这类高意图流量。我们完全可以做——而且我们有一个他们没法写的角度：**"我们的赞助标签带证据，他们没有"**。

### robots.txt 的策略很有意思

```
Allow: /h1b-jobs /jobs/* /tools/* /blog/*
Disallow: /api/ /matching /jobs/recommend
User-agent: GPTBot     → Disallow: /jobs/
User-agent: ClaudeBot  → Disallow: /jobs/
```

翻译：**欢迎 AI 爬虫读营销页（好让 ChatGPT 记住品牌），但库存数据不给**。这是 2026 年很聪明的"AI-SEO + 护城河"两手棋。

---

## 6. 反面教材：他们做得不好的地方

| 问题 | 证据 | 我们该怎么做 |
|---|---|---|
| 安全响应头缺失 | 只有 `strict-transport-security: max-age=15724800`；**无 CSP、无 X-Frame-Options、无 X-Content-Type-Options、无 Referrer-Policy** | 三条都加上，CSP 至少 `frame-ancestors 'none'` |
| 技术栈泄露 | `x-powered-by: Next.js` | 关掉 |
| OAuth 动态注册全开 | `token_endpoint_auth_methods_supported: ["none"]` + 开放 `registration_endpoint` | 我们做 MCP 时加 client 白名单 |
| SEO 页极重 | 岗位列表页 **751 KB** HTML | 我们 W3 DoD 要求 LCP < 2.5s，别学 |
| 内部服务名全部暴露 | 93 个子域写在证书里，包括 `milvus-attu-prod` | 内部服务走通配符证书或内网域名 |
| 公司实体归一化有洞 | Leidos 的 H-1B 历史为空 | 见 Vol.1 §6.2 |

> 顺带一句：privacy §18 写"**We do not bypass technical access controls**"，而子域里躺着 `flaresolverr`。这不是我要指控什么，而是提醒——**声明和行为不一致本身，就是合规风险的来源**。我们做任何采集，都别让自己陷入这种别扭。

---

## 7. 对我们最有价值的 5 条（可直接排期）

| # | 做法 | 成本 | 为什么值得 |
|---|---|---|---|
| 1 | **简历改写改 diff + 分段接受 + 单段重跑 + 预期分** | 3–5 天 | 不换模型就能显著提升可用性，直接对标 `/optimize` |
| 2 | **竞品对比页**（先写 3 篇：Jobscan / Simplify / Teal） | 1 天 | 零成本长期 SEO |
| 3 | **Gmail 验证码接入**（严格限定 scope） | 5–7 天 | 自动投递的最后一公里；需先法务确认 Limited Use 表述 |
| 4 | **`jobNlpTitle` / `jobTitle` 双字段 + 分类版本并存** | 1 天（迁移） | 检索和展示解耦，后期不返工 |
| 5 | **免费工具矩阵**（先做 3 个：简历评分 / JD 匹配度 / 薪资查询） | 3–5 天 | 获客漏斗，且每个都能独立索引 |

第 3 条建议放最后做，并且**先只对"我们自研投递流程"开放**，不要一上来就接第三方 ATS 的验证码。

---

## 8. 检查点

- `/employers/pricing`：$499/recruiter/month、3M + 200M 的原话可复现。
- `/legal/privacy` §17（Gmail）、§18（公开信息）可复现；公司主体 **Jobright Inc., 3120 Scott Blvd, Santa Clara, CA 95054**。
- 字段字典来自 `__NEXT_DATA__`，54 / 27 个字段按上述脚本可重跑。
- 响应头：`curl -I https://jobright.ai/` 只应看到 HSTS 与 `x-powered-by`。
- 竞品名单来自 `https://jobright.ai/sitemap-comparison.xml`。

## 9. 回滚

本次仍只产出文档与 `tmp/` 下抓取副本，未改源码、未改库。回滚 = 删除 `tmp/` 与本文档。

---

当前:Jobright 产品与商业侧 / 已挖到 AI Recruiter $499/岗/月、Gmail 验证码集成、diff 式改写、54+27 字段字典、11 个竞品对比页与 6 条反面教材 / 下一步：优先做「简历改写 diff 化」和「竞品对比页」，这两件不依赖任何新数据源
