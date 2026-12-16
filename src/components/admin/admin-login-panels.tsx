'use client';

import { CSSProperties, FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
} from 'lucide-react';
import { HumanVerification } from '@/components/human-verification';
import { OtpCodeInput } from '@/components/admin/otp-code-input';

function inputShellStyle(theme: 'light' | 'dark'): CSSProperties {
  return theme === 'dark'
    ? {
        backgroundColor: '#0d2024',
        borderColor: 'rgba(237, 244, 242, 0.2)',
        color: '#edf4f2',
      }
    : {
        backgroundColor: '#ffffff',
        borderColor: 'rgba(7, 30, 34, 0.2)',
        color: '#071e22',
      };
}

function ctaButtonStyle(theme: 'light' | 'dark', disabled: boolean): CSSProperties {
  if (theme === 'dark') {
    return {
      backgroundColor: disabled ? 'rgba(232, 254, 100, 0.42)' : '#e8fe64',
      color: '#071214',
      border: disabled ? '1px solid rgba(232, 254, 100, 0.35)' : '1px solid #d6f03e',
      boxShadow: disabled ? 'none' : '0 12px 28px -14px rgba(232, 254, 100, 0.5)',
    };
  }
  return {
    backgroundColor: disabled ? '#2c4145' : '#071e22',
    color: disabled ? 'rgba(255, 255, 255, 0.85)' : '#ffffff',
    border: disabled ? '1px solid #2c4145' : '1px solid #071e22',
    boxShadow: disabled ? 'none' : '0 12px 24px -14px rgba(7, 30, 34, 0.72)',
  };
}

export function PasswordLoginPanel({
  theme,
  password,
  setPassword,
  showPassword,
  setShowPassword,
  loading,
  onSubmit,
}: {
  theme: 'light' | 'dark';
  password: string;
  setPassword: (value: string) => void;
  showPassword: boolean;
  setShowPassword: (value: boolean) => void;
  loading: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  const isDisabled = loading || !password;
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div>
        <label htmlFor="admin-password" className="mb-1.5 block text-[13px] font-medium">
          启动密码
        </label>
        <div
          className="admin-login-input flex h-11 items-center rounded-xl border px-3.5"
          style={inputShellStyle(theme)}
        >
          <KeyRound className="mr-2.5 h-4 w-4 shrink-0" style={{ color: 'var(--admin-muted)' }} />
          <input
            id="admin-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="输入 ADMIN_BOOTSTRAP_PASSWORD"
            disabled={loading}
            required
            className="h-full w-full bg-transparent text-[14px] outline-none placeholder:text-[#7b9093]"
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            className="ml-1.5 p-1 transition-opacity hover:opacity-80"
            style={{ color: 'var(--admin-muted)' }}
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </div>

      <button
        type="submit"
        disabled={isDisabled}
        style={ctaButtonStyle(theme, isDisabled)}
        className="admin-login-cta flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[14px] font-semibold transition-all disabled:cursor-not-allowed"
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
        进入控制台
      </button>

      <p className="text-[12px] leading-relaxed" style={{ color: 'var(--admin-muted)' }}>
        绑定至少一名超级管理员邮箱后，启动密码入口会自动失效。
      </p>
    </form>
  );
}

export function EmailStepPanel({
  theme,
  email,
  setEmail,
  captchaEnabledHint,
  captchaEnabled,
  captchaReady,
  captchaToken,
  captchaKey,
  setCaptchaToken,
  setCaptchaEnabled,
  setCaptchaReady,
  loading,
  onSubmit,
}: {
  theme: 'light' | 'dark';
  email: string;
  setEmail: (value: string) => void;
  captchaEnabledHint: boolean;
  captchaEnabled: boolean;
  captchaReady: boolean;
  captchaToken: string | null;
  captchaKey: number;
  setCaptchaToken: (value: string | null) => void;
  setCaptchaEnabled: (value: boolean) => void;
  setCaptchaReady: (value: boolean) => void;
  loading: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  const isDisabled = loading || !email || !captchaReady || (captchaEnabled && !captchaToken);
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div>
        <label htmlFor="admin-email" className="mb-1.5 block text-[13px] font-medium">
          管理员邮箱
        </label>
        <div
          className="admin-login-input flex h-11 items-center rounded-xl border px-3.5"
          style={inputShellStyle(theme)}
        >
          <Mail className="mr-2.5 h-4 w-4 shrink-0" style={{ color: 'var(--admin-muted)' }} />
          <input
            id="admin-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="admin@liorvix.com"
            disabled={loading}
            required
            className="h-full w-full bg-transparent text-[14px] outline-none placeholder:text-[#7b9093]"
          />
        </div>
      </div>

      <div className="rounded-xl">
        <HumanVerification
          language="zh-CN"
          theme={theme}
          enabledHint={captchaEnabledHint}
          onToken={setCaptchaToken}
          onEnabled={(enabled) => {
            setCaptchaEnabled(enabled);
            setCaptchaReady(true);
          }}
          resetSignal={captchaKey}
        />
      </div>

      <button
        type="submit"
        disabled={isDisabled}
        style={ctaButtonStyle(theme, isDisabled)}
        className="admin-login-cta flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[14px] font-semibold transition-all disabled:cursor-not-allowed"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            发送一次性验证码
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </button>
    </form>
  );
}

export function CodeStepPanel({
  theme,
  email,
  code,
  onCodeChange,
  cooldown,
  message,
  hasError,
  localMailpitUrl,
  loading,
  onResetEmail,
  onSubmit,
}: {
  theme: 'light' | 'dark';
  email: string;
  code: string;
  onCodeChange: (value: string) => void;
  cooldown: number;
  message: string;
  hasError: boolean;
  localMailpitUrl: string | null;
  loading: boolean;
  onResetEmail: () => void;
  onSubmit: (event: FormEvent) => void;
}) {
  const isDisabled = loading || code.length < 6;
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div
        className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[13px]"
        style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Mail className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--admin-muted)' }} />
          <span className="truncate font-mono text-[12.5px] font-medium">{email}</span>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={onResetEmail}
          className="shrink-0 text-[12px] font-medium underline underline-offset-4 transition-opacity hover:opacity-80"
          style={{ color: 'var(--admin-muted)' }}
        >
          更换邮箱
        </button>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <label htmlFor="admin-code" className="text-[13px] font-medium">
            6 位数字验证码
          </label>
          <button
            type="button"
            disabled={loading || cooldown > 0}
            onClick={onResetEmail}
            className="inline-flex items-center gap-1 text-[12px] font-medium transition-opacity disabled:opacity-45"
            style={{ color: 'var(--admin-muted)' }}
          >
            <RefreshCw className="h-3 w-3" />
            {cooldown > 0 ? `${cooldown}s 后可重发` : '重新获取'}
          </button>
        </div>

        <OtpCodeInput
          theme={theme}
          value={code}
          onChange={onCodeChange}
          disabled={loading}
          hasError={hasError}
        />
      </div>

      {message && !hasError && (
        <div
          className="flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-snug"
          style={{
            borderColor: 'var(--admin-line)',
            backgroundColor: 'var(--admin-sur)',
            color: 'var(--admin-muted)',
          }}
        >
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
          <span>{message}</span>
        </div>
      )}

      {localMailpitUrl && (
        <div
          className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[12px]"
          style={{
            borderColor: theme === 'dark' ? 'rgba(232, 254, 100, 0.32)' : 'rgba(7, 30, 34, 0.16)',
            backgroundColor: theme === 'dark' ? 'rgba(232, 254, 100, 0.12)' : '#f2f9c8',
            color: theme === 'dark' ? '#edf4f2' : '#071e22',
          }}
        >
          <span className="leading-snug">
            本地测试环境邮件不会发往真实邮箱，请前往 Mailpit 收件箱查看（需为已绑定管理员邮箱）。
          </span>
          <a
            href={localMailpitUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: theme === 'dark' ? '#e8fe64' : '#071e22',
              color: theme === 'dark' ? '#071214' : '#e8fe64',
            }}
          >
            Mailpit
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      <button
        type="submit"
        disabled={isDisabled}
        style={ctaButtonStyle(theme, isDisabled)}
        className="admin-login-cta flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[14px] font-semibold transition-all disabled:cursor-not-allowed"
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        验证并进入控制台
        {!loading && <ArrowRight className="h-4 w-4" />}
      </button>
    </form>
  );
}
