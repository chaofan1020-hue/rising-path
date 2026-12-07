import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { consumeAuthRateLimit } from '@/lib/auth-security';

/**
 * 公开详情页的限流：10 次/分钟/IP（决策 D2 / E1）。
 *
 * 只对未登录请求生效——登录用户走 requireJobAccess 正常放行，不占这个桶。
 * 生产用数据库限流表（consume_auth_rate_limit），本地开发默认不限；
 * 要验证 429 就给开发进程加 AUTH_DEV_RATE_LIMITS=true。
 */
const PUBLIC_JOB_LIMIT = 10;
const PUBLIC_JOB_WINDOW_SECONDS = 60;
const PUBLIC_JOB_BLOCK_SECONDS = 60;

export function publicJobClientIp(request: NextRequest): string {
  // nginx 用 $remote_addr 覆盖写 X-Real-IP，客户端伪造不了，优先用它。
  const real = request.headers.get('x-real-ip')?.trim();
  if (real) return real;
  // 没有 X-Real-IP 时取 X-Forwarded-For 的**最后**一跳：前面的值是客户端
  // 自己带的，取第一段等于把限流 key 交给调用方随便伪造。
  const forwarded = request.headers.get('x-forwarded-for') ?? '';
  const hops = forwarded
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  const lastHop = hops[hops.length - 1];
  if (lastHop) return lastHop;
  return 'unknown';
}

export async function enforcePublicJobRateLimit(request: NextRequest): Promise<NextResponse | null> {
  const ip = publicJobClientIp(request);
  // consumeAuthRateLimit 对 "...:unknown" 是直接放行的（登录限流拿不到 IP 时
  // 宁可放过也不能误封）。公开接口不能继承这个行为，否则没有代理头的部署
  // 等于完全不限流——退化成一个共享桶，宁可误伤也不能敞开。
  const key = ip === 'unknown' ? 'public-job-detail:no-ip' : `public-job-detail:${ip}`;
  const { allowed, retryAfterSeconds } = await consumeAuthRateLimit(
    key,
    PUBLIC_JOB_LIMIT,
    PUBLIC_JOB_WINDOW_SECONDS,
    PUBLIC_JOB_BLOCK_SECONDS,
  );
  if (allowed) return null;

  return NextResponse.json(
    { error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' },
    {
      status: 429,
      headers: {
        'Retry-After': String(Math.max(1, retryAfterSeconds)),
        'Cache-Control': 'no-store',
      },
    },
  );
}
