import { redirect } from 'next/navigation';

export default function AdminJobSyncDashboardRedirect() {
  redirect('/admin/jobs?tab=sync');
}
