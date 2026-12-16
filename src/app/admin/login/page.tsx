import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AdminLoginForm } from '@/components/admin/admin-login-form';
import { isSharedAdminPasswordAllowed, resolveAdminSessionToken } from '@/lib/admin-auth';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin-session-token';
import { isCaptchaEnabled } from '@/lib/altcha';

export const dynamic = 'force-dynamic';

function resolveLocalMailpitUrl(): string | null {
  if (process.env.NODE_ENV === 'production') return null;
  const supaUrl = (process.env.SUPABASE_URL || '').trim();
  if (!/^https?:\/\/(127\.0\.0\.1|localhost):5440\b/i.test(supaUrl)) return null;
  return 'http://127.0.0.1:8025';
}

export default async function AdminLoginPage() {
  const token = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value ?? null;
  if (await resolveAdminSessionToken(token)) redirect('/admin');

  return (
    <AdminLoginForm
      passwordLoginAllowed={await isSharedAdminPasswordAllowed()}
      captchaEnabledHint={isCaptchaEnabled()}
      localMailpitUrl={resolveLocalMailpitUrl()}
    />
  );
}
