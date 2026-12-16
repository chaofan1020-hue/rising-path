-- ============================================================================
-- scripts/ai-match-rollout-01-backfill-0160-ledger.sql
--
-- R-1b · 步骤 1：给 0160 补账本记录（函数体已在生产，账本没记）
--
-- 背景（已实测，2026-12-14）：
--   生产 0160 的函数体**已经应用**——ai_match_region_scope(text) oid 4708184、
--   4,865 字节、position('ak|ct|dc') = 1092、md5 = 17326fdc…，与仓库 0160 逐字一致；
--   但 liorvix_migration_history 里 0160% 记录 0 条（当初是手工 psql 应用的）。
--
-- 本文件**只补账本记录，不重执行函数体**：
--   * 不用 `psql -f 0160_…sql`——那会 create or replace 函数体（内容相同，
--     但会连带改 job_region_matches_target，且没有任何必要）；
--   * 不重建索引——索引重建是步骤 2 的事，且有独立的探测门槛。
--
-- 幂等：on conflict do nothing，重复执行安全。
--
-- 团队规范若规定「账本只由迁移工具写」（pnpm db:migrate:admin / migrate-supabase.ts），
-- 则跳过本步，改为人工登记（同一句 insert 由 DBA 执行），并在变更单里写明原因。
-- 注意：如果不补这条记录，将来任何人跑 0160 的迁移工具路径都会认为它「未应用」，
-- 可能重放——这正是要补记录的原因。
--
-- 用法：
--   sudo -n docker exec -i liorvix-supabase-db \
--     psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
--     -f - < scripts/ai-match-rollout-01-backfill-0160-ledger.sql
-- ============================================================================

\set ON_ERROR_STOP on
set statement_timeout = '60s';

\echo '--- before'
select count(*) as has_0160
from public.liorvix_migration_history
where migration_key = '0160_job_region_scope_state_codes.sql';

-- 前置：函数体必须真的是 0160 版，否则「补记录」会把账本写成谎言。
do $$
declare
  scope_def text;
begin
  if to_regprocedure('public.ai_match_region_scope(text)') is null then
    raise exception '0160 ledger backfill: ai_match_region_scope(text) missing — 这不是「函数体已在、只差账本」的状态，中止。';
  end if;

  scope_def := pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure);

  if position('ak|ct|dc' in lower(scope_def)) = 0 then
    raise exception '0160 ledger backfill: 函数体看起来是 0160 之前的版本（无 ak|ct|dc）。先把 0160 真正应用/回填，再来补账本。';
  end if;

  if md5(scope_def) <> '17326fdc0bce089d41a3fe20d8f847b6' then
    raise warning '0160 ledger backfill: 函数体含 0160 的状态码分支，但 md5 与仓库 0160 不一致（实际 %）。如果这是有意修改，请先更新仓库的 0160 与本手册里的 md5 常量，再补账本。', md5(scope_def);
  end if;

  raise notice '0160 ledger backfill: 函数体校验通过（md5=%）', md5(scope_def);
end;
$$;

insert into public.liorvix_migration_history (migration_key)
values ('0160_job_region_scope_state_codes.sql')
on conflict (migration_key) do nothing;

\echo '--- after (expect has_0160 = 1)'
select count(*) as has_0160
from public.liorvix_migration_history
where migration_key = '0160_job_region_scope_state_codes.sql';

select migration_key, applied_at
from public.liorvix_migration_history
where migration_key = '0160_job_region_scope_state_codes.sql';
