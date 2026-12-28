/**
 * CLI entrypoint for weekly automated direct-employer self-healing (Stage U8-4).
 *
 * Usage:
 *   pnpm exec tsx scripts/weekly-company-self-heal.ts --dry-run
 *   pnpm exec tsx scripts/weekly-company-self-heal.ts --apply [--logo-limit=120] [--profile-limit=150]
 */
import { config as loadDotenv } from 'dotenv';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { runWeeklyCompanySelfHeal } from '@/lib/company-self-heal';

loadDotenv({ path: process.env.ENV_FILE || process.env.DOTENV_CONFIG_PATH || '.env.local' });

function parseIntArg(flag: string): number | undefined {
  const hit = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (!hit) return undefined;
  const n = Number.parseInt(hit.split('=')[1] || '', 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const logoLimit = parseIntArg('--logo-limit');
  const profileLimit = parseIntArg('--profile-limit');
  const tierLimit = parseIntArg('--tier-limit');

  const result = await runWeeklyCompanySelfHeal(getSupabaseClient(), {
    apply,
    logoLimit,
    profileLimit,
    tierLimit,
  });

  console.log(JSON.stringify(result));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[weekly-company-self-heal] fatal:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
