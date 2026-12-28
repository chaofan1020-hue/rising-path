import { NextRequest, NextResponse } from 'next/server';
import { getBearerToken, validateAccessTokenUser } from '@/lib/auth-server';
import { recordStudentSessionCheckThrottled } from '@/lib/student-activity';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export interface AuthMeResponse {
  authenticated: boolean;
  user: {
    id: string;
    email: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    preferredRegion: string | null;
  } | null;
  hasResume: boolean;
  onboardingCompleted: boolean;
}

const GUEST_RESPONSE: AuthMeResponse = {
  authenticated: false,
  user: null,
  hasResume: false,
  onboardingCompleted: false,
};

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * 统一认证状态接口（唯一前端真相源）。
 *
 * 刻意只校验请求自带的 Bearer token，绝不走 `local-dev@localhost` 自动兜底，
 * 避免本地无会话访客或刚退出登录的浏览器被服务端误判成已登录。
 */
export async function GET(request: NextRequest) {
  const token = getBearerToken(request);
  if (!token) {
    return NextResponse.json(GUEST_RESPONSE, { headers: NO_STORE });
  }

  try {
    const validated = await validateAccessTokenUser(token);
    if (validated.status === 'invalid') {
      return NextResponse.json(GUEST_RESPONSE, { headers: NO_STORE });
    }
    if (validated.status === 'transient_error') {
      // 上游暂时超时或 5xx 绝不能伪造成 authenticated: false，避免前端误清空本地登录态。
      return NextResponse.json(
        { error: 'AUTH_CHECK_UNAVAILABLE', retryable: true },
        { status: 503, headers: NO_STORE },
      );
    }

    const client = getSupabaseClient(token);
    const user = validated.user;
    void recordStudentSessionCheckThrottled(request, user.id);
    const [profileRes, resumeRes] = await Promise.all([
      client
        .from('profiles')
        .select('display_name,avatar_url,preferred_region')
        .eq('id', user.id)
        .maybeSingle(),
      client
        .from('resumes')
        .select('id')
        .eq('user_id', user.id)
        .limit(1),
    ]);

    const profile = profileRes.error ? null : profileRes.data;
    const hasResume = !resumeRes.error && Array.isArray(resumeRes.data) && resumeRes.data.length > 0;
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const displayName =
      (typeof profile?.display_name === 'string' && profile.display_name.trim())
      || (typeof meta.username === 'string' && meta.username.trim())
      || (typeof meta.full_name === 'string' && meta.full_name.trim())
      || null;
    const preferredRegion =
      typeof profile?.preferred_region === 'string' && profile.preferred_region.trim()
        ? profile.preferred_region
        : null;

    const payload: AuthMeResponse = {
      authenticated: true,
      user: {
        id: user.id,
        email: user.email ?? null,
        displayName,
        avatarUrl: typeof profile?.avatar_url === 'string' ? profile.avatar_url : null,
        preferredRegion,
      },
      hasResume,
      onboardingCompleted: Boolean(hasResume || preferredRegion),
    };
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    console.warn('[Auth] /api/auth/me check failed:', error);
    return NextResponse.json(
      { error: 'AUTH_CHECK_UNAVAILABLE', retryable: true },
      { status: 503, headers: NO_STORE },
    );
  }
}
