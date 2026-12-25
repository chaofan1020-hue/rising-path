-- 0208_u7_3_us_visa_four_piece_and_dol_wages.sql
--
-- Stage U7-3A · 美国签证“四件套”（H-1B + DOL PERM 绿卡 + H-1B Cap-Exempt 免抽签 +
-- E-Verify STEM OPT）与 DOL OFLC 2026-2027 Prevailing Wage Level I-IV / LCA 实发薪资表。
--
-- Why
--   1. 在既有 company_sponsorship_records (0187/0188) 的 4 项官方记录基础上，无破坏扩展
--      3 项美国联邦/雇主官方可溯源项目：
--        - us_perm       : US DOL OFLC PERM Disclosure Data (FY2024-FY2026)
--        - us_cap_exempt : US DOL OFLC ACWIA (Form ETA-9141) + NCES IPEDS + NSF FFRDC
--        - us_everify    : Direct Employer Official ATS Verbatim E-Verify Participation Notice
--   2. 新增 dol_wage_benchmarks 表，存储官方 DOL OFLC Wage Year 2026-2027 法定
--      Prevailing Wage Level I-IV 以及 FY2025-FY2026 Certified H-1B LCA 实发分位（P25/P50/P75），
--      支持 (employer x track x state) -> (employer x track x US) -> (track x state) -> (track x US)
--      四级零幻觉降级查询。
--
-- Rollback（零破坏）
--   见 supabase/migrations/rollback_0208_u7_3_us_visa_four_piece_and_dol_wages.sql
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0208_u7_3_us_visa_four_piece_and_dol_wages.sql

begin;

-- 1. Extend company_sponsorship_records program enum safely
alter table public.company_sponsorship_records
  drop constraint if exists company_sponsorship_records_program_check;

alter table public.company_sponsorship_records
  add constraint company_sponsorship_records_program_check
    check (
      program in (
        'us_h1b',
        'us_perm',
        'us_cap_exempt',
        'us_everify',
        'uk_skilled_worker',
        'ca_lmia',
        'nl_ind_sponsor'
      )
    );

create index if not exists company_sponsorship_records_program_status_idx
  on public.company_sponsorship_records (program, status, company_id);

-- 2. Official DOL Prevailing Wage Level I-IV + Certified LCA Actual Wage Benchmarks
create table if not exists public.dol_wage_benchmarks (
  id bigserial primary key,
  scope_type text not null check (scope_type in ('employer_track_state', 'employer_track_us', 'track_state', 'track_us')),
  company_id bigint references public.companies(id) on delete cascade,
  track_key text not null,
  soc_code text not null,
  soc_title text not null,
  state_code text not null default 'US' check (state_code ~ '^[A-Z]{2}$'),
  pw_level_1 integer check (pw_level_1 is null or pw_level_1 > 0),
  pw_level_2 integer check (pw_level_2 is null or pw_level_2 > 0),
  pw_level_3 integer check (pw_level_3 is null or pw_level_3 > 0),
  pw_level_4 integer check (pw_level_4 is null or pw_level_4 > 0),
  lca_actual_p25 integer check (lca_actual_p25 is null or lca_actual_p25 > 0),
  lca_actual_p50 integer check (lca_actual_p50 is null or lca_actual_p50 > 0),
  lca_actual_p75 integer check (lca_actual_p75 is null or lca_actual_p75 > 0),
  lca_sample_size integer not null default 0 check (lca_sample_size >= 0),
  dominant_wage_level text check (dominant_wage_level is null or dominant_wage_level in ('Level I', 'Level II', 'Level III', 'Level IV')),
  wage_year text not null default '2026-2027',
  lca_fiscal_years text[] not null default '{}',
  source_name text not null,
  source_url text not null,
  updated_at timestamptz not null default now()
);

create unique index if not exists dol_wage_benchmarks_scope_uniq
  on public.dol_wage_benchmarks (scope_type, coalesce(company_id, 0), track_key, state_code);

create index if not exists dol_wage_benchmarks_company_track_idx
  on public.dol_wage_benchmarks (company_id, track_key, state_code)
  where company_id is not null;

create index if not exists dol_wage_benchmarks_market_track_idx
  on public.dol_wage_benchmarks (track_key, state_code)
  where company_id is null;

alter table public.dol_wage_benchmarks enable row level security;

drop policy if exists dol_wage_benchmarks_public_read on public.dol_wage_benchmarks;
create policy dol_wage_benchmarks_public_read
  on public.dol_wage_benchmarks
  for select
  to anon, authenticated
  using (true);

commit;
