'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { adminQuickActions } from '@/lib/admin-nav';
import type { AdminPermission } from '@/lib/admin-permission-constants';

export function AdminCommandPalette({
  open,
  query,
  onQueryChange,
  onClose,
  permissions,
}: {
  open: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  onClose: () => void;
  permissions: Set<AdminPermission>;
}) {
  const router = useRouter();

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return adminQuickActions
      .filter((item) => permissions.has(item.permission))
      .filter(
        (item) =>
          !q
          || item.label.toLowerCase().includes(q)
          || item.hint.toLowerCase().includes(q)
          || item.keywords.some((kw) => kw.toLowerCase().includes(q)),
      );
  }, [permissions, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[14vh] backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--admin-sur)',
          borderColor: 'var(--admin-line)',
          boxShadow: 'var(--admin-shadow-lg)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: 'var(--admin-line-soft)' }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--admin-muted)' }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="输入模块名快速跳转（如：采集、积分、基因、日志）…"
            className="w-full !border-0 !bg-transparent text-sm outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1.5 py-0.5 text-[11px]"
            style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
          >
            ESC
          </button>
        </div>
        <div className="max-h-72 overflow-y-auto p-2">
          {items.map((item) => (
            <button
              key={item.href}
              type="button"
              onClick={() => {
                onClose();
                router.push(item.href);
              }}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs transition-colors hover:bg-[var(--admin-sur-2)]"
            >
              <span className="font-medium" style={{ color: 'var(--admin-ink)' }}>
                {item.label}
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--admin-muted-2)' }}>
                {item.hint}
              </span>
            </button>
          ))}
          {items.length === 0 && (
            <p className="py-8 text-center text-xs" style={{ color: 'var(--admin-muted)' }}>
              没有匹配的快捷入口
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
