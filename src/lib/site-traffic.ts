import { createHash } from 'node:crypto';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export type TrafficDeviceType = 'desktop' | 'mobile' | 'tablet';

export interface SiteGeoInfo {
  countryCode: string | null;
  countryName: string | null;
  regionName: string | null;
  cityName: string | null;
}

const BOT_UA_RE =
  /(?:^|[^a-z])(?:(?!cubot\b)[a-z0-9_-]{0,24}(?:bot|crawler|spider|scraper)|slurp|bingpreview|facebookexternalhit|whatsapp|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|python-requests|python-urllib|aiohttp|httpx|curl|wget|go-http-client|okhttp|scrapy|nikto|sqlmap|nmap|masscan|zgrab|censys|shodan|ahrefs|semrush|sogou|uptimerobot|pingdom|datadog|statuscake|site24x7|lighthouse|pagespeed|healthcheck|prerender|meta-externalagent|anthropic-ai|chatgpt-user|claude-web)(?:[^a-z]|$)/i;

// Extremely outdated Chromium engines (< v80, pre-2020) cannot execute modern
// site bundles reliably and are overwhelmingly datacenter link previewers or
// automated scanners (e.g., Chrome/48, Chrome/75).
const LEGACY_SCRAPER_CHROME_RE = /\bChrome\/(?:[1-7]?\d)\.\d/i;

const PRIVATE_IPV4_RE =
  /^(?:10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

const PRIVATE_IPV6_RE = /^(?:::1$|fe80:|fc|fd|::ffff:127\.|::ffff:10\.|::ffff:192\.168\.)/i;

const GEO_MEM_TTL_MS = 12 * 60 * 60_000;
const GEO_DB_TTL_MS = 90 * 24 * 60 * 60_000;
const GEO_MEM_MAX = 4_000;
const geoMemCache = new Map<string, { info: SiteGeoInfo; at: number }>();
const geoInFlight = new Map<string, Promise<SiteGeoInfo | null>>();

export function getShanghaiDateString(nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 60 * 60_000).toISOString().slice(0, 10);
}

export function isBotUserAgent(ua: string | null | undefined): boolean {
  const value = (ua || '').trim();
  if (!value || value.length < 8) return true;
  return BOT_UA_RE.test(value) || LEGACY_SCRAPER_CHROME_RE.test(value);
}

export function normalizeClientIp(raw: string | null | undefined): string {
  if (!raw) return '';
  let ip = raw.trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  // Strip port on IPv4:port
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) {
    ip = ip.slice(0, ip.lastIndexOf(':'));
  }
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return '';
  return ip;
}

/**
 * Extracts the authoritative visitor IP.
 * Prefers Nginx's overwritten `x-real-ip` ($remote_addr) so a malicious client
 * cannot spoof the leftmost entry of `x-forwarded-for`.
 */
export function extractAuthoritativeVisitorIp(request: Request): string {
  const realIp = normalizeClientIp(request.headers.get('x-real-ip'));
  if (realIp && realIp !== '127.0.0.1' && realIp !== '::1') return realIp;

  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((part) => normalizeClientIp(part))
      .filter((ip) => Boolean(ip) && ip !== '127.0.0.1' && ip !== '::1');
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return realIp || 'unknown';
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  if (!ip || ip === 'unknown') return true;
  if (PRIVATE_IPV4_RE.test(ip) || PRIVATE_IPV6_RE.test(ip)) return true;
  return false;
}

export function maskIpAddress(ip: string): string {
  if (!ip || ip === 'unknown') return 'unknown';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    if (parts.length >= 3) return `${parts.slice(0, 3).join(':')}::*`;
    return `${parts[0] || ''}::*`;
  }
  return 'unknown';
}

/**
 * Returns the /24 (IPv4) or /48 (IPv6) subnet prefix so GeoIP lookups never
 * transmit an exact individual visitor IP to any external endpoint.
 */
export function ipGeoPrefix(ip: string): string | null {
  if (isPrivateOrLoopbackIp(ip)) return null;
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
    return null;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    if (parts.length >= 3) return `${parts.slice(0, 3).join(':')}::`;
  }
  return null;
}

export function dailySaltedHash(visitDate: string, value: string): string {
  const salt = process.env.SITE_TRAFFIC_HASH_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY?.slice(0, 16) || 'liorvix-traffic-v1';
  return createHash('sha256')
    .update(`${salt}:${visitDate}:${value}`)
    .digest('hex')
    .slice(0, 32);
}

export function normalizeVisitPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '/';
  const trimmed = rawPath.trim();
  if (!trimmed) return '/';
  const clean = trimmed.split('?')[0] || '/';
  const withSlash = clean.startsWith('/') ? clean : `/${clean}`;
  // Preserve meaningful /app#<view> tabs while collapsing noise
  const [pathname, hashPart] = withSlash.split('#');
  const normPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : '/';
  if (normPath === '/app' && hashPart) {
    const view = hashPart.split('?')[0].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    if (view) return `/app#${view}`;
  }
  return normPath.slice(0, 120) || '/';
}

export function normalizeReferrerHost(rawReferrer: unknown, selfHost?: string | null): string | null {
  if (typeof rawReferrer !== 'string') return null;
  const trimmed = rawReferrer.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const own = (selfHost || '').toLowerCase().split(':')[0].replace(/^www\./, '');
    if (!host || host === own || host === 'liorvix.com' || host === 'localhost' || host === '127.0.0.1') {
      return null;
    }
    return host.slice(0, 120);
  } catch {
    return null;
  }
}

export type VisitEventType = 'pageview' | 'heartbeat';

export function normalizeVisitEventType(raw: unknown): VisitEventType {
  return raw === 'heartbeat' ? 'heartbeat' : 'pageview';
}

export function normalizeActiveSeconds(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.max(0, Math.min(300, Math.round(num)));
}

export function normalizeUtmValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[^\w.\-\u4e00-\u9fff]/g, '').slice(0, 64);
  return cleaned || null;
}

export function classifyDeviceType(ua: string | null | undefined, screenWidth?: number): TrafficDeviceType {
  const value = ua || '';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(value)) return 'tablet';
  if (/mobi|iphone|ipod|android.*mobile|blackberry|windows phone/i.test(value)) return 'mobile';
  if (typeof screenWidth === 'number' && screenWidth > 0 && screenWidth <= 640) return 'mobile';
  if (typeof screenWidth === 'number' && screenWidth > 640 && screenWidth <= 1024 && /touch|macintosh/i.test(value)) {
    return 'desktop';
  }
  return 'desktop';
}

export function parseUserAgentFamily(ua: string | null | undefined): string {
  const value = ua || '';
  let browser = 'Other';
  if (/edg\//i.test(value)) browser = 'Edge';
  else if (/micromessenger/i.test(value)) browser = 'WeChat';
  else if (/chrome|crios/i.test(value) && !/opr\//i.test(value)) browser = 'Chrome';
  else if (/safari/i.test(value) && !/chrome|crios/i.test(value)) browser = 'Safari';
  else if (/firefox|fxios/i.test(value)) browser = 'Firefox';
  else if (/opr\//i.test(value)) browser = 'Opera';

  let os = 'Other';
  if (/iphone|ipad|ipod/i.test(value)) os = 'iOS';
  else if (/android/i.test(value)) os = 'Android';
  else if (/windows/i.test(value)) os = 'Windows';
  else if (/mac os x|macintosh/i.test(value)) os = 'macOS';
  else if (/linux/i.test(value)) os = 'Linux';

  return `${browser} / ${os}`;
}

function setGeoMem(prefix: string, info: SiteGeoInfo): void {
  if (geoMemCache.size >= GEO_MEM_MAX) {
    const firstKey = geoMemCache.keys().next().value;
    if (firstKey) geoMemCache.delete(firstKey);
  }
  geoMemCache.set(prefix, { info, at: Date.now() });
}

export function peekCachedGeo(ip: string): SiteGeoInfo | null {
  const prefix = ipGeoPrefix(ip);
  if (!prefix) {
    return isPrivateOrLoopbackIp(ip)
      ? { countryCode: 'LOCAL', countryName: '内网 / 本机', regionName: null, cityName: null }
      : null;
  }
  const hit = geoMemCache.get(prefix);
  if (hit && Date.now() - hit.at < GEO_MEM_TTL_MS) return hit.info;
  return null;
}

/**
 * Resolves city/country geolocation for an IP's /24 (or /48) prefix using:
 *   1. In-memory LRU cache (instant)
 *   2. Postgres `site_ip_geo_cache` (90-day TTL)
 *   3. Privacy-safe prefix-only lookup via ip-api.com (sends a.b.c.0, never exact IP)
 * Backfills the just-inserted `site_visit_events` row and/or `student_presence`
 * asynchronously so `POST /api/site/visit` never blocks on external network latency.
 */
export function scheduleGeoEnrichment(
  ip: string,
  visitEventId?: number | null,
  userId?: string | null,
  sessionId?: string | null,
  visitorKey?: string | null,
): void {
  const prefix = ipGeoPrefix(ip);
  if (!prefix) return;
  if (!visitEventId && !userId && !sessionId && !visitorKey) return;

  const resolvePrefix = async (): Promise<SiteGeoInfo | null> => {
    const memHit = peekCachedGeo(ip);
    if (memHit) return memHit;

    const client = getSupabaseClient();
    const { data: cached } = await client
      .from('site_ip_geo_cache')
      .select('country_code, country_name, region_name, city_name, updated_at')
      .eq('ip_prefix', prefix)
      .maybeSingle();

    const cachedAt = typeof cached?.updated_at === 'string' ? Date.parse(cached.updated_at) : Number.NaN;
    if (cached && Number.isFinite(cachedAt) && Date.now() - cachedAt < GEO_DB_TTL_MS) {
      const info: SiteGeoInfo = {
        countryCode: (cached.country_code as string | null) ?? null,
        countryName: (cached.country_name as string | null) ?? null,
        regionName: (cached.region_name as string | null) ?? null,
        cityName: (cached.city_name as string | null) ?? null,
      };
      setGeoMem(prefix, info);
      return info;
    }

    let pending = geoInFlight.get(prefix);
    if (!pending) {
      pending = (async () => {
        try {
          const url = `http://ip-api.com/json/${encodeURIComponent(prefix)}?lang=zh-CN&fields=status,countryCode,country,regionName,city`;
          const res = await fetch(url, { signal: AbortSignal.timeout(2_500) });
          if (!res.ok) return null;
          const payload = (await res.json()) as {
            status?: string;
            countryCode?: string;
            country?: string;
            regionName?: string;
            city?: string;
          };
          if (payload.status !== 'success') return null;
          const info: SiteGeoInfo = {
            countryCode: payload.countryCode?.trim().toUpperCase().slice(0, 8) || null,
            countryName: payload.country?.trim().slice(0, 64) || null,
            regionName: payload.regionName?.trim().slice(0, 64) || null,
            cityName: payload.city?.trim().slice(0, 64) || null,
          };
          setGeoMem(prefix, info);
          await client.from('site_ip_geo_cache').upsert(
            {
              ip_prefix: prefix,
              country_code: info.countryCode,
              country_name: info.countryName,
              region_name: info.regionName,
              city_name: info.cityName,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'ip_prefix' },
          );
          return info;
        } catch {
          return null;
        } finally {
          geoInFlight.delete(prefix);
        }
      })();
      geoInFlight.set(prefix, pending);
    }
    return pending;
  };

  void resolvePrefix()
    .then(async (info) => {
      if (!info || (!info.countryCode && !info.countryName)) return;
      const client = getSupabaseClient();
      const tasks: PromiseLike<unknown>[] = [];
      if (visitEventId) {
        tasks.push(
          client
            .from('site_visit_events')
            .update({
              country_code: info.countryCode,
              country_name: info.countryName,
              region_name: info.regionName,
              city_name: info.cityName,
            })
            .eq('id', visitEventId)
            .is('country_code', null),
        );
      }
      if (userId) {
        tasks.push(
          client
            .from('student_presence')
            .update({
              last_country_code: info.countryCode,
              last_country_name: info.countryName,
              last_region_name: info.regionName,
              last_city_name: info.cityName,
            })
            .eq('user_id', userId)
            .eq('last_ip', ip)
            .is('last_country_code', null),
        );
      }
      if (sessionId) {
        tasks.push(
          client
            .from('site_sessions')
            .update({
              country_code: info.countryCode,
              country_name: info.countryName,
              region_name: info.regionName,
              city_name: info.cityName,
            })
            .eq('session_id', sessionId)
            .is('country_code', null),
        );
      }
      if (visitorKey) {
        tasks.push(
          client
            .from('site_visitors')
            .update({
              last_country_code: info.countryCode,
              last_country_name: info.countryName,
              last_city_name: info.cityName,
            })
            .eq('visitor_key', visitorKey)
            .is('last_country_code', null),
        );
      }
      await Promise.allSettled(tasks);
    })
    .catch(() => {});
}
