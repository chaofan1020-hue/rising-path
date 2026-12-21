'use client';

import { FormEvent } from 'react';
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

const ADMIN_ALTCHA_LIGHT_OVERRIDES: Record<string, string> = {
  '--altcha-border-color': 'rgba(7, 30, 34, 0.11)',
  '--altcha-border-radius': '12px',
  '--altcha-color-base': '#f9fbfa',
  '--altcha-color-base-content': '#071e22',
  '--altcha-checkbox-border-color': 'rgba(7, 30, 34, 0.28)',
};

const ADMIN_ALTCHA_DARK_OVERRIDES: Record<string, string> = {
  '--altcha-border-color': 'rgba(255, 255, 255, 0.09)',
  '--altcha-border-radius': '12px',
  '--altcha-color-base': '#091114',
  '--altcha-color-base-content': '#edf4f2',
  '--altcha-checkbox-border-color': 'rgba(237, 244, 242, 0.3)',
};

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
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="admin-password"
          className="mb-1.5 block text-[12.5px] font-medium tracking-[-0.005em]"
          style={{ color: theme === 'dark' ? 'rgba(237,244,242,0.82)' : 'rgba(7,30,34,0.82)' }}
        >
          启动密码
        </label>
        <div className="admin-login-input flex h-11 items-center rounded-xl border px-3.5">
          <KeyRound className="admin-login-input-icon mr-2.5 h-4 w-4 shrink-0 transition-colors" />
          <input
            id="admin-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="输入 ADMIN_BOOTSTRAP_PASSWORD"
            disabled={loading}
            required
            className="h-full w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--admin-muted-2)]"
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            className="ml-1.5 cursor-pointer rounded-md p-1 transition-opacity hover:opacity-80"
            style={{ color: 'var(--admin-muted)' }}
          >
            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </div>

      <button
        type="submit"
        disabled={isDisabled}
        className="admin-login-cta group mt-1 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium tracking-[-0.01em] transition-all disabled:cursor-not-allowed"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            <span>进入控制台</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
          </>
        )}
      </button>

      <p
        className="pt-1 text-center text-[11.5px] leading-relaxed"
        style={{ color: 'var(--admin-muted-2)' }}
      >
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
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="admin-email"
          className="mb-1.5 block text-[12.5px] font-medium tracking-[-0.005em]"
          style={{ color: theme === 'dark' ? 'rgba(237,244,242,0.82)' : 'rgba(7,30,34,0.82)' }}
        >
          管理员邮箱
        </label>
        <div className="admin-login-input flex h-11 items-center rounded-xl border px-3.5">
          <Mail className="admin-login-input-icon mr-2.5 h-4 w-4 shrink-0 transition-colors" />
          <input
            id="admin-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="admin@liorvix.com"
            disabled={loading}
            required
            className="h-full w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--admin-muted-2)]"
          />
        </div>
      </div>

      <div className="rounded-xl">
        <HumanVerification
          language="zh-CN"
          theme={theme}
          enabledHint={captchaEnabledHint}
          styleOverrides={
            theme === 'dark' ? ADMIN_ALTCHA_DARK_OVERRIDES : ADMIN_ALTCHA_LIGHT_OVERRIDES
          }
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
        className="admin-login-cta group mt-1 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium tracking-[-0.01em] transition-all disabled:cursor-not-allowed"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            <span>发送一次性验证码</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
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
  const isDark = theme === 'dark';

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div
        className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
        style={{
          borderColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(7, 30, 34, 0.08)',
          backgroundColor: isDark ? 'rgba(255, 255, 255, 0.03)' : '#f8faf9',
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Mail className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--admin-muted-2)' }} />
          <span className="truncate font-mono text-[12px] font-medium">{email}</span>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={onResetEmail}
          className="shrink-0 cursor-pointer text-[12px] font-medium transition-colors hover:text-[var(--admin-ink)]"
          style={{ color: 'var(--admin-muted)' }}
        >
          更换
        </button>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <label
            htmlFor="admin-code"
            className="text-[12.5px] font-medium tracking-[-0.005em]"
            style={{ color: isDark ? 'rgba(237,244,242,0.82)' : 'rgba(7,30,34,0.82)' }}
          >
            6 位数字验证码
          </label>
          <button
            type="button"
            disabled={loading || cooldown > 0}
            onClick={onResetEmail}
            className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
            style={{ color: 'var(--admin-muted)' }}
          >
            <RefreshCw className="h-3 w-3" />
            {cooldown > 0 ? `${cooldown}s 后重发` : '重新获取'}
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
          className="flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12px] leading-snug"
          style={{
            borderColor: isDark ? 'rgba(16, 185, 129, 0.22)' : 'rgba(5, 150, 105, 0.16)',
            backgroundColor: isDark ? 'rgba(16, 185, 129, 0.08)' : 'rgba(236, 253, 245, 0.72)',
            color: isDark ? 'rgba(167, 243, 208, 0.9)' : '#065f46',
          }}
        >
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {localMailpitUrl && (
        <div
          className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[12px]"
          style={{
            borderColor: isDark ? 'rgba(232, 254, 100, 0.24)' : 'rgba(7, 30, 34, 0.12)',
            backgroundColor: isDark ? 'rgba(232, 254, 100, 0.08)' : 'rgba(232, 254, 100, 0.22)',
            color: isDark ? '#edf4f2' : '#071e22',
          }}
        >
          <span className="leading-snug">
            本地测试环境邮件请前往 Mailpit 查看。
          </span>
          <a
            href={localMailpitUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: isDark ? '#e8fe64' : '#071e22',
              color: isDark ? '#071214' : '#e8fe64',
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
        className="admin-login-cta group mt-1 flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl text-[13.5px] font-medium tracking-[-0.01em] transition-all disabled:cursor-not-allowed"
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <>
            <span>验证并进入控制台</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
          </>
        )}
      </button>
    </form>
  );
}
