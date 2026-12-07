import LoginClient from './login-client';
import { getWorkspaceAllowedOrigins } from '@/lib/auth-return-to';

// The allowlist is a server-side env var (WORKSPACE_ALLOWED_ORIGINS), so resolve
// it per request instead of freezing whichever value existed at build time.
export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <LoginClient
      allowedOrigins={getWorkspaceAllowedOrigins(process.env.WORKSPACE_ALLOWED_ORIGINS)}
    />
  );
}
