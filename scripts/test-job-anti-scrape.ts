import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_MAX_USER_LISTING_OFFSET,
  MAX_ADMIN_LISTING_OFFSET,
  enforceAuthJobRateLimit,
  extractRequestedListingOffset,
  isAuthJobRateLimitEnabled,
  resolveMaxListingOffset,
} from '../src/lib/job-anti-scrape';

async function main() {
  const prevOffsetEnv = process.env.JOBS_MAX_USER_OFFSET;
  const prevRateEnv = process.env.JOBS_AUTH_RATE_LIMIT;
  const prevDevRateEnv = process.env.AUTH_DEV_RATE_LIMITS;

  try {
    // 1. Offset limits for normal users vs admins
    delete process.env.JOBS_MAX_USER_OFFSET;
    assert.equal(resolveMaxListingOffset('user'), DEFAULT_MAX_USER_LISTING_OFFSET);
    assert.equal(resolveMaxListingOffset('admin'), MAX_ADMIN_LISTING_OFFSET);

    process.env.JOBS_MAX_USER_OFFSET = '3500';
    assert.equal(resolveMaxListingOffset('user'), 3500);
    process.env.JOBS_MAX_USER_OFFSET = 'invalid';
    assert.equal(resolveMaxListingOffset('user'), DEFAULT_MAX_USER_LISTING_OFFSET);
    delete process.env.JOBS_MAX_USER_OFFSET;

    // 2. Offset extraction from offset / page / limit params
    assert.equal(extractRequestedListingOffset(new URLSearchParams('offset=2000&limit=20')), 2000);
    assert.equal(extractRequestedListingOffset(new URLSearchParams('offset=2001&limit=20')), 2001);
    assert.equal(extractRequestedListingOffset(new URLSearchParams('page=101&limit=20')), 2000);
    assert.equal(extractRequestedListingOffset(new URLSearchParams('page=102&limit=20')), 2020);
    assert.equal(extractRequestedListingOffset(new URLSearchParams('page=1&limit=40')), 0);
    assert.equal(extractRequestedListingOffset(new URLSearchParams('')), 0);

    // 3. Rollback switch for logged-in job rate limiting
    delete process.env.JOBS_AUTH_RATE_LIMIT;
    assert.equal(isAuthJobRateLimitEnabled(), true);
    process.env.JOBS_AUTH_RATE_LIMIT = 'false';
    assert.equal(isAuthJobRateLimitEnabled(), false);
    assert.equal(await enforceAuthJobRateLimit('user-disabled', 'detail'), null);
    process.env.JOBS_AUTH_RATE_LIMIT = 'true';
    assert.equal(isAuthJobRateLimitEnabled(), true);

    // 4. Logged-in user detail burst rate limit (40 / 60s allowed, 41st returns 429)
    process.env.AUTH_DEV_RATE_LIMITS = 'true';
    const userA = `test-user-a-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const userB = `test-user-b-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    for (let i = 1; i <= 40; i += 1) {
      const blocked = await enforceAuthJobRateLimit(userA, 'detail');
      assert.equal(blocked, null, `detail request #${i} should be allowed`);
    }
    const blocked41 = await enforceAuthJobRateLimit(userA, 'detail');
    assert.ok(blocked41, '41st detail request within 60s must return 429');
    assert.equal(blocked41.status, 429);
    assert.ok(Number(blocked41.headers.get('Retry-After')) >= 1);
    const body = await blocked41.json();
    assert.equal(body.code, 'RATE_LIMITED');

    // Separate user is unaffected
    assert.equal(await enforceAuthJobRateLimit(userB, 'detail'), null);

    // 5. SSE routes carry `no-transform` + `X-Accel-Buffering: no` for Cloudflare compatibility
    for (const rel of [
      'src/app/api/interview/chat/route.ts',
      'src/app/api/interview/summary/route.ts',
    ]) {
      const src = readFileSync(join(process.cwd(), rel), 'utf8');
      assert.ok(src.includes('no-cache, no-transform'), `${rel} must include Cache-Control: no-cache, no-transform`);
      assert.ok(src.includes("'X-Accel-Buffering': 'no'"), `${rel} must include X-Accel-Buffering: no`);
    }

    console.log('job anti-scrape & SSE header tests passed');
  } finally {
    if (prevOffsetEnv === undefined) delete process.env.JOBS_MAX_USER_OFFSET;
    else process.env.JOBS_MAX_USER_OFFSET = prevOffsetEnv;

    if (prevRateEnv === undefined) delete process.env.JOBS_AUTH_RATE_LIMIT;
    else process.env.JOBS_AUTH_RATE_LIMIT = prevRateEnv;

    if (prevDevRateEnv === undefined) delete process.env.AUTH_DEV_RATE_LIMITS;
    else process.env.AUTH_DEV_RATE_LIMITS = prevDevRateEnv;
  }
}

void main();
