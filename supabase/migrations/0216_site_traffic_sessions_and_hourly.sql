begin;

-- ============================================================================
-- Migration 0216: Stage A3-1 Traffic Sessions, Permanent Hourly Rollups,
--                 Dual-Timezone Time Slots & 180-Day Raw Retention
-- ============================================================================
-- 1. Extends `site_visit_events` with persistent anonymous `visitor_key`,
--    `session_id`, channel classification, full UTM/referrer path, browser
--    timezone & local hour/weekday, UI language/theme, and viewport size.
-- 2. Creates permanent `site_visitors` (first-touch attribution + returning
--    visitor detection + user_id linkage).
-- 3. Creates 180-day rolling `site_sessions` (entry/exit timestamps & paths,
--    guest + authed active duration, bounce flag, dual-timezone entry slot).
-- 4. Creates permanent `site_traffic_hourly` (UTC+8 date x hour), permanent
--    `site_traffic_local_hourly` (student-local dow x hour), and permanent
--    `student_activity_hourly` (per-student 24h profile).
-- 5. Enhances permanent `site_traffic_daily` with session, bounce, returning,
--    duration, channel, landing/exit, timezone, device, language & theme cubes.
-- 6. Adds atomic multi-tab-safe `record_site_session_activity(...)`, upgrades
--    `rollup_site_traffic_daily`, changes `prune_expired_site_visits` default
--    retention to 180 days, idempotently backfills existing events, and
--    extends `get_admin_site_traffic` to support up to 365d / all-time (`0`).
-- ============================================================================

alter table public.site_visit_events
  add column if not exists visitor_key text,
  add column if not exists session_id text,
  add column if not exists channel_group text,
  add column if not exists utm_content text,
  add column if not exists utm_term text,
  add column if not exists referrer_path text,
  add column if not exists client_tz text,
  add column if not exists client_tz_offset_min integer,
  add column if not exists local_hour smallint,
  add column if not exists local_dow smallint,
  add column if not exists ui_lang text,
  add column if not exists browser_lang text,
  add column if not exists ui_theme text,
  add column if not exists viewport_width smallint,
  add column if not exists viewport_height smallint;

create index if not exists site_visit_events_visitor_key_idx
  on public.site_visit_events(visitor_key, visit_date)
  where visitor_key is not null;

create index if not exists site_visit_events_session_idx
  on public.site_visit_events(session_id, visited_at desc)
  where session_id is not null;

alter table public.student_presence
  add column if not exists last_client_tz text,
  add column if not exists last_ui_lang text,
  add column if not exists last_ui_theme text;

-- ----------------------------------------------------------------------------
-- Permanent anonymous visitor directory (returning detection + first-touch)
-- ----------------------------------------------------------------------------
create table if not exists public.site_visitors (
  visitor_key text primary key,
  first_seen_at timestamptz not null default now(),
  first_visit_date date not null default (timezone('Asia/Shanghai', now())::date),
  last_seen_at timestamptz not null default now(),
  last_visit_date date not null default (timezone('Asia/Shanghai', now())::date),
  user_id uuid references auth.users(id) on delete set null,
  first_channel_group text not null default 'direct',
  first_referrer_host text,
  first_utm_source text,
  first_utm_medium text,
  first_utm_campaign text,
  first_landing_path text,
  last_country_code text,
  last_country_name text,
  last_city_name text,
  last_client_tz text,
  last_device_type text,
  last_ui_lang text,
  total_sessions integer not null default 1,
  total_pageviews integer not null default 0,
  total_active_seconds bigint not null default 0,
  active_days_count integer not null default 1,
  updated_at timestamptz not null default now(),
  constraint site_visitors_active_sec_check check (total_active_seconds >= 0)
);

create index if not exists site_visitors_first_date_idx
  on public.site_visitors(first_visit_date desc);
create index if not exists site_visitors_last_date_idx
  on public.site_visitors(last_visit_date desc);
create index if not exists site_visitors_user_idx
  on public.site_visitors(user_id)
  where user_id is not null;

alter table public.site_visitors enable row level security;
revoke all on public.site_visitors from public, anon, authenticated;
grant select, insert, update, delete on public.site_visitors to service_role;

-- ----------------------------------------------------------------------------
-- 180-day rolling session table (guest + authenticated)
-- ----------------------------------------------------------------------------
create table if not exists public.site_sessions (
  session_id text primary key,
  visitor_key text not null,
  user_id uuid references auth.users(id) on delete set null,
  is_authenticated boolean not null default false,
  is_returning boolean not null default false,
  started_date date not null default (timezone('Asia/Shanghai', now())::date),
  started_at timestamptz not null default now(),
  ended_at timestamptz not null default now(),
  last_duration_at timestamptz,
  shanghai_hour smallint not null default 0,
  shanghai_dow smallint not null default 1,
  local_hour smallint,
  local_dow smallint,
  client_tz text,
  client_tz_offset_min integer,
  entry_path text not null default '/',
  exit_path text not null default '/',
  pageviews integer not null default 0,
  active_seconds integer not null default 0,
  is_bounce boolean not null default true,
  channel_group text not null default 'direct',
  referrer_host text,
  referrer_path text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  ip_address text,
  ip_masked text,
  country_code text,
  country_name text,
  region_name text,
  city_name text,
  device_type text not null default 'desktop',
  user_agent_family text,
  ui_lang text,
  browser_lang text,
  ui_theme text,
  viewport_width smallint,
  viewport_height smallint,
  updated_at timestamptz not null default now(),
  constraint site_sessions_device_check check (device_type in ('desktop', 'mobile', 'tablet')),
  constraint site_sessions_hour_check check (shanghai_hour between 0 and 23),
  constraint site_sessions_dow_check check (shanghai_dow between 1 and 7),
  constraint site_sessions_local_hour_check check (local_hour is null or (local_hour between 0 and 23)),
  constraint site_sessions_local_dow_check check (local_dow is null or (local_dow between 1 and 7)),
  constraint site_sessions_active_sec_check check (active_seconds >= 0 and active_seconds <= 86400)
);

create index if not exists site_sessions_date_time_idx
  on public.site_sessions(started_date desc, started_at desc);
create index if not exists site_sessions_visitor_idx
  on public.site_sessions(visitor_key, started_at desc);
create index if not exists site_sessions_user_idx
  on public.site_sessions(user_id, started_at desc)
  where user_id is not null;
create index if not exists site_sessions_date_hour_idx
  on public.site_sessions(started_date, shanghai_hour);

alter table public.site_sessions enable row level security;
revoke all on public.site_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.site_sessions to service_role;

-- ----------------------------------------------------------------------------
-- Permanent hourly rollups: UTC+8 & student-local time slots
-- ----------------------------------------------------------------------------
create table if not exists public.site_traffic_hourly (
  stat_date date not null,
  hour_shanghai smallint not null,
  dow_shanghai smallint not null,
  sessions_started integer not null default 0,
  authed_sessions_started integer not null default 0,
  new_visitor_sessions integer not null default 0,
  returning_visitor_sessions integer not null default 0,
  active_seconds bigint not null default 0,
  authed_active_seconds bigint not null default 0,
  pv integer not null default 0,
  authed_pv integer not null default 0,
  active_visitors integer not null default 0,
  authed_active_users integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (stat_date, hour_shanghai),
  constraint site_traffic_hourly_hour_check check (hour_shanghai between 0 and 23),
  constraint site_traffic_hourly_dow_check check (dow_shanghai between 1 and 7)
);

create index if not exists site_traffic_hourly_date_idx
  on public.site_traffic_hourly(stat_date desc);

alter table public.site_traffic_hourly enable row level security;
revoke all on public.site_traffic_hourly from public, anon, authenticated;
grant select, insert, update, delete on public.site_traffic_hourly to service_role;

create table if not exists public.site_traffic_local_hourly (
  stat_date date not null,
  local_dow smallint not null,
  local_hour smallint not null,
  sessions_started integer not null default 0,
  authed_sessions_started integer not null default 0,
  active_seconds bigint not null default 0,
  authed_active_seconds bigint not null default 0,
  pv integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (stat_date, local_dow, local_hour),
  constraint site_traffic_local_hourly_dow_check check (local_dow between 1 and 7),
  constraint site_traffic_local_hourly_hour_check check (local_hour between 0 and 23)
);

create index if not exists site_traffic_local_hourly_date_idx
  on public.site_traffic_local_hourly(stat_date desc);

alter table public.site_traffic_local_hourly enable row level security;
revoke all on public.site_traffic_local_hourly from public, anon, authenticated;
grant select, insert, update, delete on public.site_traffic_local_hourly to service_role;

-- ----------------------------------------------------------------------------
-- Permanent per-student 24h entry & usage profile
-- ----------------------------------------------------------------------------
create table if not exists public.student_activity_hourly (
  user_id uuid not null references auth.users(id) on delete cascade,
  hour_shanghai smallint not null,
  sessions_started integer not null default 0,
  active_seconds bigint not null default 0,
  pageviews integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, hour_shanghai),
  constraint student_activity_hourly_hour_check check (hour_shanghai between 0 and 23)
);

alter table public.student_activity_hourly enable row level security;
revoke all on public.student_activity_hourly from public, anon, authenticated;
grant select, insert, update, delete on public.student_activity_hourly to service_role;

-- ----------------------------------------------------------------------------
-- Enhance permanent daily rollup table
-- ----------------------------------------------------------------------------
alter table public.site_traffic_daily
  add column if not exists sessions integer not null default 0,
  add column if not exists authed_sessions integer not null default 0,
  add column if not exists new_visitors integer not null default 0,
  add column if not exists returning_visitors integer not null default 0,
  add column if not exists bounced_sessions integer not null default 0,
  add column if not exists total_active_seconds bigint not null default 0,
  add column if not exists top_channels jsonb not null default '[]'::jsonb,
  add column if not exists top_landing_paths jsonb not null default '[]'::jsonb,
  add column if not exists top_exit_paths jsonb not null default '[]'::jsonb,
  add column if not exists top_timezones jsonb not null default '[]'::jsonb,
  add column if not exists devices_breakdown jsonb not null default '{}'::jsonb,
  add column if not exists languages_breakdown jsonb not null default '{}'::jsonb,
  add column if not exists themes_breakdown jsonb not null default '{}'::jsonb;

-- ----------------------------------------------------------------------------
-- Atomic real-time session + hourly bucket recorder (multi-tab safe)
-- ----------------------------------------------------------------------------
create or replace function public.record_site_session_activity(
  p_session_id text,
  p_visitor_key text,
  p_event_type text default 'pageview',
  p_active_seconds integer default 0,
  p_path text default '/',
  p_user_id uuid default null,
  p_channel_group text default 'direct',
  p_referrer_host text default null,
  p_referrer_path text default null,
  p_utm_source text default null,
  p_utm_medium text default null,
  p_utm_campaign text default null,
  p_utm_content text default null,
  p_utm_term text default null,
  p_ip text default null,
  p_ip_masked text default null,
  p_country_code text default null,
  p_country_name text default null,
  p_region_name text default null,
  p_city_name text default null,
  p_device_type text default 'desktop',
  p_user_agent_family text default null,
  p_client_tz text default null,
  p_client_tz_offset_min integer default null,
  p_local_hour smallint default null,
  p_local_dow smallint default null,
  p_ui_lang text default null,
  p_browser_lang text default null,
  p_ui_theme text default null,
  p_viewport_width smallint default null,
  p_viewport_height smallint default null
)
returns void
language plpgsql
security definer
set search_path = auth, public
as $$
declare
  v_now timestamptz := now();
  v_ts_shanghai timestamp := timezone('Asia/Shanghai', v_now);
  v_date date := v_ts_shanghai::date;
  v_hour smallint := extract(hour from v_ts_shanghai)::smallint;
  v_dow smallint := extract(isodow from v_ts_shanghai)::smallint;
  v_event text := case when p_event_type = 'heartbeat' then 'heartbeat' else 'pageview' end;
  v_inc_pv integer := case when v_event = 'pageview' then 1 else 0 end;
  v_path text := coalesce(nullif(left(trim(coalesce(p_path, '')), 120), ''), '/');
  v_device text := case when p_device_type in ('desktop', 'mobile', 'tablet') then p_device_type else 'desktop' end;
  v_channel text := coalesce(nullif(left(trim(coalesce(p_channel_group, '')), 32), ''), 'direct');
  v_ip text := case when nullif(trim(coalesce(p_ip, '')), '') is null or trim(p_ip) = 'unknown' then null else left(trim(p_ip), 64) end;
  v_ip_masked text := case when nullif(trim(coalesce(p_ip_masked, '')), '') is null or trim(p_ip_masked) = 'unknown' then null else left(trim(p_ip_masked), 64) end;
  v_cc text := nullif(left(trim(coalesce(p_country_code, '')), 8), '');
  v_cname text := nullif(left(trim(coalesce(p_country_name, '')), 64), '');
  v_rname text := nullif(left(trim(coalesce(p_region_name, '')), 64), '');
  v_city text := nullif(left(trim(coalesce(p_city_name, '')), 64), '');
  v_tz text := nullif(left(trim(coalesce(p_client_tz, '')), 64), '');
  v_lhour smallint := case when p_local_hour between 0 and 23 then p_local_hour else null end;
  v_ldow smallint := case when p_local_dow between 1 and 7 then p_local_dow else null end;
  v_ui_lang text := nullif(left(trim(coalesce(p_ui_lang, '')), 16), '');
  v_browser_lang text := nullif(left(trim(coalesce(p_browser_lang, '')), 32), '');
  v_ui_theme text := case when p_ui_theme in ('light', 'dark') then p_ui_theme else null end;
  v_req_sec integer := greatest(0, least(coalesce(p_active_seconds, 0), 300));
  v_add_sec integer := 0;
  v_elapsed integer := 0;
  v_valid_uid uuid := null;
  v_is_authed boolean := false;
  v_vis public.site_visitors%rowtype;
  v_has_vis boolean := false;
  v_is_returning boolean := false;
  v_is_new_vis_day boolean := false;
  v_sess public.site_sessions%rowtype;
  v_is_new_session boolean := false;
  v_just_authed boolean := false;
  v_next_pv integer := 0;
  v_next_sec integer := 0;
  v_next_duration_at timestamptz;
begin
  if nullif(trim(coalesce(p_session_id, '')), '') is null
     or nullif(trim(coalesce(p_visitor_key, '')), '') is null then
    return;
  end if;

  if p_user_id is not null and exists (select 1 from auth.users where id = p_user_id) then
    v_valid_uid := p_user_id;
    v_is_authed := true;
  end if;

  perform pg_advisory_xact_lock(hashtext('site_session:' || p_session_id));

  select * into v_sess
  from public.site_sessions
  where session_id = p_session_id;
  v_is_new_session := not found;

  select * into v_vis
  from public.site_visitors
  where visitor_key = p_visitor_key;
  v_has_vis := found;

  if v_has_vis then
    v_is_returning := (v_vis.first_visit_date < v_date)
      or (v_is_new_session and v_now - v_vis.last_seen_at > interval '30 minutes');
    v_is_new_vis_day := v_vis.last_visit_date < v_date;
  else
    v_is_returning := false;
    v_is_new_vis_day := true;
  end if;

  -- Multi-tab elapsed-time guard prevents parallel tabs from double-counting.
  if v_req_sec > 0 then
    if v_is_new_session or v_sess.last_duration_at is null or (v_now - v_sess.last_duration_at > interval '10 minutes') then
      v_add_sec := v_req_sec;
    else
      v_elapsed := greatest(0, ceil(extract(epoch from (v_now - v_sess.last_duration_at)))::integer);
      v_add_sec := least(v_req_sec, v_elapsed + 2);
    end if;
  end if;

  if v_is_new_session then
    v_next_pv := v_inc_pv;
    v_next_sec := least(86400, v_add_sec);
    v_next_duration_at := case when v_add_sec > 0 then v_now else v_now end;
    v_just_authed := false;

    insert into public.site_sessions (
      session_id, visitor_key, user_id, is_authenticated, is_returning,
      started_date, started_at, ended_at, last_duration_at,
      shanghai_hour, shanghai_dow, local_hour, local_dow,
      client_tz, client_tz_offset_min,
      entry_path, exit_path, pageviews, active_seconds, is_bounce,
      channel_group, referrer_host, referrer_path,
      utm_source, utm_medium, utm_campaign, utm_content, utm_term,
      ip_address, ip_masked, country_code, country_name, region_name, city_name,
      device_type, user_agent_family, ui_lang, browser_lang, ui_theme,
      viewport_width, viewport_height, updated_at
    ) values (
      p_session_id, p_visitor_key, v_valid_uid, v_is_authed, v_is_returning,
      v_date, v_now, v_now, v_next_duration_at,
      v_hour, v_dow, v_lhour, v_ldow,
      v_tz, p_client_tz_offset_min,
      v_path, v_path, v_next_pv, v_next_sec, (v_next_pv <= 1 and v_next_sec < 15),
      v_channel, nullif(p_referrer_host, ''), nullif(p_referrer_path, ''),
      nullif(p_utm_source, ''), nullif(p_utm_medium, ''), nullif(p_utm_campaign, ''),
      nullif(p_utm_content, ''), nullif(p_utm_term, ''),
      v_ip, v_ip_masked, v_cc, v_cname, v_rname, v_city,
      v_device, nullif(p_user_agent_family, ''), v_ui_lang, v_browser_lang, v_ui_theme,
      p_viewport_width, p_viewport_height, v_now
    );
  else
    v_add_sec := least(v_add_sec, greatest(0, 86400 - v_sess.active_seconds));
    v_next_pv := v_sess.pageviews + v_inc_pv;
    v_next_sec := least(86400, v_sess.active_seconds + v_add_sec);
    v_just_authed := (not v_sess.is_authenticated) and v_is_authed;
    v_next_duration_at := case when v_add_sec > 0 then v_now else v_sess.last_duration_at end;

    update public.site_sessions
       set user_id = coalesce(user_id, v_valid_uid),
           is_authenticated = is_authenticated or v_is_authed,
           ended_at = greatest(ended_at, v_now),
           last_duration_at = v_next_duration_at,
           exit_path = coalesce(nullif(v_path, ''), exit_path),
           pageviews = v_next_pv,
           active_seconds = v_next_sec,
           is_bounce = (v_next_pv <= 1 and v_next_sec < 15),
           country_code = coalesce(country_code, v_cc),
           country_name = coalesce(country_name, v_cname),
           region_name = coalesce(region_name, v_rname),
           city_name = coalesce(city_name, v_city),
           client_tz = coalesce(client_tz, v_tz),
           client_tz_offset_min = coalesce(client_tz_offset_min, p_client_tz_offset_min),
           local_hour = coalesce(local_hour, v_lhour),
           local_dow = coalesce(local_dow, v_ldow),
           ui_lang = coalesce(v_ui_lang, ui_lang),
           ui_theme = coalesce(v_ui_theme, ui_theme),
           updated_at = v_now
     where session_id = p_session_id;
  end if;

  -- Upsert permanent visitor summary (preserves first-touch acquisition)
  insert into public.site_visitors (
    visitor_key, first_seen_at, first_visit_date, last_seen_at, last_visit_date,
    user_id, first_channel_group, first_referrer_host,
    first_utm_source, first_utm_medium, first_utm_campaign, first_landing_path,
    last_country_code, last_country_name, last_city_name,
    last_client_tz, last_device_type, last_ui_lang,
    total_sessions, total_pageviews, total_active_seconds, active_days_count, updated_at
  ) values (
    p_visitor_key, v_now, v_date, v_now, v_date,
    v_valid_uid, v_channel, nullif(p_referrer_host, ''),
    nullif(p_utm_source, ''), nullif(p_utm_medium, ''), nullif(p_utm_campaign, ''), v_path,
    v_cc, v_cname, v_city,
    v_tz, v_device, v_ui_lang,
    1, v_inc_pv, v_add_sec, 1, v_now
  )
  on conflict (visitor_key) do update
    set last_seen_at = greatest(public.site_visitors.last_seen_at, v_now),
        last_visit_date = greatest(public.site_visitors.last_visit_date, v_date),
        user_id = coalesce(public.site_visitors.user_id, v_valid_uid),
        last_country_code = coalesce(v_cc, public.site_visitors.last_country_code),
        last_country_name = coalesce(v_cname, public.site_visitors.last_country_name),
        last_city_name = coalesce(v_city, public.site_visitors.last_city_name),
        last_client_tz = coalesce(v_tz, public.site_visitors.last_client_tz),
        last_device_type = coalesce(v_device, public.site_visitors.last_device_type),
        last_ui_lang = coalesce(v_ui_lang, public.site_visitors.last_ui_lang),
        total_sessions = public.site_visitors.total_sessions + (case when v_is_new_session then 1 else 0 end),
        total_pageviews = public.site_visitors.total_pageviews + v_inc_pv,
        total_active_seconds = public.site_visitors.total_active_seconds + v_add_sec,
        active_days_count = public.site_visitors.active_days_count + (case when v_is_new_vis_day then 1 else 0 end),
        updated_at = v_now;

  -- Upsert permanent UTC+8 hourly bucket (active duration goes to CURRENT hour!)
  insert into public.site_traffic_hourly (
    stat_date, hour_shanghai, dow_shanghai,
    sessions_started, authed_sessions_started,
    new_visitor_sessions, returning_visitor_sessions,
    active_seconds, authed_active_seconds,
    pv, authed_pv, updated_at
  ) values (
    v_date, v_hour, v_dow,
    case when v_is_new_session then 1 else 0 end,
    case when (v_is_new_session and v_is_authed) or v_just_authed then 1 else 0 end,
    case when v_is_new_session and not v_is_returning then 1 else 0 end,
    case when v_is_new_session and v_is_returning then 1 else 0 end,
    v_add_sec,
    case when v_is_authed then v_add_sec else 0 end,
    v_inc_pv,
    case when v_is_authed then v_inc_pv else 0 end,
    v_now
  )
  on conflict (stat_date, hour_shanghai) do update
    set sessions_started = public.site_traffic_hourly.sessions_started + excluded.sessions_started,
        authed_sessions_started = public.site_traffic_hourly.authed_sessions_started + excluded.authed_sessions_started,
        new_visitor_sessions = public.site_traffic_hourly.new_visitor_sessions + excluded.new_visitor_sessions,
        returning_visitor_sessions = public.site_traffic_hourly.returning_visitor_sessions + excluded.returning_visitor_sessions,
        active_seconds = public.site_traffic_hourly.active_seconds + excluded.active_seconds,
        authed_active_seconds = public.site_traffic_hourly.authed_active_seconds + excluded.authed_active_seconds,
        pv = public.site_traffic_hourly.pv + excluded.pv,
        authed_pv = public.site_traffic_hourly.authed_pv + excluded.authed_pv,
        updated_at = v_now;

  -- Upsert permanent student-local hourly bucket (when client_tz/local_hour reported)
  if v_lhour is not null and v_ldow is not null then
    insert into public.site_traffic_local_hourly (
      stat_date, local_dow, local_hour,
      sessions_started, authed_sessions_started,
      active_seconds, authed_active_seconds,
      pv, updated_at
    ) values (
      v_date, v_ldow, v_lhour,
      case when v_is_new_session then 1 else 0 end,
      case when (v_is_new_session and v_is_authed) or v_just_authed then 1 else 0 end,
      v_add_sec,
      case when v_is_authed then v_add_sec else 0 end,
      v_inc_pv,
      v_now
    )
    on conflict (stat_date, local_dow, local_hour) do update
      set sessions_started = public.site_traffic_local_hourly.sessions_started + excluded.sessions_started,
          authed_sessions_started = public.site_traffic_local_hourly.authed_sessions_started + excluded.authed_sessions_started,
          active_seconds = public.site_traffic_local_hourly.active_seconds + excluded.active_seconds,
          authed_active_seconds = public.site_traffic_local_hourly.authed_active_seconds + excluded.authed_active_seconds,
          pv = public.site_traffic_local_hourly.pv + excluded.pv,
          updated_at = v_now;
  end if;

  -- Upsert permanent per-student 24h profile + timezone metadata
  if v_valid_uid is not null then
    insert into public.student_activity_hourly (
      user_id, hour_shanghai, sessions_started, active_seconds, pageviews, updated_at
    ) values (
      v_valid_uid, v_hour,
      case when v_is_new_session or v_just_authed then 1 else 0 end,
      v_add_sec, v_inc_pv, v_now
    )
    on conflict (user_id, hour_shanghai) do update
      set sessions_started = public.student_activity_hourly.sessions_started + excluded.sessions_started,
          active_seconds = public.student_activity_hourly.active_seconds + excluded.active_seconds,
          pageviews = public.student_activity_hourly.pageviews + excluded.pageviews,
          updated_at = v_now;

    if v_tz is not null or v_ui_lang is not null or v_ui_theme is not null then
      update public.student_presence
         set last_client_tz = coalesce(v_tz, last_client_tz),
             last_ui_lang = coalesce(v_ui_lang, last_ui_lang),
             last_ui_theme = coalesce(v_ui_theme, last_ui_theme),
             updated_at = v_now
       where user_id = v_valid_uid;
    end if;
  end if;
end;
$$;

revoke all on function public.record_site_session_activity(
  text, text, text, integer, text, uuid, text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text, text, integer, smallint, smallint,
  text, text, text, smallint, smallint
) from public, anon, authenticated;
grant execute on function public.record_site_session_activity(
  text, text, text, integer, text, uuid, text, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text, text, text, integer, smallint, smallint,
  text, text, text, smallint, smallint
) to service_role;

-- ----------------------------------------------------------------------------
-- Upgrade daily rollup (now also populates sessions, channels, landing/exit,
-- bounce, duration, timezones, devices, languages, themes & hourly distinct UV)
-- ----------------------------------------------------------------------------
create or replace function public.rollup_site_traffic_daily(p_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pv integer := 0;
  v_uv integer := 0;
  v_ips integer := 0;
  v_authed_uv integer := 0;
  v_mobile_pv integer := 0;
  v_sessions integer := 0;
  v_authed_sessions integer := 0;
  v_new_visitors integer := 0;
  v_returning_visitors integer := 0;
  v_bounced_sessions integer := 0;
  v_total_active_sec bigint := 0;
  v_top_paths jsonb := '[]'::jsonb;
  v_top_countries jsonb := '[]'::jsonb;
  v_top_referrers jsonb := '[]'::jsonb;
  v_top_channels jsonb := '[]'::jsonb;
  v_top_landing jsonb := '[]'::jsonb;
  v_top_exit jsonb := '[]'::jsonb;
  v_top_tz jsonb := '[]'::jsonb;
  v_devices jsonb := '{}'::jsonb;
  v_languages jsonb := '{}'::jsonb;
  v_themes jsonb := '{}'::jsonb;
begin
  if p_date is null then
    return;
  end if;

  select
    count(*)::integer,
    count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer,
    count(distinct ip_hash)::integer,
    count(distinct coalesce(user_id::text, nullif(visitor_key, ''), visitor_hash)) filter (where is_authenticated)::integer,
    count(*) filter (where device_type in ('mobile', 'tablet'))::integer
  into v_pv, v_uv, v_ips, v_authed_uv, v_mobile_pv
  from public.site_visit_events
  where visit_date = p_date;

  select
    count(*)::integer,
    count(*) filter (where is_authenticated)::integer,
    count(distinct visitor_key) filter (where not is_returning)::integer,
    count(distinct visitor_key) filter (where is_returning)::integer,
    count(*) filter (where is_bounce)::integer,
    coalesce(sum(active_seconds), 0)::bigint
  into v_sessions, v_authed_sessions, v_new_visitors, v_returning_visitors, v_bounced_sessions, v_total_active_sec
  from public.site_sessions
  where started_date = p_date;

  if v_pv = 0 and v_sessions = 0 then
    return;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.path, 'count', t.cnt) order by t.cnt desc, t.path asc), '[]'::jsonb)
  into v_top_paths
  from (
    select path, count(*)::integer as cnt
      from public.site_visit_events
     where visit_date = p_date
     group by path
     order by cnt desc, path asc
     limit 15
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('code', t.cc, 'label', t.cname, 'count', t.cnt) order by t.cnt desc, t.cname asc), '[]'::jsonb)
  into v_top_countries
  from (
    select
      coalesce(nullif(country_code, ''), 'XX') as cc,
      coalesce(nullif(country_name, ''), nullif(country_code, ''), '未知地区') as cname,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as cnt
      from public.site_visit_events
     where visit_date = p_date
     group by cc, cname
     order by cnt desc, cname asc
     limit 15
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.ref, 'count', t.cnt) order by t.cnt desc, t.ref asc), '[]'::jsonb)
  into v_top_referrers
  from (
    select coalesce(nullif(utm_source, ''), nullif(referrer_host, ''), '直接访问') as ref,
           count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as cnt
      from public.site_visit_events
     where visit_date = p_date
     group by ref
     order by cnt desc, ref asc
     limit 15
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object(
    'channel', t.ch,
    'sessions', t.sess,
    'bounces', t.bounces,
    'activeSeconds', t.sec,
    'pageviews', t.pvs
  ) order by t.sess desc, t.ch asc), '[]'::jsonb)
  into v_top_channels
  from (
    select
      coalesce(nullif(channel_group, ''), 'direct') as ch,
      count(*)::integer as sess,
      count(*) filter (where is_bounce)::integer as bounces,
      coalesce(sum(active_seconds), 0)::bigint as sec,
      coalesce(sum(pageviews), 0)::integer as pvs
    from public.site_sessions
    where started_date = p_date
    group by ch
    order by sess desc, ch asc
    limit 10
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.p, 'sessions', t.sess, 'bounces', t.bounces) order by t.sess desc, t.p asc), '[]'::jsonb)
  into v_top_landing
  from (
    select entry_path as p, count(*)::integer as sess, count(*) filter (where is_bounce)::integer as bounces
      from public.site_sessions
     where started_date = p_date
     group by entry_path
     order by sess desc, p asc
     limit 12
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.p, 'sessions', t.sess) order by t.sess desc, t.p asc), '[]'::jsonb)
  into v_top_exit
  from (
    select exit_path as p, count(*)::integer as sess
      from public.site_sessions
     where started_date = p_date
     group by exit_path
     order by sess desc, p asc
     limit 12
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('tz', t.tz, 'sessions', t.sess) order by t.sess desc, t.tz asc), '[]'::jsonb)
  into v_top_tz
  from (
    select coalesce(nullif(client_tz, ''), '未上报') as tz, count(*)::integer as sess
      from public.site_sessions
     where started_date = p_date
     group by tz
     order by sess desc, tz asc
     limit 15
  ) t;

  select jsonb_build_object(
    'desktop', coalesce(count(*) filter (where device_type = 'desktop'), 0)::integer,
    'mobile', coalesce(count(*) filter (where device_type = 'mobile'), 0)::integer,
    'tablet', coalesce(count(*) filter (where device_type = 'tablet'), 0)::integer
  )
  into v_devices
  from public.site_visit_events
  where visit_date = p_date;

  select coalesce(jsonb_object_agg(t.lang, t.cnt), '{}'::jsonb)
  into v_languages
  from (
    select coalesce(nullif(ui_lang, ''), 'unknown') as lang, count(*)::integer as cnt
      from public.site_sessions
     where started_date = p_date
     group by lang
  ) t;

  select coalesce(jsonb_object_agg(t.th, t.cnt), '{}'::jsonb)
  into v_themes
  from (
    select coalesce(nullif(ui_theme, ''), 'unknown') as th, count(*)::integer as cnt
      from public.site_sessions
     where started_date = p_date
     group by th
  ) t;

  -- Refresh exact distinct active visitors per UTC+8 hour for p_date
  with hourly_uv as (
    select
      extract(hour from timezone('Asia/Shanghai', visited_at))::smallint as h,
      extract(isodow from timezone('Asia/Shanghai', visited_at))::smallint as dow,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as vis_uv,
      count(distinct user_id) filter (where user_id is not null)::integer as authed_uv
    from public.site_visit_events
    where visit_date = p_date
    group by h, dow
  )
  insert into public.site_traffic_hourly (
    stat_date, hour_shanghai, dow_shanghai, active_visitors, authed_active_users, updated_at
  )
  select p_date, h, dow, vis_uv, authed_uv, now()
  from hourly_uv
  on conflict (stat_date, hour_shanghai) do update
    set active_visitors = greatest(public.site_traffic_hourly.active_visitors, excluded.active_visitors),
        authed_active_users = greatest(public.site_traffic_hourly.authed_active_users, excluded.authed_active_users),
        updated_at = now();

  insert into public.site_traffic_daily (
    stat_date, pv, uv, unique_ips, authed_uv, mobile_pv,
    sessions, authed_sessions, new_visitors, returning_visitors,
    bounced_sessions, total_active_seconds,
    top_paths, top_countries, top_referrers,
    top_channels, top_landing_paths, top_exit_paths, top_timezones,
    devices_breakdown, languages_breakdown, themes_breakdown, updated_at
  ) values (
    p_date, v_pv, v_uv, v_ips, v_authed_uv, v_mobile_pv,
    v_sessions, v_authed_sessions, v_new_visitors, v_returning_visitors,
    v_bounced_sessions, v_total_active_sec,
    v_top_paths, v_top_countries, v_top_referrers,
    v_top_channels, v_top_landing, v_top_exit, v_top_tz,
    v_devices, v_languages, v_themes, now()
  )
  on conflict (stat_date) do update
    set pv = excluded.pv,
        uv = excluded.uv,
        unique_ips = excluded.unique_ips,
        authed_uv = excluded.authed_uv,
        mobile_pv = excluded.mobile_pv,
        sessions = excluded.sessions,
        authed_sessions = excluded.authed_sessions,
        new_visitors = excluded.new_visitors,
        returning_visitors = excluded.returning_visitors,
        bounced_sessions = excluded.bounced_sessions,
        total_active_seconds = excluded.total_active_seconds,
        top_paths = excluded.top_paths,
        top_countries = excluded.top_countries,
        top_referrers = excluded.top_referrers,
        top_channels = excluded.top_channels,
        top_landing_paths = excluded.top_landing_paths,
        top_exit_paths = excluded.top_exit_paths,
        top_timezones = excluded.top_timezones,
        devices_breakdown = excluded.devices_breakdown,
        languages_breakdown = excluded.languages_breakdown,
        themes_breakdown = excluded.themes_breakdown,
        updated_at = now();
end;
$$;

-- ----------------------------------------------------------------------------
-- Upgrade rolling retention from 30 days -> 180 days (rolls up before pruning)
-- ----------------------------------------------------------------------------
create or replace function public.prune_expired_site_visits(p_retain_days integer default 180)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days integer := greatest(30, least(coalesce(p_retain_days, 180), 730));
  v_today date := timezone('Asia/Shanghai', now())::date;
  v_cutoff date := v_today - v_days;
  v_date date;
  v_deleted_events integer := 0;
  v_deleted_sessions integer := 0;
begin
  -- Always refresh yesterday and today so permanent daily/hourly summaries stay current
  perform public.rollup_site_traffic_daily(v_today - 1);
  perform public.rollup_site_traffic_daily(v_today);

  -- Guarantee every date older than cutoff is rolled up BEFORE deleting raw rows
  for v_date in
    select distinct d
      from (
        select visit_date as d from public.site_visit_events where visit_date < v_cutoff
        union
        select started_date as d from public.site_sessions where started_date < v_cutoff
      ) t
     order by d asc
  loop
    perform public.rollup_site_traffic_daily(v_date);
  end loop;

  delete from public.site_visit_events
   where visit_date < v_cutoff;
  get diagnostics v_deleted_events = row_count;

  delete from public.site_sessions
   where started_date < v_cutoff;
  get diagnostics v_deleted_sessions = row_count;

  return v_deleted_events + v_deleted_sessions;
end;
$$;

-- ----------------------------------------------------------------------------
-- Idempotent one-time backfill from existing `site_visit_events`
-- ----------------------------------------------------------------------------
do $$
declare
  v_d date;
begin
  if not exists (select 1 from public.site_sessions limit 1)
     and exists (select 1 from public.site_visit_events limit 1) then

    with base_events as (
      select
        e.id,
        e.visit_date,
        e.visited_at,
        coalesce(
          nullif(e.visitor_key, ''),
          case when e.user_id is not null then 'u_' || replace(e.user_id::text, '-', '') else 'legacy_' || e.visitor_hash end
        ) as vkey,
        e.user_id,
        e.is_authenticated,
        e.path,
        e.referrer_host,
        e.utm_source,
        e.utm_medium,
        e.utm_campaign,
        nullif(e.ip_address, 'unknown') as ip_address,
        nullif(e.ip_masked, 'unknown') as ip_masked,
        e.country_code,
        e.country_name,
        e.region_name,
        e.city_name,
        e.device_type,
        e.user_agent_family,
        case
          when nullif(e.utm_medium, '') ~* '(cpc|ppc|paid|ad|sem|feed)' then 'paid_campaign'
          when nullif(e.utm_source, '') is not null then 'referral'
          when nullif(e.referrer_host, '') is null then 'direct'
          when e.referrer_host ~* '(google|bing|baidu|yahoo|duckduckgo|yandex|sogou|so\.com)' then 'organic_search'
          when e.referrer_host ~* '(xiaohongshu|xhslink|weixin|wechat|zhihu|weibo|douyin|bilibili|linkedin|reddit|twitter|x\.com|youtube|instagram|facebook|tiktok|discord|t\.me|1point3acres)' then 'social'
          else 'referral'
        end as ch_group
      from public.site_visit_events e
    ),
    marked as (
      select
        b.*,
        case
          when lag(b.visited_at) over (partition by b.vkey order by b.visited_at asc, b.id asc) is null
            or b.visited_at - lag(b.visited_at) over (partition by b.vkey order by b.visited_at asc, b.id asc) > interval '30 minutes'
          then 1
          else 0
        end as is_new_sess
      from base_events b
    ),
    sessionized as (
      select
        m.*,
        sum(m.is_new_sess) over (partition by m.vkey order by m.visited_at asc, m.id asc) as sess_num
      from marked m
    ),
    sess_agg as (
      select
        'bf_' || substr(md5(vkey || ':' || sess_num::text), 1, 24) as session_id,
        vkey as visitor_key,
        max(user_id::text)::uuid as user_id,
        bool_or(is_authenticated) as is_authenticated,
        (sess_num > 1) as is_returning,
        min(visit_date) as started_date,
        min(visited_at) as started_at,
        max(visited_at) as ended_at,
        extract(hour from timezone('Asia/Shanghai', min(visited_at)))::smallint as shanghai_hour,
        extract(isodow from timezone('Asia/Shanghai', min(visited_at)))::smallint as shanghai_dow,
        (array_agg(path order by visited_at asc, id asc))[1] as entry_path,
        (array_agg(path order by visited_at desc, id desc))[1] as exit_path,
        count(*)::integer as pageviews,
        case
          when count(*) <= 1 then 10
          else least(7200, greatest(20, extract(epoch from (max(visited_at) - min(visited_at)))::integer + 30))
        end as active_seconds,
        (array_agg(ch_group order by visited_at asc, id asc))[1] as channel_group,
        (array_agg(referrer_host order by visited_at asc, id asc))[1] as referrer_host,
        (array_agg(utm_source order by visited_at asc, id asc))[1] as utm_source,
        (array_agg(utm_medium order by visited_at asc, id asc))[1] as utm_medium,
        (array_agg(utm_campaign order by visited_at asc, id asc))[1] as utm_campaign,
        (array_agg(ip_address order by visited_at desc, id desc))[1] as ip_address,
        (array_agg(ip_masked order by visited_at desc, id desc))[1] as ip_masked,
        (array_agg(country_code order by visited_at desc, id desc) filter (where country_code is not null))[1] as country_code,
        (array_agg(country_name order by visited_at desc, id desc) filter (where country_name is not null))[1] as country_name,
        (array_agg(region_name order by visited_at desc, id desc) filter (where region_name is not null))[1] as region_name,
        (array_agg(city_name order by visited_at desc, id desc) filter (where city_name is not null))[1] as city_name,
        (array_agg(device_type order by visited_at desc, id desc))[1] as device_type,
        (array_agg(user_agent_family order by visited_at desc, id desc))[1] as user_agent_family
      from sessionized
      group by vkey, sess_num
    )
    insert into public.site_sessions (
      session_id, visitor_key, user_id, is_authenticated, is_returning,
      started_date, started_at, ended_at, last_duration_at,
      shanghai_hour, shanghai_dow,
      entry_path, exit_path, pageviews, active_seconds, is_bounce,
      channel_group, referrer_host, utm_source, utm_medium, utm_campaign,
      ip_address, ip_masked, country_code, country_name, region_name, city_name,
      device_type, user_agent_family, updated_at
    )
    select
      s.session_id, s.visitor_key,
      case when u.id is not null then s.user_id else null end,
      s.is_authenticated, s.is_returning,
      s.started_date, s.started_at, s.ended_at, s.ended_at,
      s.shanghai_hour, s.shanghai_dow,
      s.entry_path, s.exit_path, s.pageviews, s.active_seconds,
      (s.pageviews <= 1 and s.active_seconds < 15),
      s.channel_group, s.referrer_host, s.utm_source, s.utm_medium, s.utm_campaign,
      s.ip_address, s.ip_masked, s.country_code, s.country_name, s.region_name, s.city_name,
      s.device_type, s.user_agent_family, now()
    from sess_agg s
    left join auth.users u on u.id = s.user_id
    on conflict (session_id) do nothing;

    -- Backfill site_visitors from backfilled site_sessions
    insert into public.site_visitors (
      visitor_key, first_seen_at, first_visit_date, last_seen_at, last_visit_date,
      user_id, first_channel_group, first_referrer_host,
      first_utm_source, first_utm_medium, first_utm_campaign, first_landing_path,
      last_country_code, last_country_name, last_city_name, last_device_type,
      total_sessions, total_pageviews, total_active_seconds, active_days_count, updated_at
    )
    select
      visitor_key,
      min(started_at),
      min(started_date),
      max(ended_at),
      max(started_date),
      max(user_id::text)::uuid,
      (array_agg(channel_group order by started_at asc))[1],
      (array_agg(referrer_host order by started_at asc))[1],
      (array_agg(utm_source order by started_at asc))[1],
      (array_agg(utm_medium order by started_at asc))[1],
      (array_agg(utm_campaign order by started_at asc))[1],
      (array_agg(entry_path order by started_at asc))[1],
      (array_agg(country_code order by ended_at desc) filter (where country_code is not null))[1],
      (array_agg(country_name order by ended_at desc) filter (where country_name is not null))[1],
      (array_agg(city_name order by ended_at desc) filter (where city_name is not null))[1],
      (array_agg(device_type order by ended_at desc))[1],
      count(*)::integer,
      coalesce(sum(pageviews), 0)::integer,
      coalesce(sum(active_seconds), 0)::bigint,
      count(distinct started_date)::integer,
      now()
    from public.site_sessions
    group by visitor_key
    on conflict (visitor_key) do nothing;

    -- Backfill site_traffic_hourly from backfilled site_sessions
    insert into public.site_traffic_hourly (
      stat_date, hour_shanghai, dow_shanghai,
      sessions_started, authed_sessions_started,
      new_visitor_sessions, returning_visitor_sessions,
      active_seconds, authed_active_seconds,
      pv, authed_pv, active_visitors, authed_active_users, updated_at
    )
    select
      started_date,
      shanghai_hour,
      shanghai_dow,
      count(*)::integer,
      count(*) filter (where is_authenticated)::integer,
      count(*) filter (where not is_returning)::integer,
      count(*) filter (where is_returning)::integer,
      coalesce(sum(active_seconds), 0)::bigint,
      coalesce(sum(active_seconds) filter (where is_authenticated), 0)::bigint,
      coalesce(sum(pageviews), 0)::integer,
      coalesce(sum(pageviews) filter (where is_authenticated), 0)::integer,
      count(distinct visitor_key)::integer,
      count(distinct user_id) filter (where user_id is not null)::integer,
      now()
    from public.site_sessions
    group by started_date, shanghai_hour, shanghai_dow
    on conflict (stat_date, hour_shanghai) do nothing;

    -- Backfill student_activity_hourly from backfilled authenticated sessions
    insert into public.student_activity_hourly (
      user_id, hour_shanghai, sessions_started, active_seconds, pageviews, updated_at
    )
    select
      s.user_id,
      s.shanghai_hour,
      count(*)::integer,
      coalesce(sum(s.active_seconds), 0)::bigint,
      coalesce(sum(s.pageviews), 0)::integer,
      now()
    from public.site_sessions s
    inner join auth.users u on u.id = s.user_id
    where s.user_id is not null
    group by s.user_id, s.shanghai_hour
    on conflict (user_id, hour_shanghai) do nothing;

    -- Re-run enhanced daily rollup for all historical dates
    for v_d in
      select distinct visit_date from public.site_visit_events order by visit_date asc
    loop
      perform public.rollup_site_traffic_daily(v_d);
    end loop;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Upgrade `get_admin_site_traffic`: supports 1..3650 days + 0 (all-time),
-- retentionDays = 180, and adds session/bounce/returning metrics
-- ----------------------------------------------------------------------------
create or replace function public.get_admin_site_traffic(
  p_days integer default 14,
  p_recent_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = auth, public
as $$
declare
  v_today date := timezone('Asia/Shanghai', now())::date;
  v_yesterday date := v_today - 1;
  v_is_all boolean := (coalesce(p_days, 14) = 0);
  v_min_date date;
  v_days integer;
  v_limit integer := greatest(1, least(coalesce(p_recent_limit, 50), 100));
  v_start date;
  v_today_obj jsonb;
  v_yesterday_obj jsonb;
  v_totals_obj jsonb;
  v_session_metrics jsonb;
  v_series jsonb;
  v_top_paths jsonb;
  v_top_countries jsonb;
  v_top_cities jsonb;
  v_top_referrers jsonb;
  v_devices jsonb;
  v_recent jsonb;
begin
  if v_is_all then
    select min(d) into v_min_date
    from (
      select min(stat_date) as d from public.site_traffic_daily
      union all
      select min(visit_date) as d from public.site_visit_events
    ) t;
    v_start := coalesce(v_min_date, v_today);
    v_days := greatest(1, (v_today - v_start) + 1);
  else
    v_days := greatest(1, least(coalesce(p_days, 14), 3650));
    v_start := v_today - (v_days - 1);
  end if;

  with cal as (
    select generate_series(v_start, v_today, interval '1 day')::date as d
  ),
  raw_daily as (
    select
      visit_date as d,
      count(*)::integer as pv,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv,
      count(distinct ip_hash)::integer as unique_ips,
      count(distinct coalesce(user_id::text, nullif(visitor_key, ''), visitor_hash)) filter (where is_authenticated)::integer as authed_uv,
      count(*) filter (where device_type in ('mobile', 'tablet'))::integer as mobile_pv
    from public.site_visit_events
    where visit_date between v_start and v_today
    group by visit_date
  ),
  raw_sess as (
    select
      started_date as d,
      count(*)::integer as sessions,
      count(*) filter (where is_bounce)::integer as bounced_sessions,
      coalesce(sum(active_seconds), 0)::bigint as active_seconds
    from public.site_sessions
    where started_date between v_start and v_today
    group by started_date
  ),
  merged as (
    select
      cal.d,
      coalesce(r.pv, s.pv, 0) as pv,
      coalesce(r.uv, s.uv, 0) as uv,
      coalesce(r.unique_ips, s.unique_ips, 0) as unique_ips,
      coalesce(r.authed_uv, s.authed_uv, 0) as authed_uv,
      coalesce(r.mobile_pv, s.mobile_pv, 0) as mobile_pv,
      coalesce(rs.sessions, s.sessions, 0) as sessions,
      coalesce(rs.bounced_sessions, s.bounced_sessions, 0) as bounced_sessions,
      coalesce(rs.active_seconds, s.total_active_seconds, 0)::bigint as active_seconds
    from cal
    left join raw_daily r on r.d = cal.d
    left join raw_sess rs on rs.d = cal.d
    left join public.site_traffic_daily s on s.stat_date = cal.d
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d, 'YYYY-MM-DD'),
      'pv', pv,
      'uv', uv,
      'uniqueIps', unique_ips,
      'authedUv', authed_uv,
      'mobilePv', mobile_pv,
      'sessions', sessions,
      'activeMinutes', round(active_seconds / 60.0, 1)
    ) order by d asc), '[]'::jsonb),
    jsonb_build_object(
      'days', v_days,
      'pv', coalesce(sum(pv), 0),
      'uv', coalesce(sum(uv), 0),
      'uniqueIps', coalesce(sum(unique_ips), 0),
      'authedUv', coalesce(sum(authed_uv), 0),
      'mobilePv', coalesce(sum(mobile_pv), 0),
      'sessions', coalesce(sum(sessions), 0),
      'activeMinutes', round(coalesce(sum(active_seconds), 0) / 60.0, 1)
    )
  into v_series, v_totals_obj
  from merged;

  select jsonb_build_object(
    'date', to_char(v_today, 'YYYY-MM-DD'),
    'pv', coalesce(count(*), 0)::integer,
    'uv', coalesce(count(distinct coalesce(nullif(visitor_key, ''), visitor_hash)), 0)::integer,
    'uniqueIps', coalesce(count(distinct ip_hash), 0)::integer,
    'authedUv', coalesce(count(distinct coalesce(user_id::text, nullif(visitor_key, ''), visitor_hash)) filter (where is_authenticated), 0)::integer,
    'mobilePv', coalesce(count(*) filter (where device_type in ('mobile', 'tablet')), 0)::integer
  )
  into v_today_obj
  from public.site_visit_events
  where visit_date = v_today;

  with y_raw as (
    select
      count(*)::integer as pv,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv,
      count(distinct ip_hash)::integer as unique_ips
    from public.site_visit_events
    where visit_date = v_yesterday
  ),
  y_roll as (
    select pv, uv, unique_ips
      from public.site_traffic_daily
     where stat_date = v_yesterday
  )
  select jsonb_build_object(
    'date', to_char(v_yesterday, 'YYYY-MM-DD'),
    'pv', case when (select pv from y_raw) > 0 then (select pv from y_raw) else coalesce((select pv from y_roll), 0) end,
    'uv', case when (select pv from y_raw) > 0 then (select uv from y_raw) else coalesce((select uv from y_roll), 0) end,
    'uniqueIps', case when (select pv from y_raw) > 0 then (select unique_ips from y_raw) else coalesce((select unique_ips from y_roll), 0) end
  )
  into v_yesterday_obj;

  with sess_window as (
    select
      count(*)::integer as total_sessions,
      count(*) filter (where is_authenticated)::integer as authed_sessions,
      count(distinct visitor_key) filter (where not is_returning)::integer as new_visitors,
      count(distinct visitor_key) filter (where is_returning)::integer as returning_visitors,
      count(*) filter (where is_bounce)::integer as bounced_sessions,
      coalesce(sum(active_seconds), 0)::bigint as total_active_sec,
      coalesce(sum(pageviews), 0)::bigint as total_pvs
    from public.site_sessions
    where started_date between v_start and v_today
  ),
  daily_only as (
    select
      coalesce(sum(sessions), 0)::integer as total_sessions,
      coalesce(sum(authed_sessions), 0)::integer as authed_sessions,
      coalesce(sum(new_visitors), 0)::integer as new_visitors,
      coalesce(sum(returning_visitors), 0)::integer as returning_visitors,
      coalesce(sum(bounced_sessions), 0)::integer as bounced_sessions,
      coalesce(sum(total_active_seconds), 0)::bigint as total_active_sec,
      coalesce(sum(pv), 0)::bigint as total_pvs
    from public.site_traffic_daily
    where stat_date between v_start and v_today
      and stat_date < coalesce((select min(started_date) from public.site_sessions), v_today + 1)
  ),
  combined as (
    select
      (sw.total_sessions + d.total_sessions) as total_sessions,
      (sw.authed_sessions + d.authed_sessions) as authed_sessions,
      (sw.new_visitors + d.new_visitors) as new_visitors,
      (sw.returning_visitors + d.returning_visitors) as returning_visitors,
      (sw.bounced_sessions + d.bounced_sessions) as bounced_sessions,
      (sw.total_active_sec + d.total_active_sec) as total_active_sec,
      (sw.total_pvs + d.total_pvs) as total_pvs
    from sess_window sw, daily_only d
  )
  select jsonb_build_object(
    'sessions', total_sessions,
    'authedSessions', authed_sessions,
    'newVisitors', new_visitors,
    'returningVisitors', returning_visitors,
    'bounceRate', case when total_sessions > 0 then round((bounced_sessions::numeric / total_sessions) * 100, 1) else 0 end,
    'avgSessionSeconds', case when total_sessions > 0 then round(total_active_sec::numeric / total_sessions, 0) else 0 end,
    'pagesPerSession', case when total_sessions > 0 then round(total_pvs::numeric / total_sessions, 2) else 0 end
  )
  into v_session_metrics
  from combined;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.path, 'pv', t.pv, 'uv', t.uv) order by t.pv desc, t.path asc), '[]'::jsonb)
  into v_top_paths
  from (
    select path, count(*)::integer as pv, count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv
      from public.site_visit_events
     where visit_date between v_start and v_today
     group by path
     order by pv desc, path asc
     limit 8
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('code', t.cc, 'label', t.cname, 'uv', t.uv, 'pv', t.pv) order by t.uv desc, t.pv desc, t.cname asc), '[]'::jsonb)
  into v_top_countries
  from (
    select
      coalesce(nullif(country_code, ''), 'XX') as cc,
      coalesce(nullif(country_name, ''), nullif(country_code, ''), '未知地区') as cname,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv,
      count(*)::integer as pv
      from public.site_visit_events
     where visit_date between v_start and v_today
     group by cc, cname
     order by uv desc, pv desc, cname asc
     limit 8
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.city_label, 'uv', t.uv, 'pv', t.pv) order by t.uv desc, t.pv desc, t.city_label asc), '[]'::jsonb)
  into v_top_cities
  from (
    select
      case
        when nullif(city_name, '') is not null and nullif(country_name, '') is not null then country_name || ' · ' || city_name
        when nullif(city_name, '') is not null then city_name
        when nullif(region_name, '') is not null and nullif(country_name, '') is not null then country_name || ' · ' || region_name
        else coalesce(nullif(country_name, ''), '未知地区')
      end as city_label,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv,
      count(*)::integer as pv
      from public.site_visit_events
     where visit_date between v_start and v_today
     group by city_label
     order by uv desc, pv desc, city_label asc
     limit 8
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('label', t.ref, 'uv', t.uv, 'pv', t.pv) order by t.uv desc, t.pv desc, t.ref asc), '[]'::jsonb)
  into v_top_referrers
  from (
    select
      coalesce(nullif(utm_source, ''), nullif(referrer_host, ''), '直接访问') as ref,
      count(distinct coalesce(nullif(visitor_key, ''), visitor_hash))::integer as uv,
      count(*)::integer as pv
      from public.site_visit_events
     where visit_date between v_start and v_today
     group by ref
     order by uv desc, pv desc, ref asc
     limit 8
  ) t;

  select jsonb_build_object(
    'desktop', coalesce(count(*) filter (where device_type = 'desktop'), 0)::integer,
    'mobile', coalesce(count(*) filter (where device_type = 'mobile'), 0)::integer,
    'tablet', coalesce(count(*) filter (where device_type = 'tablet'), 0)::integer
  )
  into v_devices
  from public.site_visit_events
  where visit_date between v_start and v_today;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id,
    'visitedAt', r.visited_at,
    'visitDate', to_char(r.visit_date, 'YYYY-MM-DD'),
    'ipAddress', r.ip_address,
    'ipMasked', r.ip_masked,
    'countryCode', r.country_code,
    'countryName', r.country_name,
    'regionName', r.region_name,
    'cityName', r.city_name,
    'path', r.path,
    'referrerHost', r.referrer_host,
    'utmSource', r.utm_source,
    'channelGroup', r.channel_group,
    'clientTz', r.client_tz,
    'deviceType', r.device_type,
    'userAgentFamily', r.user_agent_family,
    'isAuthenticated', r.is_authenticated,
    'userId', r.user_id,
    'studentCode', case when r.user_id is not null then public.admin_student_public_code(r.user_id) else null end,
    'studentName', r.student_name
  ) order by r.visited_at desc, r.id desc), '[]'::jsonb)
  into v_recent
  from (
    select
      v.id, v.visited_at, v.visit_date, v.ip_address, v.ip_masked, v.country_code, v.country_name,
      v.region_name, v.city_name, v.path, v.referrer_host, v.utm_source, v.channel_group, v.client_tz,
      v.device_type, v.user_agent_family, v.is_authenticated, v.user_id,
      coalesce(
        nullif(nullif(trim(p.display_name), ''), '未命名用户'),
        nullif(split_part(coalesce(u.email, ''), '@', 1), '')
      ) as student_name
    from public.site_visit_events v
    left join public.profiles p on p.id = v.user_id
    left join auth.users u on u.id = v.user_id
    order by v.visited_at desc, v.id desc
    limit v_limit
  ) r;

  return jsonb_build_object(
    'retentionDays', 180,
    'today', v_today_obj,
    'yesterday', v_yesterday_obj,
    'totals', v_totals_obj,
    'sessionMetrics', v_session_metrics,
    'dailySeries', v_series,
    'topPaths', v_top_paths,
    'topCountries', v_top_countries,
    'topCities', v_top_cities,
    'topReferrers', v_top_referrers,
    'devices', v_devices,
    'recentVisits', v_recent
  );
end;
$$;

revoke all on function public.rollup_site_traffic_daily(date) from public, anon, authenticated;
grant execute on function public.rollup_site_traffic_daily(date) to service_role;

revoke all on function public.prune_expired_site_visits(integer) from public, anon, authenticated;
grant execute on function public.prune_expired_site_visits(integer) to service_role;

revoke all on function public.get_admin_site_traffic(integer, integer) from public, anon, authenticated;
grant execute on function public.get_admin_site_traffic(integer, integer) to service_role;

notify pgrst, 'reload schema';

commit;
