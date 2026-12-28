begin;

-- ============================================================================
-- Migration 0211: Student Presence, Login Tracking & Real Usage Duration (A1-2)
-- ============================================================================
-- Fixes the disconnect between IP visit logs (`site_visit_events`) and the
-- admin student directory / 360 telemetry:
--   1. Adds partial index on `site_visit_events(user_id, visited_at desc)` for
--      fast per-student visit trail queries.
--   2. Creates permanent `student_presence` (1 row per student) and
--      `student_activity_daily` (1 row per student per Asia/Shanghai day) so
--      usage duration, active days, sessions, and latest login/IP/page survive
--      30-day `site_visit_events` pruning.
--   3. Adds atomic multi-tab-safe RPC `record_student_activity(...)`.
--   4. Idempotently backfills historical authenticated `site_visit_events` rows
--      into `student_activity_daily` and `student_presence`.
--   5. Adds `get_admin_student_directory_v4` (+ count) incorporating presence,
--      `auth.users.last_sign_in_at`, visits, favorites, and ATS optimizations.
--   6. Enriches `get_admin_site_traffic` recentVisits with student identity
--      (`userId`, `studentCode`, `studentName`) for direct drill-down.
--   7. Broadens `get_admin_analytics` activeUsers to include real logged-in
--      student usage (presence, visits, interviews, ATS, favorites, AI calls).
-- ============================================================================

create index if not exists site_visit_events_user_time_idx
  on public.site_visit_events(user_id, visited_at desc)
  where user_id is not null;

create table if not exists public.student_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_duration_at timestamptz,
  last_login_at timestamptz,
  last_login_method text,
  current_session_started_at timestamptz,
  last_ip text,
  last_ip_masked text,
  last_country_code text,
  last_country_name text,
  last_region_name text,
  last_city_name text,
  last_path text,
  last_device_type text,
  last_user_agent_family text,
  total_active_seconds bigint not null default 0,
  total_pageviews integer not null default 0,
  total_sessions integer not null default 0,
  total_logins integer not null default 0,
  active_days_count integer not null default 0,
  updated_at timestamptz not null default now(),
  constraint student_presence_device_check
    check (last_device_type is null or last_device_type in ('desktop', 'mobile', 'tablet')),
  constraint student_presence_active_sec_check
    check (total_active_seconds >= 0)
);

create index if not exists student_presence_last_seen_idx
  on public.student_presence(last_seen_at desc);
create index if not exists student_presence_active_sec_idx
  on public.student_presence(total_active_seconds desc);

alter table public.student_presence enable row level security;
revoke all on public.student_presence from public, anon, authenticated;
grant select, insert, update, delete on public.student_presence to service_role;

create table if not exists public.student_activity_daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  stat_date date not null,
  active_seconds integer not null default 0,
  pageviews integer not null default 0,
  sessions integer not null default 0,
  logins integer not null default 0,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_path text,
  last_ip text,
  updated_at timestamptz not null default now(),
  primary key (user_id, stat_date),
  constraint student_activity_daily_active_sec_check
    check (active_seconds >= 0 and active_seconds <= 86400)
);

create index if not exists student_activity_daily_date_idx
  on public.student_activity_daily(stat_date desc, user_id);

alter table public.student_activity_daily enable row level security;
revoke all on public.student_activity_daily from public, anon, authenticated;
grant select, insert, update, delete on public.student_activity_daily to service_role;

-- ----------------------------------------------------------------------------
-- Atomic per-student activity & duration recorder (multi-tab safe)
-- ----------------------------------------------------------------------------
create or replace function public.record_student_activity(
  p_user_id uuid,
  p_event_type text default 'pageview',
  p_active_seconds integer default 0,
  p_path text default null,
  p_ip text default null,
  p_ip_masked text default null,
  p_country_code text default null,
  p_country_name text default null,
  p_region_name text default null,
  p_city_name text default null,
  p_device_type text default null,
  p_user_agent_family text default null,
  p_login_method text default null
)
returns void
language plpgsql
security definer
set search_path = auth, public
as $$
declare
  v_now timestamptz := now();
  v_date date := timezone('Asia/Shanghai', v_now)::date;
  v_event text := case
    when p_event_type in ('pageview', 'heartbeat', 'login', 'session_check') then p_event_type
    else 'pageview'
  end;
  v_device text := case
    when p_device_type in ('desktop', 'mobile', 'tablet') then p_device_type
    else null
  end;
  v_path text := nullif(trim(coalesce(p_path, '')), '');
  v_ip text := case
    when nullif(trim(coalesce(p_ip, '')), '') is null or trim(p_ip) = 'unknown' then null
    else left(trim(p_ip), 64)
  end;
  v_ip_masked text := case
    when nullif(trim(coalesce(p_ip_masked, '')), '') is null or trim(p_ip_masked) = 'unknown' then null
    else left(trim(p_ip_masked), 64)
  end;
  v_cc text := nullif(trim(coalesce(p_country_code, '')), '');
  v_cname text := nullif(trim(coalesce(p_country_name, '')), '');
  v_rname text := nullif(trim(coalesce(p_region_name, '')), '');
  v_city text := nullif(trim(coalesce(p_city_name, '')), '');
  v_ua text := nullif(trim(coalesce(p_user_agent_family, '')), '');
  v_req_sec integer := greatest(0, least(coalesce(p_active_seconds, 0), 300));
  v_add_sec integer := 0;
  v_elapsed integer := 0;
  v_day_sec integer := 0;
  v_is_new_day boolean := false;
  v_is_new_session boolean := false;
  v_inc_pv integer := case when v_event = 'pageview' then 1 else 0 end;
  v_inc_session integer := 0;
  v_inc_login integer := 0;
  v_next_login_at timestamptz;
  v_next_login_method text;
  v_next_duration_at timestamptz;
  v_ip_changed boolean := false;
  v_prev public.student_presence%rowtype;
  v_has_prev boolean := false;
begin
  if p_user_id is null then
    return;
  end if;

  if not exists (select 1 from auth.users where id = p_user_id) then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('student_activity:' || p_user_id::text));

  select * into v_prev
  from public.student_presence
  where user_id = p_user_id;
  v_has_prev := found;

  v_is_new_session := (not v_has_prev)
    or (v_prev.last_seen_at is null)
    or (v_now - v_prev.last_seen_at > interval '20 minutes');
  v_inc_session := case when v_is_new_session then 1 else 0 end;

  -- Multi-tab elapsed-time guard prevents parallel tabs from double-counting.
  if v_req_sec > 0 then
    if (not v_has_prev) or v_prev.last_duration_at is null or (v_now - v_prev.last_duration_at > interval '10 minutes') then
      v_add_sec := v_req_sec;
    else
      v_elapsed := greatest(0, ceil(extract(epoch from (v_now - v_prev.last_duration_at)))::integer);
      v_add_sec := least(v_req_sec, v_elapsed + 2);
    end if;
  end if;

  select active_seconds into v_day_sec
  from public.student_activity_daily
  where user_id = p_user_id and stat_date = v_date;
  v_is_new_day := not found;

  if v_add_sec > 0 then
    v_add_sec := least(v_add_sec, greatest(0, 86400 - coalesce(v_day_sec, 0)));
  end if;

  if v_add_sec > 0 then
    v_next_duration_at := v_now;
  elsif (not v_has_prev) or v_prev.last_duration_at is null or (v_now - v_prev.last_duration_at > interval '20 minutes') then
    v_next_duration_at := v_now;
  else
    v_next_duration_at := v_prev.last_duration_at;
  end if;

  if v_event = 'login' then
    v_inc_login := 1;
    v_next_login_at := v_now;
    v_next_login_method := coalesce(nullif(trim(coalesce(p_login_method, '')), ''), 'login');
  elsif v_event in ('session_check', 'pageview')
    and ((not v_has_prev) or v_prev.last_seen_at is null or (v_now - v_prev.last_seen_at > interval '30 minutes'))
    and ((not v_has_prev) or v_prev.last_login_at is null or (v_now - v_prev.last_login_at > interval '30 minutes'))
  then
    v_inc_login := 1;
    v_next_login_at := v_now;
    v_next_login_method := coalesce(
      nullif(trim(coalesce(p_login_method, '')), ''),
      case when v_event = 'session_check' then 'session_resume' else 'visit_session' end
    );
  else
    v_inc_login := 0;
    v_next_login_at := case when v_has_prev then v_prev.last_login_at else null end;
    v_next_login_method := case when v_has_prev then v_prev.last_login_method else null end;
  end if;

  v_ip_changed := v_has_prev and v_ip is not null and v_prev.last_ip is distinct from v_ip;

  insert into public.student_activity_daily (
    user_id, stat_date, active_seconds, pageviews, sessions, logins,
    first_seen_at, last_seen_at, last_path, last_ip, updated_at
  ) values (
    p_user_id, v_date, v_add_sec, v_inc_pv, v_inc_session, v_inc_login,
    v_now, v_now, v_path, v_ip, v_now
  )
  on conflict (user_id, stat_date) do update
    set active_seconds = least(86400, public.student_activity_daily.active_seconds + excluded.active_seconds),
        pageviews = public.student_activity_daily.pageviews + excluded.pageviews,
        sessions = public.student_activity_daily.sessions + excluded.sessions,
        logins = public.student_activity_daily.logins + excluded.logins,
        last_seen_at = greatest(public.student_activity_daily.last_seen_at, excluded.last_seen_at),
        last_path = coalesce(excluded.last_path, public.student_activity_daily.last_path),
        last_ip = coalesce(excluded.last_ip, public.student_activity_daily.last_ip),
        updated_at = v_now;

  insert into public.student_presence (
    user_id, first_seen_at, last_seen_at, last_duration_at,
    last_login_at, last_login_method, current_session_started_at,
    last_ip, last_ip_masked,
    last_country_code, last_country_name, last_region_name, last_city_name,
    last_path, last_device_type, last_user_agent_family,
    total_active_seconds, total_pageviews, total_sessions, total_logins, active_days_count,
    updated_at
  ) values (
    p_user_id, v_now, v_now, v_next_duration_at,
    v_next_login_at, v_next_login_method, v_now,
    v_ip, v_ip_masked,
    v_cc, v_cname, v_rname, v_city,
    v_path, v_device, v_ua,
    v_add_sec, v_inc_pv, greatest(1, v_inc_session), v_inc_login, 1,
    v_now
  )
  on conflict (user_id) do update
    set last_seen_at = greatest(public.student_presence.last_seen_at, excluded.last_seen_at),
        last_duration_at = v_next_duration_at,
        last_login_at = coalesce(v_next_login_at, public.student_presence.last_login_at),
        last_login_method = coalesce(v_next_login_method, public.student_presence.last_login_method),
        current_session_started_at = case
          when v_is_new_session then v_now
          else coalesce(public.student_presence.current_session_started_at, v_now)
        end,
        last_ip = coalesce(v_ip, public.student_presence.last_ip),
        last_ip_masked = coalesce(v_ip_masked, public.student_presence.last_ip_masked),
        last_country_code = case
          when v_cc is not null then v_cc
          when v_ip_changed then null
          else public.student_presence.last_country_code
        end,
        last_country_name = case
          when v_cname is not null then v_cname
          when v_ip_changed then null
          else public.student_presence.last_country_name
        end,
        last_region_name = case
          when v_rname is not null then v_rname
          when v_ip_changed then null
          else public.student_presence.last_region_name
        end,
        last_city_name = case
          when v_city is not null then v_city
          when v_ip_changed then null
          else public.student_presence.last_city_name
        end,
        last_path = coalesce(v_path, public.student_presence.last_path),
        last_device_type = coalesce(v_device, public.student_presence.last_device_type),
        last_user_agent_family = coalesce(v_ua, public.student_presence.last_user_agent_family),
        total_active_seconds = public.student_presence.total_active_seconds + v_add_sec,
        total_pageviews = public.student_presence.total_pageviews + v_inc_pv,
        total_sessions = public.student_presence.total_sessions + v_inc_session,
        total_logins = public.student_presence.total_logins + v_inc_login,
        active_days_count = public.student_presence.active_days_count + (case when v_is_new_day then 1 else 0 end),
        updated_at = v_now;
end;
$$;

revoke all on function public.record_student_activity(
  uuid, text, integer, text, text, text, text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.record_student_activity(
  uuid, text, integer, text, text, text, text, text, text, text, text, text, text
) to service_role;

-- ----------------------------------------------------------------------------
-- Idempotent backfill from existing authenticated `site_visit_events`
-- ----------------------------------------------------------------------------
with authed_events as (
  select
    e.id,
    e.user_id,
    e.visit_date,
    e.visited_at,
    e.path,
    nullif(e.ip_address, 'unknown') as ip_address,
    nullif(e.ip_masked, 'unknown') as ip_masked,
    e.country_code,
    e.country_name,
    e.region_name,
    e.city_name,
    e.device_type,
    e.user_agent_family,
    case
      when lag(e.visited_at) over (partition by e.user_id order by e.visited_at asc, e.id asc) is null
        or e.visited_at - lag(e.visited_at) over (partition by e.user_id order by e.visited_at asc, e.id asc) > interval '20 minutes'
      then 1
      else 0
    end as is_new_session
  from public.site_visit_events e
  inner join auth.users u on u.id = e.user_id
  where e.user_id is not null
),
sessionized as (
  select
    *,
    sum(is_new_session) over (partition by user_id order by visited_at asc, id asc) as session_seq
  from authed_events
),
session_durations as (
  select
    user_id,
    min(visit_date) as stat_date,
    session_seq,
    least(
      10800,
      greatest(120, extract(epoch from (max(visited_at) - min(visited_at)))::integer + 120)
    ) as session_seconds
  from sessionized
  group by user_id, session_seq
),
daily_duration as (
  select
    user_id,
    stat_date,
    least(86400, sum(session_seconds)::integer) as active_seconds,
    count(*)::integer as sessions
  from session_durations
  group by user_id, stat_date
),
daily_latest as (
  select distinct on (user_id, visit_date)
    user_id,
    visit_date as stat_date,
    path as last_path,
    ip_address as last_ip
  from authed_events
  order by user_id, visit_date, visited_at desc, id desc
),
daily_counts as (
  select
    user_id,
    visit_date as stat_date,
    count(*)::integer as pageviews,
    min(visited_at) as first_seen_at,
    max(visited_at) as last_seen_at
  from authed_events
  group by user_id, visit_date
)
insert into public.student_activity_daily (
  user_id, stat_date, active_seconds, pageviews, sessions, logins,
  first_seen_at, last_seen_at, last_path, last_ip, updated_at
)
select
  dc.user_id,
  dc.stat_date,
  coalesce(dd.active_seconds, 120),
  dc.pageviews,
  coalesce(dd.sessions, 1),
  coalesce(dd.sessions, 1),
  dc.first_seen_at,
  dc.last_seen_at,
  dl.last_path,
  dl.last_ip,
  now()
from daily_counts dc
left join daily_duration dd on dd.user_id = dc.user_id and dd.stat_date = dc.stat_date
left join daily_latest dl on dl.user_id = dc.user_id and dl.stat_date = dc.stat_date
on conflict (user_id, stat_date) do nothing;

with latest_visit as (
  select distinct on (e.user_id)
    e.user_id,
    e.visited_at,
    nullif(e.ip_address, 'unknown') as ip_address,
    nullif(e.ip_masked, 'unknown') as ip_masked,
    e.country_code,
    e.country_name,
    e.region_name,
    e.city_name,
    e.path,
    e.device_type,
    e.user_agent_family
  from public.site_visit_events e
  inner join auth.users u on u.id = e.user_id
  where e.user_id is not null
  order by e.user_id, e.visited_at desc, e.id desc
),
daily_totals as (
  select
    user_id,
    min(first_seen_at) as first_seen_at,
    max(last_seen_at) as last_seen_at,
    coalesce(sum(active_seconds), 0)::bigint as total_active_seconds,
    coalesce(sum(pageviews), 0)::integer as total_pageviews,
    greatest(1, coalesce(sum(sessions), 0)::integer) as total_sessions,
    coalesce(sum(logins), 0)::integer as total_logins,
    count(*)::integer as active_days_count
  from public.student_activity_daily
  group by user_id
)
insert into public.student_presence (
  user_id, first_seen_at, last_seen_at, last_duration_at,
  last_login_at, last_login_method, current_session_started_at,
  last_ip, last_ip_masked,
  last_country_code, last_country_name, last_region_name, last_city_name,
  last_path, last_device_type, last_user_agent_family,
  total_active_seconds, total_pageviews, total_sessions, total_logins, active_days_count,
  updated_at
)
select
  dt.user_id,
  dt.first_seen_at,
  greatest(dt.last_seen_at, coalesce(lv.visited_at, dt.last_seen_at)),
  greatest(dt.last_seen_at, coalesce(lv.visited_at, dt.last_seen_at)),
  greatest(coalesce(u.last_sign_in_at, dt.last_seen_at), dt.last_seen_at),
  'backfill_visit',
  dt.last_seen_at,
  lv.ip_address,
  lv.ip_masked,
  lv.country_code,
  lv.country_name,
  lv.region_name,
  lv.city_name,
  lv.path,
  lv.device_type,
  lv.user_agent_family,
  dt.total_active_seconds,
  dt.total_pageviews,
  dt.total_sessions,
  greatest(1, dt.total_logins),
  dt.active_days_count,
  now()
from daily_totals dt
inner join auth.users u on u.id = dt.user_id
left join latest_visit lv on lv.user_id = dt.user_id
on conflict (user_id) do nothing;

-- ----------------------------------------------------------------------------
-- Student Directory v4: includes presence, login, visits, favorites, ATS
-- ----------------------------------------------------------------------------
drop function if exists public.get_admin_student_directory_v4(text, text, integer, integer, uuid);
drop function if exists public.get_admin_student_directory_v4_count(text, uuid);

create function public.get_admin_student_directory_v4(
  p_search text default null,
  p_sort text default 'recent_activity',
  p_page integer default 1,
  p_page_size integer default 25,
  p_email_user_id uuid default null
)
returns table (
  user_id uuid,
  public_code text,
  display_name text,
  resume_name text,
  email_local text,
  email_domain text,
  avatar_url text,
  school_name text,
  preferred_region text,
  career_stage text,
  created_at timestamptz,
  resume_count bigint,
  application_count bigint,
  interview_count bigint,
  ai_match_count bigint,
  ai_call_count bigint,
  total_tokens bigint,
  last_activity_at timestamptz,
  last_sign_in_at timestamptz,
  last_seen_at timestamptz,
  last_ip text,
  last_ip_masked text,
  last_location text,
  last_path text,
  last_device_type text,
  last_user_agent_family text,
  tracked_active_seconds bigint,
  tracked_sessions integer,
  tracked_active_days integer
)
language sql
stable
security definer
set search_path = auth, public
as $$
  with latest_resume as (
    select distinct on (resumes.user_id)
      resumes.user_id,
      nullif(trim(resumes.profile -> 'education' -> 0 ->> 'school'), '') as school_name,
      nullif(trim(resumes.segmentation ->> 'careerStage'), '') as career_stage,
      nullif(trim(resumes.user_info ->> 'name'), '') as resume_name
    from public.resumes
    where resumes.user_id is not null
    order by resumes.user_id, resumes.updated_at desc nulls last, resumes.id desc
  ),
  filtered_profiles as materialized (
    select
      profiles.id,
      public.admin_student_public_code(profiles.id) as public_code,
      coalesce(nullif(trim(profiles.display_name), ''), '未设置姓名')::text as display_name,
      latest_resume.resume_name,
      nullif(split_part(coalesce(auth_users.email, ''), '@', 1), '') as email_local,
      nullif(split_part(coalesce(auth_users.email, ''), '@', 2), '') as email_domain,
      profiles.avatar_url,
      profiles.preferred_region,
      profiles.created_at,
      profiles.updated_at as profile_updated_at,
      auth_users.last_sign_in_at as auth_last_sign_in_at,
      latest_resume.school_name,
      latest_resume.career_stage
    from public.profiles
    left join latest_resume on latest_resume.user_id = profiles.id
    left join auth.users auth_users on auth_users.id = profiles.id
    where
      (
        p_email_user_id is not null and profiles.id = p_email_user_id
      )
      or (
        p_email_user_id is null and (
          p_search is null
          or profiles.id::text ilike '%' || p_search || '%'
          or public.admin_student_public_code(profiles.id) ilike '%' || replace(upper(p_search), ' ', '') || '%'
          or coalesce(profiles.display_name, '') ilike '%' || p_search || '%'
          or coalesce(latest_resume.school_name, '') ilike '%' || p_search || '%'
          or coalesce(latest_resume.resume_name, '') ilike '%' || p_search || '%'
          or coalesce(auth_users.email, '') ilike '%' || p_search || '%'
          or split_part(coalesce(auth_users.email, ''), '@', 1) ilike '%' || p_search || '%'
        )
      )
  ),
  aggregated as materialized (
    select
      profiles.id as user_id,
      profiles.public_code,
      profiles.display_name,
      profiles.resume_name,
      profiles.email_local,
      profiles.email_domain,
      profiles.avatar_url,
      profiles.school_name,
      profiles.preferred_region,
      profiles.career_stage,
      profiles.created_at,
      coalesce(resumes.count, 0)::bigint as resume_count,
      coalesce(applications.count, 0)::bigint as application_count,
      coalesce(interviews.count, 0)::bigint as interview_count,
      coalesce(matches.count, 0)::bigint as ai_match_count,
      coalesce(usage.call_count, 0)::bigint as ai_call_count,
      coalesce(usage.total_tokens, 0)::bigint as total_tokens,
      greatest(
        profiles.created_at,
        coalesce(profiles.profile_updated_at, profiles.created_at),
        coalesce(profiles.auth_last_sign_in_at, profiles.created_at),
        coalesce(sp.last_seen_at, profiles.created_at),
        coalesce(sp.last_login_at, profiles.created_at),
        coalesce(visits.last_visited_at, profiles.created_at),
        coalesce(resumes.last_activity_at, profiles.created_at),
        coalesce(applications.last_activity_at, profiles.created_at),
        coalesce(interviews.last_activity_at, profiles.created_at),
        coalesce(matches.last_activity_at, profiles.created_at),
        coalesce(usage.last_activity_at, profiles.created_at),
        coalesce(favs.last_activity_at, profiles.created_at),
        coalesce(ats_opts.last_activity_at, profiles.created_at)
      ) as last_activity_at,
      case
        when profiles.auth_last_sign_in_at is null and sp.last_login_at is null then null
        when profiles.auth_last_sign_in_at is null then sp.last_login_at
        when sp.last_login_at is null then profiles.auth_last_sign_in_at
        else greatest(profiles.auth_last_sign_in_at, sp.last_login_at)
      end as last_sign_in_at,
      case
        when sp.last_seen_at is null and visits.last_visited_at is null then null
        when sp.last_seen_at is null then visits.last_visited_at
        when visits.last_visited_at is null then sp.last_seen_at
        else greatest(sp.last_seen_at, visits.last_visited_at)
      end as last_seen_at,
      coalesce(sp.last_ip, visits.last_ip) as last_ip,
      coalesce(sp.last_ip_masked, visits.last_ip_masked) as last_ip_masked,
      case
        when nullif(coalesce(sp.last_country_name, visits.country_name), '') is not null
          and nullif(coalesce(sp.last_city_name, sp.last_region_name, visits.city_name, visits.region_name), '') is not null
          then coalesce(sp.last_country_name, visits.country_name) || ' · ' || coalesce(sp.last_city_name, sp.last_region_name, visits.city_name, visits.region_name)
        when nullif(coalesce(sp.last_country_name, visits.country_name), '') is not null
          then coalesce(sp.last_country_name, visits.country_name)
        when coalesce(sp.last_country_code, visits.country_code) = 'LOCAL'
          then '内网 / 本机'
        else null
      end as last_location,
      coalesce(sp.last_path, visits.last_path) as last_path,
      coalesce(sp.last_device_type, visits.last_device_type) as last_device_type,
      coalesce(sp.last_user_agent_family, visits.last_user_agent_family) as last_user_agent_family,
      coalesce(sp.total_active_seconds, 0)::bigint as tracked_active_seconds,
      coalesce(sp.total_sessions, 0)::integer as tracked_sessions,
      coalesce(sp.active_days_count, 0)::integer as tracked_active_days
    from filtered_profiles profiles
    left join public.student_presence sp on sp.user_id = profiles.id
    left join lateral (
      select
        visited_at as last_visited_at,
        nullif(ip_address, 'unknown') as last_ip,
        nullif(ip_masked, 'unknown') as last_ip_masked,
        country_code,
        country_name,
        region_name,
        city_name,
        path as last_path,
        device_type as last_device_type,
        user_agent_family as last_user_agent_family
      from public.site_visit_events
      where user_id = profiles.id
      order by visited_at desc, id desc
      limit 1
    ) visits on true
    left join lateral (
      select count(*)::bigint as count, max(updated_at) as last_activity_at
      from public.resumes where user_id = profiles.id
    ) resumes on true
    left join lateral (
      select count(*)::bigint as count, max(updated_at) as last_activity_at
      from public.applications where user_id = profiles.id
    ) applications on true
    left join lateral (
      select count(*)::bigint as count, max(updated_at) as last_activity_at
      from public.interview_sessions where user_id = profiles.id
    ) interviews on true
    left join lateral (
      select count(*)::bigint as count, max(created_at) as last_activity_at
      from public.ai_matches where user_id = profiles.id
    ) matches on true
    left join lateral (
      select count(*)::bigint as call_count, coalesce(sum(total_tokens), 0)::bigint as total_tokens, max(created_at) as last_activity_at
      from public.ai_usage_events where user_id = profiles.id
    ) usage on true
    left join lateral (
      select max(created_at) as last_activity_at
      from public.favorites where user_id = profiles.id
    ) favs on true
    left join lateral (
      select max(coalesce(updated_at, created_at)) as last_activity_at
      from public.resume_optimizations where user_id = profiles.id
    ) ats_opts on true
  )
  select *
  from aggregated
  order by
    case when p_sort = 'usage_duration' then tracked_active_seconds end desc nulls last,
    case when p_sort = 'ai_usage' then total_tokens end desc nulls last,
    case when p_sort = 'resumes' then resume_count end desc nulls last,
    case when p_sort = 'interviews' then interview_count end desc nulls last,
    last_activity_at desc,
    user_id
  offset greatest(p_page - 1, 0) * least(greatest(p_page_size, 1), 100)
  limit least(greatest(p_page_size, 1), 100);
$$;

create function public.get_admin_student_directory_v4_count(
  p_search text default null,
  p_email_user_id uuid default null
)
returns bigint
language sql
stable
security definer
set search_path = auth, public
as $$
  select public.get_admin_student_directory_v3_count(p_search, p_email_user_id);
$$;

revoke all on function public.get_admin_student_directory_v4(text, text, integer, integer, uuid) from public, anon, authenticated;
revoke all on function public.get_admin_student_directory_v4_count(text, uuid) from public, anon, authenticated;
grant execute on function public.get_admin_student_directory_v4(text, text, integer, integer, uuid) to service_role;
grant execute on function public.get_admin_student_directory_v4_count(text, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- Enrich `get_admin_site_traffic` recentVisits with linked student identity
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
  v_days integer := greatest(1, least(coalesce(p_days, 14), 90));
  v_limit integer := greatest(1, least(coalesce(p_recent_limit, 50), 100));
  v_today date := timezone('Asia/Shanghai', now())::date;
  v_yesterday date := v_today - 1;
  v_start date := v_today - (v_days - 1);
  v_today_obj jsonb;
  v_yesterday_obj jsonb;
  v_totals_obj jsonb;
  v_series jsonb;
  v_top_paths jsonb;
  v_top_countries jsonb;
  v_top_cities jsonb;
  v_top_referrers jsonb;
  v_devices jsonb;
  v_recent jsonb;
begin
  with cal as (
    select generate_series(v_start, v_today, interval '1 day')::date as d
  ),
  raw_daily as (
    select
      visit_date as d,
      count(*)::integer as pv,
      count(distinct visitor_hash)::integer as uv,
      count(distinct ip_hash)::integer as unique_ips,
      count(distinct visitor_hash) filter (where is_authenticated)::integer as authed_uv,
      count(*) filter (where device_type in ('mobile', 'tablet'))::integer as mobile_pv
    from public.site_visit_events
    where visit_date between v_start and v_today
    group by visit_date
  ),
  merged as (
    select
      cal.d,
      coalesce(r.pv, s.pv, 0) as pv,
      coalesce(r.uv, s.uv, 0) as uv,
      coalesce(r.unique_ips, s.unique_ips, 0) as unique_ips,
      coalesce(r.authed_uv, s.authed_uv, 0) as authed_uv,
      coalesce(r.mobile_pv, s.mobile_pv, 0) as mobile_pv
    from cal
    left join raw_daily r on r.d = cal.d
    left join public.site_traffic_daily s on s.stat_date = cal.d
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d, 'YYYY-MM-DD'),
      'pv', pv,
      'uv', uv,
      'uniqueIps', unique_ips,
      'authedUv', authed_uv,
      'mobilePv', mobile_pv
    ) order by d asc), '[]'::jsonb),
    jsonb_build_object(
      'days', v_days,
      'pv', coalesce(sum(pv), 0),
      'uv', coalesce(sum(uv), 0),
      'uniqueIps', coalesce(sum(unique_ips), 0),
      'authedUv', coalesce(sum(authed_uv), 0),
      'mobilePv', coalesce(sum(mobile_pv), 0)
    )
  into v_series, v_totals_obj
  from merged;

  select jsonb_build_object(
    'date', to_char(v_today, 'YYYY-MM-DD'),
    'pv', coalesce(count(*), 0)::integer,
    'uv', coalesce(count(distinct visitor_hash), 0)::integer,
    'uniqueIps', coalesce(count(distinct ip_hash), 0)::integer,
    'authedUv', coalesce(count(distinct visitor_hash) filter (where is_authenticated), 0)::integer,
    'mobilePv', coalesce(count(*) filter (where device_type in ('mobile', 'tablet')), 0)::integer
  )
  into v_today_obj
  from public.site_visit_events
  where visit_date = v_today;

  with y_raw as (
    select
      count(*)::integer as pv,
      count(distinct visitor_hash)::integer as uv,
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

  select coalesce(jsonb_agg(jsonb_build_object('label', t.path, 'pv', t.pv, 'uv', t.uv) order by t.pv desc, t.path asc), '[]'::jsonb)
  into v_top_paths
  from (
    select path, count(*)::integer as pv, count(distinct visitor_hash)::integer as uv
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
      count(distinct visitor_hash)::integer as uv,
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
      count(distinct visitor_hash)::integer as uv,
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
      count(distinct visitor_hash)::integer as uv,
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
      v.region_name, v.city_name, v.path, v.referrer_host, v.utm_source, v.device_type,
      v.user_agent_family, v.is_authenticated, v.user_id,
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
    'retentionDays', 30,
    'today', v_today_obj,
    'yesterday', v_yesterday_obj,
    'totals', v_totals_obj,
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

revoke all on function public.get_admin_site_traffic(integer, integer) from public, anon, authenticated;
grant execute on function public.get_admin_site_traffic(integer, integer) to service_role;

-- ----------------------------------------------------------------------------
-- Broaden `get_admin_analytics` activeUsers to reflect all real student activity
-- ----------------------------------------------------------------------------
create or replace function public.get_admin_analytics(
  p_from timestamptz,
  p_to timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with
  active_jobs as materialized (
    select created_at, region, direction
    from public.jobs_v3
    where is_active = true
  ),
  range_activity as materialized (
    select user_id, 'resume'::text as activity_type
    from public.resumes
    where created_at >= p_from and created_at < p_to
    union all
    select user_id, 'application'::text as activity_type
    from public.applications
    where created_at >= p_from and created_at < p_to
    union all
    select user_id, 'ai_match'::text as activity_type
    from public.ai_matches
    where created_at >= p_from and created_at < p_to
  ),
  user_activity as materialized (
    select
      activity.user_id,
      count(*) filter (where activity.activity_type = 'resume')::bigint as resumes,
      count(*) filter (where activity.activity_type = 'application')::bigint as applications,
      count(*) filter (where activity.activity_type = 'ai_match')::bigint as ai_matches
    from range_activity activity
    where activity.user_id is not null
    group by activity.user_id
  ),
  broad_active_users as materialized (
    select distinct user_id
    from (
      select user_id from user_activity
      union all
      select user_id from public.ai_usage_events
      where user_id is not null and created_at >= p_from and created_at < p_to
      union all
      select user_id from public.interview_sessions
      where user_id is not null and coalesce(updated_at, created_at) >= p_from and created_at < p_to
      union all
      select user_id from public.resume_optimizations
      where user_id is not null and coalesce(updated_at, created_at) >= p_from and created_at < p_to
      union all
      select user_id from public.favorites
      where user_id is not null and created_at >= p_from and created_at < p_to
      union all
      select user_id from public.site_visit_events
      where user_id is not null and visited_at >= p_from and visited_at < p_to
      union all
      select user_id from public.student_activity_daily
      where last_seen_at >= p_from and first_seen_at < p_to
    ) t
    where user_id is not null
  ),
  trend_days as materialized (
    select day::date as day
    from generate_series(
      date_trunc('day', p_to at time zone 'UTC')::date - 6,
      date_trunc('day', p_to at time zone 'UTC')::date,
      interval '1 day'
    ) as day
  ),
  overview as materialized (
    select
      (select count(*)::bigint from public.profiles) as total_users,
      (select count(*)::bigint from public.profiles where created_at >= p_from and created_at < p_to) as recent_users,
      (select count(*)::bigint from public.resumes) as total_resumes,
      (select count(*)::bigint from public.resumes where created_at >= p_from and created_at < p_to) as recent_resumes,
      (select count(*)::bigint from active_jobs) as total_jobs,
      (select count(*)::bigint from active_jobs where created_at >= p_from and created_at < p_to) as recent_jobs,
      (select count(*)::bigint from public.applications) as total_applications,
      (select count(*)::bigint from public.applications where created_at >= p_from and created_at < p_to) as recent_applications,
      (select count(*)::bigint from public.ai_matches) as total_ai_matches,
      (select count(*)::bigint from public.ai_matches where created_at >= p_from and created_at < p_to) as recent_ai_matches,
      (select count(*)::bigint from broad_active_users) as active_users,
      (select count(*)::bigint from range_activity) as total_activity_events
  )
  select jsonb_build_object(
    'overview', (
      select jsonb_build_object(
        'totalUsers', total_users,
        'recentUsers', recent_users,
        'totalResumes', total_resumes,
        'recentResumes', recent_resumes,
        'totalJobs', total_jobs,
        'recentJobs', recent_jobs,
        'totalApplications', total_applications,
        'recentApplications', recent_applications,
        'totalAiMatches', total_ai_matches,
        'recentAiMatches', recent_ai_matches,
        'activeUsers', active_users,
        'totalActivityEvents', total_activity_events,
        'averageActivityPerActiveUser', case
          when active_users > 0 then round(total_activity_events::numeric / active_users, 1)
          else 0
        end
      )
      from overview
    ),
    'charts', jsonb_build_object(
      'jobsByRegion', coalesce((
        select jsonb_object_agg(grouped.region, grouped.count order by grouped.count desc, grouped.region)
        from (
          select coalesce(nullif(trim(region), ''), '未标注') as region, count(*)::bigint as count
          from active_jobs
          group by 1
          order by count(*) desc, region
          limit 12
        ) grouped
      ), '{}'::jsonb),
      'jobsByDirection', coalesce((
        select jsonb_object_agg(grouped.direction, grouped.count order by grouped.count desc, grouped.direction)
        from (
          select coalesce(nullif(trim(direction), ''), '未标注') as direction, count(*)::bigint as count
          from active_jobs
          group by 1
          order by count(*) desc, direction
          limit 12
        ) grouped
      ), '{}'::jsonb),
      'applicationsByStatus', (
        select jsonb_build_object(
          'pending', count(*) filter (where status = 'pending'),
          'filling', count(*) filter (where status = 'filling'),
          'submitted', count(*) filter (where status in ('submitted', 'interview')),
          'closed', count(*) filter (where status is null or status not in ('pending', 'filling', 'submitted', 'interview'))
        )
        from public.applications
        where created_at >= p_from and created_at < p_to
      ),
      'dailyStats', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'date', trend.day::text,
            'resumes', coalesce(resume_counts.count, 0),
            'applications', coalesce(application_counts.count, 0),
            'aiMatches', coalesce(ai_match_counts.count, 0)
          )
          order by trend.day
        )
        from trend_days trend
        left join lateral (
          select count(*)::bigint as count
          from public.resumes
          where created_at >= (trend.day::timestamp at time zone 'UTC')
            and created_at < ((trend.day + 1)::timestamp at time zone 'UTC')
            and created_at < p_to
        ) resume_counts on true
        left join lateral (
          select count(*)::bigint as count
          from public.applications
          where created_at >= (trend.day::timestamp at time zone 'UTC')
            and created_at < ((trend.day + 1)::timestamp at time zone 'UTC')
            and created_at < p_to
        ) application_counts on true
        left join lateral (
          select count(*)::bigint as count
          from public.ai_matches
          where created_at >= (trend.day::timestamp at time zone 'UTC')
            and created_at < ((trend.day + 1)::timestamp at time zone 'UTC')
            and created_at < p_to
        ) ai_match_counts on true
      ), '[]'::jsonb)
    ),
    'userActivity', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'userId', ranked.user_id,
          'userName', coalesce(nullif(profiles.display_name, ''), '未命名用户'),
          'resumes', ranked.resumes,
          'applications', ranked.applications,
          'aiMatches', ranked.ai_matches
        )
        order by (ranked.resumes + ranked.applications + ranked.ai_matches) desc, ranked.user_id
      )
      from (
        select *
        from user_activity
        order by (resumes + applications + ai_matches) desc, user_id
        limit 10
      ) ranked
      left join public.profiles on profiles.id = ranked.user_id
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_admin_analytics(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.get_admin_analytics(timestamptz, timestamptz) to service_role;

notify pgrst, 'reload schema';

commit;
