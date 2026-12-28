/**
 * CLI entrypoint for daily automated takedown reconciliation (Stage U8-4).
 *
 * Usage:
 *   pnpm exec tsx scripts/daily-takedown-reconcile.ts --dry-run
 *   pnpm exec tsx scripts/daily-takedown-reconcile.ts --apply [--stale-days=3] [--max-jobs=200000]
 */
import { config as loadDotenv } from 'dotenv';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { runDailyTakedownReconcile } from '@/lib/job-takedown-reconciler';

loadDotenv({ path: process.env.ENV_FILE || process.env.DOTENV_CONFIG_PATH || '.env.local' });

function parseIntArg(flag: string): number | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (!hit) return undefined;
  const n = Number.parseInt(hit.split('=')[1] || '', 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const force = process.argv.includes('--force');
  const staleDays = parseIntArg('--stale-days');
  const maxJobs = parseIntArg('--max-jobs');
  const batchSize = parseIntArg('--batch-size');

  const result = await runDailyTakedownReconcile(getSupabaseClient(), {
    apply,
    force,
    staleDays,
    maxJobs,
    batchSize,
  });

  console.log(JSON.stringify(result));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[daily-takedown-reconcile] fatal:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
