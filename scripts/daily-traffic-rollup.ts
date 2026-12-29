import fs from 'node:fs';
import path from 'node:path';
import { getSupabaseClient } from '@/storage/database/supabase-client';

function parseArgs() {
  const argv = process.argv.slice(2);
  let retainDays = 180;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    if (arg.startsWith('--retain-days=')) {
      const n = Number(arg.slice('--retain-days='.length));
      if (Number.isInteger(n) && n >= 30 && n <= 730) retainDays = n;
    }
  }
  return { retainDays, dryRun };
}

function getShanghaiDate(offsetDays = 0): string {
  const ms = Date.now() + 8 * 3600_000 + offsetDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function writeStatusFile(payload: Record<string, unknown>) {
  const dir = process.env.LIORVIX_OPS_STATE_DIR || '/var/lib/liorvix-ops';
  try {
    if (!fs.existsSync(dir)) return;
    const file = path.join(dir, 'traffic-rollup-status.json');
    fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  } catch (err) {
    console.warn('[TrafficRollup] status file write skipped:', err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  const { retainDays, dryRun } = parseArgs();
  const startedAt = new Date().toISOString();
  const today = getShanghaiDate(0);
  const yesterday = getShanghaiDate(-1);
  const client = getSupabaseClient();

  console.log(`[TrafficRollup] start retainDays=${retainDays} dryRun=${dryRun} today=${today} yesterday=${yesterday}`);

  if (dryRun) {
    const cutoff = getShanghaiDate(-retainDays);
    const [evRes, sessRes, dailyRes, hourlyRes] = await Promise.all([
      client.from('site_visit_events').select('id', { count: 'exact', head: true }).lt('visit_date', cutoff),
      client.from('site_sessions').select('session_id', { count: 'exact', head: true }).lt('started_date', cutoff),
      client.from('site_traffic_daily').select('stat_date', { count: 'exact', head: true }),
      client.from('site_traffic_hourly').select('stat_date', { count: 'exact', head: true }),
    ]);
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          cutoff,
          expiredVisitEvents: evRes.count ?? 0,
          expiredSessions: sessRes.count ?? 0,
          dailyRollupRows: dailyRes.count ?? 0,
          hourlyRollupRows: hourlyRes.count ?? 0,
        },
        null,
        2,
      ),
    );
    return;
  }

  const { data: pruned, error } = await client.rpc('prune_expired_site_visits', {
    p_retain_days: retainDays,
  });
  if (error) {
    const failed = {
      ok: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      retainDays,
      error: error.message,
    };
    writeStatusFile(failed);
    throw new Error(`prune_expired_site_visits failed: ${error.message}`);
  }

  const [dailyRes, hourlyRes, localHourlyRes] = await Promise.all([
    client.from('site_traffic_daily').select('stat_date', { count: 'exact', head: true }),
    client.from('site_traffic_hourly').select('stat_date', { count: 'exact', head: true }),
    client.from('site_traffic_local_hourly').select('stat_date', { count: 'exact', head: true }),
  ]);

  const result = {
    ok: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    today,
    yesterday,
    retainDays,
    prunedRawRows: Number(pruned ?? 0),
    dailyRollupRows: dailyRes.count ?? 0,
    hourlyRollupRows: hourlyRes.count ?? 0,
    localHourlyRollupRows: localHourlyRes.count ?? 0,
  };
  writeStatusFile(result);
  console.log('[TrafficRollup] done:', JSON.stringify(result));
}

main().catch((err) => {
  console.error('[TrafficRollup] fatal:', err);
  process.exit(1);
});
