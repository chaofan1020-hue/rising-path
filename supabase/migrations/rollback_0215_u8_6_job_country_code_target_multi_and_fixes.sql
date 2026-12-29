-- Rollback for 0215_u8_6_job_country_code_target_multi_and_fixes.sql:
-- Re-inserts bare 'alexandria' -> 'EG' and restores 0214 `public.job_country_code(text)`.
-- Apply `supabase/migrations/0214_u8_5_job_country_code_iso_suffix_fix.sql` after running this file.

insert into public.job_country_taxonomy (token, kind, country_code, country_name, continent, priority)
values ('alexandria', 'city', 'EG', 'egypt', 'africa', 3)
on conflict (token, kind) do nothing;
