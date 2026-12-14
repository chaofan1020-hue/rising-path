import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { getClientIp } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';

/**
 * 未登录访客浏览岗位上限（决策 D2）：
 * 首页与工作台默认放行前 20 条真实岗位及对应词表/详情（按 IP 限流）；
 * 翻到第 21 条起必须返回 401 AUTH_REQUIRED，引导用户登录/注册。
 */
export const GUEST_JOB_PREVIEW_LIMIT = 20;

export type GuestJobRateBucket = 'list' | 'facets' | 'detail';

const GUEST_RATE_LIMITS: Record<GuestJobRateBucket, { limit: number; windowSeconds: number; blockSeconds: number }> = {
  list: { limit: 60, windowSeconds: 60, blockSeconds: 60 },
  facets: { limit: 60, windowSeconds: 60, blockSeconds: 60 },
  detail: { limit: 30, windowSeconds: 60, blockSeconds: 60 },
};

export function isGuestJobBrowseEnabled(): boolean {
  const raw = process.env.GUEST_JOB_BROWSE ?? 'true';
  return raw !== '0' && raw.toLowerCase() !== 'false';
}

export async function enforceGuestJobRateLimit(
  request: NextRequest,
  bucket: GuestJobRateBucket,
): Promise<NextResponse | null> {
  const ip = getClientIp(request);
  const key = ip === 'unknown' ? `guest-job-${bucket}:no-ip` : `guest-job-${bucket}:${ip}`;
  const policy = GUEST_RATE_LIMITS[bucket];
  const { allowed, retryAfterSeconds } = await consumeAuthRateLimit(
    key,
    policy.limit,
    policy.windowSeconds,
    policy.blockSeconds,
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

export type GuestListWindowResult =
  | { allowed: true; clampedParams: URLSearchParams; guestLimit: number; offset: number }
  | { allowed: false };

export function resolveGuestListWindow(searchParams: URLSearchParams): GuestListWindowResult {
  const rawLimit = Number.parseInt(searchParams.get('limit') || '40', 10);
  const requestedLimit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 40;

  const offsetRaw = searchParams.get('offset');
  const parsedOffset = offsetRaw !== null && /^\d+$/.test(offsetRaw.trim())
    ? Number.parseInt(offsetRaw.trim(), 10)
    : Number.NaN;
  const pageRaw = searchParams.get('page');
  const parsedPage = pageRaw !== null && /^\d+$/.test(pageRaw.trim())
    ? Number.parseInt(pageRaw.trim(), 10)
    : Number.NaN;

  let offset = 0;
  if (Number.isFinite(parsedOffset) && parsedOffset >= 0) {
    offset = parsedOffset;
  } else if (Number.isFinite(parsedPage) && parsedPage >= 1) {
    offset = (parsedPage - 1) * requestedLimit;
  }

  if (offset >= GUEST_JOB_PREVIEW_LIMIT) {
    return { allowed: false };
  }

  const guestLimit = Math.min(requestedLimit, GUEST_JOB_PREVIEW_LIMIT - offset);
  const clampedParams = new URLSearchParams(searchParams);
  clampedParams.set('offset', String(offset));
  clampedParams.set('limit', String(guestLimit));
  if (Number.isFinite(parsedPage) && parsedPage >= 1) {
    clampedParams.delete('page');
  }

  return { allowed: true, clampedParams, guestLimit, offset };
}
