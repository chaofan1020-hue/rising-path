begin;

drop function if exists public.record_site_session_activity(
  text, text, text, integer, text, uuid, text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text, text, integer, smallint, smallint,
  text, text, text, smallint, smallint
);

drop table if exists public.student_activity_hourly;
drop table if exists public.site_traffic_local_hourly;
drop table if exists public.site_traffic_hourly;
drop table if exists public.site_sessions;
drop table if exists public.site_visitors;

alter table public.site_traffic_daily
  drop column if exists sessions,
  drop column if exists authed_sessions,
  drop column if exists new_visitors,
  drop column if exists returning_visitors,
  drop column if exists bounced_sessions,
  drop column if exists total_active_seconds,
  drop column if exists top_channels,
  drop column if exists top_landing_paths,
  drop column if exists top_exit_paths,
  drop column if exists top_timezones,
  drop column if exists devices_breakdown,
  drop column if exists languages_breakdown,
  drop column if exists themes_breakdown;

alter table public.student_presence
  drop column if exists last_client_tz,
  drop column if exists last_ui_lang,
  drop column if exists last_ui_theme;

drop index if exists public.site_visit_events_visitor_key_idx;
drop index if exists public.site_visit_events_session_idx;

alter table public.site_visit_events
  drop column if exists visitor_key,
  drop column if exists session_id,
  drop column if exists channel_group,
  drop column if exists utm_content,
  drop column if exists utm_term,
  drop column if exists referrer_path,
  drop column if exists client_tz,
  drop column if exists client_tz_offset_min,
  drop column if exists local_hour,
  drop column if exists local_dow,
  drop column if exists ui_lang,
  drop column if exists browser_lang,
  drop column if exists ui_theme,
  drop column if exists viewport_width,
  drop column if exists viewport_height;

notify pgrst, 'reload schema';

commit;
