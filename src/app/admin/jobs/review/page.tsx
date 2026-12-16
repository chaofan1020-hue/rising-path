import { redirect } from 'next/navigation';

export default function AdminJobsReviewRedirect() {
  redirect('/admin/jobs?tab=review');
}
