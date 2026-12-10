import assert from 'node:assert/strict';

import { verifyJobLink, type JobLinkVerifyTarget } from '../src/lib/job-link-verify';
import { ExternalFetchError } from '../src/lib/safe-external-fetch';

function makeMockClient(initialRecord: Record<string, unknown> | null) {
  const writes: Array<{ table: string; payload: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      let pendingUpdate: Record<string, unknown> | null = null;
      const builder: Record<string, unknown> = {
        select() {
          return builder;
        },
        update(payload: Record<string, unknown>) {
          pendingUpdate = payload;
          return builder;
        },
        eq() {
          return builder;
        },
        maybeSingle() {
          return Promise.resolve({ data: initialRecord, error: null });
        },
        then(resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) {
          if (pendingUpdate) writes.push({ table, payload: pendingUpdate });
          return Promise.resolve({ error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return {
    client: client as unknown as Parameters<typeof verifyJobLink>[0],
    writes,
  };
}

const sampleJob: JobLinkVerifyTarget = {
  id: 9001,
  job_url: 'https://boards.greenhouse.io/acme/jobs/123',
  company: 'Acme',
  description: 'A full description with more than forty characters of valid engineering text.',
  source_system: 'collector_feed',
};

async function main() {
  // 1. 404 in queueOnly mode -> writes non-closing review signal to job_sync_records, NEVER closes jobs_v3
  const mock404 = makeMockClient({ last_link_checked_at: null, link_check_failures: 0 });
  const res404 = await verifyJobLink(mock404.client, sampleJob, {
    queueOnly: true,
    force: true,
    fetcher: async () => {
      throw new ExternalFetchError('Not found', 422, 404);
    },
  });
  assert.equal(res404.queueOnly, true);
  assert.equal(res404.jobClosed, false);
  assert.equal(res404.persisted, true);
  assert.equal(mock404.writes.length, 1);
  assert.equal(mock404.writes[0].table, 'job_sync_records');
  assert.equal(mock404.writes[0].payload.last_link_http_status, 404);
  assert.equal(mock404.writes[0].payload.link_check_failures, 1);
  assert.equal(mock404.writes[0].payload.availability_status, 'unknown');

  // 2. 410 in queueOnly mode -> STILL queues instead of immediately closing on user browse
  const mock410 = makeMockClient({ last_link_checked_at: null, link_check_failures: 0 });
  const res410 = await verifyJobLink(mock410.client, sampleJob, {
    queueOnly: true,
    force: true,
    fetcher: async () => {
      throw new ExternalFetchError('Gone', 422, 410);
    },
  });
  assert.equal(res410.queueOnly, true);
  assert.equal(res410.closed, true);
  assert.equal(res410.jobClosed, false);
  assert.equal(res410.wouldClose, true);
  assert.equal(res410.persisted, true);
  assert.equal(mock410.writes.length, 1);
  assert.equal(mock410.writes[0].table, 'job_sync_records');
  assert.equal(mock410.writes[0].payload.last_link_http_status, 410);

  // 3. 403 blocked in queueOnly mode -> writes nothing
  const mock403 = makeMockClient({ last_link_checked_at: null, link_check_failures: 0 });
  const res403 = await verifyJobLink(mock403.client, sampleJob, {
    queueOnly: true,
    force: true,
    fetcher: async () => {
      throw new ExternalFetchError('Forbidden', 422, 403);
    },
  });
  assert.equal(res403.persisted, false);
  assert.equal(mock403.writes.length, 0);

  // 4. 200 OK in queueOnly mode -> writes nothing to jobs_v3 or job_sync_records
  const mock200 = makeMockClient({ last_link_checked_at: null, link_check_failures: 0 });
  const res200 = await verifyJobLink(mock200.client, sampleJob, {
    queueOnly: true,
    force: true,
    fetcher: async () => ({
      httpStatus: 200,
      url: sampleJob.job_url!,
      finalUrl: sampleJob.job_url!,
      title: 'Engineer - Acme',
      content: '<p>Open position at Acme with plenty of details to inspect.</p>',
    }),
  });
  assert.equal(res200.availability, 'valid');
  assert.equal(res200.persisted, false);
  assert.equal(mock200.writes.length, 0);

  console.log('test-job-link-verify-queue: all assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

