# 竞品调研：AI 选岗（AI 岗位匹配）到底怎么做、值不值得做

> 取证 2026-12-14。官方页面直抓 + 本项目既有 API 级取证。
> **局限**：本机 `web_search` 端点 404；Reddit / Trustpilot / Teal / Handshake / LazyApply 被 Cloudflare 或网络策略阻断，**用户口碑一手证据缺失**，凡涉差评标「未取证」，不推测。

---

## 1. 一句话结论

**没有一家把「AI 选岗」当付费卖点——它是免费引流钩子；收钱的是代投递、简历过 ATS、签证过滤这些决定「能不能进面试」的硬环节。我们应把它降级为「免费钩子 + 硬过滤器」，砍掉 LLM 逐条打分的算力叙事，差异化押在 sponsor 证据链。**

---

## 2. 竞品逐家拆解

| 产品 | 匹配机制 | 输出 | 匹配收费 | 商业模式 |
|---|---|---|---|---|
| **Jobright** | **向量召回 + 规则过滤 + 排序模型** | 服务端算好的分数数组 + 排序列表 + 每日推荐 | 否 | **B 端 AI 猎头 $499/岗/月**；C 端 300 万用户当漏斗 |
| **Simplify** | 画像/偏好匹配 + 人工策展榜单 | 免费每日匹配 + curated lists | **否，明写免费** | **按成功提交扣 credit** + 雇主付费 |
| **Huntr** | **完全没有选岗** | — | — | 简历工具 + tracker + 高校/训练营 B2B |
| **Jobscan** | 关键词/ATS 匹配率诊断（简历 vs JD） | 匹配率分 + 缺失关键词 | 付费 | 订阅 + 高校/政府/企业 |
| LinkedIn / Indeed / Handshake / Teal / LazyApply / Sonara | **本轮未取得一手取证**（403/超时） | 未取证 | 未取证 | 未取证 |

### 2.1 Jobright：向量召回，不是「让 LLM 读 JD 打分」

证书日志暴露的内部服务名是硬证据：`milvus-attu-prod`、`embedding-proxy`、`skill-embedding-server`、`title-embedding-server-v3`、`education-match-server`、`rec-model-server`。即 **Milvus 向量库 + 按字段拆分的多套 embedding + 独立推荐模型**；下发的 `recommendationScores[]`、`skillMatchingScores`、`industryMatchingScores` 全在服务端算好，前端只展示。登录/游客两条召回管线，`robots.txt` 封死 `/matching`、`/jobs/recommend`——他们自己把匹配当资产。

可执行的是**过滤轴而非分数轴**：`isH1bSponsor`（三态，源自美国劳工部 LCA 数据 + JD 解析）、`isWorkAuthRequired`、`isCitizenOnly`、`minYearsOfExperience`、毕业年份/职级、发布时间。还单开了 `/h1b-jobs` 独立产品面。

简历侧流程 `prep → 关键词分类 → expect-score → 逐段 diff → 单段重生成`：**先报「预计能提多少分」再给 diff**——把匹配分转成付费动作的接口设计。

### 2.2 Simplify：匹配免费，钱在按次代投

`llms.txt` 原文 **"Get free daily job matches ranked against your preferences"**。付费墙在后面：Autopilot 按**成功提交**扣 credit（失败不扣），自动回写状态；并明确回答「会不会替你选岗」——**"Simplify Matches recommends… You decide"**。它还同时卖**人工策展榜单**；用户证言集中在「发现了我找不到的初创」「不用重复填表」，**没有一条是「打分准」**。

### 2.3 两个「不做选岗也能活」的样本

**Huntr** 产品线（简历/求职信/关键词扫描/多重 tracker/自动填表）里**选岗位是空的**。**Jobscan** 把匹配理解成**简历侧 ATS 诊断**。卡住 tracker 或 ATS，没有匹配照样收钱。

---

## 3. 问题 A：核心卖点还是附属钩子？

**附属钩子，且行业正在把它免费化。** ①定价：Simplify 明写免费，Jobright C 端不收此费、靠 B 端 $499/岗。②叙事：Jobright 头号指标是 **1000 万次自动填表**，非匹配次数。③机制：分数只展示不解释、无法验证，**天然不适合当付费承诺**。

**有无公开砍掉的案例？未找到一手下线公告**（缺证据≠不存在）。但**降级信号是真的**：匹配从功能退化为「免费每日推送 + 过滤器」。

---

## 4. 问题 B：真痛点是选岗吗？

**不是。** 按「谁在为此收费」倒推：①**签证/sponsor 过滤**——不能 sponsor 的岗位是负资产，Jobright 为此建独立产品面、接 DOL LCA、给三态标签；这是唯一被做成独立产品的「匹配子能力」。②**简历过 ATS**——Jobscan 整家建于此，Huntr 有关键词扫描，Jobright 有 expect-score。③**投递效率**——Simplify 按次收 credit，Jobright 拿 1000 万次填表当成绩，连 ATS 验证码都靠 Gmail OAuth 读。④**选岗**——免费、被平台化、无人收费。

**证据强度**：以上是「供给侧为何收费」的强证据。**「本人愿付意愿」的直接证据本轮未取得**，是最大缺口，须用自有数据补：`applications` 的「投递→面试」转化率、简历优化与网申的留存对比。

---

## 5. 对 Liorvix 的建议

| # | 动作 | 判断 | 依据 |
|---|---|---|---|
| 1 | AI 选岗**砍独立页面 + 打分算力**（不砍功能），改为「免费每日匹配 + 硬过滤器」 | **降级为钩子** | Simplify 明写免费；Huntr 无此功能仍赚钱 |
| 2 | **差异化押过滤轴**：4 态 sponsor + 证据下钻（已强于 Jobright 三态）做成默认筛选器 | **保留加码** | `isH1bSponsor` 等字段才是可执行决策，也是我们唯一结构性优势 |
| 3 | 匹配改为「embedding 召回 + 规则过滤 + 轻量重排」，分数只输出「命中哪几条硬条件 + 缺哪几个关键词」 | **砍掉 LLM 打分叙事** | Jobright 用 Milvus + 专用 embedding + rec-model，非 LLM 打分 |
| 4 | 「简历 tailoring + 预期分」做成真付费点 | **保留加码** | `expect-score → diff → 单段重生成` 是付费最优接口 |
| 5 | 自动网申做付费墙，先解 Gmail 验证码最后一公里 | **后续主线** | Simplify 按成功提交扣 credit；Jobright Gmail OTP |

**只能砍一件**：砍「选岗独立页面与打分预算」，**保留其数据管道**——过滤字段被简历优化、网申、测评复用，打分页面不会。

---

## 附录 A：取证细节与可复现项

| 事实 | 来源 |
|---|---|
| 匹配分服务端下发、字段名 | [`jobright-deep-dive-vol2`](./jobright-deep-dive-vol2-2026-12.md) §2、§4（`__NEXT_DATA__`，54+27 字段） |
| Milvus / embedding / rec-model 服务名 | [`jobright-deep-dive-vol2`](./jobright-deep-dive-vol2-2026-12.md) §6；[`jobright-data-pipeline`](./jobright-data-pipeline-2026-12.md)（证书透明度日志 93 子域） |
| robots.txt 封 `/matching`、`/jobs/recommend` | [`jobright-deep-dive-vol2`](./jobright-deep-dive-vol2-2026-12.md) §5 |
| B 端 $499/recruiter/月 | <https://jobright.ai/employers/pricing> |
| 签证三态 + DOL 署名 | <https://jobright.ai/h1b-jobs>、详情页「Data Powered by US Department of Labor」 |
| 自动填表 1000 万次 | <https://jobright.ai/job-autofill> |
| Gmail 仅读 ATS 验证码 | <https://jobright.ai/legal/privacy> §17 |
| 匹配免费原文 | <https://simplify.jobs/llms.txt> |
| 匹配仅建议、用户决定；按成功提交扣 credit | <https://simplify.jobs/md/ai-auto-apply> |
| 2M+ 用户、策展榜单、证言 | <https://simplify.jobs/ai-job-search> |
| Huntr 无选岗产品线 | <https://huntr.co/pricing> |
| Jobscan = ATS 匹配率诊断 | <https://www.jobscan.co/> |
| 竞品名单（11 家） | <https://jobright.ai/sitemap-comparison.xml> |

## 附录 B：未能取证项（需补）

1. **用户差评/口碑**（Reddit、Trustpilot、知乎）：Reddit ECONNRESET、Trustpilot 403。**这是判断「匹配不准是否致命」的关键缺口。**
2. **Jobright C 端会员实价**：无公开标价页，价格由 API 下发，需登录态抓 `/swan/payment/price-v2`。
3. **Teal / Handshake / LazyApply / Sonara / LinkedIn / Indeed**：Cloudflare 403 或连接超时。
4. **专门面向国际学生 + sponsor 的独立产品**：未发现成规模独立玩家，该需求目前由 Jobright `/h1b-jobs` 等大平台子功能承接。**「未发现」≠「不存在」，这是机会信号但需二次确认。**
