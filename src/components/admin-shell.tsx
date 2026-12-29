'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { Menu, Search, X } from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { AdminCommandPalette } from '@/components/admin/command-palette';
import { OpsLeftRailContent } from '@/components/admin/ops-left-rail';
import { AdminOverviewPanel } from '@/components/admin/overview-panel';
import { OpsTrafficView } from '@/components/admin/ops-traffic-view';
import { OpsStudentsView } from '@/components/admin/ops-students-view';
import { OpsStudentDrawer } from '@/components/admin/ops-student-drawer';
import { OpsJobsView } from '@/components/admin/ops-jobs-view';
import { OpsSyncView } from '@/components/admin/ops-sync-view';
import { OpsReportsView } from '@/components/admin/ops-reports-view';
import { OpsInterviewsView } from '@/components/admin/ops-interviews-view';
import { OpsInterviewDetailDrawer } from '@/components/admin/ops-interview-detail-drawer';
import { OpsDnaView } from '@/components/admin/ops-dna-view';
import { OpsVoicesView } from '@/components/admin/ops-voices-view';
import { OpsCreditsView } from '@/components/admin/ops-credits-view';
import { OpsBillingView } from '@/components/admin/ops-billing-view';
import { OpsSystemView } from '@/components/admin/ops-system-view';
import {
  OPS_NAV_ITEMS,
  OPS_NAV_SECTIONS,
  buildOpsUrl,
  parseOpsLocation,
  type OpsRouteState,
  type OpsViewId,
} from '@/lib/admin-nav';
import type { AdminPermission } from '@/lib/admin-permission-constants';
import type { AdminAnalyticsData } from '@/lib/admin-analytics';

interface AdminPermissionContextValue {
  role: string | null;
  permissions: Set<AdminPermission>;
  loading: boolean;
  hasPermission: (permission: AdminPermission) => boolean;
}

const AdminPermissionContext = createContext<AdminPermissionContextValue>({
  role: null,
  permissions: new Set(),
  loading: false,
  hasPermission: () => false,
});

export function useAdminPermissions() {
  return useContext(AdminPermissionContext);
}

interface OpsRouterContextValue {
  route: OpsRouteState;
  navigate: (next: OpsRouteState, replace?: boolean) => void;
  openStudent: (userId: string, sub?: string) => void;
  openInterview: (sessionId: number) => void;
}

const OpsRouterContext = createContext<OpsRouterContextValue>({
  route: { view: 'overview' },
  navigate: () => {},
  openStudent: () => {},
  openInterview: () => {},
});

export function useOpsRouter() {
  return useContext(OpsRouterContext);
}

export function AdminShell({
  role,
  permissions,
  initialAnalytics = null,
  children,
}: {
  role: string | null;
  permissions: AdminPermission[];
  initialAnalytics?: AdminAnalyticsData | null;
  children: ReactNode;
}) {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#f4f5f2]" />}>
      <AdminShellInner role={role} permissions={permissions} initialAnalytics={initialAnalytics}>
        {children}
      </AdminShellInner>
    </Suspense>
  );
}

function AdminShellInner({
  role,
  permissions: permissionKeys,
  initialAnalytics,
  children,
}: {
  role: string | null;
  permissions: AdminPermission[];
  initialAnalytics: AdminAnalyticsData | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isLogin = pathname === '/admin/login';

  const initialRoute = useMemo(
    () => parseOpsLocation(pathname || '/admin', searchParams?.toString() || ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isLogin],
  );

  const [route, setRoute] = useState<OpsRouteState>(initialRoute);
  const [visited, setVisited] = useState<Set<OpsViewId>>(() => new Set([initialRoute.view]));
  const [drawerStudent, setDrawerStudent] = useState<{ id: string; tab: string } | null>(() =>
    initialRoute.studentId ? { id: initialRoute.studentId, tab: initialRoute.sub || 'overview' } : null,
  );
  const [drawerInterviewId, setDrawerInterviewId] = useState<number | null>(() =>
    initialRoute.sessionId ?? null,
  );
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('lrx_ops_theme') || window.localStorage.getItem('lrx_theme');
      if (saved === 'dark' || saved === 'light') setTheme(saved);
      if (window.localStorage.getItem('lrx_ops_rail') === '1') setCollapsed(true);
    } catch {}
  }, []);

  useEffect(() => {
    if (isLogin) return undefined;
    const onPopState = () => {
      const next = parseOpsLocation(window.location.pathname, window.location.search);
      setRoute(next);
      setVisited((prev) => (prev.has(next.view) ? prev : new Set(prev).add(next.view)));
      setDrawerStudent(next.studentId ? { id: next.studentId, tab: next.sub || 'overview' } : null);
      setDrawerInterviewId(next.sessionId ?? null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isLogin]);

  const navigate = useCallback((next: OpsRouteState, replace = false) => {
    setRoute(next);
    setVisited((prev) => (prev.has(next.view) ? prev : new Set(prev).add(next.view)));
    setDrawerStudent(next.studentId ? { id: next.studentId, tab: next.sub || 'overview' } : null);
    setDrawerInterviewId(next.sessionId ?? null);
    setMobileOpen(false);
    if (typeof window !== 'undefined') {
      const url = buildOpsUrl(next);
      const current = `${window.location.pathname}${window.location.search}`;
      if (url !== current) {
        if (replace) window.history.replaceState(null, '', url);
        else window.history.pushState(null, '', url);
      }
    }
  }, []);

  const openStudent = useCallback((userId: string, sub = 'overview') => {
    setDrawerStudent({ id: userId, tab: sub });
  }, []);

  const openInterview = useCallback((sessionId: number) => {
    setDrawerInterviewId(sessionId);
  }, []);

  const permissions = useMemo(() => new Set(permissionKeys), [permissionKeys]);
  const permissionContext = useMemo<AdminPermissionContextValue>(
    () => ({ role, permissions, loading: false, hasPermission: (p) => permissions.has(p) }),
    [permissions, role],
  );
  const routerContext = useMemo<OpsRouterContextValue>(
    () => ({ route, navigate, openStudent, openInterview }),
    [navigate, openInterview, openStudent, route],
  );

  const visibleSections = useMemo(
    () =>
      OPS_NAV_SECTIONS.map((sec) => ({
        ...sec,
        items: sec.items.filter((item) => item.permissions.some((p) => permissions.has(p))),
      })).filter((sec) => sec.items.length > 0),
    [permissions],
  );

  useEffect(() => {
    if (isLogin) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
        return;
      }
      if (e.altKey && /^[1-9]$/.test(e.key)) {
        const hit = OPS_NAV_ITEMS.find(
          (item) => item.shortcut === e.key && item.permissions.some((p) => permissions.has(p)),
        );
        if (hit) {
          e.preventDefault();
          navigate({ view: hit.id });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isLogin, navigate, permissions]);

  if (isLogin) {
    return (
      <AdminPermissionContext.Provider value={permissionContext}>
        {children}
      </AdminPermissionContext.Provider>
    );
  }

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { window.localStorage.setItem('lrx_ops_theme', next); } catch {}
  };

  const toggleRail = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem('lrx_ops_rail', next ? '1' : '0'); } catch {}
      return next;
    });
  };

  const signOut = () => {
    void fetch('/api/admin/password', { method: 'DELETE' }).finally(() => {
      window.location.href = '/admin/login';
    });
  };

  return (
    <AdminPermissionContext.Provider value={permissionContext}>
      <OpsRouterContext.Provider value={routerContext}>
        <div
          data-admin-shell
          data-ops-console
          data-admin-theme={theme}
          data-ops-theme={theme}
          className={theme === 'dark' ? 'dark min-h-screen' : 'min-h-screen'}
        >
          <div
            className="flex h-14 items-center justify-between border-b px-4 md:hidden"
            style={{ backgroundColor: 'var(--ops-rail-bg)', borderColor: 'var(--ops-rail-border)', color: 'var(--ops-rail-ink)' }}
          >
            <button type="button" onClick={() => setMobileOpen((p) => !p)} className="ops-rail-btn">
              {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}菜单
            </button>
            <span className="inline-flex items-center gap-2 font-display text-sm font-bold">
              <span
                className="flex h-7 w-7 items-center justify-center rounded-lg"
                style={{ backgroundColor: '#FFFFFF', color: '#111111' }}
              >
                <LiorvixMark className="h-2.5 w-4" />
              </span>
              Liorvix
            </span>
            <button type="button" onClick={() => setCmdOpen(true)} className="ops-rail-icon-btn" aria-label="搜索">
              <Search className="h-4 w-4" />
            </button>
          </div>

          <aside
            className={`fixed inset-y-0 left-0 z-30 hidden flex-col overflow-hidden border-r md:flex ${collapsed ? 'w-[72px]' : 'w-64'}`}
            style={{ backgroundColor: 'var(--ops-rail-bg)', borderColor: 'var(--ops-rail-border)' }}
          >
            <OpsLeftRailContent
              compact={collapsed}
              role={role}
              theme={theme}
              activeView={route.view}
              sections={visibleSections}
              onNavigate={navigate}
              onToggleRail={toggleRail}
              onOpenCommand={() => setCmdOpen(true)}
              onToggleTheme={toggleTheme}
              onSignOut={signOut}
            />
          </aside>

          {mobileOpen ? (
            <div
              className="fixed inset-0 top-14 z-40 flex flex-col border-t md:hidden"
              style={{ backgroundColor: 'var(--ops-rail-bg)', borderColor: 'var(--ops-rail-border)' }}
            >
              <OpsLeftRailContent
                compact={false}
                role={role}
                theme={theme}
                activeView={route.view}
                sections={visibleSections}
                onNavigate={navigate}
                onToggleRail={toggleRail}
                onOpenCommand={() => setCmdOpen(true)}
                onToggleTheme={toggleTheme}
                onSignOut={signOut}
              />
            </div>
          ) : null}

          <main className={collapsed ? 'md:pl-[72px]' : 'md:pl-64'}>
            {visited.has('overview') && <div className={route.view === 'overview' ? 'block' : 'hidden'}><AdminOverviewPanel initialAnalytics={initialAnalytics} /></div>}
            {visited.has('traffic') && <div className={route.view === 'traffic' ? 'block' : 'hidden'}><OpsTrafficView /></div>}
            {visited.has('students') && <div className={route.view === 'students' ? 'block' : 'hidden'}><OpsStudentsView /></div>}
            {visited.has('jobs') && <div className={route.view === 'jobs' ? 'block' : 'hidden'}><OpsJobsView /></div>}
            {visited.has('sync') && <div className={route.view === 'sync' ? 'block' : 'hidden'}><OpsSyncView /></div>}
            {visited.has('reports') && <div className={route.view === 'reports' ? 'block' : 'hidden'}><OpsReportsView /></div>}
            {visited.has('interviews') && <div className={route.view === 'interviews' ? 'block' : 'hidden'}><OpsInterviewsView /></div>}
            {visited.has('dna') && <div className={route.view === 'dna' ? 'block' : 'hidden'}><OpsDnaView /></div>}
            {visited.has('voices') && <div className={route.view === 'voices' ? 'block' : 'hidden'}><OpsVoicesView isActive={route.view === 'voices'} /></div>}
            {visited.has('credits') && <div className={route.view === 'credits' ? 'block' : 'hidden'}><OpsCreditsView /></div>}
            {visited.has('billing') && <div className={route.view === 'billing' ? 'block' : 'hidden'}><OpsBillingView /></div>}
            {visited.has('system') && <div className={route.view === 'system' ? 'block' : 'hidden'}><OpsSystemView /></div>}
          </main>

          <OpsStudentDrawer
            userId={drawerStudent?.id ?? null}
            initialTab={drawerStudent?.tab ?? 'overview'}
            onClose={() => {
              setDrawerStudent(null);
              if (route.studentId) navigate({ view: 'students' }, true);
            }}
          />

          <OpsInterviewDetailDrawer
            sessionId={drawerInterviewId}
            onClose={() => {
              setDrawerInterviewId(null);
              if (route.sessionId) navigate({ view: 'interviews' }, true);
            }}
            onOpenStudent={(uid) => {
              setDrawerInterviewId(null);
              openStudent(uid, 'interviews');
            }}
            onOpenDna={() => navigate({ view: 'dna' })}
          />

          <AdminCommandPalette
            open={cmdOpen}
            onClose={() => setCmdOpen(false)}
            onNavigate={navigate}
            permissions={permissions}
          />
        </div>
      </OpsRouterContext.Provider>
    </AdminPermissionContext.Provider>
  );
}
