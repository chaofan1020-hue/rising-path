import crypto from 'node:crypto';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { validatePassword } from '@/lib/auth-shared';
import { isCaptchaEnabled, verifyAltchaPayload } from '@/lib/altcha';

export { validatePassword };

interface LocalBucket {
  count: number;
  resetAt: number;
  blockedUntil: number;
}

interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

const localBuckets = new Map<string, LocalBucket>();
const MAX_LOCAL_BUCKETS = 10_000;

function isProductionEnvironment(): boolean {
  return process.env.NODE_ENV === 'production';
}

function shouldUseDevelopmentRateLimits(): boolean {
  return process.env.AUTH_DEV_RATE_LIMITS === 'true';
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Normalize codes copied from email clients without weakening validation.
 * NFKC converts full-width digits to ASCII; whitespace and visual separators
 * are removed before the route enforces the final six-digit format.
 */
export function normalizeOtpToken(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/[\s-]/g, '');
}

/** Supabase can be configured with a six-to-twelve digit email OTP. */
export function isValidOtpToken(token: string): boolean {
  return /^\d{6,12}$/.test(token);
}

export function hashRateLimitKey(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function consumeLocalRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  blockSeconds: number
): RateLimitResult {
  const now = Date.now();
  const current = localBuckets.get(key);
  const windowMs = windowSeconds * 1000;

  if (!current || current.resetAt <= now) {
    localBuckets.set(key, {
      count: 1,
      resetAt: now + windowMs,
      blockedUntil: 0,
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (current.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((current.blockedUntil - now) / 1000),
    };
  }

  current.count += 1;
  if (current.count > limit) {
    current.blockedUntil = now + blockSeconds * 1000;
    return { allowed: false, retryAfterSeconds: blockSeconds };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Use the database-backed limiter when its migration is present. The local
 * limiter keeps development usable before migrations are applied; production
 * fails closed if the durable limiter cannot be reached.
 */
export async function consumeAuthRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  blockSeconds: number
): Promise<RateLimitResult> {
  const keyHash = hashRateLimitKey(key);

  // Development requests are unlimited by default so repeated local testing
  // cannot lock a developer out for an hour. Set AUTH_DEV_RATE_LIMITS=true
  // when you need to exercise the throttling behavior locally.
  if (!isProductionEnvironment() && !shouldUseDevelopmentRateLimits()) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  // Keep the opt-in development limiter in this process. A shared test
  // database must not make one teammate's local requests block everyone else.
  if (!isProductionEnvironment()) {
    if (key.endsWith(':unknown')) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (localBuckets.size > MAX_LOCAL_BUCKETS) {
      localBuckets.clear();
    }
    return consumeLocalRateLimit(keyHash, limit, windowSeconds, blockSeconds);
  }

  try {
    const serviceClient = getSupabaseClient();
    const { data, error } = await serviceClient.rpc('consume_auth_rate_limit', {
      p_key_hash: keyHash,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_block_seconds: blockSeconds,
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (!error && row && typeof row.allowed === 'boolean') {
      return {
        allowed: row.allowed,
        retryAfterSeconds: Number(row.retry_after_seconds) || 0,
      };
    }
  } catch (error) {
    console.error('[Auth] Persistent rate limiter unavailable:', error);
  }

  if (isProductionEnvironment()) {
    return { allowed: false, retryAfterSeconds: 300 };
  }

  return { allowed: false, retryAfterSeconds: 300 };
}

export async function verifyCaptchaToken(token: unknown): Promise<boolean> {
  if (!isCaptchaEnabled()) return true;
  try {
    return await verifyAltchaPayload(token);
  } catch (error) {
    console.error('[Auth] ALTCHA verification failed:', error);
    return false;
  }
}

export async function captchaErrorIfInvalid(token: unknown): Promise<string | null> {
  if (await verifyCaptchaToken(token)) return null;
  return '请先完成人机验证';
}

export function authErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return '请求失败，请稍后重试';
  const message = error.message.toLowerCase();
  if (message.includes('invalid login credentials')) return '邮箱或密码不正确';
  if (message.includes('email not confirmed')) return '请先完成邮箱验证';
  if (message.includes('signups not allowed for otp')) {
    return '该邮箱尚未注册，请先使用“创建账户”完成注册';
  }
  if (message.includes('user already registered')) return '该邮箱已注册，请直接登录';
  if (
    message.includes('error sending confirmation email') ||
    message.includes('error sending email') ||
    message.includes('smtp')
  ) {
    return '验证邮件发送失败，请稍后重试；若持续失败请检查 Supabase SMTP 配置';
  }
  if (message.includes('password')) return '密码不符合安全要求';
  // GoTrue 对同一邮箱的发信冷却（默认 60s）回的是
  // "For security purposes, you can only request this after N seconds."，
  // 不解析就会落到「请求失败，请稍后重试」，用户不知道要等多久。
  if (message.includes('for security purposes')) {
    const wait = /after (\d+) seconds?/.exec(message);
    return wait ? `刚发过一封邮件，请等 ${wait[1]} 秒后再试` : '刚发过一封邮件，请稍后再试';
  }
  if (
    message.includes('rate limit') ||
    message.includes('too many requests') ||
    message.includes('too many request')
  ) {
    return '请求过于频繁，请稍后再试';
  }
  if (
    message.includes('invalid') ||
    message.includes('expired') ||
    message.includes('otp') ||
    message.includes('token')
  ) {
    return '验证码无效或已过期，请重新发送';
  }
  return '请求失败，请稍后重试';
}

export function isAuthRateLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const status = 'status' in error ? Number(error.status) : 0;
  const message = 'message' in error && typeof error.message === 'string'
    ? error.message.toLowerCase()
    : '';
  return status === 429 || message.includes('rate limit') || message.includes('too many request');
}
