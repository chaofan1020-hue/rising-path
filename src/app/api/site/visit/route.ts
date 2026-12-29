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
import {
  classifyChannelGroup,
  computeLocalTimeParts,
  normalizeBrowserLang,
  normalizeClientTimezone,
  normalizeReferrerPath,
  normalizeSessionId,
  normalizeTzOffsetMin,
  normalizeUiLang,
  normalizeUiTheme,
  normalizeViewportDimension,
  persistentVisitorHash,
  recordSiteSessionActivity,
} from '@/lib/site-traffic-session';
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
  sessionId?: unknown;
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  utmContent?: unknown;
  utmTerm?: unknown;
  screenWidth?: unknown;
  viewportWidth?: unknown;
  viewportHeight?: unknown;
  clientTz?: unknown;
  tzOffsetMin?: unknown;
  uiLang?: unknown;
  browserLang?: unknown;
  uiTheme?: unknown;
}

async function parseVisitPayload(request: NextRequest): Promise<VisitPayload> {
  try {
    const raw = await request.text();
    if (!raw || raw.length > 6_144) return {};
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
    const rateLimit = await consumeAuthRateLimit(rateKey, 160, 300, 300);
    if (!rateLimit.allowed) {
      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const nowMs = Date.now();
    const visitDate = getShanghaiDateString(nowMs);
    const ipMasked = maskIpAddress(ip);
    const viewportWidth = normalizeViewportDimension(body.viewportWidth ?? body.screenWidth);
    const viewportHeight = normalizeViewportDimension(body.viewportHeight);
    const screenWidth = viewportWidth ?? (
      typeof body.screenWidth === 'number' && Number.isFinite(body.screenWidth)
        ? Math.round(body.screenWidth)
        : undefined
    );
    const deviceType = classifyDeviceType(userAgent, screenWidth);
    const userAgentFamily = parseUserAgentFamily(userAgent);
    const cachedGeo = peekCachedGeo(ip);

    const rawVisitorId =
      typeof body.visitorId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.visitorId.trim())
        ? body.visitorId.trim()
        : `${ip}|${userAgent.slice(0, 120)}`;
    const visitorHash = dailySaltedHash(visitDate, `vid:${rawVisitorId}`);
    const visitorKey = persistentVisitorHash(rawVisitorId);
    const sessionId = normalizeSessionId(body.sessionId, `${visitorKey}:${visitDate}`);
    const ipHash = dailySaltedHash(visitDate, `ip:${ip}`);

    const selfHost = request.headers.get('host');
    const referrerHost = normalizeReferrerHost(body.referrer, selfHost);
    const referrerPath = normalizeReferrerPath(body.referrer, selfHost);
    const utmSource = normalizeUtmValue(body.utmSource);
    const utmMedium = normalizeUtmValue(body.utmMedium);
    const utmCampaign = normalizeUtmValue(body.utmCampaign);
    const utmContent = normalizeUtmValue(body.utmContent);
    const utmTerm = normalizeUtmValue(body.utmTerm);
    const channelGroup = classifyChannelGroup({ utmSource, utmMedium, referrerHost });

    const clientTz = normalizeClientTimezone(body.clientTz);
    const clientTzOffsetMin = normalizeTzOffsetMin(body.tzOffsetMin);
    const { localHour, localDow } = computeLocalTimeParts(nowMs, clientTz, clientTzOffsetMin);
    const uiLang = normalizeUiLang(body.uiLang);
    const browserLang = normalizeBrowserLang(body.browserLang);
    const uiTheme = normalizeUiTheme(body.uiTheme);

    // Foreground heartbeat (BOTH guests and authenticated students):
    // records real active duration & hourly usage buckets without polluting PV.
    if (eventType === 'heartbeat') {
      await recordSiteSessionActivity({
        sessionId,
        visitorKey,
        eventType: 'heartbeat',
        activeSeconds,
        path,
        userId,
        channelGroup,
        referrerHost,
        referrerPath,
        utmSource,
        utmMedium,
        utmCampaign,
        utmContent,
        utmTerm,
        ip,
        ipMasked,
        geo: cachedGeo,
        deviceType,
        userAgentFamily,
        clientTz,
        clientTzOffsetMin,
        localHour,
        localDow,
        uiLang,
        browserLang,
        uiTheme,
        viewportWidth,
        viewportHeight,
      });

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
          skipGeoEnrich: true,
        });
      }

      if (!cachedGeo) {
        scheduleGeoEnrichment(ip, null, userId, sessionId, visitorKey);
      }

      return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
    }

    const baseRow = {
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
    };

    const extendedRow = {
      ...baseRow,
      visitor_key: visitorKey,
      session_id: sessionId,
      channel_group: channelGroup,
      utm_content: utmContent,
      utm_term: utmTerm,
      referrer_path: referrerPath,
      client_tz: clientTz,
      client_tz_offset_min: clientTzOffsetMin,
      local_hour: localHour,
      local_dow: localDow,
      ui_lang: uiLang,
      browser_lang: browserLang,
      ui_theme: uiTheme,
      viewport_width: viewportWidth,
      viewport_height: viewportHeight,
    };

    const client = getSupabaseClient();
    let insertedId: number | null = null;
    const firstInsert = await client
      .from('site_visit_events')
      .insert(extendedRow)
      .select('id')
      .single();

    if (firstInsert.error) {
      const msg = firstInsert.error.message || '';
      if (msg.includes('column') && msg.includes('does not exist')) {
        const fallback = await client
          .from('site_visit_events')
          .insert(baseRow)
          .select('id')
          .single();
        if (fallback.data?.id) insertedId = Number(fallback.data.id);
      } else if (!msg.includes('does not exist') && !msg.includes('Could not find the table')) {
        console.warn('[SiteVisit] insert failed:', msg);
      }
    } else if (firstInsert.data?.id) {
      insertedId = Number(firstInsert.data.id);
    }

    await recordSiteSessionActivity({
      sessionId,
      visitorKey,
      eventType: 'pageview',
      activeSeconds,
      path,
      userId,
      channelGroup,
      referrerHost,
      referrerPath,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      ip,
      ipMasked,
      geo: cachedGeo,
      deviceType,
      userAgentFamily,
      clientTz,
      clientTzOffsetMin,
      localHour,
      localDow,
      uiLang,
      browserLang,
      uiTheme,
      viewportWidth,
      viewportHeight,
    });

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

    if (!cachedGeo && (insertedId || userId || sessionId)) {
      scheduleGeoEnrichment(ip, insertedId, userId, sessionId, visitorKey);
    }

    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  } catch (error) {
    console.warn('[SiteVisit] unhandled error:', error instanceof Error ? error.message : String(error));
    return new NextResponse(null, { status: 204, headers: NO_CONTENT_HEADERS });
  }
}
