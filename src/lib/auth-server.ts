import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  createLocalDevUser,
  hasLocalDevAuthHeader,
  isLocalDevAccessToken,
  isLocalDevAuthEnabled,
  resolveLocalDevUserId,
} from '@/lib/dev-auth';
import { pickLocale, resolveRequestLocale, type AppLocale, type LocaleRequestLike } from '@/lib/request-locale';

export interface AuthContext {
  user: User;
  accessToken: string;
  client: SupabaseClient;
}

export type AccessTokenValidationResult =
  | { status: 'valid'; user: User }
  | { status: 'invalid' }
  | { status: 'transient_error'; error: unknown };

// 短 TTL 校验缓存 + 并发合流：同一次页面刷新并发 6–9 个 API 共享同一次 getUser(token)，
// 并在最多 30 秒内（绝不超过 JWT 自身 exp）复用已通过验证的 User，消除重复跨洋 RTT。
const AUTH_CACHE_TTL_MS = 30_000;
const AUTH_CACHE_MAX_ENTRIES = 500;
const authUserCache = new Map<string, { user: User; expiresAt: number }>();
const authInFlight = new Map<string, Promise<AccessTokenValidationResult>>();

function tokenCacheKey(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function jwtExpiresAtMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
    const exp = Number(payload?.exp);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

function isExplicitAuthRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { status?: unknown; code?: unknown; message?: unknown; name?: unknown };
  const status = Number(err.status);
  if (status === 400 || status === 401 || status === 403) return true;
  if (status >= 500) return false;
  const msg = String(err.message || '').toLowerCase();
  const code = String(err.code || '').toLowerCase();
  if (/fetch failed|timeout|econnreset|econnrefused|enotfound|etimedout|socket|network|upstream|502|503|504/.test(msg)) {
    return false;
  }
  return /invalid jwt|expired|bad_jwt|session_not_found|user_not_found|invalid claim|token is expired|unauthorized/.test(msg)
    || /bad_jwt|session_not_found|user_not_found|invalid_credentials/.test(code);
}

export async function validateAccessTokenUser(accessToken: string): Promise<AccessTokenValidationResult> {
  const token = accessToken.trim();
  if (!token) return { status: 'invalid' };

  const now = Date.now();
  const expMs = jwtExpiresAtMs(token);
  if (expMs !== null && expMs <= now) {
    return { status: 'invalid' };
  }

  const key = tokenCacheKey(token);
  const cached = authUserCache.get(key);
  if (cached) {
    if (cached.expiresAt > now) {
      return { status: 'valid', user: cached.user };
    }
    authUserCache.delete(key);
  }

  const pending = authInFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<AccessTokenValidationResult> => {
    try {
      const client = getSupabaseClient(token);
      const { data, error } = await client.auth.getUser(token);
      if (error) {
        if (isExplicitAuthRejection(error)) return { status: 'invalid' };
        console.warn('[Auth] Transient Supabase getUser error:', error);
        return { status: 'transient_error', error };
      }
      if (!data?.user) return { status: 'invalid' };

      const cacheUntil = expMs !== null
        ? Math.min(Date.now() + AUTH_CACHE_TTL_MS, expMs - 1000)
        : Date.now() + AUTH_CACHE_TTL_MS;
      if (cacheUntil > Date.now()) {
        if (authUserCache.size >= AUTH_CACHE_MAX_ENTRIES) {
          const oldestKey = authUserCache.keys().next().value;
          if (oldestKey) authUserCache.delete(oldestKey);
        }
        authUserCache.set(key, { user: data.user, expiresAt: cacheUntil });
      }
      return { status: 'valid', user: data.user };
    } catch (error) {
      console.warn('[Auth] Failed to validate access token (transient):', error);
      return { status: 'transient_error', error };
    } finally {
      authInFlight.delete(key);
    }
  })();

  authInFlight.set(key, task);
  return task;
}

export function getBearerToken(request: Request): string | null {
  const value = request.headers.get('authorization');
  if (!value || !value.startsWith('Bearer ')) return null;
  const token = value.slice('Bearer '.length).trim();
  return token || null;
}

export async function getAuthContext(request: NextRequest): Promise<AuthContext | null> {
  const accessToken = getBearerToken(request);
  if (isLocalDevAuthEnabled() && (hasLocalDevAuthHeader(request) || isLocalDevAccessToken(accessToken))) {
    try {
      const client = getSupabaseClient();
      const userId = await resolveLocalDevUserId(client);
      return {
        user: createLocalDevUser(userId),
        accessToken: accessToken || 'local-dev',
        client,
      };
    } catch (error) {
      console.error('[Auth] Local dev auth failed:', error);
      return null;
    }
  }
  if (!accessToken) return null;

  const validated = await validateAccessTokenUser(accessToken);
  if (validated.status !== 'valid') return null;
  return {
    user: validated.user,
    accessToken,
    client: getSupabaseClient(accessToken),
  };
}

// 默认文案用英文：未登录访客看到的界面默认就是英文，中文提示会在英文 UI 里非常突兀。
// 同时带上稳定的 code，前端可以按 code 做本地化，不必依赖服务端文案。
export function unauthorizedResponse(
  messageOrRequest?: string | Request | LocaleRequestLike | null,
  explicitLocale?: AppLocale,
): NextResponse {
  let message: string;
  if (typeof messageOrRequest === 'string') {
    message = messageOrRequest;
  } else {
    const locale = explicitLocale ?? resolveRequestLocale(messageOrRequest ?? null);
    message = pickLocale(locale, {
      en: 'Sign in required',
      'zh-TW': '請先登入',
      'zh-CN': '请先登录',
    });
  }
  return NextResponse.json({ error: message, code: 'AUTH_REQUIRED' }, { status: 401 });
}

export function getClientIp(request: Request): string {
  const normalizeIp = (value: string | null): string => {
    const ip = value?.trim();
    if (!ip || ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1') {
      return 'unknown';
    }
    return ip;
  };
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return normalizeIp(forwarded.split(',')[0] ?? null);
  return normalizeIp(request.headers.get('x-real-ip'));
}

export function getAuthRedirectOrigin(request: NextRequest): string {
  const isProductionLike =
    process.env.NODE_ENV === 'production';
  const configuredOrigin = process.env.AUTH_SITE_URL?.trim();
  if (configuredOrigin) {
    let parsed: URL;
    try {
      parsed = new URL(configuredOrigin);
    } catch {
      throw new Error('AUTH_SITE_URL must be a valid http(s) URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('AUTH_SITE_URL must be a valid http(s) URL');
    }

    const isLoopback =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '0.0.0.0';
    if (isProductionLike && isLoopback) {
      throw new Error('AUTH_SITE_URL must be a public test or production URL');
    }
    // When developing from another device, prefer the host used by that
    // device over a local-only AUTH_SITE_URL such as localhost.
    if (!isProductionLike && isLoopback) {
      const requestHostname = request.nextUrl.hostname;
      const requestIsLoopback =
        requestHostname === 'localhost' ||
        requestHostname === '127.0.0.1' ||
        requestHostname === '::1' ||
        // 自定义 server.ts 监听 0.0.0.0 时，NextRequest 会把请求主机解析成
        // 0.0.0.0；它同样是本机，不能因此把 redirect origin 换成不可达的地址。
        requestHostname === '0.0.0.0';
      if (!requestIsLoopback) return request.nextUrl.origin;
    }
    return parsed.origin;
  }

  if (isProductionLike) {
    throw new Error('AUTH_SITE_URL is required in production');
  }

  return request.nextUrl.origin;
}
