import {
  executeDailyJobReportRun,
  getDailyJobReportConfig,
  hasScheduledRunForDate,
} from '@/lib/daily-job-report';
import { computeNextScheduledRun, getBeijingDateString } from '@/lib/daily-job-report-excel';

interface SchedulerState {
  started: boolean;
  timer: NodeJS.Timeout | null;
  running: boolean;
  nextRunAt: string | null;
}

const GLOBAL_KEY = '__liorvixDailyJobReportScheduler__';

function getState(): SchedulerState {
  const g = globalThis as unknown as Record<string, SchedulerState | undefined>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = { started: false, timer: null, running: false, nextRunAt: null };
  }
  return g[GLOBAL_KEY]!;
}

function clearScheduledTimer(state: SchedulerState): void {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.nextRunAt = null;
}

async function scheduleNextAlarm(): Promise<void> {
  const state = getState();
  clearScheduledTimer(state);

  if (process.env.DAILY_JOB_REPORT_WORKER === 'false') return;

  try {
    const config = await getDailyJobReportConfig();
    if (!config.enabled || config.recipients.length === 0) {
      return;
    }

    const now = new Date();
    const todayBj = getBeijingDateString(now);
    const alreadyRanToday = await hasScheduledRunForDate(todayBj);
    const plan = computeNextScheduledRun(now, config.sendTimeBj, alreadyRanToday);

    state.nextRunAt = plan.nextRunAt.toISOString();
    // 精准单次 setTimeout：平时完全休眠，0 轮询、0 DB 查询，到设定时刻再唤醒
    const delayMs = Math.max(1_000, plan.delayMs);
    state.timer = setTimeout(() => {
      void triggerScheduledRun();
    }, delayMs);
    state.timer.unref?.();

    console.info(
      '[DailyJobReport]',
      JSON.stringify({
        event: 'scheduled',
        nextRunAt: state.nextRunAt,
        sendTimeBj: config.sendTimeBj,
        isCatchup: plan.isCatchup,
      }),
    );
  } catch (error) {
    console.error('[DailyJobReport] schedule failed:', error);
    // 数据库暂不可用时 15 分钟后重试一次排程，避免永久失效
    state.timer = setTimeout(() => {
      void scheduleNextAlarm();
    }, 15 * 60_000);
    state.timer.unref?.();
  }
}

async function triggerScheduledRun(): Promise<void> {
  const state = getState();
  if (state.running) return;
  state.running = true;
  clearScheduledTimer(state);

  try {
    const result = await executeDailyJobReportRun({
      triggerType: 'scheduled',
      triggeredBy: 'scheduler',
    });
    console.info(
      '[DailyJobReport]',
      JSON.stringify({
        event: result.skippedDuplicate ? 'skipped_duplicate' : 'completed',
        runId: result.run?.id ?? null,
        status: result.run?.status ?? null,
        jobCount: result.run?.jobCount ?? 0,
      }),
    );
  } catch (error) {
    console.error('[DailyJobReport] scheduled run failed:', error);
  } finally {
    state.running = false;
    // 完成后立即精确预约下一天的下一次推送
    void scheduleNextAlarm();
  }
}

export function startDailyJobReportWorker(): void {
  const state = getState();
  if (state.started || process.env.DAILY_JOB_REPORT_WORKER === 'false') return;
  state.started = true;
  // 延迟 3 秒加载配置，避免抢占服务冷启动
  state.timer = setTimeout(() => {
    void scheduleNextAlarm();
  }, 3_000);
  state.timer.unref?.();
}

/**
 * 管理员在后台修改配置（时间/开关/收件人）后立即调用，取消旧闹钟并按新时间重算。
 */
export async function rescheduleDailyJobReportWorker(): Promise<void> {
  await scheduleNextAlarm();
}
