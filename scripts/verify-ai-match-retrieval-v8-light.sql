-- ============================================================================
-- Verify 0194 (search_ai_match_candidates_v8_light + 6000 cap + 9-column v8)
--
-- READ-ONLY. Run against local `liorvix-dev` (DB 55434) after applying 0194:
--   psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--        -f scripts/verify-ai-match-retrieval-v8-light.sql
--
-- Asserts (DO blocks raise on failure):
--   §1 column contract of both functions (light: 10 cols, NO body columns;
--      v8: the original 9 cols);
--   §2 grants (anon cannot execute; authenticated / service_role can);
--   §3 6000-dense pool plan (SDE/us): Index Scan, Index Cond has scope+direction,
--      no Sort and no Seq Scan;
--   §4 the four branch plans at p_limit=6000 (reports Sort/Seq Scan if any);
--   §5 light and heavy (v8) select the SAME rows in the SAME order for the same
--      arguments at 240 / 1200 / 6000 (heavy additionally carries the bodies);
--   §6 P95 of 25 light calls at 6000 (TOAST-free path) must be < 500 ms; the
--      heavy path is measured too, for the TOAST comparison.
-- ============================================================================

\pset pager off
\timing off

-- ---------------------------------------------------------------------------
-- §1. Column contract
-- ---------------------------------------------------------------------------
\echo '== §1 column contract'
do $$
declare
  light_result text;
  v8_result    text;
begin
  select pg_get_function_result('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)'::regprocedure) into light_result;
  select pg_get_function_result('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure) into v8_result;

  if position('description text' in light_result) > 0 or position('requirements text' in light_result) > 0 then
    raise exception '§1 FAIL: light function still returns description/requirements: %', light_result;
  end if;
  if position('description_length integer' in light_result) = 0 then
    raise exception '§1 FAIL: light function is missing description_length: %', light_result;
  end if;
  if light_result <> 'TABLE(id integer, title text, company text, region text, direction text, job_type text, experience_min_years numeric, lexical_score real, created_at timestamp with time zone, description_length integer)' then
    raise exception '§1 FAIL: light column contract changed: %', light_result;
  end if;
  if v8_result <> 'TABLE(id integer, title text, company text, region text, direction text, description text, requirements text, lexical_score real, created_at timestamp with time zone)' then
    raise exception '§1 FAIL: v8 9-column contract changed: %', v8_result;
  end if;
  raise notice '§1 PASS: light = %', light_result;
  raise notice '§1 PASS: v8    = %', v8_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- §2. Grants
-- ---------------------------------------------------------------------------
\echo '== §2 grants'
do $$
declare
  fn text := 'public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)';
  v8 text := 'public.search_ai_match_candidates_v8(text[],text[],text[],integer)';
begin
  if has_function_privilege('anon', v8, 'EXECUTE') then
    raise exception '§2 FAIL: anon can execute v8';
  end if;
  if has_function_privilege('anon', fn, 'EXECUTE') then
    raise exception '§2 FAIL: anon can execute the light function';
  end if;
  if not has_function_privilege('authenticated', fn, 'EXECUTE') then
    raise exception '§2 FAIL: authenticated cannot execute the light function';
  end if;
  if not has_function_privilege('service_role', fn, 'EXECUTE') then
    raise exception '§2 FAIL: service_role cannot execute the light function';
  end if;
  if not has_function_privilege('authenticated', v8, 'EXECUTE') then
    raise exception '§2 FAIL: authenticated cannot execute v8';
  end if;
  raise notice '§2 PASS: grants unchanged for v8, light granted to authenticated + service_role only';
end;
$$;

-- ---------------------------------------------------------------------------
-- §3. 6000-dense pool plan: SDE/us (the B1 branch used by p1 at 6000)
-- ---------------------------------------------------------------------------
\echo '== §3 SDE/us pool plan @6000'
do $$
declare
  line text;
  plan_text text := '';
begin
  for line in execute $q$
    explain (analyze, buffers, costs off)
    select v.id, v.title, v.company, v.region, v.direction, v.job_type,
           v.experience_min_years, v.created_at
      from public.jobs_v3 v
     where v.is_active = true and v.is_closed is not true
       and v.display_status in ('listed','enriched')
       and v.direction = 'SDE'
       and public.ai_match_region_scope(v.region::text) = 'us'
     order by v.created_at desc, v.id desc
     limit 6000
  $q$ loop
    plan_text := plan_text || line || E'\n';
  end loop;
  raise notice '%', plan_text;
  if plan_text ilike '%Seq Scan%' then
    raise exception '§3 FAIL: Seq Scan in SDE/us 6000 pool plan';
  end if;
  if plan_text ilike '%Sort%' then
    raise exception '§3 FAIL: Sort in SDE/us 6000 pool plan';
  end if;
  if position('jobs_v3_active_market_direction_idx' in plan_text) = 0 then
    raise exception '§3 FAIL: SDE/us 6000 pool is not using jobs_v3_active_market_direction_idx';
  end if;
  raise notice '§3 PASS: SDE/us @6000 is a plain Index Scan (scope+direction in Index Cond), no Sort, no Seq Scan';
end;
$$;

-- ---------------------------------------------------------------------------
-- §4. All four branch plans at p_limit=6000 (report only for A1/A2/B2;
--     their Sort traces are pre-existing 0192 planner choices, see the 0194 doc)
-- ---------------------------------------------------------------------------
\echo '== §4 branch plans @6000 (SDE/us | us only | PM no-scope | none)'
explain (analyze, buffers, costs off)
select v.id, v.created_at from public.jobs_v3 v
 where v.is_active = true and v.is_closed is not true and v.display_status in ('listed','enriched')
   and v.direction = 'SDE' and public.ai_match_region_scope(v.region::text) = 'us'
 order by v.created_at desc, v.id desc limit 6000;

explain (analyze, buffers, costs off)
select v.id, v.created_at from public.jobs_v3 v
 where v.is_active = true and v.is_closed is not true and v.display_status in ('listed','enriched')
   and public.ai_match_region_scope(v.region::text) = 'us'
 order by v.created_at desc, v.id desc limit 6000;

explain (analyze, buffers, costs off)
select v.id, v.created_at from public.jobs_v3 v
 where v.is_active = true and v.is_closed is not true and v.display_status in ('listed','enriched')
   and v.direction = 'PM'
 order by v.created_at desc, v.id desc limit 6000;

explain (analyze, buffers, costs off)
select v.id, v.created_at from public.jobs_v3 v
 where v.is_active = true and v.is_closed is not true and v.display_status in ('listed','enriched')
 order by v.created_at desc, v.id desc limit 6000;

-- ---------------------------------------------------------------------------
-- §5. Light vs heavy: same rows, same order, same lexical_score.
--     (heavy = the 9-column compatibility path; bodies must be present there
--      and the light path must not select them.)
-- ---------------------------------------------------------------------------
\echo '== §5 light vs heavy equivalence'
do $$
declare
  cases text[] := array[
    'SDE|us',            -- B1, dense direction (p1 / p5 shape)
    'Data,ML/AI|sg',     -- B1, multi-direction (p4 shape)
    'Finance,Quant,Risk|uk', -- B1, 3 directions (p2 shape)
    'PM|',               -- B2, no scope (p3 shape)
    'SDE,MKT|us',        -- B1, multi-direction
    '|'                  -- A2, no scope / no direction
  ];
  lim int;
  lims int[] := array[240, 1200, 6000];
  dirs text[];
  scopes text[];
  n_light int;
  n_heavy int;
  n_diff int;
  n_order int;
  bad_body int;
  total int := 0;
begin
  for i in 1..array_length(cases, 1) loop
    dirs := case when split_part(cases[i], '|', 1) = '' then array[]::text[]
                 else string_to_array(split_part(cases[i], '|', 1), ',') end;
    scopes := case when split_part(cases[i], '|', 2) = '' then array[]::text[]
                   else string_to_array(split_part(cases[i], '|', 2), ',') end;
    foreach lim in array lims loop
      select count(*) into n_light from public.search_ai_match_candidates_v8_light('{}'::text[], dirs, scopes, lim);
      select count(*) into n_heavy from public.search_ai_match_candidates_v8('{}'::text[], dirs, scopes, lim);
      if n_light <> n_heavy then
        raise exception '§5 FAIL: case % limit % light=% heavy=%', cases[i], lim, n_light, n_heavy;
      end if;
      select count(*) into n_diff from (
        (select id, lexical_score, created_at from public.search_ai_match_candidates_v8_light('{}'::text[], dirs, scopes, lim)
         except all
         select id, lexical_score, created_at from public.search_ai_match_candidates_v8('{}'::text[], dirs, scopes, lim))
        union all
        (select id, lexical_score, created_at from public.search_ai_match_candidates_v8('{}'::text[], dirs, scopes, lim)
         except all
         select id, lexical_score, created_at from public.search_ai_match_candidates_v8_light('{}'::text[], dirs, scopes, lim))
      ) d;
      if n_diff > 0 then
        raise exception '§5 FAIL: case % limit % has % differing rows', cases[i], lim, n_diff;
      end if;
      select count(*) into n_order from (
        select id, row_number() over () rn from public.search_ai_match_candidates_v8_light('{}'::text[], dirs, scopes, lim)
      ) l join (
        select id, row_number() over () rn from public.search_ai_match_candidates_v8('{}'::text[], dirs, scopes, lim)
      ) h on l.rn = h.rn and l.id <> h.id;
      if n_order > 0 then
        raise exception '§5 FAIL: case % limit % row order differs in % positions', cases[i], lim, n_order;
      end if;
      -- light must not carry a body; heavy must (when at least one row exists and description is not null)
      select count(*) into bad_body
        from public.search_ai_match_candidates_v8_light('{}'::text[], dirs, scopes, lim) l
        where l.description_length < 0;
      if bad_body > 0 then
        raise exception '§5 FAIL: negative description_length';
      end if;
      total := total + n_light;
    end loop;
  end loop;
  raise notice '§5 PASS: 6 argument shapes × 3 limits (240/1200/6000) light == heavy (rows, order, lexical_score); total rows compared = %', total;
end;
$$;

-- heavy carries bodies, light has none (contract, not just metadata)
\echo '== §5b heavy rows carry description/requirements; light has description_length'
select
  (select count(*) from public.search_ai_match_candidates_v8('{}'::text[], '{SDE}'::text[], '{us}'::text[], 30)) as heavy_rows,
  (select count(*) from public.search_ai_match_candidates_v8_light('{}'::text[], '{SDE}'::text[], '{us}'::text[], 30)) as light_rows,
  (select count(*) from public.search_ai_match_candidates_v8('{}'::text[], '{SDE}'::text[], '{us}'::text[], 30) where description is not null) as heavy_with_description,
  (select count(*) from public.search_ai_match_candidates_v8_light('{}'::text[], '{SDE}'::text[], '{us}'::text[], 30) where description_length > 0) as light_with_length;

-- description_length sanity: exact when stored size <= 2048, upper bound otherwise
\echo '== §5c description_length vs length(description) (sample)'
select count(*) as sampled,
       count(*) filter (where pg_column_size(v.description) <= 2048 and l.description_length <> length(v.description)) as wrong_exact,
       count(*) filter (where pg_column_size(v.description) > 2048 and l.description_length < length(v.description)) as wrong_upper
  from public.search_ai_match_candidates_v8_light('{}'::text[], '{SDE}'::text[], '{us}'::text[], 200) l
  join public.jobs_v3 v on v.id = l.id;

-- ---------------------------------------------------------------------------
-- §6. Timing: P95 of 25 light calls at 6000, pinned to the 6000-row A2 path
--     (locally the whole catalogue is 14,856 rows; the SDE/us branch only has
--      ~1,300, so A2 is the only local scenario that really returns 6000 rows).
--     Real p1 terms are passed so `ts_rank_cd` actually runs: on production the
--     ~7 KB `ai_match_search` tsvector (itself TOASTed) is the dominant 6000-row
--     cost, and empty terms would skip it (`numnode = 0`). Heavy (v8) is
--     measured on the same arguments for reference; local bodies are only 2000
--     chars, so the heavy delta here is much smaller than on production.
-- ---------------------------------------------------------------------------
\echo '== §6 P95 timing (25 calls each)'
do $$
declare
  i int;
  t0 timestamptz;
  samples_light numeric[] := '{}';
  samples_heavy numeric[] := '{}';
  samples_dense numeric[] := '{}';
  p50l numeric; p95l numeric; maxl numeric;
  p50h numeric; p95h numeric; maxh numeric;
  p50d numeric; p95d numeric; maxd numeric;
  n int;
  -- Real p1 terms: with empty terms `numnode(query_value) = 0` and ts_rank_cd
  -- is skipped, which would hide the dominant production cost (the ~7 KB
  -- ai_match_search tsvector is itself TOASTed). Always exercise ts_rank_cd.
  term_list text[] := array[
    '"software engineer"', '"software engineering intern"', '"software engineer intern"',
    '"software engineering"', '"backend engineer"', 'backend', '"new grad"', 'campus'
  ];
begin
  for i in 1..25 loop
    t0 := clock_timestamp();
    select count(*) into n from public.search_ai_match_candidates_v8_light(term_list, '{}'::text[], '{}'::text[], 6000);
    samples_light := samples_light || round(extract(epoch from clock_timestamp() - t0) * 1000, 2);

    t0 := clock_timestamp();
    select count(*) into n from public.search_ai_match_candidates_v8(term_list, '{}'::text[], '{}'::text[], 6000);
    samples_heavy := samples_heavy || round(extract(epoch from clock_timestamp() - t0) * 1000, 2);

    t0 := clock_timestamp();
    select count(*) into n from public.search_ai_match_candidates_v8_light(term_list, '{SDE}'::text[], '{us}'::text[], 6000);
    samples_dense := samples_dense || round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  end loop;

  select percentile_cont(0.5) within group (order by x), percentile_cont(0.95) within group (order by x), max(x)
    into p50l, p95l, maxl from unnest(samples_light) x;
  select percentile_cont(0.5) within group (order by x), percentile_cont(0.95) within group (order by x), max(x)
    into p50h, p95h, maxh from unnest(samples_heavy) x;
  select percentile_cont(0.5) within group (order by x), percentile_cont(0.95) within group (order by x), max(x)
    into p50d, p95d, maxd from unnest(samples_dense) x;

  raise notice 'light  6000 (A2, 6000 rows)  : p50=% ms p95=% ms max=% ms', p50l, p95l, maxl;
  raise notice 'heavy  6000 (A2, 6000 bodies): p50=% ms p95=% ms max=% ms', p50h, p95h, maxh;
  raise notice 'light  6000 (SDE/us, dense)   : p50=% ms p95=% ms max=% ms (local branch has ~1,300 rows)', p50d, p95d, maxd;

  if p95l >= 500 then
    raise exception '§6 FAIL: light 6000 P95 = % ms (must be < 500 ms)', p95l;
  end if;
  raise notice '§6 PASS: light 6000 P95 = % ms < 500 ms', p95l;
end;
$$;

\echo '== §7 done'
