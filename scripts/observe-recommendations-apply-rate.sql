-- ============================================================================
-- R-5 · Recommendations rank-bucket apply-rate observability (read-only)
--
-- Joins cached recommendation runs in `public.ai_match_runs` (`kind = 'recommendations'`)
-- with `public.applications` over a 14-day attribution window after each run.
-- Zero new tables, zero DDL, read-only.
-- ============================================================================

with rec_impressions as (
  select
    r.id as run_id,
    r.user_id,
    r.created_at as run_created_at,
    u.job_id_text::integer as job_id,
    u.rank_pos::integer as rank_pos,
    case
      when u.rank_pos between 1 and 5 then 'rank_01_05'
      when u.rank_pos between 6 and 15 then 'rank_06_15'
      when u.rank_pos between 16 and 30 then 'rank_16_30'
      else 'rank_31_plus'
    end as rank_bucket
  from public.ai_match_runs r
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(r.job_ids) = 'array' then r.job_ids else '[]'::jsonb end
  ) with ordinality as u(job_id_text, rank_pos)
  where r.kind = 'recommendations'
    and r.created_at >= now() - interval '30 days'
    and u.job_id_text ~ '^\d+$'
),
attributed as (
  select
    i.rank_bucket,
    i.run_id,
    i.user_id,
    i.job_id,
    exists (
      select 1
      from public.applications a
      where a.user_id = i.user_id
        and a.job_id = i.job_id
        and a.created_at >= i.run_created_at
        and a.created_at <= i.run_created_at + interval '14 days'
    ) as applied
  from rec_impressions i
  where i.rank_pos <= 30
)
select
  rank_bucket,
  count(*) as total_impressions,
  count(distinct user_id) as distinct_users,
  count(*) filter (where applied) as applied_count,
  round(
    100.0 * count(*) filter (where applied) / nullif(count(*), 0),
    2
  ) as apply_rate_pct
from attributed
group by rank_bucket
order by rank_bucket;
