-- rollback_0219_job_specialty_gin_exact_count.sql
create index if not exists idx_jobs_v3_active_specialty_tags_gin
  on public.jobs_v3 using gin (specialty_tags)
  where is_active = true
    and (is_closed is null or is_closed = false)
    and specialty_tags is not null
    and cardinality(specialty_tags) > 0;

drop index if exists public.idx_jobs_v3_active_specialty_tags_gin_v2;
notify pgrst, 'reload schema';
