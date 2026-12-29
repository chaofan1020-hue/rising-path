begin;

drop function if exists public.rollup_site_behavior_daily(date);
drop function if exists public.record_student_attribution(
  uuid, text, timestamptz, text, text, text, text, text, text, text, text, text, text, text, text, text
);

drop table if exists public.student_acquisition_attribution;
drop table if exists public.site_behavior_daily;
drop table if exists public.site_behavior_events;

notify pgrst, 'reload schema';

commit;
