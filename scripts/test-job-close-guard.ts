import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allowsLinkClose, shouldCloseAfterLinkFailure } from '../src/lib/job-link-health';

/**
 * Link evidence may close a job without upstream consent only in two cases:
 *   - the official page itself says the posting is closed/expired;
 *   - the row belongs to the ATS lane (stable source_key), where two 404s or a
 *     410 from the official posting URL are definitive and the next feed
 *     upsert can restore a false close.
 *
 * Legacy rows keep the upstream veto. The 2026-11-25 incident (1,914 link
 * closes, 25 of them still OPEN upstream) came from the legacy lane, and those
 * rows are not re-upserted when they reappear.
 */
assert.equal(allowsLinkClose(false, 'absent'), false, 'no link signal -> no close');
assert.equal(allowsLinkClose(false, 'open'), false);
assert.equal(allowsLinkClose(false, 'unknown'), false);
assert.equal(
  allowsLinkClose(true, 'open'),
  false,
  'legacy row: upstream still OPEN must veto the close',
);
assert.equal(allowsLinkClose(true, 'unknown'), false, 'legacy row: unverifiable upstream must not close');
assert.equal(allowsLinkClose(true, 'absent'), true, 'upstream no longer lists it -> close is consistent');
assert.equal(
  allowsLinkClose(true, 'open', { atsLane: true }),
  true,
  'ATS row: repeated 404/410 is definitive even while a stale upstream row says OPEN',
);
assert.equal(
  allowsLinkClose(true, 'unknown', { atsLane: true }),
  true,
  'ATS row close does not depend on an extra upstream round trip',
);
assert.equal(
  allowsLinkClose(true, 'open', { explicitClosedPage: true }),
  true,
  'official page says expired -> close regardless of lane',
);
assert.equal(
  allowsLinkClose(true, 'open', { explicitClosedPage: true, atsLane: true }),
  true,
);

/** The gate is only meaningful if the worker actually calls it. */
const maintenance = fs.readFileSync(path.join(process.cwd(), 'src/lib/job-maintenance.ts'), 'utf8');
assert.match(maintenance, /allowsLinkClose\(shouldClose, verdict, \{/);
assert.match(maintenance, /explicitClosedPage/);
assert.match(maintenance, /atsLane: Boolean\(job\.source_key\)/);
assert.match(maintenance, /fetchJobForSyncRetry\(/);
assert.match(maintenance, /if \(allowedToClose\) \{/);
assert.ok(
  !/if \(shouldClose\) \{\s*const \{ error: closeError \}/.test(maintenance),
  'the raw shouldClose flag must not gate the jobs update',
);

/** A 404 still needs two observations; a 410 closes immediately. */
assert.equal(shouldCloseAfterLinkFailure({ httpStatus: 404, previousFailures: 0 }), false);
assert.equal(shouldCloseAfterLinkFailure({ httpStatus: 404, previousFailures: 1 }), true);
assert.equal(shouldCloseAfterLinkFailure({ httpStatus: 410 }), true);
assert.equal(shouldCloseAfterLinkFailure({ httpStatus: 200 }), false);
assert.equal(shouldCloseAfterLinkFailure({ httpStatus: null, explicitClosed: true }), true);

console.log('job close guard tests passed');
