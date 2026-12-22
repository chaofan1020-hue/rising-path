/**
 * T2 backfill: classify `direction_code`, `direction_origin`, `direction_confidence`
 * without the legacy `'Finance'` fallback (D1-2 / 2026-12-09).
 *
 * Defaults to a dry run that also works before 0182 is applied (falling back to
 * reading `id,title,direction,job_function,source_system` so you can verify the
 * before/after Finance share via the read-only proxy).
 *
 * `--write` calls `apply_direction(jsonb)` from 0182_direction_taxonomy.sql and
 * refuses loopback Supabase URLs. Pass `--update-legacy-direction` only after
 * taking the `jobs_direction_backup_YYYYMMDD` snapshot table.
 *
 *   tsx scripts/backfill-direction.ts --dry-run --limit=5000
 *   tsx scripts/backfill-direction.ts --write --limit=550000
 *   tsx scripts/backfill-direction.ts --write --redo --update-legacy-direction --limit=550000
 */
import { config as loadDotenv } from 'dotenv';

import {
  classifyDirection,
  type DirectionCode,
  type DirectionOrigin,
} from '@/lib/job-direction';
import { getSupabaseClient } from '@/storage/database/supabase-client';

loadDotenv({ path: process.env.DOTENV_CONFIG_PATH || '.env.local' });

const BATCH_SIZE = 1000;
const PAGE_SIZE = 2000;
const DEFAULT_DRY_RUN_LIMIT = 20_000;

interface CandidateRow {
  id: number;
  title: string | null;
  direction: string | null;
  job_function?: string | null;
  source_system?: string | null;
  direction_code?: string | null;
  direction_origin?: string | null;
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
    /direction_code.*does not exist|column .*direction_code/i.test(error?.message ?? '')
  );
}

function isLoopbackUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const write = hasFlag('write') && !hasFlag('dry-run');
  const redo = hasFlag('redo');
  const updateLegacyDirection = hasFlag('update-legacy-direction');
  const shardArg = argument('shard');
  let shardIdx = 0;
  let shardTotal = 1;
  if (shardArg) {
    const m = /^(\d+)\/(\d+)$/.exec(shardArg);
    if (!m) throw new Error(`无效 --shard 参数: ${shardArg}（示例 --shard=0/4）`);
    shardIdx = Number.parseInt(m[1], 10);
    shardTotal = Number.parseInt(m[2], 10);
    if (shardTotal < 1 || shardIdx < 0 || shardIdx >= shardTotal) {
      throw new Error(`无效 --shard 范围: ${shardArg}`);
    }
  }
  const minId = Number.parseInt(argument('min-id') ?? '', 10);
  const maxId = Number.parseInt(argument('max-id') ?? '', 10);
  const hasMinId = Number.isFinite(minId) && minId > 0;
  const hasMaxId = Number.isFinite(maxId) && maxId > 0;
  const parsedLimit = Number.parseInt(argument('limit') ?? '', 10);
  const maxRows = Number.isFinite(parsedLimit) && parsedLimit > 0
    ? parsedLimit
    : (write ? 0 : DEFAULT_DRY_RUN_LIMIT);
  const sampleLimit = Math.max(0, Number.parseInt(argument('sample') ?? '20', 10) || 20);

  if (write && isLoopbackUrl(process.env.SUPABASE_URL)) {
    throw new Error(
      '拒绝写入：SUPABASE_URL 指向本地只读代理。请先确保已应用 0182_direction_taxonomy.sql 并在可写环境运行。',
    );
  }

  const client = getSupabaseClient();
  let schemaReady = true;
  let lastId = hasMinId ? minId - 1 : 0;
  let scanned = 0;
  let classified = 0;
  let skipped = 0;
  let written = 0;

  const byCode: Partial<Record<DirectionCode, number>> = {};
  const byOrigin: Partial<Record<DirectionOrigin, number>> = {};
  const legacyByDirection: Record<string, number> = {};
  const ruleSamples: Array<{
    id: number;
    title: string | null;
    old_direction: string | null;
    direction_code: DirectionCode;
    direction_origin: DirectionOrigin;
    direction_confidence: number;
  }> = [];

  for (;;) {
    if (maxRows > 0 && scanned >= maxRows) break;
    const take = maxRows > 0 ? Math.min(PAGE_SIZE, maxRows - scanned) : PAGE_SIZE;
    const selectColumns = schemaReady
      ? 'id,title,direction,job_function,source_system,direction_code,direction_origin'
      : 'id,title,direction,job_function,source_system';

    let query = client
      .from('jobs_v3')
      .select(selectColumns)
      .eq('is_active', true)
      .in('display_status', ['listed', 'enriched'])
      .gt('id', lastId)
      .order('id', { ascending: true })
      .limit(take);
    if (hasMaxId) {
      query = query.lte('id', maxId);
    }
    const { data, error } = await query;

    if (error) {
      if (schemaReady && isMissingColumn(error)) {
        if (write) {
          throw new Error(
            'jobs_v3.direction_code 不存在：请先应用 supabase/migrations/0182_direction_taxonomy.sql。',
          );
        }
        schemaReady = false;
        continue;
      }
      throw new Error(`读取岗位失败：${error.message}`);
    }

    const rows = (data ?? []) as unknown as CandidateRow[];
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    scanned += rows.length;

    const updates: Array<{
      id: number;
      direction_code: DirectionCode;
      direction_origin: DirectionOrigin;
      direction_confidence: number;
      direction?: string;
    }> = [];

    for (const row of rows) {
      if (shardTotal > 1 && row.id % shardTotal !== shardIdx) {
        continue;
      }
      const legacy = (row.direction ?? '').trim() || 'empty';
      legacyByDirection[legacy] = (legacyByDirection[legacy] ?? 0) + 1;

      if (!redo && row.direction_code) {
        skipped += 1;
        continue;
      }

      const sourceSystem = (row.source_system ?? '').trim().toLowerCase();
      // Only trust pre-existing direction as explicit when it did not come
      // from the broken legacy Finance fallback on feed/ATS rows.
      const explicitDirection = sourceSystem === 'manual' ? row.direction : null;
      const result = classifyDirection({
        title: row.title,
        job_function: row.job_function,
        explicit_direction: explicitDirection,
      });

      byCode[result.directionCode] = (byCode[result.directionCode] ?? 0) + 1;
      byOrigin[result.directionOrigin] = (byOrigin[result.directionOrigin] ?? 0) + 1;
      classified += 1;

      const unchanged = row.direction_code === result.directionCode
        && row.direction_origin === result.directionOrigin
        && (!updateLegacyDirection || row.direction === result.direction);
      if (unchanged) {
        skipped += 1;
        continue;
      }

      if (result.directionOrigin === 'rule' && ruleSamples.length < sampleLimit) {
        ruleSamples.push({
          id: row.id,
          title: row.title,
          old_direction: row.direction,
          direction_code: result.directionCode,
          direction_origin: result.directionOrigin,
          direction_confidence: result.directionConfidence,
        });
      }

      updates.push({
        id: row.id,
        direction_code: result.directionCode,
        direction_origin: result.directionOrigin,
        direction_confidence: result.directionConfidence,
        ...(updateLegacyDirection ? { direction: result.direction } : {}),
      });
    }

    if (write && updates.length > 0) {
      for (let i = 0; i < updates.length; i += BATCH_SIZE) {
        const chunk = updates.slice(i, i + BATCH_SIZE);
        const { data: applied, error: applyError } = await client.rpc('apply_direction', {
          rows: chunk,
        });
        if (applyError) throw new Error(`apply_direction 失败：${applyError.message}`);
        written += typeof applied === 'number' ? applied : chunk.length;
      }
    }
    if (scanned % 25_000 === 0) {
      console.error(`[direction shard=${shardIdx}/${shardTotal}] scanned=${scanned} classified=${classified} written=${written}`);
    }
  }

  console.log(JSON.stringify({
    mode: write ? 'write' : 'dry-run',
    schema_ready: schemaReady,
    update_legacy_direction: updateLegacyDirection,
    scanned,
    classified,
    skipped,
    written,
    by_origin: byOrigin,
    by_code: byCode,
    legacy_direction_distribution: legacyByDirection,
    rule_samples: ruleSamples,
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
