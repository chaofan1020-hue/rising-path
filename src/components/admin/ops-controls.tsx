'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';

export function OpsSearchInput({
  value,
  onChange,
  placeholder = '搜索…',
  className = 'w-64',
  debounceMs = 200,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  className?: string;
  debounceMs?: number;
}) {
  const [draft, setDraft] = useState(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    const trimmed = draft.trim();
    if (trimmed === value) return;
    const t = window.setTimeout(() => {
      onChangeRef.current(trimmed);
    }, debounceMs);
    return () => window.clearTimeout(t);
  }, [debounceMs, draft, value]);

  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <Search
        className="pointer-events-none absolute left-3 h-4 w-4"
        style={{ color: 'var(--ops-muted-2)' }}
      />
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onChangeRef.current(draft.trim());
          } else if (e.key === 'Escape' && draft) {
            setDraft('');
            onChangeRef.current('');
          }
        }}
        placeholder={placeholder}
        className="ops-input w-full pr-8 pl-9"
      />
      {draft ? (
        <button
          type="button"
          onClick={() => {
            setDraft('');
            onChangeRef.current('');
          }}
          className="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--ops-hover)]"
          style={{ color: 'var(--ops-muted)' }}
          aria-label="清空搜索"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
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
  total?: number;
  label?: string;
  onPageChange: (next: number) => void;
  disabled?: boolean;
}) {
  if (totalPages <= 1 && (total === undefined || total === 0)) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5 text-[13px] sm:px-6"
      style={{ borderColor: 'var(--ops-border)', color: 'var(--ops-muted)' }}
    >
      <span className="tabular-nums">
        {total !== undefined ? `共 ${total.toLocaleString('zh-CN')} ${label} · ` : ''}第 {page} / {Math.max(1, totalPages)} 页
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="ops-btn ops-btn-sm"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="h-4 w-4" />上一页
        </button>
        <button
          type="button"
          className="ops-btn ops-btn-sm"
          disabled={disabled || page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          下一页<ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export function OpsDrawer({
  open,
  title,
  subtitle,
  onClose,
  widthClass = 'max-w-2xl',
  actions,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  widthClass?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/45" onClick={onClose} aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        className={`relative z-10 flex h-full w-full ${widthClass} flex-col border-l`}
        style={{
          backgroundColor: 'var(--ops-panel)',
          borderColor: 'var(--ops-border)',
          boxShadow: 'var(--ops-shadow-lg)',
        }}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-4 border-b px-6 py-5"
          style={{ borderColor: 'var(--ops-border)' }}
        >
          <div className="min-w-0">
            <h3 className="truncate text-lg font-semibold tracking-tight" style={{ color: 'var(--ops-ink)' }}>
              {title}
            </h3>
            {subtitle ? (
              <p className="mt-1 truncate text-[13px]" style={{ color: 'var(--ops-muted)' }}>
                {subtitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <button type="button" onClick={onClose} className="ops-btn ops-btn-sm" aria-label="关闭抽屉">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-6">{children}</div>
      </aside>
    </div>
  );
}
