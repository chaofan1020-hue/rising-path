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
  validatePassword,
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
    const password = typeof body.password === 'string' ? body.password : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';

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
    const passwordError = validatePassword(password, locale);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }
    if (username.length < 2 || username.length > 40 || /[\u0000-\u001f\u007f]/.test(username)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Username must be between 2 and 40 characters',
            'zh-TW': '使用者名稱長度需要在 2 到 40 個字元之間',
            'zh-CN': '用户名长度需要在 2 到 40 个字符之间',
          }),
        },
        { status: 400 },
      );
    }
    const captchaError = await captchaErrorIfInvalid(readCaptchaToken(body), locale);
    if (captchaError) {
      return NextResponse.json({ error: captchaError }, { status: 400 });
    }

    const ipLimit = await consumeAuthRateLimit(`signup:ip:${ip}`, 8, 3600, 3600);
    const emailLimit = await consumeAuthRateLimit(`signup:email:${email}`, 5, 3600, 3600);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, emailLimit.retryAfterSeconds, 60);
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many registration requests. Please try again later.',
            'zh-TW': '註冊請求過於頻繁，請稍後再試',
            'zh-CN': '注册请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } },
      );
    }

    const supabase = getSupabaseAnonClient();
    const redirectOrigin = getAuthRedirectOrigin(request);
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { username },
        // 注册确认邮件只发 6 位验证码（deploy/supabase/templates/confirmation.html），
        // 不再带确认链接；redirect_to 仍然传，供 GoTrue 生成邮件里的兜底跳转参数。
        emailRedirectTo: `${redirectOrigin}/auth/callback?next=${encodeURIComponent('/login?verify=1')}`,
      },
    });

    if (error) {
      console.error('[Auth] Sign-up failed:', error.message);
      const status = isAuthRateLimitError(error) ? 429 : 400;
      return NextResponse.json(
        { error: authErrorMessage(error, locale) },
        status === 429 ? { status, headers: { 'Retry-After': '60' } } : { status },
      );
    }

    if (data.session) {
      console.error('[Auth] Sign-up returned a session before email verification. Confirm email must remain enabled.');
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Email code verification is not enabled. Please ask an administrator to check the Supabase Confirm email setting.',
            'zh-TW': '信箱驗證碼驗證未啟用，請聯繫管理員檢查 Supabase 的 Confirm email 設定',
            'zh-CN': '邮箱验证码验证未启用，请联系管理员检查 Supabase 的 Confirm email 设置',
          }),
        },
        { status: 503 },
      );
    }

    return NextResponse.json({
      success: true,
      requiresEmailConfirmation: true,
      verificationMethod: 'code',
    });
  } catch (error) {
    console.error('[Auth] Sign-up request failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Registration failed. Please try again later.',
          'zh-TW': '註冊失敗，請稍後重試',
          'zh-CN': '注册失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
