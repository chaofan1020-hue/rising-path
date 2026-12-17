import assert from 'node:assert/strict';
import { jobStatsDayWindow, jobStatsPeriodStarts, JOB_STATS_TIME_ZONE } from '../src/lib/job-stats-day';

// 2026-12-17 23:59:59.999 in Shanghai is still the same product day.
const late = jobStatsPeriodStarts(new Date('2026-12-17T15:59:59.999Z'));
assert.deepEqual(jobStatsDayWindow(new Date('2026-12-17T15:59:59.999Z')), {
  date: '2026-12-17',
  timeZone: JOB_STATS_TIME_ZONE,
  startUtc: '2026-12-16T16:00:00.000Z',
  endUtc: '2026-12-17T16:00:00.000Z',
});
assert.equal(late.weekStartUtc, '2026-12-12T16:00:00.000Z', 'week starts Sunday 00:00 in Shanghai');
assert.equal(late.monthStartUtc, '2026-11-30T16:00:00.000Z', 'month starts on the 1st in Shanghai');

// The next millisecond is 00:00:00.000 on the following Shanghai day.
const next = jobStatsDayWindow(new Date('2026-12-17T16:00:00.000Z'));
assert.equal(next.date, '2026-12-18');
assert.equal(next.startUtc, '2026-12-17T16:00:00.000Z');
assert.equal(next.endUtc, '2026-12-18T16:00:00.000Z');

// A UTC date slice would have put this instant on Dec 17; Shanghai says Dec 18.
assert.equal(next.date, '2026-12-18');

// Month rollover keeps the local midnight boundary (Jan 1 00:00 +08).
const newYear = jobStatsPeriodStarts(new Date('2026-12-31T16:00:00.000Z'));
assert.equal(newYear.date, '2027-01-01');
assert.equal(newYear.monthStartUtc, '2026-12-31T16:00:00.000Z');
assert.equal(newYear.startUtc, '2026-12-31T16:00:00.000Z');
assert.equal(newYear.endUtc, '2027-01-01T16:00:00.000Z');

console.log('job stats day window: 10 checks passed');
