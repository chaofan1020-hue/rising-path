-- 0185_jobs_company_id_sync.sql
--
-- D1-5 · 让 `jobs_v3.company_id` 在写入路径上自动维护（2026-12-10）
--
-- Why
--   0184 只加了列 + 外键 + 一次性回填。同步器每天仍在往 jobs_v3 插新岗位，
--   这些新行如果不经过回填脚本，company_id 会一直是空 —— 绑定率会随着新数据
--   进来缓慢下降（口径是"非空率 ≥95%"，不能靠一次回填维持）。
--   这里用一个 BEFORE INSERT OR UPDATE OF company 触发器，按公司名归一
--   （lower(btrim(name))，companies 上有唯一索引）取 companies.id。
--
-- 取舍
--   * 只按名字精确绑定：名字查不到就留空（前端回落公司名文本），不猜实体。
--   * 每次写入多一次索引查找（companies_name_lower_key），代价可忽略。
--   * 触发器不覆盖"公司改名"场景：companies.name 改了之后，历史行仍是旧 id，
--     需要时重跑 scripts/jobs-company-id-backfill.sql。
--   * on delete set null 的外键语义不变：删公司档案不会连带删岗位。
--
-- Rollback（零破坏）
--   drop trigger if exists jobs_set_company_id on public.jobs_v3;
--   drop function if exists public.set_job_company_id();
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0185_jobs_company_id_sync.sql
--
-- 幂等：function 用 create or replace，trigger 先 drop 再建。

create or replace function public.set_job_company_id()
returns trigger
language plpgsql
as $$
begin
  if new.company is null then
    new.company_id := null;
    return new;
  end if;
  select c.id into new.company_id
  from public.companies c
  where lower(btrim(c.name)) = lower(btrim(new.company))
  limit 1;
  return new;
end;
$$;

drop trigger if exists jobs_set_company_id on public.jobs_v3;

create trigger jobs_set_company_id
  before insert or update of company on public.jobs_v3
  for each row
  execute function public.set_job_company_id();

comment on trigger jobs_set_company_id on public.jobs_v3 is
  'D1-5 公司实体绑定：写入/改公司名时按 lower(btrim(company)) 自动回填 company_id。';
