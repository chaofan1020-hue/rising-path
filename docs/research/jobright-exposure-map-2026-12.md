# Jobright 未鉴权暴露面清单：不登录能拿到多少岗位数据

> 取证时间：2026-12-07。方式：**只读探测**，全程十余次请求，未做批量抓取、未尝试绕过任何鉴权。
> 目的：搞清楚"公开数据"边界在哪，好判断哪些是可以对标学习的、哪些我们自己也别漏出去。
> 性质：调研记录，不是排期计划。

---

## 0. 一句话结论

**他们的岗位数据有 3 个出口：页面 SSR、JSON-LD、无鉴权 JSON API。第三个最被低估——`similar/jobs` 和 4 个 `filter/suggestion` 接口全都不需要登录。**

真正锁起来的只有三件：**搜索**（`recommend/search`）、**岗位统计**（`job/statistic`）、**投递与简历**。

---

## 1. 三个出口

### 出口 A：页面 SSR（`__NEXT_DATA__`）

`GET https://jobright.ai/jobs/info/{jobId}` → `<script id="__NEXT_DATA__">` 里是完整记录。

- **job 54 字段 + company 27 字段**（字段清单见 `jobright-deep-dive-vol2-2026-12.md` §4）
- 关键：列表页 `/jobs/{slug}` 一页 SSR **20 条完整记录**，不是摘要
- 关键：`applyLink` / `originalUrl` 在 SSR 里是**空的**，只给 `jobId`——原始投递地址要登录后才下发

### 出口 B：JSON-LD（`<script id="job-posting">`）

每个详情页内嵌一份 Google JobPosting 结构化数据，**4.3 KB**，字段：

| 字段 | 内容 |
|---|---|
| `title` | 岗位标题 |
| `description` | **完整 JD 的 HTML**（含 Responsibilities / Skills 列表） |
| `datePosted` / `validThrough` | `2026-12-05 10:05:07` → `2027-01-05`（默认 31 天有效期） |
| `employmentType` | `FULL_TIME` |
| `hiringOrganization` | `name` / `sameAs`（官网）/ `logo` |
| `jobLocation` | `addressLocality` / `addressRegion` / `addressCountry` + lat/lng |
| `baseSalary` | `{minValue, maxValue, unitText}`，例：`50.48 HOUR` |
| `industry` | Crunchbase 类目串（Big Data, Enterprise Software, …） |
| `identifier` | `{name: "Rokt", value: jobId}` |

**这是他们进 Google Jobs 的门票**，也是全网任何人零成本拿到结构化 JD 的最短路径。

### 出口 C：无鉴权 JSON API（本轮新发现）

统一信封：`{"success":true,"errorCode":10000,"errorMsg":null,"result":…}`

| 接口 | 方法 | 鉴权 | 返回 |
|---|---|---|---|
| `/swan/filter/open/cities` | GET | ❌ 无需 | **19,206** 个 "City, ST"（302 KB） |
| `/swan/filter/suggestion/titles-v3` | POST `{input}` | ❌ 无需 | **岗位类目树**：`{title, taxonomyId:"01-01-01", firstCategory, secondCategory}` |
| `/swan/filter/suggestion/skills` | POST `{input}` | ❌ 无需 | 技能词表（Python / PyTorch / Pytest …） |
| `/swan/filter/suggestion/companies` | POST `{input}` | ❌ 无需 | **公司主表**：`{companyId, companyName, linkedin_company_id, llogoUrl}` |
| `/swan/recommend/similar/jobs` | POST `{jobId}` | ❌ 无需 | **4 条完整岗位记录**（同样 54 字段） |
| `/swan/share/job/link` | GET `?jobId` | ❌ 无需 | 铸造短链 `https://jobright.ai/s/5PHPrV` |
| `/s/{code}` | GET | ❌ 无需 | 301 → `/jobs/info/{id}?utm_source=1007` |

示例（可直接复现，一条命令）：

```powershell
$h=@{'Content-Type'='application/json'}
$c=@{input='rokt'} | ConvertTo-Json -Compress
Invoke-WebRequest -Uri 'https://api.jobright.ai/swan/filter/suggestion/companies' `
  -Method Post -Body $c -Headers $h -SkipHttpErrorCheck | Select-Object -Expand Content
# {"success":true,…,{"companyId":"7450722","companyName":"Rokt",
#   "linkedin_company_id":"1977526","llogoUrl":"https://media.licdn.com/…"}}
```

```powershell
$c=@{input='software'} | ConvertTo-Json -Compress
Invoke-WebRequest -Uri 'https://api.jobright.ai/swan/filter/suggestion/titles-v3' `
  -Method Post -Body $c -Headers $h -SkipHttpErrorCheck | Select-Object -Expand Content
# {"title":"Backend Engineer","taxonomyId":"01-01-01",
#  "firstCategory":"Software/Internet/AI","secondCategory":"Backend Engineering"}
```

---

## 2. 这三个事实最值得注意

### 2.1 他们的类目体系是带 ID 的三级树，而且可枚举

`taxonomyId` 形如 `01-01-01`：一级 `01` = Software/Internet/AI，二级 `01` = Backend Engineering，三级 = 具体职位名。

这直接印证了 Vol.1 里的一个推测：**4,548 个 `/jobs/{slug}` 页不是人工编的，是这棵树 × 城市列表跑出来的程序化组合。** 类目 ID 就是 URL 的骨架。

### 2.2 公司主表可以直接搜出来

`suggestion/companies` 返回的不是精简版，是**主键 + 关联键 + logo**：`companyId`（7–10 位数字）和 `linkedin_company_id` 同时给。

这意味着 Vol.1 里"他们维护了一张公司主表"的推断，现在有了**外部可验证的证据**，而且这张表的前缀是可枚举的。

### 2.3 分享短链是匿名可铸造的

`GET /swan/share/job/link?jobId=任意合法ID` 返回 200，给出短链，短链 301 回详情页并带上 `utm_source=1007`。

这是一个**匿名写入口**：任何人可以给任意岗位批量铸造短链。功能上无害（就是个跳转），但说明这个接口没做任何限流或鉴权。`share/job/batch` 我们试了会 500，估计是参数或鉴权问题，没有继续试。

---

## 3. 锁起来的那些（确认需要登录）

| 接口 | 返回 |
|---|---|
| `POST /swan/recommend/search` | `401 {"errorCode":41001,"errorMsg":"Cookie not found"}` |
| `GET /swan/job/statistic?jobId=` | `401 Cookie not found` |
| `POST /swan/recommend/visitor-search` | 公开，但要求 5 个 query 参数（`lite/count/position/searchType/sortCondition`）且请求体字段名未公开，我们试了 6 种组合都是 `must not be empty`，没有继续暴力试 |

`visitor-search` 是 SEO 列表页的服务端数据源——**它的存在说明"游客搜索"是有独立链路的**，只是没有开放成公开文档 API。

---

## 4. 对照：为什么他们敢这么开

三层逻辑：

1. **岗位数据本身不是护城河**。同一批 JD 在 LinkedIn / Indeed / 官网都能看到，锁住它只会减少 SEO 流量。所以他们反而把它**铺得越开越好**（SSR + JSON-LD + 长尾页）。
2. **真正锁的是"下一步"**：能不能一键投递、能不能拿到你的简历、能不能替你联系招聘方。这些全在登录态后面（`easyapply/submit`、`resume-tailor/*`、`email/linkedin-to-email`）。
3. **B 端数据（200M profiles）才是真资产**，那部分一条都没漏。

一句话：**开放库存，锁定行为。**

---

## 5. 反过来看我们自己：这些坑别踩

我们做同类站点，很容易在"数据完整"和"过度暴露"之间走偏。清单：

| 风险 | 我们的做法 |
|---|---|
| SSR 把整条记录全下发 | 只下发首屏要用的字段；`apply_url`、内部统计、匹配分（如果涉及用户画像）一律进鉴权接口 |
| 内部主键直接暴露 | `jobs.id` 用 UUID 或 hashid，别用可枚举自增；公司 ID 同理 |
| 所有 GET 都能被枚举 | `/api/jobs/{id}` 加限流（按 IP + 指纹），并记录异常翻页 |
| 分享接口无鉴权 | 铸造短链要限流 + 校验 jobId 存在性，批量接口必须登录 |
| 内部服务名进证书 | 内网服务用内网域名或通配符证书，别让 `crt.sh` 一眼看穿架构 |
| 安全头缺失 | CSP、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin` |
| `x-powered-by` 泄露 | `poweredByHeader: false` |

我们已有的做法其实是对的：`jobs_v3` 的对外 API 走 Supabase RLS + 服务端鉴权，比他们严格。

---

## 6. 我们能合法学到什么（边界写清楚）

- ✅ **可以**：以普通访客身份看页面、读结构化数据、为了对标而抽样几十条（这正是本报告做的事）。
- ✅ **可以**：学他们的字段设计、类目树、JSON-LD 写法、URL 结构。
- ⚠️ **不建议**：全量爬 `/jobs/*`。他们 `robots.txt` 明确对 GPTBot / ClaudeBot 封了 `/jobs/`，说明对批量抓取有明确态度；全量抓等于主动踩线。
- ❌ **不要**：拿他们的公司主表 / 类目树直接导进我们库当自有数据。结构可以学，数据得自己建。

**学习的正确姿势**：把他们的 54 + 27 字段当**设计参照**，把类目树的层级当**分类体系参照**，然后用自己的 ATS 采集 + DOL 数据重建一份——这样既合法，又比他们的更准（我们有 `field_evidence`）。

---

## 7. 复现清单

```powershell
# 城市表（无需登录，302 KB）
curl.exe -s "https://api.jobright.ai/swan/filter/open/cities" | more

# 公司主表（前缀搜索）
curl.exe -s -X POST "https://api.jobright.ai/swan/filter/suggestion/companies" `
  -H "Content-Type: application/json" -d '{\"input\":\"rokt\"}'

# 相似岗位（返回完整记录）
curl.exe -s -X POST "https://api.jobright.ai/swan/recommend/similar/jobs" `
  -H "Content-Type: application/json" -d '{\"jobId\":\"6ada6b9803d2da7528914e13\"}'

# JSON-LD
curl.exe -s "https://jobright.ai/jobs/info/6ada6b9803d2da7528914e13" | Select-String -Pattern 'job-posting'

# 需要登录（应返回 401）
curl.exe -s -X POST "https://api.jobright.ai/swan/recommend/search" `
  -H "Content-Type: application/json" -d '{\"query\":\"engineer\",\"page\":1}'
```

## 8. 回滚

本轮只新增 `tmp/probe*.ps1`、`tmp/ld.ps1`、`tmp/fetch6.ps1`~`fetchjs2.ps1` 与 `tmp/js2/`（页面副本），以及本文档。未改源码、未改库。回滚 = 删这些。

---

当前:未鉴权暴露面 / 确认 3 个出口（SSR 54+27 字段、JSON-LD 4.3KB、5 个免登录 API 含公司主表与类目树），搜索/统计/投递确实锁在登录后 / 下一步：如果要，我可以把这 5 个免登录接口的返回结构画成一张对照表，用于我们自己的字段设计评审
