import type { Metadata } from 'next';
import './ops-console.css';
import { AdminShell } from '@/components/admin-shell';
import { peekCachedAdminAnalytics } from '@/lib/admin-analytics';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { getAdminRequestContext } from '@/lib/admin-request-context';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Liorvix Ops Console',
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { role, permissions } = await getAdminRequestContext();
  const canReadDashboard = permissions.includes(ADMIN_PERMISSIONS.dashboardRead);
  const warmAnalytics = canReadDashboard ? (peekCachedAdminAnalytics('7d')?.data ?? null) : null;

  return (
    <AdminShell role={role} permissions={permissions} initialAnalytics={warmAnalytics}>
      {children}
    </AdminShell>
  );
}
