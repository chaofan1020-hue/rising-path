import assert from 'node:assert/strict';
import {
  buildUpstreamCompanyInsertRow,
  buildUpstreamCompanyTelemetryPatch,
  normalizeUpstreamSourceType,
} from '../src/lib/job-source-telemetry';

assert.equal(normalizeUpstreamSourceType(['official', 'workday']), 'workday');
assert.equal(normalizeUpstreamSourceType(['jibe']), 'jibe');
assert.equal(normalizeUpstreamSourceType(['official']), 'official');
assert.equal(normalizeUpstreamSourceType([]), 'official');
assert.equal(normalizeUpstreamSourceType(null), 'official');

const observedAt = '2026-12-23T03:00:00.000Z';

const amdRow = buildUpstreamCompanyInsertRow(
  {
    id: '2a2dfca8-0b6b-4eca-8590-4352259fe6ed',
    name: 'AMD',
    career_url: 'https://careers.amd.com/careers-home/',
    sources: ['jibe'],
    open_jobs: 1224,
    latest_run_status: 'failed',
    last_crawl_error: 'RuntimeError: All listing sources returned zero jobs. jibe: ConnectTimeout',
  },
  observedAt,
);
assert.ok(amdRow);
assert.equal(amdRow.company_name, 'AMD');
assert.equal(amdRow.source_type, 'jibe');
assert.equal(amdRow.source_basis, 'upstream_directory');
assert.equal(amdRow.detail_required, false);
assert.equal(amdRow.upstream_latest_run_status, 'failed');
assert.equal(amdRow.upstream_active_jobs, 1224);
assert.deepEqual(amdRow.official_hosts, ['careers.amd.com']);
assert.match(String(amdRow.upstream_snapshot_error), /ConnectTimeout/);

// Successful runs must clear upstream_snapshot_error.
const okPatch = buildUpstreamCompanyTelemetryPatch(
  {
    id: 'nxp-id',
    name: 'NXP Semiconductors',
    open_jobs: 826,
    latest_run_status: 'success',
    last_crawl_error: 'old error should not persist on success',
  },
  observedAt,
);
assert.equal(okPatch.upstream_snapshot_error, null);
assert.equal(okPatch.upstream_active_jobs, 826);

console.log('job source telemetry tests passed');
