import { expireStaleCreditHolds } from '@/lib/credits';
import { settleIdleInterviewSessions } from '@/lib/interview-billing';
import { getSupabaseClient } from '@/storage/database/supabase-client';

const MAINTENANCE_INTERVAL_MS = 5 * 60_000;
const TRAFFIC_PRUNE_INTERVAL_MS = 60 * 60_000;

let workerStarted = false;
let workerRunning = false;
let lastTrafficPruneAt = 0;

async function runTrafficPruneIfDue(): Promise<number> {
  const now = Date.now();
  if (now - lastTrafficPruneAt < TRAFFIC_PRUNE_INTERVAL_MS) return 0;
  lastTrafficPruneAt = now;
  try {
    const { data, error } = await getSupabaseClient().rpc('prune_expired_site_visits', {
      p_retain_days: 30,
    });
    if (error) {
      if (!error.message.includes('Could not find the function')) {
        console.error('[TrafficMaintenance] prune failed:', error.message);
      }
      return 0;
    }
    return Number(data || 0);
  } catch (error) {
    console.error('[TrafficMaintenance] prune failed:', error);
    return 0;
  }
}

async function runMaintenancePass(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const settledInterviews = await settleIdleInterviewSessions(50);
    const expiredHolds = await expireStaleCreditHolds(200);
    const prunedVisits = await runTrafficPruneIfDue();
    if (settledInterviews > 0 || expiredHolds > 0 || prunedVisits > 0) {
      console.info('[CreditMaintenance]', JSON.stringify({ settledInterviews, expiredHolds, prunedVisits }));
    }
  } catch (error) {
    console.error('[CreditMaintenance] pass failed:', error);
  } finally {
    workerRunning = false;
  }
}

export function startCreditMaintenanceWorker(): void {
  if (workerStarted || process.env.CREDIT_MAINTENANCE_WORKER === 'false') return;
  workerStarted = true;
  const timer = setInterval(() => {
    void runMaintenancePass();
  }, MAINTENANCE_INTERVAL_MS);
  timer.unref?.();
  void runMaintenancePass();
}
