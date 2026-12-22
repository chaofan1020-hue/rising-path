import { expireStaleCreditHolds } from '@/lib/credits';
import { settleIdleInterviewSessions } from '@/lib/interview-billing';

const MAINTENANCE_INTERVAL_MS = 5 * 60_000;

let workerStarted = false;
let workerRunning = false;

async function runMaintenancePass(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const settledInterviews = await settleIdleInterviewSessions(50);
    const expiredHolds = await expireStaleCreditHolds(200);
    if (settledInterviews > 0 || expiredHolds > 0) {
      console.info('[CreditMaintenance]', JSON.stringify({ settledInterviews, expiredHolds }));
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
