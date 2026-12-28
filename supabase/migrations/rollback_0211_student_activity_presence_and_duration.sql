begin;

-- Rollback for 0211_student_activity_presence_and_duration.sql
drop function if exists public.get_admin_student_directory_v4_count(text, uuid);
drop function if exists public.get_admin_student_directory_v4(text, text, integer, integer, uuid);
drop function if exists public.record_student_activity(
  uuid, text, integer, text, text, text, text, text, text, text, text, text, text
);
drop table if exists public.student_activity_daily;
drop table if exists public.student_presence;
drop index if exists public.site_visit_events_user_time_idx;

notify pgrst, 'reload schema';

commit;
