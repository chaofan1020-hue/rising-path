'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Lock, Moon, Sun } from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';
import { AdminLoginShowcase } from '@/components/admin/login-showcase';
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

  const headingTitle =
    mode === 'password' && passwordLoginAllowed
      ? '启动密码进入后台'
      : step === 'code'
        ? '输入 6 位验证码'
        : '登录运营控制台';

  const headingDesc =
    mode === 'password' && passwordLoginAllowed
      ? '当前环境尚未绑定超级管理员。请先用启动密码进入，再在「系统管理 → 管理员账号」绑定邮箱。'
      : step === 'code'
        ? '我们已向已绑定的管理员邮箱发送一次性 6 位数字验证码，支持直接粘贴。'
        : '使用已绑定的管理员邮箱收取一次性验证码进入控制台。';

  return (
    <div
      data-admin-login
      data-admin-theme={theme}
      className="grid min-h-dvh w-full grid-cols-1 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,1fr)]"
      style={{
        backgroundColor: theme === 'dark' ? '#071214' : '#f6f8f7',
        color: theme === 'dark' ? '#edf4f2' : '#071e22',
        colorScheme: theme,
      }}
    >
      <section
        className="relative flex min-h-dvh flex-col justify-between px-6 py-6 sm:px-10 sm:py-8 xl:px-16"
        style={{
          background:
            theme === 'dark'
              ? 'radial-gradient(85% 48% at 0% 0%, rgba(232, 254, 100, 0.055), transparent 58%), var(--admin-bg)'
              : 'radial-gradient(85% 48% at 0% 0%, rgba(232, 254, 100, 0.14), transparent 58%), linear-gradient(180deg, #ffffff 0%, #f9fbfa 60%, #f4f7f6 100%)',
        }}
      >
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-[10px] shadow-xs"
              style={{
                backgroundColor: theme === 'dark' ? '#FFFFFF' : '#111111',
                color: theme === 'dark' ? '#111111' : '#FFFFFF',
              }}
            >
              <LiorvixMark className="h-2.5 w-5" />
            </span>
            <div className="leading-none">
              <div className="text-[15px] font-semibold tracking-[-0.02em]">Liorvix</div>
              <div
                className="mt-0.5 font-mono text-[9.5px] tracking-[0.12em] uppercase"
                style={{ color: 'var(--admin-muted-2)' }}
              >
                Admin Console
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur)',
                color: 'var(--admin-muted)',
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">返回工作台</span>
            </Link>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur)',
                color: 'var(--admin-muted)',
              }}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </header>

        <main className="mx-auto my-auto w-full max-w-[392px] py-10">
          <div className="mb-7">
            <div
              className="mb-3 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-medium tracking-[0.08em] uppercase"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur)',
                color: 'var(--admin-muted)',
              }}
            >
              <Lock className="h-3 w-3" />
              {step === 'code' ? 'STEP 2 / 2 · VERIFY OTP' : 'AUTHORIZED PERSONNEL ONLY'}
            </div>
            <h1 className="text-[28px] leading-[1.18] font-semibold tracking-[-0.032em] sm:text-[30px]">
              {headingTitle}
            </h1>
            <p className="mt-2.5 text-[13.5px] leading-relaxed" style={{ color: 'var(--admin-muted)' }}>
              {headingDesc}
            </p>
          </div>

          {passwordLoginAllowed && (
            <div
              className="mb-6 grid grid-cols-2 gap-1 rounded-xl border p-1"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)' }}
            >
              <button
                type="button"
                className="rounded-lg px-3 py-2 text-[13px] font-medium transition-all"
                style={
                  mode === 'otp'
                    ? {
                        backgroundColor: 'var(--admin-sur)',
                        color: 'var(--admin-ink)',
                        boxShadow: '0 1px 2px rgba(7,30,34,0.08)',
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
                className="rounded-lg px-3 py-2 text-[13px] font-medium transition-all"
                style={
                  mode === 'password'
                    ? {
                        backgroundColor: 'var(--admin-sur)',
                        color: 'var(--admin-ink)',
                        boxShadow: '0 1px 2px rgba(7,30,34,0.08)',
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
              className="mb-5 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-snug"
              style={{
                borderColor: theme === 'dark' ? 'rgba(248, 113, 113, 0.35)' : 'rgba(220, 38, 38, 0.25)',
                backgroundColor: theme === 'dark' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(254, 242, 242, 0.9)',
                color: theme === 'dark' ? '#FCA5A5' : '#B91C1C',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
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
        </main>

        <footer
          className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
          style={{ color: 'var(--admin-muted-2)' }}
        >
          <span className="font-mono tracking-[0.12em] uppercase">RBAC · AUDIT LOGGED</span>
          <span>© Liorvix Operations</span>
        </footer>
      </section>

      <AdminLoginShowcase />
    </div>
  );
}
