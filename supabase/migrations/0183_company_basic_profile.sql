-- 0183_company_basic_profile.sql
--
-- D1-5 · 公司基础画像（2026-12-10）
--
-- Why
--   1. `companies` 只有 `industry` / `size_band` / `hq_country` / `description`
--      四个自由文本字段，没有"上市状态 / 股票代码 / 员工人数 / 官方实体 ID"。
--      结果是：同一家公司在不同来源下有不同写法，复核时无法判断一条档案基于
--      什么证据、来自哪个官方源。
--   2. 生产库实测（2026-12-10，在招 546,356 条岗位）：Top 1,000 公司覆盖
--      80.51% 在招岗位，但其中 profile_status=missing 的大公司（IBM / Oracle /
--      JPMorgan Chase / Uber / Morgan Stanley / AstraZeneca / Stryker …）官网
--      about 页要么反爬要么纯 JS，旧脚本抽不到。这些公司都有 SEC EDGAR /
--      Wikidata / Wikipedia 官方记录，靠官方源补是唯一可持续的路子。
--   3. 官方源能给出可核验的强标识：SEC CIK（9 位补零）、Wikidata QID、
--      ticker + exchange。这些是"同一实体"的锚点，后续岗位绑定 company_id
--      必须依赖它们，不能依赖公司名字符串。
--
-- What this migration adds（只增列、全部可空或有默认值、零破坏）
--   * listed_status   text not null default 'unknown'
--                     check in ('public','private','unknown')
--                     ——没有明确证据（SEC 命中 / Wikidata P414）就保持 unknown，
--                       绝不把"查不到"写成 private。
--   * ticker text / exchange text / employees integer (> 0)
--   * wikidata_qid text / sec_cik text / website text
--   * profile_fields  jsonb —— 逐字段证据：
--                     {"description":{"source_kind":"wikidata",
--                                     "source_url":"https://www.wikidata.org/wiki/Q…",
--                                     "fetched_at":"2026-12-10T…Z"}, …}
--   * enrichment_source text check in ('sec_edgar','wikidata','wikipedia','official_site')
--   * enriched_at timestamptz —— 跑批时间戳，用于 30 天幂等跳过
--   * index companies_listed_status_idx
--   * view company_job_volume —— 岗位量（lower(btrim(company)) 聚合在招岗位），
--     跑批选公司用；岗位量是公共数据，anon/authenticated 可读。
--
-- 明确不做
--   * 不改 `jobs_v3` 表结构（company_id 外键不在本轮范围）
--   * 不回填任何已有行的业务字段；数据由 scripts/company-profile-enrich.ts 补
--
-- Rollback（零破坏）
--   drop view if exists public.company_job_volume;
--   drop index if exists public.companies_listed_status_idx;
--   alter table public.companies
--     drop column if exists listed_status,
--     drop column if exists ticker,
--     drop column if exists exchange,
--     drop column if exists employees,
--     drop column if exists wikidata_qid,
--     drop column if exists sec_cik,
--     drop column if exists website,
--     drop column if exists profile_fields,
--     drop column if exists enrichment_source,
--     drop column if exists enriched_at;
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0183_company_basic_profile.sql
--
-- 幂等：每一列都是 `add column if not exists`，索引/视图都带 if not exists。

begin;

alter table public.companies
  add column if not exists listed_status text not null default 'unknown'
    check (listed_status in ('public', 'private', 'unknown')),
  add column if not exists ticker text,
  add column if not exists exchange text,
  add column if not exists employees integer
    check (employees is null or employees > 0),
  add column if not exists wikidata_qid text,
  add column if not exists sec_cik text,
  -- 0178 已建过 website；这里保留 if not exists，保证迁移可在旧库上重放
  add column if not exists website text,
  add column if not exists profile_fields jsonb
    check (profile_fields is null or jsonb_typeof(profile_fields) = 'object'),
  add column if not exists enrichment_source text
    check (enrichment_source is null or enrichment_source in ('sec_edgar', 'wikidata', 'wikipedia', 'official_site')),
  add column if not exists enriched_at timestamptz;

create index if not exists companies_listed_status_idx
  on public.companies (listed_status);

-- 岗位量视图：跑批按在招岗位数从多到少取 Top N。
-- 只读、无 company_id（本轮不动 jobs_v3），所以这里按名称归一 join。
create or replace view public.company_job_volume as
select lower(btrim(company)) as name_key,
       min(btrim(company)) as name,
       count(*)::int       as active_jobs
from public.jobs_v3
where is_active
group by 1;

grant select on public.company_job_volume to service_role, anon, authenticated;

commit;
