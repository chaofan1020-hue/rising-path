-- 0207_u6_3_sponsorship_programs_and_taxonomy.sql
--
-- Stage U6-3:
--   1. Expand `company_sponsorship_records.program` CHECK constraint to support
--      Ireland DETE (`ie_dete_permit`), Australia Home Affairs Accredited Sponsors
--      (`au_accredited_sponsor`), and New Zealand INZ AEWV Accredited Employers
--      (`nz_aewv_accredited`).
--   2. Add German/French/Japanese/Korean early-career spellings into
--      `job_taxonomy_mapping` (`dimension = 'employment_kind'`) and keep
--      `job_employment_kind(text)` in sync.
--
-- Rollback: execute rollback_0207_u6_3_sponsorship_programs_and_taxonomy.sql.

begin;

alter table public.company_sponsorship_records
  drop constraint if exists company_sponsorship_records_program_check;

alter table public.company_sponsorship_records
  add constraint company_sponsorship_records_program_check
  check (
    program in (
      'us_h1b',
      'us_perm',
      'us_cap_exempt',
      'us_everify',
      'uk_skilled_worker',
      'ca_lmia',
      'nl_ind_sponsor',
      'ie_dete_permit',
      'au_accredited_sponsor',
      'nz_aewv_accredited'
    )
  );

insert into public.job_taxonomy_mapping (dimension, raw_value, canonical_code, confidence, match_method)
values
  ('employment_kind', 'werkstudent', '实习', 1.00, 'exact'),
  ('employment_kind', 'werkstudentin', '实习', 1.00, 'exact'),
  ('employment_kind', 'praktikum', '实习', 1.00, 'exact'),
  ('employment_kind', 'praktikant', '实习', 1.00, 'exact'),
  ('employment_kind', 'praktikantin', '实习', 1.00, 'exact'),
  ('employment_kind', 'pflichtpraktikum', '实习', 1.00, 'exact'),
  ('employment_kind', 'ausbildung', '实习', 1.00, 'exact'),
  ('employment_kind', 'duales studium', '实习', 1.00, 'exact'),
  ('employment_kind', 'stage', '实习', 1.00, 'exact'),
  ('employment_kind', 'stagiaire', '实习', 1.00, 'exact'),
  ('employment_kind', 'alternance', '实习', 1.00, 'exact'),
  ('employment_kind', 'alternant', '实习', 1.00, 'exact'),
  ('employment_kind', 'alternante', '实习', 1.00, 'exact'),
  ('employment_kind', 'apprentissage', '实习', 1.00, 'exact'),
  ('employment_kind', 'apprenti', '实习', 1.00, 'exact'),
  ('employment_kind', 'apprenticeship', '实习', 1.00, 'exact'),
  ('employment_kind', 'off-cycle intern', '实习', 1.00, 'exact'),
  ('employment_kind', 'winter intern', '实习', 1.00, 'exact'),
  ('employment_kind', 'インターン', '实习', 1.00, 'exact'),
  ('employment_kind', 'インターンシップ', '实习', 1.00, 'exact'),
  ('employment_kind', '인턴', '实习', 1.00, 'exact'),
  ('employment_kind', '實習', '实习', 1.00, 'exact'),
  ('employment_kind', '實習生', '实习', 1.00, 'exact'),
  ('employment_kind', 'graduate scheme', '校招', 1.00, 'exact'),
  ('employment_kind', 'university grad', '校招', 1.00, 'exact'),
  ('employment_kind', 'traineeprogramm', '校招', 1.00, 'exact'),
  ('employment_kind', 'berufseinsteiger', '校招', 1.00, 'exact'),
  ('employment_kind', '新卒', '校招', 1.00, 'exact'),
  ('employment_kind', '第二新卒', '校招', 1.00, 'exact'),
  ('employment_kind', '신입', '校招', 1.00, 'exact'),
  ('employment_kind', '應屆', '校招', 1.00, 'exact')
on conflict (dimension, raw_key) do nothing;

create or replace function public.job_employment_kind(raw text)
 returns text
 language sql
 immutable parallel safe
as $function$
  select case
    when raw is null or btrim(raw) = '' then 'unknown'
    when btrim(raw) in ('实习', '校招', '社招', '兼职', '合同') then btrim(raw)
    when lower(btrim(raw)) in ('未知', '未注明', 'unknown', 'not specified', 'n/a', 'na', 'other') then 'unknown'
    when lower(btrim(raw)) ~ 'intern|trainee|apprentice|working student|co[ _-]?op|placement|summer analyst|summer associate|werkstudent|praktik|ausbildung|duales studium|stagiaire|alternan|apprenti|インターン|인턴|實習'
      or lower(btrim(raw)) = 'stage' then '实习'
    when lower(btrim(raw)) ~ 'part[ _-]?time|teilzeit|casual' then '兼职'
    when lower(btrim(raw)) ~ 'contract|temporar|locum|freelance|1099|prn|seasonal|fixed[ _-]?term|consultant|agency' then '合同'
    when lower(btrim(raw)) ~ 'new[ _-]?grad|graduate|campus|entry[ _-]?level|early career|traineeprogramm|berufseinsteiger|新卒|신입|應屆' then '校招'
    when btrim(raw) = '校园招聘' then '校招'
    when lower(btrim(raw)) = 'temp' then '合同'
    when lower(btrim(raw)) in (
      'ft', 'fte', 'regular', 'permanent', 'indefinite', 'employee',
      'experienced', 'professional', 'regular employee', 'full time employee'
    ) then '社招'
    when lower(btrim(raw)) ~ 'full[ _-]?time|experienced|professional' then '社招'
    else 'unknown'
  end;
$function$;

commit;
