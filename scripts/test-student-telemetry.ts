import assert from 'node:assert/strict';
import {
  combineDurationSignals,
  formatGeoLocation,
  maxIso,
  resolvePresenceStatus,
} from '@/lib/admin-student-telemetry-core';
import {
  resetSessionCheckThrottleForTest,
  shouldRecordSessionCheck,
} from '@/lib/student-activity';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('attributes browsing-only student duration from foreground heartbeats', () => {
  const now = Date.parse('2026-12-28T04:00:00Z'); // 12:00 UTC+8
  const res = combineDurationSignals({
    businessTimestamps: [],
    visitTimestamps: [Date.parse('2026-12-28T03:28:00Z')],
    dailyTracked: [
      {
        stat_date: '2026-12-28',
        active_seconds: 1920, // 32 minutes
        pageviews: 4,
        sessions: 1,
        logins: 1,
        first_seen_at: '2026-12-28T03:28:00Z',
        last_seen_at: '2026-12-28T04:00:00Z',
      },
    ],
    presence: {
      user_id: 'u1',
      first_seen_at: '2026-12-28T03:28:00Z',
      last_seen_at: '2026-12-28T04:00:00Z',
      last_login_at: '2026-12-28T03:28:00Z',
      last_login_method: 'password',
      total_active_seconds: 1920,
      total_sessions: 1,
      active_days_count: 1,
    },
    voiceSeconds: 0,
    nowMs: now,
    includeDailySeries: true,
  });

  assert.equal(res.estimatedMinutes, 32);
  assert.equal(res.trackedMinutes, 32);
  assert.equal(res.businessEstimatedMinutes, 0);
  assert.equal(res.durationSource, 'heartbeat');
  assert.equal(res.activeDays, 1);
  assert.equal(res.sessionCount, 1);
  assert.equal(res.dailyActivity?.length, 14);
  assert.equal(res.dailyActivity?.[13].date, '2026-12-28');
  assert.equal(res.dailyActivity?.[13].activeMinutes, 32);
});

runTest('deduplicates overlapping heartbeat and business duration on the same day while keeping past days', () => {
  const now = Date.parse('2026-12-28T04:00:00Z');
  const res = combineDurationSignals({
    // Day 1 (Dec 20): pre-heartbeat 18 min business session (16 min span + 2 min tail)
    // Day 2 (Dec 28): 10 min business session + 25 min tracked heartbeat (should take max=25, NOT 35!)
    businessTimestamps: [
      Date.parse('2026-12-20T02:00:00Z'),
      Date.parse('2026-12-20T02:16:00Z'),
      Date.parse('2026-12-28T03:00:00Z'),
      Date.parse('2026-12-28T03:08:00Z'),
    ],
    visitTimestamps: [Date.parse('2026-12-28T03:00:00Z')],
    dailyTracked: [
      {
        stat_date: '2026-12-28',
        active_seconds: 1500, // 25 min
        pageviews: 3,
        sessions: 1,
        logins: 1,
        first_seen_at: '2026-12-28T03:00:00Z',
        last_seen_at: '2026-12-28T03:25:00Z',
      },
    ],
    presence: null,
    voiceSeconds: 0,
    nowMs: now,
  });

  assert.equal(res.estimatedMinutes, 43); // 18 + 25 = 43 (NOT 18 + 10 + 25)
  assert.equal(res.activeDays, 2);
  assert.equal(res.durationSource, 'heartbeat');
});

runTest('labels backfilled visit presence honestly as visits rather than heartbeat', () => {
  const res = combineDurationSignals({
    businessTimestamps: [],
    visitTimestamps: [Date.parse('2026-12-27T05:00:00Z'), Date.parse('2026-12-27T05:10:00Z')],
    dailyTracked: [
      {
        stat_date: '2026-12-27',
        active_seconds: 720,
        pageviews: 2,
        sessions: 1,
        logins: 1,
      },
    ],
    presence: {
      user_id: 'u2',
      first_seen_at: '2026-12-27T05:00:00Z',
      last_seen_at: '2026-12-27T05:10:00Z',
      last_login_at: '2026-12-27T05:10:00Z',
      last_login_method: 'backfill_visit',
      total_active_seconds: 720,
      total_sessions: 1,
      active_days_count: 1,
    },
    voiceSeconds: 0,
  });

  assert.equal(res.estimatedMinutes, 12);
  assert.equal(res.durationSource, 'visits');
});

runTest('classifies presence status accurately across online, today, 7d, inactive, and never_seen', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  assert.deepEqual(resolvePresenceStatus(now - 2 * 60_000, null, now), {
    isOnlineNow: true,
    presenceStatus: 'online',
  });
  assert.deepEqual(resolvePresenceStatus(now - 10 * 60_000, null, now), {
    isOnlineNow: false,
    presenceStatus: 'recent_today',
  });
  assert.deepEqual(resolvePresenceStatus(null, now - 3 * 86_400_000, now), {
    isOnlineNow: false,
    presenceStatus: 'active_7d',
  });
  assert.deepEqual(resolvePresenceStatus(null, now - 15 * 86_400_000, now), {
    isOnlineNow: false,
    presenceStatus: 'inactive',
  });
  assert.deepEqual(resolvePresenceStatus(null, null, now), {
    isOnlineNow: false,
    presenceStatus: 'never_seen',
  });
});

runTest('merges timestamps with maxIso, formats geo labels, and throttles /api/auth/me checks', () => {
  assert.equal(
    maxIso('2026-12-20T01:00:00Z', null, '2026-12-28T03:00:00Z', '2026-12-27T23:59:59Z'),
    '2026-12-28T03:00:00.000Z',
  );
  assert.equal(maxIso(null, undefined, ''), null);

  assert.equal(
    formatGeoLocation({ countryName: '美国', cityName: '纽约', regionName: '纽约州' }),
    '美国 · 纽约',
  );
  assert.equal(formatGeoLocation({ countryCode: 'LOCAL' }), '内网 / 本机');
  assert.equal(formatGeoLocation({}), null);

  resetSessionCheckThrottleForTest();
  const t0 = 1_700_000_000_000;
  assert.equal(shouldRecordSessionCheck('user-a', t0), true);
  assert.equal(shouldRecordSessionCheck('user-a', t0 + 60_000), false);
  assert.equal(shouldRecordSessionCheck('user-b', t0 + 60_000), true);
  assert.equal(shouldRecordSessionCheck('user-a', t0 + 181_000), true);
});

console.log('ALL STUDENT TELEMETRY TESTS PASSED');
