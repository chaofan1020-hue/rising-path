-- ============================================================================
-- scripts/ai-match-rollout-02-reindex-scope-indexes.sql
--
-- R-1b · 步骤 2：REINDEX 依赖 ai_match_region_scope 的表达式索引
--
-- 为什么要做（不是洁癖）：
--   表达式索引里存的是**建索引那一刻**的函数求值结果。0160 重写了
--   ai_match_region_scope 的函数体，PostgreSQL 不会因此把任何索引标为失效：
--   pg_index.indisvalid 仍是 t，计划照旧走 Index Cond，查询却按**旧** scope 值
--   取行。结果是 US 州码那约 7 万条在索引路径里「不存在」。索引内容与函数当前
--   输出是否一致，只能比对（scripts/ai-match-rollout-02-scope-index-drift.sql）。
--
-- 前置：先跑 drift probe。
--   * probe PASS  -> 索引已是 0160 之后建的/重建过，本步可以记为「N/A（已一致）」；
--   * probe FAIL  -> 必须跑本文件，然后再跑一次 probe，直到 PASS 才能进步骤 3；
--   * 无法承受 probe 的堆扫成本（生产约 11 s/档）-> 直接无条件跑本文件，
--     当作「不确定就重建」的保险。
--
-- 执行特性（重要）：
--   * 逐条 REINDEX INDEX CONCURRENTLY：不阻塞采集器的写入，只持
--     SHARE UPDATE EXCLUSIVE；代价是期间多一份索引，磁盘峰值 +652 MB（生产实测
--     五个索引合计），并且会扫两遍堆。
--   * CONCURRENTLY **不能**在事务块里：本文件不写 begin/commit，靠 psql 的
--     \gexec 逐条自动提交发送。整段丢进 `psql -1`/单个事务里会报
--     "REINDEX INDEX CONCURRENTLY cannot run inside a transaction block"。
--   * 失败会留下一个 indisvalid=false 的 `…_ccnew` 残索引（旧索引仍然有效，
--     线上不受影响）。本文件末尾会把它列出来；处置：
--       reindex index concurrently public.<原名>;      -- 重试
--       drop index concurrently if exists public.<原名>_ccnew;  -- 清残骸
--     绝不要 `create index if not exists` 了事：if not exists 看到一个同名
--     但 invalid 的索引会直接跳过，索引永远不生效。
--
-- 用法（生产）：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-02-reindex-scope-indexes.sql
-- ============================================================================

\set ON_ERROR_STOP on

\timing on
set statement_timeout = 0;

\echo '========================================================================'
\echo 'R-1b step 2 · before'
\echo '========================================================================'

select i.indexrelid::regclass as dependent_index,
       i.indisvalid,
       pg_size_pretty(pg_relation_size(i.indexrelid)) as size
from pg_index i
join pg_class t on t.oid = i.indrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
order by 1;

\echo '--- reindexing every dependent index, one statement at a time (CONCURRENTLY)'
-- 真正的重建：由目录生成每一条语句，psql 逐条执行（不在同一事务里）。
-- 这样依赖集合永远和库里的实际状态一致，不会漏掉某个 0157 时代建的索引。
select format('reindex index concurrently public.%I;', c.relname)
from pg_index i
join pg_class t on t.oid = i.indrelid
join pg_class c on c.oid = i.indexrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
order by c.relname
\gexec

-- 表达式列的统计信息也跟着重建，避免重建后第一批请求回退到 seq scan。
analyze public.jobs_v3;

\echo '========================================================================'
\echo 'R-1b step 2 · after (every row must be is_valid = t)'
\echo '========================================================================'

select i.indexrelid::regclass as dependent_index,
       i.indisvalid,
       pg_size_pretty(pg_relation_size(i.indexrelid)) as size
from pg_index i
join pg_class t on t.oid = i.indrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
order by 1;

\echo '--- leftovers from an interrupted CONCURRENTLY build (must be empty)'
select c.relname as invalid_or_ccnew_index,
       pg_size_pretty(pg_relation_size(c.oid)) as size
from pg_index i
join pg_class c on c.oid = i.indexrelid
join pg_class t on t.oid = i.indrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and (not i.indisvalid or c.relname like '%\_ccnew%')
order by 1;

\echo '--- now re-run scripts/ai-match-rollout-02-scope-index-drift.sql; it must PASS before step 3'
