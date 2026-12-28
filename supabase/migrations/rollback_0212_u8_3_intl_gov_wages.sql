-- rollback_0212_u8_3_intl_gov_wages.sql
-- Reverts 0212_u8_3_intl_gov_wages.sql cleanly without touching jobs_v3 or dol_wage_benchmarks.

begin;

drop policy if exists intl_gov_wage_benchmarks_public_read on public.intl_gov_wage_benchmarks;
drop table if exists public.intl_gov_wage_benchmarks;

commit;
