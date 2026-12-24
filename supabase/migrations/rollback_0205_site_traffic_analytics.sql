begin;

-- Rollback for 0205_site_traffic_analytics.sql
drop function if exists public.get_admin_site_traffic(integer, integer);
drop function if exists public.prune_expired_site_visits(integer);
drop function if exists public.rollup_site_traffic_daily(date);
drop table if exists public.site_ip_geo_cache;
drop table if exists public.site_visit_events;
drop table if exists public.site_traffic_daily;

commit;
