-- 0174: let the search view stand in for the listing projection.
--
-- 0173 defined jobs_search_v1 with an explicit column list, which was enough to
-- prove the vocabulary but not enough for the list endpoint: it also needs
-- audience, job_type, job_url, description, requirements_structured, …
-- Rather than duplicate the projection rules in two places, the view becomes
-- `v.*` + the four derived filter columns, exactly like jobs_listing_v3 does.
--
-- `create or replace view` cannot reorder or rename existing columns, so this
-- drops and recreates. Nothing consumed the view yet (0173 was applied minutes
-- before this file), and the only function that reads it (refresh_job_facets)
-- resolves relation names at call time.

drop view if exists public.jobs_search_v1;

create view public.jobs_search_v1 as
select
  v.*,
  public.job_employment_kind(v.job_type) as employment_kind,
  public.job_workplace_mode(v.workplace_type) as workplace_mode,
  public.job_experience_band(v.experience_min_years) as experience_band,
  public.job_has_salary(v.salary_range) as has_salary
from public.jobs_v3 v
where v.is_active
  and v.display_status in ('listed', 'enriched');

grant select on public.jobs_search_v1 to anon, authenticated;

comment on view public.jobs_search_v1 is
  'Searchable projection of the catalogue: jobs_v3 columns plus the canonical filter vocabulary (docs/job-filter-logic.md). Read-only.';

notify pgrst, 'reload schema';
