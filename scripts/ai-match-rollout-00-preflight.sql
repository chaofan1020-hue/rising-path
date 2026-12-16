-- ============================================================================
-- scripts/ai-match-rollout-00-preflight.sql
--
-- R-1b / 0189+0192 上线手册 · 步骤 0：预检（全部只读）
--
-- 用法（生产，只读）：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-00-preflight.sql
--
-- 用法（本地）：
--   psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f scripts/ai-match-rollout-00-preflight.sql
--
-- 行为：
--   1) 先打印一张「检查项 / 期望 / 实际 / 是否通过」的表（人读）；
--   2) 再在 DO 块里重算同一批断言，任一条不满足 -> raise exception，脚本非零退出。
--      所以 ON_ERROR_STOP 下「有人看到表格但没看最后一行」也不会误继续。
--
-- 这里断言的都是「上线前必须为真」的**对象状态**，不依赖具体行数：
--   jobs_v3 行数和账本行数只**记录**（作为事后证明零写入的基线），不断言，
--   因为采集器一直在写，写死数字等于把手册做成定时炸弹。
--
-- 任何一条 FAIL：中止，不要继续步骤 1。
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '120s';

\echo '========================================================================'
\echo 'R-1b step 0 · preflight (read-only)'
\echo '========================================================================'

-- ---------------------------------------------------------------------------
-- 1. 期望 / 实际 对照表
-- ---------------------------------------------------------------------------
select c.seq,
       c.check_name,
       c.expected,
       c.actual,
       (c.actual is not distinct from c.expected) as ok
from (
  select 1 as seq, 'jobs_v3 存在' as check_name, 'true' as expected,
         (to_regclass('public.jobs_v3') is not null)::text as actual
  union all
  select 2, 'ai_match_region_scope(text) 存在', 'true',
         (to_regprocedure('public.ai_match_region_scope(text)') is not null)::text
  union all
  select 3, 'ai_match_region_scope 仍是 0160 的 md5',
         '17326fdc0bce089d41a3fe20d8f847b6',
         md5(pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure))
  union all
  select 4, '0160 标记 ak|ct|dc 仍在函数体里（position > 0）',
         'true',
         (position('ak|ct|dc' in lower(pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure))) > 0)::text
  union all
  select 5, 'ai_match_region_scope 是 IMMUTABLE（表达式索引前提）', 'i',
         (select p.provolatile::text from pg_proc p
           where p.oid = 'public.ai_match_region_scope(text)'::regprocedure)
  union all
  select 6, 'search_ai_match_candidates_v7 存在（回滚兜底 / 线上仍在用）', 'true',
         (to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is not null)::text
  union all
  select 7, 'search_ai_match_candidates_v8 尚不存在', 'true',
         (to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null)::text
  union all
  select 8, 'jobs_v3_active_market_direction_idx 尚不存在', 'true',
         (to_regclass('public.jobs_v3_active_market_direction_idx') is null)::text
  union all
  select 9, 'jobs_v3_active_direction_created_idx 尚不存在', 'true',
         (to_regclass('public.jobs_v3_active_direction_created_idx') is null)::text
  union all
  select 10, '账本里没有 0189_ai_match* 记录', '0',
         (select count(*)::text from public.liorvix_migration_history
           where migration_key like '0189_ai_match%')
  union all
  select 11, '账本里没有 0192_ai_match* 记录', '0',
         (select count(*)::text from public.liorvix_migration_history
           where migration_key like '0192_ai_match%')
  union all
  select 12, '依赖 scope 的表达式索引全部 indisvalid', '0',
         (select count(*)::text
            from pg_index i
            join pg_class t on t.oid = i.indrelid
           where t.relnamespace = 'public'::regnamespace
             and t.relname in ('jobs', 'jobs_v3')
             and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
             and not i.indisvalid)
) c
order by c.seq;

-- ---------------------------------------------------------------------------
-- 2. 基线快照（记录，不断言；事后用它证明「零写入」）
-- ---------------------------------------------------------------------------
\echo '--- baseline (record these numbers; do NOT assert them)'
select 'jobs_v3_rows' as metric, count(*)::text as value from public.jobs_v3
union all
select 'jobs_v3_active_open',
       count(*) filter (where is_active and is_closed is not true
                          and display_status in ('listed', 'enriched'))::text
  from public.jobs_v3
union all
select 'ledger_rows', count(*)::text from public.liorvix_migration_history
union all
select 'ledger_max_key',
       coalesce((select max(migration_key) from public.liorvix_migration_history), '(empty)')
union all
select 'ledger_has_0160',
       (select count(*)::text from public.liorvix_migration_history
         where migration_key like '0160%');

\echo '--- indexes that depend on ai_match_region_scope (freshness is checked in step 2)'
select i.indexrelid::regclass as dependent_index,
       i.indisvalid,
       pg_size_pretty(pg_relation_size(i.indexrelid)) as size
from pg_index i
join pg_class t on t.oid = i.indrelid
where t.relnamespace = 'public'::regnamespace
  and t.relname in ('jobs', 'jobs_v3')
  and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
order by 1;

-- ---------------------------------------------------------------------------
-- 3. 硬断言：与上面同一批条件，任一不满足即中止
-- ---------------------------------------------------------------------------
do $$
declare
  failures text;
  scope_def text;
begin
  scope_def := pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure);

  select string_agg(reason, '; ' order by reason) into failures from (
    select 'jobs_v3 missing' as reason
     where to_regclass('public.jobs_v3') is null
    union all
    select 'ai_match_region_scope(text) missing'
     where to_regprocedure('public.ai_match_region_scope(text)') is null
    union all
    select 'ai_match_region_scope body changed (md5 <> 17326fdc0bce089d41a3fe20d8f847b6)'
     where md5(scope_def) <> '17326fdc0bce089d41a3fe20d8f847b6'
    union all
    select 'ai_match_region_scope lost the 0160 state-code branch (no ak|ct|dc)'
     where position('ak|ct|dc' in lower(scope_def)) = 0
    union all
    select 'ai_match_region_scope is no longer IMMUTABLE'
     where (select p.provolatile from pg_proc p
             where p.oid = 'public.ai_match_region_scope(text)'::regprocedure) is distinct from 'i'
    union all
    select 'search_ai_match_candidates_v7 missing (rollback path would be gone)'
     where to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null
    union all
    select 'search_ai_match_candidates_v8 already exists (partial earlier apply?)'
     where to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is not null
    union all
    select 'jobs_v3_active_market_direction_idx already exists (partial earlier apply?)'
     where to_regclass('public.jobs_v3_active_market_direction_idx') is not null
    union all
    select 'jobs_v3_active_direction_created_idx already exists (partial earlier apply?)'
     where to_regclass('public.jobs_v3_active_direction_created_idx') is not null
    union all
    select 'ledger already has an 0189_ai_match* key'
     where exists (select 1 from public.liorvix_migration_history
                    where migration_key like '0189_ai_match%')
    union all
    select 'ledger already has an 0192_ai_match* key'
     where exists (select 1 from public.liorvix_migration_history
                    where migration_key like '0192_ai_match%')
    union all
    select 'a dependent expression index is invalid (interrupted CONCURRENTLY build)'
     where exists (
       select 1 from pg_index i join pg_class t on t.oid = i.indrelid
        where t.relnamespace = 'public'::regnamespace
          and t.relname in ('jobs', 'jobs_v3')
          and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
          and not i.indisvalid)
  ) f;

  if failures is not null then
    raise exception 'PREFLIGHT FAILED — 不要继续: %', failures;
  end if;

  raise notice 'PREFLIGHT PASS: 0160 函数体未变、v8 与 0189 索引均不存在、账本干净、依赖索引全部 valid。可以进入步骤 1。';
end;
$$;

\echo '--- preflight done'
