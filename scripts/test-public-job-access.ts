import assert from 'node:assert/strict';

import { NextRequest } from 'next/server';

import { consumeAuthRateLimit } from '../src/lib/auth-security';
import { isPublicJobDetailEnabled } from '../src/lib/public-job-flag';
import { publicJobClientIp } from '../src/lib/public-job-rate-limit';

// 开关默认关闭，显式开 1/true 才放行；两边可以独立配置
delete process.env.PUBLIC_JOB_DETAIL;
delete process.env.NEXT_PUBLIC_PUBLIC_JOB_DETAIL;
assert.equal(isPublicJobDetailEnabled(), false);

process.env.PUBLIC_JOB_DETAIL = '1';
assert.equal(isPublicJobDetailEnabled(), true);

delete process.env.PUBLIC_JOB_DETAIL;
process.env.NEXT_PUBLIC_PUBLIC_JOB_DETAIL = 'true';
assert.equal(isPublicJobDetailEnabled(), true);

process.env.NEXT_PUBLIC_PUBLIC_JOB_DETAIL = '0';
assert.equal(isPublicJobDetailEnabled(), false);

// 取 IP：X-Real-IP 由 nginx 覆盖写，优先；否则取 XFF 最后一跳，防伪造
function requestWith(headers: Record<string, string>): NextRequest {
  return new NextRequest('https://liorvix.com/api/jobs/1', { headers });
}
assert.equal(publicJobClientIp(requestWith({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.2.3.4' })), '9.9.9.9');
assert.equal(publicJobClientIp(requestWith({ 'x-forwarded-for': '1.2.3.4, 9.9.9.9' })), '9.9.9.9');
assert.equal(publicJobClientIp(requestWith({})), 'unknown');

// 限流：同一 IP 前 10 次放行，第 11 次拒绝；另一个 IP 不受影响
async function main() {
  process.env.AUTH_DEV_RATE_LIMITS = 'true';
  const key = `public-job-detail:198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  for (let i = 1; i <= 10; i += 1) {
    const result = await consumeAuthRateLimit(key, 10, 60, 60);
    assert.equal(result.allowed, true, `第 ${i} 次应放行`);
  }
  const blocked = await consumeAuthRateLimit(key, 10, 60, 60);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);

  const other = await consumeAuthRateLimit(`${key}-other`, 10, 60, 60);
  assert.equal(other.allowed, true);

  console.log('public job access tests passed');
}

void main();
