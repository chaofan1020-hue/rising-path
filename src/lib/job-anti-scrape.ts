import { NextResponse } from 'next/server';

import { consumeAuthRateLimit } from '@/lib/auth-security';

/**
 * 已登录账号防批量拖库保护（Stage P3-2）：
 * 1. 普通登录用户单次筛选最大翻页偏移量收紧至 2,000（相当于 100 页×20 条，真求职者不会不改条件翻百页，
 *    但可彻底阻断脚本翻全库 62 万岗）；管理员会话保留 5,000,000 不受影响。
 * 2. 对已登录普通用户增加宽松但有上限的突发 + 日额度频控，防止注册免费号高速扫列表/详情。
 *
 * 应急回滚开关：
 *   - JOBS_AUTH_RATE_LIMIT=false    关闭登录态频控
 *   - JOBS_MAX_USER_OFFSET=5000000  临时放宽普通用户最大翻页偏移
 */
export const DEFAULT_MAX_USER_LISTING_OFFSET = 2_000;
export const MAX_ADMIN_LISTING_OFFSET = 5_000_000;

export type AuthJobRateBucket = 'list' | 'detail';

interface RateWindowPolicy {
  suffix: string;
  limit: number;
  windowSeconds: number;
  blockSeconds: number;
}

const AUTH_JOB_POLICIES: Record<AuthJobRateBucket, readonly RateWindowPolicy[]> = {
  list: [
    { suffix: 'burst', limit: 60, windowSeconds: 60, blockSeconds: 60 },
    { suffix: 'daily', limit: 1_200, windowSeconds: 86_400, blockSeconds: 1_800 },
  ],
  detail: [
    { suffix: 'burst', limit: 40, windowSeconds: 60, blockSeconds: 60 },
    { suffix: 'daily', limit: 500, windowSeconds: 86_400, blockSeconds: 1_800 },
  ],
};

export function isAuthJobRateLimitEnabled(): boolean {
  const raw = (process.env.JOBS_AUTH_RATE_LIMIT ?? 'true').trim().toLowerCase();
  return raw !== '0' && raw !== 'false';
}

export function resolveMaxListingOffset(identityKind: 'user' | 'admin'): number {
  if (identityKind === 'admin') return MAX_ADMIN_LISTING_OFFSET;
  const raw = process.env.JOBS_MAX_USER_OFFSET?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 20 && parsed <= MAX_ADMIN_LISTING_OFFSET) {
      return parsed;
    }
  }
  return DEFAULT_MAX_USER_LISTING_OFFSET;
}

export function extractRequestedListingOffset(searchParams: URLSearchParams): number | null {
  const limitRaw = searchParams.get('limit');
  const requestedLimit = Number.parseInt(limitRaw || '40', 10);
  const pageLimit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 200) : 40;

  const offsetRaw = searchParams.get('offset');
  if (offsetRaw !== null && offsetRaw.trim() !== '') {
    const parsedOffset = Number.parseInt(offsetRaw.trim(), 10);
    if (Number.isFinite(parsedOffset)) return Math.max(parsedOffset, 0);
  }

  const pageRaw = searchParams.get('page');
  if (pageRaw !== null && /^\d+$/.test(pageRaw.trim())) {
    const parsedPage = Number.parseInt(pageRaw.trim(), 10);
    if (Number.isFinite(parsedPage) && parsedPage >= 1) {
      return (parsedPage - 1) * pageLimit;
    }
  }

  return 0;
}

export async function enforceAuthJobRateLimit(
  userId: string,
  bucket: AuthJobRateBucket,
): Promise<NextResponse | null> {
  if (!isAuthJobRateLimitEnabled()) return null;
  const safeId = userId.trim();
  if (!safeId) return null;

  const policies = AUTH_JOB_POLICIES[bucket];
  for (const policy of policies) {
    const key = `auth-job-${bucket}-${policy.suffix}:${safeId}`;
    const { allowed, retryAfterSeconds } = await consumeAuthRateLimit(
      key,
      policy.limit,
      policy.windowSeconds,
      policy.blockSeconds,
    );
    if (!allowed) {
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
  }

  return null;
}
