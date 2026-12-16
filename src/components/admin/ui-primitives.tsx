'use client';

import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function AdminKpiCard({
  label,
  value,
  sub,
  icon,
  tone = 'default',
}: {
  label: string;
  value: string | number;
  sub?: string;
  icon?: ReactNode;
  tone?: 'default' | 'lime' | 'emerald' | 'amber' | 'rose';
}) {
  const dotColor = {
    default: 'var(--admin-muted-2)',
    lime: 'var(--admin-lime-deep)',
    emerald: '#10b981',
    amber: '#f59e0b',
    rose: '#ef4444',
  }[tone];

  return (
    <div className="admin-surface flex flex-col justify-between p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--admin-muted)' }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: dotColor }} />
          {label}
        </span>
        {icon ? (
          <span
            className="flex h-7 w-7 items-center justify-center rounded-lg"
            style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
          >
            {icon}
          </span>
        ) : null}
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <p className="text-2xl font-semibold tracking-tight tabular-nums" style={{ color: 'var(--admin-ink)' }}>
          {value}
        </p>
      </div>
      {sub ? (
        <p className="mt-1.5 truncate text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
          {sub}
        </p>
      ) : null}
    </div>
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
    <section className={`admin-surface overflow-hidden ${className}`}>
      {(title || actions) && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-5"
          style={{ borderColor: 'var(--admin-line-soft)' }}
        >
          <div className="min-w-0">
            {title ? (
              <h2 className="text-sm font-semibold tracking-tight" style={{ color: 'var(--admin-ink)' }}>
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-0.5 text-xs" style={{ color: 'var(--admin-muted)' }}>
                {description}
              </p>
            ) : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      )}
      <div className={noPadding ? '' : 'p-4 sm:p-5'}>{children}</div>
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
      className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl p-1"
      style={{ backgroundColor: 'var(--admin-sur-2)', border: '1px solid var(--admin-line-soft)' }}
      role="tablist"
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
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all"
            style={
              active
                ? {
                    backgroundColor: 'var(--admin-sur)',
                    color: 'var(--admin-ink)',
                    boxShadow: '0 1px 2px rgba(7, 30, 34, 0.08)',
                    fontWeight: 600,
                  }
                : { color: 'var(--admin-muted)' }
            }
          >
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== '' ? (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                style={{
                  backgroundColor: active ? 'var(--admin-lime)' : 'var(--admin-line-soft)',
                  color: active ? 'var(--admin-on-lime)' : 'var(--admin-muted)',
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

export type StatusTone = 'emerald' | 'amber' | 'rose' | 'sky' | 'slate' | 'lime';

const STATUS_STYLES: Record<StatusTone, string> = {
  emerald: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
  amber: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/20',
  rose: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/20',
  sky: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/20',
  slate: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 border-zinc-500/20',
  lime: 'bg-[var(--admin-lime)] text-[var(--admin-on-lime)] border-[var(--admin-lime-deep)]',
};

const DOT_STYLES: Record<StatusTone, string> = {
  emerald: 'bg-emerald-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
  slate: 'bg-zinc-400',
  lime: 'bg-[#071e22]',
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
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${STATUS_STYLES[tone]}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${DOT_STYLES[tone]} ${pulse ? 'animate-pulse' : ''}`} />
      {label}
    </span>
  );
}

export function AdminTableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="divide-y p-4" style={{ borderColor: 'var(--admin-line-soft)' }}>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <div key={rowIdx} className="grid gap-3 py-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((__, colIdx) => (
            <div
              key={colIdx}
              className="admin-skeleton h-4"
              style={{ width: colIdx === 0 ? '82%' : colIdx === cols - 1 ? '48%' : '66%' }}
            />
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
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      {icon ? (
        <div
          className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl"
          style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
        >
          {icon}
        </div>
      ) : null}
      <p className="text-sm font-medium" style={{ color: 'var(--admin-ink)' }}>{title}</p>
      {description ? (
        <p className="mt-1 max-w-sm text-xs" style={{ color: 'var(--admin-muted)' }}>{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function AdminPagination({
  page,
  totalPages,
  total,
  label = '条',
  onPageChange,
  disabled = false,
}: {
  page: number;
  totalPages: number;
  total: number;
  label?: string;
  onPageChange: (next: number) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs sm:px-5"
      style={{ borderColor: 'var(--admin-line-soft)', color: 'var(--admin-muted)' }}
    >
      <span className="tabular-nums">
        共 <strong style={{ color: 'var(--admin-ink)' }}>{total.toLocaleString('zh-CN')}</strong> {label} · 第 {page} / {Math.max(1, totalPages)} 页
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="mr-1 h-3.5 w-3.5" />上一页
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={disabled || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          下一页<ChevronRight className="ml-1 h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function AdminBanner({
  tone = 'error',
  message,
  onDismiss,
}: {
  tone?: 'error' | 'success' | 'info';
  message: string;
  onDismiss?: () => void;
}) {
  const styles = {
    error: 'border-rose-500/25 bg-rose-500/8 text-rose-700 dark:text-rose-300',
    success: 'border-emerald-500/25 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300',
    info: 'border-[var(--admin-line)] bg-[var(--admin-sur-2)] text-[var(--admin-ink)]',
  }[tone];

  return (
    <div className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium ${styles}`}>
      <span>{message}</span>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} className="opacity-70 hover:opacity-100">
          关闭
        </button>
      ) : null}
    </div>
  );
}
