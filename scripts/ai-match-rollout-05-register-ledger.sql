-- ============================================================================
-- scripts/ai-match-rollout-05-register-ledger.sql
--
-- R-1b · 步骤 5 之后（或步骤 4 之后）：把 0189 / 0192 登记进迁移账本
--
-- 为什么需要单独一步：
--   0189 与 0192 都含 `create index concurrently`（不能进事务块）和显式
--   begin/commit，所以生产上用 psql 直接跑（可审阅、可逐步确认）是最稳的路径。
--   但 psql 不会替你写 liorvix_migration_history —— 只有
--   scripts/migrate-supabase.ts（pnpm db:migrate:admin --only=...）会在执行完一个
--   文件后 insert 一条 migration_key。
--   不补这一步的后果：账本说「没应用」，任何一次基于账本的迁移执行都会把
--   0189/0192 再跑一遍；而且 rollback 时也无从判断该删哪条记录。
--
-- 前置断言（对象必须真的到位，否则宁可不记账）：
--   * v8 函数存在；
--   * 0189 两条索引存在且 indisvalid；
--   * 0192 的 OR 守卫已消失（函数体文本 position = 0）。
--
-- 幂等：on conflict (migration_key) do nothing。
--
-- 用法：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-05-register-ledger.sql
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '60s';

\echo '--- before'
select migration_key
from public.liorvix_migration_history
where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%'
order by 1;

do $$
declare
  failures text;
  body text;
begin
  body := regexp_replace(
    lower(pg_get_functiondef('public.search_ai_match_candidates_v8(text[],text[],text[],integer)'::regprocedure)),
    '--[^\n]*', '', 'g');

  select string_agg(reason, '; ' order by reason) into failures from (
    select 'search_ai_match_candidates_v8 missing (step 3/4 not applied)' as reason
     where to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is null
    union all
    select 'jobs_v3_active_market_direction_idx missing (0189 section 2 not applied)'
     where to_regclass('public.jobs_v3_active_market_direction_idx') is null
    union all
    select 'jobs_v3_active_direction_created_idx missing (0189 section 2 not applied)'
     where to_regclass('public.jobs_v3_active_direction_created_idx') is null
    union all
    select 'a 0189 index is invalid (interrupted CONCURRENTLY build)'
     where exists (
       select 1 from pg_index i
        where i.indexrelid in ('public.jobs_v3_active_market_direction_idx'::regclass,
                               'public.jobs_v3_active_direction_created_idx'::regclass)
          and not i.indisvalid)
    union all
    select 'the 0192 OR guard is still in the body (step 4 not applied)'
     where position('is null or public.ai_match_region_scope' in body) > 0
  ) f;

  if failures is not null then
    raise exception 'LEDGER REGISTER: 对象状态不满足登记条件 — %', failures;
  end if;

  raise notice 'LEDGER REGISTER: v8 存在、两条索引 valid、OR 守卫已消失，可以登记。';
end;
$$;

insert into public.liorvix_migration_history (migration_key) values
  ('0189_ai_match_retrieval_v8.sql'),
  ('0192_ai_match_retrieval_v8_scope_index_fix.sql')
on conflict (migration_key) do nothing;

\echo '--- after (expect 2 rows)'
select migration_key, applied_at
from public.liorvix_migration_history
where migration_key like '0189_ai_match%' or migration_key like '0192_ai_match%'
order by 1;
