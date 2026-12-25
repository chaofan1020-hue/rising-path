-- rollback_0208_u7_3_us_visa_four_piece_and_dol_wages.sql
--
-- Reverts 0208 cleanly without touching pre-existing us_h1b / uk / ca / nl records.

begin;

drop policy if exists dol_wage_benchmarks_public_read on public.dol_wage_benchmarks;
drop index if exists public.dol_wage_benchmarks_market_track_idx;
drop index if exists public.dol_wage_benchmarks_company_track_idx;
drop index if exists public.dol_wage_benchmarks_scope_uniq;
drop table if exists public.dol_wage_benchmarks;

delete from public.company_sponsorship_records
  where program in ('us_perm', 'us_cap_exempt', 'us_everify');

drop index if exists public.company_sponsorship_records_program_status_idx;

alter table public.company_sponsorship_records
  drop constraint if exists company_sponsorship_records_program_check;

alter table public.company_sponsorship_records
  add constraint company_sponsorship_records_program_check
    check (program in ('us_h1b', 'uk_skilled_worker', 'ca_lmia', 'nl_ind_sponsor'));

commit;
