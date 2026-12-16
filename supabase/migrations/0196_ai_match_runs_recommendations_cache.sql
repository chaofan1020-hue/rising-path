-- ============================================================================
-- 0196 · Reuse ai_match_runs for R-2b recommendations 6h cache
--
-- Task: R-2b (MASTER-PLAN.md §4 Phase 3B).
-- Policy: Do NOT create a new table (MASTER-PLAN §4 prohibition); add nullable /
--         defaulted columns to public.ai_match_runs so both legacy match runs
--         and free v2 recommendations share one audit/cache table.
--
-- Rollback: supabase/migrations/rollback_0196_ai_match_runs_recommendations_cache.sql
-- ============================================================================

set statement_timeout = '60s';

begin;

do $$
begin
  if to_regclass('public.ai_match_runs') is null then
    raise exception '0196: public.ai_match_runs is missing — apply 0129 first';
  end if;
end;
$$;

alter table public.ai_match_runs
  add column if not exists kind text not null default 'legacy_match',
  add column if not exists cache_key text,
  add column if not exists result jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'ai_match_runs_kind_check'
      and conrelid = 'public.ai_match_runs'::regclass
  ) then
    alter table public.ai_match_runs
      add constraint ai_match_runs_kind_check
      check (kind in ('legacy_match', 'recommendations'));
  end if;
end;
$$;

create index if not exists ai_match_runs_rec_cache_idx
  on public.ai_match_runs (user_id, resume_id, kind, cache_key, created_at desc)
  where kind = 'recommendations';

comment on column public.ai_match_runs.kind is
  'Run type: legacy_match (POST /api/ai/match) or recommendations (GET /api/jobs/recommendations).';
comment on column public.ai_match_runs.cache_key is
  'Deterministic SHA-256 prefix over resumeId, profileVersion, segmentation signature, scoreVersion, and market scope.';
comment on column public.ai_match_runs.result is
  'Cached Top-30 ranked recommendation entries (job_id, rank, display_score, tier, reasons, gap) and summary metadata.';

notify pgrst, 'reload schema';

commit;
