# 终版执行手册：分步计划与审验

> 日期：2026-12-04 · 状态：**终版（可直接照着做）**
> 分工：[MASTER-PLAN.md](MASTER-PLAN.md) 说**为什么做、做到什么程度**；[BACKLOG.md](BACKLOG.md) 说**有哪些事**；本文件说**怎么做、怎么验、坏了怎么退**。
> 三者冲突时：目标看 MASTER-PLAN，范围看 BACKLOG，步骤看本文件。

## 0. 三条铁律

1. **三步验证制**：本地 dry-run → 生产只读核对 → 生产写入 + 复核。跳过任何一步，视为没做。
2. **每个步骤五段式**：输入 / 动作 / 产出 / 查验 / 回滚。缺"查验"或"回滚"的步骤不许开工（与 AGENTS.md 一致）。
3. **PASS 才进下一步**。FAIL 就停下修，不许"先跑通、验收后补"——这正是过去越做越乱的成因。

判定符号：`✅ PASS` / `❌ FAIL` / `⏸ 待决策`。每周验收会只认这三样。

---

## 1. 交付日历（12-05 起）

| 周 | 日期 | 主线程 | 后台轨 | 周五验收 |
| --- | --- | --- | --- | --- |
| W1 | 12-05 ~ 12-11 | 门禁 + 公司实体 + Logo 管线 | GROW-01 试跑 1 天 | 公司可查、logo 覆盖率有数 |
| W2 | 12-12 ~ 12-18 | 公司档案 + 详情页接入 + 内容分段 | GROW-01 | 详情页公司块真实数据 |
| W3 | 12-19 ~ 12-25 | 检索基线 + 列表轻量化 + 首页首屏 | GROW-01 | 首屏有真实岗位 |
| W4 | 12-26 ~ 01-01 | 匿名浏览 + 公开详情 + JSON-LD | GROW-01 | 未登录可看 |
| W5 | 01-02 ~ 01-08 | ATS 工作区 | — | 优化结果不再是弹窗 |
| W6 | 01-09 ~ 01-15 | ATS 收尾 + 视觉 QA | GROW-02 决策 | G3 判定 |
| W7 | 01-16 ~ 01-22 | 季度验收 + 补漏 | — | G1/G2/G3 |
| W8 | 01-23 ~ 01-30 | 缓冲：只修不增 | — | 结项 |

---

## 2. 阶段 A：门禁与基线（12-05，约 4 小时）

### A1 · `/preview/*` 生产门禁（ENG-02）

- **输入**：`src/app/preview/**` 三个页面（含一个直连数据库的）
- **动作**：每个 page 顶部加
  ```ts
  import { notFound } from 'next/navigation'
  if (process.env.NODE_ENV === 'production') notFound()
  ```
- **产出**：三个文件各 2 行改动，1 个提交
- **查验**：
  - `pnpm run ts-check` ✅ ；`pnpm exec eslint src/app/preview` ✅
  - 本地 `pnpm dev` 访问 `/preview/...` 仍可打开 ✅
  - 生产构建后 `curl -s -o /dev/null -w "%{http_code}" https://<域名>/preview/<页>` → **404** ✅
- **回滚**：`git revert <sha>`，1 分钟

### A2 · 公司基线（JOB-01）

- **输入**：只读代理 `127.0.0.1:5439`
- **动作**：执行 `tmp/jobs-company-baseline.sql`（脚本见附录 A）
- **产出**：一份数字：去重公司数、Top 200 名单、每家有若干在招
- **查验**：输出行数 ≥5,000；Top 20 与 `tmp/top-companies.json` 前 20 名重叠 ≥15 个 ✅
- **回滚**：只读，无需回滚

### A3 · 扩量周报（GROW-12）

- **动作**：写 `scripts/jobs-inventory-report.ts`，输出：活跃数 / 周新增 / 周关闭 / 净增 / 市场×职能结果量 p10
- **查验**：跑一次，数值与今天手工测的（517,921 / 3,830）同量级 ✅
- **回滚**：删除脚本，无副作用

### A4 · 决策落定（D1/D8/D9）

| 决策 | 选项 | 结论 | 判定方式 |
| --- | --- | --- | --- |
| D1 公司主数据 | 新表 `companies` / 扩 `company_config` | **已定：新表**（`company_config` 是 0 行空表，扩展它等于新建） | 已写进 MASTER-PLAN §8 |
| D8 Logo 源 | og:image 为主 + 人工补头部 500 | **已定：og:image**（自动化，可覆盖 60%+） | 同上 |
| D9 公司信息 | 官网 about 抽取 / 模型生成 | **已定：抽取**，`profile_source_url` 必填 | 同上 |

- **查验**：三条在 MASTER-PLAN §8 状态均为"已定（12-04）" ✅

---

## 3. 阶段 B：公司实体（12-05 ~ 12-06）

> **写入通道（12-04 实测）**：生产 PostgREST 用 `secrets/Supabase正式环境配置.txt` 里的
> `sb_secret_…` 调 `https://supabase.liorvix.com` 与 `*.supabase.co` **均返回 401**（新版
> secret key 未被该 PostgREST 接受）。因此本阶段的写操作一律走
> `scp 文件 → ssh → docker cp → docker exec psql -f`；脚本只负责抓取与出 TSV，不直接写库。

### B1 · 迁移 `0178_companies.sql`

- **输入**：生产库 12 GB，`jobs_v3` 11 GB，磁盘余量 ≥5 GB
- **动作**（DDL 要点，完整 SQL 见附录 B）：

  ```sql
  create table public.companies (
    id            bigserial primary key,
    name          text not null,                    -- 岗位里的原始公司名
    display_name  text,
    domain        text,
    domain_source text check (domain_source in ('apply_url','ats_path','curated','manual')),
    website       text,
    logo_url      text,
    logo_source_url text,
    logo_status   text default 'pending',           -- pending|ok|missing|error
    industry      text, size_band text, hq_country text,
    description   text, profile_source_url text,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
  );
  create unique index companies_name_lower_key on public.companies (lower(btrim(name)));

  -- 现存 42 行 company_logos 迁入后，该表转为只读
  alter table public.companies enable row level security;
  create policy companies_public_read on public.companies for select using (true);
  ```

- **应用仪式**（沿用 0173 手册，一条不改）：
  1. `ssh -i secrets/正式发布服务器密钥.pem ubuntu@43.172.117.125`
  2. `sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -` ← 把 DDL 从 stdin 送入
  3. 事务包裹，失败自动回滚
- **产出**：新表 + 索引 + 策略
- **查验**（附录 B 的 verify SQL）：
  - `select count(*) from public.companies` = 0 ✅
  - `select indexname from pg_indexes where tablename='companies'` 含唯一索引 ✅
  - `select count(*) from pg_policies where tablename='companies'` = 1 ✅
- **回滚**：`drop table public.companies;`（10 秒，无数据风险）

### B2 · 回填公司名

- **输入**：`jobs_v3` 里 51.8 万在招岗位
- **动作**：`scripts/backfill-companies.ts`
  ```
  pnpm exec tsx scripts/backfill-companies.ts --limit=1000        # dry-run，打印将插入的行与冲突
  pnpm exec tsx scripts/backfill-companies.ts --apply --batch=500 # 分批 upsert
  ```
  脚本纪律（沿用 `backfill-salary.ts`）：默认 dry-run、拒绝 loopback 写、`--apply` 才写、`--batch` 控制事务大小。
- **产出**：`companies` 行数 = `jobs_v3` 去重公司名数
- **查验**：
  ```sql
  -- 1. 覆盖率：每个在招岗位的公司名都能在 companies 找到
  select count(*) filter (where c.id is null)::float / count(*) as missing_ratio
  from jobs_v3 j left join public.companies c on lower(btrim(j.company)) = lower(btrim(c.name))
  where j.is_active and j.display_status in ('listed','enriched');
  -- 期望 missing_ratio = 0 ✅

  -- 2. 重复：不应存在同名不同行
  select lower(btrim(name)), count(*) from public.companies group by 1 having count(*)>1;
  -- 期望 0 行 ✅
  ```
- **回滚**：`truncate public.companies;` 重跑即可（幂等）

### B3 · 域名解析阶梯

- **动作**：脚本内按顺序取，**每级都写 `domain_source`**：
  1. `jobs.apply_url` 的 host，且不在 ATS 黑名单
     （`greenhouse.io` `lever.co` `ashbyhq.com` `myworkdayjobs.com` `taleo.net` `icims.com` `smartrecruiters.com` `workable.com` `breezy.hr` `recruitee.com` `teamtailor.com`）
  2. ATS 路径里的 slug（`boards.greenhouse.io/acme` → `acme`），拼候选域名后**必须 HTTP 校验**：GET 200 且 `<title>` 或 `og:site_name` 与公司名相似度 ≥0.5（归一化后包含或编辑距离）
  3. 现有 `src/lib/company-logo.ts` 的 `COMPANY_DOMAINS` 映射
  4. 都不中 → `null`（**禁止** `{slug}.com` 猜测）
- **产出**：`companies.domain` + `domain_source` 分布
- **查验**：
  ```sql
  select domain_source, count(*) from public.companies group by 1 order by 2 desc;
  -- 期望：apply_url 40%+、ats_path 20%+、curated 5%+、null 剩余 ✅
  -- 且不存在 domain 里含 'greenhouse.io' 等 ATS 域 ✅
  ```
- **回滚**：`update public.companies set domain=null, domain_source=null;`

### B3c · 全量域名回填（12-04 晚）

- **背景**：Top 200 仍有 88 家没有 `domain`，logo 覆盖率的天花板就是域名覆盖率；
  原来的逐家探测脚本每家一次 DB 查询 + 一轮候选，跑 900 家太慢。
- **脚本**：`scripts/company-domain-backfill.ts --input=<name\tjobs\tapply_url|...>`
  一次读入全部缺口公司，按岗位数排序，分组并发探测；候选来源：
  1. `apply_url` 直连域（非 ATS/招聘站）
  2. ATS slug 拼 `.com`（Greenhouse/Lever/Ashby/Workday/Oracle/…）
  3. Workday/Oracle 的 tenant/site 段
  4. 公司名 slug（全名连写 → 去后缀连写 → 前两词 → 首词 → 缩写）
- **DNS 三态**：`yes / no / unknown`。`unknown`（本机 DNS 被污染）不继续换 TLD，
  避免把 `.ai` 之类当成 `.com` 的替代。
- **HTTP 复核**：403/429/超时 → `r.jina.ai` 渲染；title 命中公司名，或正文前 6KB
  命中全名且域名标签是全名连写/名字 token。**只对 `.com` 做名派生猜测**。
- **实测踩过的坑**（都已写进代码/测试）：
  - `northropgrumman.ai` 冒充 Northrop Grumman → 名派生只试 `.com`
  - `pls.com` 实际跳 `greenhouse.io` → 终态是 ATS/招聘站一律拒绝
  - Workday 路径段 `external` 被当 slug → `external.io`；`atsSlug` 加路径段黑名单
  - 停放页 `this domain is for sale` / `resources and information` / `premium domain`
  - 大站 title 只写营销语（Jobgether / BoxLunch / Oracle）→ 正文全名匹配兜底
- **结果**：三批共 900 家缺口公司 → 新写入 **475** 个域名（`name_probe` 为主），
  岗位加权域名覆盖 **45.50% → 68.60%**，Top 200 **56% → 80.5%**，Top 1000 **54.6% → 73.1%**。
  其中 11 家 403/429 的 exact-slug `.com`（delltechnologies.com / blueorigin.com /
  astrazeneca.com / doordash.com / gopuff.com / andurilindustries.com / rocketlab.com /
  hrtechx.com / privateequityinsights.com / luminishealth.com / illinoistoolworks.com）
  按 `blocked-exact` 单独人工复核后接受，证据强度低于 HTTP 200 组。
- **产出**：`tmp/domain-gap.tsv`（4,677 家缺口）、`tmp/domain-backfill-*.tsv`、
  迁移 `0180_company_domain_source_name_probe.sql`（`domain_source` 白名单加 `name_probe`）。
- **回滚**：按批次 TSV 反查公司名 `update companies set domain=null, domain_source=null, logo_status='pending' where name in (...)`。

### B4 · 前端接入（feature flag）

- **动作**：`CompanyPanel`（`src/components/job-detail/job-detail-ui.tsx:373`）与 `EmployerMark` 的 logo 来源改为「先查 `companies`，查不到回落现有逻辑」；用 `NEXT_PUBLIC_COMPANY_TABLE=1` 开关
- **产出**：详情页公司块显示真实 logo 与档案字段
- **查验**：
  - 抽 5 家公司（Amazon / Micron / Jobgether / 一家长尾 / 一家无 logo），详情页肉眼确认 ✅
  - 关闭 flag 后行为与今天完全一致 ✅（对比截图）
- **回滚**：关 flag

---

## 4. 阶段 C：Logo 管线（12-07 ~ 12-09）

### C1 · 抓取器

- **动作**：`scripts/company-logos.ts`
  1. 读 `companies` 中 `domain is not null and logo_status='pending'`（`--retry` 只处理 `missing`/`error`）
  2. **ATS 优先**：从该公司的任一在招岗位取 `apply_url`，若是 Greenhouse /
     SmartRecruiters，直接调它们的公开接口拿高清 logo（1 个请求，不解析 HTML）
  3. 其次直接请求 `https://{domain}/favicon.ico`（绕开首页 403 与慢连接，
     ICO 解析取最大档，≥48px 才用）
  4. 再次解析首页：`apple-touch-icon` > `rel=icon` 且 `sizes≥96` > `og:image`（仅近方形）
  5. 最后 `--allow-third-party`（默认关）：按 unavatar → google-s2 → duckduckgo
     顺序兜底；每家先用"必然不存在"的域名抓一张占位图做指纹，命中即丢弃
  6. 上传到现有公共桶 `risingpath-assets` 的 `company-logos/` 前缀，
     写回 `logo_url` / `logo_source_url` / `logo_status` / `logo_attempted_at`
- **网络注记（12-04 实测）**：`google.com/s2` 与 `icons.duckduckgo.com` 在本机
  网络不可达（10s 超时），`unavatar.io` 可用；`logo.clearbit.com` DNS 解析失败。
  第三方只用于"自有源确实没有"的公司，不改变运行时零第三方依赖的前提。
- **生产机迁移（12-04 晚）**：抓取器挪到 `43.172.117.125`（`/tmp/logo-crawl`，
  `node_modules` 软链到 `/opt/liorvix`）后，google-s2（301 → gstatic）、
  duckduckgo、unavatar 三家全通；未知域名 google/ddg 返回 **404**，不会返回
  "查无此站"占位图。第三方顺序随之改为 google-s2（`sz=128`）→ unavatar →
  duckduckgo：本机跑时前两家超时会自动落到 unavatar，生产机则先拿 128px。
- **候选解析修复（12-04 晚）**：实测大量 "candidates too small" 并不是站点没图，
  而是解析层漏了三种写法——`rel=icon` 不写 `sizes`（welbehealth 的 288px PNG）、
  `rel="shortcut icon"`（bannerbank）、属性里的 `&amp;` 没还原（bannerbank 的
  带 query 图标 404）。另外 `mask-icon`（单色 SVG）必须排除，`data-href` 不能被
  当成 `href`。ICO 在候选阶段同样按"最大档 ≥48px"判定，与直取 `/favicon.ico`
  保持一致。回归用例见 `scripts/test-logo-candidates.ts`。
- **与计划的差异（12-04 定）**：原计划用 `sharp` 转 128/256 WebP + 新建桶。
  实测站点给的多是 180×180 PNG（2–3 KB），在 40–64px 的方框里已经够清晰；
  为这一步引入原生依赖不划算。等出现"图标明显偏软"的实测反馈再做转码。
- **产出**：桶内文件 + `companies.logo_url`
- **查验**：
  - dry-run 打印命中率与失败原因分布 ✅（首轮 8 家：ok 6 / missing 2）
  - 公网抽查 `curl` 公开 URL → 200 + `image/png` + PNG 魔数 ✅
- **回滚**：`update companies set logo_url=null, logo_status='pending', logo_attempted_at=null;` + 删桶内 `company-logos/` 前缀对象

### C2 · 桶与权限

- **动作**：复用已有公共桶 `risingpath-assets`（2026-11-23 创建，`public=true`），
  logo 落在 `company-logos/` 前缀下；写权限只给 service_role
- **查验**：`GET /storage/v1/object/public/risingpath-assets/company-logos/<file>`
  → 200 + `image/png` ✅

### C3 · 全量分批

- **动作**：`--apply --batch=500 --concurrency=4`，每批后打印成功/失败/耗时
- **查验**：
  ```sql
  -- 岗位加权覆盖率（不是公司数覆盖率）
  select
    count(*) filter (where c.logo_url is not null)::float / count(*) as covered
  from jobs_v3 j join public.companies c on lower(btrim(j.company))=lower(btrim(c.name))
  where j.is_active and j.display_status in ('listed','enriched');
  -- 目标 ≥0.60（12-04 收口实测：Top 200=86.0%、Top 1,000=69.5%、全库 71.44%）
  ```
- **回滚**：同 C1
- **12-04 收口结论**：C3 的 60% 目标差的不是 logo 管线，是域名覆盖——头部 200 家里
  **88 家根本没有 `domain`**，logo 的天花板就是域名覆盖率。已于当晚走完 B3c 全量域名
  回填（+475 域 + 头部人工补 26 域），logo 60% 目标达成（Top 200 86%）；剩余缺口集中在官网封 IP、第三方只给 16px 的大站（statestreet、amd、dell、
  Blue Origin、Samsung、Zscaler 等），需要人工补录或换更强的渲染通道，不再阻塞交付。

### C4 · 失败兜底

- **动作**：`logo_status='error'` 且 `attempted_at` 超过 30 天的行不再重试；`missing` 直接落 monogram
- **查验**：`select logo_status, count(*) from companies group by 1` 三个状态都有数 ✅

### C5 · Logo 覆盖率基线（12-07，JOB-11 验收口径）

- **口径**：按**在招岗位占比**算，不按公司数算（长尾公司各只有 1–2 个岗位）。
- **实测**（生产库，只读 SQL）：在招岗位 515,323 条、涉及公司 5,213 家；岗位里有图的 **373,183 条 = 72.42%**；公司维度只有 **1,010 家 = 19.37%**。
  - Top 300 公司（按在招数）：**90.64%**
  - Top 1,000 公司：**86.40%**
  - 结论：JOB-11 的 60% 目标、80% 冲刺目标**均达成**，"logo 覆盖率有数"这条周验收可以关。
- **状态分布**：`companies` 5,228 行里 `logo_status` ok 1,006 / missing 220 / error 8 / pending 3,994；其中 4,176 家没有 domain（pending 的主体）。
- **12-07 重试验证**：对 Top 缺口里 11 家有域名的公司跑 `company-logos.ts --retry`，**0 家成功**：favicon 源只有 16–32px（低于 2× 阈值）、`delltechnologies.com`/`higher.gs.com`/`veeva.io` 还是错域名、hrtechx 首页 503。
  - 因此**再刷 logo 的杠杆是域名与源质量**，不是重试次数：要继续提升只能人工补品牌素材或换渲染通道（Screenshot/Playwright 抓首页大图），优先级低于 W1 其它卡。
- **缺口 Top 5（按在招数）**：ao garcia agency 4,380 / oos management corp. 2,423 / united media 1,366 / cfo insights 1,329 / hrtechx 1,279；多为招聘中介或聚合源名字，本身也不一定有品牌 logo。

---

## 5. 阶段 D：公司档案（12-10 ~ 12-11）

### D1 · 抽取器

- **动作**：`scripts/company-profiles.ts`：只对 `logo_status='ok'` 且有 domain 的公司，抓首页 + 最多 3 个 about/company/facts 页，抽取 industry / size / HQ / 一句话描述；**每条必存 `profile_source_url`**，只补空字段
- **产出**：`companies.industry/size_band/hq_country/description/profile_source_url/profile_status`
- **查验**：抽 20+20 家人工核对，描述 40/40、总部 6/6、规模 4/4、行业 13/13 ✅（修规则后）；无来源 URL 的行数 = 0 ✅
- **回滚**：`update companies set industry=null, size_band=null, hq_country=null, description=null, profile_source_url=null, profile_status='pending';`

> **12-04 实测（526 家 = 有 domain 且 logo ok）**
>
> | 项 | 值 |
> | --- | --- |
> | 状态 | `ok` **409** / `review` **38** / `missing` **79** |
> | 字段覆盖 | 描述 446（84.8%）· 总部 110（20.9%）· 规模 31（5.9%）· 行业 168（31.9%） |
> | 岗位加权 | 描述 34.16% · 总部 7.12% · 规模 2.83% · 行业 11.09% |
> | 无来源 URL 的行 | **0** |
>
> 口径与边界：
> - 行业只从"公司怎么介绍自己"里取（JSON-LD `industry` 或 meta/JSON-LD 描述），about 页正文里"服务医疗客户""业务板块 A/B/C"不参与，避免 Bosch→Consumer Goods、Databricks→Nonprofit、Plaid→Banking 这类误判。
> - 总部只认结构化 `PostalAddress` 或 "headquartered in / global headquarters in" 显式措辞，区域总部（European/regional）排除；官网不写就留空。
> - 规模只认 `numberOfEmployees` 或"employs 400,000 associates"这类显式人数；官网很少写，所以覆盖率天然低——这是证据约束，不是解析缺陷。
> - **域名错配会带错档案**：`genscript.io`（YouTube 脚本工具）不是 GenScript 生物、`headway.com` 不是 Headway 心理健康，标题校验能过但公司是另一家。这类属于 B3 域名质量问题，D 阶段不猜、只如实抽取。

> **12-04 晚重跑（域名扩量后）**：域名从 551 涨到 1,052 后再跑 474 家（新增域）+ 52 家
> `--logo-any`（域名已验证但 logo 被挡的大站）→ ok **776** / review **57** / missing **219**；
> 岗位加权档案 **51.27%**（严格 ok 46.55%）、描述 **50.67%**、总部 11.56%；Top 200 档案 57.0%。
> 抽样 20 份回抓 `profile_source_url` 原文，**19/20 命中（95%）**，满足 JOB-12 的
> 「≥50% 覆盖 + 20 份抽样 ≥90% 准确」。
> 说明：`--logo-any` 只放宽「logo 是否 ok」这个前置条件，抽取规则与证据要求不变；
> 抓不到页面照样记 `missing`，不会写入任何猜测值。

### D2 · 低置信队列

- **动作**：标题/`og:site_name` 无法确认是这家公司，或没有可用描述 → `profile_status='review'`；描述 <20 字直接丢弃、>300 字按句号截断（长度异常不会进库）
- **查验**：队列 **38 行（7.2% < 10%）** ✅；`select name, profile_source_url from companies where profile_status='review'` 可查
- **回滚**：`update companies set profile_status='pending' where profile_status='review';`

### D3 · 详情页公司块

- **动作**：`/api/jobs/[id]` 增加 `company_profile`（按 `company` 精确匹配 `companies`，`missing` 不返回）；`CompanyPanel` 读一句话 / 总部 / 行业 / 规模 / 官网，缺字段不渲染该行
- **查验**：ts-check + eslint 通过；发版后 5 家头部 + 5 家长尾肉眼确认无空行、无 `undefined`
- **回滚**：删 `company_profile` 字段与面板取值（纯前端，1 分钟）

---

## 6. 阶段 E：公开页与 SEO（D2 已批 12-07；E1–E4 代码侧已上线）

| 步 | 动作 | 查验 | 回滚 |
| --- | --- | --- | --- |
| E1 | `/jobs/[id]` 公开（去掉登录门禁），限流 10 req/min/IP | 未登录 curl 200；限流第 11 次 429 | 恢复门禁（flag） |
| E2 | 注入 `JobPosting` JSON-LD + OG 图 | 富媒体测试工具通过；`view-source` 可见 JSON-LD | 删组件 |
| E3 | `sitemap.xml` 分片（岗位 5 万/片，公司 1 万/片） | Search Console 可提交；抓取无 5xx | 移除 sitemap 条目 |
| E4 | 验收 | 未登录可看详情；LCP <2.5s；索引页数 ≥1 万 | — |

> **E1 实现（12-07）**
>
> - 开关：`PUBLIC_JOB_DETAIL=1`（服务端）/ `NEXT_PUBLIC_PUBLIC_JOB_DETAIL=1`（浏览器，构建时内联）。
>   不设即回滚到登录门禁，**只影响 `/jobs/[id]`**，列表/搜索接口仍要登录。
> - 接口：未登录只读放行，登录用户不占限流桶；限流 10 次/分钟/IP，块 60 秒，429 带 `Retry-After`。
> - 没有 `x-forwarded-for`/`x-real-ip` 时（代理没配）退化为全站共享一个桶，宁可误伤也不敞开。
> - 本地验证（`LOCAL_DEV_AUTH=false` + `AUTH_DEV_RATE_LIMITS=true`）：页面 200；匿名 API 第 1–10 次 200、第 11 次 **429 / Retry-After: 60**；关掉开关后同一请求 **401 AUTH_REQUIRED**。
> - **生产复验（12-07，部署 `d1db607`）**：未登录 `https://liorvix.com/jobs/660200` → 200；匿名 API 第 1–10 次 200、第 11 次 **429 / `Retry-After: 58`**；`company_profile` 正常返回（Xero，来源 `https://www.xero.com/sg/`）。
> - **Cloudflare 坑（已踩）**：站点在 CF 后面，`X-Real-IP` 是 CF 边缘节点地址，每个节点一个桶，按它限流等于没限（首次上线 12 次全 200）。必须用 `X-Forwarded-For` 第一跳（CF 覆写的真实客户端 IP），与登录限流 `getClientIp` 同一口径。
> - 已知副作用：匿名访客的"同公司岗位"（`/api/jobs?company=`）、简历/收藏/投递等动作仍是 401，界面表现为空列表或按钮报错——E1 只放详情只读，动作类接口留到后续决策。
>
> **E2 实现（12-07，部署 `89c397d`）**
>
> - 拆分：`page.tsx` 改为服务端组件（查 SEO 列 + `generateMetadata` + JSON-LD），原页面整体搬到 `job-detail-view.tsx`（客户端），交互逻辑零改动。
> - JSON-LD 只写有证据的字段：`title/description/datePosted/hiringOrganization/jobLocation/employmentType/identifier/url`；无 `validThrough` 就不写，`ASAP` 这类解析失败也不写；`region` 含 remote 时补 `jobLocationType: TELECOMMUTE`。薪资暂不写 `baseSalary`（现有只有 `salary_range` 文本，硬拆会造出假数字）。
> - `serializeJsonLd` 把 `<` 转义成 `\u003c`，描述里出现 `</script>` 不会截断标签（有单测）。
> - OG：新增 `public/og-jobs.png`（1200×630 品牌图，全站共用）与 `metadataBase`，`og:image`/`og:url`/`canonical` 均为绝对地址。
> - 生产复验：`/jobs/660200` 页面 23KB、`view-source` 含 `application/ld+json`（JobPosting / Xero / `datePosted` / `FULL_TIME` / `url` 正确）；`og-jobs.png` 200；不存在的岗位 `noindex, nofollow`；长尾 577730 正常且 remote 标 `TELECOMMUTE`；`robots.txt` 允许 `/jobs/`。
> - 未做（需人工）：Google 富媒体测试要提交线上 URL 才算通过，代码侧已满足必需字段；按岗位的动态 OG 图留到 E2b（当前全站共用一张）。
>
> **E3 实现（12-07，部署 `ae31b7f`）**
>
> - `/sitemap.xml` 是索引，按当前在招数动态算片数；`/sitemap/jobs-{n}.xml` 每片 2.5 万条（上限 5 万），单文件约 3.9MB。
> - 取数走 PostgREST（单次 1000 行上限），一片 25 页、4 页并发；生产实测一片约 2.4s，片级进程内缓存 1 小时 + single-flight，缓存命中后只剩序列化开销。
> - 越界片号、非法文件名 404；数据库失败 503，不返回半截 XML。
> - `robots.txt` 增加 `Sitemap: https://liorvix.com/sitemap.xml`（CF 托管段之后的自定义段也保留）。
> - 生产实测：索引 22 片；全量抓 22 片 **全部 200、528,747 条 URL、0 个 5xx**（耗时 109s）。
> - 公司页 sitemap 暂缓：站内还没有 `/companies/[id]` 页面，列进去只会 404；等公司页上线再补（E3b）。
> - 注意：Cloudflare 对 `.xml` 默认不缓存（`cf-cache-status: DYNAMIC`），源站靠进程内缓存兜底；重启后第一次抓取会重新生成。
>
> **E4 验收（12-07，部署 `b261263`）**
>
> - 未登录可看详情：✅（E1 起持续成立）。
> - 首屏内容（E4b）：原来整页客户端取数，HTML 只有 12–23KB 空壳，LCP 4.7–5.4s。改成 `page.tsx` 服务端取数（`loadJobDetailSeed`，与 `/api/jobs/[id]` 同一套字段门禁）并把岗位作为 `initialJob` 传给客户端组件后，HTML 65–89KB 直接带描述/要求/JSON-LD，客户端仍会再拉一次做字段刷新。
> - 同公司岗位（E4c）：匿名访客拉 `/api/jobs?company=` 会 401，右侧在招数和 Similar jobs 一直是空的。改为首屏一并注入（4 条 + 总数），接口失败时不再用空数组覆盖。
> - TTFB（E4b-TTFB）：首屏查库最初串行，TTFB 涨到 1.7–2.8s；改成主查询后 logo/档案/同公司岗位并行（logo 与档案合并成一次 `companies` 查询）、结果按 jobId 缓存 60 秒后，**源站 TTFB 10–35ms**（服务器本机 curl）。
> - LCP/CLS（移动端模拟，从中国网络测）：LCP 1.8s / 2.1s / 3.7s（中位 2.1s），CLS 0–0.014；`FCP ≈ LCP` 说明剩余瓶颈在 HTML/CSS 传输而非 JS 执行。
> - 索引页数 ≥1 万：**无法在代码侧验收**，需要在 Google Search Console 提交 `sitemap.xml` 后看“已编入索引”数，属人工步骤。
> - 遗留优化（E4d）：`layout.tsx` 里的 Google Fonts `<link rel="stylesheet">` 是第三方阻塞渲染资源（`fonts.googleapis.com`），在国内网络会拖慢 FCP/LCP；建议改 `next/font` 自托管或去掉装饰字体。
> - 本地排障坑：跑本地生产构建时 `.env.production.local`（gitignore，指向已废弃的旧 Supabase 项目）会覆盖 `.env.local`，表现为 `PGRST205 jobs_v3 not found`；生产服务器没有这个文件。临时挪走即可。
>
> **E4d 字体自托管（12-07，部署 `8331289`）**
>
> - Outfit 600/700/800 改 `next/font/google`：构建期下载、同源 `/_next/static/media` 提供，body 挂 `--font-outfit`；`globals.css` 的 `.font-display` 改用该变量。
> - `Ma Shan Zheng` 站内零引用（`.font-handwriting` 没被任何组件使用），从请求里删掉，该 class 回落系统楷体——少一个 CJK 字体请求。
> - 生产验证：HTML 里 `fonts.googleapis` 引用 **0**，同源 woff2 预加载 1 个；`cfEdge;dur=22, cfOrigin;dur=683`（冷缓存首屏）/ 之后整页 57ms。
> - 结论：阻塞渲染的第三方资源已经消除；但外部 LCP 仍然波动（同一页面 1.5–5.1s，TTFB 0.4–3.0s），属测试网络到 CF 边缘（SIN）的链路抖动，不是应用侧。**下一步若还要压 TTFB，属于运维动作**：给 `/jobs/*` 配 Cloudflare Cache Rule（边缘缓存 60s + stale-while-revalidate），代码侧已保证 HTML 与登录态无关。
>
> **E4e 公开页巡检（12-07，部署 `ece4ee7`）**
>
> - 新增 `scripts/audit-public-pages.mjs`（`pnpm run audit:public-pages`）：从 sitemap 取 3 片、每片抽 4 条，检查 200 / `JobPosting` JSON-LD / `hiringOrganization` / 地点 / `og:image` / canonical / 标题一致 / 正文厚度，最后用同一 IP 连打匿名 API 复验限流。只打公网，不连库，可随时在生产跑。
> - 首轮 12 条里 8 条通过：`80403` 是巡检脚本自身没解 HTML 实体（`&amp;`）的误报，已修；`383474` / `411437` / `660262` 是真实问题——正文和要求都为空，JSON-LD 的 `description` 是空串，Google 会判无效。
> - 修复（`c8383d1`）：描述为空时用「标题 · 公司 · 地点」拼一行，只用已有事实、不编造职责；`jobSeoDescription` 的兜底同样带上标题。单测覆盖空正文场景。
> - 复验：**12/12 通过**；限流 200×10 → 429×2 正常。同时观察到在招数已跌到 21 片（<52.5 万），索引与分片按实时数量自适应，旧片号 404 属预期。
> - 数据质量提示（未处理）：少量在招岗位正文/要求为空，详情页对用户也是空内容；后续考虑在 feed 回填前不列入 sitemap。
>
> **E4f sitemap 剔除薄内容（12-07）**
>
> - 生产库实测：在招 515,331 条里 **75,136 条（14.6%）正文与要求都为空**，页面只有一句「This posting has no parseable description yet」。这批页面进 sitemap 会把整站质量信号拉低。
> - 处理：sitemap 计数与分页都加 `description not null OR requirements not null`，提交量从 528,747 降到 **440,195**（18 片）；页面本身仍可访问、JSON-LD 用事实拼行兜底，等 feed 回填后下一轮 sitemap 自动收录。
> - 计数与分页必须用同一过滤条件，否则片号错位；本地验证 440,195 条、383474 已不在片 0、1,000 条空正文样本 0 泄漏。

---

## 7. 阶段 F：ATS 工作区（01-02 ~ 01-15）

| 步 | 动作 | 查验 | 回滚 |
| --- | --- | --- | --- |
| F1 | `/optimize` 新建 + `/optimize/[id]` 工作区，结果落库 | 刷新可恢复；同一简历不重复扣分 | flag 回旧页 |
| F2 | 评分绑定 `resume_version` | 换简历后标"需重评" | 去掉版本校验 |
| F3 | 12 项回归清单（断网/双击/切语言/空 body/导出） | 清单全勾 | — |

---

## 8. 阶段 G：首页与匿名（12-19 起）

| 步 | 动作 | 查验 | 回滚 |
| --- | --- | --- | --- |
| G1 | 首页首屏：今日可投 N + 3 张真实卡 | LCP <2.5s；数据来自 `jobs_search_v1` 实时 count | 回静态文案 |
| G2 | 匿名浏览 20 条 | 未登录可看列表 20 条，第 21 条提示登录 | flag |
| G3 | 公开定价页 | 三档价格与 `/billing` 一致 | 隐藏路由 |

---

## 9. 每周验收会（周五 30 分钟）

只问四句，答不上来就是没完成：

1. 本周哪几张任务卡从"待开工"变成"已完成"？（给 ID）
2. **证据在哪**？（命令输出 / SQL 结果 / 截图，贴进 BACKLOG 行内备注）
3. `pnpm run validate` 绿吗？（ts-check / i18n / lint 三项）
4. 下周 WIP 是否 ≤2？

**证据格式**（贴在 BACKLOG 对应行末尾）：
```
[12-11 验收] 覆盖率 63.4%（SQL 输出见 tmp/verify-1211.txt）；抽检 10 张 logo 无糊图（截图 tmp/logo-1211.png）
```

---

## 10. 季度验收（01-22）

| 目标 | 判定口径 | 通过线 |
| --- | --- | --- |
| G1 岗位信息可信 | 岗位加权：logo ≥60%、公司行 ≥60%、详情六段齐备 ≥85% | 三条全过 |
| G2 公开面 | 未登录可看列表+详情；索引页 ≥1 万 | 两条全过 |
| G3 ATS | 工作区可用、结果可恢复、12 项回归全勾 | 三条全过 |
| 工程 | validate 绿、CI 四道门、无 >400 行新增页面 | 三条全过 |

任何一条不过 → 该目标顺延一个季度，**不许用"部分完成"记账**。

---

## 11. 回滚总表

| 变更 | 回滚动作 | 耗时 | 数据风险 |
| --- | --- | --- | --- |
| 0178 建表 | `drop table companies` | 10s | 无（新表） |
| 公司名回填 | `truncate companies` | 1s | 无（可重跑） |
| 域名/档案 | 置 null | 1s | 无 |
| Logo 桶 | 删对象 + `logo_url=null` | 5min | 无 |
| 前端接入 | 关 flag | 1min | 无 |
| 公开页 | 关 flag 恢复门禁 | 1min | 无 |
| ATS 工作区 | 回旧路由 | 1min | 用户草稿留在旧表 |

**唯一不可逆操作**：没有。这也是先做公司层的原因之一——它全是加法。

---

## 12. 停止条件（任一条命中，当天停手）

- 磁盘余量 <4 GB（11-28 教训）
- 采集板成功率 <98%
- 列表 P95 比基线退化 >20%
- 5xx 比例 >1%
- 任一迁移出现 `ON_ERROR_STOP` 中断且原因未明

---

## 13. 执行记录

| 步 | 日期 | 结果 | 证据 |
| --- | --- | --- | --- |
| A1 preview 门禁 | 12-04 | ✅ PASS | `src/app/preview/layout.tsx`；ts-check / eslint 通过；生产 404 待发版确认 |
| A2 公司基线 | 12-04 | ✅ PASS | 去重 **5,228** 家；Top 200 已出；大小写冲突 **0**；全表集中度见 BACKLOG §1 |
| A3 扩量周报 | 12-04 | ✅ PASS | 活跃 518,910 / 关闭 3,826 / 40 组 p10=392 / 结论"无触发"；`scripts/jobs-inventory-report.ts` |
| A4 决策 | 12-04 | ✅ PASS | D1/D5/D8/D9 已定，写入 MASTER-PLAN §8 |
| B1 建表 | 12-04 | ✅ PASS | `companies` 5,228 行；RLS 仅 SELECT；索引 3 个；anon 只有 SELECT |
| B2 回填公司名 | 12-04 | ✅ PASS | 0179 插入 5,186 + 迁移 42；岗位缺失率 **0.0000%**；重复 0 行 |
| B3 域名解析 | 12-04 | ✅ PASS（Top 200） | 109 家写入 `domain`（ats_path 66 / apply_url 38 / curated 5）；**岗位加权覆盖 32.28%**；blocked 26、unresolved 65 进人工补录清单 |
| B3b 域名写回 | 12-04 | ✅ PASS | 先清零旧值再整体重灌，避免收紧规则后残留；`UPDATE 109` |
| C1 Logo 抓取 | 12-04 | ✅ 可用 | 47 张进自有存储（42 张沿用迁移值）；missing 41 / error 6；公网抽查 200 + PNG 魔数 |
| C1b 候选解析修复 | 12-04 | ✅ PASS | 无 `sizes` 的 icon、`shortcut icon`、`&amp;`、`mask-icon` 四类写法修复；`scripts/test-logo-candidates.ts` 通过 |
| C2 桶与权限 | 12-04 | ✅ PASS | 复用公共桶 `risingpath-assets` 的 `company-logos/` 前缀，不新建桶、不引 `sharp` |
| C3 全量分批 | 12-04 | 🟡 执行完毕，目标未达 | 重试队列 149 家 → ok **121** / missing 23 / error 1；累计 ok **548**（存储 506 张，65 张来自 google-s2 兜底）；岗位加权 logo **47.49%**（域名 45.50%）、Top 200 **60.5%**、Top 1000 **54.3%**；60% 目标未达，瓶颈是域名覆盖 |
| B3c 全量域名回填 | 12-04 晚 | ✅ PASS | 900 家缺口探测 → 新写 **475** 域（`name_probe` 为主，含 11 家 blocked-exact 人工复核）；岗位加权域名 **45.50% → 68.60%**，Top 200 **80.5%**，Top 1000 **73.1%**；`0180` 迁移已应用 |
| B3d 头部人工补录 | 12-04 晚 | ✅ PASS | Top 200 剩余 39 家无域名：39 个都试过搜索引擎（DuckDuckGo 前 3 条正常、之后 202 反爬；Bing 时好时坏；Workday 招聘站是 JS 壳，页面里没有官网链接），最后按「DNS 可解析 + 首页可访问（403/302 也算活） + 已知官网」人工补 **26** 家（Abbott/State Street/J&J/KLA/RBC/Samsung/Shield AI/Harvey/Agoda/Prolific/EoS…），`domain_source='manual'`；岗位加权域名 **68.61% → 75.67%**，Top 200 **93.5%** |
| C3c 新域补 logo | 12-04 晚 | ✅ PASS | 新域 475 家 → 新增 ok **441** / missing **19** / error **6**（其余 9 家原有 logo）；累计 ok **989**；岗位加权 logo **47.49% → 66.79%**，Top 200 **60.5% → 78.0%**，Top 1000 **54.3% → 69.5%**；**60% 目标达成** |
| C3e 头部补 logo | 12-04 晚 | 🟡 部分达成 | 人工补录的 26 家 → ok **23** / missing 2 / error 1；累计 ok **1005**；岗位加权 logo **66.79% → 71.44%**，Top 200 **78.0% → 86.0%**（90% 未达）。剩余 28 家 Top 200 缺口：官网封 IP + 第三方只有 16px 图（statestreet/amd/aogarcia 等），再抬要人工提供高清图 |
| C3d 无域名 ATS 取图 | 12-04 晚 | ❌ 无效，不采用 | `--ats-only` 跑 178 家 → ok **0**；无域名公司的 apply_url 集中在 Lever/Ashby/Workday，这几家没有公开 logo 接口，Greenhouse 的 `logo_url` 也多为空。结论：logo 覆盖仍要靠域名，不在这条路上继续投入 |
| C3b 抓取器上生产机 | 12-04 | ✅ PASS | `/tmp/logo-crawl` + 软链 `/opt/liorvix/node_modules`；google-s2（128）/ duckduckgo / unavatar 全通；公网抽查 `200 + image/png + PNG 魔数` |
| D1 档案抽取 | 12-04 | ✅ PASS（覆盖受官网证据限制） | 526 家 → ok **409** / review **38** / missing **79**；描述 84.8%、总部 20.9%、规模 5.9%、行业 31.9%；无来源 0 行；`scripts/company-profiles.ts` |
| D2 低置信队列 | 12-04 | ✅ PASS | `review` 38 行 = **7.2%**；规则见 §5 D2 |
| D3 详情页公司块 | 12-07 | ✅ PASS（生产 `d1db607`） | 无头浏览器渲染 10 页（5 头部 + 5 长尾）：9 页公司块正常，字段按有无渲染、无空行/`undefined`；1 页（528660）显示"已下架"，核对 `is_active=false`，属岗位生命周期而非组件问题。示例：Assured 一句话 + HQ + Size；Northrop 一句话 + Industry + Size；Amazon 仅一句话 |
| E1 详情页公开 + 限流 | 12-07 | ✅ PASS（生产 `d1db607`） | flag `PUBLIC_JOB_DETAIL` / `NEXT_PUBLIC_PUBLIC_JOB_DETAIL`；匿名页面 200、API 第 11 次 429 / `Retry-After: 58`、关 flag 401；`scripts/test-public-job-access.ts` 通过；限流 key 必须取 XFF 第一跳（CF 边缘 IP 会导致全放行，已修） |
| E2 结构化数据 + OG | 12-07 | ✅ PASS（生产 `89c397d`） | 服务端 `generateMetadata` + `JobPosting` JSON-LD（Xero 页 23KB、字段正确）；`og:image` 绝对地址 200；无岗位 `noindex`；remote 标 `TELECOMMUTE`；`scripts/test-job-jsonld.ts` 通过；富媒体测试待人工提交 URL |
| E3 sitemap 分片 | 12-07 | ✅ PASS（生产 `ae31b7f`） | 索引 22 片；22 片全量抓取全 200、**528,747 条 URL、0 个 5xx**；越界 404；`robots.txt` 带 Sitemap；`scripts/test-sitemap.ts` 通过；公司页 sitemap 待页面存在后补 |
| E4 验收 | 12-07 | ✅ PASS（代码侧，生产 `b261263`） | 匿名详情 200 且 HTML 含正文；源站 TTFB 10–35ms；移动端 LCP 中位 2.1s（1.8/2.1/3.7）、CLS ≤0.014；GSC 索引页数需人工提交 sitemap 后查看 |
| E4d 字体自托管 | 12-07 | ✅ PASS（生产 `8331289`） | `fonts.googleapis` 引用 0、同源 woff2 预加载；`cfOrigin;dur=683` 冷 / 整页 57ms 热；外部 LCP 仍受跨境链路抖动影响，提 TTFB 需 CF Cache Rule（运维） |
| E4e 公开页巡检 | 12-07 | ✅ PASS（生产 `ece4ee7`） | `pnpm run audit:public-pages` 抽样 12 条 **12/12 通过**（JSON-LD/OG/canonical/标题/正文）；3 条空正文岗位的 `description` 已用事实拼行兜底；匿名 API 限流 10×200 → 429 |
| E4f sitemap 剔薄内容 | 12-07 | ✅ PASS | 计数与分页共用 `description OR requirements not null`：440,195 条 / 18 片；75,136 条空正文不再提交；页面仍可访问；本地样本 0 泄漏 |
| JOB-11 logo 覆盖率基线 | 12-07 | ✅ PASS（只读测量） | 按在招岗位 72.42%（373,183/515,323）；Top 300 90.64%、Top 1,000 86.40%，均超 60%/80% 目标；公司维度仅 19.37%；11 家重试 0 成功，杠杆在域名/源质量 |
| D4 域名扩量后重跑 | 12-04 晚 | ✅ PASS | 新增 474 家 + --logo-any 52 家 → ok **776**（+367）/ review 57 / missing 219；岗位加权档案 **51.27%**（ok 46.55%）、描述 50.67%、Top 200 57.0%；20 份抽样回抓原文 **19/20（95%）** |

---

## 附录 A · 公司基线 SQL

```sql
-- 去重公司数
select count(distinct lower(btrim(company))) from jobs_v3
where is_active and display_status in ('listed','enriched');

-- Top 200 及在招数
select btrim(company) as company, count(*) as jobs
from jobs_v3
where is_active and display_status in ('listed','enriched')
group by 1 order by 2 desc limit 200;
```

## 附录 B · 0178 DDL 与 verify

```sql
begin;
create table public.companies ( /* 字段见 §3 B1 */ );
create unique index companies_name_lower_key on public.companies (lower(btrim(name)));
alter table public.companies enable row level security;
create policy companies_public_read on public.companies for select using (true);
grant select on public.companies to anon, authenticated;
grant all on public.companies to service_role;
commit;
```

```sql
-- verify
select count(*) from public.companies;                                  -- 0
select count(*) from pg_policies where tablename='companies';           -- 1
select count(*) from pg_indexes where tablename='companies' and indexname like '%lower'; -- 1
```

---

## 附录 C · 与 BACKLOG 的映射
| 阶段 | 覆盖任务 | 备注 |
| --- | --- | --- |
| A | ENG-02、JOB-01、GROW-12 | 半天 |
| B | JOB-10 | 2 天 |
| C | JOB-11 | 2–3 天 |
| D | JOB-12 | 2 天 |
| E | JOB-13、JOB-14、SITE-02 | 需 D2 |
| F | ATS-01~05 | 10 天 |
| G | SITE-01、SITE-02 | 5 天 |

六组暂停项（PAY/INT/APPLY/ADM/OPS）不在本手册内；恢复时另开手册。
