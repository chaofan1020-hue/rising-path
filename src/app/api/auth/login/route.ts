import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAnonClient } from '@/storage/database/supabase-client';
import { getClientIp } from '@/lib/auth-server';
import { isValidEmail } from '@/lib/auth-shared';
import { authErrorMessage, consumeAuthRateLimit, normalizeEmail } from '@/lib/auth-security';
import { grantSignupWelcomeCredits } from '@/lib/credits';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';
import { recordStudentActivityFromRequest } from '@/lib/student-activity';

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  let locale = resolveRequestLocale(request);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    locale = resolveRequestLocale(request, body.locale);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Please enter a valid email address',
            'zh-TW': '請輸入有效的信箱地址',
            'zh-CN': '请输入有效的邮箱地址',
          }),
        },
        { status: 400 },
      );
    }
    if (!password) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Please enter your email and password',
            'zh-TW': '請輸入信箱和密碼',
            'zh-CN': '请输入邮箱和密码',
          }),
        },
        { status: 400 },
      );
    }

    const ipLimit = await consumeAuthRateLimit(`login:ip:${ip}`, 20, 900, 1800);
    const emailLimit = await consumeAuthRateLimit(`login:email:${email}`, 8, 900, 1800);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds, 60);
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many sign-in attempts. Please try again later.',
            'zh-TW': '登入嘗試過於頻繁，請稍後再試',
            'zh-CN': '登录尝试过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      );
    }

    const supabase = getSupabaseAnonClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      const isUnconfirmed = Boolean(error?.message?.toLowerCase().includes('email not confirmed'));
      return NextResponse.json(
        {
          error: authErrorMessage(error, locale),
          ...(isUnconfirmed ? { code: 'EMAIL_NOT_CONFIRMED' } : {}),
        },
        { status: 401 },
      );
    }

    await grantSignupWelcomeCredits(data.user?.id);
    if (data.user?.id) {
      void recordStudentActivityFromRequest(request, data.user.id, {
        eventType: 'login',
        path: '/login',
        loginMethod: 'password',
      });
    }
    return NextResponse.json({
      user: data.user,
      session: data.session,
    });
  } catch (error) {
    console.error('[Auth] Login request failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Sign in failed. Please try again later.',
          'zh-TW': '登入失敗，請稍後重試',
          'zh-CN': '登录失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
