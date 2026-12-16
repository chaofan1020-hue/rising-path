import { redirect } from 'next/navigation';

export default function AdminJobsSyncRedirect() {
  redirect('/admin/jobs?tab=sync');
}
