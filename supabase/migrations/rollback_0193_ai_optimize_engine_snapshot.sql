-- ============================================================================
-- Rollback for 0193_ai_optimize_engine_snapshot.sql
--
-- Drops the three columns added by 0193. The application already handles their
-- absence (it retries without them and falls back to LLM scoring), so dropping
-- them returns the database to the exact pre-0193 shape without touching rows,
-- policies or grants.
--
-- Data loss: the stored engine snapshots are discarded. The optimisation
-- versions themselves (original / optimized / reviewed content, change_items,
-- score_comparison) are untouched.
-- ============================================================================

alter table public.resume_optimizations
  drop column if exists jd_content,
  drop column if exists diagnosis,
  drop column if exists engine_version;
