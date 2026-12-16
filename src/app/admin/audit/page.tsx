import { redirect } from 'next/navigation';

export default function AdminAuditRedirect() {
  redirect('/admin/settings?tab=audit');
}
