'use client';

import { Loader2 } from 'lucide-react';
import { useAdminPermissions } from '@/components/admin-shell';
import type { AdminPermission } from '@/lib/admin-permission-constants';

export function AdminPageShell({
  title,
  description,
  permission,
  actions,
  children,
}: {
  title: string;
  description: string;
  permission: AdminPermission;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { loading, hasPermission } = useAdminPermissions();

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: 'var(--admin-muted)' }} />
      </div>
    );
  }

  if (!hasPermission(permission)) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div
          className="rounded-xl border border-dashed p-10 text-center text-sm"
          style={{ borderColor: 'var(--admin-line)', color: 'var(--admin-muted)', backgroundColor: 'var(--admin-sur)' }}
        >
          当前角色无权访问此页面
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-3.5rem)]" style={{ backgroundColor: 'var(--admin-bg)', color: 'var(--admin-ink)' }}>
      <div className="border-b" style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur)' }}>
        <div className="mx-auto flex min-h-14 max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight" style={{ color: 'var(--admin-ink)' }}>{title}</h1>
            <p className="hidden truncate text-xs sm:block" style={{ color: 'var(--admin-muted)' }}>{description}</p>
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
      </div>
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 md:py-7">{children}</div>
    </div>
  );
}
