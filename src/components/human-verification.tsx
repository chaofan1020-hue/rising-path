'use client';

import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import 'altcha';
import 'altcha/i18n/zh-cn';
import 'altcha/i18n/zh-tw';
import 'altcha/i18n/en';
import type {} from 'altcha/types/react';

const ALTCHA_CONFIGURATION = JSON.stringify({
  hideFooter: true,
  hideLogo: true,
});

const ALTCHA_LIGHT_STYLE = {
  width: '100%',
  maxWidth: '100%',
  colorScheme: 'light',
  '--altcha-border-color': 'rgba(7, 30, 34, 0.16)',
  '--altcha-border-radius': '12px',
  '--altcha-color-base': '#ffffff',
  '--altcha-color-base-content': '#071e22',
  '--altcha-color-neutral': '#eef2f1',
  '--altcha-color-neutral-content': '#3f5659',
  '--altcha-checkbox-border-color': 'rgba(7, 30, 34, 0.36)',
  '--altcha-color-primary': '#071e22',
  '--altcha-color-primary-content': '#e8fe64',
  '--altcha-color-success': '#059669',
  '--altcha-color-success-content': '#ffffff',
  '--altcha-max-width': '100%',
} as const;

const ALTCHA_DARK_STYLE = {
  width: '100%',
  maxWidth: '100%',
  colorScheme: 'dark',
  '--altcha-border-color': 'rgba(237, 244, 242, 0.18)',
  '--altcha-border-radius': '12px',
  '--altcha-color-base': '#0d2024',
  '--altcha-color-base-content': '#edf4f2',
  '--altcha-color-neutral': '#173036',
  '--altcha-color-neutral-content': '#b8ccc9',
  '--altcha-checkbox-border-color': 'rgba(237, 244, 242, 0.42)',
  '--altcha-color-primary': '#e8fe64',
  '--altcha-color-primary-content': '#071214',
  '--altcha-color-success': '#10b981',
  '--altcha-color-success-content': '#071214',
  '--altcha-max-width': '100%',
} as const;

type AltchaWidgetElement = HTMLElement & {
  reset: () => void;
  verify: () => Promise<unknown>;
};

function localeToAltchaLanguage(locale?: string): string {
  if (locale === 'zh-TW' || locale === 'zh-tw') return 'zh-tw';
  if (locale === 'en') return 'en';
  return 'zh-cn';
}

function isVerifiedPayload(detail: { payload?: string; state?: string } | undefined): detail is { payload: string; state: string } {
  return detail?.state === 'verified' && typeof detail.payload === 'string' && detail.payload.length > 0;
}

const AltchaWidget = memo(function AltchaWidget({
  language,
  onToken,
  resetSignal = 0,
  theme = 'light',
  styleOverrides,
}: {
  language: string;
  onToken: (token: string | null) => void;
  resetSignal?: number;
  theme?: 'light' | 'dark';
  styleOverrides?: Record<string, string>;
}) {
  const widgetRef = useRef<AltchaWidgetElement | null>(null);
  const onTokenRef = useRef(onToken);
  const lastResetSignalRef = useRef(resetSignal);

  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    const widget = widgetRef.current;
    if (!widget) return undefined;

    const handleStateChange = (event: Event) => {
      const detail = (event as CustomEvent<{ payload?: string; state?: string }>).detail;
      if (isVerifiedPayload(detail)) {
        onTokenRef.current(detail.payload);
        return;
      }
      if (detail?.state === 'error' || detail?.state === 'expired' || detail?.state === 'unverified') {
        onTokenRef.current(null);
      }
    };

    widget.addEventListener('statechange', handleStateChange);
    return () => {
      widget.removeEventListener('statechange', handleStateChange);
    };
  }, []);

  useEffect(() => {
    if (resetSignal === lastResetSignalRef.current) return;
    lastResetSignalRef.current = resetSignal;
    const widget = widgetRef.current;
    if (!widget) return;
    onTokenRef.current(null);
    widget.reset();
  }, [resetSignal]);

  const mergedStyle = {
    ...(theme === 'dark' ? ALTCHA_DARK_STYLE : ALTCHA_LIGHT_STYLE),
    ...styleOverrides,
  };

  return (
    <div className="w-full">
      <altcha-widget
        ref={(node) => {
          widgetRef.current = node as AltchaWidgetElement | null;
        }}
        auto="off"
        challenge="/api/auth/captcha"
        configuration={ALTCHA_CONFIGURATION}
        language={language}
        type="checkbox"
        style={mergedStyle}
      />
    </div>
  );
});

export function HumanVerification({
  onToken,
  onEnabled,
  resetSignal = 0,
  language,
  enabledHint,
  theme = 'light',
  styleOverrides,
}: {
  onToken: (token: string | null) => void;
  onEnabled?: (enabled: boolean) => void;
  resetSignal?: number;
  language?: string;
  /**
   * Server-rendered pages already know this flag. Passing it skips the
   * `/api/auth/config` round trip that otherwise delays the widget from
   * appearing (and, on a distant edge, delays the whole form).
   */
  enabledHint?: boolean;
  theme?: 'light' | 'dark';
  styleOverrides?: Record<string, string>;
}) {
  const [enabled, setEnabled] = useState<boolean | null>(
    typeof enabledHint === 'boolean' ? enabledHint : null,
  );
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const onEnabledRef = useRef(onEnabled);
  const onTokenRef = useRef(onToken);
  const isClient = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );

  useEffect(() => {
    onEnabledRef.current = onEnabled;
    onTokenRef.current = onToken;
  }, [onEnabled, onToken]);

  useEffect(() => {
    if (typeof enabledHint === 'boolean') {
      onEnabledRef.current?.(enabledHint);
      if (!enabledHint) onTokenRef.current(null);
      return undefined;
    }

    let cancelled = false;
    setError('');
    void fetch('/api/auth/config', { cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json() as { captchaEnabled?: boolean };
        if (cancelled) return;
        const nextEnabled = Boolean(data.captchaEnabled);
        setEnabled(nextEnabled);
        onEnabledRef.current?.(nextEnabled);
        if (!nextEnabled) onTokenRef.current(null);
      })
      .catch(() => {
        if (cancelled) return;
        setError('人机验证加载失败');
        setEnabled(null);
        onEnabledRef.current?.(true);
        onTokenRef.current(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabledHint, reloadKey]);

  if (error) {
    return (
      <button
        type="button"
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-3 text-left text-sm dark:border-zinc-800 dark:bg-zinc-900"
        onClick={() => {
          setError('');
          setReloadKey((value) => value + 1);
        }}
      >
        <span>{error}</span>
        <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">
          <RefreshCw className="h-3.5 w-3.5" />
          重试
        </span>
      </button>
    );
  }

  if (enabled === null || !isClient) {
    return (
      <div
        className="flex min-h-[54px] items-center gap-2 rounded-xl border px-3.5 text-[13px]"
        style={
          theme === 'dark'
            ? {
                borderColor: 'rgba(255, 255, 255, 0.09)',
                backgroundColor: '#091114',
                color: 'rgba(237, 244, 242, 0.55)',
              }
            : {
                borderColor: 'rgba(7, 30, 34, 0.11)',
                backgroundColor: '#f9fbfa',
                color: 'rgba(7, 30, 34, 0.55)',
              }
        }
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在加载人机验证
      </div>
    );
  }

  if (!enabled) return null;

  return (
    <AltchaWidget
      language={localeToAltchaLanguage(language)}
      onToken={onToken}
      resetSignal={resetSignal}
      theme={theme}
      styleOverrides={styleOverrides}
    />
  );
}
