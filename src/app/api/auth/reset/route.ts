import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAnonClient } from '@/storage/database/supabase-client';
import { getAuthRedirectOrigin, getClientIp } from '@/lib/auth-server';
import { isValidEmail } from '@/lib/auth-shared';
import { authErrorMessage, consumeAuthRateLimit, normalizeEmail, captchaErrorIfInvalid } from '@/lib/auth-security';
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

    const ipLimit = await consumeAuthRateLimit(`reset:ip:${ip}`, 5, 3600, 3600);
    const emailLimit = await consumeAuthRateLimit(`reset:email:${email}`, 3, 3600, 3600);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds, 60);
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many requests. Please try again later.',
            'zh-TW': '請求過於頻繁，請稍後再試',
            'zh-CN': '请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      );
    }

    const supabase = getSupabaseAnonClient();
    const redirectOrigin = getAuthRedirectOrigin(request);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${redirectOrigin}/auth/callback?next=${encodeURIComponent('/login?mode=update-password')}`,
    });
    if (error) {
      console.error('[Auth] Password reset failed:', error.message);
      const message = error.message.toLowerCase();
      // A provider/SMTP outage is not an account-enumeration signal, so make
      // it visible to the user instead of claiming that an email was sent.
      if (message.includes('error sending') || message.includes('smtp')) {
        return NextResponse.json({ error: authErrorMessage(error, locale) }, { status: 503 });
      }
    }

    // Keep the response generic so the endpoint cannot be used for account enumeration.
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth] Password reset request failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Request failed. Please try again later.',
          'zh-TW': '請求失敗，請稍後重試',
          'zh-CN': '请求失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
