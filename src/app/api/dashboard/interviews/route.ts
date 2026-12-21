import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { listCompletedDashboardInterviews } from '@/lib/dashboard-interviews';

export async function GET(request: NextRequest) {
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse();

  const rawLimit = Number(request.nextUrl.searchParams.get('limit') || 20);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 20;
  const interviews = await listCompletedDashboardInterviews(auth.client, auth.user.id, limit);

  return NextResponse.json({ interviews });
}
