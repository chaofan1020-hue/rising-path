-- Rollback for 0201_company_quality_tier_ranking.sql
-- Safe to run if reverting Stage U3-1/U3-2.

drop index if exists public.idx_jobs_v3_active_tier_posted;
drop index if exists public.idx_jobs_v3_active_tier_country_posted;
drop index if exists public.idx_companies_quality_tier;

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

drop function if exists public.company_quality_tier_to_rank(text);

-- Note: views keep column compatibility or can be recreated from 0161/0182 before dropping column.
-- To drop columns completely, first recreate jobs_listing_v3 (0161) and jobs_search_v1 (0182), then:
--   alter table public.jobs_v3 drop column if exists company_tier_rank;
--   alter table public.companies drop constraint if exists companies_quality_tier_check;
--   alter table public.companies
--     drop column if exists quality_tier,
--     drop column if exists quality_score,
--     drop column if exists quality_signals,
--     drop column if exists quality_updated_at;

notify pgrst, 'reload schema';
