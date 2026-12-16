-- ============================================================================
-- scripts/ai-match-rollout-07-rollback-check.sql
--
-- R-1b · 步骤 7：完整回滚之后的核对（只读）
--
-- 回滚顺序（runbook 步骤 7）：
--   1) rollback_0192_ai_match_retrieval_v8_scope_index_fix.sql   -- 恢复 0189 body
--   2) rollback_0189_ai_match_retrieval_v8.sql                   -- drop v8 + 两条索引
--   3) 删掉账本记录（本文件会在没删时报错，并给出语句）
--   4) 本文件核对
--
-- 为什么要删账本记录：两个 rollback 文件都**不动** liorvix_migration_history。
-- 如果账本里留着 0189/0192 的 key，`pnpm db:migrate:admin`（scripts/migrate-supabase.ts）
-- 会用 `select migration_key ... where migration_key = any(files)` 认为它们「已应用」，
-- 于是永远跳过——数据库回到旧状态，账本却说新状态已上线。这是回滚里最容易漏的一步。
--
-- 用法：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-07-rollback-check.sql
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '60s';

\echo '========================================================================'
\echo 'R-1b step 7 · post-rollback check (read-only)'
\echo '========================================================================'

select c.seq, c.check_name, c.expected, c.actual,
       (c.actual is not distinct from c.expected) as ok
from (
  select 1 as seq, 'search_ai_match_candidates_v8 已删除' as check_name, 'true' as expected,
         (to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null)::text as actual
  union all
  select 2, 'jobs_v3_active_market_direction_idx 已删除', 'true',
         (to_regclass('public.jobs_v3_active_market_direction_idx') is null)::text
  union all
  select 3, 'jobs_v3_active_direction_created_idx 已删除', 'true',
         (to_regclass('public.jobs_v3_active_direction_created_idx') is null)::text
  union all
  select 4, 'search_ai_match_candidates_v7 仍在（线上路径）', 'true',
         (to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is not null)::text
  union all
  select 5, '账本里没有 0189_ai_match* / 0192_ai_match* 记录', '0',
         (select count(*)::text from public.liorvix_migration_history
           where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%')
  union all
  select 6, '依赖 scope 的表达式索引全部 indisvalid', '0',
         (select count(*)::text
            from pg_index i
            join pg_class t on t.oid = i.indrelid
           where t.relnamespace = 'public'::regnamespace
             and t.relname in ('jobs', 'jobs_v3')
             and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
             and not i.indisvalid)
) c
order by c.seq;

do $$
declare
  failures text;
begin
  select string_agg(reason, '; ' order by reason) into failures from (
    select 'v8 仍然存在' as reason
     where to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is not null
    union all
    select 'jobs_v3_active_market_direction_idx 仍然存在'
     where to_regclass('public.jobs_v3_active_market_direction_idx') is not null
    union all
    select 'jobs_v3_active_direction_created_idx 仍然存在'
     where to_regclass('public.jobs_v3_active_direction_created_idx') is not null
    union all
    select 'v7 不见了——线上路径没了，先恢复 0167/0139'
     where to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is null
    union all
    select '账本记录还在：delete from public.liorvix_migration_history where migration_key like ''0189_ai_match%'' or migration_key like ''0192_ai_match%'';'
     where exists (select 1 from public.liorvix_migration_history
                    where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%')
    union all
    select '有 dependent 表达式索引 indisvalid=false（CONCURRENTLY 残骸）'
     where exists (
       select 1 from pg_index i join pg_class t on t.oid = i.indrelid
        where t.relnamespace = 'public'::regnamespace
          and t.relname in ('jobs', 'jobs_v3')
          and pg_get_indexdef(i.indexrelid) ilike '%ai_match_region_scope%'
          and not i.indisvalid)
  ) f;

  if failures is not null then
    raise exception 'ROLLBACK CHECK FAILED: %', failures;
  end if;

  raise notice 'ROLLBACK CHECK PASS: v8 与两条索引已删除、v7 仍在、账本干净、依赖索引全部 valid。剩余动作：确认 src/app/api/ai/match/route.ts 仍在调用 v7（本卡未切 v8）。';
end;
$$;

\echo '--- post-rollback check done'
