import { redirect } from 'next/navigation';

export default function AdminJobRotationRedirect() {
  redirect('/admin/jobs?tab=sync');
}
