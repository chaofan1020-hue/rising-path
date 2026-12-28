import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAnonClient } from '@/storage/database/supabase-client';
import { getClientIp } from '@/lib/auth-server';
import { isValidEmail } from '@/lib/auth-shared';
import {
  authErrorMessage,
  consumeAuthRateLimit,
  isValidOtpToken,
  normalizeEmail,
  normalizeOtpToken,
} from '@/lib/auth-security';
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
    const token = normalizeOtpToken(body.token);
    if (!isValidEmail(email) || !isValidOtpToken(token)) {
      console.warn('[Auth] Signup OTP format rejected:', {
        email,
        tokenLength: token.length,
        isAsciiDigits: /^\d+$/.test(token),
      });
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid verification code format',
            'zh-TW': '驗證碼格式不正確',
            'zh-CN': '验证码格式不正确',
          }),
        },
        { status: 400 },
      );
    }

    const ipLimit = await consumeAuthRateLimit(`signup-verify:ip:${ip}`, 10, 900, 1800);
    const emailLimit = await consumeAuthRateLimit(`signup-verify:email:${email}`, 6, 900, 1800);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many verification attempts. Please try again later.',
            'zh-TW': '驗證嘗試過於頻繁，請稍後再試',
            'zh-CN': '验证尝试过于频繁，请稍后再试',
          }),
        },
        { status: 429 },
      );
    }

    const supabase = getSupabaseAnonClient();
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: 'signup',
    });
    if (error || !data.session) {
      console.warn('[Auth] Signup OTP rejected:', {
        email,
        status: error?.status,
        code: error?.code,
        message: error?.message,
      });
      return NextResponse.json({ error: authErrorMessage(error, locale) }, { status: 401 });
    }

    await grantSignupWelcomeCredits(data.user?.id);
    if (data.user?.id) {
      void recordStudentActivityFromRequest(request, data.user.id, {
        eventType: 'login',
        loginMethod: 'signup',
      });
    }
    return NextResponse.json({ session: data.session, user: data.user });
  } catch (error) {
    console.error('[Auth] Sign-up verification failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Email verification failed. Please try again later.',
          'zh-TW': '信箱驗證失敗，請稍後重試',
          'zh-CN': '邮箱验证失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
