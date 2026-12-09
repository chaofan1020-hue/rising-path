-- 0182_direction_taxonomy.sql
--
-- T2 · 方向去猜测化（D1-2 / 2026-12-09）
--
-- Why
--   1. `jobs_v3.direction` previously came from `inferDirection` whose fallback
--      was `'Finance'`, causing 53.9% (282,378 active rows) to be mislabeled as
--      Finance (Forklift Operator, Nurse, Recruiter, ...).
--   2. There was no canonical slug (`direction_code`), no provenance
--      (`direction_origin`: official / rule / unknown), and no confidence score
--      (`direction_confidence`).
--
-- What this migration adds (depends on 0181_job_taxonomy.sql)
--   * `job_taxonomy` rows for dimension = 'direction' (12 canonical slugs incl.
--     'unknown', with `is_filterable = false` initially per decision D3 until
--     sampled rule accuracy >= 80%).
--   * `job_taxonomy_mapping` rows for dimension = 'direction' (legacy spellings
--     such as 'SDE', 'Tech/SDE', 'ML/AI', 'IBD/S&T', 'MKT', 'Other' -> slug).
--   * Nullable additive columns on `public.jobs_v3`:
--       - `direction_code text`
--       - `direction_origin text` ('official' | 'rule' | 'unknown')
--       - `direction_confidence numeric(3,2)` (0.00 .. 1.00)
--   * `job_direction_code(text)` pure fallback function (mirrors TypeScript).
--   * `jobs_v3_direction_sync` BEFORE trigger to keep L2/L3 columns populated
--     when writers only send `direction`.
--   * `apply_direction(jsonb)` batched backfill RPC (service_role).
--   * Appends `direction_code`, `direction_origin`, `direction_confidence` to
--     `public.jobs_search_v1` (preserving all 79 columns from 0181 in order).
--   * `get_job_direction_counts()` live aggregate RPC.
--   * Partial expression index `jobs_v3_active_direction_code_posted_idx`.
--
-- No existing `jobs_v3.direction` row is modified by this migration. Take a
-- backup snapshot before running `scripts/backfill-direction.ts --write`.
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0182_direction_taxonomy.sql
--   then snapshot + backfill:
--   create table public.jobs_direction_backup_YYYYMMDD as select id, direction from public.jobs_v3;
--   npx tsx scripts/backfill-direction.ts --dry-run
--   npx tsx scripts/backfill-direction.ts --write
--
-- Rollback
--   1. Restore `jobs_search_v1` to 0181's 79-column definition (drop + create).
--   2. Drop trigger / functions / index / columns:
--        drop trigger if exists jobs_v3_direction_sync on public.jobs_v3;
--        drop function if exists public.jobs_v3_sync_direction();
--        drop function if exists public.apply_direction(jsonb);
--        drop function if exists public.get_job_direction_counts();
--        drop index if exists public.jobs_v3_active_direction_code_posted_idx;
--        alter table public.jobs_v3
--          drop constraint if exists jobs_v3_direction_origin_check,
--          drop constraint if exists jobs_v3_direction_confidence_check,
--          drop column if exists direction_code,
--          drop column if exists direction_origin,
--          drop column if exists direction_confidence;
--        drop function if exists public.job_direction_code(text);
--        delete from public.job_taxonomy_mapping where dimension = 'direction';
--        delete from public.job_taxonomy where dimension = 'direction';
--   3. If `--update-legacy-direction` was run, restore `jobs_v3.direction` from
--      `jobs_direction_backup_YYYYMMDD`.

begin;

-- ---------------------------------------------------------------- dictionary
-- Per decision D3, `is_filterable` stays false until the backfill + 200-sample
-- audit confirms >= 80% accuracy.
insert into public.job_taxonomy (dimension, code, label_zh, label_en, parity, sort_order, is_filterable)
values
  ('direction', 'sde',        '软件工程 / SDE',   'Software Engineering',    'canonical',  1, false),
  ('direction', 'ml_ai',      '人工智能 / ML',    'Machine Learning / AI',   'canonical',  2, false),
  ('direction', 'data',       '数据 / 分析',      'Data & Analytics',        'canonical',  3, false),
  ('direction', 'pm',         '产品 / 项目管理',  'Product Management',      'canonical',  4, false),
  ('direction', 'quant',      '量化 / 交易',      'Quant & Trading',         'canonical',  5, false),
  ('direction', 'finance',    '金融 / 财务',      'Finance',                 'canonical',  6, false),
  ('direction', 'ibd_st',     '投行 / 市场',      'IBD / Sales & Trading',   'canonical',  7, false),
  ('direction', 'consulting', '咨询',             'Consulting',              'canonical',  8, false),
  ('direction', 'risk',       '风控 / 合规',      'Risk & Compliance',       'canonical',  9, false),
  ('direction', 'mkt',        '市场营销',         'Marketing',               'canonical', 10, false),
  ('direction', 'legal',      '法务',             'Legal',                   'canonical', 11, false),
  ('direction', 'unknown',    '未注明',           'Not specified',           'canonical', 12, false)
on conflict (dimension, code) do update set
  label_zh = excluded.label_zh,
  label_en = excluded.label_en,
  parity = excluded.parity,
  sort_order = excluded.sort_order,
  is_filterable = excluded.is_filterable;

insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
values
  ('direction', 'sde',                    'sde',        1.00, 'exact'),
  ('direction', 'Tech/SDE',               'sde',        0.95, 'exact'),
  ('direction', 'Fullstack',              'sde',        0.95, 'exact'),
  ('direction', 'Full-Stack',             'sde',        0.95, 'exact'),
  ('direction', 'Full Stack',             'sde',        0.95, 'exact'),
  ('direction', 'Frontend',               'sde',        0.95, 'exact'),
  ('direction', 'Front-End',              'sde',        0.95, 'exact'),
  ('direction', 'Front End',              'sde',        0.95, 'exact'),
  ('direction', 'Backend',                'sde',        0.95, 'exact'),
  ('direction', 'Back-End',               'sde',        0.95, 'exact'),
  ('direction', 'Back End',               'sde',        0.95, 'exact'),
  ('direction', 'Mobile',                 'sde',        0.95, 'exact'),
  ('direction', 'Software Engineering',   'sde',        1.00, 'exact'),
  ('direction', 'Software Engineer',      'sde',        1.00, 'exact'),
  ('direction', 'Engineering',            'sde',        0.90, 'exact'),
  ('direction', 'Software',               'sde',        0.95, 'exact'),
  ('direction', 'SWE',                    'sde',        1.00, 'exact'),
  ('direction', 'DevOps',                 'sde',        0.95, 'exact'),
  ('direction', 'Infrastructure',         'sde',        0.90, 'exact'),
  ('direction', 'Hardware',               'sde',        0.85, 'exact'),
  ('direction', 'Security',               'sde',        0.85, 'exact'),

  ('direction', 'ML/AI',                  'ml_ai',      1.00, 'exact'),
  ('direction', 'ml_ai',                  'ml_ai',      1.00, 'exact'),
  ('direction', 'AI/ML',                  'ml_ai',      1.00, 'exact'),
  ('direction', 'MLE',                    'ml_ai',      0.95, 'exact'),
  ('direction', 'ML',                     'ml_ai',      0.95, 'exact'),
  ('direction', 'AI',                     'ml_ai',      0.95, 'exact'),
  ('direction', 'Research',               'ml_ai',      0.85, 'exact'),
  ('direction', 'Machine Learning',       'ml_ai',      1.00, 'exact'),
  ('direction', 'Artificial Intelligence','ml_ai',      1.00, 'exact'),

  ('direction', 'Data',                   'data',       1.00, 'exact'),
  ('direction', 'Data Science',           'data',       1.00, 'exact'),
  ('direction', 'Analytics',              'data',       0.95, 'exact'),
  ('direction', 'Data & Analytics',       'data',       1.00, 'exact'),
  ('direction', 'Business Intelligence',  'data',       0.95, 'exact'),

  ('direction', 'PM',                     'pm',         1.00, 'exact'),
  ('direction', 'Product Management',     'pm',         1.00, 'exact'),
  ('direction', 'Product Manager',        'pm',         1.00, 'exact'),
  ('direction', 'Program Management',     'pm',         0.95, 'exact'),
  ('direction', 'Program Manager',        'pm',         0.95, 'exact'),
  ('direction', 'Product',                'pm',         0.90, 'exact'),

  ('direction', 'Quant',                  'quant',      1.00, 'exact'),
  ('direction', 'Quantitative',           'quant',      1.00, 'exact'),
  ('direction', 'Quantitative Research',  'quant',      1.00, 'exact'),
  ('direction', 'Quant & Trading',        'quant',      1.00, 'exact'),
  ('direction', 'Trading',                'quant',      0.95, 'exact'),

  ('direction', 'Finance',                'finance',    1.00, 'exact'),
  ('direction', 'Financial',              'finance',    0.95, 'exact'),
  ('direction', 'Accounting',             'finance',    0.95, 'exact'),
  ('direction', 'Corporate Finance',      'finance',    1.00, 'exact'),
  ('direction', 'FP&A',                   'finance',    1.00, 'exact'),
  ('direction', 'Treasury',               'finance',    0.95, 'exact'),
  ('direction', 'Tax',                    'finance',    0.95, 'exact'),
  ('direction', 'Audit',                  'finance',    0.95, 'exact'),

  ('direction', 'IBD/S&T',                'ibd_st',     1.00, 'exact'),
  ('direction', 'ibd_st',                 'ibd_st',     1.00, 'exact'),
  ('direction', 'IBD',                    'ibd_st',     1.00, 'exact'),
  ('direction', 'Investment Banking',     'ibd_st',     1.00, 'exact'),
  ('direction', 'Sales and Trading',      'ibd_st',     1.00, 'exact'),
  ('direction', 'Sales & Trading',        'ibd_st',     1.00, 'exact'),
  ('direction', 'Capital Markets',        'ibd_st',     0.95, 'exact'),
  ('direction', 'Markets',                'ibd_st',     0.90, 'exact'),

  ('direction', 'Consulting',             'consulting', 1.00, 'exact'),
  ('direction', 'Consultant',             'consulting', 0.95, 'exact'),
  ('direction', 'Strategy',               'consulting', 0.85, 'exact'),
  ('direction', 'Strategy Consulting',    'consulting', 1.00, 'exact'),
  ('direction', 'Management Consulting',  'consulting', 1.00, 'exact'),

  ('direction', 'Risk',                   'risk',       1.00, 'exact'),
  ('direction', 'Compliance',             'risk',       0.95, 'exact'),
  ('direction', 'Risk & Compliance',      'risk',       1.00, 'exact'),
  ('direction', 'Fraud',                  'risk',       0.95, 'exact'),
  ('direction', 'Regulatory',             'risk',       0.95, 'exact'),

  ('direction', 'MKT',                    'mkt',        1.00, 'exact'),
  ('direction', 'Marketing',              'mkt',        1.00, 'exact'),
  ('direction', 'Communications',         'mkt',        0.90, 'exact'),
  ('direction', 'Brand',                  'mkt',        0.90, 'exact'),
  ('direction', 'Growth Marketing',       'mkt',        1.00, 'exact'),
  ('direction', 'Public Relations',       'mkt',        0.95, 'exact'),

  ('direction', 'Legal',                  'legal',      1.00, 'exact'),
  ('direction', 'Attorney',               'legal',      1.00, 'exact'),
  ('direction', 'Lawyer',                 'legal',      1.00, 'exact'),
  ('direction', 'Counsel',                'legal',      0.95, 'exact'),
  ('direction', 'General Counsel',        'legal',      1.00, 'exact'),
  ('direction', 'Paralegal',              'legal',      0.95, 'exact'),

  ('direction', 'unknown',                'unknown',    1.00, 'exact'),
  ('direction', '未知',                   'unknown',    1.00, 'exact'),
  ('direction', '未注明',                 'unknown',    1.00, 'exact'),
  ('direction', '未註明',                 'unknown',    1.00, 'exact'),
  ('direction', 'Other',                  'unknown',    1.00, 'exact'),
  ('direction', 'N/A',                    'unknown',    1.00, 'exact'),
  ('direction', 'NA',                     'unknown',    1.00, 'exact'),
  ('direction', 'Not specified',          'unknown',    1.00, 'exact'),
  ('direction', 'General',                'unknown',    1.00, 'exact')
on conflict (dimension, raw_key) do update set
  canonical_code = excluded.canonical_code,
  confidence = excluded.confidence,
  match_method = 'exact',
  updated_at = now();

-- ---------------------------------------------------------------- base columns
-- Application layer validates direction_code against job_taxonomy(dimension='direction');
-- no FK constraint so future codes never block ingestion/backfill.
alter table public.jobs_v3
  add column if not exists direction_code text,
  add column if not exists direction_origin text,
  add column if not exists direction_confidence numeric(3, 2);

do $$
begin
  alter table public.jobs_v3
    add constraint jobs_v3_direction_origin_check
    check (direction_origin is null or direction_origin in ('official', 'rule', 'unknown'));
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter table public.jobs_v3
    add constraint jobs_v3_direction_confidence_check
    check (direction_confidence is null or (direction_confidence >= 0 and direction_confidence <= 1));
exception
  when duplicate_object then null;
end $$;

comment on column public.jobs_v3.direction_code is
  'L2 canonical direction slug (0182). Must match job_taxonomy(dimension=''direction''). Nullable until backfilled.';
comment on column public.jobs_v3.direction_origin is
  'L3 provenance for direction_code (0182): official | rule | unknown.';
comment on column public.jobs_v3.direction_confidence is
  'L3 confidence score 0.00..1.00 for direction_code (0182).';

-- ---------------------------------------------------------------- classifier
-- Pure fallback for un-backfilled rows in jobs_search_v1. Never defaults to
-- 'finance': anything unrecognized becomes 'unknown'.
create or replace function public.job_direction_code(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case public.job_taxonomy_key(raw)
    when 'sde' then 'sde'
    when 'tech/sde' then 'sde'
    when 'fullstack' then 'sde'
    when 'full-stack' then 'sde'
    when 'full stack' then 'sde'
    when 'frontend' then 'sde'
    when 'front-end' then 'sde'
    when 'front end' then 'sde'
    when 'backend' then 'sde'
    when 'back-end' then 'sde'
    when 'back end' then 'sde'
    when 'mobile' then 'sde'
    when 'software' then 'sde'
    when 'software engineering' then 'sde'
    when 'software engineer' then 'sde'
    when 'engineering' then 'sde'
    when 'swe' then 'sde'
    when 'devops' then 'sde'
    when 'infrastructure' then 'sde'
    when 'hardware' then 'sde'
    when 'security' then 'sde'
    when 'ml/ai' then 'ml_ai'
    when 'ml_ai' then 'ml_ai'
    when 'ai/ml' then 'ml_ai'
    when 'mle' then 'ml_ai'
    when 'ml' then 'ml_ai'
    when 'ai' then 'ml_ai'
    when 'research' then 'ml_ai'
    when 'machine learning' then 'ml_ai'
    when 'artificial intelligence' then 'ml_ai'
    when 'data' then 'data'
    when 'data science' then 'data'
    when 'analytics' then 'data'
    when 'data & analytics' then 'data'
    when 'business intelligence' then 'data'
    when 'pm' then 'pm'
    when 'product' then 'pm'
    when 'product management' then 'pm'
    when 'product manager' then 'pm'
    when 'program management' then 'pm'
    when 'program manager' then 'pm'
    when 'quant' then 'quant'
    when 'quantitative' then 'quant'
    when 'quantitative research' then 'quant'
    when 'quant & trading' then 'quant'
    when 'trading' then 'quant'
    when 'finance' then 'finance'
    when 'financial' then 'finance'
    when 'accounting' then 'finance'
    when 'corporate finance' then 'finance'
    when 'fp&a' then 'finance'
    when 'treasury' then 'finance'
    when 'tax' then 'finance'
    when 'audit' then 'finance'
    when 'ibd/s&t' then 'ibd_st'
    when 'ibd_st' then 'ibd_st'
    when 'ibd' then 'ibd_st'
    when 'investment banking' then 'ibd_st'
    when 'sales and trading' then 'ibd_st'
    when 'sales & trading' then 'ibd_st'
    when 'capital markets' then 'ibd_st'
    when 'markets' then 'ibd_st'
    when 'consulting' then 'consulting'
    when 'consultant' then 'consulting'
    when 'strategy' then 'consulting'
    when 'strategy consulting' then 'consulting'
    when 'management consulting' then 'consulting'
    when 'risk' then 'risk'
    when 'compliance' then 'risk'
    when 'risk & compliance' then 'risk'
    when 'fraud' then 'risk'
    when 'regulatory' then 'risk'
    when 'mkt' then 'mkt'
    when 'marketing' then 'mkt'
    when 'communications' then 'mkt'
    when 'brand' then 'mkt'
    when 'growth marketing' then 'mkt'
    when 'public relations' then 'mkt'
    when 'legal' then 'legal'
    when 'attorney' then 'legal'
    when 'lawyer' then 'legal'
    when 'counsel' then 'legal'
    when 'general counsel' then 'legal'
    when 'paralegal' then 'legal'
    else 'unknown'
  end;
$fn$;

comment on function public.job_direction_code(text) is
  'Pure fallback mapper from legacy jobs_v3.direction to canonical direction_code (0182). Never guesses finance.';

-- ---------------------------------------------------------------- write path
create or replace function public.jobs_v3_sync_direction()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  mapped_code text;
begin
  -- Respect explicit L2/L3 values when the caller already computed them
  -- (e.g., JOBS_DERIVE_DIRECTION=true or apply_direction backfill).
  if tg_op = 'INSERT' then
    if new.direction_code is not null and new.direction_origin is not null then
      return new;
    end if;
  elsif (new.direction_code is distinct from old.direction_code)
     or (new.direction_origin is distinct from old.direction_origin)
     or (new.direction is not distinct from old.direction) then
    return new;
  end if;

  if new.direction is null or btrim(new.direction::text) = '' then
    new.direction_code := 'unknown';
    new.direction_origin := 'unknown';
    new.direction_confidence := 0.00;
    return new;
  end if;

  select m.canonical_code into mapped_code
  from public.job_taxonomy_mapping m
  where m.dimension = 'direction'
    and m.raw_key = public.job_taxonomy_key(new.direction::text);

  if mapped_code is null then
    new.direction_code := 'unknown';
    new.direction_origin := 'unknown';
    new.direction_confidence := 0.00;
    insert into public.job_taxonomy_miss (dimension, raw_value, hits, first_seen_at, last_seen_at)
    values ('direction', btrim(new.direction::text), 1, now(), now())
    on conflict (dimension, raw_value) do update set
      hits = public.job_taxonomy_miss.hits + 1,
      last_seen_at = now();
  else
    new.direction_code := mapped_code;
    if mapped_code = 'unknown' then
      new.direction_origin := 'unknown';
      new.direction_confidence := 0.00;
    else
      new.direction_origin := case when tg_op = 'INSERT' then coalesce(new.direction_origin, 'rule') else 'rule' end;
      new.direction_confidence := case when tg_op = 'INSERT' then coalesce(new.direction_confidence, 0.70) else 0.70 end;
    end if;
  end if;

  return new;
end;
$fn$;

drop trigger if exists jobs_v3_direction_sync on public.jobs_v3;
create trigger jobs_v3_direction_sync
before insert or update of direction on public.jobs_v3
for each row execute function public.jobs_v3_sync_direction();

-- Batched backfill RPC (service_role). Updates only direction L2/L3 columns
-- unless the caller explicitly provides a non-empty legacy `direction` rewrite
-- (after creating the backup snapshot table).
create or replace function public.apply_direction(rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  updated integer;
begin
  update public.jobs_v3 as j
  set
    direction_code = coalesce(t.code, 'unknown'),
    direction_origin = case
      when (r ->> 'direction_origin') in ('official', 'rule', 'unknown') then r ->> 'direction_origin'
      else 'unknown'
    end,
    direction_confidence = case
      when (r ->> 'direction_confidence') ~ '^\d+(?:\.\d+)?$'
        then least(greatest((r ->> 'direction_confidence')::numeric(3, 2), 0.00), 1.00)
      else 0.00
    end,
    direction = coalesce(nullif(btrim(r ->> 'direction'), ''), j.direction)
  from jsonb_array_elements(rows) as r
  left join public.job_taxonomy t
    on t.dimension = 'direction'
   and t.code = (r ->> 'direction_code')
  where j.id = (r ->> 'id')::bigint;

  get diagnostics updated = row_count;
  return updated;
end;
$fn$;

revoke all on function public.apply_direction(jsonb) from public, anon, authenticated;
grant execute on function public.apply_direction(jsonb) to service_role;

-- ---------------------------------------------------------------- read model
-- Appends columns 80..82 after 0181's 79 columns, so CREATE OR REPLACE is legal.
create or replace view public.jobs_search_v1 as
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
  coalesce(v.employment_kind, job_employment_kind(v.job_type::text)) as employment_kind,
  job_workplace_mode(workplace_type::text) as workplace_mode,
  job_experience_band(experience_min_years) as experience_band,
  job_has_salary(salary_range::text) as has_salary,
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
  v.salary_currency_inferred,
  coalesce(v.direction_code, public.job_direction_code(v.direction::text)) as direction_code,
  coalesce(
    v.direction_origin,
    case
      when public.job_direction_code(v.direction::text) = 'unknown' then 'unknown'
      else 'rule'
    end
  ) as direction_origin,
  v.direction_confidence
from public.jobs_v3 v
where v.is_active
  and v.display_status::text = any (array['listed'::character varying, 'enriched'::character varying]::text[]);

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

create or replace function public.get_job_direction_counts()
returns table (code text, jobs bigint)
language sql
stable
set search_path = public
as $fn$
  select direction_code, count(*)::bigint
  from public.jobs_search_v1
  group by 1
  order by 1;
$fn$;

grant execute on function public.get_job_direction_counts() to anon, authenticated, service_role;

create index if not exists jobs_v3_active_direction_code_posted_idx
  on public.jobs_v3 (
    (coalesce(direction_code, public.job_direction_code(direction::text))),
    posted_at desc nulls last,
    id desc
  )
  where is_active;

notify pgrst, 'reload schema';

commit;
