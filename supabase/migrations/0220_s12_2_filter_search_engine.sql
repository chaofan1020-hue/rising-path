-- 0220_s12_2_filter_search_engine.sql
--
-- Stage S12-2: Backend multi-condition filter, full-recall sponsorship,
-- multi-currency USD salary + optional Est. benchmark, experience band, and
-- workplace mode engine hardening.
--
-- What this migration adds (all additive / idempotent, zero table rewrite):
--   1. `public.job_experience_band(years numeric)` updated from `< 1` to `<= 1`
--      + 2-arg `public.job_experience_band(years numeric, kind text)` that maps
--      early-career NULL experience (`实习`/`校招`) into `'0-1'` (Decision D25).
--   2. `public.job_workplace_mode(raw text)` & 2-arg `(raw text, region_raw text)`:
--      negation guards (`not remote`, `remote: no`), `hybrid` before `remote`,
--      `home-office`/`homeoffice` -> `'remote'` (never `'onsite'`), word boundaries,
--      and `region` fallback when `workplace_type` is null.
--   3. `public.job_currency_is_local(currency text, country_code text)` and
--      `public.job_salary_to_usd(amount numeric, currency text)` deterministic FX.
--   4. Nullable denormalized filter columns on `companies` (`sponsor_countries`,
--      `sponsor_programs`) and `jobs_v3` (`salary_usd_min`, `salary_usd_max`,
--      `est_salary_usd_min`, `est_salary_usd_max`, `eff_salary_usd_min`,
--      `eff_salary_usd_max`, `sponsor_supported`, `sponsor_programs`, `country_codes`).
--   5. Trigger `zz_jobs_v3_sync_s12_filter_fields` keeping USD salary and sponsor
--      flags fresh on every future write without mutating raw columns or lifecycle.
--   6. Helper functions `refresh_company_sponsorship_flags()` and lock-free
--      chunked `backfill_jobs_s12_2_batch(p_min_id, p_max_id)`.
--   7. Rebuilt `jobs_search_v1` (preserving all 90 existing columns in exact order,
--      appending the new columns at the end) + `company_job_volume` aligning with
--      `is_closed` and `display_status`.
--
-- Rollback: `supabase/migrations/rollback_0220_s12_2_filter_search_engine.sql`

-- ---------------------------------------------------------------- 1. experience band

create or replace function public.job_experience_band(years numeric)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when years is null then 'unknown'
    when years <= 1 then '0-1'
    when years < 3 then '2'
    when years < 5 then '3-4'
    when years < 8 then '5-7'
    else '8+'
  end;
$fn$;

create or replace function public.job_experience_band(years numeric, kind text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when years is null then
      case when kind in ('实习', '校招') then '0-1' else 'unknown' end
    when years <= 1 then '0-1'
    when years < 3 then '2'
    when years < 5 then '3-4'
    when years < 8 then '5-7'
    else '8+'
  end;
$fn$;

grant execute on function public.job_experience_band(numeric) to anon, authenticated, service_role;
grant execute on function public.job_experience_band(numeric, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- 2. workplace mode

create or replace function public.job_workplace_mode(raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when raw ~* '\m(hybrid|partially\s+remote|flex(ible)?\s+(office|work))\M|混合|弹性办公' then 'hybrid'
    when raw ~* '\m(?:not|no|non)[\s-]+(?:a\s+)?(?:remote|work\s*from\s*home|wfh|telecommut\w*)\M|\mremote(?:\s+work)?(?:\s+available|\s+eligible|\s+option)?\s*[:=-]\s*(?:no|false|n/?a|none|not\s+available)\M|\munable\s+to\s+support\s+remote\M' then 'onsite'
    when raw ~* '\m(remote|work\s*from\s*home|wfh|home[- ]?based|home[- ]?office|homeoffice|telecommut\w*|anywhere)\M|远程|遠端|居家' then 'remote'
    when raw ~* '\m(on[- ]?site|onsite|in[- ]?office|office[- ]?based|in[- ]?person|on[- ]?location|field[- ]?based)\M|坐班|现场办公' then 'onsite'
    else 'unknown'
  end;
$fn$;

create or replace function public.job_workplace_mode(raw text, region_raw text)
returns text
language sql
immutable
parallel safe
as $fn$
  select case
    when public.job_workplace_mode(raw) <> 'unknown' then public.job_workplace_mode(raw)
    when region_raw is null or btrim(region_raw) = '' then 'unknown'
    when region_raw ~* '\mhybrid\M|混合' then 'hybrid'
    when region_raw ~* '\m(?:not|no|non)[\s-]+(?:a\s+)?(?:remote|wfh)\M' then 'onsite'
    when region_raw ~* '\m(remote|work\s*from\s*home|wfh|home[- ]?office|homeoffice)\M|远程|遠端' then 'remote'
    when region_raw ~* '\m(on[- ]?site|onsite|in[- ]?office)\M' then 'onsite'
    else 'unknown'
  end;
$fn$;

grant execute on function public.job_workplace_mode(text) to anon, authenticated, service_role;
grant execute on function public.job_workplace_mode(text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- 3. currency & USD FX

create or replace function public.job_currency_is_local(currency text, country_code text)
returns boolean
language sql
immutable
parallel safe
as $fn$
  with norm as (
    select
      upper(btrim(coalesce(currency, ''))) as cur,
      case when upper(btrim(coalesce(country_code, ''))) = 'UK' then 'GB'
           else upper(btrim(coalesce(country_code, ''))) end as cc
  )
  select case
    when cur = '' or cc = '' then true
    when cc in ('US', 'PR') then cur = 'USD'
    when cc = 'CA' then cur = 'CAD'
    when cc = 'GB' then cur = 'GBP'
    when cc = 'AU' then cur = 'AUD'
    when cc = 'NZ' then cur = 'NZD'
    when cc = 'SG' then cur = 'SGD'
    when cc = 'HK' then cur = 'HKD'
    when cc = 'TW' then cur = 'TWD'
    when cc = 'JP' then cur = 'JPY'
    when cc = 'KR' then cur = 'KRW'
    when cc = 'CH' then cur = 'CHF'
    when cc = 'SE' then cur = 'SEK'
    when cc = 'NO' then cur = 'NOK'
    when cc = 'DK' then cur = 'DKK'
    when cc = 'PL' then cur in ('PLN', 'EUR')
    when cc = 'CZ' then cur in ('CZK', 'EUR')
    when cc = 'HU' then cur in ('HUF', 'EUR')
    when cc = 'RO' then cur in ('RON', 'EUR')
    when cc = 'BG' then cur in ('BGN', 'EUR')
    when cc = 'IS' then cur in ('ISK', 'EUR')
    when cc = 'CN' then cur in ('CNY', 'RMB')
    when cc = 'IN' then cur = 'INR'
    when cc in ('DE','FR','NL','IE','ES','IT','BE','AT','PT','FI','LU','GR','SK','EE','LV','LT','SI','MT','CY','HR','ME')
      then cur = 'EUR'
    else true
  end
  from norm;
$fn$;

create or replace function public.job_salary_to_usd(amount numeric, currency text)
returns integer
language sql
immutable
parallel safe
as $fn$
  select case
    when amount is null or amount <= 0 then null
    when upper(btrim(coalesce(currency, ''))) = 'USD' then round(amount * 1.000)::int
    when upper(btrim(coalesce(currency, ''))) = 'GBP' then round(amount * 1.270)::int
    when upper(btrim(coalesce(currency, ''))) = 'EUR' then round(amount * 1.080)::int
    when upper(btrim(coalesce(currency, ''))) = 'CHF' then round(amount * 1.130)::int
    when upper(btrim(coalesce(currency, ''))) = 'CAD' then round(amount * 0.730)::int
    when upper(btrim(coalesce(currency, ''))) = 'AUD' then round(amount * 0.650)::int
    when upper(btrim(coalesce(currency, ''))) = 'NZD' then round(amount * 0.600)::int
    when upper(btrim(coalesce(currency, ''))) = 'SGD' then round(amount * 0.750)::int
    when upper(btrim(coalesce(currency, ''))) = 'HKD' then round(amount * 0.128)::int
    when upper(btrim(coalesce(currency, ''))) = 'TWD' then round(amount * 0.031)::int
    when upper(btrim(coalesce(currency, ''))) = 'JPY' then round(amount * 0.0066)::int
    when upper(btrim(coalesce(currency, ''))) = 'KRW' then round(amount * 0.00072)::int
    when upper(btrim(coalesce(currency, ''))) = 'SEK' then round(amount * 0.095)::int
    when upper(btrim(coalesce(currency, ''))) = 'NOK' then round(amount * 0.092)::int
    when upper(btrim(coalesce(currency, ''))) = 'DKK' then round(amount * 0.145)::int
    when upper(btrim(coalesce(currency, ''))) = 'PLN' then round(amount * 0.250)::int
    when upper(btrim(coalesce(currency, ''))) = 'CZK' then round(amount * 0.043)::int
    when upper(btrim(coalesce(currency, ''))) = 'HUF' then round(amount * 0.0027)::int
    when upper(btrim(coalesce(currency, ''))) = 'RON' then round(amount * 0.217)::int
    when upper(btrim(coalesce(currency, ''))) = 'BGN' then round(amount * 0.550)::int
    when upper(btrim(coalesce(currency, ''))) = 'ISK' then round(amount * 0.0072)::int
    when upper(btrim(coalesce(currency, ''))) in ('CNY', 'RMB') then round(amount * 0.138)::int
    when upper(btrim(coalesce(currency, ''))) = 'INR' then round(amount * 0.0118)::int
    when upper(btrim(coalesce(currency, ''))) = 'MXN' then round(amount * 0.052)::int
    else null
  end;
$fn$;

grant execute on function public.job_currency_is_local(text, text) to anon, authenticated, service_role;
grant execute on function public.job_salary_to_usd(numeric, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- 4. additive columns

alter table public.companies
  add column if not exists sponsor_countries text[],
  add column if not exists sponsor_programs text[];

alter table public.jobs_v3
  add column if not exists salary_usd_min integer,
  add column if not exists salary_usd_max integer,
  add column if not exists est_salary_usd_min integer,
  add column if not exists est_salary_usd_max integer,
  add column if not exists eff_salary_usd_min integer,
  add column if not exists eff_salary_usd_max integer,
  add column if not exists sponsor_supported boolean,
  add column if not exists sponsor_programs text[],
  add column if not exists country_codes text[];

-- ---------------------------------------------------------------- 5. company sponsor flags sync

create or replace function public.refresh_company_sponsorship_flags()
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_updated integer := 0;
begin
  with qual as (
    select
      r.company_id,
      upper(btrim(r.country_code)) as cc,
      r.program
    from public.company_sponsorship_records r
    where r.status = 'verified'
      and (
        (r.program = 'us_h1b' and (coalesce(r.filings_3yr, 0) >= 5 or coalesce(r.initial_approvals_3yr, 0) >= 2))
        or (r.program = 'us_cap_exempt')
        or (r.program = 'us_perm' and coalesce(r.filings_3yr, 0) >= 3)
        or (r.program = 'us_everify' and coalesce(r.filings_3yr, 0) >= 1)
        or (r.program in ('uk_skilled_worker', 'nl_ind_sponsor') and coalesce(r.license_rating, '') !~* 'revok|suspend')
        or (r.program in ('au_accredited_sponsor', 'nz_aewv_accredited') and coalesce(r.license_rating, '') !~* 'revok|suspend|expir|declin')
        or (r.program in ('ca_lmia', 'ie_dete_permit') and coalesce(r.filings_3yr, 0) >= 1)
      )
  ),
  agg as (
    select
      company_id,
      array_agg(distinct cc order by cc) filter (
        where (cc = 'US' and program in ('us_h1b', 'us_cap_exempt'))
           or (cc = 'GB' and program = 'uk_skilled_worker')
           or (cc = 'NL' and program = 'nl_ind_sponsor')
           or (cc = 'CA' and program = 'ca_lmia')
           or (cc = 'IE' and program = 'ie_dete_permit')
           or (cc = 'AU' and program = 'au_accredited_sponsor')
           or (cc = 'NZ' and program = 'nz_aewv_accredited')
      ) as sponsor_countries,
      array_agg(distinct program order by program) filter (
        where program in ('us_h1b', 'us_perm', 'us_cap_exempt', 'us_everify')
      ) as sponsor_programs
    from qual
    group by company_id
  )
  update public.companies c
  set
    sponsor_countries = coalesce(a.sponsor_countries, '{}'::text[]),
    sponsor_programs = coalesce(a.sponsor_programs, '{}'::text[])
  from agg a
  where c.id = a.company_id
    and (
      c.sponsor_countries is distinct from coalesce(a.sponsor_countries, '{}'::text[])
      or c.sponsor_programs is distinct from coalesce(a.sponsor_programs, '{}'::text[])
    );

  get diagnostics v_updated = row_count;

  -- Clear stale flags for companies that no longer have any verified qualifying record.
  update public.companies c
  set sponsor_countries = '{}'::text[], sponsor_programs = '{}'::text[]
  where (coalesce(cardinality(c.sponsor_countries), 0) > 0 or coalesce(cardinality(c.sponsor_programs), 0) > 0)
    and not exists (
      select 1 from public.company_sponsorship_records r
      where r.company_id = c.id and r.status = 'verified'
    );

  return v_updated;
end;
$fn$;

grant execute on function public.refresh_company_sponsorship_flags() to service_role;

-- ---------------------------------------------------------------- 6. write-path trigger

create or replace function public.jobs_v3_sync_s12_filter_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_co_countries text[];
  v_co_programs text[];
  v_sp text := lower(btrim(coalesce(new.sponsorship, 'unknown')));
  v_cc text := upper(btrim(coalesce(new.country_code, '')));
  v_usd_lo integer;
  v_usd_hi integer;
begin
  -- 1. Official USD salary (strictly local-currency compatible, never mutates raw salary_range)
  if new.salary_annual_min is not null
     and new.salary_currency is not null
     and public.job_currency_is_local(new.salary_currency::text, v_cc) then
    v_usd_lo := public.job_salary_to_usd(new.salary_annual_min, new.salary_currency::text);
    v_usd_hi := coalesce(public.job_salary_to_usd(new.salary_annual_max, new.salary_currency::text), v_usd_lo);
    if v_usd_lo is not null and v_usd_hi is not null and v_usd_hi < v_usd_lo then
      v_usd_hi := v_usd_lo;
    end if;
    new.salary_usd_min := v_usd_lo;
    new.salary_usd_max := v_usd_hi;
  else
    new.salary_usd_min := null;
    new.salary_usd_max := null;
  end if;

  if new.salary_usd_min is not null then
    new.est_salary_usd_min := null;
    new.est_salary_usd_max := null;
  end if;

  new.eff_salary_usd_min := coalesce(new.salary_usd_min, new.est_salary_usd_min);
  new.eff_salary_usd_max := coalesce(new.salary_usd_max, new.est_salary_usd_max);

  -- 2. Sponsorship flags (country-scoped official government registry lookup via companies PK)
  if new.company_id is not null and v_sp <> 'no' then
    select c.sponsor_countries, c.sponsor_programs
      into v_co_countries, v_co_programs
    from public.companies c
    where c.id = new.company_id;
  end if;

  new.sponsor_supported := (v_sp = 'yes')
    or (v_sp <> 'no' and v_cc <> '' and v_co_countries is not null and v_cc = any(v_co_countries));

  if v_sp <> 'no' and v_cc = 'US' and v_co_programs is not null then
    new.sponsor_programs := v_co_programs;
  else
    new.sponsor_programs := '{}'::text[];
  end if;

  -- 3. Ensure country_codes includes primary country_code when null
  if new.country_codes is null and v_cc <> '' then
    new.country_codes := array[v_cc];
  end if;

  return new;
end;
$fn$;

drop trigger if exists zz_jobs_v3_sync_s12_filter_fields on public.jobs_v3;
create trigger zz_jobs_v3_sync_s12_filter_fields
before insert or update of
  company_id,
  country_code,
  sponsorship,
  salary_annual_min,
  salary_annual_max,
  salary_currency,
  est_salary_usd_min,
  est_salary_usd_max
on public.jobs_v3
for each row execute function public.jobs_v3_sync_s12_filter_fields();

-- ---------------------------------------------------------------- 7. lock-free chunked backfill

create or replace function public.backfill_jobs_s12_2_batch(p_min_id bigint, p_max_id bigint)
returns integer
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_updated integer := 0;
begin
  with target as (
    select
      j.id,
      j.company,
      j.company_id,
      j.title,
      j.direction,
      j.job_function,
      j.specialty_tags,
      upper(btrim(coalesce(j.country_code, ''))) as cc,
      lower(btrim(coalesce(j.sponsorship, 'unknown'))) as sp,
      coalesce(j.employment_kind, public.job_employment_kind(j.job_type::text)) as ek,
      j.experience_min_years,
      j.salary_annual_min,
      j.salary_annual_max,
      j.salary_currency,
      c.sponsor_countries as co_countries,
      c.sponsor_programs as co_programs
    from public.jobs_v3 j
    left join public.companies c on c.id = j.company_id
    where j.id >= p_min_id and j.id <= p_max_id
      and j.is_active = true
      and coalesce(j.is_closed, false) = false
  ),
  calc_official as (
    select
      t.*,
      case
        when t.salary_annual_min is not null
         and t.salary_currency is not null
         and public.job_currency_is_local(t.salary_currency::text, t.cc)
        then public.job_salary_to_usd(t.salary_annual_min, t.salary_currency::text)
        else null
      end as usd_lo,
      case
        when t.salary_annual_min is not null
         and t.salary_currency is not null
         and public.job_currency_is_local(t.salary_currency::text, t.cc)
        then coalesce(
          public.job_salary_to_usd(t.salary_annual_max, t.salary_currency::text),
          public.job_salary_to_usd(t.salary_annual_min, t.salary_currency::text)
        )
        else null
      end as usd_hi,
      case
        when t.experience_min_years is not null then
          case
            when t.experience_min_years <= 1 then 'entry'
            when t.experience_min_years <= 4 then 'mid'
            when t.experience_min_years <= 7 then 'senior'
            else 'lead'
          end
        when t.ek = '校招' then 'entry'
        when t.title ~* '\m(new\s+grad(uate)?|early\s+career|entry[- ]?level|junior|jr\.?)\M' then 'entry'
        when t.title ~* '\m(staff|principal|distinguished|director|vp|vice\s+president|head\s+of|chief|architect|managing\s+director)\M' then 'lead'
        when t.title ~* '\m(senior|sr\.?|lead|manager)\M' then 'senior'
        else 'any'
      end as desired_band,
      (
        t.ek = '实习'
        or t.title ~* '\m(intern(ship)?|co-?op|summer\s+analyst|summer\s+associate|werkstudent|working\s+student|stagiaire)\M'
      ) as is_intern
    from target t
  ),
  calc_keys as (
    select
      o.*,
      case when o.usd_lo is not null and o.usd_hi is not null and o.usd_hi < o.usd_lo then o.usd_lo else o.usd_hi end as usd_hi_norm,
      case when o.specialty_tags is not null and cardinality(o.specialty_tags) > 0
           then 'co:' || lower(regexp_replace(btrim(coalesce(o.company, '')), '\s+', ' ', 'g')) || '|tr:' || o.specialty_tags[1]
           else null end as k_co_tr,
      case when coalesce(o.job_function, '') not in ('', 'unknown')
           then 'co:' || lower(regexp_replace(btrim(coalesce(o.company, '')), '\s+', ' ', 'g')) || '|fn:' || o.job_function
           else null end as k_co_fn,
      case when o.specialty_tags is not null and cardinality(o.specialty_tags) > 0
           then 'tr:' || o.specialty_tags[1]
           else null end as k_tr,
      case when coalesce(o.direction, '') not in ('', 'unknown')
           then o.direction
           else null end as k_dir,
      case when coalesce(o.job_function, '') not in ('', 'unknown')
           then 'fn:' || o.job_function
           else null end as k_fn
    from calc_official o
  ),
  bench_local as materialized (
    select distinct on (b.country_code, b.direction, b.experience_band)
      b.country_code,
      b.direction,
      b.experience_band,
      public.job_salary_to_usd(b.p25, b.currency) as est_lo,
      public.job_salary_to_usd(b.p75, b.currency) as est_hi
    from public.job_salary_benchmarks b
    where public.job_currency_is_local(b.currency, b.country_code)
    order by b.country_code, b.direction, b.experience_band, b.sample_size desc
  ),
  calc_all as (
    select
      o.id,
      o.cc,
      o.usd_lo,
      o.usd_hi_norm as usd_hi,
      case when o.usd_lo is null and not o.is_intern then
        coalesce(
          b_ct_d.est_lo, b_cf_d.est_lo, b_t_d.est_lo, b_d_d.est_lo, b_f_d.est_lo,
          b_ct_a.est_lo, b_cf_a.est_lo, b_t_a.est_lo, b_d_a.est_lo, b_f_a.est_lo
        )
      else null end as est_lo,
      case when o.usd_lo is null and not o.is_intern then
        coalesce(
          b_ct_d.est_hi, b_cf_d.est_hi, b_t_d.est_hi, b_d_d.est_hi, b_f_d.est_hi,
          b_ct_a.est_hi, b_cf_a.est_hi, b_t_a.est_hi, b_d_a.est_hi, b_f_a.est_hi
        )
      else null end as est_hi,
      (o.sp = 'yes')
        or (o.sp <> 'no' and o.cc <> '' and o.co_countries is not null and o.cc = any(o.co_countries)) as sponsor_supported,
      case
        when o.sp <> 'no' and o.cc = 'US' and o.co_programs is not null then o.co_programs
        else '{}'::text[]
      end as sponsor_programs
    from calc_keys o
    left join bench_local b_ct_d on o.usd_lo is null and not o.is_intern and o.desired_band <> 'any' and b_ct_d.country_code = o.cc and b_ct_d.direction = o.k_co_tr and b_ct_d.experience_band = o.desired_band
    left join bench_local b_cf_d on o.usd_lo is null and not o.is_intern and o.desired_band <> 'any' and b_cf_d.country_code = o.cc and b_cf_d.direction = o.k_co_fn and b_cf_d.experience_band = o.desired_band
    left join bench_local b_t_d  on o.usd_lo is null and not o.is_intern and o.desired_band <> 'any' and b_t_d.country_code  = o.cc and b_t_d.direction  = o.k_tr    and b_t_d.experience_band = o.desired_band
    left join bench_local b_d_d  on o.usd_lo is null and not o.is_intern and o.desired_band <> 'any' and b_d_d.country_code  = o.cc and b_d_d.direction  = o.k_dir   and b_d_d.experience_band = o.desired_band
    left join bench_local b_f_d  on o.usd_lo is null and not o.is_intern and o.desired_band <> 'any' and b_f_d.country_code  = o.cc and b_f_d.direction  = o.k_fn    and b_f_d.experience_band = o.desired_band
    left join bench_local b_ct_a on o.usd_lo is null and not o.is_intern and b_ct_a.country_code = o.cc and b_ct_a.direction = o.k_co_tr and b_ct_a.experience_band = 'any'
    left join bench_local b_cf_a on o.usd_lo is null and not o.is_intern and b_cf_a.country_code = o.cc and b_cf_a.direction = o.k_co_fn and b_cf_a.experience_band = 'any'
    left join bench_local b_t_a  on o.usd_lo is null and not o.is_intern and b_t_a.country_code  = o.cc and b_t_a.direction  = o.k_tr    and b_t_a.experience_band = 'any'
    left join bench_local b_d_a  on o.usd_lo is null and not o.is_intern and b_d_a.country_code  = o.cc and b_d_a.direction  = o.k_dir   and b_d_a.experience_band = 'any'
    left join bench_local b_f_a  on o.usd_lo is null and not o.is_intern and b_f_a.country_code  = o.cc and b_f_a.direction  = o.k_fn    and b_f_a.experience_band = 'any'
  )
  update public.jobs_v3 j
  set
    salary_usd_min = a.usd_lo,
    salary_usd_max = a.usd_hi,
    est_salary_usd_min = a.est_lo,
    est_salary_usd_max = a.est_hi,
    eff_salary_usd_min = coalesce(a.usd_lo, a.est_lo),
    eff_salary_usd_max = coalesce(a.usd_hi, a.est_hi),
    sponsor_supported = a.sponsor_supported,
    sponsor_programs = a.sponsor_programs,
    country_codes = case when j.country_codes is null and a.cc <> '' then array[a.cc] else j.country_codes end
  from calc_all a
  where j.id = a.id
    and (
      j.salary_usd_min is distinct from a.usd_lo
      or j.salary_usd_max is distinct from a.usd_hi
      or j.est_salary_usd_min is distinct from a.est_lo
      or j.est_salary_usd_max is distinct from a.est_hi
      or j.eff_salary_usd_min is distinct from coalesce(a.usd_lo, a.est_lo)
      or j.eff_salary_usd_max is distinct from coalesce(a.usd_hi, a.est_hi)
      or j.sponsor_supported is distinct from a.sponsor_supported
      or j.sponsor_programs is distinct from a.sponsor_programs
      or (j.country_codes is null and a.cc <> '')
    );

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$fn$;

grant execute on function public.backfill_jobs_s12_2_batch(bigint, bigint) to service_role;

-- ---------------------------------------------------------------- 8. views (preserve exact 90 existing columns, append new at end)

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
  coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text)) as employment_kind,
  public.job_workplace_mode(v.workplace_type::text, v.region::text) as workplace_mode,
  public.job_experience_band(
    v.experience_min_years,
    coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text))
  ) as experience_band,
  public.job_has_salary(v.salary_range::text) as has_salary,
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
  coalesce(v.direction_origin,
    case
      when public.job_direction_code(v.direction::text) = 'unknown'::text then 'unknown'::text
      else 'rule'::text
    end) as direction_origin,
  v.direction_confidence,
  v.company_tier_rank,
  v.city,
  coalesce(v.posted_at, v.first_seen_at, v.created_at) as effective_posted_at,
  public.job_facet_skills_lower(v.requirements_structured) as skill_tags,
  public.job_facet_perks(v.requirements_structured) as perk_tags,
  public.job_facet_lang_tags(v.requirements_structured) as language_tags,
  public.job_cohort_tags(v.title::text, coalesce(v.employment_kind, public.job_employment_kind(v.job_type::text))) as cohort_tags,
  v.specialty_domain,
  v.specialty_tags,
  -- S12-2 appended columns (zero reorder of existing 90 columns)
  v.company_id,
  v.salary_usd_min,
  v.salary_usd_max,
  v.est_salary_usd_min,
  v.est_salary_usd_max,
  v.eff_salary_usd_min,
  v.eff_salary_usd_max,
  v.sponsor_supported,
  v.sponsor_programs,
  v.country_codes
from public.jobs_v3 v
where v.is_active
  and (v.display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text]));

grant select on public.jobs_search_v1 to anon, authenticated, service_role;

-- Align company_job_volume with /api/jobs active visibility (exclude closed & stale rows)
create or replace view public.company_job_volume as
select
  lower(btrim(company::text)) as name_key,
  min(btrim(company::text)) as name,
  count(*)::integer as active_jobs
from public.jobs_v3
where is_active
  and coalesce(is_closed, false) = false
  and display_status::text = any (array['listed'::character varying::text, 'enriched'::character varying::text])
group by lower(btrim(company::text));

grant select on public.company_job_volume to anon, authenticated, service_role;

-- ---------------------------------------------------------------- 9. indexes
-- NOTE: In live production, execute these statements with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`
-- outside a transaction so live queries and collectors are never blocked.

create index if not exists idx_jobs_v3_active_sponsor_supported_tier
  on public.jobs_v3 (
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false)
    and sponsor_supported = true;

create index if not exists idx_jobs_v3_active_sponsor_country_tier
  on public.jobs_v3 (
    country_code,
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false)
    and sponsor_supported = true;

create index if not exists idx_jobs_v3_active_sponsor_programs_gin
  on public.jobs_v3 using gin (sponsor_programs)
  where is_active = true
    and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_active_salary_usd_max
  on public.jobs_v3 (salary_usd_max desc nulls last, salary_usd_min, id desc)
  where is_active = true
    and (is_closed is null or is_closed = false)
    and salary_usd_min is not null;

create index if not exists idx_jobs_v3_active_eff_salary_usd_max
  on public.jobs_v3 (eff_salary_usd_max desc nulls last, eff_salary_usd_min, id desc)
  where is_active = true
    and (is_closed is null or is_closed = false)
    and eff_salary_usd_min is not null;

create index if not exists idx_jobs_v3_active_exp_band_v2
  on public.jobs_v3 (
    public.job_experience_band(
      experience_min_years,
      coalesce(employment_kind, public.job_employment_kind(job_type::text))
    ),
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false);

create index if not exists idx_jobs_v3_active_workplace_mode_v2
  on public.jobs_v3 (
    public.job_workplace_mode(workplace_type::text, region::text),
    company_tier_rank desc,
    coalesce(posted_at, first_seen_at, created_at) desc,
    id desc
  )
  where is_active = true
    and (is_closed is null or is_closed = false);

notify pgrst, 'reload schema';
