-- ============================================================================
-- scripts/ai-match-rollout-06-compare-v7-v8.sql
--
-- R-1b · 步骤 6：只读对比验收（v7 vs v8），记录耗时与方向内行数
--
-- 用法（0189+0192 应用之后）：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-06-compare-v7-v8.sql
--
-- 只读：全部是 SELECT；没有 temp 表、没有 DDL/DML。
--
-- 看什么：
--   * v8 的 rows_in_direction 必须等于 rows_returned（池子只由 recency 决定，
--     不能混进别的方向）——脚本会断言；
--   * v7 的同口径数字是「对照物」：本地 14,856 行副本上 MKT/us/240 时
--     v7 = 240 行 / 其中 21 行 MKT，v8 = 240 / 240。生产上 v7 的 in_direction
--     会更低，这是 R-0.5 §8 P0-3 的验收差；
--   * 耗时：生产数据量远大于本地副本（711k vs 14.8k），v8 应该仍在个位数 ms。
--     阈值 50 ms：一旦超过，先停下看 EXPLAIN（步骤 6 的失败处置），
--     不要带着计划退化上线。
--
-- 为什么用 clock_timestamp() 而不是 psql \timing：\timing 把客户端往返也算进去，
-- 通过 SSH + docker exec 时噪声大；这里只量函数本体。
-- ============================================================================

\set ON_ERROR_STOP on

\echo '========================================================================'
\echo 'R-1b step 6 · v7 vs v8 read-only acceptance'
\echo '========================================================================'

set statement_timeout = '120s';

do $$
declare
  v8_oid oid := to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)');
  v7_oid oid := to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)');
  t0 timestamptz;
  rows_n bigint;
  in_dir bigint;
  ms numeric;
  mkt_terms text[] := array['marketing', 'brand', 'demand generation'];
  sde_terms text[] := array['software engineer', 'new grad'];
  worst_ms numeric := 0;
begin
  if v8_oid is null then
    raise exception 'step 6: search_ai_match_candidates_v8 不存在——先完成步骤 3/4。';
  end if;
  if v7_oid is null then
    raise exception 'step 6: search_ai_match_candidates_v7 不存在——回滚路径缺失，不要继续验收。';
  end if;

  raise notice '--- baseline: v7 (当前线上路径，仅作对照)';
  t0 := clock_timestamp();
  select count(*), count(*) filter (where direction = 'MKT')
    into rows_n, in_dir
    from public.search_ai_match_candidates_v7(mkt_terms, array['MKT'], array['us'], 240);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  raise notice 'v7  MKT/us/240   : rows=% in_direction=%  % ms', rows_n, in_dir, ms;

  raise notice '--- v8: per-direction window must not leak other directions';
  t0 := clock_timestamp();
  select count(*), count(*) filter (where direction = 'MKT')
    into rows_n, in_dir
    from public.search_ai_match_candidates_v8(mkt_terms, array['MKT'], array['us'], 240);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  worst_ms := greatest(worst_ms, ms);
  if rows_n <> in_dir then
    raise exception 'step 6 FAIL: v8 MKT/us/240 返回 % 行，其中只有 % 行是 MKT —— 方向窗口又漏了别的方向。', rows_n, in_dir;
  end if;
  raise notice 'v8  MKT/us/240   : rows=% in_direction=%  % ms', rows_n, in_dir, ms;

  t0 := clock_timestamp();
  select count(*), count(*) filter (where direction = 'MKT')
    into rows_n, in_dir
    from public.search_ai_match_candidates_v8(mkt_terms, array['MKT'], array['us'], 1200);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  worst_ms := greatest(worst_ms, ms);
  if rows_n <> in_dir then
    raise exception 'step 6 FAIL: v8 MKT/us/1200 返回 % 行，其中只有 % 行是 MKT。', rows_n, in_dir;
  end if;
  raise notice 'v8  MKT/us/1200  : rows=% in_direction=%  % ms', rows_n, in_dir, ms;

  t0 := clock_timestamp();
  select count(*), count(*) filter (where direction = 'SDE')
    into rows_n, in_dir
    from public.search_ai_match_candidates_v8(sde_terms, array['SDE'], array['us'], 240);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  worst_ms := greatest(worst_ms, ms);
  if rows_n <> in_dir then
    raise exception 'step 6 FAIL: v8 SDE/us/240 返回 % 行，其中只有 % 行是 SDE。', rows_n, in_dir;
  end if;
  raise notice 'v8  SDE/us/240   : rows=% in_direction=%  % ms', rows_n, in_dir, ms;

  t0 := clock_timestamp();
  select count(*), count(*) filter (where direction = 'SDE')
    into rows_n, in_dir
    from public.search_ai_match_candidates_v8(sde_terms, array['SDE'], array['us'], 1200);
  ms := round(extract(epoch from clock_timestamp() - t0) * 1000, 2);
  worst_ms := greatest(worst_ms, ms);
  if rows_n <> in_dir then
    raise exception 'step 6 FAIL: v8 SDE/us/1200 返回 % 行，其中只有 % 行是 SDE。', rows_n, in_dir;
  end if;
  raise notice 'v8  SDE/us/1200  : rows=% in_direction=%  % ms', rows_n, in_dir, ms;

  if worst_ms > 50 then
    raise warning 'step 6: 最慢一次 v8 用时 % ms（阈值 50 ms）。不要继续上线：先看 scripts/verify-ai-match-retrieval-v8-index.sql §7/§8 的计划，确认 scope+direction 落在 Index Cond 且没有 Sort。', worst_ms;
  else
    raise notice 'step 6 PASS: v8 方向纯度 4/4，最慢 % ms（阈值 50 ms）。', worst_ms;
  end if;
end;
$$;

\echo '--- record the timings above in the change ticket (v8-240 / v8-1200 / v8-SDE, plus direction purity)'
