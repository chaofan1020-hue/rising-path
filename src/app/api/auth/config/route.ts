import { NextResponse } from 'next/server';
import { getSupabaseCredentials } from '@/storage/database/supabase-client';
import { isCaptchaEnabled } from '@/lib/altcha';
import { isLocalDevAuthEnabled } from '@/lib/dev-auth';

/**
 * 暴露 Supabase 公共配置给浏览器端初始化客户端。
 * anon key 是公开凭证，允许前端调用 Auth / 公开表等接口。
 */
const PUBLIC_CONFIG_CACHE = 'public, max-age=60, s-maxage=60, stale-while-revalidate=300';

type OAuthProvidersState = {
  google: boolean;
  github: boolean;
};

let providersCache: { expiresAt: number; value: OAuthProvidersState } | null = null;

async function readEnabledProviders(url: string, anonKey: string): Promise<OAuthProvidersState | null> {
  if (providersCache && providersCache.expiresAt > Date.now()) {
    return providersCache.value;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/settings`, {
      headers: { apikey: anonKey },
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as { external?: { google?: boolean; github?: boolean } };
    const value: OAuthProvidersState = {
      google: Boolean(json.external?.google),
      github: Boolean(json.external?.github),
    };
    providersCache = { expiresAt: Date.now() + 60_000, value };
    return value;
  } catch {
    return null;
  }
}

export async function GET() {
  const devAuth = isLocalDevAuthEnabled();
  try {
    const { url, anonKey } = getSupabaseCredentials();
    const providers = await readEnabledProviders(url, anonKey);
    return NextResponse.json(
      {
        url,
        anonKey,
        captchaEnabled: isCaptchaEnabled(),
        devAuth,
        ...(providers ? { providers } : {}),
      },
      { headers: { 'Cache-Control': PUBLIC_CONFIG_CACHE } },
    );
  } catch (error) {
    if (devAuth) {
      return NextResponse.json(
        { url: '', anonKey: '', captchaEnabled: false, devAuth: true },
        { headers: { 'Cache-Control': PUBLIC_CONFIG_CACHE } },
      );
    }
    console.error('[Auth] Public Supabase config unavailable:', error);
    return NextResponse.json({ error: 'Supabase 配置缺失' }, { status: 500 });
  }
}
