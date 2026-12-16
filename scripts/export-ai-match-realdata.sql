-- Production read-only sample export for local v7/v8 comparison (R-1b-local).
-- Only SELECT / COPY ... TO STDOUT. Never writes.
--
-- Shape: newest K rows per (market, direction). K is NOT uniform, because the
-- comparison needs two different things at once:
--   1. the *direction* windows: v8 at p_limit=1200 must be able to fill 1200
--      rows of the tested direction, so MKT / SDE (us) and Finance / Quant / Risk
--      (uk) need >= 1200 rows each; sg needs all 465 Data + 377 ML/AI;
--   2. the *all-direction* 1200 window that v7 uses: to reproduce production's
--      "newest 1200 US = Finance 667 / SDE 305 / MKT 21", every row of that
--      window must be present -> Finance >= 700 and the long tail >= 200 each.
-- Result: each market lands in the 3,000-5,000 row band:
--   us 1,300 MKT + 1,300 SDE + 700 Finance + 8 x 200 = 4,900
--   uk 1,300 x (Finance, Quant, Risk) + 8 x 125        = 4,900
--   sg 600 x 11 (= every Data 465 / ML-AI 377 included) = 3,140
--   cn 1,000 x 11 (cn has no scope; matched by region regex) = 3,416
--
-- Two-step shape on purpose: the window only touches cheap columns (id / region /
-- direction / created_at), then the chosen ids are joined back for
-- description/requirements. Selecting `left(description, 2000)` before the window
-- makes PostgreSQL read TOAST for all 567k active rows and blows the 60 s
-- statement_timeout (measured; jobs_v3 TOAST is ~11 GB).
copy (
  with base as materialized (
    select j.id,
           j.direction,
           j.created_at,
           case
             when public.ai_match_region_scope(j.region::text) = 'us'        then 'us'
             when public.ai_match_region_scope(j.region::text) = 'uk'        then 'uk'
             when public.ai_match_region_scope(j.region::text) = 'singapore' then 'sg'
             when j.region ~* '(china|shanghai|beijing|shenzhen|hangzhou|guangzhou|中国|上海|北京|深圳|杭州|广州)'
                                                                             then 'cn'
           end as market
      from public.jobs_v3 j
     where j.is_active
       and j.is_closed is not true
       and j.display_status in ('listed', 'enriched')
  ),
  ranked as materialized (
    select b.id,
           b.market,
           b.direction,
           b.created_at,
           case
             when b.market = 'us' and b.direction = 'MKT'     then 1300
             when b.market = 'us' and b.direction = 'SDE'     then 1300
             when b.market = 'us' and b.direction = 'Finance' then 700
             when b.market = 'us'                             then 200
             when b.market = 'uk' and b.direction in ('Finance', 'Quant', 'Risk') then 1300
             when b.market = 'uk'                             then 125
             when b.market = 'sg'                             then 600
             else 1000
           end as per_direction_cap,
           row_number() over (
             partition by b.market, coalesce(b.direction, '<null>')
             order by b.created_at desc, b.id desc
           ) as rn
      from base b
     where b.market is not null
  ),
  picked as materialized (
    select id, market, direction, created_at
      from ranked
     where rn <= per_direction_cap
  )
  select p.market,
         j.id,
         j.title,
         j.company,
         j.region,
         j.direction,
         j.audience,
         j.job_type,
         j.experience_min_years,
         left(coalesce(j.description, ''), 2000) as description,
         left(coalesce(j.requirements, ''), 2000) as requirements,
         j.is_closed,
         j.display_status,
         j.is_active,
         j.created_at
    from picked p
    join public.jobs_v3 j on j.id = p.id
   order by p.market, p.direction, p.created_at desc
) to stdout with (format csv, header true);
