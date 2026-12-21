'use client';

import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export { AdminPagination, OpsDrawer, OpsSearchInput } from '@/components/admin/ops-controls';

export type StatusTone = 'emerald' | 'amber' | 'rose' | 'sky' | 'slate' | 'lime' | 'blue';

const TONE_CLASS: Record<StatusTone, string> = {
  emerald: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  amber: 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25',
  rose: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
  lime: 'bg-[#e6fc5c] text-[#0c181a] border-[#cde532]',
  sky: 'bg-[#0c181a]/8 text-[#0c181a] dark:bg-[#e6fc5c]/15 dark:text-[#e6fc5c] border-[#0c181a]/15 dark:border-[#e6fc5c]/30',
  blue: 'bg-[#0c181a]/8 text-[#0c181a] dark:bg-[#e6fc5c]/15 dark:text-[#e6fc5c] border-[#0c181a]/15 dark:border-[#e6fc5c]/30',
  slate: 'bg-stone-500/10 text-stone-700 dark:text-stone-300 border-stone-500/20',
};

const DOT_CLASS: Record<StatusTone, string> = {
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  lime: 'bg-[#0c181a]',
  sky: 'bg-[#0c181a] dark:bg-[#e6fc5c]',
  blue: 'bg-[#0c181a] dark:bg-[#e6fc5c]',
  slate: 'bg-stone-400',
};

export function AdminStatusPill({
  label,
  tone = 'slate',
  pulse = false,
}: {
  label: string;
  tone?: StatusTone;
  pulse?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_CLASS[tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASS[tone]} ${pulse ? 'animate-pulse' : ''}`} />
      {label}
    </span>
  );
}

export function AdminKpiCard({
  label,
  value,
  sub,
  icon,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: string | number;
  sub?: string;
  icon?: ReactNode;
  tone?: 'default' | 'lime' | 'emerald' | 'amber' | 'rose' | 'blue';
  onClick?: () => void;
}) {
  const accentColor = {
    default: 'var(--ops-border-strong)',
    lime: 'var(--ops-lime-deep)',
    blue: 'var(--ops-lime-deep)',
    emerald: '#10b981',
    amber: '#f59e0b',
    rose: '#ef4444',
  }[tone];

  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`ops-panel flex flex-col justify-between p-5 text-left sm:p-6 ${
        onClick ? 'hover:border-[var(--ops-border-strong)]' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-[13px] font-medium" style={{ color: 'var(--ops-muted)' }}>
          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: accentColor }} />
          {label}
        </span>
        {icon ? (
          <span
            className="flex h-9 w-9 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-ink-2)' }}
          >
            {icon}
          </span>
        ) : null}
      </div>
      <div
        className="font-display mt-3 text-[28px] leading-none font-semibold tracking-tight tabular-nums sm:text-[32px]"
        style={{ color: 'var(--ops-ink)' }}
      >
        {value}
      </div>
      {sub ? (
        <div className="mt-2.5 truncate text-[12.5px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
          {sub}
        </div>
      ) : null}
    </Comp>
  );
}

export function AdminSectionCard({
  title,
  description,
  actions,
  children,
  noPadding = false,
  className = '',
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  noPadding?: boolean;
  className?: string;
}) {
  return (
    <section className={`ops-panel overflow-hidden ${className}`}>
      {(title || actions) && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4 sm:px-6"
          style={{ borderColor: 'var(--ops-border)' }}
        >
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[15px] font-semibold tracking-tight" style={{ color: 'var(--ops-ink)' }}>
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-1 text-[13px]" style={{ color: 'var(--ops-muted)' }}>
                {description}
              </p>
            ) : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      )}
      <div className={noPadding ? '' : 'p-5 sm:p-6'}>{children}</div>
    </section>
  );
}

export function AdminSegmentedTabs<T extends string>({
  items,
  value,
  onChange,
}: {
  items: Array<{ id: T; label: string; badge?: string | number }>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div
      role="tablist"
      className="inline-flex flex-wrap items-center gap-1 rounded-xl border p-1"
      style={{ backgroundColor: 'var(--ops-subtle)', borderColor: 'var(--ops-border)' }}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className="inline-flex h-8 items-center gap-2 rounded-lg px-3.5 text-[13px] font-medium"
            style={
              active
                ? {
                    backgroundColor: 'var(--ops-panel)',
                    color: 'var(--ops-ink)',
                    boxShadow: '0 1px 3px rgba(12, 24, 26, 0.08)',
                  }
                : { color: 'var(--ops-muted)' }
            }
          >
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null ? (
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                style={{
                  backgroundColor: active ? 'var(--ops-lime)' : 'var(--ops-border)',
                  color: active ? '#0b1315' : 'var(--ops-muted)',
                }}
              >
                {item.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function AdminBanner({
  tone = 'info',
  message,
  onDismiss,
}: {
  tone?: 'error' | 'success' | 'info';
  message: string;
  onDismiss?: () => void;
}) {
  const styles = {
    error: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
    success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
    info: 'border-[var(--ops-border-strong)] bg-[var(--ops-subtle)] text-[var(--ops-ink)]',
  }[tone];
  const Icon = tone === 'error' ? AlertCircle : tone === 'success' ? CheckCircle2 : Info;
  return (
    <div className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13.5px] ${styles}`}>
      <div className="flex min-w-0 items-center gap-2.5">
        <Icon className="h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">{message}</span>
      </div>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} className="shrink-0 opacity-70 hover:opacity-100">
          <X className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

export function AdminTableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="divide-y px-5 py-3 sm:px-6" style={{ borderColor: 'var(--ops-border)' }}>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className="grid gap-4 py-3.5"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: cols }).map((__, c) => (
            <div key={c} className="ops-skeleton h-4" style={{ width: c === 0 ? '78%' : '56%' }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function AdminEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {icon ? (
        <div
          className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl"
          style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
        >
          {icon}
        </div>
      ) : null}
      <p className="text-sm font-semibold" style={{ color: 'var(--ops-ink)' }}>
        {title}
      </p>
      {description ? (
        <p className="mt-1.5 max-w-md text-[13px]" style={{ color: 'var(--ops-muted)' }}>
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
