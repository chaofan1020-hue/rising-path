-- ============================================================================
-- Verify 0195 (mainland-China scope for AI-match retrieval v8_light)
--
-- READ-ONLY. Run against local `liorvix-dev` (DB 55434) after applying 0195:
--   psql -h 127.0.0.1 -p 55434 -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--        -f scripts/verify-ai-match-region-scope-cn.sql
--
-- Asserts:
--   §1 helper is immutable, CN -> china, every other market delegates to the
--      unchanged ai_match_region_scope(); old classifier still returns NULL for CN;
--   §2 the two new expression indexes exist, are valid, and reference the v2 helper;
--   §3 v8_light uses the v2 helper; 'china' returns CN PM rows only (no non-CN);
--      'us' does not leak CN rows; mixed scopes include China without duplicates;
--   §4 top-30 ordering is preserved (lexical_score desc, created_at desc, id desc);
--   §5 the A1/B1 scope predicates use the new indexes at a selective limit.
-- ============================================================================

\pset pager off
\timing off

-- ---------------------------------------------------------------------------
-- §1. Helper + classifier contract
-- ---------------------------------------------------------------------------
\echo '== §1 helper and scope matrix'
do $$
declare
  v8_def text;
begin
  if to_regprocedure('public.ai_match_region_scope_v2(text,text)') is null then
    raise exception '§1 FAIL: ai_match_region_scope_v2(text,text) is missing';
  end if;
  if (select p.provolatile from pg_proc p where p.oid = 'public.ai_match_region_scope_v2(text,text)'::regprocedure) <> 'i' then
    raise exception '§1 FAIL: ai_match_region_scope_v2 is not IMMUTABLE';
  end if;

  if public.ai_match_region_scope_v2('Shanghai, China', 'CN') <> 'china' then
    raise exception '§1 FAIL: CN row did not map to china';
  end if;
  if public.ai_match_region_scope_v2('', 'CN') <> 'china' then
    raise exception '§1 FAIL: country_code=CN must map to china even without region text';
  end if;
  if public.ai_match_region_scope_v2('Singapore', 'SG') is distinct from public.ai_match_region_scope('Singapore') then
    raise exception '§1 FAIL: non-CN row did not delegate to ai_match_region_scope';
  end if;
  if public.ai_match_region_scope_v2('London, United Kingdom', 'GB') is distinct from public.ai_match_region_scope('London, United Kingdom') then
    raise exception '§1 FAIL: UK row did not delegate to ai_match_region_scope';
  end if;
  if public.ai_match_region_scope_v2('New York, NY, United States', 'US') <> 'us' then
    raise exception '§1 FAIL: US row did not resolve to us';
  end if;
  -- The legacy six-market classifier must stay NULL for mainland China.
  if public.ai_match_region_scope('Shanghai, China') is not null then
    raise exception '§1 FAIL: legacy ai_match_region_scope changed its China contract';
  end if;

  v8_def := lower(pg_get_functiondef('public.search_ai_match_candidates_v8_light(text[],text[],text[],integer)'::regprocedure));
  if position('ai_match_region_scope_v2' in v8_def) = 0 then
    raise exception '§1 FAIL: v8_light does not call ai_match_region_scope_v2';
  end if;
  if position('ai_match_region_scope(' in replace(v8_def, 'ai_match_region_scope_v2(', '')) > 0 then
    raise exception '§1 FAIL: v8_light still calls the legacy scope classifier';
  end if;
  raise notice '§1 PASS: helper matrix + v8_light predicate';
end;
$$;

-- ---------------------------------------------------------------------------
-- §2. New expression indexes
-- ---------------------------------------------------------------------------
\echo '== §2 v2 expression indexes'
do $$
declare
  idx regclass;
  def text;
begin
  foreach idx in array array[
    'public.jobs_v3_active_market_created_v2_idx'::regclass,
    'public.jobs_v3_active_market_direction_v2_idx'::regclass
  ] loop
    if idx is null then
      raise exception '§2 FAIL: missing index';
    end if;
    select indexdef into def from pg_indexes where schemaname = 'public' and indexname = idx::text;
    if def is null then
      raise exception '§2 FAIL: missing index %', idx;
    end if;
    if position('ai_match_region_scope_v2' in def) = 0 then
      raise exception '§2 FAIL: % does not use the v2 helper: %', idx, def;
    end if;
    if not (select i.indisvalid from pg_index i where i.indexrelid = idx) then
      raise exception '§2 FAIL: % is invalid', idx;
    end if;
    raise notice '§2 PASS: %', def;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- §3. CN exclusion / inclusion matrix
-- ---------------------------------------------------------------------------
\echo '== §3 scope row matrix'
do $$
declare
  cn_pm integer;
  bad integer;
  us_cn integer;
  mixed_cn integer;
  dup integer;
  pure_cn integer;
begin
  select count(*) into cn_pm
  from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china']::text[], 6000);
  if cn_pm = 0 then
    raise exception '§3 FAIL: china scope returned 0 PM rows (local dev DB must contain CN PM postings)';
  end if;

  select count(*) into bad
  from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china']::text[], 6000) l
  join public.jobs_v3 v on v.id = l.id
  where v.country_code is distinct from 'CN';
  if bad > 0 then
    raise exception '§3 FAIL: china scope returned % non-CN rows', bad;
  end if;

  select count(*) into us_cn
  from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['us']::text[], 6000) l
  join public.jobs_v3 v on v.id = l.id
  where v.country_code = 'CN';
  if us_cn > 0 then
    raise exception '§3 FAIL: us scope leaked % CN rows', us_cn;
  end if;

  select count(*) into mixed_cn
  from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china','us']::text[], 6000) l
  join public.jobs_v3 v on v.id = l.id
  where v.country_code = 'CN';
  if mixed_cn = 0 then
    raise exception '§3 FAIL: mixed china+us scope returned no CN rows';
  end if;

  select count(*) into dup
  from (
    select id from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china','us']::text[], 6000)
    group by id having count(*) > 1
  ) d;
  if dup > 0 then
    raise exception '§3 FAIL: mixed scope returned % duplicate ids', dup;
  end if;

  -- A pure CN scope result must equal the set of CN PM rows the function picks;
  -- here we just assert at least one row and that all are active/displayable.
  select count(*) into pure_cn
  from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china']::text[], 6000) l
  join public.jobs_v3 v on v.id = l.id
  where v.is_active is not true or v.display_status not in ('listed', 'enriched');
  if pure_cn > 0 then
    raise exception '§3 FAIL: china scope returned % inactive/non-listed rows', pure_cn;
  end if;
  raise notice '§3 PASS: china PM=% mixed_cn=%', cn_pm, mixed_cn;
end;
$$;

-- ---------------------------------------------------------------------------
-- §4. Ordering contract of the china result
-- ---------------------------------------------------------------------------
\echo '== §4 ordering'
do $$
declare
  bad integer;
begin
  with result as (
    select row_number() over () as rn, id, lexical_score, created_at
    from public.search_ai_match_candidates_v8_light(array[]::text[], array['PM']::text[], array['china']::text[], 30)
  ),
  ordered as (
    select rn, id,
           (lexical_score, created_at, id) as key
    from result
  )
  select count(*) into bad
  from ordered a
  join ordered b on b.rn = a.rn + 1
  where a.key < b.key;
  if bad > 0 then
    raise exception '§4 FAIL: china result is not ordered by lexical_score desc, created_at desc, id desc';
  end if;
  raise notice '§4 PASS: top-30 ordering';
end;
$$;

-- ---------------------------------------------------------------------------
-- §5. A1 / B1 use the v2 expression indexes (selective limit)
-- ---------------------------------------------------------------------------
\echo '== §5 plans (A1 no-direction, B1 direction+scope)'
do $$
declare
  plan_line text;
  seen_created boolean := false;
  seen_direction boolean := false;
begin
  for plan_line in execute $plan$
    explain (costs off)
    select v.id, v.created_at
      from public.jobs_v3 v
     where v.is_active = true
       and v.is_closed is not true
       and v.display_status in ('listed', 'enriched')
       and public.ai_match_region_scope_v2(v.region::text, v.country_code::text) = 'china'
     order by v.created_at desc, v.id desc
     limit 30
  $plan$ loop
    if position('jobs_v3_active_market_created_v2_idx' in plan_line) > 0 then seen_created := true; end if;
  end loop;

  for plan_line in execute $plan$
    explain (costs off)
    select v.id, v.created_at
      from public.jobs_v3 v
     where v.is_active = true
       and v.is_closed is not true
       and v.display_status in ('listed', 'enriched')
       and v.direction = 'PM'
       and public.ai_match_region_scope_v2(v.region::text, v.country_code::text) = 'china'
     order by v.created_at desc, v.id desc
     limit 30
  $plan$ loop
    if position('jobs_v3_active_market_direction_v2_idx' in plan_line) > 0 then seen_direction := true; end if;
  end loop;

  if not seen_created then
    raise exception '§5 FAIL: A1 did not use jobs_v3_active_market_created_v2_idx';
  end if;
  if not seen_direction then
    raise exception '§5 FAIL: B1 did not use jobs_v3_active_market_direction_v2_idx';
  end if;
  raise notice '§5 PASS: both v2 indexes used';
end;
$$;
