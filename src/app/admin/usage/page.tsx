import { redirect } from 'next/navigation';

export default function AdminUsageRedirect() {
  redirect('/admin/credits?tab=usage');
}
