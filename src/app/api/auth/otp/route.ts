import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAnonClient } from '@/storage/database/supabase-client';
import { getClientIp } from '@/lib/auth-server';
import { isValidEmail } from '@/lib/auth-shared';
import {
  authErrorMessage,
  consumeAuthRateLimit,
  isAuthRateLimitError,
  normalizeEmail,
  captchaErrorIfInvalid,
} from '@/lib/auth-security';
import { readCaptchaToken } from '@/lib/altcha';

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      return NextResponse.json({ error: '请输入有效的邮箱地址' }, { status: 400 });
    }
    const captchaError = await captchaErrorIfInvalid(readCaptchaToken(body));
    if (captchaError) {
      return NextResponse.json({ error: captchaError }, { status: 400 });
    }

    const ipLimit = await consumeAuthRateLimit(`otp:ip:${ip}`, 10, 900, 1800);
    const emailLimit = await consumeAuthRateLimit(`otp:email:${email}`, 6, 900, 1800);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds, 60);
      return NextResponse.json(
        { error: '发送过于频繁，请稍后再试' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
      );
    }

    const defaultUsername = email.split('@')[0]?.slice(0, 40) || 'user';
    const supabase = getSupabaseAnonClient();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        data: {
          username: defaultUsername,
        },
      },
    });
    if (error) {
      console.error('[Auth] OTP send failed:', error.message);
      return NextResponse.json(
        { error: authErrorMessage(error) },
        {
          status: isAuthRateLimitError(error) ? 429 : 400,
          ...(isAuthRateLimitError(error) ? { headers: { 'Retry-After': '60' } } : {}),
        }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[Auth] OTP request failed:', error);
    return NextResponse.json({ error: '验证码发送失败，请稍后重试' }, { status: 500 });
  }
}
