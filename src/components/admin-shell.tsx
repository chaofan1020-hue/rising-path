'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  ChevronRight,
  Command,
  ExternalLink,
  LogOut,
  Menu,
  Moon,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';
import { createContext, Suspense, useContext, useEffect, useMemo, useState } from 'react';
import {
  adminNavGroups,
  findAdminNavMeta,
  isAdminNavActive,
} from '@/lib/admin-nav';
import { type AdminPermission } from '@/lib/admin-permission-constants';
import { AdminCommandPalette } from '@/components/admin/command-palette';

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
    <Suspense fallback={<div className="min-h-screen" style={{ background: '#f6f8f7' }} />}>
      <AdminShellInner role={role} permissions={permissions}>
        {children}
      </AdminShellInner>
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
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCmdOpen((prev) => !prev);
        setCmdQuery('');
      } else if (event.key === 'Escape') {
        setCmdOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      window.localStorage.setItem('lrx_theme', next);
    } catch {}
  };

  const permissions = useMemo(() => new Set(permissionKeys), [permissionKeys]);
  const permissionContext = useMemo<AdminPermissionContextValue>(
    () => ({
      role,
      permissions,
      loading: false,
      hasPermission: (permission) => permissions.has(permission),
    }),
    [permissions, role],
  );

  const visibleGroups = useMemo(
    () =>
      adminNavGroups
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => permissions.has(item.permission)),
        }))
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
        {children}
      </AdminPermissionContext.Provider>
    );
  }

  const renderNavGroups = (onNavigate?: () => void) => (
    <div className="space-y-5">
      {visibleGroups.map((group) => (
        <div key={group.id}>
          <div
            className="px-3 pb-1.5 text-[10px] font-semibold tracking-[0.08em] uppercase"
            style={{ color: 'var(--admin-muted-2)' }}
          >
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
                  data-active={active ? 'true' : 'false'}
                  className="admin-nav-link flex min-w-0 items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium"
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
        className="fixed inset-x-0 top-0 z-50 h-13 border-b backdrop-blur-md"
        style={{
          backgroundColor: theme === 'dark' ? 'rgba(12, 27, 30, 0.88)' : 'rgba(255, 255, 255, 0.88)',
          borderColor: 'var(--admin-line)',
        }}
      >
        <div className="flex h-full min-w-0 items-center justify-between gap-3 px-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border md:hidden"
              style={{ borderColor: 'var(--admin-line)', backgroundColor: 'var(--admin-sur-2)' }}
              onClick={() => setMobileOpen((open) => !open)}
              aria-label={mobileOpen ? '关闭导航' : '打开导航'}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>

            <Link href="/admin" className="flex shrink-0 items-center gap-2.5">
              <span
                className="flex h-7 w-7 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: theme === 'dark' ? '#FFFFFF' : '#111111',
                  color: theme === 'dark' ? '#111111' : '#FFFFFF',
                }}
              >
                <LiorvixMark className="h-2.5 w-5" />
              </span>
              <div className="flex items-baseline gap-1.5">
                <span className="text-sm font-bold tracking-tight" style={{ color: 'var(--admin-ink)' }}>
                  Liorvix
                </span>
                <span
                  className="hidden rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase sm:inline"
                  style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-muted)' }}
                >
                  Console
                </span>
              </div>
            </Link>

            <div className="hidden items-center gap-1.5 pl-2 text-xs md:flex" style={{ color: 'var(--admin-muted)' }}>
              <span className="opacity-35">/</span>
              <span>{breadcrumb.groupLabel}</span>
              <ChevronRight className="h-3.5 w-3.5 opacity-50" />
              <span className="font-semibold" style={{ color: 'var(--admin-ink)' }}>
                {breadcrumb.itemLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                setCmdQuery('');
                setCmdOpen(true);
              }}
              className="hidden h-8 items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors sm:inline-flex"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur-2)',
                color: 'var(--admin-muted)',
              }}
              title="快速跳转 (Ctrl/⌘ + K)"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">快速跳转…</span>
              <kbd
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px]"
                style={{ backgroundColor: 'var(--admin-sur)', color: 'var(--admin-muted-2)' }}
              >
                <Command className="h-2.5 w-2.5" />K
              </kbd>
            </button>

            <span
              className="hidden rounded-full border px-2.5 py-1 text-[11px] font-medium lg:inline-flex"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur-2)',
                color: 'var(--admin-muted)',
              }}
            >
              {roleLabel(role)}
            </span>

            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur-2)',
                color: 'var(--admin-ink)',
              }}
              aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <Link
              href="/app"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium"
              style={{
                borderColor: 'var(--admin-line)',
                backgroundColor: 'var(--admin-sur-2)',
                color: 'var(--admin-ink)',
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">产品端</span>
            </Link>

            <button
              type="button"
              onClick={() => void signOut()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors hover:opacity-80"
              style={{ borderColor: 'var(--admin-line)', color: 'var(--admin-muted)' }}
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">退出</span>
            </button>
          </div>
        </div>
      </header>

      <aside
        className="fixed inset-y-13 left-0 z-40 hidden w-56 flex-col justify-between border-r md:flex"
        style={{ backgroundColor: 'var(--admin-sur)', borderColor: 'var(--admin-line)' }}
      >
        <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="管理员导航">
          {renderNavGroups()}
        </nav>
        <div
          className="border-t px-4 py-3 text-[11px]"
          style={{ borderColor: 'var(--admin-line-soft)', color: 'var(--admin-muted-2)' }}
        >
          <div className="flex items-center justify-between">
            <span>Liorvix Ops</span>
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              在线
            </span>
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <div
          className="fixed inset-x-0 bottom-0 top-13 z-40 border-t md:hidden"
          style={{ backgroundColor: 'var(--admin-sur)', borderColor: 'var(--admin-line)' }}
        >
          <nav className="h-full overflow-y-auto p-4" aria-label="管理员导航">
            {renderNavGroups(() => setMobileOpen(false))}
          </nav>
        </div>
      )}

      <AdminCommandPalette
        open={cmdOpen}
        query={cmdQuery}
        onQueryChange={setCmdQuery}
        onClose={() => setCmdOpen(false)}
        permissions={permissions}
      />

      <AdminPermissionContext.Provider value={permissionContext}>
        <main className="min-h-[calc(100vh-3.25rem)] pt-13 md:pl-56">{children}</main>
      </AdminPermissionContext.Provider>
    </div>
  );
}
