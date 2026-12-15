// `resume_optimizations` gained three nullable columns in migration 0193 (`jd_content`,
// `diagnosis`, `engine_version`). Several environments exist (local test stack, dev, production)
// and not all of them are migrated at the same moment, so every read and write that touches those
// columns has to survive a database that does not have them yet: detect the "column does not
// exist" error and retry without the new fields. Diagnostics stay correct either way — only the
// cheap engine re-score is unavailable until the migration lands.

export const ATS_ENGINE_COLUMNS = ['jd_content', 'diagnosis', 'engine_version'] as const;

export type AtsEngineColumn = typeof ATS_ENGINE_COLUMNS[number];

export function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof record.code === 'string' ? record.code : '';
  const text = `${typeof record.message === 'string' ? record.message : ''} ${typeof record.details === 'string' ? record.details : ''}`;
  if (code === '42703' || code === 'PGRST204') return true;
  return /column .* does not exist|could not find the .* column|schema cache/i.test(text);
}

export function stripEngineColumns<T extends Record<string, unknown>>(payload: T): Record<string, unknown> {
  const legacy: Record<string, unknown> = { ...payload };
  ATS_ENGINE_COLUMNS.forEach((column) => {
    delete legacy[column];
  });
  return legacy;
}

/** Column list for the engine-era read; falls back automatically when the migration is pending. */
export const OPTIMIZATION_ENGINE_SELECT = [
  'id', 'resume_id', 'job_id', 'resume_profile_version', 'target_company', 'target_position',
  'target_region', 'original_content', 'original_data', 'optimized_content', 'reviewed_content',
  'edited_content', 'change_items', 'score_comparison', 'original_score', 'optimized_score',
  'is_english', 'created_at', 'updated_at', 'jd_content', 'diagnosis', 'engine_version',
].join(', ');

export const OPTIMIZATION_LEGACY_SELECT = [
  'id', 'resume_id', 'job_id', 'resume_profile_version', 'target_company', 'target_position',
  'target_region', 'original_content', 'original_data', 'optimized_content', 'reviewed_content',
  'edited_content', 'change_items', 'score_comparison', 'original_score', 'optimized_score',
  'is_english', 'created_at', 'updated_at',
].join(', ');
