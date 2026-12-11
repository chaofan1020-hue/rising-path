# 企业官方签证数据更新与运维手册（V1-5）

> 本手册覆盖 `company_sponsorship_records` 的表结构迁移、USCIS H-1B / UK Home Office Skilled Worker 公开官方数据季度更新、实库 dry-run 核验与回滚方案。

## 1. 官方数据源清单（全免费公开下载）

| 国家 | 数据集 | 官方入口 / 直链 | 更新周期 | 核心字段 |
| --- | --- | --- | --- | --- |
| **US（美国）** | **USCIS H-1B Employer Data Hub** | [数据中心页面](https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub)<br>`https://www.uscis.gov/sites/default/files/document/data/h1b_datahubexport-2023.csv`（按财年替换年份） | 季度 / 年度 | `Fiscal Year`、`Employer`、`Initial Approval`、`Initial Denial`、`Continuing Approval`、`Continuing Denial` |
| **GB（英国）** | **UK Home Office Register of Licensed Sponsors (Workers)** | [GOV.UK 发布页](https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers)（脚本会自动抓取页面内最新的 `assets.publishing.service.gov.uk/...csv` 直链） | 工作日高频更新 | `Organisation Name`、`Type & Rating`（如 `A rating` / `A (Premium)`）、`Route`（仅取含 `Skilled Worker` 的记录） |

## 2. 数据库迁移与回滚（生产库操作）

迁移文件：[supabase/migrations/0187_company_sponsorship_records.sql](../supabase/migrations/0187_company_sponsorship_records.sql)

```bash
# 上线迁移（幂等）
psql -v ON_ERROR_STOP=1 -f supabase/migrations/0187_company_sponsorship_records.sql
```

如需完全回滚（零破坏，不影响 `jobs_v3` 或 `companies`）：

```sql
drop policy if exists company_sponsorship_records_public_read on public.company_sponsorship_records;
drop index if exists public.company_sponsorship_records_company_idx;
drop index if exists public.company_sponsorship_records_country_status_idx;
drop table if exists public.company_sponsorship_records;
```

## 3. 季度数据拉取与导入流程（Dry-Run 先行）

1. **Dry-Run 预览与本地缓存刷新**（自动拉取 GOV.UK 最新 CSV + USCIS CSV，输出 Top 25 US / Top 20 GB 对齐抽样到控制台与 `.tmp/visa-data/import-dry-run-summary.json`，同时更新本地非生产兜底文件 `.tmp/visa-data/company-sponsorship-lookup.json`）：

```bash
.\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts --refresh
```

2. **核验匹配质量**：检查控制台 Top 25 US / Top 20 GB 样本是否存在同名误配。如有误配或新别名，补充至 `src/lib/company-sponsorship-matcher.ts` 的 `CURATED_EMPLOYER_ALIASES` 或 `GENERIC_SINGLE_TOKENS` 并跑单测：

```bash
.\node_modules\.bin\tsx.cmd scripts/test-company-sponsorship-matcher.ts
.\node_modules\.bin\tsx.cmd scripts/test-sponsorship-fusion.ts
```

3. **如若政府站点更新年份或临时反爬**：可手动将官方 CSV 放入目录后指定路径导入：

```bash
.\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts --uscis-dir=./path/to/uscis-csvs --uk-file=./path/to/uk-sponsors.csv
```

4. **生产环境正式入库（需先确认 `.env` / `SUPABASE_URL` 指向生产库，脚本会主动拒绝向 `127.0.0.1:5439` 执行 `--apply`）**：

```bash
.\node_modules\.bin\tsx.cmd scripts/import-company-sponsorship.ts --apply
```

## 4. 四态融合与 `likely` 准入门槛说明

- `no`：只要 JD 本身拒绝赞助或包含 `ITAR` / `EAR` / `Security Clearance` / `U.S. Citizenship required`，**一票否决**，无论企业历史数据多少均显示为 `no`（`basis: 'jd'`）。
- `explicit`：JD 原文明确承诺支持赞助（如 `will sponsor`、`visa sponsorship is available`），附带原文摘录 `quote`。
- `likely`：JD 未写明（`unknown`），且同一国家（严格按 `company_id + country_code` 隔离）存在达标官方记录：
  - 美国（`us_h1b`）：近 3 财年总获批 `filings_3yr >= 5` 或 **新签获批 `initial_approvals_3yr >= 2`**；
  - 英国（`uk_skilled_worker`）：持有有效 Skilled Worker 牌照且未被吊销/暂停。
- `unknown`：岗位未提且无达标企业记录；中国大陆（`CN`）岗在 `unknown` 时标记 `notApplicable: true` 以供前端降噪展示。

## 5. 加拿大 ESDC LMIA / 美国 E-Verify 扩展指引

`0187_company_sponsorship_records.sql` 已预留 `program = 'ca_lmia'` 与 `country_code = 'CA'` 约束，`qualifiesForLikelySponsor` 已预置 `ca_lmia`（`filings_3yr >= 1`）分支。后续仅需在 `src/lib/company-sponsorship-matcher.ts` 新增 `parseCaLmiaCsv` 并接入 `import-company-sponsorship.ts` 即可零迁表启用。
