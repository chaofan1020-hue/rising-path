import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import {
  classifyDeviceType,
  dailySaltedHash,
  extractAuthoritativeVisitorIp,
  getShanghaiDateString,
  isBotUserAgent,
  maskIpAddress,
  normalizeActiveSeconds,
  normalizeReferrerHost,
  normalizeUtmValue,
  normalizeVisitEventType,
  normalizeVisitPath,
  parseUserAgentFamily,
  peekCachedGeo,
  scheduleGeoEnrichment,
} from '@/lib/site-traffic';
import { recordStudentActivity } from '@/lib/student-activity';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_CONTENT_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
};

interface VisitPayload {
  eventType?: unknown;
  activeSeconds?: unknown;
  path?: unknown;
  referrer?: unknown;
  visitorId?: unknown;
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  screenWidth?: unknown;
}

async function parseVisitPayload(request: NextRequest): Promise<VisitPayload> {
  try {
    const raw = await request.text();
    if (!raw || raw.length > 4_096) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as VisitPayload)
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
    const body = await parseVisitPayload(request);
    const eventType = normalizeVisitEventType(body.eventType);
    const activeSeconds = normalizeActiveSeconds(body.activeSeconds);
    const path = normalizeVisitPath(body.path);

    // Do not count internal admin console pages as public site traffic
    if (path === '/admin' || path.startsWith('/admin/')) {
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    // Optional authenticated attribution (only when Bearer token is present).
    // Resolve before rate-limiting so students behind shared dorm/campus NAT
    // IPs get their own per-user bucket instead of competing on one IP bucket.
    let userId: string | null = null;
    if (request.headers.get('authorization')?.toLowerCase().startsWith('bearer ')) {
      try {
        const auth = await getAuthContext(request);
        if (auth?.user?.id) userId = auth.user.id;
      } catch {
        userId = null;
      }
    }

    const rateKey = userId ? `site-visit:uid:${userId}` : `site-visit:ip:${ip}`;
    const rateLimit = await consumeAuthRateLimit(rateKey, 120, 300, 300);
    if (!rateLimit.allowed) {
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const ipMasked = maskIpAddress(ip);
    const screenWidth = typeof body.screenWidth === 'number' && Number.isFinite(body.screenWidth)
      ? Math.round(body.screenWidth)
      : undefined;
    const deviceType = classifyDeviceType(userAgent, screenWidth);
    const userAgentFamily = parseUserAgentFamily(userAgent);
    const cachedGeo = peekCachedGeo(ip);

    // Authenticated foreground heartbeat: records real active duration &
    // presence without polluting PV/UV counts or flooding recentVisits.
    if (eventType === 'heartbeat') {
      if (userId) {
        await recordStudentActivity({
          userId,
          eventType: 'heartbeat',
          activeSeconds,
          path,
          ip,
          ipMasked,
          geo: cachedGeo,
          deviceType,
          userAgentFamily,
        });
      }
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const visitDate = getShanghaiDateString();
    const rawVisitorId =
      typeof body.visitorId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.visitorId.trim())
        ? body.visitorId.trim()
        : `${ip}|${userAgent.slice(0, 120)}`;
    const visitorHash = dailySaltedHash(visitDate, `vid:${rawVisitorId}`);
    const ipHash = dailySaltedHash(visitDate, `ip:${ip}`);
    const referrerHost = normalizeReferrerHost(body.referrer, request.headers.get('host'));
    const utmSource = normalizeUtmValue(body.utmSource);
    const utmMedium = normalizeUtmValue(body.utmMedium);
    const utmCampaign = normalizeUtmValue(body.utmCampaign);

    const { data: inserted, error } = await getSupabaseClient()
      .from('site_visit_events')
      .insert({
        visit_date: visitDate,
        visitor_hash: visitorHash,
        ip_address: ip,
        ip_masked: ipMasked,
        ip_hash: ipHash,
        country_code: cachedGeo?.countryCode ?? null,
        country_name: cachedGeo?.countryName ?? null,
        region_name: cachedGeo?.regionName ?? null,
        city_name: cachedGeo?.cityName ?? null,
        path,
        referrer_host: referrerHost,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        device_type: deviceType,
        is_authenticated: Boolean(userId),
        user_id: userId,
        user_agent_family: userAgentFamily,
      })
      .select('id')
      .single();

    if (error && !error.message.includes('does not exist') && !error.message.includes('Could not find the table')) {
      console.warn('[SiteVisit] insert failed:', error.message);
    }

    if (userId) {
      await recordStudentActivity({
        userId,
        eventType: 'pageview',
        activeSeconds,
        path,
        ip,
        ipMasked,
        geo: cachedGeo,
        deviceType,
        userAgentFamily,
        skipGeoEnrich: true,
      });
    }

    if (!cachedGeo && (inserted?.id || userId)) {
      scheduleGeoEnrichment(ip, inserted?.id ? Number(inserted.id) : null, userId);
    }

    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  } catch (error) {
    console.warn('[SiteVisit] unhandled error:', error instanceof Error ? error.message : String(error));
    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  }
}
