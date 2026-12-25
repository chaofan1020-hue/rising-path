-- rollback_0207_u6_3_sponsorship_programs_and_taxonomy.sql
-- Reverts 0207_u6_3_sponsorship_programs_and_taxonomy.sql.

begin;

delete from public.company_sponsorship_records
where program in ('ie_dete_permit', 'au_accredited_sponsor', 'nz_aewv_accredited');

alter table public.company_sponsorship_records
  drop constraint if exists company_sponsorship_records_program_check;

alter table public.company_sponsorship_records
  add constraint company_sponsorship_records_program_check
  check (program in ('us_h1b', 'us_perm', 'us_cap_exempt', 'us_everify', 'uk_skilled_worker', 'ca_lmia', 'nl_ind_sponsor'));

delete from public.job_taxonomy_mapping
where dimension = 'employment_kind'
  and raw_key in (
    'werkstudent','werkstudentin','praktikum','praktikant','praktikantin','pflichtpraktikum',
    'ausbildung','duales studium','stage','stagiaire','alternance','alternant','alternante',
    'apprentissage','apprenti','apprenticeship','off-cycle intern','winter intern',
    'インターン','インターンシップ','인턴','實習','實習生',
    'graduate scheme','university grad','traineeprogramm','berufseinsteiger',
    '新卒','第二新卒','신입','應屆'
  );

commit;
