# Jobright 技术侦察 Vol.4：检索本体论、CMS 后门与技术栈指纹

> 取证：2026-12-07。**全程未登录**。手段：DNS 记录、JS bundle 逆向、WordPress REST API、版本指纹、路径探测。
> 性质：只读取证。未做任何写操作、未尝试登录爆破、未越过任何鉴权。
> **本轮最值钱的东西在第 3 节——他们完整的检索过滤器本体论（25 个字段 + 全部枚举值）。**

---

## 0. 一句话

他们的护城河是数据，不是技术。技术侧几乎全暴露：**WordPress 后台开在 `/blog`，REST API 全开；检索过滤器本体论完整写在 JS 里；DNS 把供应商栈交代清楚了。**

---

## 1. 技术栈与供应商（DNS 指纹）

| 项 | 值 | 推断 |
|---|---|---|
| NS | `ns-1327.awsdns-37.org` 等 4 条 | **AWS Route 53**（不是 Vercel 托管 DNS） |
| MX | `smtp.google.com` (pref 1) | Google Workspace |
| SPF | `spf.mailjet.com` + **`_spf.wpcloud.com`** + `_spf.google.com` | 邮件走 **Mailjet**；`wpcloud` = **WordPress VIP** |
| DMARC | `p=quarantine; pct=100` | 配置到位 |
| TXT | `MS=ms13331104` | Microsoft 365 域名验证 |
| TXT | `openai-domain-verification=dv-aeLN…` | **已向 OpenAI 验证域名**（为 ChatGPT 连接器 / MCP） |
| TXT | `google-site-verification` ×2 | Search Console + 别的 Google 产品 |
| TXT | `_eas39qf…`、`_ymt8nt…` | 两个未识别的 SaaS 验证 |

**结论**：主站是 Next.js on Vercel（边缘），DNS 在 Route 53，博客是 **WordPress on WP VIP**，邮件三套并存（Google + Mailjet + 事务）。`openai-domain-verification` 印证了上一轮的 MCP 判断——**他们真的在往 agent 渠道铺**。

---

## 2. WordPress 是最大的后门：`/blog` 的 REST API 完全开放

`GET https://jobright.ai/blog/wp-json/` → 200，228 KB，暴露：

```
"name": "Jobright Blog"
"namespaces": ["oembed/1.0","yoast/v1","monsterinsights/v1","yarpp/v1",
               "wp/v2","wp-site-health/v1","wp-block-editor/v1","wp-abilities/v1"]
```

### 2.1 可以直接拿走的东西

| 端点 | 结果 |
|---|---|
| `/blog/wp-json/wp/v2/posts?per_page=100` | **225 篇文章全文**（`content.rendered` 是完整 HTML） |
| `/blog/wp-json/wp/v2/users` | **7 个作者**：`dora` / `gigi` / `grace` / `wp-admin`(jobright) / `luke`(Luke Okubo) / `rabecca`(Rebecca) / `tiffany`(Tiffany) |
| `/blog/wp-json/wp/v2/categories` | 13 个分类 |
| `/blog/wp-json/wp/v2/tags` | 21 个标签 |
| `/blog/feed/` | RSS 184 KB |

**关键对比**：

| sitemap | 收录文章数 |
|---|---|
| Next.js 的 `sitemap-blog.xml` | **16** |
| Yoast 的 `/blog/sitemap_index.xml` → `post-sitemap.xml` | **226** |
| WP REST `X-WP-Total` | **225** |

**他们自己的两个 sitemap 不一致，且 Next 那个只放了 16 篇。** 也就是说：通过 WP API，我们能拿到他们**全部 225 篇**内容策略，比他们主动提交给搜索引擎的多 14 倍。

### 2.2 发布节奏（这条对内容运营最有用）

| 年月 | 篇数 | | 年月 | 篇数 |
|---|---|---|---|---|
| 2024-11 | **53** | | 2026-01 | 22 |
| 2024-12 | 23 | | 2026-02 | **27** |
| 2025-01 | 6 | | 2026-03 | 14 |
| 2025 全年 | 32（零散） | | **2026-04 ~ 07** | **0（断更 4 个月）** |
| 2025-12 | 10 | | 2026-08~12 | 21 |

三个可读的结论：

1. **爆发式集中产出**（2024-11 一个月 53 篇），不是稳定更新。
2. **2026 年 4–7 月完全断更 4 个月**，8 月才恢复——**这是内容侧的竞争窗口**。
3. 选题集中在 AI 求职、ATS、简历、面试（13 个分类里 Artificial Intelligence 占 29 篇）。

### 2.3 WordPress 侧的经典暴露点（全部 200）

| 检查项 | 结果 | 风险 |
|---|---|---|
| `/blog/xmlrpc.php` | **启用**，`system.multicall` 可用 | 中等：multicall 可把一次请求放大成上千次密码尝试 |
| `/blog/wp-login.php` | 可直连，无 WAF 挑战 | 低-中：可被撞库（但有 DMARC+限流未知） |
| `/blog/?author=1` | 正常跳转 | 低：**用户名枚举** |
| `/blog/readme.html` | 200 | 低：版本泄露 |
| `/blog/wp-json/wp-abilities/v1/abilities` | 401 | 正常（新版 WP 的 AI Abilities API） |

### 2.4 插件与版本指纹（从 generator + `?ver=` 提取）

| 组件 | 版本 |
|---|---|
| **WordPress** | **7.1.5** |
| 主题 cosmoswp | 1.3.8 |
| **Yoast SEO Premium** | **22.6** |
| MonsterInsights（Google Analytics for WordPress） | 11.3.0 |
| AddToAny | 1.16 |
| Easy Table of Contents | `ez-toc-v2_0_67_1` |
| YARPP（相关文章） | 有 |

**这是一份可以直接对照 CVE 库的清单。** 我们只需要照做一遍自己的。

---

## 3. 检索过滤器本体论：25 个字段 + 全部枚举（本轮核心）

从 `tmp/js2/31627-*.js` 抠出的字段白名单数组：

```js
["jobTitle","jobTaxonomyList","locations","jobTypes","workModel","city","radiusRange",
 "seniority","excludedTitle","minYearsOfExperienceRange","daysAgo","country",
 "annualSalaryMinimum","isH1BOnly","excludeSecurityClearance","excludeUsCitizen",
 "companyCategory","excludeCompanyCategory","skills","excludedSkills","roleType",
 "companies","companyStages","excludedCompanies","excludeStaffingAgency"]
```

**这就是他们检索系统的全部可调维度。** 分三类：

- 数组型（多选）：`companies, locations, jobTaxonomyList, excludedCompanies`
- 分组型：`jobTypes, seniority, workModel, companyCategory, companyStages, skills, excludedSkills, minYearsOfExperienceRange, excludeCompanyCategory`
- 单值型：其余

### 3.1 全部枚举值（从 bundle 逐个抠出）

```js
// workModel
[{value:1,label:"Onsite"},{value:2,label:"Remote"},{value:3,label:"Hybrid"}]
// 注意：还有第三种排列 y=[1 Onsite, 3 Hybrid, 2 Remote]（展示顺序不同）

// jobTypes
[{value:1,label:"Full-time"},{value:2,label:"Contract"},{value:3,label:"Part-time"},{value:4,label:"Internship"}]
// 后端枚举："Full-time"→FULL_TIME, "Part-time"→PART_TIME, Contract→CONTRACTOR, Internship→INTERN

// seniority（6 级，带 tooltip 定义 —— 这段最值得抄）
[{value:1,label:"Intern/New Grad",   tooltip:"No work experience required, recent graduates or internships."},
 {value:2,label:"Entry Level",       tooltip:"1-3 years of experience…",              miniTooltip:"1-3 years"},
 {value:3,label:"Mid Level",         tooltip:"2-5 years of experience, not yet senior.",miniTooltip:"2-5 years"},
 {value:4,label:"Senior Level",      tooltip:"Has over 5 years… independently manage projects…", miniTooltip:"5+ years, project leader"},
 {value:5,label:"Lead/Staff",        tooltip:"A further promotion after senior… staff or principal engineer…", miniTooltip:"Cross-team leader/Domain expert"},
 {value:6,label:"Director/Executive",tooltip:"Senior company management, responsible for strategic decision-making.", miniTooltip:"Director/VP/CXO"}]

// daysAgo
[{value:1,label:"Past 24 hours"},{value:3,label:"Past 3 days"},{value:7,label:"Past week"},{value:30,label:"Past month"}]

// companyStages
{"Early Stage":"Early Stage","Growth Stage":"Growth Stage","Late Stage":"Late Stage",Public:"Public Company"}

// roleType
[{value:"IC",label:"IC"},{value:"Manager",label:"Manager"}]

// 排除项（excludeByAuthorization 的数字编码）
[{value:1,label:"Security Clearance Required"},{value:2,label:"US Citizen Only"}]

// country（6 个，全是英语系）
[{value:"US",label:"United States"},{value:"CA",label:"Canada"},{value:"GB",label:"United Kingdom"},
 {value:"AU",label:"Australia"},{value:"IE",label:"Ireland"},{value:"NZ",label:"New Zealand"}]

// sortCondition（3 种）
RECOMMENDED / TOP_MATCHED / MOST_RECENT
```

### 3.2 三个从这份本体论里读出来的判断

**① 他们的签证筛选只是一个布尔。**

```js
case i.hu.h1b: g.isH1BOnly = …   // 单选开关，没有状态维度
```

对比我们的 `job-card-v2` 三态（`explicit / likely / 未注明`）——**我们这块确实比他们细**。他们的 `h1BStatus: "Past Sponsorship"` 是数据层字段，但 UI 过滤器只有"只看 H1B"这一个开关。**这是我们可以公开讲的差异点。**

**② 他们只做 6 个英语国家。**

US / CA / GB / AU / IE / NZ。没有德国、新加坡、日本、荷兰。我们面向留学生，如果做多国，这 6 个是他们的边界，其余是空白。

**③ 他们有"标题太泛"的校验。**

```js
P = "Too general"
k = "This job title is very broad and may significantly affect your job matches."
j = "Unable to validate job titles. Please try again."
C = "00-00-00"   // 未匹配哨兵
```

也就是说：用户输入"Engineer"这种宽标题时，他们会主动提示"这会显著影响匹配质量"。**这个交互我们该抄**——比默默给一堆不准的结果好。

### 3.3 URL 里会保留哪些筛选（`w` 和 `A` 两个数组）

```js
w = ["companies","locations","jobTaxonomyList","excludedCompanies"]        // 走 path/query 的
A = ["jobTypes","seniority","workModel","companyCategory","companyStages",
     "skills","excludedSkills","minYearsOfExperienceRange","excludeCompanyCategory"]  // 走 query 的
```

**这两组 = 哪些筛选可以分享链接、哪些不能。** 我们做筛选 URL 同步时可以直接照这个分组决定谁进 URL。

### 3.4 其他从 bundle 抠出来的常量

| 常量 | 值 | 含义 |
|---|---|---|
| 分页上限 | `i = 200` | 可能是一次请求最多 200 条 |
| 申请人 bucketing | `a = 25`, `u = "Less than 25"` | "少于 25 人申请"是桶，不是精确值 |
| 薪资字段 | `annualSalaryMinimum` | 有年化薪资下限过滤 |
| 工作许可 | `excludeByAuthorization: [1]=clearance, [2]=citizen` | 排除法而非包含法 |

---

## 4. 前端 bundle 泄的其他内部实现

- `page = "/jobs/[visit]"` —— 类目页路由参数叫 `visit`（不是 `slug`）
- `assetPrefix = "https://static.jobright.ai"`，`buildId = "Qux65qK5GVRhl5ZCMBw_b"`
- **sourcemap 不存在**：`static.jobright.ai` 是 **S3 桶**（返回 `AccessDenied` XML），`.js.map` 全部 403，桶不可列举
- `apiMode` / `routeMode` / `sourceCase` / `matchPattern` / `impId`（含毫秒时间戳）对访客可见
- 埋点事件名泄露：`search_filter_update`（带 `updated_fields`）
- Agent 模式枚举：`SUPERVISED_MODE` / `FULLY_AUTOMATED_MODE`，步骤 `GENERATE_RESUME` → `ANALYZE_APPLICATION_SITE` → `CONFIRM_RESUME` → `FILL_OUT_APPLICATION`

---

## 5. 对 Liorvix 的可落地清单

| # | 学到什么 | 落地动作 | 成本 |
|---|---|---|---|
| 1 | **25 字段过滤器本体论** | 拿它当我们的筛选器 checklist，逐条决定做/不做 | 0（设计评审） |
| 2 | **6 级资历 + tooltip 定义** | 我们的分层标尺可以直接用这套措辞逻辑（1-3年/2-5年/5年+/跨团队/高管） | 0.5 天 |
| 3 | **"标题太泛"校验** | 输入宽标题时提示，别默默返回烂结果 | 1 天 |
| 4 | **筛选进 URL 的分组** | `A` 组进 query（可分享），`w` 组走 path | 0.5 天 |
| 5 | **`isH1BOnly` 是布尔** | 确认我们三态是优势，写进对外文案 | 0 |
| 6 | **6 国边界** | 我们多国策略的对照基线 | 0 |
| 7 | **博客 225 篇但 sitemap 只 16** | 内容页要**全部进 sitemap**，别学这个疏忽 | 0（检查我们自己的） |
| 8 | **2026-04~07 断更 4 个月** | 内容竞争窗口，可加速排期 | 0 |

### 顺带：我们自己的 WordPress 风险清单（如果以后上 WP）

他们踩的坑我们别踩：

- `xmlrpc.php` 该关（`add_filter('xmlrpc_enabled', '__return_false')`）
- 别用 `wp-admin` 当管理员 slug（用户名可枚举）
- 删 `readme.html`
- `?author=` 重定向要限制
- **别让 WordPress 的 sitemap 和主站 sitemap 打架**——他们一个 16 一个 226，是明确的配置失误

---

## 6. 复现清单

```powershell
# 1. 供应商栈
Resolve-DnsName jobright.ai -Type TXT
Resolve-DnsName jobright.ai -Type MX
Resolve-DnsName jobright.ai -Type NS

# 2. WordPress 全开
curl.exe -s "https://jobright.ai/blog/wp-json/wp/v2/users"
curl.exe -s -I "https://jobright.ai/blog/wp-json/wp/v2/posts?per_page=1"   # 看 X-WP-Total
curl.exe -s "https://jobright.ai/blog/wp-json/wp/v2/posts?per_page=100&_fields=title,date,slug"
curl.exe -s "https://jobright.ai/blog/sitemap_index.xml"

# 3. 版本指纹
curl.exe -s "https://jobright.ai/blog/" | Select-String 'generator|ver='
curl.exe -s "https://jobright.ai/blog/readme.html"

# 4. WP 暴露点
curl.exe -s -X POST "https://jobright.ai/blog/xmlrpc.php" -H "Content-Type: text/xml" -d '<?xml version="1.0"?><methodCall><methodName>system.listMethods</methodName></methodCall>'

# 5. 过滤器本体论（在 bundle 里）
# 搜 31627-*.js 里的 25 字段数组；搜 68343 模块的 KG/Zn/yM 导出
```

## 7. 边界声明

- 未登录、未爆破、未提交任何表单、未做写操作。
- 对 `/blog/xmlrpc.php` 只调了 `system.listMethods`（只读方法），未调 `wp.getUsersBlogs`（那个会验证密码）。
- 未对 `wp-login.php` 做任何密码尝试。
- 未全量抓取 `/jobs/*`。

## 8. 回滚

仅新增 `tmp/sm.ps1`、`sm2.ps1`、`s3.ps1`、`enums.ps1`~`enums4.ps1`、`seniority.ps1`、`dns.ps1`、`wp.ps1`、`wpusers.ps1`、`wpdump.ps1`、`wpexpose.ps1`、`wpver.ps1`、`tmp/wp_posts.json` 与本文档。未改源码、未改库。回滚 = 删这些。

---

当前:技术侦察 Vol.4 / 已拆出 DNS 供应商栈（Route53+Google+Mailjet+WP VIP+OpenAI 验证）、WordPress 全开放（225 篇全文·7 作者·7.1.5 版本·插件清单）、25 字段检索本体论与全部枚举、sourcemap 确实不存在 / 下一步：把第 5 节的 8 条并入 W3 设计评审，优先做「6 级资历措辞」和「标题太泛校验」两件零依赖的
