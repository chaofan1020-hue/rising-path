import assert from 'node:assert/strict';

import {
  applyCompanyBatchDelist,
  planCompanyBatchDelist,
  type ActiveBatchJob,
} from '../src/lib/job-batch-delist';

function makeMockClient() {
  const ops: Array<{ table: string; payload: Record<string, unknown>; ids: unknown[] }> = [];
  let rpcCalled = 0;

  const client = {
    from(table: string) {
      let pendingPayload: Record<string, unknown> = {};
      const ids: unknown[] = [];
      const builder: Record<string, unknown> = {
        update(payload: Record<string, unknown>) {
          pendingPayload = payload;
          return builder;
        },
        eq(col: string, val: unknown) {
          if (col === 'id' || col === 'job_id') ids.push(val);
          return builder;
        },
        in(col: string, list: unknown[]) {
          if (col === 'id' || col === 'job_id') ids.push(...list);
          return builder;
        },
        then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
          ops.push({ table, payload: pendingPayload, ids: [...ids] });
          return Promise.resolve({ error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
    async rpc(fn: string) {
      if (fn === 'refresh_job_facets') rpcCalled += 1;
      return { error: null };
    },
  };

  return {
    client: client as unknown as Parameters<typeof applyCompanyBatchDelist>[0],
    ops,
    getRpcCount: () => rpcCalled,
  };
}

async function main() {
  const now = '2026-12-10T10:00:00.000Z';

  // 1. Incomplete batch aborts
  const incomplete = planCompanyBatchDelist({
    company: 'Acme',
    sourceSystem: 'greenhouse',
    batchComplete: false,
    activeJobs: [{ id: 1, external_job_id: 'a' }],
    seenExternalIds: [],
    now,
  });
  assert.equal(incomplete.allowed, false);
  assert.equal(incomplete.abort_reason, 'incomplete_batch');

  // 2. Circuit breaker aborts when >=20 active and <50% seen
  const largeActive: ActiveBatchJob[] = Array.from({ length: 25 }, (_v, idx) => ({
    id: idx + 1,
    external_job_id: `job-${idx + 1}`,
  }));
  const tripped = planCompanyBatchDelist({
    company: 'MegaCorp',
    sourceSystem: 'workday',
    batchComplete: true,
    activeJobs: largeActive,
    seenExternalIds: ['job-1', 'job-2', 'job-3', 'job-4', 'job-5'],
    now,
  });
  assert.equal(tripped.allowed, false);
  assert.equal(tripped.abort_reason, 'circuit_breaker_drop_too_large');

  // 3. Round 1 miss -> warn, Round 2 within <1h -> warn (gap guard), Round 2 >=1h -> close, reappearing -> reset
  const plan = planCompanyBatchDelist({
    company: 'Scale AI',
    sourceSystem: 'greenhouse',
    batchComplete: true,
    activeJobs: [
      { id: 10, external_job_id: 'ext-10', missing_feed_checks: 0, missing_from_feed_at: null },
      { id: 11, external_job_id: 'ext-11', missing_feed_checks: 1, missing_from_feed_at: '2026-12-10T09:40:00.000Z' },
      { id: 12, external_job_id: 'ext-12', missing_feed_checks: 1, missing_from_feed_at: '2026-12-10T08:30:00.000Z' },
      { id: 13, external_job_id: 'ext-13', missing_feed_checks: 1, missing_from_feed_at: '2026-12-10T08:00:00.000Z' },
    ],
    seenExternalIds: ['ext-13'],
    now,
  });

  assert.equal(plan.allowed, true);
  assert.deepEqual(plan.toReset.map((item) => item.id), [13]);
  assert.deepEqual(plan.toWarn.map((item) => item.id), [10, 11]);
  assert.deepEqual(plan.toClose.map((item) => item.id), [12]);
  assert.equal(plan.toClose[0].missing_feed_checks, 2);

  // 4. Dry-run writes nothing; apply writes reset/warn/close + refreshes facets
  const mock = makeMockClient();
  const dryRes = await applyCompanyBatchDelist(mock.client, plan);
  assert.equal(dryRes.dry_run, true);
  assert.equal(dryRes.closed, 1);
  assert.equal(mock.ops.length, 0);
  assert.equal(mock.getRpcCount(), 0);

  const applyRes = await applyCompanyBatchDelist(mock.client, plan, { dryRun: false });
  assert.equal(applyRes.dry_run, false);
  assert.equal(applyRes.reset, 1);
  assert.equal(applyRes.warned, 2);
  assert.equal(applyRes.closed, 1);
  assert.equal(applyRes.facets_refreshed, true);
  assert.equal(mock.getRpcCount(), 1);
  assert.ok(mock.ops.some((op) => op.ids.includes(12) && op.payload.is_active === false && op.payload.is_closed === true));
  assert.ok(mock.ops.some((op) => op.table === 'job_sync_records' && op.ids.includes(13) && op.payload.missing_feed_checks === 0));

  console.log('test-job-batch-delist: all assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
