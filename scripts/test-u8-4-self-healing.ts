/**
 * Stage U8-4 Unit Test Suite:
 *   1. Daily Takedown Reconciliation engine (URL resolution, circuit breaker,
 *      authoritative CLOSED-only closing, closure_evidence compliance, OPEN refresh,
 *      missing-URL non-close safety, dry-run zero-write guarantee)
 *   2. Upstream Outage & Stall Detection (`buildCompanySyncReport` 48h crawl stall,
 *      `summarizeUpstreamOutages` WAF 403 separation vs true outages)
 *   3. Weekly Company Self-Heal extractors (JSON-LD Organization metadata,
 *      official JD verbatim HQ/employees/industry extraction, country normalization)
 */
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  evaluateCloseCircuitBreaker,
  resolveStatusCheckEndpoint,
  runDailyTakedownReconcile,
} from '@/lib/job-takedown-reconciler';
import {
  buildCompanySyncReport,
  summarizeUpstreamOutages,
} from '@/lib/job-sync-dashboard';
import {
  extractCompanyMetaFromHtml,
  extractCompanyMetaFromOfficialText,
  normalizeCountryLabel,
} from '@/lib/company-self-heal';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
}

function makeMockSupabaseForReconcile(jobs: Array<{ id: number; job_url: string; source_url: string; last_seen_at: string | null }>) {
  const updates: Array<{ table: string; patch: Record<string, unknown>; ids?: number[] }> = [];
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const rpcCalls: string[] = [];

  const client = {
    from(table: string) {
      return {
        select(_cols: string, opts?: { count?: string; head?: boolean }) {
          let deadMode = false;
          let agingMode = false;
          let gtId = 0;
          const builder = {
            eq() { return builder; },
            gt(_col: string, val: number) { gtId = val; return builder; },
            or(expr: string) {
              if (expr.includes('error=true')) deadMode = true;
              if (expr.includes('last_seen_at')) agingMode = true;
              return builder;
            },
            order() { return builder; },
            limit() {
              if (deadMode) {
                return Promise.resolve({
                  data: jobs.filter((j) => j.id > gtId && /error=true|unavailable=true/i.test(j.job_url)),
                  error: null,
                });
              }
              if (agingMode) {
                return Promise.resolve({
                  data: jobs.filter((j) => j.id > gtId),
                  error: null,
                });
              }
              return Promise.resolve({ data: [], error: null });
            },
            then(resolve: (val: unknown) => void) {
              if (opts?.head) {
                resolve({ count: jobs.length, error: null });
              } else {
                resolve({ data: [], error: null });
              }
            },
          };
          return builder;
        },
        update(patch: Record<string, unknown>) {
          let ids: number[] | undefined;
          const builder = {
            in(_col: string, arr: number[]) { ids = arr; return builder; },
            eq() { return builder; },
            then(resolve: (val: unknown) => void) {
              updates.push({ table, patch, ids });
              resolve({ error: null });
            },
          };
          return builder;
        },
        upsert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
        insert(row: Record<string, unknown>) {
          inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
      };
    },
    rpc(name: string) {
      rpcCalls.push(name);
      return Promise.resolve({ error: null });
    },
  } as unknown as SupabaseClient;

  return { client, updates, inserts, rpcCalls };
}

async function main() {
  await test('1. resolveStatusCheckEndpoint builds clean status-check URL', () => {
    assert.equal(
      resolveStatusCheckEndpoint('https://hfscareer.com/collector-api/integrations/v1/jobs?limit=100'),
      'https://hfscareer.com/collector-api/integrations/v1/jobs/status-check',
    );
    assert.equal(
      resolveStatusCheckEndpoint('https://hfscareer.com/collector-api/integrations/v1/jobs/'),
      'https://hfscareer.com/collector-api/integrations/v1/jobs/status-check',
    );
  });

  await test('2. evaluateCloseCircuitBreaker protects against runaway takedowns', () => {
    const okSmall = evaluateCloseCircuitBreaker({
      plannedCloseCount: 400,
      totalActive: 500_000,
      maxCloseRatio: 0.05,
      maxCloseCount: 25_000,
    });
    assert.equal(okSmall.tripped, false);

    const trippedHard = evaluateCloseCircuitBreaker({
      plannedCloseCount: 26_000,
      totalActive: 600_000,
      maxCloseRatio: 0.05,
      maxCloseCount: 25_000,
    });
    assert.equal(trippedHard.tripped, true);
    assert.ok(trippedHard.reason?.includes('熔断'));

    const bypassedForce = evaluateCloseCircuitBreaker({
      plannedCloseCount: 26_000,
      totalActive: 600_000,
      maxCloseRatio: 0.05,
      maxCloseCount: 25_000,
      force: true,
    });
    assert.equal(bypassedForce.tripped, false);
  });

  await test('3. runDailyTakedownReconcile closes ONLY explicit CLOSED + dead redirects with closure_evidence, never closes missing/OPEN', async () => {
    const sampleJobs = [
      { id: 1, job_url: 'https://boards.greenhouse.io/acme?error=true', source_url: 'https://boards.greenhouse.io/acme/jobs/1', last_seen_at: '2026-12-01T00:00:00Z' },
      { id: 2, job_url: 'https://jobs.lever.co/acme/2', source_url: 'https://jobs.lever.co/acme/2', last_seen_at: '2026-12-01T00:00:00Z' },
      { id: 3, job_url: 'https://jobs.lever.co/acme/3', source_url: 'https://jobs.lever.co/acme/3', last_seen_at: '2026-12-01T00:00:00Z' },
      { id: 4, job_url: 'https://jobs.lever.co/acme/4', source_url: 'https://jobs.lever.co/acme/4', last_seen_at: '2026-12-01T00:00:00Z' },
    ];
    const mock = makeMockSupabaseForReconcile(sampleJobs);
    const res = await runDailyTakedownReconcile(mock.client, {
      apply: true,
      statusFilePath: null,
      statusFetcher: async () => ({
        checked: 4,
        matched: 3,
        missing: 1,
        statuses: {
          'https://boards.greenhouse.io/acme/jobs/1': { status: 'open' },
          'https://jobs.lever.co/acme/2': { status: 'closed', closed_at: '2026-12-20T00:00:00Z' },
          'https://jobs.lever.co/acme/3': { status: 'open', last_seen_at: '2026-12-28T00:00:00Z' },
          // job 4 intentionally missing from upstream response -> must NOT be closed!
        },
      }),
    });

    assert.equal(res.ok, true);
    assert.equal(res.deadRedirectClosed, 1);
    assert.equal(res.upstreamClosedApplied, 1);
    assert.equal(res.upstreamMissing, 1);
    assert.equal(res.upstreamOpenRefreshed, 2);
    assert.equal(res.facetsRefreshed, true);
    assert.ok(mock.rpcCalls.includes('refresh_job_facets'));

    const jobCloses = mock.updates.filter((u) => u.patch.is_active === false);
    assert.equal(jobCloses.length, 2);
    for (const c of jobCloses) {
      assert.equal(c.patch.is_closed, true);
      assert.ok(c.patch.closure_evidence && typeof c.patch.closure_evidence === 'object');
      assert.ok(!c.ids?.includes(3), 'OPEN job must never be closed');
      assert.ok(!c.ids?.includes(4), 'Missing upstream job must never be closed');
    }
  });

  await test('4. runDailyTakedownReconcile dry-run performs zero DB writes', async () => {
    const mock = makeMockSupabaseForReconcile([
      { id: 10, job_url: 'https://jobs.lever.co/a/10', source_url: 'https://jobs.lever.co/a/10', last_seen_at: '2026-12-01T00:00:00Z' },
    ]);
    const res = await runDailyTakedownReconcile(mock.client, {
      apply: false,
      statusFilePath: null,
      statusFetcher: async () => ({
        checked: 1,
        matched: 1,
        missing: 0,
        statuses: { 'https://jobs.lever.co/a/10': { status: 'closed' } },
      }),
    });
    assert.equal(res.dryRun, true);
    assert.equal(res.upstreamClosedCandidates, 1);
    assert.equal(res.upstreamClosedApplied, 0);
    assert.equal(mock.updates.length, 0);
    assert.equal(mock.inserts.length, 0);
    assert.equal(mock.rpcCalls.length, 0);
  });

  await test('5. buildCompanySyncReport flags >48h silent crawl stall as stalled', () => {
    const nowMs = Date.parse('2026-12-28T12:00:00Z');
    const stalled = buildCompanySyncReport({
      sourceStatus: 'source_family_identified',
      feedStatus: 'healthy',
      globalFeedShared: true,
      officialStatus: 'healthy',
      pendingFields: 0,
      rejectedFields: 0,
      officialCount: null,
      discoveredCount: null,
      countReconciliationFresh: false,
      latestRunStatus: 'success',
      upstreamLastCrawlAt: '2026-12-25T00:00:00Z', // 84h ago!
      localActiveJobs: 320,
      nowMs,
    });
    assert.equal(stalled.status, 'stalled');
    assert.equal(stalled.actionable, true);
    assert.ok(stalled.reasons.some((r) => r.code === 'upstream_crawl_stalled'));

    const fresh = buildCompanySyncReport({
      sourceStatus: 'source_family_identified',
      feedStatus: 'healthy',
      globalFeedShared: true,
      officialStatus: 'healthy',
      pendingFields: 0,
      rejectedFields: 0,
      officialCount: null,
      discoveredCount: null,
      countReconciliationFresh: false,
      latestRunStatus: 'success',
      upstreamLastCrawlAt: '2026-12-28T06:00:00Z', // 6h ago
      localActiveJobs: 320,
      nowMs,
    });
    assert.equal(fresh.status, 'healthy');
    assert.equal(fresh.actionable, false);
  });

  await test('6. summarizeUpstreamOutages separates true outages from expected WAF 403', () => {
    const nowMs = Date.parse('2026-12-28T12:00:00Z');
    const summary = summarizeUpstreamOutages(
      [
        {
          companyName: 'AMD',
          sourceType: 'jibe',
          status: 'failed',
          localActiveJobs: 1224,
          upstreamLastCrawlAt: '2026-12-17T16:00:00Z',
          upstreamLatestRunStatus: 'failed',
          upstreamSnapshotError: 'RuntimeError: All listing sources returned zero jobs',
        },
        {
          companyName: 'BlockedCorp',
          sourceType: 'official',
          status: 'failed',
          localActiveJobs: 500,
          upstreamLastCrawlAt: '2026-12-28T10:00:00Z',
          upstreamLatestRunStatus: 'failed',
          upstreamSnapshotError: 'HTTP 403 Forbidden Cloudflare challenge',
        },
        {
          companyName: 'SilentStallCo',
          sourceType: 'workday',
          status: 'stalled',
          localActiveJobs: 400,
          upstreamLastCrawlAt: '2026-12-24T00:00:00Z',
          upstreamLatestRunStatus: 'success',
          upstreamSnapshotError: null,
        },
        {
          companyName: 'HealthyCo',
          sourceType: 'greenhouse',
          status: 'healthy',
          localActiveJobs: 900,
          upstreamLastCrawlAt: '2026-12-28T11:00:00Z',
          upstreamLatestRunStatus: 'success',
          upstreamSnapshotError: null,
        },
      ],
      { nowMs },
    );
    assert.equal(summary.trueOutageCount, 2);
    assert.equal(summary.wafBlockedCount, 1);
    assert.equal(summary.stale48hCount, 2);
    assert.equal(summary.affectedActiveJobs, 1624);
    assert.equal(summary.topOutages[0].companyName, 'AMD');
    assert.equal(summary.topOutages[0].wafBlocked, false);
    assert.equal(summary.topOutages[2].companyName, 'BlockedCorp');
    assert.equal(summary.topOutages[2].wafBlocked, true);
  });

  await test('7. Zero-AI company self-heal extractors parse official JSON-LD and JD text accurately', () => {
    const html = `
      <html><head>
        <link rel="apple-touch-icon" href="/assets/apple-icon.png">
        <script type="application/ld+json">
          {"@context":"https://schema.org","@type":"Organization","name":"Acme Robotics","description":"Acme Robotics builds autonomous warehouse robots deployed across Europe and North America.","logo":"/img/logo.svg","numberOfEmployees":{"@type":"QuantitativeValue","value":1250},"address":{"@type":"PostalAddress","addressLocality":"Munich","addressCountry":"DE"}}
        </script>
      </head></html>
    `;
    const parsed = extractCompanyMetaFromHtml(html, 'acmerobotics.de');
    assert.equal(parsed.hqCountry, 'Germany');
    assert.equal(parsed.employees, 1250);
    assert.equal(parsed.logoUrl, 'https://acmerobotics.de/img/logo.svg');
    assert.ok(parsed.iconUrls.includes('https://acmerobotics.de/assets/apple-icon.png'));
    assert.ok(parsed.description?.includes('autonomous warehouse robots'));

    const jdMeta = extractCompanyMetaFromOfficialText(
      'About Us: QuantPay is a global fintech and payments platform headquartered in London, United Kingdom, with over 3,400 employees serving enterprise clients worldwide.',
    );
    assert.equal(jdMeta.industry, 'Financial Services');
    assert.equal(jdMeta.hqCountry, 'United Kingdom');
    assert.equal(jdMeta.employees, 3400);

    // U8-9 regression: allowIndustry=false must never extract industry from raw JD text,
    // and AI/software bios containing "infrastructure" or "shipping" must not misclassify.
    const rawJdOnly = extractCompanyMetaFromOfficialText(
      'We are headquartered in Austin, Texas with over 500 employees. You will be shipping production code, managing cloud security, and building supply chain tools. Benefits include health insurance.',
      { allowIndustry: false },
    );
    assert.equal(rawJdOnly.industry, undefined);
    assert.equal(rawJdOnly.hqCountry, 'United States');
    assert.equal(rawJdOnly.employees, 500);

    const nooksMeta = extractCompanyMetaFromOfficialText(
      'Nooks is the Revenue Agent Platform where human sellers and AI agents work together, sharing account context and infrastructure across the revenue lifecycle.',
    );
    assert.equal(nooksMeta.industry, 'Artificial Intelligence');

    assert.equal(normalizeCountryLabel('SG'), 'Singapore');
    assert.equal(normalizeCountryLabel('Zurich, Switzerland'), 'Switzerland');
  });

  console.log(`test-u8-4-self-healing: ${passed}/${passed} PASSED`);
}

main().catch((err) => {
  console.error('test-u8-4-self-healing FAILED:', err);
  process.exit(1);
});
