/**
 * Stage U8-6 Unit Tests:
 *   1. WorkdayCooldown transient classification (<24h retrying/cooldown vs >=24h outage)
 *   2. Diacritic-normalized & unsplit camelCase non-target rejection (BeiJing, CN SuZhou Remote,
 *      Bogotá CO, İstanbul, Concepción, Medan IDN, Sisli ISTA TR, Think Academy Canada Beijing)
 *   3. US & mixed target-market preservation (New Mexico, Alexandria - 56308, Beijing; Hong Kong SAR,
 *      Malaysia; Singapore, Abu Dhabi; London UK)
 */
import assert from 'node:assert/strict';
import {
  buildCompanySyncReport,
  isWorkdayCooldownError,
  summarizeUpstreamOutages,
} from '@/lib/job-sync-dashboard';
import { detectMarketDecision } from '@/lib/job-region-scope';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
}

test('1. WorkdayCooldown <24h is treated as transient retrying/cooldown, NOT failed outage', () => {
  const nowMs = Date.parse('2026-12-29T02:00:00Z');
  assert.equal(isWorkdayCooldownError('workday: WorkdayCooldown: Workday request deferred during rate-limit cooldown'), true);
  assert.equal(isWorkdayCooldownError('jibe: ConnectTimeout:'), false);

  const cooling = buildCompanySyncReport({
    sourceStatus: 'source_family_identified',
    feedStatus: 'healthy',
    globalFeedShared: true,
    officialStatus: 'healthy',
    pendingFields: 0,
    rejectedFields: 0,
    officialCount: null,
    discoveredCount: null,
    countReconciliationFresh: false,
    latestRunStatus: 'failed',
    snapshotError: 'RuntimeError: All listing sources returned zero jobs. workday: WorkdayCooldown: Workday request deferred during rate-limit cooldown',
    upstreamLastCrawlAt: '2026-12-28T16:00:00Z', // 10h ago (<24h)
    localActiveJobs: 1800,
    nowMs,
  });
  assert.equal(cooling.status, 'retrying');
  assert.equal(cooling.actionable, false);
  assert.ok(cooling.qualityNotes.some((n) => n.code === 'workday_cooldown'));

  const deferredRun = buildCompanySyncReport({
    sourceStatus: 'source_family_identified',
    feedStatus: 'healthy',
    globalFeedShared: true,
    officialStatus: 'healthy',
    pendingFields: 0,
    rejectedFields: 0,
    officialCount: null,
    discoveredCount: null,
    countReconciliationFresh: false,
    latestRunStatus: 'deferred',
    snapshotError: 'workday: WorkdayCooldown: deferred',
    upstreamLastCrawlAt: '2026-12-28T20:00:00Z', // 6h ago (<24h)
    localActiveJobs: 900,
    nowMs,
  });
  assert.equal(deferredRun.status, 'retrying');
  assert.equal(deferredRun.actionable, false);

  // Stuck in cooldown >= 24h MUST escalate to failed!
  const stuck = buildCompanySyncReport({
    sourceStatus: 'source_family_identified',
    feedStatus: 'healthy',
    globalFeedShared: true,
    officialStatus: 'healthy',
    pendingFields: 0,
    rejectedFields: 0,
    officialCount: null,
    discoveredCount: null,
    countReconciliationFresh: false,
    latestRunStatus: 'failed',
    snapshotError: 'workday: WorkdayCooldown: Workday request deferred during rate-limit cooldown',
    upstreamLastCrawlAt: '2026-12-27T10:00:00Z', // 40h ago (>=24h)
    localActiveJobs: 1800,
    nowMs,
  });
  assert.equal(stuck.status, 'failed');
  assert.equal(stuck.actionable, true);
});

test('2. summarizeUpstreamOutages excludes <24h WorkdayCooldown from trueOutageCount and tracks workdayCooldownCount', () => {
  const nowMs = Date.parse('2026-12-29T02:00:00Z');
  const summary = summarizeUpstreamOutages(
    [
      {
        companyName: 'NVIDIA',
        sourceType: 'workday',
        status: 'retrying',
        localActiveJobs: 916,
        upstreamLastCrawlAt: '2026-12-29T00:39:00Z',
        upstreamLatestRunStatus: 'failed',
        upstreamSnapshotError: 'workday: WorkdayCooldown: Workday request deferred during rate-limit cooldown',
      },
      {
        companyName: 'TD Bank',
        sourceType: 'workday',
        status: 'retrying',
        localActiveJobs: 1837,
        upstreamLastCrawlAt: '2026-12-28T08:23:00Z',
        upstreamLatestRunStatus: 'deferred',
        upstreamSnapshotError: 'workday: WorkdayCooldown',
      },
      {
        companyName: 'AMD',
        sourceType: 'jibe',
        status: 'failed',
        localActiveJobs: 1224,
        upstreamLastCrawlAt: '2026-12-17T16:10:00Z',
        upstreamLatestRunStatus: 'failed',
        upstreamSnapshotError: 'RuntimeError: jibe ConnectTimeout',
      },
    ],
    { nowMs },
  );
  assert.equal(summary.workdayCooldownCount, 2);
  assert.equal(summary.trueOutageCount, 1);
  assert.equal(summary.affectedActiveJobs, 1224);
  assert.equal(summary.topOutages.length, 1);
  assert.equal(summary.topOutages[0].companyName, 'AMD');
});

test('3. detectMarketDecision catches camelCase Chinese cities, diacritic cities, and new leaks', () => {
  const mustReject = [
    'BeiJing',
    'CN SuZhou Remote',
    'Bogotá, CO',
    'İstanbul, Marmara Region, TR',
    'Sisli, ISTA, TR',
    'Chon Buri, Chon, TH',
    'Medan, IDN',
    'Lucknow, IND',
    'BSD, South Tangerang',
    'Las Condes, RM, CL',
    'Providencia, RM, CL',
    'Concepción',
    'Valle del Cauca, Colombia, CO',
    'Remote, Think Academy Canada, Beijing, Beijing, China',
    '北京海淀区',
    '上海浦东',
  ];
  for (const loc of mustReject) {
    assert.equal(detectMarketDecision({ location: loc }), 'reject', `Expected reject for "${loc}"`);
  }
});

test('4. detectMarketDecision preserves US collisions and genuine multi-office target postings', () => {
  const mustAllow = [
    'Alexandria - 56308',
    'Arizona - Remote; Colorado - Remote; New Mexico - Remote; Texas - Remote, United States',
    'Beijing; Hong Kong SAR; Shanghai; Shenzhen; Taipei',
    'Abu Dhabi, United Arab Emirates; London, England, United Kingdom',
    'Malaysia; Singapore',
    'São Paulo, Brazil; Mexico City, CDMX, Mexico; Florida, USA',
    'Bangalore, Karnātaka, India; Singapore, South East, Singapore; Melbourne, Victoria, Australia',
    'Córdoba, Spain',
  ];
  for (const loc of mustAllow) {
    assert.equal(detectMarketDecision({ location: loc }), 'allow', `Expected allow for "${loc}"`);
  }
});

console.log(`test-u8-6-hardening: ${passed}/${passed} PASSED`);
