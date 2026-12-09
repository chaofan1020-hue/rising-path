-- 0181_job_taxonomy.sql
--
-- T1 · 用工类型单源化（2026-12-08）
--
-- Why
--   1. `job_type` and `employment_kind` were two derivations of the same fact:
--      the API applied `job_type = ?` AND `employment_kind IN (?)`, dropping 153
--      internship rows; the UI only offered 实习/校招/社招, so 兼职/合同 had no
--      entry even though 0173 already classified ~10k rows into each.
--   2. `job_type` still mixes Chinese and upstream English spellings
--      (`Contract`/`contract`/`Part-time`/`FULL_TIME`). There was no place to
--      record "this spelling means that code" or "this spelling is new, log it".
--
-- What this migration adds
--   * `job_taxonomy`         — the six canonical codes (dimension employment_kind)
--                              with zh/en labels and filterability.
--   * `job_taxonomy_mapping` — raw spelling -> code, with a normalized lookup key,
--                              confidence and provenance (`exact`/`bootstrap`).
--   * `jobs_v3.employment_kind` — nullable, additive canonical column.
--   * a BEFORE trigger on `jobs_v3` that fills the column from the mapping on every
--     write, and records an unmapped spelling in `job_taxonomy_miss` instead of
--     guessing.
--   * `apply_employment_kind(jsonb)` — batched backfill entry point (service_role).
--   * `get_job_employment_kind_counts()` — one GROUP BY for /api/jobs/facets.
--   * the rebuilt `jobs_search_v1` view: `coalesce(employment_kind, legacy function)`
--     so the predicate is single and rows are visible before the backfill runs.
--   * the index the new predicate needs.
--
-- No job row is rewritten: `job_type` / `employment_category` keep their values.
-- The view keeps its 79 columns in the same order; the legacy
-- `job_employment_kind(text)` remains as the pure fallback for un-backfilled rows.
--
-- Apply
--   pnpm exec tsx scripts/migrate-supabase.ts --only=0181_job_taxonomy.sql
--   then (optional but recommended) run the backfill to populate the column:
--   pnpm exec tsx scripts/backfill-employment-kind.ts --dry-run
--   pnpm exec tsx scripts/backfill-employment-kind.ts --write
--
--   The index is built inline. On the 665k-row catalogue it briefly locks writes;
--   if that is not acceptable, run the `create index` statement separately with
--   `concurrently` (outside a transaction) after the rest of the file.
--
-- Rollback
--   1. Code first: set `JOBS_CANONICAL_KIND=false` — the API immediately returns
--      to the old `job_type` predicate; no schema change needed.
--   2. Then, when the old code has drained, in this order:
--        -- the view depends on the new column: restore 0176's view FIRST
--        drop view if exists public.jobs_search_v1;
--        -- (paste 0176's create view + grants here)
--        drop trigger if exists jobs_v3_employment_kind_sync on public.jobs_v3;
--        drop function if exists public.jobs_v3_sync_employment_kind();
--        drop function if exists public.apply_employment_kind(jsonb);
--        drop function if exists public.get_job_employment_kind_counts();
--        drop index if exists public.jobs_v3_active_employment_kind_posted_idx;
--        alter table public.jobs_v3
--          drop constraint if exists jobs_v3_employment_kind_check,
--          drop column if exists employment_kind;
--        drop table if exists public.job_taxonomy_miss;
--        drop table if exists public.job_taxonomy_mapping;
--        drop table if exists public.job_taxonomy;
--        drop function if exists public.job_taxonomy_key(text);
--   `job_type` / `employment_category` are untouched, so there is no data rollback.
--
-- Replay: every statement is idempotent (`if not exists`, `create or replace`,
-- `drop trigger if exists`), and the mapping bootstrap only fills keys that do not
-- exist yet.

begin;

-- ---------------------------------------------------------------- vocabulary key
-- One normalization for every spelling: trim, lower-case, collapse whitespace.
-- Underscores/hyphens stay significant because FULL_TIME / full-time / full time
-- are three distinct stored spellings that all map to the same code.
create or replace function public.job_taxonomy_key(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select nullif(lower(btrim(regexp_replace(coalesce(raw, ''), '\s+', ' ', 'g'))), '');
$fn$;

-- ---------------------------------------------------------------- dictionary
create table if not exists public.job_taxonomy (
  id bigserial primary key,
  dimension text not null,
  code text not null,
  label_zh text not null,
  label_en text not null,
  parity text not null default 'canonical',
  sort_order integer not null default 0,
  is_filterable boolean not null default false,
  created_at timestamptz not null default now(),
  constraint job_taxonomy_parity_check check (parity in ('canonical', 'legacy', 'deprecated')),
  constraint job_taxonomy_dimension_code_key unique (dimension, code)
);

comment on table public.job_taxonomy is
  'Controlled vocabulary per dimension (T1). code is the stored/filter value; label_zh/label_en are display only.';
comment on column public.job_taxonomy.parity is
  'canonical = the value the filter and column use; legacy = display-only fallback; deprecated = do not use.';

insert into public.job_taxonomy (dimension, code, label_zh, label_en, parity, sort_order, is_filterable)
values
  ('employment_kind', '实习',   '实习',   'Internship',       'canonical', 1, true),
  ('employment_kind', '校招',   '校招',   'New grad',         'canonical', 2, true),
  ('employment_kind', '社招',   '社招',   'Experienced hire', 'canonical', 3, true),
  ('employment_kind', '兼职',   '兼职',   'Part-time',        'canonical', 4, true),
  ('employment_kind', '合同',   '合同',   'Contract',         'canonical', 5, true),
  ('employment_kind', 'unknown', '未注明', 'Not specified',    'canonical', 6, true)
on conflict (dimension, code) do update set
  label_zh = excluded.label_zh,
  label_en = excluded.label_en,
  parity = excluded.parity,
  sort_order = excluded.sort_order,
  is_filterable = excluded.is_filterable;

create table if not exists public.job_taxonomy_mapping (
  id bigserial primary key,
  dimension text not null,
  raw_value text not null,
  -- Generated so every writer (trigger, backfill, seed) looks up the same key.
  raw_key text generated always as (public.job_taxonomy_key(raw_value)) stored,
  canonical_code text not null,
  confidence numeric(3, 2) not null default 1.00,
  match_method text not null default 'exact',
  updated_at timestamptz not null default now(),
  constraint job_taxonomy_mapping_confidence_check check (confidence between 0 and 1),
  constraint job_taxonomy_mapping_raw_value_key unique (dimension, raw_value),
  constraint job_taxonomy_mapping_raw_key_key unique (dimension, raw_key)
);

comment on table public.job_taxonomy_mapping is
  'Raw spelling -> canonical code (T1). raw_key is lower/trim/whitespace-normalized; exact rows are curated, bootstrap rows came from the pre-0181 classifier.';
comment on column public.job_taxonomy_mapping.match_method is
  'exact = curated mapping; bootstrap = generated from the 0173 classifier on the existing catalogue.';

-- Curated spellings. The 0173 function already recognized most of these via
-- regex; listing them here makes the mapping explicit and reviewable, and fixes
-- FULL_TIME / part_time / fixed_term (the old regex only accepted space/hyphen).
insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
values
  ('employment_kind', '实习', '实习', 1.00, 'exact'),
  ('employment_kind', 'intern', '实习', 1.00, 'exact'),
  ('employment_kind', 'interns', '实习', 1.00, 'exact'),
  ('employment_kind', 'internship', '实习', 1.00, 'exact'),
  ('employment_kind', 'internships', '实习', 1.00, 'exact'),
  ('employment_kind', 'co-op', '实习', 1.00, 'exact'),
  ('employment_kind', 'co op', '实习', 1.00, 'exact'),
  ('employment_kind', 'coop', '实习', 1.00, 'exact'),
  ('employment_kind', 'trainee', '实习', 1.00, 'exact'),
  ('employment_kind', 'apprentice', '实习', 1.00, 'exact'),
  ('employment_kind', 'working student', '实习', 1.00, 'exact'),
  ('employment_kind', 'summer analyst', '实习', 1.00, 'exact'),
  ('employment_kind', 'summer associate', '实习', 1.00, 'exact'),
  ('employment_kind', 'placement', '实习', 1.00, 'exact'),

  ('employment_kind', '校招', '校招', 1.00, 'exact'),
  ('employment_kind', '校园招聘', '校招', 1.00, 'exact'),
  ('employment_kind', 'campus', '校招', 1.00, 'exact'),
  ('employment_kind', 'campus hire', '校招', 1.00, 'exact'),
  ('employment_kind', 'new grad', '校招', 1.00, 'exact'),
  ('employment_kind', 'new graduate', '校招', 1.00, 'exact'),
  ('employment_kind', 'newgraduate', '校招', 1.00, 'exact'),
  ('employment_kind', 'graduate', '校招', 1.00, 'exact'),
  ('employment_kind', 'graduate program', '校招', 1.00, 'exact'),
  ('employment_kind', 'graduate programme', '校招', 1.00, 'exact'),
  ('employment_kind', 'entry level', '校招', 1.00, 'exact'),
  ('employment_kind', 'entry-level', '校招', 1.00, 'exact'),
  ('employment_kind', 'entry_level', '校招', 1.00, 'exact'),
  ('employment_kind', 'early career', '校招', 1.00, 'exact'),

  ('employment_kind', '社招', '社招', 1.00, 'exact'),
  ('employment_kind', 'experienced', '社招', 1.00, 'exact'),
  ('employment_kind', 'experienced hire', '社招', 1.00, 'exact'),
  ('employment_kind', 'professional', '社招', 1.00, 'exact'),
  ('employment_kind', 'full time', '社招', 1.00, 'exact'),
  ('employment_kind', 'full-time', '社招', 1.00, 'exact'),
  ('employment_kind', 'full_time', '社招', 1.00, 'exact'),
  ('employment_kind', 'fulltime', '社招', 1.00, 'exact'),
  ('employment_kind', 'ft', '社招', 1.00, 'exact'),
  ('employment_kind', 'fte', '社招', 1.00, 'exact'),
  ('employment_kind', 'regular', '社招', 1.00, 'exact'),
  ('employment_kind', 'regular employee', '社招', 1.00, 'exact'),
  ('employment_kind', 'permanent', '社招', 1.00, 'exact'),
  ('employment_kind', 'indefinite', '社招', 1.00, 'exact'),
  ('employment_kind', 'employee', '社招', 1.00, 'exact'),
  ('employment_kind', 'full time employee', '社招', 1.00, 'exact'),

  ('employment_kind', '兼职', '兼职', 1.00, 'exact'),
  ('employment_kind', 'part time', '兼职', 1.00, 'exact'),
  ('employment_kind', 'part-time', '兼职', 1.00, 'exact'),
  ('employment_kind', 'part_time', '兼职', 1.00, 'exact'),
  ('employment_kind', 'parttime', '兼职', 1.00, 'exact'),
  ('employment_kind', 'teilzeit', '兼职', 1.00, 'exact'),
  ('employment_kind', 'casual', '兼职', 1.00, 'exact'),

  ('employment_kind', '合同', '合同', 1.00, 'exact'),
  ('employment_kind', '外包', '合同', 1.00, 'exact'),
  ('employment_kind', 'contract', '合同', 1.00, 'exact'),
  ('employment_kind', 'contractor', '合同', 1.00, 'exact'),
  ('employment_kind', 'contracting', '合同', 1.00, 'exact'),
  ('employment_kind', 'temporary', '合同', 1.00, 'exact'),
  ('employment_kind', 'temp', '合同', 1.00, 'exact'),
  ('employment_kind', 'locum', '合同', 1.00, 'exact'),
  ('employment_kind', 'freelance', '合同', 1.00, 'exact'),
  ('employment_kind', 'consultant', '合同', 1.00, 'exact'),
  ('employment_kind', 'agency', '合同', 1.00, 'exact'),
  ('employment_kind', '1099', '合同', 1.00, 'exact'),
  ('employment_kind', 'prn', '合同', 1.00, 'exact'),
  ('employment_kind', 'seasonal', '合同', 1.00, 'exact'),
  ('employment_kind', 'fixed term', '合同', 1.00, 'exact'),
  ('employment_kind', 'fixed-term', '合同', 1.00, 'exact'),
  ('employment_kind', 'fixed_term', '合同', 1.00, 'exact'),

  ('employment_kind', '未知', 'unknown', 1.00, 'exact'),
  ('employment_kind', '未注明', 'unknown', 1.00, 'exact'),
  ('employment_kind', 'unknown', 'unknown', 1.00, 'exact'),
  ('employment_kind', 'not specified', 'unknown', 1.00, 'exact'),
  ('employment_kind', 'n/a', 'unknown', 1.00, 'exact'),
  ('employment_kind', 'na', 'unknown', 1.00, 'exact'),
  ('employment_kind', 'other', 'unknown', 1.00, 'exact')
on conflict (dimension, raw_key) do update set
  canonical_code = excluded.canonical_code,
  confidence = excluded.confidence,
  match_method = 'exact',
  updated_at = now();

-- ---------------------------------------------------------------- base column
alter table public.jobs_v3
  add column if not exists employment_kind text;

do $$
begin
  alter table public.jobs_v3
    add constraint jobs_v3_employment_kind_check
    check (employment_kind is null or employment_kind in ('实习', '校招', '社招', '兼职', '合同', 'unknown'));
exception
  when duplicate_object then null;
end $$;

comment on column public.jobs_v3.employment_kind is
  'Canonical employment kind (0181). Derived from job_type via job_taxonomy_mapping; nullable until backfilled. Do not write by hand.';
comment on column public.jobs_v3.job_type is
  'DEPRECATED (T1, 0181): legacy free-text alias. Read employment_kind instead; this column is kept for one release and for raw provenance.';

-- ---------------------------------------------------------------- classifier
-- Pure fallback for rows whose employment_kind has not been backfilled yet (and
-- for the view before the backfill). Semantics intentionally match the curated
-- mapping rows above; the mapping table stays authoritative for writes.
create or replace function public.job_employment_kind(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when btrim(raw) in ('实习', '校招', '社招', '兼职', '合同') then btrim(raw)
    when lower(btrim(raw)) in ('未知', '未注明', 'unknown', 'not specified', 'n/a', 'na', 'other') then 'unknown'
    when lower(btrim(raw)) ~ 'intern|trainee|apprentice|working student|co[ _-]?op|placement|summer analyst|summer associate' then '实习'
    when lower(btrim(raw)) ~ 'part[ _-]?time|teilzeit|casual' then '兼职'
    when lower(btrim(raw)) ~ 'contract|temporar|locum|freelance|1099|prn|seasonal|fixed[ _-]?term|consultant|agency' then '合同'
    when lower(btrim(raw)) ~ 'new[ _-]?grad|graduate|campus|entry[ _-]?level|early career' then '校招'
    -- Two spellings the 0173 classifier got wrong; they must agree with the
    -- curated mapping above or the view (pre-backfill) and the column
    -- (post-backfill) would disagree for the same raw value.
    when btrim(raw) = '校园招聘' then '校招'
    when lower(btrim(raw)) = 'temp' then '合同'
    when lower(btrim(raw)) in (
      'ft', 'fte', 'regular', 'permanent', 'indefinite', 'employee',
      'experienced', 'professional', 'regular employee', 'full time employee'
    ) then '社招'
    when lower(btrim(raw)) ~ 'full[ _-]?time|experienced|professional' then '社招'
    else 'unknown'
  end;
$fn$;

comment on function public.job_employment_kind(text) is
  'Pure fallback classifier for employment_kind (0181). The write path uses job_taxonomy_mapping; this keeps un-backfilled rows visible.';

-- The function's body changed (FULL_TIME / part_time / fixed_term now match), and
-- two 0173 indexes were built on `job_employment_kind(job_type)`. PostgreSQL does
-- not rebuild an expression index when the function changes, so leaving them
-- alone would make 社招 lookups silently miss FULL_TIME rows. Rebuild them here;
-- both are partial indexes over the active catalogue.
do $$
begin
  if to_regclass('public.jobs_v3_active_kind_posted_idx') is not null then
    reindex index public.jobs_v3_active_kind_posted_idx;
  end if;
  if to_regclass('public.jobs_v3_active_country_kind_posted_idx') is not null then
    reindex index public.jobs_v3_active_country_kind_posted_idx;
  end if;
end $$;

-- ---------------------------------------------------------------- mapping bootstrap
-- Every distinct raw spelling already in the catalogue gets a mapping row, using
-- the classifier above. One row per key; no row is guessed at display time.
insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
select
  'employment_kind',
  s.raw_value,
  public.job_employment_kind(s.raw_value),
  0.90,
  'bootstrap'
from (
  select distinct btrim(job_type::text) as raw_value
  from public.jobs_v3
  where job_type is not null and btrim(job_type::text) <> ''
) s
on conflict (dimension, raw_key) do nothing;

-- Hard guarantee: after the bootstrap no current spelling is unmapped. A future
-- spelling is allowed to fall to unknown, but it must show up in the miss log.
do $$
declare
  missing integer;
begin
  select count(*) into missing
  from (
    select distinct public.job_taxonomy_key(job_type::text) as raw_key
    from public.jobs_v3
    where job_type is not null and btrim(job_type::text) <> ''
  ) s
  where not exists (
    select 1
    from public.job_taxonomy_mapping m
    where m.dimension = 'employment_kind' and m.raw_key = s.raw_key
  );

  if missing > 0 then
    raise exception '0181: % raw job_type spelling(s) have no taxonomy mapping', missing;
  end if;
end $$;

-- Log spellings the classifier could only answer "unknown" for. Curated unknown
-- words (未知 / unknown / …) are expected and stay out of the miss log.
create table if not exists public.job_taxonomy_miss (
  dimension text not null,
  raw_value text not null,
  hits bigint not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint job_taxonomy_miss_pkey primary key (dimension, raw_value)
);

comment on table public.job_taxonomy_miss is
  'Unmapped raw spellings seen by the 0181 trigger or backfill. Review these and add an exact row to job_taxonomy_mapping; do not let them accumulate.';

insert into public.job_taxonomy_miss (dimension, raw_value, hits, first_seen_at, last_seen_at)
select 'employment_kind', s.raw_value, s.jobs, now(), now()
from (
  select btrim(job_type::text) as raw_value, count(*)::bigint as jobs
  from public.jobs_v3
  where job_type is not null and btrim(job_type::text) <> ''
  group by 1
) s
where public.job_employment_kind(s.raw_value) = 'unknown'
  and not exists (
    select 1
    from public.job_taxonomy_mapping m
    where m.dimension = 'employment_kind'
      and m.raw_key = public.job_taxonomy_key(s.raw_value)
      and m.match_method = 'exact'
  )
on conflict (dimension, raw_value) do update set
  hits = greatest(public.job_taxonomy_miss.hits, excluded.hits),
  last_seen_at = now();

-- ---------------------------------------------------------------- write path
-- One trigger for every writer (feed, connectors, admin, backfills): the column
-- can never disagree with the mapping. Unmapped spellings become explicit unknown
-- AND are recorded, never guessed.
create or replace function public.jobs_v3_sync_employment_kind()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  mapped_code text;
begin
  if new.job_type is null or btrim(new.job_type::text) = '' then
    new.employment_kind := 'unknown';
    return new;
  end if;

  select m.canonical_code into mapped_code
  from public.job_taxonomy_mapping m
  where m.dimension = 'employment_kind'
    and m.raw_key = public.job_taxonomy_key(new.job_type::text);

  if mapped_code is null then
    new.employment_kind := 'unknown';
    insert into public.job_taxonomy_miss (dimension, raw_value, hits, first_seen_at, last_seen_at)
    values ('employment_kind', btrim(new.job_type::text), 1, now(), now())
    on conflict (dimension, raw_value) do update set
      hits = public.job_taxonomy_miss.hits + 1,
      last_seen_at = now();
  else
    new.employment_kind := mapped_code;
  end if;

  return new;
end;
$fn$;

drop trigger if exists jobs_v3_employment_kind_sync on public.jobs_v3;
create trigger jobs_v3_employment_kind_sync
before insert or update of job_type on public.jobs_v3
for each row execute function public.jobs_v3_sync_employment_kind();

-- Batched backfill entry point, modelled on 0175's apply_* functions. The script
-- calls this with [{id, job_type}, …]; it updates only employment_kind, so
-- lifecycle columns and updated_at are not touched.
create or replace function public.apply_employment_kind(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  updated integer;
begin
  insert into public.job_taxonomy_miss (dimension, raw_value, hits, first_seen_at, last_seen_at)
  select 'employment_kind', i.job_type, 1, now(), now()
  from (
    select nullif(btrim(r ->> 'job_type'), '') as job_type
    from jsonb_array_elements(rows) as r
  ) i
  where i.job_type is not null
    and not exists (
      select 1
      from public.job_taxonomy_mapping m
      where m.dimension = 'employment_kind'
        and m.raw_key = public.job_taxonomy_key(i.job_type)
    )
  on conflict (dimension, raw_value) do update set
    hits = public.job_taxonomy_miss.hits + 1,
    last_seen_at = now();

  update public.jobs_v3 as j
  set employment_kind = coalesce(
    (
      select m.canonical_code
      from public.job_taxonomy_mapping m
      where m.dimension = 'employment_kind'
        and m.raw_key = public.job_taxonomy_key(j.job_type::text)
    ),
    'unknown'
  )
  from jsonb_array_elements(rows) as r
  where j.id = (r ->> 'id')::bigint;

  get diagnostics updated = row_count;
  return updated;
end;
$fn$;

revoke all on function public.apply_employment_kind(jsonb) from public, anon, authenticated;
grant execute on function public.apply_employment_kind(jsonb) to service_role;

-- ---------------------------------------------------------------- read model
-- Same 79 columns and order as 0176; only `employment_kind` changes from
-- "derived from job_type" to "canonical column first, pure fallback second".
-- Drop + create instead of create-or-replace: 0176's file header says it was
-- never applied, so an environment may still hold 0174's `v.*` projection, and
-- CREATE OR REPLACE cannot reorder a view. Nothing depends on the view (the
-- facet functions resolve it at call time), and the grant is restored below.
drop view if exists public.jobs_search_v1;

create view public.jobs_search_v1 as
select
  v.id,
  v.title,
  v.company,
  v.company_config_id,
  v.region,
  v.direction,
  v.audience,
  v.job_type,
  v.description,
  v.overview,
  v.responsibilities,
  v.requirements,
  v.nice_to_have,
  v.salary_range,
  v.job_url,
  v.source_url,
  v.sponsorship,
  v.is_active,
  v.is_closed,
  v.last_verified_at,
  v.created_at,
  v.updated_at,
  v.source_system,
  v.external_job_id,
  v.valid_through,
  v.missing_from_feed_at,
  v.missing_feed_checks,
  v.last_link_checked_at,
  v.last_link_status,
  v.link_check_failures,
  v.ai_match_search,
  v.experience_requirement,
  v.employment_type,
  v.workplace_type,
  v.deadline_source,
  v.salary_source,
  v.location_source,
  v.field_evidence,
  v.employment_category,
  v.experience_min_years,
  v.experience_max_years,
  v.experience_text,
  v.deadline_time_zone,
  v.posted_at,
  v.matches_target_region,
  v.source_key,
  v.first_seen_at,
  v.last_seen_at,
  v.detail_fetched_at,
  v.display_status,
  v.source_tier,
  v.dedupe_group_id,
  v.apply_url,
  v.source_updated_at,
  v.snapshot_id,
  v.is_list_only,
  v.lane,
  v.closure_evidence,
  v.canonical_job_id,
  v.country_code,
  v.continent,
  v.requirements_structured,
  v.requirements_structured_at,
  v.requirements_parser_version,
  coalesce(v.employment_kind, job_employment_kind(v.job_type::text)) AS employment_kind,
  job_workplace_mode(workplace_type::text) AS workplace_mode,
  job_experience_band(experience_min_years) AS experience_band,
  job_has_salary(salary_range::text) AS has_salary,
  v.job_function,
  v.job_function_confidence,
  v.salary_min,
  v.salary_max,
  v.salary_currency,
  v.salary_period,
  v.salary_annual_min,
  v.salary_annual_max,
  v.salary_period_guessed,
  v.salary_period_inferred,
  v.salary_currency_inferred
from public.jobs_v3 v
where v.is_active
  and v.display_status::text = any (array['listed'::character varying, 'enriched'::character varying]::text[]);

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

comment on view public.jobs_search_v1 is
  'Searchable projection of the catalogue: jobs_v3 columns plus the canonical filter vocabulary. employment_kind prefers the 0181 column and falls back to the pure classifier until the backfill runs. Read-only.';

-- One GROUP BY for /api/jobs/facets (T1). The precomputed job_facet_counts table
-- is still used for the other dimensions; its refresh hook stopped updating.
create or replace function public.get_job_employment_kind_counts()
returns table (code text, jobs bigint)
language sql
stable
set search_path = public
as $fn$
  select employment_kind, count(*)::bigint
  from public.jobs_search_v1
  group by 1
  order by 1;
$fn$;

grant execute on function public.get_job_employment_kind_counts() to anon, authenticated, service_role;

-- ---------------------------------------------------------------- index
-- Expression index for the view predicate. Both parts are immutable, so the
-- expression is legal; it also keeps the pre-backfill path indexable.
create index if not exists jobs_v3_active_employment_kind_posted_idx
  on public.jobs_v3 (
    (coalesce(employment_kind, public.job_employment_kind(job_type::text))),
    posted_at desc nulls last,
    id desc
  )
  where is_active;

notify pgrst, 'reload schema';

commit;
