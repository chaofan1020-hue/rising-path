'use client';

import type { ReactNode } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAdminPermissions } from '@/components/admin-shell';
import type { AdminPermission } from '@/lib/admin-permission-constants';

export function AdminPageShell({
  title,
  description,
  permission,
  tabs,
  actions,
  children,
}: {
  title: string;
  description: string;
  permission?: AdminPermission | AdminPermission[];
  tabs?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { loading, hasPermission } = useAdminPermissions();

  if (loading) {
    return (
      <div className="flex min-h-80 items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--admin-muted)' }} />
      </div>
    );
  }

  const permitted =
    !permission
      ? true
      : Array.isArray(permission)
        ? permission.some((p) => hasPermission(p))
        : hasPermission(permission);

  if (!permitted) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div
          className="admin-surface flex flex-col items-center justify-center px-6 py-16 text-center"
        >
          <ShieldAlert className="mb-3 h-7 w-7" style={{ color: 'var(--admin-muted-2)' }} />
          <p className="text-sm font-semibold" style={{ color: 'var(--admin-ink)' }}>
            当前账号无权访问此工作区
          </p>
          <p className="mt-1 text-xs" style={{ color: 'var(--admin-muted)' }}>
            如需开通权限，请联系超级管理员调整角色配置。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-3.25rem)]">
      <div
        className="border-b"
        style={{
          borderColor: 'var(--admin-line)',
          backgroundColor: 'var(--admin-sur)',
        }}
      >
        <div className="mx-auto flex max-w-[1360px] flex-col gap-3 px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1
                className="truncate text-lg font-semibold tracking-tight sm:text-xl"
                style={{ color: 'var(--admin-ink)' }}
              >
                {title}
              </h1>
              <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--admin-muted)' }}>
                {description}
              </p>
            </div>
            {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
          </div>
          {tabs ? <div className="pt-0.5">{tabs}</div> : null}
        </div>
      </div>
      <div className="mx-auto max-w-[1360px] px-4 py-5 sm:px-6 sm:py-6">{children}</div>
    </div>
  );
}
