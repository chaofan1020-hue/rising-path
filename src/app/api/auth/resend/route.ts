import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAnonClient } from '@/storage/database/supabase-client';
import { getAuthRedirectOrigin, getClientIp } from '@/lib/auth-server';
import { isValidEmail } from '@/lib/auth-shared';
import {
  authErrorMessage,
  consumeAuthRateLimit,
  isAuthRateLimitError,
  normalizeEmail,
  captchaErrorIfInvalid,
} from '@/lib/auth-security';
import { readCaptchaToken } from '@/lib/altcha';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  let locale = resolveRequestLocale(request);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    locale = resolveRequestLocale(request, body.locale);
    const email = normalizeEmail(body.email);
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
    const captchaError = await captchaErrorIfInvalid(readCaptchaToken(body), locale);
    if (captchaError) {
      return NextResponse.json({ error: captchaError }, { status: 400 });
    }

    const ipLimit = await consumeAuthRateLimit(`resend:ip:${ip}`, 12, 3600, 3600);
    const emailLimit = await consumeAuthRateLimit(`resend:email:${email}`, 6, 3600, 3600);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many requests. Please try again later.',
            'zh-TW': '傳送過於頻繁，請稍後再試',
            'zh-CN': '发送过于频繁，请稍后再试',
          }),
        },
        { status: 429 },
      );
    }
    const supabase = getSupabaseAnonClient();
    const redirectOrigin = getAuthRedirectOrigin(request);
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: `${redirectOrigin}/auth/callback?next=${encodeURIComponent('/login?verify=1')}`,
      },
    });
    if (error) {
      console.error('[Auth] Resend verification failed:', error.message);
      const status = isAuthRateLimitError(error) ? 429 : 400;
      return NextResponse.json(
        { error: authErrorMessage(error, locale) },
        status === 429 ? { status, headers: { 'Retry-After': '60' } } : { status },
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth] Resend request failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to send verification email. Please try again later.',
          'zh-TW': '傳送失敗，請稍後重試',
          'zh-CN': '发送失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
