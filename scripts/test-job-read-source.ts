/**
 * Contract tests for the v3 read switch (plan R23 / 方案 A only).
 *
 * Cutting reads over to `jobs_v3` is only coherent if *every* user-facing read
 * goes through `jobReadTable()` and *no* write/worker path does. Otherwise the
 * flag moves the catalog to v3 while favorites, interviews or the AI matcher
 * keep reading `jobs` — and any shadow lag turns into two different answers.
 *
 * Run: npx tsx scripts/test-job-read-source.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { jobListingReadTable, jobReadTable } from '../src/lib/job-read-source';

// 1) Env contract: v3 is the default (C6 dropped public.jobs), `jobs` is the
//    explicit rollback while the archived table still exists.
assert.equal(jobReadTable({}), 'jobs_v3');
assert.equal(jobReadTable({ JOBS_READ_SOURCE: '' }), 'jobs_v3');
assert.equal(jobReadTable({ JOBS_READ_SOURCE: 'jobs' }), 'jobs');
assert.equal(jobReadTable({ JOBS_READ_SOURCE: 'v3' }), 'jobs_v3');
assert.equal(jobReadTable({ JOBS_READ_SOURCE: ' JOBS_V3 ' }), 'jobs_v3');
assert.equal(jobReadTable({ JOBS_READ_SOURCE: 'jobs_listing' }), 'jobs_v3');
assert.equal(jobListingReadTable({}), 'jobs_listing_v3');
assert.equal(jobListingReadTable({ JOBS_READ_SOURCE: 'jobs' }), 'jobs_listing');
assert.equal(jobListingReadTable({ JOBS_READ_SOURCE: 'v3' }), 'jobs_listing_v3');

// 1b) After C6 the physical table is gone, so nothing in src/ may name it.
//     Everything must go through jobReadTable() / jobWriteTable().
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [full] : [];
  });
}
const hardcodedRead = walk(path.join(process.cwd(), 'src'))
  .filter((file) => /\.from\(\s*['"]jobs['"]\s*\)/.test(fs.readFileSync(file, 'utf8')))
  .map((file) => path.relative(process.cwd(), file));
assert.deepEqual(hardcodedRead, [], 'no file may read public.jobs by name after C6');

// 1c) PostgREST embeds resolve by target table name, so a leftover
//     `jobs!inner(...)`, `jobs(...)` or `jobs (...)` select breaks the whole
//     query with PGRST200 instead of failing loudly. They must be aliased.
const stripComments = (source: string) =>
  source
    .split('\n')
    .map((line) => line.replace(/(^|[^:])\/\/.*$/u, '$1'))
    .join('\n');
const embedRefs = walk(path.join(process.cwd(), 'src'))
  .filter((file) =>
    /(?<![:\w.'"])jobs\s*(?:![a-zA-Z_]+)?\s*\(/u.test(stripComments(fs.readFileSync(file, 'utf8'))),
  )
  .map((file) => path.relative(process.cwd(), file));
assert.deepEqual(embedRefs, [], 'embedded selects must alias jobs:jobs_v3(...)');
// 2) User-facing reads must follow the switch.
const mustFollowSwitch = [
  'src/app/api/jobs/route.ts',
  'src/app/api/jobs/[id]/route.ts',
  'src/app/api/jobs/stats/route.ts',
  'src/app/api/jobs/companies/route.ts',
  'src/app/api/jobs/search-jd/route.ts',
  'src/app/api/favorites/route.ts',
  'src/app/api/applications/route.ts',
  'src/app/api/dashboard/route.ts',
  'src/app/api/personality/assessment/route.ts',
  'src/app/api/application/prefill/route.ts',
  'src/app/api/application/prefill-feedback/route.ts',
  'src/app/api/ai/match/route.ts',
  'src/app/api/ai/match/feedback/route.ts',
  'src/app/api/ai/optimize/route.ts',
  'src/app/api/ai/optimize/score/route.ts',
  'src/app/api/interview/chat/route.ts',
  'src/app/api/interview/jobs/route.ts',
  'src/app/api/interview/asr/route.ts',
  'src/lib/interview-asr-ws-server.ts',
  'src/lib/interview-tts-ws-server.ts',
];
for (const rel of mustFollowSwitch) {
  const source = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  assert.ok(
    source.includes('.from(jobReadTable())') || source.includes('from(jobListingReadTable())') || source.includes(': jobReadTable()'),
    `${rel} must read through jobReadTable() so the read switch is complete`,
  );
}

// 3) Writes and lifecycle workers must never follow the read switch: flipping
//    JOBS_READ_SOURCE=v3 must not redirect an upsert/update into a table the
//    caller only meant to read. They go through jobWriteTable() instead.
const mustStayOnWriteTable = [
  'src/lib/job-sync.ts',
  'src/lib/jobs-feed.ts',
  'src/lib/job-sync-failure-worker.ts',
  'src/lib/job-ttl-worker.ts',
  'src/lib/job-maintenance.ts',
  'src/lib/official-details-worker.ts',
  'src/lib/job-connectors/sync.ts',
  'src/app/api/jobs/batch/route.ts',
];
for (const rel of mustStayOnWriteTable) {
  const source = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  assert.ok(
    !source.includes('jobReadTable'),
    `${rel} writes or runs lifecycle maintenance; it must not follow the read switch`,
  );
}

// The open/close route is mixed on purpose: it reads the job through the
// switch, but its close write goes through the *write* switch, so flipping
// JOBS_READ_SOURCE cannot redirect the close into a read-only table.
const openRoute = fs.readFileSync(path.join(process.cwd(), 'src/app/api/jobs/[id]/open/route.ts'), 'utf8');
assert.ok(openRoute.includes('.from(jobReadTable())'), 'open route read must follow the switch');
assert.ok(openRoute.includes('.from(jobWriteTable())'), 'open route close write must follow the write switch');
assert.ok(!/\.from\('jobs'\)/.test(openRoute), 'open route must not name public.jobs directly');

// 0163 backfilled the ~99k historical closed rows into jobs_v3 and made the two
// tables dual-write, so the archive no longer needs its own read path. Keeping
// one would split the catalogue across two tables again.
const listingRoute = fs.readFileSync(path.join(process.cwd(), 'src/app/api/jobs/route.ts'), 'utf8');
assert.ok(
  !listingRoute.includes("archiveQuery ? 'jobs'"),
  'archive must follow JOBS_READ_SOURCE now that 0163 backfilled closed rows',
);
assert.ok(
  !/status === 'closed' \|\| status === 'all'/.test(listingRoute),
  'archive branch must be gone; status=closed|all reads the same table as the default list',
);

// 4) The switch itself must read env lazily, so one restart can flip it.
const helper = fs.readFileSync(path.join(process.cwd(), 'src/lib/job-read-source.ts'), 'utf8');
assert.ok(helper.includes("env.JOBS_READ_SOURCE"), 'helper must read JOBS_READ_SOURCE per call');
assert.ok(!/const\s+\w+\s*=\s*process\.env\.JOBS_READ_SOURCE/.test(helper), 'helper must not capture the flag at module load');

console.log('job read source contract ok');