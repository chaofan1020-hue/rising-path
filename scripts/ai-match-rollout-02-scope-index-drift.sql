-- ============================================================================
-- scripts/ai-match-rollout-02-scope-index-drift.sql
--
-- R-1b · 步骤 2 的**门槛探测**：判断依赖 ai_match_region_scope 的表达式索引
-- 是否还和当前函数体一致（即「0160 应用后有没有忘记 REINDEX」）。
--
-- 为什么需要这个文件（这是本手册相对 verify-ai-match-retrieval-v8-index.sql
-- 补上的唯一一道保护）：
--   表达式索引存的是**建索引时**的函数求值结果。0160 改了函数体，PostgreSQL
--   不会让任何索引失效——indisvalid 仍然是 t、计划里照旧走 Index Cond、§3/§7
--   的计划断言照旧 PASS，但索引里的 scope 值是旧的：查询会漏掉新分类出来的行
--   （US 州码那 ~7 万条），也会带上旧分类里才有、新分类已改判的行。
--   验证脚本 §1–§8 只检查对象存在、indisvalid、计划形状、函数体文本，
--   **没有任何一节比对索引内容与函数当前输出**，所以「跳过 REINDEX」不会被它抓到。
--   本文件就是那道缺失的检查。
--
-- 做法（只读）：
--   同一个 REPEATABLE READ 快照里，对每个 scope 值各取两个计数：
--     A) 强制走索引（enable_seqscan=off）：由**索引里存的** scope 值决定结果；
--     B) 强制全表（enable_indexscan/bitmap/indexonly=off）：由**函数当前求值**决定。
--   两个数不相等 => 索引内容过期 => 必须先 REINDEX 再上线。
--   用 REPEATABLE READ 是为了排除采集器并发写入造成的 ±1 噪声。
--
-- 只读保证：没有 temp table、没有 DDL、没有 DML；只有 SELECT 与 EXPLAIN，
-- set_config(..., is_local=true) 只改会话计划器开关，事务结束即失效。
-- 唯一副作用是读盘（每个 scope 一次索引扫 + 一次堆扫；生产上堆扫约 11 s/次，
-- 见手册「REINDEX 预估耗时」）。
--
-- 用法（生产，只读）：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-02-scope-index-drift.sql
--
-- 退出码：有漂移 -> raise exception -> 非零（ON_ERROR_STOP 下 psql 返回 3）。
-- 注意：本文件自带 begin/rollback，不要把它塞进别人的事务块。
-- ============================================================================

\set ON_ERROR_STOP on

\echo '========================================================================'
\echo 'R-1b step 2 · scope expression-index drift probe (read-only)'
\echo '========================================================================'

begin isolation level repeatable read;

set local statement_timeout = '600s';

do $$
declare
  -- 需要的 scope 值：us 是 0160 改动最大的一档（州码），canada 是次大的一档。
  -- 想扩到 uk / australia / singapore / hong_kong 就加进这个数组——
  -- 每加一个，生产上多花约 11 s 的堆扫。
  scope_keys text[] := array['us', 'canada'];
  scope_key text;
  plan_text text;
  index_rows bigint;
  heap_rows bigint;
  drift_rows bigint;
  drift_total bigint := 0;
  reports text := '';
begin
  -- 0) 前提：至少有一个依赖 scope 的表达式索引，否则本探测没有意义。
  if not exists (
    select 1
      from pg_index i
      join pg_class t on t.oid = i.indrelid
     where t.relnamespace = 'public'::regnamespace
       and t.relname in ('jobs', 'jobs_v3')
       and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
       and i.indisvalid
  ) then
    raise exception 'DRIFT PROBE: 没有可用的 ai_match_region_scope 表达式索引（可能还没建 0157/0189）。先确认索引存在。';
  end if;

  foreach scope_key in array scope_keys loop
    ------------------------------------------------------------------------
    -- A) 强制索引：结果由索引里存的 scope 值决定
    ------------------------------------------------------------------------
    perform set_config('enable_seqscan', 'off', true);
    perform set_config('enable_bitmapscan', 'off', true);
    perform set_config('enable_indexonlyscan', 'off', true);
    perform set_config('enable_indexscan', 'on', true);

    execute $q$
      explain (format json)
      select count(*)
        from public.jobs_v3 v
       where v.is_active
         and public.ai_match_region_scope(v.region::text) = $1
    $q$ into plan_text using scope_key;

    -- 计划必须真的把 scope 条件放进索引条件里：否则「索引计数」其实是
    -- 别的索引 + Filter，比对会假 PASS。
    if plan_text not like '%ai_match_region_scope%'
       or plan_text not like '%Index Cond%' then
      raise exception 'DRIFT PROBE [%]: 强制索引时 scope 条件没有进入 Index Cond（Plan: %）。检查索引是否还在、ANALYZE 是否跑过。', scope_key, plan_text;
    end if;
    if plan_text like '%"Node Type": "Seq Scan"%' then
      raise exception 'DRIFT PROBE [%]: enable_seqscan=off 仍然 Seq Scan，说明没有可用的 scope 表达式索引。Plan: %', scope_key, plan_text;
    end if;

    execute $q$
      select count(*)
        from public.jobs_v3 v
       where v.is_active
         and public.ai_match_region_scope(v.region::text) = $1
    $q$ into index_rows using scope_key;

    ------------------------------------------------------------------------
    -- B) 强制全表：结果由函数**当前**求值决定
    ------------------------------------------------------------------------
    perform set_config('enable_indexscan', 'off', true);
    perform set_config('enable_bitmapscan', 'off', true);
    perform set_config('enable_indexonlyscan', 'off', true);
    perform set_config('enable_seqscan', 'on', true);

    execute $q$
      explain (format json)
      select count(*)
        from public.jobs_v3 v
       where v.is_active
         and public.ai_match_region_scope(v.region::text) = $1
    $q$ into plan_text using scope_key;

    if plan_text like '%"Node Type": "Index Scan"%'
       or plan_text like '%"Node Type": "Index Only Scan"%'
       or plan_text like '%"Node Type": "Bitmap Index Scan"%' then
      raise exception 'DRIFT PROBE [%]: 强制全表时仍然走了索引，两个计数不可比。Plan: %', scope_key, plan_text;
    end if;

    execute $q$
      select count(*)
        from public.jobs_v3 v
       where v.is_active
         and public.ai_match_region_scope(v.region::text) = $1
    $q$ into heap_rows using scope_key;

    ------------------------------------------------------------------------
    -- C) 比对
    ------------------------------------------------------------------------
    drift_rows := abs(index_rows - heap_rows);
    drift_total := drift_total + drift_rows;

    raise notice 'DRIFT PROBE [%]: index_rows=% heap_rows=% drift=% %',
      scope_key, index_rows, heap_rows, drift_rows,
      case when drift_rows = 0 then '(consistent)' else '<-- INDEX IS STALE' end;

    reports := reports || format(E'\n  %s: index=%s heap=%s drift=%s',
                                 scope_key, index_rows, heap_rows, drift_rows);
  end loop;

  if drift_total > 0 then
    raise exception E'DRIFT PROBE FAILED — 表达式索引内容与 0160 之后的函数体不一致，跳过 REINDEX 会让 v8 静默返回错集合。\n先按 runbook 步骤 2 执行 REINDEX INDEX CONCURRENTLY，再重跑本探测。\n\n每档计数:%', reports;
  end if;

  raise notice 'DRIFT PROBE PASS: 每一档索引计数 == 函数当前求值计数，表达式索引与 0160 函数体一致（无需 REINDEX）。';
end;
$$;

rollback;

\echo '--- drift probe done (no writes were made)'
