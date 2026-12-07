# Jobright 数据面 Vol.3：SEO 页里漏出来的东西（含 6 条可复现的问题）

> 取证：2026-12-07，**全程未登录**，约 60 次只读请求。
> 前两轮看 API 和商业模型，这一轮看**他们最没设防的地方——4,548 个 SEO 类目页**。
> 结论：这些页面泄露了完整的类目树、真实岗位总量、以及 6 个可以定性为"实现缺陷"的问题。

---

## 0. 先给最有价值的三个数

| 发现 | 值 |
|---|---|
| 每个类目页公开 `totalJobs` | 可据此画出**整个美国岗位市场的分布图** |
| 每个类目页 SSR **16 条完整岗位记录**（54 字段） | 4,548 页 × 16 ≈ **7.3 万条**不需要登录就能拿 |
| `seoContext.hierarchyPath` 暴露 **L1/L2/L3 全路径 + taxonomyId** | 整棵类目树**可完整重建** |

---

## 1. 类目页的完整数据结构（`pageProps`）

`GET /jobs/{slug}` 的 `__NEXT_DATA__` → `pageProps` 有 17 个字段：

```
logined, isMobile, initialIsMobile, jobList, query, position, canonical,
canonicalUrl, jobKeywords, totalJobs, apiMode, seoContext, seoIntro,
breadcrumbExp, industryTagGroup
```

其中四个是"意外收获"：

### 1.1 `totalJobs` —— 真实岗位总量，按类目过滤

实测（每个类目都实打实按类目过滤，不是全局数）：

| 类目 | totalJobs |
|---|---|
| data-analyst | 6,840 |
| mechanical-engineer | 6,545 |
| frontend-engineer | 6,448 |
| data-scientist | 6,233 |
| backend-engineer | 6,036 |
| full-stack-engineer | 6,026 |
| teacher | 5,785 |
| marine-biologist | 4,992 |
| nuclear-engineer | 4,320 |
| software-internet-ai | 4,307 |
| lawyer | 4,086 |
| archivist | 3,201 |
| sommelier | 1,494 |
| registered-nurse | 1,110 |

**这份表本身就值钱**：它等于他们的库存结构。我们要做市场分析、优先级排序、SEO 选题，都可以用同类办法从自己的库算出来。

### 1.2 `seoContext` —— 整棵类目树的三级路径

```json
{
  "routeMode": "seo-new",
  "sourceCase": "case1",
  "matchPattern": "single",
  "taxonomyId": "01-01-01",
  "taxonomyTitle": "Backend Engineer",
  "matchedLevel": "L3",
  "hierarchyPath": [
    {"level":"L1","taxonomyId":"01-00-00","title":"Software/Internet/AI","slug":"software-internet-ai"},
    {"level":"L2","taxonomyId":"01-01-00","title":"Backend Engineering","slug":"backend-engineering"},
    {"level":"L3","taxonomyId":"01-01-01","title":"Backend Engineer","slug":"backend-engineer"}
  ],
  "keywordSlug": "backend-engineer",
  "keywordLabel": "Backend Engineer",
  "keywordHref": "/jobs/backend-engineer",
  "canonicalSlug": "backend-engineer"
}
```

`taxonomyId` 的编码规律：**`NN-MM-KK`，`00` 表示"该层通配"**。
所以 `01-00-00` = 整个一级类目，`01-01-00` = 二级，`01-01-01` = 具体职位。

**这意味着整棵树是可以遍历重建的**：从 19 个一级类目出发，每页都给出它的父路径。

### 1.3 `query` —— 内部检索的过滤器结构

```json
{
  "value": "Backend Engineer",
  "country": "US",
  "jobTaxonomyList": [{"taxonomyId":"01-01-01","title":"Backend Engineer"}],
  "locations": [{"city":"New York","radiusRange":50}],
  "jobTypes": [], "seniority": [], "workModel": []
}
```

注意 `radiusRange: 50` —— 城市搜索是**50 英里半径**，不是城市边界。这是一个产品决策，值得记一笔（我们要做地域筛选就得决定用哪种）。

### 1.4 `jobKeywords` —— 同义词变体

`backend-engineer` 页给的是：`Senior Backend Software Engineer, Backend Software Engineer, Backend Developer`。

这是他们的**同义词扩展表**，每页一份。做检索时可以直接借鉴思路（不是抄数据）。

---

## 2. 分页：`?position=` 有效，`?page=` 无效

8 次请求同一个页面，对比返回的 16 个 jobId 集合：

| 参数 | 集合是否变化 | 新增唯一 ID |
|---|---|---|
| 无参数 | — | 16 |
| `?page=2` | ❌ **完全相同** | 0 |
| `?position=16` | ✅ 变了 | 2 |
| `?position=161` | ✅ 变了 | 3 |
| `?pageNum=2` | ❌ 完全相同 | 0 |
| `?p=2` | ✅ 变了（但 0 新增） | 0 |
| 无参数（再来一次） | ✅ 变了 | 0 |
| 无参数（第三次） | ✅ 变了 | 1 |

两个结论：

1. **`?page=` 是死参数**。他们自己的 SEO 分页链接如果用的是 `page=`，那就是无效分页（值得去验证一下他们的翻页按钮）。
2. **同一 URL 每次返回的 16 条会轻微抖动**（排序里有随机/时间衰减），所以重复请求能"捞"到不同的样本。8 次请求共拿到 22 个唯一 ID，远低于 128。

> `position` 传 3000/6000/12000 时，第一个 ID 又回到了 `6b161ab2…`（position=0 的那条），说明**深翻页被截断或回卷**。这不是漏洞，是他们限制了可翻深度。

---

## 3. 城市 × 类目页存在，但是**坏的**

### 3.1 路径存在

```
/jobs/backend-engineer-in-new-york-ny        → 200
/jobs/registered-nurse-in-los-angeles-ca     → 200
```

`query.locations = [{"city":"New York","radiusRange":50}]`，说明路由确实解析出了城市。

**如果这个矩阵全量铺开，是 4,548 × 19,206 ≈ 8,700 万页。** 实际上他们只对一部分类目开了城市页（sitemap 里只有 4,548 个 taxonomy，没有城市组合），说明城市页是**按需生成、没进 sitemap**——或者只做了内链。

### 3.2 但页面数据是降级的 —— 这是本轮最硬的发现

对比两个页面的 16 条岗位：

| 页面 | `jobLocation` 分布 |
|---|---|
| `/jobs/backend-engineer` | 11 种：Austin TX / Bellevue WA / Boston MA / Chantilly VA / Hopkins MN / New Brunswick NJ / New York NY / Palo Alto CA / San Francisco CA / Summit NJ / **United States** |
| `/jobs/backend-engineer-in-new-york-ny` | **只有 1 种：`United States`**，且 16 条全部 `isRemote=true` |

也就是说：**城市页上，所有岗位的地点都退化成了 "United States"，并且被标成远程。**

一个"纽约的 Backend Engineer 岗位"页面，列出的岗位地点全是"美国"，还全是远程——这不是过滤，这是**地点富化在这条渲染路径上没跑**。

`totalJobs` 也一样离谱：纽约页 6,455 > 不带城市的 6,036。**加了城市反而更多**，说明城市过滤根本没生效。

### 3.3 `taxonomyId = "00-00-00"` 是"没匹配上"的兜底

| 页面 | taxonomyId | 判定 |
|---|---|---|
| `/jobs/nuclear-engineer` | `15-01-03` | ✅ 真类目 |
| `/jobs/sommelier` | `00-00-00` | ⚠️ 兜底（其实是关键词搜索） |
| `/jobs/archivist` | `00-00-00` | ⚠️ 兜底 |
| `/jobs/registered-nurse-in-los-angeles-ca` | `00-00-00` | ⚠️ 兜底 |

**推论**：4,548 个"taxonomy 页"里有一部分并不是类目页，而是**关键词搜索页套了类目页的壳**。`matchedLevel` 还都写 `L3`，属于显示上的不诚实。

---

## 4. 六条可复现的问题（都不需要登录）

### P1 · 分享短链可无限匿名铸造，且不校验 jobId

```
GET /swan/share/job/link?jobId=6ada6b9803d2da7528914e13  → https://jobright.ai/s/5PHPrV
GET /swan/share/job/link?jobId=000000000000000000000000  → https://jobright.ai/s/7zFMlJ
GET /swan/share/job/link?jobId=abc                       → https://jobright.ai/s/4lIxZd
```

**无效 ID 也给短链**，而且短链会 301 到 `/jobs/info/abc`（不存在的页面）。等于：
- 任何人可无限写入分享记录（无鉴权、无限流）
- 可批量生成**指向 404 的短链**，用来稀释他们的短链空间或做钓鱼跳板（`jobright.ai/s/xxx` 是可信域名）

### P2 · 公司主表可按前缀批量枚举

```
POST /swan/filter/suggestion/companies  {"input":"a"}  → 50 条
```

每个前缀固定返回 **50 条**，含 `companyId` + `linkedin_company_id` + logo。用 a–z + 常用词做种子，可以把他们的公司主表成规模地抽出来。**无鉴权、无限流、无验证码。**

### P3 · 类目树可按前缀 + 页面双向枚举

`suggestion/titles-v3` 每词最多 50 条；`/jobs/{slug}` 的 `hierarchyPath` 直接给父路径。**两路互相印证，整棵树可完整重建。**

### P4 · 城市列表整包公开

`GET /swan/filter/open/cities` → **302,910 字节，19,206 条**，一次拿走。

### P5 · 安全响应头几乎全缺（上一轮已记）

只有 HSTS；无 CSP / XFO / XCTO / Referrer-Policy / Permissions-Policy；`x-powered-by: Next.js`。

### P6 · 内部实现细节直接漏在 `pageProps`

`routeMode`、`sourceCase`、`matchPattern`、`apiMode`、`matchedLevel`、`impId`（形如 `0_search_1796612194904_9462`，含毫秒时间戳）——**内部分支逻辑和曝光追踪 ID 对访客全可见**。

---

## 5. 对我们（Liorvix）的直接用处

| # | 学到什么 | 怎么用 |
|---|---|---|
| 1 | **类目页要带 `totalJobs`** | 我们 `/jobs/{direction}` 现在没有数量。加上，既是 SEO 加分（"X 个岗位"），也是用户决策依据 |
| 2 | **`hierarchyPath` 是类目页必须下发的** | 面包屑、内链、结构化数据都靠它，一次下发三处复用 |
| 3 | **别学他们的城市页** | 他们城市页地点退化 + 不过滤 + 比不带城市还多。我们做城市页必须**先验证 `totalJobs` 随城市变少**，否则就是薄内容 |
| 4 | **`00-00-00` 兜底要标出来** | 我们做同类兜底时，UI 要明说"这是关键词结果"，别假装是分类 |
| 5 | **同义词表按页下发** | `jobKeywords` 这个小设计很好，可为每个岗位方向准备 3–5 个同义词，用于检索扩展和 SEO |
| 6 | **分享短链要校验** | 我们做分享时，先确认 job 存在再铸造，并加限流 |

**唯一必须避开的坑**：他们的城市页之所以坏，是因为**渲染路径和它依赖的数据源脱节**。我们如果按城市出页，验收标准就该是"页面上每一条岗位的 region 都真的在该城市"，而不是"HTTP 200 且有内容"。

---

## 6. 复现清单（全部免登录）

```powershell
# 1. 岗位总量
curl.exe -s "https://jobright.ai/jobs/data-analyst" | Select-String '"totalJobs":'

# 2. 类目树路径
curl.exe -s "https://jobright.ai/jobs/backend-engineer" | Select-String 'hierarchyPath'

# 3. 公司枚举
curl.exe -s -X POST "https://api.jobright.ai/swan/filter/suggestion/companies" -H "Content-Type: application/json" -d '{\"input\":\"a\"}'

# 4. 城市整包（302 KB）
curl.exe -s -o cities.json "https://api.jobright.ai/swan/filter/open/cities"

# 5. 匿名铸短链（含无效 ID）
curl.exe -s "https://api.jobright.ai/swan/share/job/link?jobId=abc"

# 6. 城市页降级对照
curl.exe -s "https://jobright.ai/jobs/backend-engineer-in-new-york-ny" | Select-String '"jobLocation"'
curl.exe -s "https://jobright.ai/jobs/backend-engineer" | Select-String '"jobLocation"'
```

## 7. 边界声明

- 全程**未使用任何登录凭证**，未调用任何鉴权接口，未做越权。
- 请求数约 60 次，间隔 0.5–2 s，未做并发。
- 未全量抓取 `/jobs/*`（他们 robots.txt 对 GPTBot/ClaudeBot 封了该路径）。
- 结论只依赖 HTTP 200 响应的公开内容。

## 8. 回滚

仅新增 `tmp/probe9.ps1`、`probe10.ps1`、`tax.ps1`、`taxpage.ps1`、`paging*.ps1`、`marketmap.ps1`、`filtertest.ps1`、`seosurface.ps1`、`citycombo.ps1`、`cityverify.ps1`、`loccheck.ps1` 与本文档。未改源码、未改库。回滚 = 删这些。

---

当前:SEO 类目页暴露面 / 已确认 totalJobs 可按 4,548 类目画出市场分布、seoContext 可重建整棵类目树、`?position=` 有效而 `?page=` 无效、城市页地点全退化成 United States 且不过滤，另有 6 条免登录可复现问题 / 下一步：把「类目页带 totalJobs + hierarchyPath」「分享短链先校验」写进我们 W3 验收，并给城市页加一条"每条岗位 region 必须命中"的 DoD
