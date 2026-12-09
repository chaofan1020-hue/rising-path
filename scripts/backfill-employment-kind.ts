/**
 * T1 backfill: fill `jobs_v3.employment_kind` from `job_taxonomy_mapping`.
 *
 * Defaults to a dry run. Pass `--write` to actually call the batched SQL
 * function from migration 0181; nothing is guessed in TypeScript — the database
 * mapping is authoritative, and unmapped spellings are logged by the function.
 *
 * MUST be run only after 0181_job_taxonomy.sql is applied. The local `.env.local`
 * points at the read-only production proxy, so `--write` will be refused there
 * (by the proxy) and must be run in an environment with write credentials.
 *
 *   pnpm exec tsx scripts/backfill-employment-kind.ts --dry-run
 *   pnpm exec tsx scripts/backfill-employment-kind.ts --write
 *   pnpm exec tsx scripts/backfill-employment-kind.ts --write --limit=1000
 */
import { config as loadDotenv } from 'dotenv';

import { jobTaxonomyKey, normalizeEmploymentKind } from '@/lib/job-employment-kind';
import { getSupabaseClient } from '@/storage/database/supabase-client';

loadDotenv({ path: process.env.DOTENV_CONFIG_PATH || '.env.local' });

const BATCH_SIZE = 500;
const DEFAULT_LIMIT = 0;

interface PendingRow {
  id: number;
  job_type: string | null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function argument(name: string): string | null {
  const prefix = `--${name}=`;
  const value = process.argv.find((item) => item.startsWith(prefix));
  return value ? value.slice(prefix.length).trim() || null : null;
}

function isMissingColumn(error: { code?: string; message?: string } | null): boolean {
  return Boolean(error) && (
    error?.code === '42703' ||
    error?.code === 'PGRST204' ||
    /employment_kind.*does not exist|column .*employment_kind/i.test(error?.message ?? '')
  );
}

async function main(): Promise<void> {
  const write = hasFlag('write') && !hasFlag('dry-run');
  const limit = Number.parseInt(argument('limit') ?? '', 10);
  const maxRows = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT;

  const client = getSupabaseClient();

  // GET (not HEAD): a HEAD 400 carries no body, so the PostgREST error code
  // would be lost and the "apply 0181 first" guard could not fire.
  const { count, error: countError } = await client
    .from('jobs_v3')
    .select('id', { count: 'exact' })
    .is('employment_kind', null)
    .limit(1);

  if (countError) {
    if (isMissingColumn(countError)) {
      throw new Error(
        'jobs_v3.employment_kind 不存在：先应用 supabase/migrations/0181_job_taxonomy.sql，再运行本脚本。',
      );
    }
    const detail = [countError.code, countError.message, countError.details, countError.hint]
      .filter(Boolean)
      .join(' | ');
    throw new Error(`统计待回填行失败：${detail || JSON.stringify(countError)}`);
  }

  const pending = count ?? 0;
  console.log(JSON.stringify({
    mode: write ? 'write' : 'dry-run',
    pending_rows: pending,
    batch_size: BATCH_SIZE,
    limit: maxRows || null,
  }, null, 2));

  const sampleLimit = Math.min(20, pending);
  if (sampleLimit > 0) {
    const { data: sample, error: sampleError } = await client
      .from('jobs_v3')
      .select('id,job_type')
      .is('employment_kind', null)
      .order('id', { ascending: true })
      .limit(sampleLimit);
    if (sampleError) throw new Error(`读取样本失败：${sampleError.message}`);

    const rows = (sample ?? []) as PendingRow[];
    const sampleView = rows.map((row) => ({
      id: row.id,
      job_type: row.job_type,
      raw_key: jobTaxonomyKey(row.job_type),
      ts_preview: normalizeEmploymentKind(row.job_type) ?? 'unmapped/ignored',
    }));
    console.log('sample (the SQL mapping, not this preview, is authoritative):');
    console.log(JSON.stringify(sampleView, null, 2));
  }

  if (!write) {
    console.log('dry run only. Re-run with --write in an environment with write credentials.');
    return;
  }

  let updatedTotal = 0;
  let batches = 0;
  for (;;) {
    if (maxRows > 0 && updatedTotal >= maxRows) break;

    const take = maxRows > 0 ? Math.min(BATCH_SIZE, maxRows - updatedTotal) : BATCH_SIZE;
    const { data, error } = await client
      .from('jobs_v3')
      .select('id,job_type')
      .is('employment_kind', null)
      .order('id', { ascending: true })
      .limit(take);
    if (error) throw new Error(`读取待回填行失败：${error.message}`);

    const rows = (data ?? []) as PendingRow[];
    if (rows.length === 0) break;

    const { data: updated, error: updateError } = await client.rpc('apply_employment_kind', {
      rows: rows.map((row) => ({ id: row.id, job_type: row.job_type })),
    });
    if (updateError) throw new Error(`apply_employment_kind 失败：${updateError.message}`);

    const updatedCount = typeof updated === 'number' ? updated : rows.length;
    updatedTotal += updatedCount;
    batches += 1;
    console.log(`batch ${batches}: requested ${rows.length}, updated ${updatedCount}, total ${updatedTotal}/${pending}`);
  }

  console.log(JSON.stringify({
    updated: updatedTotal,
    batches,
    remaining: Math.max(0, pending - updatedTotal),
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
