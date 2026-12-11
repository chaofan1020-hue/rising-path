-- 0188_company_sponsorship_nl_program.sql
--
-- V2-1 · 扩展企业签证背书表支持荷兰 IND 认证雇主名录（2026-12-11）
--
-- Why
--   在已有美国（us_h1b）、英国（uk_skilled_worker）、加拿大（ca_lmia）基础上，
--   新增荷兰移民局 IND 认证雇主公开名录（nl_ind_sponsor）。
--
-- Rollback（零破坏）
--   alter table public.company_sponsorship_records
--     drop constraint if exists company_sponsorship_records_program_check;
--   alter table public.company_sponsorship_records
--     add constraint company_sponsorship_records_program_check
--       check (program in ('us_h1b', 'uk_skilled_worker', 'ca_lmia'));
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0188_company_sponsorship_nl_program.sql

begin;

alter table public.company_sponsorship_records
  drop constraint if exists company_sponsorship_records_program_check;

alter table public.company_sponsorship_records
  add constraint company_sponsorship_records_program_check
    check (program in ('us_h1b', 'uk_skilled_worker', 'ca_lmia', 'nl_ind_sponsor'));

commit;
