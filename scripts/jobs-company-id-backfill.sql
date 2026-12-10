-- jobs-company-id-backfill.sql
--
-- D1-5 · 生产回填 `jobs_v3.company_id`（2026-12-10）
--
-- 用法（生产，psql 在容器里跑；SQL 从 stdin 进，避免本地换行/编码问题）：
--   $sql = Get-Content scripts/jobs-company-id-backfill.sql -Raw -Encoding utf8
--   $sql | ssh -i 'secrets/<key>.pem' ubuntu@43.172.117.125 `
--     "sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -f -"
--
-- 为什么分批
--   * 68.8 万行一条 UPDATE：生产上实测 10 分钟以上，中途断了整条回滚，
--     期间还会挡住 PostgREST 的写入。按 id 窗口切成 2 万行一批，每批独立事务，
--     断了从断点继续（条件里带 `company_id is null`，天然幂等）。
--   * owns 的映射表 `company_name_map` 是会话级 temp 表：`companies_name_lower_key`
--     是 lower(btrim(name)) 的唯一索引，映射天然一对一。
--
-- 口径
--   * 只按 `lower(btrim(company)) = lower(btrim(name))` 绑定，不做模糊匹配：
--     名字对不上的岗位宁可留空（前端回落公司名文本），也不猜实体。
--   * 回填期间触发器照常执行（`jobs_v3_sync_derived` 会重算 lane，值不变）；
--     跑完再 `validate constraint` 把外键从 not valid 升为已验证。
--
-- 验收
--   全表非空率 ≥95%（2026-12-10 实测 100.00%，仅 1 条历史脏名字未绑定）。

\timing on
set lock_timeout = '10s';
set statement_timeout = '0';

create temp table company_name_map as
select lower(btrim(name)) as k, min(id) as id
from companies
group by 1;
analyze company_name_map;

select format(
  'update jobs_v3 j set company_id = m.id from company_name_map m '
  || 'where j.id > %s and j.id <= %s and j.company_id is null '
  || 'and lower(btrim(j.company)) = m.k;',
  lo, lo + 20000
)
from generate_series(
  (select min(id) - 1 from jobs_v3),
  (select max(id) from jobs_v3),
  20000
) as g(lo)
\gexec

\echo == coverage ==
select count(*) total,
       count(company_id) filled,
       round(100.0 * count(company_id) / count(*), 2) pct
from jobs_v3;

select count(*) total,
       count(company_id) filled,
       round(100.0 * count(company_id) / count(*), 2) pct
from jobs_v3 where is_active;

\echo == unmatched company strings（留空即是这些） ==
select j.company, count(*) jobs
from jobs_v3 j
left join companies c on lower(btrim(c.name)) = lower(btrim(j.company))
where c.id is null
group by 1 order by 2 desc limit 20;

\echo == validate fk ==
alter table jobs_v3 validate constraint jobs_v3_company_id_fkey;
select conname, convalidated
from pg_constraint
where conrelid = 'public.jobs_v3'::regclass
  and conname = 'jobs_v3_company_id_fkey';
