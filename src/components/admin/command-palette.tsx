'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { OPS_QUICK_ACTIONS, type OpsRouteState } from '@/lib/admin-nav';
import type { AdminPermission } from '@/lib/admin-permission-constants';

export function AdminCommandPalette({
  open,
  onClose,
  onNavigate,
  permissions,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: OpsRouteState) => void;
  permissions: Set<AdminPermission>;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const results = useMemo(() => {
    const allowed = OPS_QUICK_ACTIONS.filter((a) =>
      a.permissions.some((p) => permissions.has(p)),
    );
    const q = query.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(q)),
    );
  }, [permissions, query]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  if (!open) return null;

  const pick = (route: OpsRouteState) => {
    onNavigate(route);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局快捷命令"
        className="ops-panel w-full max-w-xl overflow-hidden"
        style={{ boxShadow: 'var(--ops-shadow-lg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--ops-border)' }}
        >
          <Search className="h-5 w-5 shrink-0" style={{ color: 'var(--ops-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => (results.length > 0 ? (c + 1) % results.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => (results.length > 0 ? (c - 1 + results.length) % results.length : 0));
              } else if (e.key === 'Enter' && results[cursor]) {
                e.preventDefault();
                pick(results[cursor].route);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="输入模块名称或关键字瞬时跳转（如：音色、积分、基因、采集、Logo）…"
            className="w-full bg-transparent text-sm outline-none"
            style={{ color: 'var(--ops-ink)' }}
          />
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[var(--ops-hover)]"
            style={{ color: 'var(--ops-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2.5">
          {results.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm" style={{ color: 'var(--ops-muted)' }}>
              未匹配到对应功能
            </p>
          ) : (
            results.map((item, idx) => {
              const active = idx === cursor;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setCursor(idx)}
                  onClick={() => pick(item.route)}
                  className="flex w-full items-center justify-between gap-4 rounded-xl px-4 py-3 text-left"
                  style={{
                    backgroundColor: active ? 'var(--ops-lime)' : 'transparent',
                    color: active ? '#0b1315' : 'var(--ops-ink)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{item.label}</div>
                    <div
                      className="mt-0.5 truncate text-xs"
                      style={{ color: active ? 'rgba(11,19,21,0.72)' : 'var(--ops-muted)' }}
                    >
                      {item.hint}
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 opacity-65" />
                </button>
              );
            })
          )}
        </div>

        <div
          className="flex items-center justify-between border-t px-5 py-3 text-xs"
          style={{ borderColor: 'var(--ops-border)', color: 'var(--ops-muted)' }}
        >
          <span>↑↓ 选择 · Enter 直达 · Esc 关闭</span>
          <span>快捷键 Alt + 1~9 切换模块</span>
        </div>
      </div>
    </div>
  );
}
