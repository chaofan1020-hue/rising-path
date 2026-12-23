import type { User } from '@supabase/supabase-js';
import { pickLocale, type AppLocale } from '@/lib/request-locale';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmailVerified(user: User): boolean {
  return !user.email || Boolean(user.email_confirmed_at);
}

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_PATTERN.test(email);
}

export function validatePassword(password: string, locale: AppLocale = 'en'): string | null {
  if (password.length < 12) {
    return pickLocale(locale, {
      en: 'Password must be at least 12 characters',
      'zh-TW': '密碼至少需要 12 位',
      'zh-CN': '密码至少需要 12 位',
    });
  }
  if (password.length > 128) {
    return pickLocale(locale, {
      en: 'Password cannot exceed 128 characters',
      'zh-TW': '密碼不能超過 128 位',
      'zh-CN': '密码不能超过 128 位',
    });
  }
  if (/\s/.test(password)) {
    return pickLocale(locale, {
      en: 'Password cannot contain spaces',
      'zh-TW': '密碼不能包含空格',
      'zh-CN': '密码不能包含空格',
    });
  }
  if (!/[a-z]/.test(password)) {
    return pickLocale(locale, {
      en: 'Password must include a lowercase letter',
      'zh-TW': '密碼需要包含小寫字母',
      'zh-CN': '密码需要包含小写字母',
    });
  }
  if (!/[A-Z]/.test(password)) {
    return pickLocale(locale, {
      en: 'Password must include an uppercase letter',
      'zh-TW': '密碼需要包含大寫字母',
      'zh-CN': '密码需要包含大写字母',
    });
  }
  if (!/[0-9]/.test(password)) {
    return pickLocale(locale, {
      en: 'Password must include a number',
      'zh-TW': '密碼需要包含數字',
      'zh-CN': '密码需要包含数字',
    });
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return pickLocale(locale, {
      en: 'Password must include a special character',
      'zh-TW': '密碼需要包含特殊字元',
      'zh-CN': '密码需要包含特殊字符',
    });
  }
  return null;
}
