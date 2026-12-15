-- ============================================================================
-- 0193 · ATS optimisation engine snapshot (A5-2)
--
-- Adds three nullable columns to `resume_optimizations` so a diagnosis can be
-- re-scored later on exactly the same scale instead of asking the model again:
--
--   jd_content      text   the JD text the optimisation targeted (provenance +
--                          lets a re-score rebuild the keyword list if needed)
--   diagnosis       jsonb  compact engine snapshot: curated jdKeywords, the
--                          uploaded file's format report, target, careerStage,
--                          before/after AtsScore and the verification flags
--   engine_version  text   "1.0" — which engine produced the snapshot
--
-- WHY nullable, no backfill: old rows have no snapshot and must stay valid. The
-- application detects `diagnosis is null` and falls back to the previous LLM
-- scoring path, unchanged. No column is renamed or dropped, no table is created,
-- no index is needed (these are read by primary key only).
--
-- Rollback: rollback_0193_ai_optimize_engine_snapshot.sql
-- ============================================================================

alter table public.resume_optimizations
  add column if not exists jd_content text,
  add column if not exists diagnosis jsonb,
  add column if not exists engine_version text;

comment on column public.resume_optimizations.jd_content is
  'JD text this optimisation was generated against (A5-2; null for pre-0193 rows)';
comment on column public.resume_optimizations.diagnosis is
  'Deterministic ATS engine snapshot: jdKeywords, format report, target, careerStage, before/after scores, verification flags';
comment on column public.resume_optimizations.engine_version is
  'ATS engine version that produced `diagnosis` (e.g. 1.0); null for pre-0193 rows';
