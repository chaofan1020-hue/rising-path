-- 0212_u8_3_intl_gov_wages.sql
--
-- Stage U8-3 · 非美五国政府官方职业薪资基准表（英国 ONS ASHE / 澳洲 JSA-ABS /
-- 新加坡 MOM Occupational Wages / 德国 BA Entgeltatlas / 加拿大 ESDC Job Bank）。
--
-- Why
--   非美重点求职国（GB/DE/SG/AU/CA）在招岗位仅 1.3%–45% 公开薪资。本表存储五国
--   免费公开的权威政府统计局职业薪资分位（P25/P50/P75）与官方标准职业编码
--   （SOC20 / ANZSCO / SSOC24 / KldB 2010 / NOC 2021）及官方溯源链接，
--   在详情页以「政府官方基准」独立区块展示，绝不与雇主公开薪资混淆，也绝不编造缺失分位。
--
-- Rollback（零破坏）
--   见 supabase/migrations/rollback_0212_u8_3_intl_gov_wages.sql
--
-- Apply
--   psql -v ON_ERROR_STOP=1 -f supabase/migrations/0212_u8_3_intl_gov_wages.sql

begin;

create table if not exists public.intl_gov_wage_benchmarks (
  id bigserial primary key,
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  region_code text not null default 'NAT' check (region_code ~ '^[A-Z0-9_-]{2,12}$'),
  region_label text not null default 'National',
  track_key text not null,
  occupation_code text not null,
  occupation_title text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  annual_p25 integer check (annual_p25 is null or annual_p25 > 0),
  annual_p50 integer not null check (annual_p50 > 0),
  annual_p75 integer check (annual_p75 is null or annual_p75 > 0),
  original_period text not null check (original_period in ('year', 'month', 'week', 'hour')),
  sample_size integer check (sample_size is null or sample_size >= 0),
  data_year text not null,
  agency_code text not null check (
    agency_code in (
      'uk_ons_ashe',
      'au_jsa_abs',
      'sg_mom_ows',
      'de_ba_entgeltatlas',
      'ca_esdc_jobbank'
    )
  ),
  source_name text not null,
  source_url text not null,
  updated_at timestamptz not null default now()
);

create unique index if not exists intl_gov_wage_benchmarks_uniq
  on public.intl_gov_wage_benchmarks (country_code, region_code, track_key);

create index if not exists intl_gov_wage_benchmarks_country_track_idx
  on public.intl_gov_wage_benchmarks (country_code, track_key, region_code);

alter table public.intl_gov_wage_benchmarks enable row level security;

drop policy if exists intl_gov_wage_benchmarks_public_read on public.intl_gov_wage_benchmarks;
create policy intl_gov_wage_benchmarks_public_read
  on public.intl_gov_wage_benchmarks
  for select
  to anon, authenticated
  using (true);

commit;
