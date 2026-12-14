'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronRight, ExternalLink, LogOut, Menu, Moon, ShieldCheck, Sun, X } from 'lucide-react';
import { createContext, Suspense, useContext, useEffect, useMemo, useState } from 'react';
import { adminNavGroups, findAdminNavMeta, isAdminNavActive } from '@/lib/admin-nav';
import { type AdminPermission } from '@/lib/admin-permission-constants';

interface AdminPermissionContextValue {
  role: string | null;
  permissions: Set<AdminPermission>;
  loading: boolean;
  hasPermission: (permission: AdminPermission) => boolean;
}

const AdminPermissionContext = createContext<AdminPermissionContextValue>({
  role: null,
  permissions: new Set(),
  loading: true,
  hasPermission: () => false,
});

export function useAdminPermissions() {
  return useContext(AdminPermissionContext);
}

function roleLabel(role: string | null): string {
  if (role === 'super_admin' || role === 'legacy_super_admin') return '超级管理员';
  if (role === 'content_admin') return '内容管理员';
  if (role === 'support_admin') return '支持管理员';
  return '管理员';
}

export function AdminShell({
  role,
  permissions,
  children,
}: {
  role: string | null;
  permissions: AdminPermission[];
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: '#f8f9f8' }} />}>
      <AdminShellInner role={role} permissions={permissions}>{children}</AdminShellInner>
    </Suspense>
  );
}

function AdminShellInner({
  role,
  permissions: permissionKeys,
  children,
}: {
  role: string | null;
  permissions: AdminPermission[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isLogin = pathname === '/admin/login';
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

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

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { window.localStorage.setItem('lrx_theme', next); } catch {}
  };

  const permissions = useMemo(() => new Set(permissionKeys), [permissionKeys]);
  const permissionContext = useMemo<AdminPermissionContextValue>(() => ({
    role,
    permissions,
    loading: false,
    hasPermission: (permission) => permissions.has(permission),
  }), [permissions, role]);

  const visibleGroups = useMemo(
    () => adminNavGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => permissions.has(item.permission)) }))
      .filter((group) => group.items.length > 0),
    [permissions],
  );
  const breadcrumb = findAdminNavMeta(pathname, searchParams);

  const signOut = async () => {
    await fetch('/api/admin/password', { method: 'DELETE' });
    window.location.href = '/admin/login';
  };

  if (isLogin) {
    return (
      <AdminPermissionContext.Provider value={permissionContext}>
        <div data-admin-login data-admin-theme={theme}>{children}</div>
      </AdminPermissionContext.Provider>
    );
  }

  const renderNavGroups = (onNavigate?: () => void) => (
    <div className="space-y-4">
      {visibleGroups.map((group) => (
        <div key={group.id}>
          <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--admin-muted-2)' }}>
            {group.label}
          </div>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isAdminNavActive(pathname, searchParams, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  style={active ? { backgroundColor: 'var(--admin-lime)', color: 'var(--admin-on-lime)' } : { color: 'var(--admin-muted)' }}
                  className={`flex min-w-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active ? 'font-semibold shadow-xs' : 'hover:opacity-90'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div data-admin-shell data-admin-theme={theme} className="min-h-screen">
      <header
        className="fixed inset-x-0 top-0 z-50 h-14 border-b backdrop-blur"
        style={{ backgroundColor: 'var(--admin-sur)', borderColor: 'var(--admin-line)' }}
      >
        <div className="flex h-full min-w-0 items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border md:hidden"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)' }}
              onClick={() => setMobileOpen((open) => !open)}
              aria-label={mobileOpen ? '关闭后台导航' : '打开后台导航'}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
            <Link href="/admin" className="flex min-w-0 items-center gap-2.5 font-semibold">
              <span
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                style={{ backgroundColor: 'var(--admin-lime)', color: 'var(--admin-on-lime)' }}
              >
                <ShieldCheck className="h-4 w-4" />
              </span>
              <span className="min-w-0 truncate">
                <span className="block text-sm font-semibold leading-5" style={{ color: 'var(--admin-ink)' }}>Liorvix</span>
                <span className="block text-[11px] font-normal leading-4 max-[420px]:hidden" style={{ color: 'var(--admin-muted-2)' }}>运营后台</span>
              </span>
            </Link>
            <div className="hidden items-center gap-1.5 pl-3 text-xs lg:flex" style={{ color: 'var(--admin-muted)' }}>
              <span>{breadcrumb.groupLabel}</span>
              <ChevronRight className="h-3.5 w-3.5 opacity-60" />
              <span className="font-semibold" style={{ color: 'var(--admin-ink)' }}>{breadcrumb.itemLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className="hidden rounded-full border px-3 py-1 text-xs font-medium sm:inline-flex"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
            >
              {roleLabel(role)}
            </span>
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-ink)' }}
              aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
              title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              href="/app"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium sm:px-3"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-ink)' }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">工作台</span>
            </Link>
            <button
              type="button"
              onClick={() => void signOut()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium sm:px-3"
              style={{ borderColor: 'var(--admin-line)', color: 'var(--admin-muted)' }}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">退出</span>
            </button>
          </div>
        </div>
      </header>

      <aside
        className="fixed inset-y-14 left-0 z-40 hidden w-60 border-r md:block"
        style={{ backgroundColor: 'var(--admin-sur)', borderColor: 'var(--admin-line)' }}
      >
        <nav className="h-full overflow-y-auto px-3 py-4" aria-label="管理员导航">
          {renderNavGroups()}
        </nav>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-14 z-40 border-t md:hidden"
          style={{ backgroundColor: 'var(--admin-sur)', borderColor: 'var(--admin-line)' }}
        >
          <nav className="h-full overflow-y-auto p-4" aria-label="管理员导航">
            {renderNavGroups(() => setMobileOpen(false))}
          </nav>
        </div>
      )}

      <AdminPermissionContext.Provider value={permissionContext}>
        <main className="min-h-[calc(100vh-3.5rem)] pt-14 md:pl-60">{children}</main>
      </AdminPermissionContext.Provider>
    </div>
  );
}
