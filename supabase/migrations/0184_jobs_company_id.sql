-- 0184_jobs_company_id.sql
--
-- D1-5 · 岗位与公司实体绑定（2026-12-10）
--
-- Why
--   `jobs_v3` 只有字符串 `company`。公司档案（简介/行业/规模/上市状态/Logo）全部挂在
--   `companies` 上，只能靠 `lower(btrim(company))` 临时 join：公司改名、别名、
--   同名不同实体（"Veeva" vs "Veeva Systems"、"State Street" vs 分行）时对不上，
--   而且每次查询都要在 68 万行上做字符串归一。
--   实体绑定的锚点应该是 `companies.id`，不是名字。
--
-- What this migration adds（只增一列，可空，零破坏）
--   * jobs_v3.company_id bigint  —— 指向 public.companies(id)
--   * index jobs_v3_company_id_idx（部分索引，只索引非空行）
--   * FK jobs_v3_company_id_fkey：on delete set null
--     删除公司档案不许连带删岗位；岗位在没绑定公司时仍要能读。
--
-- 为什么不塞回填
--   生产 68.8 万行回填是独立一步（见 scripts/jobs-company-id-backfill.sql，
--   按 id 窗口分批、可重入），迁移只负责结构，保证在空库/旧库都能秒过。
--   回填完成后需要再跑一次
--   `alter table public.jobs_v3 validate constraint jobs_v3_company_id_fkey;`
--   让约束进入已验证状态（新增行从建约束那一刻起就已经被校验）。
--
-- Rollback（零破坏）
--   alter table public.jobs_v3 drop constraint if exists jobs_v3_company_id_fkey;
--   drop index if exists public.jobs_v3_company_id_idx;
--   alter table public.jobs_v3 drop column if exists company_id;
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0184_jobs_company_id.sql
--
-- 幂等：列/索引/约束都有 if not exists 或 DO 判重；索引用 concurrently，
-- 不长时间锁写（本文件因此不能包在 begin/commit 里）。

alter table public.jobs_v3
  add column if not exists company_id bigint;

create index concurrently if not exists jobs_v3_company_id_idx
  on public.jobs_v3 (company_id)
  where company_id is not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.jobs_v3'::regclass
      and conname = 'jobs_v3_company_id_fkey'
  ) then
    alter table public.jobs_v3
      add constraint jobs_v3_company_id_fkey
      foreign key (company_id) references public.companies(id)
      on delete set null
      not valid;
  end if;
end $$;

comment on column public.jobs_v3.company_id is
  'D1-5 公司实体绑定（companies.id）。回填见 scripts/jobs-company-id-backfill.sql；空值表示该公司档案不存在。';
