import { NextRequest, NextResponse } from 'next/server';
import { requireJobAccess } from '@/lib/job-access';
import { enforceGuestJobRateLimit, isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { loadHomeShowcase } from '@/lib/home-showcase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function parseLimit(raw: string | null): number {
  if (!raw) return 24;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 24;
  return Math.max(8, Math.min(32, parsed));
}

export async function GET(request: NextRequest) {
  try {
    const denied = await requireJobAccess(request);
    if (denied) {
      if (!isGuestJobBrowseEnabled()) return denied;
      const limited = await enforceGuestJobRateLimit(request, 'facets');
      if (limited) return limited;
    }

    const limit = parseLimit(request.nextUrl.searchParams.get('limit'));
    const payload = await loadHomeShowcase(limit);

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
      },
    });
  } catch (error) {
    console.error('[api/jobs/showcase] failed:', error);
    return NextResponse.json(
      { error: 'Failed to load showcase jobs' },
      { status: 500 },
    );
  }
}
