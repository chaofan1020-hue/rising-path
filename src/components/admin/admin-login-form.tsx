'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Moon, Sun } from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';
import {
  CodeStepPanel,
  EmailStepPanel,
  PasswordLoginPanel,
} from '@/components/admin/admin-login-panels';

function enterAdmin() {
  window.location.assign('/admin');
}

export function AdminLoginForm({
  passwordLoginAllowed,
  captchaEnabledHint,
  localMailpitUrl = null,
}: {
  passwordLoginAllowed: boolean;
  captchaEnabledHint: boolean;
  localMailpitUrl?: string | null;
}) {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mode, setMode] = useState<'otp' | 'password'>('otp');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaEnabled, setCaptchaEnabled] = useState(captchaEnabledHint);
  const [captchaReady, setCaptchaReady] = useState(typeof captchaEnabledHint === 'boolean');
  const [captchaKey, setCaptchaKey] = useState(0);
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('lrx_theme');
      if (saved === 'dark' || saved === 'light') {
        setTheme(saved);
        return;
      }
    } catch {}
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      window.localStorage.setItem('lrx_theme', next);
    } catch {}
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/auth/otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, captchaToken }),
      });
      const data = await response.json();
      if (!response.ok) {
        const msg = typeof data?.error === 'string' ? data.error : data?.error?.message;
        throw new Error(msg || '验证码发送失败');
      }
      setStep('code');
      setCooldown(60);
      setMessage(data.message || '如果该邮箱已绑定管理员，将收到验证码');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '验证码发送失败');
      setCaptchaToken(null);
      setCaptchaKey((value) => value + 1);
    } finally {
      setLoading(false);
    }
  };

  const loginWithPassword = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await response.json();
      if (!response.ok || data?.valid === false) {
        const msg =
          typeof data?.error === 'string'
            ? data.error
            : data?.error?.message || data?.message;
        throw new Error(msg || '启动密码不正确');
      }
      enterAdmin();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (code.length < 6) {
      setError('请输入完整的 6 位数字验证码');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, token: code }),
      });
      const data = await response.json();
      if (!response.ok) {
        const msg = typeof data?.error === 'string' ? data.error : data?.error?.message;
        throw new Error(msg || '验证失败');
      }
      enterAdmin();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '验证失败');
    } finally {
      setLoading(false);
    }
  };

  const resetToEmail = () => {
    setStep('email');
    setCode('');
    setError('');
    setMessage('');
    setCaptchaToken(null);
    setCaptchaKey((value) => value + 1);
  };

  const isDark = theme === 'dark';

  const headingTitle =
    mode === 'password' && passwordLoginAllowed
      ? '启动密码登录'
      : step === 'code'
        ? '输入 6 位验证码'
        : '登录运营控制台';

  const headingDesc =
    mode === 'password' && passwordLoginAllowed
      ? '尚未绑定超级管理员，请使用启动密码进入并在系统设置中绑定邮箱。'
      : step === 'code'
        ? '验证码已发送至已绑定的管理员邮箱，支持直接粘贴。'
        : '使用已绑定的管理员邮箱获取一次性验证码。';

  return (
    <div
      data-admin-login
      data-admin-theme={theme}
      className="admin-login-canvas relative flex min-h-screen w-full flex-col justify-between overflow-x-hidden"
    >
      {/* Subtle architectural background grid */}
      <div aria-hidden="true" className="admin-login-grid pointer-events-none absolute inset-0" />

      {/* Quiet vertical architectural framing rails on desktop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-1/2 hidden w-[460px] -translate-x-1/2 border-x sm:block"
        style={{
          borderColor: isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(7, 30, 34, 0.045)',
        }}
      />

      {/* Minimal top chrome */}
      <header className="relative z-10 flex items-center justify-between px-6 py-5 sm:px-10 sm:py-7">
        <Link
          href="/"
          className="group inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-medium transition-colors"
          style={{
            color: isDark ? 'rgba(237, 244, 242, 0.56)' : 'rgba(7, 30, 34, 0.55)',
          }}
        >
          <ArrowLeft className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-x-0.5" />
          <span className="transition-colors group-hover:text-[var(--admin-ink)]">返回工作台</span>
        </Link>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? '切换浅色模式' : '切换深色模式'}
          className="admin-login-icon-btn inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-colors"
        >
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>

      {/* Centered sculptural login stage */}
      <main className="relative z-10 mx-auto my-auto flex w-full max-w-[460px] flex-col items-center px-5 py-6 sm:px-6">
        <div className="admin-login-enter relative w-full max-w-[412px]">
          {/* Subtle architectural corner ticks */}
          <span
            aria-hidden="true"
            className="admin-login-tick -top-2.5 -left-2.5 hidden sm:block"
          />
          <span
            aria-hidden="true"
            className="admin-login-tick -top-2.5 -right-2.5 hidden sm:block"
          />
          <span
            aria-hidden="true"
            className="admin-login-tick -bottom-2.5 -left-2.5 hidden sm:block"
          />
          <span
            aria-hidden="true"
            className="admin-login-tick -right-2.5 -bottom-2.5 hidden sm:block"
          />

          <div className="admin-login-card relative rounded-[22px] px-7 py-8 sm:px-9 sm:py-10">
            {/* Centered brand lockup & editorial heading */}
            <div className="flex flex-col items-center text-center">
              <div
                className="flex h-11 w-11 items-center justify-center rounded-[13px]"
                style={
                  isDark
                    ? {
                        background: 'linear-gradient(180deg, #162B30 0%, #0D1C20 100%)',
                        color: '#E8FE64',
                        border: '1px solid rgba(232, 254, 100, 0.22)',
                        boxShadow:
                          'inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 12px 26px -12px rgba(0, 0, 0, 0.75)',
                      }
                    : {
                        background: 'linear-gradient(180deg, #132A30 0%, #071619 100%)',
                        color: '#FFFFFF',
                        border: '1px solid rgba(7, 30, 34, 0.9)',
                        boxShadow:
                          'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 12px 24px -12px rgba(7, 30, 34, 0.45)',
                      }
                }
              >
                <LiorvixMark className="h-3 w-6" />
              </div>

              <div
                className="mt-4 font-mono text-[10px] font-medium tracking-[0.22em] uppercase"
                style={{
                  color: isDark ? 'rgba(237, 244, 242, 0.44)' : 'rgba(7, 30, 34, 0.42)',
                }}
              >
                {step === 'code' ? 'Liorvix Console · Step 2 / 2' : 'Liorvix Console'}
              </div>

              <h1 className="mt-2.5 text-[22px] leading-[1.24] font-semibold tracking-[-0.026em] sm:text-[23px]">
                {headingTitle}
              </h1>

              <p
                className="mt-2 max-w-[300px] text-[13px] leading-[1.6]"
                style={{ color: 'var(--admin-muted)' }}
              >
                {headingDesc}
              </p>
            </div>

            {/* Subtle horizontal hairline divider */}
            <div
              aria-hidden="true"
              className="my-7 h-px w-full"
              style={{
                background: isDark
                  ? 'linear-gradient(90deg, transparent, rgba(255,255,255,0.08) 20%, rgba(255,255,255,0.08) 80%, transparent)'
                  : 'linear-gradient(90deg, transparent, rgba(7,30,34,0.075) 20%, rgba(7,30,34,0.075) 80%, transparent)',
              }}
            />

            {passwordLoginAllowed && (
              <div
                className="mb-6 grid grid-cols-2 gap-1 rounded-xl border p-1"
                style={{
                  borderColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(7, 30, 34, 0.075)',
                  backgroundColor: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(7, 30, 34, 0.03)',
                }}
              >
                <button
                  type="button"
                  className="cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] font-medium transition-all"
                  style={
                    mode === 'otp'
                      ? {
                          backgroundColor: isDark ? '#152529' : '#FFFFFF',
                          color: 'var(--admin-ink)',
                          boxShadow: isDark
                            ? '0 1px 2px rgba(0,0,0,0.45)'
                            : '0 1px 3px rgba(7,30,34,0.08)',
                        }
                      : { color: 'var(--admin-muted)' }
                  }
                  onClick={() => {
                    setMode('otp');
                    setError('');
                  }}
                >
                  邮箱验证码
                </button>
                <button
                  type="button"
                  className="cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] font-medium transition-all"
                  style={
                    mode === 'password'
                      ? {
                          backgroundColor: isDark ? '#152529' : '#FFFFFF',
                          color: 'var(--admin-ink)',
                          boxShadow: isDark
                            ? '0 1px 2px rgba(0,0,0,0.45)'
                            : '0 1px 3px rgba(7,30,34,0.08)',
                        }
                      : { color: 'var(--admin-muted)' }
                  }
                  onClick={() => {
                    setMode('password');
                    setError('');
                  }}
                >
                  启动密码
                </button>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-snug"
                style={{
                  borderColor: isDark ? 'rgba(248, 113, 113, 0.28)' : 'rgba(220, 38, 38, 0.2)',
                  backgroundColor: isDark ? 'rgba(239, 68, 68, 0.1)' : 'rgba(254, 242, 242, 0.85)',
                  color: isDark ? '#FCA5A5' : '#B91C1C',
                }}
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {mode === 'password' && passwordLoginAllowed ? (
              <PasswordLoginPanel
                theme={theme}
                password={password}
                setPassword={setPassword}
                showPassword={showPassword}
                setShowPassword={setShowPassword}
                loading={loading}
                onSubmit={(event) => void loginWithPassword(event)}
              />
            ) : step === 'email' ? (
              <EmailStepPanel
                theme={theme}
                email={email}
                setEmail={setEmail}
                captchaEnabledHint={captchaEnabledHint}
                captchaEnabled={captchaEnabled}
                captchaReady={captchaReady}
                captchaToken={captchaToken}
                captchaKey={captchaKey}
                setCaptchaToken={setCaptchaToken}
                setCaptchaEnabled={setCaptchaEnabled}
                setCaptchaReady={setCaptchaReady}
                loading={loading}
                onSubmit={(event) => void sendCode(event)}
              />
            ) : (
              <CodeStepPanel
                theme={theme}
                email={email}
                code={code}
                onCodeChange={(next) => {
                  setCode(next);
                  if (error) setError('');
                }}
                cooldown={cooldown}
                message={message}
                hasError={Boolean(error)}
                localMailpitUrl={localMailpitUrl}
                loading={loading}
                onResetEmail={resetToEmail}
                onSubmit={(event) => void verifyCode(event)}
              />
            )}
          </div>
        </div>
      </main>

      {/* Quiet minimal footer */}
      <footer
        className="relative z-10 flex items-center justify-center px-6 py-5 text-center text-[11.5px]"
        style={{
          color: isDark ? 'rgba(237, 244, 242, 0.34)' : 'rgba(7, 30, 34, 0.38)',
        }}
      >
        <span>Liorvix Operations · 仅限授权管理员访问</span>
      </footer>
    </div>
  );
}
