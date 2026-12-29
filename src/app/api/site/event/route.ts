import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import {
  classifyDeviceType,
  extractAuthoritativeVisitorIp,
  getShanghaiDateString,
  isBotUserAgent,
  peekCachedGeo,
} from '@/lib/site-traffic';
import {
  buildBehaviorInsertRows,
  normalizeBehaviorEventItem,
  recordStudentFirstTouchAttribution,
  type NormalizedSiteBehaviorEvent,
} from '@/lib/site-events';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_CONTENT_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
};

interface SiteEventPayload {
  visitorId?: unknown;
  sessionId?: unknown;
  screenWidth?: unknown;
  clientTz?: unknown;
  path?: unknown;
  firstTouch?: unknown;
  events?: unknown;
  eventName?: unknown;
  event?: unknown;
  [key: string]: unknown;
}

async function parseBody(request: NextRequest): Promise<SiteEventPayload> {
  try {
    const raw = await request.text();
    if (!raw || raw.length > 16_384) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SiteEventPayload)
      : {};
  } catch {
    return {};
  }
}

export async function POST(request: NextRequest) {
  try {
    const userAgent = request.headers.get('user-agent') || '';
    if (isBotUserAgent(userAgent)) {
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const ip = extractAuthoritativeVisitorIp(request);
    const body = await parseBody(request);

    let userId: string | null = null;
    if (request.headers.get('authorization')?.toLowerCase().startsWith('bearer ')) {
      try {
        const auth = await getAuthContext(request);
        if (auth?.user?.id) userId = auth.user.id;
      } catch {
        userId = null;
      }
    }

    const rateKey = userId ? `site-event:uid:${userId}` : `site-event:ip:${ip}`;
    const rateLimit = await consumeAuthRateLimit(rateKey, 180, 300, 300);
    if (!rateLimit.allowed) {
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const rawVisitorId =
      typeof body.visitorId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.visitorId.trim())
        ? body.visitorId.trim()
        : `${ip}|${userAgent.slice(0, 120)}`;
    const screenWidth =
      typeof body.screenWidth === 'number' && Number.isFinite(body.screenWidth)
        ? Math.round(body.screenWidth)
        : undefined;
    const deviceType = classifyDeviceType(userAgent, screenWidth);
    const cachedGeo = peekCachedGeo(ip);
    const eventDate = getShanghaiDateString();

    // Optional first-touch registration/login attribution sync
    if (userId && body.firstTouch && typeof body.firstTouch === 'object' && !Array.isArray(body.firstTouch)) {
      await recordStudentFirstTouchAttribution({
        userId,
        rawVisitorId,
        firstTouch: body.firstTouch as Record<string, unknown>,
        signupPath: typeof body.path === 'string' ? body.path : null,
        selfHost: request.headers.get('host'),
        geo: cachedGeo,
        clientTz: typeof body.clientTz === 'string' ? body.clientTz : null,
        deviceType,
      });
    }

    // Normalize batch (up to 15 events/request) or single event
    const rawItems = Array.isArray(body.events) ? body.events.slice(0, 15) : [body];
    const normalized: NormalizedSiteBehaviorEvent[] = [];
    for (const item of rawItems) {
      const ev = normalizeBehaviorEventItem(item);
      if (ev) normalized.push(ev);
    }

    if (normalized.length > 0) {
      const rows = buildBehaviorInsertRows({
        events: normalized,
        eventDate,
        rawVisitorId,
        rawSessionId: body.sessionId,
        userId,
        geo: cachedGeo,
        deviceType,
      });

      const { error } = await getSupabaseClient().from('site_behavior_events').insert(rows);
      if (error && !error.message.includes('does not exist') && !error.message.includes('Could not find the table')) {
        console.warn('[SiteEvents] insert failed:', error.message);
      }
    }

    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  } catch (err) {
    console.warn('[SiteEvents] unhandled error:', err instanceof Error ? err.message : String(err));
    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  }
}
