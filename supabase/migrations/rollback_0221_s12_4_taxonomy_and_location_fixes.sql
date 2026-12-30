-- rollback_0221_s12_4_taxonomy_and_location_fixes.sql
-- Reverts Stage S12-4 taxonomy mapping additions and restores trigger column scope.
-- To fully restore pre-0221 `job_country_code` and `jobs_v3_sync_employment_kind`,
-- re-apply `0215_u8_6_job_country_code_target_multi_and_fixes.sql`, `0181_job_taxonomy.sql`,
-- and `0220_s12_2_filter_search_engine.sql`.

begin;

insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
values
  ('employment_kind', 'consultant', '合同', 1.00, 'exact'),
  ('employment_kind', 'agency', '合同', 1.00, 'exact')
on conflict (dimension, raw_key) do nothing;

drop trigger if exists jobs_v3_employment_kind_sync on public.jobs_v3;
create trigger jobs_v3_employment_kind_sync
before insert or update of job_type on public.jobs_v3
for each row execute function public.jobs_v3_sync_employment_kind();

commit;
