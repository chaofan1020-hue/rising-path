# 能不能把 Jobright 那套搬过来：FlareSolverr 与「岗位库做厚」的取舍

> 结论先行：**FlareSolverr 不要搬。它不是一个技术方案，是一个对抗性补丁。**
> 我们已经有比它更稳的解法（Workday 换门，见 §2）。真正该搬的是另外 7 件，其中 3 件一周内能上。
> 性质：调研/决策记录，不是排期计划。要开工先在 `docs/MASTER-PLAN.md` §4 登记工作流。

---

## 1. FlareSolverr 是什么，代价在哪

它是个 Python 小服务，把 headless Chromium（Selenium / nodriver）包成 HTTP 接口：

```
POST http://flaresolverr:8191/v1
{"cmd":"request.get","url":"https://target/jobs","maxTimeout":60000}
→ {"solution":{"response":"<html>…","cookies":[…],"userAgent":"…"}}
```

用途就一个：**过 Cloudflare 的 JS 挑战 / Turnstile**，把浏览器里"人过了挑战"之后的 HTML 和 cookie 交回来。

代价（都是结构性的，不是配置能解决的）：

| 代价 | 具体 |
|---|---|
| 资源 | 每个请求可能拉起一个 Chromium 实例，数百 MB 内存，冷启动 2–5 s |
| 稳定性 | Cloudflare 改规则就集体失效，得跟着升级 Selenium/nodriver/驱动 |
| 可检测性 | 浏览器指纹、TLS 指纹、时区、WebGL 全在被检测面，住宅代理一停就废 |
| 合规 | 大多数目标站 ToS 明确禁止自动化访问；过了技术关不等于过了法律关 |
| 维护 | 一个"服务"背后是一整套浏览器农场 + 代理池 + 重试策略 |

**它是"最后一招"，不是"基础设施"。**

---

## 2. 我们已经有了对同一问题的更优解（代码为证）

`src/lib/safe-external-fetch.ts` 第 256–281 行的注释，把这件事讲透了：

> Same CXS detail endpoint, but also reachable through the tenant's `myworkdaysite.com` front door — a separate Cloudflare zone from `myworkdayjobs.com`. The jobs zone answers non-browser clients with **`429 cf-mitigated: challenge`**; the site zone serves the identical tenant/site/slug JSON with no challenge.

翻译：Workday 的 `*.myworkdayjobs.com` 对我们返回 Cloudflare 挑战，但同一个租户在 `*.myworkdaysite.com`（另一个 Cloudflare zone）上，**返回完全一样的 JSON，且不挑战**。

我们的解法是**换门**，不是**砸门**。这比 FlareSolverr 好在：

- 走的是官方 JSON 端点，不解析 DOM，字段稳定；
- 不模拟浏览器，不会被指纹识别打；
- 不违反"自动化"条款里的反规避条款（我们是请求公开接口）；
- 挂了只会 404，不会把整个采集进程拖死。

同理，`src/lib/job-connectors/` 里已有的 greenhouse / ashby / lever / phenom / oracle_hcm 全部走**公开 board API**，本来就不需要过 WAF。

**所以：入站我们不需要它，出站我们的底座已经比它更工程化。往项目里加 FlareSolverr 是降级。**

### 1.1 三种场景逐条判定

| 场景 | 要不要 FlareSolverr | 说明 |
|---|---|---|
| **我们自己的站**被人爬 / 被刷 | ❌ 完全不需要 | 我们是被保护方。该做的是 Cloudflare Bot Management / Turnstile（注册页已有 ALTCHA），以及给 `/api/*` 加限流。给自家站装 FlareSolverr 逻辑上不成立 |
| **出站采集 ATS**（Greenhouse/Lever/Ashby/Workday…） | ❌ 不需要且不该 | 有公开 JSON API，见 §2 |
| **出站采集官网/被 WAF 保护的页面** | ⚠️ 不建议做成基础设施 | 优先顺序：官方 API > 换门（如 myworkdaysite）> 结构化数据（JSON-LD）> 用户主动提交 URL > 最后才是渲染 + 代理 |

真到了第 5 档，用 `playwright-core`（仓库已有）+ 住宅代理 + 限速，比 FlareSolverr 可控得多，至少你能自己决定并发、超时、重试和熔断。

---

## 3. 真正该抄的 7 件（按 ROI 排）

| # | 项 | Jobright 的证据 | 我们的现状 | 成本 | 优先级 |
|---|---|---|---|---|---|
| 1 | **用户贴 URL 即时导入** | `/swan/import/job-by-url` + `/status` | ❌ 全仓库搜不到 | 1–2 天 | **P0** |
| 2 | **公司主表（多套 ID + 别名 + 置信度）** | `mongoId` / `companyId` / `linkedinCompanyId` 三键并存 | 🟡 只有 `company` 字符串 | 3–5 天 | **P0** |
| 3 | **DOL LCA 赞助历史** | "Data Powered by US Department of Labor" | 🟡 有字段无数据（preview 写死 3） | 3–5 天 | **P0** |
| 4 | 语义召回（embedding + 向量） | `skill/title-embedding-*` + `milvus-attu-prod` | ❌ 纯 SQL 过滤 | 1 周 | P1 |
| 5 | 重排（rerank） | `qwen-rerank` / `-v2` / `-lora` | ❌ | 3–5 天 | P1 |
| 6 | 岗位活跃度 / 幽灵岗评分 | `ghost-job-server` | 🟡 有 `job-link-health`，可升级 | 2–3 天 | P1 |
| 7 | MCP Server（让 agent 读我们的库） | `mcp.jobright.ai` + OAuth DCR/PKCE | ❌ | 3–5 天 | P2 |

### 3.1 P0-1 用户贴 URL 即时导入（最高性价比）

Jobright 的长尾兜底：用户看到一条招聘链接，贴进站里，它当场解析入库。好处是**零爬虫风险 + 零边际成本 + 直接拿到用户需求信号**。

我们做的话几乎全是现成件：

```
POST /api/jobs/import-by-url
  → 复用 detectConnector(url)（现有 src/lib/job-connectors/index.ts）
    ├─ 命中 greenhouse/ashby/lever → 直接打官方 board/job API，拿结构化字段
    └─ 未命中 → safe-external-fetch 抓 HTML
               → 优先取 JSON-LD JobPosting（很多站都有）
               → 没有再走现有 JD 抽取管线
  → 写入 jobs_v3，source = 'user_submitted'，保留 url + 抓取时间
  → 返回 jobId，前端直接跳详情页
```

要去重的点：同一个 URL 被多个人提交 → 用 `job_url` 归一化（去 utm/去尾斜杠/小写 host）做唯一键，命中就返回已有 jobId。

风险控制：只允许 http/https、禁止内网地址（SSRF）、限制单用户频率、限制响应体大小、超时 10s。

### 3.2 P0-2 公司主表

```sql
create table companies (
  id            bigserial primary key,
  canonical_key text unique not null,   -- 归一化后的键
  display_name  text not null,
  aliases       text[]   default '{}',
  domain        text,                    -- 官网域名
  linkedin_id   text,
  glassdoor_id  text,
  external_id   text,                    -- 对应 Jobright 的 companyId 那类外部主键
  logo_url      text,
  match_confidence numeric default 0,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);
```

先把现有 `jobs_v3.company` 的去重名单导进去（几百到几千家），人工修前 200 家，剩下的靠域名 + 别名规则自动归并。**这张表是后续所有富化（赞助历史、logo、行业）的挂载点**，没有它，每加一个数据源都要重复做一次字符串匹配。

### 3.3 P1 语义召回：别上 Milvus，先 pgvector

我们的量级（43 万 active）用 pgvector 足够：1024 维 float32 × 43 万 ≈ **1.8 GB**，HNSW 索引额外 2–3 GB，一次全量 embedding 在单卡 GPU 上是小时级。

模型选型建议：`bge-m3`（中英混合、1024 维、可本地跑），重排用 `bge-reranker-v2-m3` 或 Qwen3-Reranker 的小尺寸版。

顺序很重要：**先把混合召回（关键词 BM25 + 向量）跑通并做离线评测，再考虑上重排**。没有评测集的语义检索等于换了个排序玄学。

---

## 4. 明确不要抄的四件

| 不要抄 | 原因 |
|---|---|
| FlareSolverr 反挑战 | 见 §1，结构性代价；且我们已有更优解 |
| 批量抓 LinkedIn / Indeed | ToS 违约 + 判例不确定；我们的 `job_url` 足够做**存活校验**（单条校验，不是批量抓取） |
| 抓 Crunchbase | ToS 明确禁止；要就用 API 或找免费替代（官网 / SEC EDGAR / Wikidata） |
| 付费加权不透明 | `boostedFactor` 上了也不该藏着。要么不做，要么标"推广" |

---

## 5. 「800 万岗位」的真相，以及我们该做到多少

- 他们 8M 是**去重前**口径，来源是 LinkedIn + Indeed + 官网三条，重复率极高（同一条 JD 在三个渠道各存一份）。
- 我们 `jobs_v3` 43.2 万 active 是**去重后**的。按唯一岗位算，差距没有 20 倍。
- 他们要的是"搜索时有结果"，我们要的是"每个结果都能投、能筛、有证据"。**这是两种产品。**

想把库做厚的三条腿，按性价比：

| 路径 | 做法 | 预估产出 | 风险 |
|---|---|---|---|
| ATS 长尾 | 3,050 → 8,000 board。按 100–200 job/board | 原始 80–160 万，去重后 40–70 万 | 低（都是公开 API） |
| 聚合商 feed | Adzuna / Jooble / Careerjet 等按量付费 | 补非 ATS 中小企业 | 中（费用 + 字段质量参差） |
| 用户导入 + 投稿 | §3.1 | 长尾，边际成本≈0 | 低 |

**不建议**：登录态抓 LinkedIn/Indeed。省下的钱不够付合规成本。

---

## 6. 三周落地顺序（对齐 MASTER-PLAN）

| 周 | 做什么 | 验收 |
|---|---|---|
| W1 | URL 导入接口 + `companies` 表骨架（dry-run 回填） | 贴 10 个不同 ATS 的链接，≥8 个能入库且字段不空 |
| W2 | DOL LCA 管道 + 实体归一化 + W1c「真实 likely 样本」 | 抽 100 家，人工核对归一化准确率 ≥90% |
| W3 | pgvector 混合召回离线评测 + 活跃度评分试点 | 评测集上 Recall@24 不低于现状 |

数据类改动必跑（沿用现有约定）：

```powershell
pnpm run ts-check
pnpm run check:i18n
pnpm run lint:build
pnpm run test:job-card-v2
pnpm exec tsx scripts/audit-jobs-fields.ts 1000
```

---

## 7. 回滚

- 新增接口默认走开关（`JOB_URL_IMPORT_ENABLED=false`），关掉即回到现状。
- `companies` 为新增表，回滚 = `drop table companies`（先确认无外键依赖）。
- URL 导入写入的行统一 `source='user_submitted'`，回滚 = `delete from jobs_v3 where source='user_submitted'`。
- 所有回填脚本默认 `--dry-run`，与现有 `job-acquisition` 约定一致。

---

当前:FlareSolverr 与岗位库扩量 / 结论是不搬（已有换门方案更优），改为抄 7 件、先上「URL 导入 + 公司主表 + DOL 历史」 / 下一步：等你点头，我先做 URL 导入这一件（1–2 天，带开关和 dry-run）
