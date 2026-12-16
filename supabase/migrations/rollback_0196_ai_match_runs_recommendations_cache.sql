-- Rollback for 0196_ai_match_runs_recommendations_cache.sql
set statement_timeout = '60s';

begin;

drop index if exists public.ai_match_runs_rec_cache_idx;

alter table public.ai_match_runs
  drop constraint if exists ai_match_runs_kind_check;

alter table public.ai_match_runs
  drop column if exists result,
  drop column if exists cache_key,
  drop column if exists kind;

notify pgrst, 'reload schema';

commit;
