/**
 * Calendar windows for the public job statistics.
 *
 * "Today" is the product's China Standard Time day (Asia/Shanghai has no DST),
 * not the server's local day and not a rolling 24-hour window. Keeping the
 * boundary here makes the SQL cut-offs and the response date agree at midnight.
 */
export const JOB_STATS_TIME_ZONE = 'Asia/Shanghai';

const DAY_MS = 24 * 60 * 60 * 1000;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export type JobStatsDayWindow = {
  date: string;
  timeZone: typeof JOB_STATS_TIME_ZONE;
  startUtc: string;
  endUtc: string;
};

export type JobStatsPeriodStarts = JobStatsDayWindow & {
  weekStartUtc: string;
  monthStartUtc: string;
};

export function jobStatsDayWindow(now: Date = new Date()): JobStatsDayWindow {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const startMs = Date.UTC(year, month, day) - SHANGHAI_OFFSET_MS;
  return {
    date: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    timeZone: JOB_STATS_TIME_ZONE,
    startUtc: new Date(startMs).toISOString(),
    endUtc: new Date(startMs + DAY_MS).toISOString(),
  };
}

export function jobStatsPeriodStarts(now: Date = new Date()): JobStatsPeriodStarts {
  const today = jobStatsDayWindow(now);
  const [year, month, day] = today.date.split('-').map(Number);
  // Use the UTC calendar only as a date-only cursor for Shanghai midnights.
  const localMidnight = Date.UTC(year, month - 1, day);
  const weekday = new Date(localMidnight).getUTCDay();
  const weekStartLocal = localMidnight - weekday * DAY_MS;
  const monthStartLocal = Date.UTC(year, month - 1, 1);
  return {
    ...today,
    weekStartUtc: new Date(weekStartLocal - SHANGHAI_OFFSET_MS).toISOString(),
    monthStartUtc: new Date(monthStartLocal - SHANGHAI_OFFSET_MS).toISOString(),
  };
}
