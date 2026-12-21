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
  refreshing = false,
  fullHeight = false,
  children,
}: {
  title: string;
  description?: string;
  permission?: AdminPermission | AdminPermission[];
  tabs?: ReactNode;
  actions?: ReactNode;
  refreshing?: boolean;
  fullHeight?: boolean;
  children: ReactNode;
}) {
  const { hasPermission } = useAdminPermissions();

  const permitted =
    !permission
      ? true
      : Array.isArray(permission)
        ? permission.some((p) => hasPermission(p))
        : hasPermission(permission);

  if (!permitted) {
    return (
      <div className="p-8">
        <div className="ops-panel flex flex-col items-center justify-center px-8 py-20 text-center">
          <ShieldAlert className="mb-3 h-8 w-8" style={{ color: 'var(--ops-muted)' }} />
          <p className="text-base font-semibold" style={{ color: 'var(--ops-ink)' }}>
            当前管理员角色无此模块访问权限
          </p>
          <p className="mt-1.5 text-[13.5px]" style={{ color: 'var(--ops-muted)' }}>
            如需开通权限，请联系超级管理员在「系统与安全」中调整角色。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex flex-col ${fullHeight ? 'h-screen overflow-hidden' : 'min-h-screen'}`}>
      <header
        className="sticky top-0 z-20 shrink-0 border-b px-6 py-4 sm:px-8 sm:py-5"
        style={{
          backgroundColor: 'var(--ops-panel)',
          borderColor: 'var(--ops-border)',
        }}
      >
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-wrap items-center gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h1
                  className="font-display truncate text-xl font-semibold tracking-tight sm:text-[23px]"
                  style={{ color: 'var(--ops-ink)' }}
                >
                  {title}
                </h1>
                {refreshing ? (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs"
                    style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    同步中
                  </span>
                ) : null}
              </div>
              {description ? (
                <p className="mt-1 truncate text-[13px]" style={{ color: 'var(--ops-muted)' }}>
                  {description}
                </p>
              ) : null}
            </div>
            {tabs ? <div className="shrink-0">{tabs}</div> : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div> : null}
        </div>
      </header>

      <div className={fullHeight ? 'flex-1 overflow-hidden' : 'flex-1 px-6 py-6 sm:px-8 sm:py-7'}>
        {children}
      </div>
    </div>
  );
}
