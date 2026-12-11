-- 0187_company_sponsorship_records.sql
--
-- V1-2 · 官方企业签证背书记录表（2026-12-11）
--
-- Why
--   1. 只扫描 JD 文本无法突破 80%+ 岗位未写明签证政策的上限，必须引入政府官方公开
--      签证赞助数据库（USCIS H-1B Employer Data Hub / US DOL LCA / UK Home Office
--      Skilled Worker Register / Canada ESDC LMIA）按企业+国别补充官方背书。
--   2. 严格按 (company_id, country_code, program) 隔离：一家跨国公司在美国有 H-1B
--      历史，只说明其 US 岗位有历史支持，绝不误套用到该公司的 GB/CN 等其它国家岗位。
--
-- Rollback（零破坏）
--   drop policy if exists company_sponsorship_records_public_read on public.company_sponsorship_records;
--   drop index if exists public.company_sponsorship_records_company_idx;
--   drop index if exists public.company_sponsorship_records_country_status_idx;
--   drop table if exists public.company_sponsorship_records;
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0187_company_sponsorship_records.sql

begin;

create table if not exists public.company_sponsorship_records (
  id bigserial primary key,
  company_id bigint not null references public.companies(id) on delete cascade,
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  program text not null check (program in ('us_h1b', 'uk_skilled_worker', 'ca_lmia')),
  status text not null default 'verified' check (status in ('verified', 'revoked', 'unverified')),
  filings_3yr integer not null default 0 check (filings_3yr >= 0),
  initial_approvals_3yr integer not null default 0 check (initial_approvals_3yr >= 0),
  continuing_approvals_3yr integer not null default 0 check (continuing_approvals_3yr >= 0),
  approval_rate numeric(5,4) check (approval_rate is null or (approval_rate >= 0 and approval_rate <= 1)),
  license_rating text,
  fiscal_years text[] not null default '{}',
  matched_employer_names text[] not null default '{}',
  match_confidence text not null default 'normalized' check (match_confidence in ('exact', 'normalized', 'manual')),
  source_name text not null,
  source_url text not null,
  fetched_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, country_code, program)
);

create index if not exists company_sponsorship_records_country_status_idx
  on public.company_sponsorship_records (country_code, status, company_id);

create index if not exists company_sponsorship_records_company_idx
  on public.company_sponsorship_records (company_id);

alter table public.company_sponsorship_records enable row level security;

drop policy if exists company_sponsorship_records_public_read on public.company_sponsorship_records;
create policy company_sponsorship_records_public_read
  on public.company_sponsorship_records
  for select
  to anon, authenticated
  using (true);

commit;
