-- 0172: same-role salary benchmarks, measured from our own postings.
--
-- 84% of active postings carry no salary. Jobright fills that hole with a
-- third-party compensation database; we have no such feed, so the honest version
-- is to measure the part of our own catalogue that *does* publish salary and
-- show a clearly-labelled reference range instead of inventing a number for the
-- job in front of the user.
--
-- Sample basis (2026-12-03): 101,636 active postings with a salary string, of
-- which the annual-interval ones are the only ones used — hourly retail postings
-- are not comparable with salaried roles and would drag every median down.
--
-- Every row is a statistic, never a per-job fact: the UI must label it as a
-- reference range with its sample size, and it must never be written back to
-- jobs_v3.salary_range (which is gated by field provenance).
--
-- Buckets with fewer than 30 samples are not written at all: a median over nine
-- postings is noise dressed as data.

begin;

create table if not exists public.job_salary_benchmarks (
  id bigserial primary key,
  -- jobs_v3.direction, verbatim (Finance / SDE / Data / PM / ML/AI / Risk ...).
  direction text not null,
  -- ISO country code, or 'ANY' for the country-agnostic fallback.
  country_code text not null,
  -- entry: <=1y, mid: 2-4y, senior: 5-7y, lead: 8y+, any: unknown/rolled up.
  experience_band text not null,
  currency text not null default 'USD',
  sample_size integer not null,
  p25 numeric(12, 2) not null,
  p50 numeric(12, 2) not null,
  p75 numeric(12, 2) not null,
  computed_at timestamptz not null default now(),
  constraint job_salary_benchmarks_unique
    unique (direction, country_code, experience_band, currency)
);

comment on table public.job_salary_benchmarks is
  'Same-role annual salary reference ranges measured from jobs_v3 postings that publish salary. Statistics only — never a per-job fact.';

create index if not exists job_salary_benchmarks_lookup_idx
  on public.job_salary_benchmarks (direction, country_code, experience_band);

alter table public.job_salary_benchmarks enable row level security;

drop policy if exists job_salary_benchmarks_read on public.job_salary_benchmarks;
create policy job_salary_benchmarks_read
  on public.job_salary_benchmarks for select
  using (true);

grant select on public.job_salary_benchmarks to anon, authenticated;

notify pgrst, 'reload schema';

commit;
