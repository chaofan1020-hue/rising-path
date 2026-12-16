import { AdminOverviewPanel } from '@/components/admin/overview-panel';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { peekCachedAdminAnalytics } from '@/lib/admin-analytics';
import { getAdminRequestContext } from '@/lib/admin-request-context';

/**
 * Instant-first overview shell: if the analytics snapshot is already warm in
 * memory we stream it inline; on a cold cache we never block the HTML response
 * on a 3-6s full-table scan — the client renders skeletons immediately and
 * hydrates asynchronously alongside the health pulse.
 */
export default async function AdminOverviewPage() {
  const { permissions } = await getAdminRequestContext();
  const canRead = permissions.includes(ADMIN_PERMISSIONS.dashboardRead);
  const warm = canRead ? peekCachedAdminAnalytics('7d') : null;

  return <AdminOverviewPanel initialAnalytics={warm?.data ?? null} />;
}
