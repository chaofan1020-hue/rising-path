import assert from 'node:assert/strict';
import {
  addDaysToDateKey,
  aggregateRumRows,
  buildTrafficCsv,
  computeRetentionCohorts,
  daysBetweenInclusive,
  emptyHeatmap7x24,
  emptyHourly24,
  findQuietestWindow,
  isTrafficRangeKey,
  pctDelta,
  percentileInt,
  rangeToDays,
  summarizeTimeSlots,
} from '@/lib/admin-traffic-helpers';
import type { AdminTrafficDeepData } from '@/lib/admin-traffic-types';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

runTest('validates extended time ranges up to 180d, 365d, and all-time', () => {
  assert.equal(isTrafficRangeKey('1d'), true);
  assert.equal(isTrafficRangeKey('180d'), true);
  assert.equal(isTrafficRangeKey('365d'), true);
  assert.equal(isTrafficRangeKey('all'), true);
  assert.equal(isTrafficRangeKey('999d'), false);

  assert.equal(rangeToDays('1d'), 1);
  assert.equal(rangeToDays('180d'), 180);
  assert.equal(rangeToDays('365d'), 365);
  assert.equal(rangeToDays('all'), 0);

  assert.equal(addDaysToDateKey('2026-12-29', -7), '2026-12-22');
  assert.equal(daysBetweenInclusive('2026-12-24', '2026-12-29'), 6);
  assert.equal(pctDelta(120, 100), 20);
  assert.equal(pctDelta(50, 100), -50);
  assert.equal(pctDelta(10, 0), 100);
  assert.equal(pctDelta(0, 0), null);
});

runTest('summarizes 5 time slots and finds quietest 2-hour maintenance window', () => {
  const hourly = emptyHourly24();
  hourly[20].sessionsStarted = 40;
  hourly[20].activeMinutes = 240;
  hourly[21].sessionsStarted = 60;
  hourly[21].activeMinutes = 360;
  hourly[10].sessionsStarted = 10;
  hourly[10].activeMinutes = 40;

  const slots = summarizeTimeSlots(hourly);
  const evening = slots.find((s) => s.id === 'evening');
  assert.ok(evening);
  assert.equal(evening.sessions, 100);
  assert.equal(evening.activeMinutes, 600);
  assert.ok(evening.sessionPct > 90);

  const quiet = findQuietestWindow(hourly);
  assert.equal(quiet, '00:00–02:00');
  assert.equal(emptyHeatmap7x24().length, 168);
});

runTest('computes honest D1/D7/D30 cohort retention from visitors and session dates', () => {
  const visitors = [
    { visitor_key: 'v1', first_visit_date: '2026-12-20', last_visit_date: '2026-12-21' },
    { visitor_key: 'v2', first_visit_date: '2026-12-20', last_visit_date: '2026-12-20' },
    { visitor_key: 'v3', first_visit_date: '2026-12-29', last_visit_date: '2026-12-29' },
  ];
  const sessDays = new Map<string, Set<string>>([
    ['v1', new Set(['2026-12-20', '2026-12-21'])],
    ['v2', new Set(['2026-12-20'])],
    ['v3', new Set(['2026-12-29'])],
  ]);
  const cohorts = computeRetentionCohorts(visitors, sessDays, '2026-12-29');
  const d1 = cohorts.find((c) => c.key === 'd1')!;
  const d7 = cohorts.find((c) => c.key === 'd7')!;
  const d30 = cohorts.find((c) => c.key === 'd30')!;
  assert.equal(d1.eligibleVisitors, 2);
  assert.equal(d1.retainedVisitors, 1);
  assert.equal(d1.ratePct, 50);
  assert.equal(d7.eligibleVisitors, 2);
  assert.equal(d7.ratePct, 50);
  assert.equal(d30.eligibleVisitors, 0);
  assert.equal(d30.ratePct, null);
});

runTest('aggregates RUM speed percentiles by country and builds UTF-8 BOM CSV exports', () => {
  assert.equal(percentileInt([100, 200, 300, 400, 1000], 0.5), 300);
  const rum = aggregateRumRows([
    { country_code: 'CN', country_name: '中国', ttfb_ms: 400, fcp_ms: 1200, lcp_ms: 2100 },
    { country_code: 'CN', country_name: '中国', ttfb_ms: 600, fcp_ms: 1600, lcp_ms: 2900 },
    { country_code: 'US', country_name: '美国', ttfb_ms: 120, fcp_ms: 600, lcp_ms: 1100 },
  ]);
  assert.equal(rum.length, 2);
  assert.equal(rum[0].countryCode, 'CN');
  assert.equal(rum[0].samples, 2);
  assert.equal(rum[1].p50TtfbMs, 120);

  const mockData = {
    dailySeries: [{ date: '2026-12-29', pv: 10, uv: 5, uniqueIps: 4, authedUv: 2, sessions: 6, activeMinutes: 15, newVisitors: 3, returningVisitors: 2 }],
    hourlyShanghai: emptyHourly24(),
    recentSessions: [],
    behavior: { topSearches: [{ query: 'google, intern', count: 4, zeroCount: 1 }] },
  } as unknown as AdminTrafficDeepData;

  const csvDaily = buildTrafficCsv(mockData, 'daily');
  assert.ok(csvDaily.startsWith('\uFEFF日期,独立访客UV'));
  assert.match(csvDaily, /2026-12-29,5,4,10/);

  const csvSearch = buildTrafficCsv(mockData, 'searches');
  assert.match(csvSearch, /"google, intern",4,1/);
});

console.log('ALL ADMIN TRAFFIC DEEP TESTS PASSED');
